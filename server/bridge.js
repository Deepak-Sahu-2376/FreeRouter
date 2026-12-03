import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocketServer } from 'ws';
import { messagesToPrompt } from './openai.js';

export class BridgeManager extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 9450, requestTimeoutMs = 180000 } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.requestTimeoutMs = requestTimeoutMs;
    this.wss = null;
    this.clients = new Map(); // clientId -> { ws, tabsByProvider, connectedAt }
    this.pendingRequests = new Map(); // requestId -> { clientId, provider, onDelta, onDone, onError, timer, fullText }
    this.tabQueues = new Map(); // `${clientId}:${tabId}` -> Promise tail
    this.busyTabs = new Set(); // `${clientId}:${tabId}` currently executing
    this.tabSessions = new Map(); // `${clientId}:${tabId}` -> { signatures: string[] }
  }

  async start() {
    if (this.wss) return;

    await new Promise((resolve, reject) => {
      const wss = new WebSocketServer({ host: this.host, port: this.port });
      wss.once('listening', () => {
        const addr = wss.address();
        this.port = typeof addr === 'object' && addr ? addr.port : this.port;
        this.wss = wss;
        resolve();
      });
      wss.once('error', reject);

      wss.on('connection', (ws) => this.#handleConnection(ws));
    });
  }

  async stop() {
    for (const [requestId, pending] of this.pendingRequests.entries()) {
      clearTimeout(pending.timer);
      pending.onError(new Error('Bridge server shutting down'));
      this.pendingRequests.delete(requestId);
    }

    if (this.wss) {
      for (const { ws } of this.clients.values()) {
        ws.terminate();
      }
      this.clients.clear();
      await new Promise((resolve) => this.wss.close(resolve));
      this.wss = null;
    }
  }

  #handleConnection(ws) {
    const clientId = randomUUID();
    this.clients.set(clientId, {
      ws,
      tabsByProvider: {},
      connectedAt: new Date().toISOString()
    });
    this.emit('status_change', this.getStatus());

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.#handleMessage(clientId, msg);
    });

    ws.on('close', () => {
      this.clients.delete(clientId);
      for (const [requestId, pending] of this.pendingRequests.entries()) {
        if (pending.clientId === clientId) {
          clearTimeout(pending.timer);
          pending.onError(new Error('Browser extension disconnected mid-stream'));
          this.pendingRequests.delete(requestId);
        }
      }
      this.emit('status_change', this.getStatus());
    });

    ws.on('error', () => {
      // Handled by 'close'
    });
  }

  #handleMessage(clientId, msg) {
    const client = this.clients.get(clientId);
    if (!client) return;

    switch (msg.type) {
      case 'REGISTER_TABS': {
        client.tabsByProvider = msg.tabsByProvider || {};
        this.emit('status_change', this.getStatus());
        break;
      }
      case 'PING': {
        this.#sendJson(client.ws, { type: 'PONG', ts: Date.now() });
        break;
      }
      case 'STREAM_CHUNK': {
        const pending = this.pendingRequests.get(msg.requestId);
        if (!pending) return;

        // Support either incremental `delta` or full snapshot `text`
        let delta = '';
        if (typeof msg.delta === 'string') {
          delta = msg.delta;
          pending.fullText += delta;
        } else if (typeof msg.text === 'string') {
          if (msg.text.startsWith(pending.fullText)) {
            delta = msg.text.slice(pending.fullText.length);
          } else {
            delta = msg.text;
          }
          pending.fullText = msg.text;
        }

        if (delta) {
          pending.onDelta(delta, pending.fullText);
        }
        break;
      }
      case 'STREAM_DONE': {
        const pending = this.pendingRequests.get(msg.requestId);
        if (!pending) return;

        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.requestId);

        const finalText = typeof msg.text === 'string' && msg.text.length >= pending.fullText.length
          ? msg.text
          : pending.fullText;

        if (typeof msg.text === 'string' && msg.text.startsWith(pending.fullText)) {
          const tail = msg.text.slice(pending.fullText.length);
          if (tail) pending.onDelta(tail, msg.text);
        }

        pending.onDone(finalText);
        break;
      }
      case 'STREAM_ERROR': {
        const pending = this.pendingRequests.get(msg.requestId);
        if (!pending) return;

        clearTimeout(pending.timer);
        this.pendingRequests.delete(msg.requestId);
        pending.onError(new Error(msg.error || 'Unknown extension error'));
        break;
      }
      default:
        break;
    }
  }

  #sendJson(ws, payload) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  getAggregatedTabs() {
    const aggregated = {};
    for (const { tabsByProvider } of this.clients.values()) {
      for (const [provider, tabs] of Object.entries(tabsByProvider || {})) {
        if (!Array.isArray(tabs) || tabs.length === 0) continue;
        if (!aggregated[provider]) aggregated[provider] = [];
        aggregated[provider].push(...tabs);
      }
    }
    return aggregated;
  }

  getAvailableProviders() {
    return Object.keys(this.getAggregatedTabs());
  }

  getStatus() {
    const tabsByProvider = this.getAggregatedTabs();
    return {
      bridgeConnected: this.clients.size > 0,
      extensionClients: this.clients.size,
      activeRequests: this.pendingRequests.size,
      providers: tabsByProvider,
      availableProviders: Object.keys(tabsByProvider)
    };
  }

  #findTargetsForProvider(provider, requestedTabId) {
    const matches = [];
    for (const [clientId, client] of this.clients.entries()) {
      const tabs = client.tabsByProvider?.[provider];
      if (!Array.isArray(tabs) || tabs.length === 0) continue;
      for (const tab of tabs) {
        const key = `${clientId}:${tab.tabId}`;
        matches.push({ clientId, client, tab, key });
      }
    }
    if (matches.length === 0) return null;

    if (requestedTabId) {
      const exact = matches.find((m) => m.tab.tabId === requestedTabId);
      if (exact) return exact;
    }

    // Prefer an idle tab for parallel execution across multiple tabs
    const idle = matches.find((m) => !this.busyTabs.has(m.key));
    return idle || matches[0];
  }

  #buildEffectivePrompt({ tabKey, prompt, messages, tools }) {
    if (!Array.isArray(messages) || messages.length === 0) {
      return prompt;
    }

    const sigs = messages.map((m) =>
      JSON.stringify({ role: m.role, content: m.content, tool_call_id: m.tool_call_id })
    );
    const prev = this.tabSessions.get(tabKey);

    if (
      prev &&
      sigs.length > prev.signatures.length &&
      prev.signatures.every((s, idx) => s === sigs[idx])
    ) {
      const deltaMessages = messages.slice(prev.signatures.length);
      this.tabSessions.set(tabKey, { signatures: sigs });
      const deltaText = messagesToPrompt(deltaMessages, []);
      if (deltaText && deltaText.trim()) {
        return deltaText;
      }
    }

    this.tabSessions.set(tabKey, { signatures: sigs });
    return prompt || messagesToPrompt(messages, tools);
  }

  refreshModels({ timeoutMs = 2500 } = {}) {
    if (this.clients.size === 0) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.removeListener('status_change', onUpdate);
        resolve();
      };
      const onUpdate = () => {
        // Wait a tiny tick for any other extension client, then resolve
        setTimeout(done, 150);
      };
      const timer = setTimeout(done, timeoutMs);
      this.on('status_change', onUpdate);

      for (const { ws } of this.clients.values()) {
        this.#sendJson(ws, { type: 'REFRESH_MODELS' });
      }
    });
  }

  sendPrompt({ provider, subModel = null, effort = null, prompt, messages = null, tools = [], images = [], hasTools = false, tabId, signal, onDelta }) {
    if (this.clients.size === 0) {
      return Promise.reject(
        new Error(
          'No browser extension connected on ws://' +
            `${this.host}:${this.port}. Install/enable the FreeRouter Bridge extension in Chrome/Edge.`
        )
      );
    }

    const target = this.#findTargetsForProvider(provider, tabId);
    if (!target) {
      return Promise.reject(
        new Error(
          `No open "${provider}" tab found in your browser. Open ${provider} and log in, then try again.`
        )
      );
    }

    const tabKey = target.key;
    const prev = this.tabQueues.get(tabKey) || Promise.resolve();
    const run = prev
      .catch(() => {})
      .then(() => {
        const effectivePrompt = this.#buildEffectivePrompt({ tabKey, prompt, messages, tools });
        return this.#dispatchPrompt({
          target,
          provider,
          subModel,
          effort,
          prompt: effectivePrompt,
          images,
          hasTools: hasTools || (Array.isArray(tools) && tools.length > 0),
          signal,
          onDelta
        });
      });
    this.tabQueues.set(tabKey, run.catch(() => {}));
    return run;
  }

  #dispatchPrompt({ target, provider, subModel = null, effort = null, prompt, images = [], hasTools = false, signal, onDelta }) {
    return new Promise((resolve, reject) => {
      const tabKey = target.key;
      this.busyTabs.add(tabKey);

      const finishTab = () => {
        this.busyTabs.delete(tabKey);
      };

      const requestId = randomUUID();
      const timer = setTimeout(() => {
        if (!this.pendingRequests.has(requestId)) return;
        this.pendingRequests.delete(requestId);
        finishTab();
        this.#sendJson(target.client.ws, { type: 'ABORT_REQUEST', requestId, provider });
        reject(new Error(`Request to "${provider}" timed out after ${this.requestTimeoutMs}ms`));
      }, this.requestTimeoutMs);

      const onAbort = () => {
        if (!this.pendingRequests.has(requestId)) return;
        clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        finishTab();
        this.#sendJson(target.client.ws, { type: 'ABORT_REQUEST', requestId, provider });
        reject(new Error('Request aborted by client'));
      };

      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer);
          finishTab();
          reject(new Error('Request aborted by client'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.pendingRequests.set(requestId, {
        clientId: target.clientId,
        provider,
        fullText: '',
        timer,
        onDelta: (delta, fullText) => {
          if (onDelta) onDelta(delta, fullText);
        },
        onDone: (finalText) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          finishTab();
          resolve({ provider, text: finalText, requestId });
        },
        onError: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          finishTab();
          reject(err);
        }
      });

      this.#sendJson(target.client.ws, {
        type: 'PROMPT_REQUEST',
        requestId,
        provider,
        subModel,
        effort,
        hasTools,
        images,
        tabId: target.tab?.tabId,
        prompt
      });
    });
  }
}

