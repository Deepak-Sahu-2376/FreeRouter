import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveProvider, resolveTarget } from './config.js';
import {
  extractImagesFromMessages,
  extractToolCalls,
  formatChatCompletionChunk,
  formatChatCompletionResponse,
  formatModelsResponse,
  messagesToPrompt
} from './openai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const DOCS_DIR = path.resolve(__dirname, '../docs');

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, statusCode, payload) {
  setCorsHeaders(res);
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function sendOpenAiError(res, statusCode, message, type = 'proxy_error', code = null) {
  sendJson(res, statusCode, {
    error: {
      message,
      type,
      code
    }
  });
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function writeSse(res, data) {
  if (res.writableEnded) return;
  const payload = typeof data === 'string' ? data : JSON.stringify(data);
  res.write(`data: ${payload}\n\n`);
}

export function createHttpServer({ bridge, host = '127.0.0.1', port = 11480 }) {
  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/') {
        const indexPath = path.join(PUBLIC_DIR, 'index.html');
        try {
          const html = await fs.readFile(indexPath, 'utf8');
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(html);
        } catch {
          sendJson(res, 200, {
            name: 'freerouter',
            status: 'running',
            endpoints: ['/v1/models', '/v1/chat/completions', '/v1/consensus', '/health', '/api/status']
          });
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/logo.svg') {
        const logoPath = path.join(DOCS_DIR, 'logo.svg');
        const svg = await fs.readFile(logoPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
        res.end(svg);
        return;
      }

      if (req.method === 'GET' && pathname === '/health') {
        const status = bridge.getStatus();
        sendJson(res, 200, {
          ok: true,
          ...status
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        sendJson(res, 200, bridge.getStatus());
        return;
      }

      if (req.method === 'GET' && pathname === '/v1/models') {
        sendJson(res, 200, formatModelsResponse(bridge.getAggregatedTabs()));
        return;
      }

      if (req.method === 'POST' && (pathname === '/v1/models/refresh' || pathname === '/api/models/refresh')) {
        await bridge.refreshModels({ timeoutMs: 2500 });
        sendJson(res, 200, formatModelsResponse(bridge.getAggregatedTabs()));
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/chat/completions') {
        await handleChatCompletions(req, res, bridge);
        return;
      }

      if (req.method === 'POST' && pathname === '/v1/consensus') {
        await handleConsensus(req, res, bridge);
        return;
      }

      sendOpenAiError(res, 404, `Route not found: ${req.method} ${pathname}`, 'invalid_request_error');
    } catch (err) {
      if (err instanceof SyntaxError) {
        sendOpenAiError(res, 400, 'Invalid JSON request body', 'invalid_request_error');
        return;
      }
      sendOpenAiError(res, 500, err.message || 'Internal server error', 'server_error');
    }
  });

  return server;
}

async function handleChatCompletions(req, res, bridge) {
  const body = await readJsonBody(req);
  const messages = body.messages;
  const tools = Array.isArray(body.tools) ? body.tools : [];
  const hasTools = tools.length > 0;
  const images = extractImagesFromMessages(messages);
  const prompt = typeof body.prompt === 'string' ? body.prompt : messagesToPrompt(messages, tools);

  if (!prompt || !prompt.trim()) {
    sendOpenAiError(res, 400, 'Missing non-empty "messages" or "prompt"', 'invalid_request_error');
    return;
  }

  const stream = Boolean(body.stream);
  const available = bridge.getAvailableProviders();

  // Multi-model consensus via /v1/chat/completions when model === "consensus" or models array is passed
  if (body.model === 'consensus' || (Array.isArray(body.models) && body.models.length > 0)) {
    const targetProviders = Array.isArray(body.models) && body.models.length > 0
      ? body.models.map((m) => resolveProvider(m, available))
      : available;

    if (targetProviders.length === 0) {
      sendOpenAiError(
        res,
        503,
        'No connected AI browser tabs available for consensus. Open ChatGPT, Claude, or Gemini first.',
        'service_unavailable'
      );
      return;
    }

    await runConsensusAsOpenAi({ req, res, bridge, providers: targetProviders, prompt, stream });
    return;
  }

  const { provider, subModel } = resolveTarget(body.model, available);
  const effort = body.reasoning_effort || body.thinking_level || body.effort || null;
  const responseModel = subModel ? `${provider}/${subModel}` : provider;
  const completionId = `chatcmpl-${randomUUID()}`;
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });

    // Initial role chunk per OpenAI SSE spec
    writeSse(
      res,
      formatChatCompletionChunk({
        id: completionId,
        model: responseModel,
        role: 'assistant'
      })
    );

    try {
      if (hasTools) {
        // Buffer when tools are provided so <tool_call> / ```tool_call blocks can be emitted as structured tool_calls
        const result = await bridge.sendPrompt({
          provider,
          subModel,
          effort,
          prompt,
          messages,
          tools,
          images,
          hasTools: true,
          signal: controller.signal
        });
        const { toolCalls, cleanText } = extractToolCalls(result.text);

        if (cleanText) {
          writeSse(
            res,
            formatChatCompletionChunk({
              id: completionId,
              model: responseModel,
              deltaContent: cleanText
            })
          );
        }

        if (toolCalls.length > 0) {
          toolCalls.forEach((tc, index) => {
            writeSse(res, {
              id: completionId,
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: responseModel,
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index,
                        id: tc.id,
                        type: 'function',
                        function: tc.function
                      }
                    ]
                  },
                  finish_reason: null
                }
              ]
            });
          });
          writeSse(
            res,
            formatChatCompletionChunk({
              id: completionId,
              model: responseModel,
              finishReason: 'tool_calls'
            })
          );
        } else {
          writeSse(
            res,
            formatChatCompletionChunk({
              id: completionId,
              model: responseModel,
              finishReason: 'stop'
            })
          );
        }
      } else {
        await bridge.sendPrompt({
          provider,
          subModel,
          effort,
          prompt,
          messages,
          tools,
          images,
          hasTools: false,
          signal: controller.signal,
          onDelta: (delta) => {
            writeSse(
              res,
              formatChatCompletionChunk({
                id: completionId,
                model: responseModel,
                deltaContent: delta
              })
            );
          }
        });

        writeSse(
          res,
          formatChatCompletionChunk({
            id: completionId,
            model: responseModel,
            finishReason: 'stop'
          })
        );
      }
      writeSse(res, '[DONE]');
      res.end();
    } catch (err) {
      if (!res.writableEnded) {
        writeSse(res, {
          error: {
            message: err.message,
            type: 'bridge_error'
          }
        });
        writeSse(res, '[DONE]');
        res.end();
      }
    }
    return;
  }

  try {
    const result = await bridge.sendPrompt({
      provider,
      subModel,
      effort,
      prompt,
      messages,
      tools,
      images,
      hasTools,
      signal: controller.signal
    });
    const { toolCalls, cleanText } = hasTools
      ? extractToolCalls(result.text)
      : { toolCalls: [], cleanText: result.text };
    sendJson(
      res,
      200,
      formatChatCompletionResponse({
        id: completionId,
        model: responseModel,
        prompt,
        content: cleanText,
        toolCalls
      })
    );
  } catch (err) {
    const status = err.message.includes('No browser extension') || err.message.includes('No open')
      ? 503
      : 502;
    sendOpenAiError(res, status, err.message, 'bridge_error');
  }
}

async function runConsensusAsOpenAi({ req, res, bridge, providers, prompt, stream }) {
  const completionId = `chatcmpl-${randomUUID()}`;
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  const results = await Promise.allSettled(
    providers.map((provider) =>
      bridge.sendPrompt({
        provider,
        prompt,
        signal: controller.signal
      })
    )
  );

  const combined = results
    .map((r, idx) => {
      const p = providers[idx];
      if (r.status === 'fulfilled') {
        return `### ${p.toUpperCase()}\n\n${r.value.text}`;
      }
      return `### ${p.toUpperCase()}\n\n[Error: ${r.reason?.message || 'Failed'}]`;
    })
    .join('\n\n---\n\n');

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });
    writeSse(res, formatChatCompletionChunk({ id: completionId, model: 'consensus', role: 'assistant' }));
    writeSse(
      res,
      formatChatCompletionChunk({ id: completionId, model: 'consensus', deltaContent: combined })
    );
    writeSse(res, formatChatCompletionChunk({ id: completionId, model: 'consensus', finishReason: 'stop' }));
    writeSse(res, '[DONE]');
    res.end();
    return;
  }

  const responsePayload = formatChatCompletionResponse({
    id: completionId,
    model: 'consensus',
    prompt,
    content: combined
  });
  responsePayload.consensus = results.map((r, idx) => ({
    provider: providers[idx],
    ok: r.status === 'fulfilled',
    text: r.status === 'fulfilled' ? r.value.text : null,
    error: r.status === 'rejected' ? r.reason?.message : null
  }));
  sendJson(res, 200, responsePayload);
}

async function handleConsensus(req, res, bridge) {
  const body = await readJsonBody(req);
  const prompt = typeof body.prompt === 'string' ? body.prompt : messagesToPrompt(body.messages);

  if (!prompt || !prompt.trim()) {
    sendOpenAiError(res, 400, 'Missing non-empty "prompt" or "messages"', 'invalid_request_error');
    return;
  }

  const available = bridge.getAvailableProviders();
  const providers = Array.isArray(body.providers) && body.providers.length > 0
    ? body.providers.map((p) => resolveProvider(p, available))
    : available;

  if (providers.length === 0) {
    sendOpenAiError(
      res,
      503,
      'No connected AI browser tabs found. Open ChatGPT, Claude, Gemini, DeepSeek, or Perplexity first.',
      'service_unavailable'
    );
    return;
  }

  const stream = Boolean(body.stream);
  const controller = new AbortController();
  req.on('close', () => controller.abort());

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });

    await Promise.all(
      providers.map(async (provider) => {
        const startedAt = Date.now();
        try {
          const result = await bridge.sendPrompt({
            provider,
            prompt,
            signal: controller.signal,
            onDelta: (delta) => {
              writeSse(res, { type: 'delta', provider, delta });
            }
          });
          writeSse(res, {
            type: 'done',
            provider,
            text: result.text,
            latencyMs: Date.now() - startedAt
          });
        } catch (err) {
          writeSse(res, {
            type: 'error',
            provider,
            error: err.message,
            latencyMs: Date.now() - startedAt
          });
        }
      })
    );

    writeSse(res, '[DONE]');
    res.end();
    return;
  }

  const settled = await Promise.all(
    providers.map(async (provider) => {
      const startedAt = Date.now();
      try {
        const result = await bridge.sendPrompt({
          provider,
          prompt,
          signal: controller.signal
        });
        return {
          provider,
          ok: true,
          text: result.text,
          latencyMs: Date.now() - startedAt
        };
      } catch (err) {
        return {
          provider,
          ok: false,
          text: null,
          error: err.message,
          latencyMs: Date.now() - startedAt
        };
      }
    })
  );

  sendJson(res, 200, {
    prompt,
    results: settled
  });
}

