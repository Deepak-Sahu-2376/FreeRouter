(() => {
  if (window.__WEB_LLM_PROXY_LOADED__) return;
  window.__WEB_LLM_PROXY_LOADED__ = true;

  const { ADAPTERS, detectProvider, queryFirst, queryAllResponses } =
    window.__WEB_LLM_PROXY_ADAPTERS__ || {};

  if (!ADAPTERS) return;

  let activeJob = null;

  function cleanModelLabel(raw = '') {
    const firstLine = String(raw)
      .split('\n')
      .map((s) => s.trim())
      .find((s) => s.length > 0 && !/^(keyboard_arrow|expand_more|check|lock)/i.test(s));
    return firstLine || null;
  }

  function getActiveModel(adapter) {
    if (!adapter || !adapter.modelButtonSelectors) return null;
    const btn = queryFirst(adapter.modelButtonSelectors);
    if (!btn) return null;
    const aria = btn.getAttribute('aria-label') || '';
    const currentlyMatch = aria.match(/currently\s+(.+)$/i);
    if (currentlyMatch && currentlyMatch[1]) {
      return currentlyMatch[1].trim();
    }
    return cleanModelLabel(btn.innerText || btn.textContent || '');
  }

  async function discoverModels(adapter, openMenu = false) {
    const activeModel = getActiveModel(adapter);
    if (!openMenu || !adapter?.modelButtonSelectors) {
      return {
        activeModel,
        discoveredModels: activeModel ? [activeModel] : []
      };
    }

    const btn = queryFirst(adapter.modelButtonSelectors);
    if (!btn) {
      return {
        activeModel,
        discoveredModels: activeModel ? [activeModel] : []
      };
    }

    // Dispatch pointerdown + click so Radix/React popovers open reliably even in background tabs
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'mouse' }));
    btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    btn.click();

    const found = [];
    const seen = new Set();
    const selectors = [...(adapter.modelOptionSelectors || ['[role="menuitemradio"], [role="menuitem"], [role="option"]'])];

    // Wait up to ~700ms for Angular/React/Radix overlay menu to render
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise((r) => setTimeout(r, attempt === 0 ? 180 : 130));
      const controlsId = btn.getAttribute('aria-controls');
      const scopedSelectors = controlsId
        ? [`#${CSS.escape(controlsId)} button`, ...selectors]
        : selectors;

      for (const sel of scopedSelectors) {
        let items;
        try {
          items = document.querySelectorAll(sel);
        } catch {
          continue;
        }
        for (const item of items) {
          const rawText = String(item.innerText || '');
          const isSelected = Boolean(
            item.classList.contains('selected') ||
              item.querySelector('.selected') ||
              item.getAttribute('aria-checked') === 'true'
          );
          const hasGeminiLock = Boolean(
            adapter.id === 'gemini' && item.querySelector('gem-icon') && !isSelected
          );
          const hasSvgLock =
            hasGeminiLock ||
            Array.from(item.querySelectorAll('use')).some((u) =>
              /lock/i.test(u.getAttribute('href') || u.getAttribute('xlink:href') || '')
            ) ||
            (adapter.id === 'perplexity' && item.querySelectorAll('svg').length >= 2);
          const hasLockIcon = Boolean(
            hasSvgLock ||
              item.querySelector('[data-icon*="lock" i], svg[class*="lock" i], [aria-label*="lock" i]') ||
              Array.from(item.querySelectorAll('mat-icon')).some((m) => /lock/i.test(m.textContent || ''))
          );
          const isLocked = Boolean(
            item.getAttribute('aria-disabled') === 'true' ||
              item.disabled ||
              /\bupgrade\b/i.test(rawText) ||
              hasLockIcon
          );

          const lines = rawText
            .split('\n')
            .map((s) => s.trim())
            .filter(
              (s) =>
                s.length > 0 &&
                s.length <= 36 &&
                /[a-z0-9]/i.test(s) &&
                !/^(upgrade|pro|max|ultra|effort|low|medium|high|extra|more models|learn more|manage|settings|thinking level|access the top ai models)$/i.test(s) &&
                !/adapts to your|everyday help|deeper analysis|code and complex|most efficient|fastest for|toughest challenges|complex work|5× or more|available until|included in max/i.test(s)
            );

          const candidate = lines[0];
          if (candidate && !seen.has(candidate.toLowerCase())) {
            seen.add(candidate.toLowerCase());
            found.push({ name: candidate, locked: isLocked });
          }
        }
        if (found.length > 0) break;
      }
      if (found.length > 0) break;
    }

    // Close menu cleanly
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    if (document.querySelector(selectors[0])) {
      btn.click();
    }

    if (activeModel && !seen.has(activeModel.toLowerCase())) {
      found.unshift({ name: activeModel, locked: false });
    }

    return { activeModel, discoveredModels: found };
  }

  async function selectSubModel(adapter, subModel) {
    if (!subModel || !adapter?.modelButtonSelectors) return;
    const current = getActiveModel(adapter);
    const targetNorm = String(subModel).trim().toLowerCase().replace(/-/g, ' ');
    if (current && current.toLowerCase().includes(targetNorm)) return;

    const btn = queryFirst(adapter.modelButtonSelectors);
    if (!btn) return;
    btn.click();
    await new Promise((r) => setTimeout(r, 220));

    const selectors = adapter.modelOptionSelectors || ['[role="menuitem"]', '[role="option"]'];
    for (const sel of selectors) {
      const items = Array.from(document.querySelectorAll(sel));
      const match = items.find((item) => {
        if (item.getAttribute('aria-disabled') === 'true' || item.disabled) return false;
        const txt = String(item.innerText || '').toLowerCase();
        return txt.includes(targetNorm);
      });
      if (match) {
        match.click();
        await new Promise((r) => setTimeout(r, 220));
        return;
      }
    }

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  }

  async function selectEffort(adapter, effort) {
    if (!effort || !adapter) return;
    const target = String(effort).trim().toLowerCase();

    if (adapter.id === 'chatgpt') {
      const thinkBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        /\bthink\b/i.test((b.innerText || '') + ' ' + (b.getAttribute('aria-label') || ''))
      );
      if (thinkBtn) {
        const isPressed = thinkBtn.getAttribute('aria-pressed') === 'true';
        const wantThink = target !== 'low' && target !== 'off';
        if (wantThink !== isPressed) {
          thinkBtn.click();
          await new Promise((r) => setTimeout(r, 150));
        }
      }
      return;
    }

    if (!adapter.modelButtonSelectors) return;
    const btn = queryFirst(adapter.modelButtonSelectors);
    if (!btn) return;

    btn.click();
    await new Promise((r) => setTimeout(r, 240));

    if (adapter.id === 'gemini') {
      // Open "Thinking level" submenu if present
      const menuItems = Array.from(
        document.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"], button.mat-mdc-menu-item')
      );
      const thinkingRow = menuItems.find((el) => /thinking level/i.test(el.innerText || ''));
      if (thinkingRow) {
        thinkingRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        thinkingRow.click();
        await new Promise((r) => setTimeout(r, 240));
      }
    } else if (adapter.id === 'claude') {
      // Expand Effort submenu if collapsed
      const effortRow = Array.from(document.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')).find((el) =>
        /^effort\b/i.test((el.innerText || '').trim())
      );
      if (effortRow) {
        effortRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        effortRow.click();
        await new Promise((r) => setTimeout(r, 200));
      }
    }

    const candidates = Array.from(
      document.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="option"], button.mat-mdc-menu-item')
    );
    const match = candidates.find((el) => {
      if (el.getAttribute('aria-disabled') === 'true' || el.disabled) return false;
      const firstLine = String(el.innerText || '').split('\n')[0].trim().toLowerCase();
      return firstLine === target || firstLine.startsWith(target + ' ');
    });

    if (match) {
      match.click();
      await new Promise((r) => setTimeout(r, 200));
    }

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  }

  function isElementVisible(el) {
    if (!el) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function setInputText(inputEl, text) {
    inputEl.focus();

    if (inputEl.tagName === 'TEXTAREA' || inputEl.tagName === 'INPUT') {
      const proto = inputEl.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor && descriptor.set) {
        descriptor.set.call(inputEl, text);
      } else {
        inputEl.value = text;
      }
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }

    // contenteditable (ProseMirror, Quill, TipTap, ChatGPT div)
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(inputEl);
    selection?.removeAllRanges();
    selection?.addRange(range);

    const inserted = document.execCommand('insertText', false, text);
    if (!inserted || !inputEl.innerText.includes(text.slice(0, 10))) {
      inputEl.textContent = text;
      inputEl.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text
        })
      );
    }
  }

  function findInputElement(adapter) {
    const primary = queryFirst(adapter.inputSelectors);
    if (primary && isElementVisible(primary)) return primary;
    const fallbacks = [
      '[role="textbox"][contenteditable="true"]',
      'textarea:not([disabled])',
      'div[contenteditable="true"]'
    ];
    for (const sel of fallbacks) {
      const el = document.querySelector(sel);
      if (el && isElementVisible(el)) return el;
    }
    return primary;
  }

  function findSendButton(adapter) {
    const primary = queryFirst(adapter.sendButtonSelectors);
    if (primary && !primary.disabled && primary.getAttribute('aria-disabled') !== 'true') {
      return primary;
    }
    const fallbacks = ['button[type="submit"]', 'button[aria-label*="send" i]'];
    for (const sel of fallbacks) {
      const btn = document.querySelector(sel);
      if (btn && isElementVisible(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
        return btn;
      }
    }
    return primary;
  }

  async function pasteImages(inputEl, images = []) {
    if (!Array.isArray(images) || images.length === 0) return;
    inputEl.focus();
    for (let i = 0; i < images.length; i++) {
      try {
        const res = await fetch(images[i].dataUrl);
        const blob = await res.blob();
        const ext = (images[i].mimeType || 'image/png').split('/')[1] || 'png';
        const file = new File([blob], `image-${i + 1}.${ext}`, { type: images[i].mimeType || 'image/png' });
        const dt = new DataTransfer();
        dt.items.add(file);
        inputEl.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          })
        );
      } catch {
        // Ignore single image paste failure
      }
    }
    await new Promise((r) => setTimeout(r, 450));
  }

  function triggerSend(adapter, inputEl) {
    const sendBtn = findSendButton(adapter);
    if (sendBtn && !sendBtn.disabled && sendBtn.getAttribute('aria-disabled') !== 'true') {
      sendBtn.click();
      return true;
    }

    // Fallback: press Enter without Shift
    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true
    });
    inputEl.dispatchEvent(enterEvent);
    return true;
  }

  function cleanupActiveJob() {
    if (!activeJob) return;
    activeJob.observer?.disconnect();
    if (activeJob.pollTimer) clearInterval(activeJob.pollTimer);
    if (activeJob.settleTimer) clearTimeout(activeJob.settleTimer);
    activeJob = null;
  }

  async function startStreamingJob({ requestId, provider, subModel, effort, hasTools = false, images = [], prompt }) {
    if (activeJob && activeJob.requestId !== requestId) {
      chrome.runtime.sendMessage({
        type: 'STREAM_ERROR',
        requestId: activeJob.requestId,
        error: 'Superseded by a newer request on this tab'
      });
    }
    cleanupActiveJob();

    const adapter = ADAPTERS[provider];
    if (!adapter) {
      chrome.runtime.sendMessage({
        type: 'STREAM_ERROR',
        requestId,
        error: `No DOM adapter found for provider "${provider}"`
      });
      return;
    }

    if (subModel) {
      await selectSubModel(adapter, subModel);
    }
    if (effort) {
      await selectEffort(adapter, effort);
    }

    const inputEl = findInputElement(adapter);
    if (!inputEl) {
      chrome.runtime.sendMessage({
        type: 'STREAM_ERROR',
        requestId,
        error: `Could not find chat input box on ${adapter.name}. Make sure you are logged in and on a chat page.`
      });
      return;
    }

    const initialMessages = queryAllResponses(adapter);
    const initialCount = initialMessages.length;
    const initialSet = new Set(initialMessages);
    const previousLastText = initialCount > 0
      ? (initialMessages[initialCount - 1].innerText || '').trim()
      : '';

    if (images.length > 0) {
      await pasteImages(inputEl, images);
    }
    setInputText(inputEl, prompt);

    setTimeout(() => {
      triggerSend(adapter, inputEl);
      observeResponse({
        requestId,
        adapter,
        initialCount,
        initialSet,
        previousLastText,
        hasTools
      });
    }, 180);
  }

  function hasCompleteToolCall(text = '') {
    return /```tool_call[\s\S]*?\n```/i.test(text) || /<tool_call>[\s\S]*?<\/tool_call>/i.test(text);
  }

  function observeResponse({ requestId, adapter, initialCount, initialSet, previousLastText, hasTools = false }) {
    let lastSentText = '';
    let hasSeenResponse = false;
    let sawStopButton = false;
    let lastChangeAt = Date.now();
    const startedAt = Date.now();

    const finish = () => {
      const text = lastSentText;
      cleanupActiveJob();
      chrome.runtime.sendMessage({
        type: 'STREAM_DONE',
        requestId,
        text
      });
    };

    const checkState = () => {
      const responses = queryAllResponses(adapter);
      let targetEl = null;

      const newEls = responses.filter((el) => !initialSet.has(el));
      if (newEls.length > 0) {
        // Prefer the first/main new element that has text, or the last new element
        targetEl = newEls.find((el) => (el.innerText || '').trim().length > 0) || newEls[newEls.length - 1];
      } else if (responses.length > initialCount) {
        targetEl = responses[responses.length - 1];
      } else if (responses.length > 0 && initialCount > 0) {
        const candidate = responses[responses.length - 1];
        const candidateText = (candidate.innerText || '').trim();
        if (candidateText && candidateText !== previousLastText) {
          targetEl = candidate;
        }
      }

      if (targetEl) {
        const currentText = (targetEl.innerText || '').trimEnd();
        if (currentText && currentText !== lastSentText) {
          hasSeenResponse = true;
          lastChangeAt = Date.now();
          const delta = currentText.startsWith(lastSentText)
            ? currentText.slice(lastSentText.length)
            : currentText;
          lastSentText = currentText;

          if (delta) {
            chrome.runtime.sendMessage({
              type: 'STREAM_CHUNK',
              requestId,
              delta,
              text: currentText
            });
          }
        }
      }

      const stopBtn = queryFirst(adapter.stopButtonSelectors);
      const isBusy = Boolean(
        targetEl &&
          (targetEl.closest('[aria-busy="true"]') ||
            targetEl.querySelector('[aria-busy="true"]'))
      );
      const isGenerating = Boolean((stopBtn && isElementVisible(stopBtn)) || isBusy);
      if (isGenerating) {
        sawStopButton = true;
        lastChangeAt = Date.now();
        return;
      }

      const idleMs = Date.now() - lastChangeAt;
      if (hasSeenResponse) {
        // Fast-finish when a complete tool_call block is already present and stop button is gone
        const toolCallReady = hasTools && hasCompleteToolCall(lastSentText);
        const requiredIdleMs = toolCallReady ? 350 : sawStopButton ? 1200 : 6000;
        if (idleMs >= requiredIdleMs) {
          finish();
        }
      } else if (Date.now() - startedAt > 60000) {
        cleanupActiveJob();
        chrome.runtime.sendMessage({
          type: 'STREAM_ERROR',
          requestId,
          error: `Timed out waiting for ${adapter.name} to start responding.`
        });
      }
    };

    const observer = new MutationObserver(() => {
      checkState();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });

    const pollTimer = setInterval(checkState, 250);

    activeJob = {
      requestId,
      adapter,
      observer,
      pollTimer,
      settleTimer: null
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;

    if (msg.type === 'PING_TAB') {
      const provider = detectProvider();
      const adapter = provider ? ADAPTERS[provider] : null;
      sendResponse({
        ok: true,
        provider,
        activeModel: adapter ? getActiveModel(adapter) : null
      });
      return;
    }

    if (msg.type === 'GET_TAB_MODELS') {
      const provider = detectProvider();
      const adapter = provider ? ADAPTERS[provider] : null;
      if (!adapter) {
        sendResponse({ ok: false, activeModel: null, discoveredModels: [] });
        return;
      }
      discoverModels(adapter, Boolean(msg.openMenu)).then((result) => {
        sendResponse({ ok: true, ...result });
      });
      return true;
    }

    if (msg.type === 'PROMPT_REQUEST') {
      const provider = msg.provider || detectProvider();
      startStreamingJob({
        requestId: msg.requestId,
        provider,
        subModel: msg.subModel || null,
        effort: msg.effort || null,
        hasTools: Boolean(msg.hasTools),
        images: Array.isArray(msg.images) ? msg.images : [],
        prompt: msg.prompt
      });
      sendResponse({ ok: true });
      return;
    }

    if (msg.type === 'ABORT_REQUEST') {
      if (activeJob && (!msg.requestId || activeJob.requestId === msg.requestId)) {
        const stopBtn = queryFirst(activeJob.adapter.stopButtonSelectors);
        if (stopBtn && isElementVisible(stopBtn)) {
          stopBtn.click();
        }
        cleanupActiveJob();
      }
      sendResponse({ ok: true });
    }
  });
})();

