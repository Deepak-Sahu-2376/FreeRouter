import { PROVIDERS } from './config.js';

export function messagesToPrompt(messages = [], tools = []) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return '';
  }

  // Single user message with no tools: pass directly without extra wrappers
  if (messages.length === 1 && messages[0].role === 'user' && (!Array.isArray(tools) || tools.length === 0)) {
    return extractTextContent(messages[0].content);
  }

  const systemParts = [];
  const conversationParts = [];

  for (const msg of messages) {
    const text = extractTextContent(msg.content);

    if (msg.role === 'system' || msg.role === 'developer') {
      if (text) systemParts.push(text);
    } else if (msg.role === 'assistant') {
      const toolCallText = Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
        ? msg.tool_calls
            .map((tc) => `<tool_call>${JSON.stringify({ name: tc.function?.name, arguments: safeJsonParse(tc.function?.arguments) })}</tool_call>`)
            .join('\n')
        : '';
      const combined = [text, toolCallText].filter(Boolean).join('\n');
      if (combined) conversationParts.push(`Assistant:\n${combined}`);
    } else if (msg.role === 'tool') {
      conversationParts.push(`Tool Result (${msg.name || msg.tool_call_id || 'tool'}):\n${text}`);
    } else if (text) {
      conversationParts.push(`User:\n${text}`);
    }
  }

  const sections = [];
  if (systemParts.length > 0) {
    sections.push(`[System Instructions]\n${systemParts.join('\n\n')}`);
  }
  if (Array.isArray(tools) && tools.length > 0) {
    const toolDefs = tools.map((t) => {
      const fn = t.function || t;
      return `- ${fn.name}: ${fn.description || ''}\n  parameters: ${JSON.stringify(fn.parameters || {})}`;
    });
    sections.push(
      `[Available Tools]\nYou have access to the following tools. To call a tool, respond ONLY with one or more fenced code blocks in this exact format (keep valid JSON with escaped \\n inside strings):\n\`\`\`tool_call\n{"name": "<tool_name>", "arguments": {<args>}}\n\`\`\`\nAvailable tools:\n${toolDefs.join('\n')}`
    );
  }
  if (conversationParts.length > 0) {
    sections.push(conversationParts.join('\n\n'));
  }

  return sections.join('\n\n');
}

function safeJsonParse(str) {
  if (typeof str !== 'string') return str ?? {};
  try {
    return JSON.parse(str);
  } catch {
    return str;
  }
}

function sanitizeJsonNewlines(raw = '') {
  // Escape literal control characters inside JSON string literals (common when web UIs wrap prose)
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
    }
    out += ch;
  }
  return out;
}

function tryParseToolJson(rawJson = '') {
  const attempts = [
    rawJson,
    sanitizeJsonNewlines(rawJson),
    sanitizeJsonNewlines(rawJson).replace(/,\s*([}\]])/g, '$1')
  ];
  for (const candidate of attempts) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && parsed.name) return parsed;
    } catch {
      // Try next repair pass
    }
  }
  return null;
}

function extractBalancedJsonObjects(text = '') {
  const results = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '{') {
      let depth = 0;
      let inString = false;
      let escaped = false;
      const start = i;
      for (let j = i; j < text.length; j++) {
        const ch = text[j];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\' && inString) {
          escaped = true;
          continue;
        }
        if (ch === '"') {
          inString = !inString;
          continue;
        }
        if (!inString) {
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) {
              results.push(text.slice(start, j + 1));
              i = j;
              break;
            }
          }
        }
      }
    }
    i++;
  }
  return results;
}

export function extractToolCalls(text = '') {
  const patterns = [
    /```tool_call\s*([\s\S]*?)\s*```/gi,
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /```json\s*(\{\s*"name"\s*:\s*"[^"]+"[\s\S]*?\})\s*```/gi
  ];
  const calls = [];
  const matchedBlocks = [];

  for (const regex of patterns) {
    let match;
    while ((match = regex.exec(text)) !== null) {
      const parsed = tryParseToolJson(match[1]);
      if (parsed && parsed.name) {
        matchedBlocks.push(match[0]);
        calls.push({
          id: `call_${Math.random().toString(36).slice(2, 10)}`,
          type: 'function',
          function: {
            name: String(parsed.name),
            arguments: typeof parsed.arguments === 'string'
              ? parsed.arguments
              : JSON.stringify(parsed.arguments || {})
          }
        });
      }
    }
    if (calls.length > 0) break;
  }

  // Fallback: balanced-brace scan for standalone {"name": ..., "arguments": ...} objects
  if (calls.length === 0) {
    for (const candidate of extractBalancedJsonObjects(text)) {
      if (!/"name"\s*:/.test(candidate)) continue;
      const parsed = tryParseToolJson(candidate);
      if (parsed && parsed.name && parsed.arguments !== undefined) {
        matchedBlocks.push(candidate);
        calls.push({
          id: `call_${Math.random().toString(36).slice(2, 10)}`,
          type: 'function',
          function: {
            name: String(parsed.name),
            arguments: typeof parsed.arguments === 'string'
              ? parsed.arguments
              : JSON.stringify(parsed.arguments || {})
          }
        });
      }
    }
  }

  let cleanText = text;
  for (const block of matchedBlocks) {
    cleanText = cleanText.replace(block, '');
  }
  cleanText = cleanText.trim();
  return { toolCalls: calls, cleanText };
}

function extractTextContent(content) {
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text)
      .join('\n');
  }
  return '';
}

export function extractImagesFromMessages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  // Extract data-URL images from the latest user message
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== 'user' || !Array.isArray(msg.content)) continue;
    const images = [];
    for (const part of msg.content) {
      const url = part?.type === 'image_url' ? part.image_url?.url : null;
      if (typeof url === 'string' && url.startsWith('data:image/')) {
        const match = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/);
        images.push({
          dataUrl: url,
          mimeType: match ? match[1] : 'image/png'
        });
      }
    }
    return images;
  }
  return [];
}

export function estimateTokens(text = '') {
  return Math.max(1, Math.ceil(text.length / 4));
}

export function formatModelsResponse(connectedTabs = {}) {
  const now = Math.floor(Date.now() / 1000);
  const seenIds = new Set();
  const data = [];

  for (const provider of Object.values(PROVIDERS)) {
    const tabs = connectedTabs[provider.id] || [];
    const activeModels = tabs
      .map((t) => t.activeModel)
      .filter(Boolean);
    const modelMap = new Map();
    for (const name of activeModels) {
      modelMap.set(name.toLowerCase(), { name, locked: false });
    }
    for (const t of tabs) {
      for (const item of (Array.isArray(t.discoveredModels) ? t.discoveredModels : [])) {
        const obj = typeof item === 'string' ? { name: item, locked: false } : item;
        if (!obj || !obj.name) continue;
        const key = obj.name.toLowerCase();
        if (!modelMap.has(key)) {
          modelMap.set(key, { name: obj.name, locked: Boolean(obj.locked) });
        }
      }
    }
    const discoveredModels = Array.from(modelMap.values());

    seenIds.add(provider.id);
    data.push({
      id: provider.id,
      object: 'model',
      created: now,
      owned_by: 'freerouter',
      metadata: {
        name: provider.name,
        connected: tabs.length > 0,
        tab_count: tabs.length,
        active_model: activeModels[0] || null,
        discovered_models: discoveredModels,
        aliases: provider.aliases
      }
    });

    // Auto-register live discovered models as OpenAI model IDs (e.g. "gemini/4-hydrogen")
    for (const item of discoveredModels) {
      const slug = `${provider.id}/${String(item.name).trim().toLowerCase().replace(/\s+/g, '-')}`;
      if (seenIds.has(slug)) continue;
      seenIds.add(slug);
      data.push({
        id: slug,
        object: 'model',
        created: now,
        owned_by: provider.id,
        metadata: {
          name: `${provider.name} — ${item.name}`,
          provider: provider.id,
          sub_model: item.name,
          locked: Boolean(item.locked),
          connected: tabs.length > 0,
          auto_discovered: true
        }
      });
    }
  }

  data.push({
    id: 'consensus',
    object: 'model',
    created: now,
    owned_by: 'freerouter',
    metadata: {
      name: 'Multi-Model Consensus',
      connected: Object.values(connectedTabs).some((tabs) => tabs.length > 0),
      tab_count: Object.values(connectedTabs).reduce((acc, tabs) => acc + tabs.length, 0),
      aliases: ['consensus']
    }
  });

  return {
    object: 'list',
    data
  };
}

export function formatChatCompletionChunk({ id, model, deltaContent, role, finishReason = null }) {
  const delta = {};
  if (role) delta.role = role;
  if (typeof deltaContent === 'string' && deltaContent.length > 0) {
    delta.content = deltaContent;
  }

  return {
    id,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: finishReason
      }
    ]
  };
}

export function formatChatCompletionResponse({ id, model, prompt, content, toolCalls = [] }) {
  const promptTokens = estimateTokens(prompt);
  const completionTokens = estimateTokens(content);
  const hasTools = Array.isArray(toolCalls) && toolCalls.length > 0;

  return {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: hasTools
          ? {
              role: 'assistant',
              content: content || null,
              tool_calls: toolCalls
            }
          : {
              role: 'assistant',
              content
            },
        finish_reason: hasTools ? 'tool_calls' : 'stop'
      }
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens
    }
  };
}

