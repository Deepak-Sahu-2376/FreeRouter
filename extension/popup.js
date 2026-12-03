const KNOWN_PROVIDERS = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/' },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/' }
];

const statusBadge = document.getElementById('statusBadge');
const wsPortInput = document.getElementById('wsPort');
const reconnectBtn = document.getElementById('reconnectBtn');
const providersList = document.getElementById('providersList');

function renderStatus(status) {
  if (status.connected) {
    statusBadge.textContent = 'Connected';
    statusBadge.className = 'badge ok';
  } else {
    statusBadge.textContent = 'Disconnected';
    statusBadge.className = 'badge err';
  }

  if (status.wsPort) {
    wsPortInput.value = status.wsPort;
  }

  const tabsByProvider = status.tabsByProvider || {};
  providersList.innerHTML = KNOWN_PROVIDERS.map((p) => {
    const tabs = tabsByProvider[p.id] || [];
    const active = tabs.length > 0;
    return `
      <div class="row">
        <span>
          <span class="dot ${active ? 'active' : ''}"></span>
          ${p.name}
        </span>
        <span>
          ${active
            ? `<span style="color:#3fb950">${tabs.length} tab${tabs.length > 1 ? 's' : ''}</span>`
            : `<a href="${p.url}" target="_blank">Open</a>`}
        </span>
      </div>
    `;
  }).join('');
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'GET_POPUP_STATUS' }, (res) => {
    if (res) renderStatus(res);
  });
}

reconnectBtn.addEventListener('click', () => {
  const port = Number(wsPortInput.value) || 9450;
  chrome.runtime.sendMessage({ type: 'RECONNECT_WS', wsPort: port }, () => {
    setTimeout(refresh, 400);
  });
});

refresh();
setInterval(refresh, 2000);

