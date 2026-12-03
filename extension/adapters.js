(() => {
  const ADAPTERS = {
    chatgpt: {
      id: 'chatgpt',
      name: 'ChatGPT',
      inputSelectors: [
        '#prompt-textarea',
        'div[contenteditable="true"][id="prompt-textarea"]',
        'textarea[data-id="root"]',
        'div[contenteditable="true"]'
      ],
      sendButtonSelectors: [
        'button[data-testid="send-button"]',
        'button[aria-label*="Send prompt"]',
        'button[aria-label*="Send"]'
      ],
      stopButtonSelectors: [
        'button[data-testid="stop-button"]',
        'button[aria-label*="Stop generating" i]',
        'button[aria-label*="Stop streaming" i]',
        'button[aria-label*="Stop" i]'
      ],
      responseSelectors: [
        '[data-dil-response]',
        '[data-dil-message-id]',
        '[data-message-author-role="assistant"] .markdown',
        '[data-message-author-role="assistant"]',
        'article[data-turn="assistant"] .markdown',
        'article[data-turn="assistant"]',
        '[data-testid^="conversation-turn-"] .markdown',
        'main div.markdown.prose',
        'main .markdown',
        'main .prose',
        '.markdown',
        '.prose'
      ],
      modelButtonSelectors: [
        'button[data-testid="model-switcher-dropdown-button"]',
        'button[aria-label*="Model selector" i]'
      ],
      modelOptionSelectors: [
        '[role="menuitemradio"]',
        '[role="menuitem"]',
        '[role="option"]'
      ]
    },
    claude: {
      id: 'claude',
      name: 'Claude',
      inputSelectors: [
        'div.ProseMirror[contenteditable="true"]',
        'fieldset div[contenteditable="true"]',
        'div[contenteditable="true"]'
      ],
      sendButtonSelectors: [
        'button[aria-label="Send Message"]',
        'button[aria-label*="Send message"]',
        'button[aria-label*="Send"]'
      ],
      stopButtonSelectors: [
        'button[aria-label="Stop Response"]',
        'button[aria-label*="Stop"]'
      ],
      responseSelectors: [
        '[data-is-streaming] .font-claude-message',
        '.font-claude-message',
        '[data-testid="assistant-message"]'
      ],
      modelButtonSelectors: [
        'button[data-testid="model-selector-dropdown"]',
        'button[aria-label*="Select model" i]'
      ],
      modelOptionSelectors: [
        '[role="menuitemradio"], [role="menuitem"], [role="option"]'
      ]
    },
    gemini: {
      id: 'gemini',
      name: 'Gemini',
      inputSelectors: [
        'rich-textarea div[contenteditable="true"]',
        'div.ql-editor[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'textarea'
      ],
      sendButtonSelectors: [
        'button.send-button',
        'button[aria-label*="Send message"]',
        'button[aria-label*="Send"]',
        'button[mattooltip*="Send"]'
      ],
      stopButtonSelectors: [
        'button[aria-label*="Stop" i]',
        'button[mattooltip*="Stop" i]',
        'button.stop-button',
        '[data-test-id="stop-button"]',
        'button:has(mat-icon[fonticon="stop"])',
        'button:has(mat-icon[data-mat-icon-name="stop"])'
      ],
      responseSelectors: [
        'model-response message-content .markdown',
        'model-response .markdown',
        'model-response message-content',
        '.model-response-text'
      ],
      modelButtonSelectors: [
        'button[aria-label*="Open mode picker" i]',
        'bard-mode-switcher button',
        'button[data-test-id="bard-mode-menu-button"]',
        '.model-picker-button',
        'button.input-area-switch',
        '[data-test-id="model-selector-button"]'
      ],
      modelOptionSelectors: [
        '[role="menuitemradio"]',
        '[role="menuitem"]',
        '[role="option"]',
        'button.mat-mdc-menu-item',
        '.cdk-overlay-container button'
      ]
    },
    deepseek: {
      id: 'deepseek',
      name: 'DeepSeek',
      inputSelectors: [
        'textarea#chat-input',
        'textarea[placeholder*="Message"]',
        'textarea',
        'div[contenteditable="true"]'
      ],
      sendButtonSelectors: [
        'div[role="button"][aria-disabled="false"]:has(svg)',
        'button[aria-label*="Send"]',
        'button[type="submit"]'
      ],
      stopButtonSelectors: [
        'button[aria-label*="Stop"]',
        'div[role="button"][aria-label*="Stop"]'
      ],
      responseSelectors: [
        '.ds-markdown',
        '[class*="assistant"] .markdown-body',
        '.markdown-body'
      ],
      modelButtonSelectors: [
        'button[aria-label*="DeepThink" i]',
        '.ds-model-selector'
      ],
      modelOptionSelectors: [
        '[role="menuitemradio"]',
        '[role="menuitem"]',
        '[role="option"]'
      ]
    },
    perplexity: {
      id: 'perplexity',
      name: 'Perplexity',
      inputSelectors: [
        'textarea[placeholder*="Ask"]',
        'textarea',
        'div[contenteditable="true"]'
      ],
      sendButtonSelectors: [
        'button[aria-label="Submit"]',
        'button[aria-label*="Submit"]',
        'button[aria-label*="Send"]'
      ],
      stopButtonSelectors: [
        'button[aria-label*="Stop"]'
      ],
      responseSelectors: [
        '.prose',
        '[dir="auto"].prose'
      ],
      modelButtonSelectors: [
        'button[aria-label="Model"]',
        'button[aria-label*="Model" i]',
        'button[data-testid="model-selector"]'
      ],
      modelOptionSelectors: [
        '[role="dialog"] button.interactable',
        '[role="dialog"] button',
        '[role="menuitemradio"], [role="menuitem"], [role="option"]'
      ]
    }
  };

  function detectProvider(hostname = window.location.hostname) {
    const h = hostname.toLowerCase();
    if (h.includes('chatgpt.com') || h.includes('chat.openai.com')) return 'chatgpt';
    if (h.includes('claude.ai')) return 'claude';
    if (h.includes('gemini.google.com')) return 'gemini';
    if (h.includes('deepseek.com')) return 'deepseek';
    if (h.includes('perplexity.ai')) return 'perplexity';
    return null;
  }

  function queryFirst(selectors) {
    for (const sel of selectors) {
      try {
        const el = document.querySelector(sel);
        if (el) return el;
      } catch {
        // Ignore unsupported selector syntax
      }
    }
    return null;
  }

  function queryAllResponses(adapter) {
    for (const sel of adapter.responseSelectors) {
      try {
        const list = document.querySelectorAll(sel);
        if (list.length > 0) return Array.from(list);
      } catch {
        // Ignore
      }
    }
    return [];
  }

  window.__WEB_LLM_PROXY_ADAPTERS__ = {
    ADAPTERS,
    detectProvider,
    queryFirst,
    queryAllResponses
  };
})();

