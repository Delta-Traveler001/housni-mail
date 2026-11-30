(() => {
  const states = new WeakMap();
  const address = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

  function senderEmail() {
    return document.title.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0]?.toLowerCase() || '';
  }

  function recipients(region) {
    const values = new Set();
    for (const node of region.querySelectorAll('[name="to"] [email], [name="cc"] [email], [name="bcc"] [email], [data-hovercard-id]')) {
      const value = (node.getAttribute('email') || node.getAttribute('data-hovercard-id') || '').trim().toLowerCase();
      if (address.test(value)) values.add(value);
    }
    return [...values];
  }

  function call(action, data) {
    return new Promise(resolve => {
      try { chrome.runtime.sendMessage({ action, data }, result => resolve(result || { ok: false, error: 'Extension déconnectée. Rechargez Gmail.' })); }
      catch { resolve({ ok: false, error: 'Extension déconnectée. Rechargez Gmail.' }); }
    });
  }

  function setStatus(state, message) {
    state.status.textContent = message;
    state.status.title = message;
  }

  function watchDelivery(region, state) {
    if (state.watching || !state.id) return;
    state.watching = true;
    let checks = 0;
    const timer = setInterval(() => {
      checks += 1;
      if (!region.isConnected || !region.getClientRects().length) {
        clearInterval(timer);
        call('confirm', { id: state.id });
      } else if (checks >= 120) {
        clearInterval(timer);
        state.watching = false;
        setStatus(state, 'Envoi non confirmé. Vérifiez vos messages envoyés.');
      }
    }, 500);
  }

  async function prepare(region, state) {
    if (state.id) return true;
    if (state.busy) return false;
    const to = recipients(region);
    const subject = region.querySelector('input[name="subjectbox"]')?.value.trim() || '(sans objet)';
    const from = senderEmail();
    const body = region.querySelector('[contenteditable="true"][aria-label="Message Body"]');
    if (!to.length || !from || !body) {
      setStatus(state, 'Suivi indisponible pour ce message. Gmail reste utilisable.');
      return false;
    }
    state.busy = true;
    state.button.disabled = true;
    setStatus(state, 'Activation du suivi…');
    const result = await call('prepare', { recipient: to.join(', '), subject, senderEmail: from, idempotencyKey: crypto.randomUUID() });
    state.busy = false;
    state.button.disabled = false;
    if (!result.ok || !/^https:\/\/housnimail\.housnimail-tracker\.workers\.dev\/t\/[a-f0-9]{64}\.gif$/.test(result.pixelUrl || '')) {
      setStatus(state, result.error || 'Suivi indisponible. Gmail reste utilisable.');
      return false;
    }
    const img = document.createElement('img');
    img.src = result.pixelUrl;
    img.width = 1;
    img.height = 1;
    img.alt = '';
    img.style.cssText = 'display:none!important;width:1px;height:1px;border:0';
    body.append(img);
    body.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    state.id = result.id;
    state.button.textContent = 'Suivi prêt ✓';
    state.button.classList.add('housnimail-ready');
    state.button.disabled = true;
    setStatus(state, 'Suivi inséré dans le message.');
    return true;
  }

  function attach(region) {
    if (states.has(region)) return;
    const sendButton = [...region.querySelectorAll('[role="button"]')].find(node => /^(Send|Envoyer)(\s|$)/i.test(node.getAttribute('aria-label') || ''));
    const toolbar = sendButton?.parentElement;
    const body = region.querySelector('[contenteditable="true"][aria-label="Message Body"]');
    if (!toolbar || !body) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'housnimail-button';
    button.textContent = 'Suivi auto ✓';
    const status = document.createElement('span');
    status.className = 'housnimail-status';
    toolbar.append(button, status);
    const state = { button, status, id: null, busy: false, sendClicked: false, enabled: true, replay: false };
    states.set(region, state);
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (state.id) return;
      state.enabled = !state.enabled;
      button.textContent = state.enabled ? 'Suivi auto ✓' : 'Suivi désactivé';
      setStatus(state, state.enabled ? 'Le prochain envoi sera suivi.' : 'Cet envoi ne sera pas suivi.');
    });
    region.addEventListener('click', event => {
      if (!sendButton.contains(event.target)) return;
      if (!state.enabled) return;
      if (state.replay || state.id) {
        state.sendClicked = Boolean(state.id);
        if (state.sendClicked) watchDelivery(region, state);
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      prepare(region, state).catch(() => setStatus(state, 'Suivi indisponible. Gmail reste utilisable.')).finally(() => {
        if (!region.isConnected) return;
        state.replay = true;
        try { sendButton.click(); }
        finally { state.replay = false; }
      });
    }, true);
    region.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !event.ctrlKey || !state.enabled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      sendButton.click();
    }, true);
  }

  const scan = () => document.querySelectorAll('[role="region"][data-compose-id]').forEach(attach);
  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; scan(); });
  }).observe(document.documentElement, { childList: true, subtree: true });
  scan();
})();
