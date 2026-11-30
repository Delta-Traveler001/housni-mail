const base = 'https://clairmail.clairmail-tracker.workers.dev';

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!sender.url?.startsWith('https://mail.google.com/') || !['prepare', 'confirm'].includes(message?.action)) return false;
  (async () => {
    try {
      const response = await fetch(`${base}/api/extension/${message.action}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(message.data)
      });
      const result = await response.json();
      reply({ ok: response.ok, ...result });
    } catch {
      reply({ ok: false, error: 'Housni Mail est inaccessible. Réessayez.' });
    }
  })();
  return true;
});

// Clicking the toolbar icon opens the dashboard. An already-open Housni Mail tab is
// reused so repeated clicks do not leave a trail of duplicates.
chrome.action.onClicked.addListener(async () => {
  const [existing] = await chrome.tabs.query({ url: `${base}/*` });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: `${base}/` });
});
