import { escapeCsv } from './csv.mjs';

const byId = id => document.getElementById(id);
let emails = [];
let activeFilter = 'all';
let connected = false;
let senderReady = false;
let toastTimer;
const htmlEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function showToast(message) {
  const toast = byId('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}

async function request(path, options = {}) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Une erreur est survenue.');
  return data;
}

function renderMetrics() {
  byId('trackedCount').textContent = emails.length;
  byId('recipientCount').textContent = new Set(emails.map(email => email.recipient.toLowerCase())).size;
  byId('openCount').textContent = emails.reduce((sum, email) => sum + email.opens, 0);
}

function renderRows() {
  const query = byId('tableSearch').value.trim().toLocaleLowerCase('fr');
  const visible = emails.filter(email => {
    const matchesQuery = `${email.recipient} ${email.subject}`.toLocaleLowerCase('fr').includes(query);
    const matchesFilter = activeFilter === 'all' || (activeFilter === 'opened' && email.opens > 0) || (activeFilter === 'unopened' && email.opens === 0);
    return matchesQuery && matchesFilter;
  });
  byId('tableBody').innerHTML = visible.length ? visible.map(email => `
    <tr data-email="${htmlEscape(email.id)}" tabindex="0" aria-label="Détails de ${htmlEscape(email.recipient)}, ${email.opens} ouvertures détectées">
      <td><div class="email-cell"><span class="email-avatar">${htmlEscape(email.recipient.slice(0, 1).toUpperCase())}</span><span class="email-copy"><strong>${htmlEscape(email.recipient)}</strong><small>Destinataire</small></span></div></td>
      <td>${htmlEscape(email.subject)}</td>
      <td>${new Date(email.sentAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })}</td>
      <td><span class="status-pill ${email.opens ? 'status-open' : 'status-sent'}">${email.opens} fois</span></td>
      <td><span class="unavailable" title="Le suivi ne peut pas identifier un transfert">Non mesurable</span></td>
    </tr>`).join('') : `<tr><td colspan="5"><div class="empty-state ${emails.length ? 'empty-state-search' : 'empty-state-first-run'}">${emails.length ? `<span class="empty-state-symbol" aria-hidden="true">⌕</span><strong>Aucun résultat</strong><span>Essayez un autre nom ou une autre recherche.</span>` : `<span class="empty-state-symbol" aria-hidden="true"><svg viewBox="0 0 48 48"><rect x="7" y="11" width="34" height="26" rx="6"/><path d="m9 15 15 12 15-12"/><path d="M16 33h16"/></svg></span><strong>Votre suivi commence ici</strong><span>Connectez votre compte Gmail, puis envoyez un email suivi. Vos destinataires et les chargements détectés apparaîtront ici.</span><small>Aucun message fictif · Vos anciens emails ne peuvent pas être suivis rétroactivement</small>`}</div></td></tr>`;
  byId('rowCount').textContent = `${visible.length} email${visible.length === 1 ? '' : 's'} affiché${visible.length === 1 ? '' : 's'}`;
  document.querySelectorAll('[data-filter]').forEach(tab => tab.classList.toggle('active', tab.dataset.filter === activeFilter));
}

function showEmailDetails(email) {
  document.querySelector('.detail-overlay')?.remove();
  document.querySelector('.detail-drawer')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'detail-overlay';
  const drawer = document.createElement('aside');
  drawer.className = 'detail-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.setAttribute('aria-label', 'Détails de l’email suivi');
  const sentDate = new Date(email.sentAt).toLocaleString('fr-FR', { dateStyle: 'full', timeStyle: 'short' });
  const lastOpened = email.lastOpenedAt ? new Date(email.lastOpenedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'Aucune ouverture détectée';
  drawer.innerHTML = `<div class="drawer-head"><span class="eyebrow">EMAIL SUIVI</span><button class="icon-button" data-close-drawer aria-label="Fermer">×</button></div><h2 class="drawer-title">${htmlEscape(email.subject)}</h2><p class="drawer-subtitle">Envoyé le ${htmlEscape(sentDate)}</p><div class="drawer-section"><h3>Destinataire</h3><span class="contact-chip">${htmlEscape(email.recipient)}</span></div><div class="drawer-section"><h3>Ouvertures détectées</h3><div class="drawer-stat-row"><div class="drawer-stat"><strong>${email.opens}</strong><small>Chargements du suivi</small></div><div class="drawer-stat"><strong class="drawer-date">${htmlEscape(lastOpened)}</strong><small>Dernier chargement</small></div></div></div><div class="drawer-section"><h3>Transferts</h3><p class="drawer-note">Impossible à déterminer. Une ouverture supplémentaire ne prouve pas qu’un email a été transféré.</p></div>`;
  document.body.append(overlay, drawer);
  requestAnimationFrame(() => drawer.classList.add('open'));
  const close = () => { drawer.classList.remove('open'); overlay.remove(); setTimeout(() => drawer.remove(), 230); };
  overlay.addEventListener('click', close);
  drawer.querySelector('[data-close-drawer]').addEventListener('click', close);
  drawer.querySelector('[data-close-drawer]').focus();
}

async function loadData() {
  try {
    const [config, data] = await Promise.all([request('/api/config'), request('/api/emails')]);
    connected = config.connected;
    senderReady = config.senderReady;
    emails = data.emails;
    byId('connectButton').hidden = connected;
    byId('connectButton').disabled = !config.gmailConfigured;
    byId('disconnectButton').hidden = !connected;
    byId('accountStatus').textContent = connected ? 'Gmail connecté' : 'Gmail non connecté';
    byId('composeButton').disabled = !connected || !senderReady;
    byId('setupNotice').hidden = connected && senderReady;
    if (!config.gmailConfigured) byId('setupMessage').textContent = 'Pour connecter Gmail, configurez votre client OAuth dans le fichier .env. Consultez README.md.';
    else if (!config.trackingConfigured) byId('setupMessage').textContent = 'Pour envoyer des emails suivis, configurez PUBLIC_BASE_URL avec une adresse HTTPS accessible aux destinataires.';
    else if (!connected) byId('setupMessage').textContent = 'Connectez Gmail pour envoyer des emails suivis et voir leurs ouvertures détectées.';
    renderMetrics();
    renderRows();
  } catch {
    byId('accountStatus').textContent = 'Service indisponible';
    byId('setupNotice').hidden = false;
    byId('setupMessage').textContent = 'Le service Housni Mail ne répond pas. Démarrez-le avec npm start puis actualisez cette page.';
    byId('composeButton').disabled = true;
    renderRows();
  }
}

byId('connectButton').addEventListener('click', () => { window.location.assign('/auth/google'); });
byId('disconnectButton').addEventListener('click', async () => {
  try { await request('/api/disconnect', { method: 'POST' }); await loadData(); showToast('Gmail a été déconnecté.'); }
  catch (error) { showToast(error.message); }
});
byId('composeButton').addEventListener('click', () => {
  if (!connected || !senderReady) return;
  byId('composeBackdrop').hidden = false;
  byId('recipientInput').focus();
});
const closeCompose = () => { byId('composeBackdrop').hidden = true; byId('composeForm').reset(); };
byId('closeCompose').addEventListener('click', closeCompose);
byId('cancelCompose').addEventListener('click', closeCompose);
byId('composeBackdrop').addEventListener('click', event => { if (event.target === byId('composeBackdrop')) closeCompose(); });
byId('composeForm').addEventListener('submit', async event => {
  event.preventDefault();
  const button = byId('sendButton');
  button.disabled = true;
  button.textContent = 'Envoi…';
  try {
    await request('/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ to: byId('recipientInput').value, subject: byId('subjectInput').value, body: byId('bodyInput').value })
    });
    closeCompose();
    await loadData();
    showToast('Email envoyé et ajouté au suivi.');
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; button.textContent = 'Envoyer et suivre'; }
});

byId('tableBody').addEventListener('click', event => {
  const row = event.target.closest('tr[data-email]');
  if (row) { const email = emails.find(item => item.id === row.dataset.email); if (email) showEmailDetails(email); }
});
byId('tableBody').addEventListener('keydown', event => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const row = event.target.closest('tr[data-email]');
  if (!row) return;
  event.preventDefault();
  const email = emails.find(item => item.id === row.dataset.email);
  if (email) showEmailDetails(email);
});
byId('tableSearch').addEventListener('input', renderRows);
byId('globalSearch').addEventListener('input', () => { byId('tableSearch').value = byId('globalSearch').value; renderRows(); });
byId('tableTabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-filter]');
  if (!tab) return;
  activeFilter = tab.dataset.filter;
  renderRows();
});
byId('exportButton').addEventListener('click', () => {
  const rows = [['Destinataire', 'Objet', 'Date d’envoi', 'Ouvertures détectées', 'Transferts'], ...emails.map(email => [email.recipient, email.subject, email.sentAt, email.opens, 'Non mesurables'])];
  const csv = rows.map(row => row.map(escapeCsv).join(';')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'emails-suivis.csv';
  link.click();
  URL.revokeObjectURL(link.href);
});
byId('deleteDataButton').addEventListener('click', async () => {
  if (!window.confirm('Effacer définitivement l’historique et les compteurs d’ouverture enregistrés sur cet appareil ?')) return;
  try { await request('/api/emails', { method: 'DELETE' }); await loadData(); showToast('Historique effacé.'); }
  catch (error) { showToast(error.message); }
});
byId('mobileMenu').addEventListener('click', () => byId('sidebar').classList.toggle('open'));
byId('searchShortcut').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); byId('globalSearch').focus(); }
  if (event.key === 'Escape') { byId('composeBackdrop').hidden = true; document.querySelector('.detail-overlay')?.click(); byId('sidebar').classList.remove('open'); }
});

loadData();
