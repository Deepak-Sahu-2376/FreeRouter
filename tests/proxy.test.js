import assert from 'node:assert/strict';
import test from 'node:test';
import WebSocket from 'ws';
import { createHttpServer } from '../server/app.js';
import { BridgeManager } from '../server/bridge.js';
import { getConfig, parseCliArgs } from '../server/config.js';
import { extractImagesFromMessages, extractToolCalls, messagesToPrompt } from '../server/openai.js';

async function startTestStack() {
  const bridge = new BridgeManager({ host: '127.0.0.1', port: 0, requestTimeoutMs: 5000 });
  await bridge.start();
  const httpServer = createHttpServer({ bridge, host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const httpAddr = httpServer.address();
  const baseUrl = `http://127.0.0.1:${httpAddr.port}`;
  const wsUrl = `ws://127.0.0.1:${bridge.port}`;

  return {
    bridge,
    httpServer,
    baseUrl,
    wsUrl,
    async close() {
      await bridge.stop();
      await new Promise((resolve) => httpServer.close(resolve));
    }
  };
}

function connectMockExtension(wsUrl, tabsByProvider) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'REGISTER_TABS', tabsByProvider }));
      // Allow a tick for server to process REGISTER_TABS
      setTimeout(() => resolve(ws), 30);
    });
    ws.once('error', reject);
  });
}

test('security guardrail rejects non-localhost HOST', () => {
  const prev = process.env.HOST;
  process.env.HOST = '0.0.0.0';
  try {
    assert.throws(() => getConfig([]), /Security guardrail/);
  } finally {
    if (prev === undefined) delete process.env.HOST;
    else process.env.HOST = prev;
  }
});

test('parseCliArgs and getConfig support --port, --ws-port, --timeout, and --help', () => {
  const parsed = parseCliArgs(['--port', '8787', '--ws-port=9455', '--timeout', '60000', '--help']);
  assert.equal(parsed.httpPort, 8787);
  assert.equal(parsed.wsPort, 9455);
  assert.equal(parsed.requestTimeoutMs, 60000);
  assert.equal(parsed.help, true);

  const cfg = getConfig(['-p', '9000', '--ws-port', '9451']);
  assert.equal(cfg.httpPort, 9000);
  assert.equal(cfg.httpPortExplicit, true);
  assert.equal(cfg.wsPort, 9451);
});

test('messagesToPrompt formats single and multi-turn messages', () => {
  assert.equal(messagesToPrompt([{ role: 'user', content: 'Hello' }]), 'Hello');
  const multi = messagesToPrompt([
    { role: 'system', content: 'Be concise.' },
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello!' },
    { role: 'user', content: 'How are you?' }
  ]);
  assert.match(multi, /\[System Instructions\]\nBe concise\./);
  assert.match(multi, /User:\nHow are you\?/);
});

test('health, models, and 503 when extension is disconnected', async () => {
  const stack = await startTestStack();
  try {
    const healthRes = await fetch(`${stack.baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.bridgeConnected, false);

    const chatRes = await fetch(`${stack.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'chatgpt',
        messages: [{ role: 'user', content: 'Hi' }]
      })
    });
    assert.equal(chatRes.status, 503);
  } finally {
    await stack.close();
  }
});

test('non-streaming OpenAI chat completion via mock extension', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    chatgpt: [{ tabId: 101, title: 'ChatGPT', url: 'https://chatgpt.com/' }]
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      assert.equal(msg.provider, 'chatgpt');
      assert.equal(msg.prompt, 'Say pong');
      ws.send(JSON.stringify({ type: 'STREAM_CHUNK', requestId: msg.requestId, text: 'Po' }));
      ws.send(JSON.stringify({ type: 'STREAM_CHUNK', requestId: msg.requestId, text: 'Pong!' }));
      ws.send(JSON.stringify({ type: 'STREAM_DONE', requestId: msg.requestId, text: 'Pong!' }));
    }
  });

  try {
    const modelsRes = await fetch(`${stack.baseUrl}/v1/models`);
    const models = await modelsRes.json();
    const gpt = models.data.find((m) => m.id === 'chatgpt');
    assert.equal(gpt.metadata.connected, true);

    const res = await fetch(`${stack.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o',
        messages: [{ role: 'user', content: 'Say pong' }]
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.object, 'chat.completion');
    assert.equal(data.model, 'chatgpt');
    assert.equal(data.choices[0].message.content, 'Pong!');
  } finally {
    ws.close();
    await stack.close();
  }
});

test('streaming SSE OpenAI chat completion', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    claude: [{ tabId: 202, title: 'Claude', url: 'https://claude.ai/' }]
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      ws.send(JSON.stringify({ type: 'STREAM_CHUNK', requestId: msg.requestId, delta: 'Hello ' }));
      ws.send(JSON.stringify({ type: 'STREAM_CHUNK', requestId: msg.requestId, delta: 'world' }));
      ws.send(JSON.stringify({ type: 'STREAM_DONE', requestId: msg.requestId, text: 'Hello world' }));
    }
  });

  try {
    const res = await fetch(`${stack.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude',
        stream: true,
        messages: [{ role: 'user', content: 'Greet me' }]
      })
    });
    assert.equal(res.status, 200);
    const rawSse = await res.text();
    assert.match(rawSse, /"content":"Hello "/);
    assert.match(rawSse, /"content":"world"/);
    assert.match(rawSse, /data: \[DONE\]/);
  } finally {
    ws.close();
    await stack.close();
  }
});

test('multi-model consensus fans out to multiple providers', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    chatgpt: [{ tabId: 1, title: 'ChatGPT', url: 'https://chatgpt.com/' }],
    gemini: [{ tabId: 2, title: 'Gemini', url: 'https://gemini.google.com/' }]
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      const reply = msg.provider === 'chatgpt' ? 'Answer A' : 'Answer B';
      ws.send(JSON.stringify({ type: 'STREAM_DONE', requestId: msg.requestId, text: reply }));
    }
  });

  try {
    const res = await fetch(`${stack.baseUrl}/v1/consensus`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Compare',
        providers: ['chatgpt', 'gemini'],
        stream: false
      })
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.results.length, 2);
    assert.deepEqual(
      body.results.map((r) => [r.provider, r.text]),
      [
        ['chatgpt', 'Answer A'],
        ['gemini', 'Answer B']
      ]
    );
  } finally {
    ws.close();
    await stack.close();
  }
});

test('auto-discovered sub-models appear in /v1/models and route subModel', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    gemini: [
      {
        tabId: 303,
        title: 'Google Gemini',
        url: 'https://gemini.google.com/app',
        activeModel: 'Hydrogen',
        discoveredModels: ['Hydrogen', '4 Neon']
      }
    ]
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      assert.equal(msg.provider, 'gemini');
      assert.equal(msg.subModel, '4-neon');
      assert.equal(msg.effort, 'high');
      ws.send(JSON.stringify({ type: 'STREAM_DONE', requestId: msg.requestId, text: 'Neon reply' }));
    }
  });

  try {
    const modelsRes = await fetch(`${stack.baseUrl}/v1/models`);
    const models = await modelsRes.json();
    const ids = models.data.map((m) => m.id);
    assert.ok(ids.includes('gemini/hydrogen'));
    assert.ok(ids.includes('gemini/4-neon'));

    const res = await fetch(`${stack.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini/4-neon',
        reasoning_effort: 'high',
        messages: [{ role: 'user', content: 'Test sub-model' }]
      })
    });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.choices[0].message.content, 'Neon reply');
  } finally {
    ws.close();
    await stack.close();
  }
});

test('extractToolCalls handles fenced tool_call blocks and raw newlines', () => {
  const raw = '```tool_call\n{"name": "write", "arguments": {"path": "/tmp/a.html", "content": "<html>\n<body>Hi</body>\n</html>"}}\n```';
  const { toolCalls, cleanText } = extractToolCalls(raw);
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].function.name, 'write');
  const args = JSON.parse(toolCalls[0].function.arguments);
  assert.equal(args.path, '/tmp/a.html');
  assert.match(args.content, /<body>Hi<\/body>/);
  assert.equal(cleanText, '');
});

test('OpenAI tool_calls middleware injects tools and parses <tool_call> blocks', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    gemini: [{ tabId: 404, title: 'Gemini', url: 'https://gemini.google.com/app' }]
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      assert.match(msg.prompt, /\[Available Tools\]/);
      assert.match(msg.prompt, /bash/);
      ws.send(
        JSON.stringify({
          type: 'STREAM_DONE',
          requestId: msg.requestId,
          text: '<tool_call>{"name":"bash","arguments":{"command":"ls ~/Desktop"}}</tool_call>'
        })
      );
    }
  });

  try {
    const res = await fetch(`${stack.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini',
        stream: true,
        tools: [
          {
            type: 'function',
            function: {
              name: 'bash',
              description: 'Run shell command',
              parameters: { type: 'object', properties: { command: { type: 'string' } } }
            }
          }
        ],
        messages: [{ role: 'user', content: 'List my Desktop' }]
      })
    });
    assert.equal(res.status, 200);
    const sse = await res.text();
    assert.match(sse, /"tool_calls"/);
    assert.match(sse, /"name":"bash"/);
    assert.match(sse, /"finish_reason":"tool_calls"/);
  } finally {
    ws.close();
    await stack.close();
  }
});

test('extractToolCalls repairs trailing commas and extracts multiple Code snippet objects', () => {
  const raw = '```json\n{"name": "read", "arguments": {"path": "/tmp/a.txt",}}\n```';
  const { toolCalls } = extractToolCalls(raw);
  assert.equal(toolCalls.length, 1);
  assert.equal(toolCalls[0].function.name, 'read');
  assert.deepEqual(JSON.parse(toolCalls[0].function.arguments), { path: '/tmp/a.txt' });

  const multi =
    'Code snippet\n{"name": "write", "arguments": {"path": "/tmp/fib.py", "content": "print(1)"}}\n\n' +
    'Code snippet\n{"name": "shell", "arguments": {"command": "python3 /tmp/fib.py"}}';
  const resMulti = extractToolCalls(multi);
  assert.equal(resMulti.toolCalls.length, 2);
  assert.equal(resMulti.toolCalls[0].function.name, 'write');
  assert.equal(resMulti.toolCalls[1].function.name, 'shell');

  const imgs = extractImagesFromMessages([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Describe this' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } }
      ]
    }
  ]);
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0].mimeType, 'image/png');
});

test('multi-tab pool dispatches concurrently across idle tabs and delta prompting omits repeated prefix', async () => {
  const stack = await startTestStack();
  const ws = await connectMockExtension(stack.wsUrl, {
    gemini: [
      { tabId: 10, title: 'Gemini 1', url: 'https://gemini.google.com/app' },
      { tabId: 11, title: 'Gemini 2', url: 'https://gemini.google.com/app' }
    ]
  });

  const seen = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'PROMPT_REQUEST') {
      seen.push({ tabId: msg.tabId, prompt: msg.prompt });
      // Delay slightly so second concurrent request sees tab 10 as busy and picks tab 11
      setTimeout(() => {
        ws.send(JSON.stringify({ type: 'STREAM_DONE', requestId: msg.requestId, text: `ok-${msg.tabId}` }));
      }, 40);
    }
  });

  try {
    // 1. Concurrent dispatch across 2 tabs
    const [r1, r2] = await Promise.all([
      fetch(`${stack.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gemini', messages: [{ role: 'user', content: 'Req 1' }] })
      }).then((r) => r.json()),
      fetch(`${stack.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gemini', messages: [{ role: 'user', content: 'Req 2' }] })
      }).then((r) => r.json())
    ]);
    assert.notEqual(r1.choices[0].message.content, r2.choices[0].message.content);

    // 2. Delta prompting on same tab (pin tabId=10 via bridge directly)
    seen.length = 0;
    const baseMsgs = [
      { role: 'system', content: 'UNIQUE_SYSTEM_PROMPT' },
      { role: 'user', content: 'Turn 1' }
    ];
    await stack.bridge.sendPrompt({ provider: 'gemini', tabId: 10, messages: baseMsgs });
    await stack.bridge.sendPrompt({
      provider: 'gemini',
      tabId: 10,
      messages: [
        ...baseMsgs,
        { role: 'assistant', content: 'ok-10' },
        { role: 'user', content: 'Turn 2' }
      ]
    });

    assert.equal(seen.length, 2);
    assert.match(seen[0].prompt, /UNIQUE_SYSTEM_PROMPT/);
    assert.doesNotMatch(seen[1].prompt, /UNIQUE_SYSTEM_PROMPT/);
    assert.match(seen[1].prompt, /Turn 2/);
  } finally {
    ws.close();
    await stack.close();
  }
});

