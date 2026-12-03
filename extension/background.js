const DEFAULT_WS_PORT = 9450;

const PROVIDER_PATTERNS = [
  { id: 'chatgpt', match: (url) => url.includes('chatgpt.com') || url.includes('chat.openai.com') },
  { id: 'claude', match: (url) => url.includes('claude.ai') },
  { id: 'gemini', match: (url) => url.includes('gemini.google.com') },
  { id: 'deepseek', match: (url) => url.includes('chat.deepseek.com') },
  { id: 'perplexity', match: (url) => url.includes('perplexity.ai') }
];

let ws = null;
let wsPort = DEFAULT_WS_PORT;
let reconnectTimer = null;
let isConnecting = false;
const requestTabMap = new Map(); // requestId -> tabId
const cachedModelsByTab = new Map(); // tabId -> model[]
let cachedModelsByProvider = {}; // persisted in chrome.storage.local

async function loadCachedModels() {
  try {
    const data = await chrome.storage.local.get(['cachedModelsByProvider']);
    if (data && data.cachedModelsByProvider && typeof data.cachedModelsByProvider === 'object') {
      cachedModelsByProvider = data.cachedModelsByProvider;
    }
  } catch {
    // Ignore storage errors
  }
}

async function saveCachedModels() {
  try {
    await chrome.storage.local.set({ cachedModelsByProvider });
  } catch {
    // Ignore storage errors
  }
}

function detectProviderFromUrl(url = '') {
  const lower = url.toLowerCase();
  for (const p of PROVIDER_PATTERNS) {
    if (p.match(lower)) return p.id;
  }
  return null;
}

async function getWsPort() {
  try {
    const data = await chrome.storage.local.get(['wsPort']);
    if (data && data.wsPort) {
      wsPort = Number(data.wsPort) || DEFAULT_WS_PORT;
    }
  } catch {
    wsPort = DEFAULT_WS_PORT;
  }
  return wsPort;
}

async function scanAndRegisterTabs({ openMenu = false } = {}) {
  await loadCachedModels();
  const tabs = await chrome.tabs.query({});
  const tabsByProvider = {};
  let cacheDirty = false;

  const matched = tabs.filter((tab) => tab.url && tab.id && detectProviderFromUrl(tab.url));

  await Promise.all(
    matched.map(async (tab) => {
      const provider = detectProviderFromUrl(tab.url);
      let activeModel = null;
      let discoveredModels = [];

      try {
        let res;
        try {
          res = await chrome.tabs.sendMessage(tab.id, {
            type: 'GET_TAB_MODELS',
            openMenu
          });
        } catch {
          // Auto-inject content scripts into already-open tabs after extension reload
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ['adapters.js', 'content.js']
          });
          res = await chrome.tabs.sendMessage(tab.id, {
            type: 'GET_TAB_MODELS',
            openMenu
          });
        }
        if (res && res.ok) {
          activeModel = res.activeModel || null;
          const fresh = Array.isArray(res.discoveredModels) ? res.discoveredModels : [];
          if (openMenu && fresh.length > 0) {
            cachedModelsByTab.set(tab.id, fresh);
            cachedModelsByProvider[provider] = fresh;
            cacheDirty = true;
          }
          const cached = cachedModelsByTab.get(tab.id) || cachedModelsByProvider[provider] || [];
          const byName = new Map();
          const addModel = (item) => {
            if (!item) return;
            const obj = typeof item === 'string' ? { name: item, locked: false } : item;
            if (!obj.name) return;
            const key = obj.name.toLowerCase();
            if (!byName.has(key)) byName.set(key, { name: obj.name, locked: Boolean(obj.locked) });
          };
          if (activeModel) addModel({ name: activeModel, locked: false });
          fresh.forEach(addModel);
          cached.forEach(addModel);
          discoveredModels = Array.from(byName.values());
        }
      } catch {
        // Content script may not be injected yet; fall back to persisted provider cache
        discoveredModels = cachedModelsByProvider[provider] || [];
      }

      if (!tabsByProvider[provider]) tabsByProvider[provider] = [];
      tabsByProvider[provider].push({
        tabId: tab.id,
        title: tab.title || provider,
        url: tab.url,
        active: Boolean(tab.active),
        activeModel,
        discoveredModels
      });
    })
  );

  if (cacheDirty) {
    await saveCachedModels();
  }

  sendWs({
    type: 'REGISTER_TABS',
    tabsByProvider
  });

  return tabsByProvider;
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    return true;
  }
  return false;
}

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, delayMs);
}

async function connectWebSocket() {
  if (isConnecting || (ws && ws.readyState === WebSocket.OPEN)) return;
  isConnecting = true;

  const port = await getWsPort();
  const url = `ws://127.0.0.1:${port}`;

  try {
    ws = new WebSocket(url);
  } catch {
    isConnecting = false;
    scheduleReconnect(3000);
    return;
  }

  ws.onopen = async () => {
    isConnecting = false;
    await scanAndRegisterTabs();
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'PROMPT_REQUEST') {
      await handlePromptRequest(msg);
    } else if (msg.type === 'REFRESH_MODELS') {
      await scanAndRegisterTabs({ openMenu: true });
    } else if (msg.type === 'ABORT_REQUEST') {
      const tabId = requestTabMap.get(msg.requestId);
      if (tabId) {
        chrome.tabs.sendMessage(tabId, {
          type: 'ABORT_REQUEST',
          requestId: msg.requestId
        }).catch(() => {});
        requestTabMap.delete(msg.requestId);
      }
    }
  };

  ws.onclose = () => {
    isConnecting = false;
    ws = null;
    scheduleReconnect(3000);
  };

  ws.onerror = () => {
    isConnecting = false;
  };
}

async function handlePromptRequest(msg) {
  const { requestId, provider, prompt, tabId: requestedTabId } = msg;
  const tabsByProvider = await scanAndRegisterTabs();
  const candidates = tabsByProvider[provider] || [];
  const targetTab = candidates.find((t) => t.tabId === requestedTabId) || candidates[0];

  if (!targetTab) {
    sendWs({
      type: 'STREAM_ERROR',
      requestId,
      error: `No open ${provider} tab found in browser.`
    });
    return;
  }

  requestTabMap.set(requestId, targetTab.tabId);

  try {
    const payload = {
      type: 'PROMPT_REQUEST',
      requestId,
      provider,
      subModel: msg.subModel || null,
      effort: msg.effort || null,
      hasTools: Boolean(msg.hasTools),
      images: Array.isArray(msg.images) ? msg.images : [],
      prompt
    };
    try {
      await chrome.tabs.sendMessage(targetTab.tabId, payload);
    } catch {
      await chrome.scripting.executeScript({
        target: { tabId: targetTab.tabId },
        files: ['adapters.js', 'content.js']
      });
      await chrome.tabs.sendMessage(targetTab.tabId, payload);
    }
  } catch (err) {
    requestTabMap.delete(requestId);
    sendWs({
      type: 'STREAM_ERROR',
      requestId,
      error: `Failed to reach content script in ${provider} tab. Try refreshing the ${provider} tab. (${err.message})`
    });
  }
}

// Relay streaming messages from content scripts back to local WebSocket server
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'STREAM_CHUNK' || msg.type === 'STREAM_DONE' || msg.type === 'STREAM_ERROR') {
    if (msg.type === 'STREAM_DONE' || msg.type === 'STREAM_ERROR') {
      requestTabMap.delete(msg.requestId);
    }
    sendWs(msg);
    sendResponse({ ok: true });
    return;
  }

  if (msg.type === 'GET_POPUP_STATUS') {
    scanAndRegisterTabs().then((tabsByProvider) => {
      sendResponse({
        connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
        wsPort,
        tabsByProvider
      });
    });
    return true;
  }

  if (msg.type === 'RECONNECT_WS') {
    if (typeof msg.wsPort === 'number' && msg.wsPort > 0) {
      wsPort = msg.wsPort;
      chrome.storage.local.set({ wsPort });
    }
    if (ws) {
      ws.close();
      ws = null;
    }
    connectWebSocket().then(() => {
      sendResponse({ ok: true });
    });
    return true;
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') {
    scanAndRegisterTabs();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  cachedModelsByTab.delete(tabId);
  scanAndRegisterTabs();
});

// Keepalive alarm for MV3 service worker
chrome.alarms.create('freerouter-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'freerouter-keepalive') {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectWebSocket();
    } else {
      sendWs({ type: 'PING' });
    }
  }
});

connectWebSocket();

