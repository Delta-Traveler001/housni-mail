const GMAIL_SCOPE = 'openid email https://www.googleapis.com/auth/gmail.send';
const PIXEL = Uint8Array.from(atob('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='), char => char.charCodeAt(0));
const encoder = new TextEncoder();
const MAX_JSON_BYTES = 128 * 1024;

function json(data, status = 200, headers = {}) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
  responseHeaders.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers: responseHeaders });
}

function secured(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Strict-Transport-Security', 'max-age=31536000');
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  headers.set('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function cookie(request, name) {
  const entry = (request.headers.get('Cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`));
  try { return entry ? decodeURIComponent(entry.slice(name.length + 1)) : ''; }
  catch { return ''; }
}

async function readJson(request) {
  if ((request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw Object.assign(new Error('Utilisez une requête JSON.'), { status: 415 });
  if (Number(request.headers.get('Content-Length')) > MAX_JSON_BYTES) throw Object.assign(new Error('Requête trop volumineuse.'), { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error('Message JSON invalide.'), { status: 400 });
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_JSON_BYTES) {
        await reader.cancel();
        throw Object.assign(new Error('Requête trop volumineuse.'), { status: 413 });
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw Object.assign(new Error('Message JSON invalide.'), { status: 400 }); }
}

async function rateAllowed(binding, key) {
  if (!binding) throw Object.assign(new Error('Protection du service indisponible. Réessayez plus tard.'), { status: 503 });
  return (await binding.limit({ key })).success;
}

function cookieHeader(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function secureEqual(left, right) {
  if (left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

async function sha256(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomHex(bytes) {
  const value = crypto.getRandomValues(new Uint8Array(bytes));
  return [...value].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function base64Url(bytes) {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeBase64(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')), char => char.charCodeAt(0));
}

async function encryptionKey(env) {
  const raw = decodeBase64(env.TOKEN_ENCRYPTION_KEY || '');
  if (raw.length !== 32) throw new Error('Token encryption key is not configured.');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptJson(value, env) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await encryptionKey(env), encoder.encode(JSON.stringify(value)));
  return { iv: base64Url(iv), ciphertext: base64Url(new Uint8Array(cipher)) };
}

async function decryptJson(row, env) {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decodeBase64(row.credential_iv) }, await encryptionKey(env), decodeBase64(row.credential_ciphertext));
  return JSON.parse(new TextDecoder().decode(plain));
}

// Each recipient receives their own copy with its own pixel, so an open can be
// attributed to one address instead of to the group.
const MAX_RECIPIENTS = 10;

function validateMessage(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Message invalide.' };
  const rawTo = typeof input.to === 'string' ? input.to : '';
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  const body = typeof input.body === 'string' ? input.body : '';
  if (/[\r\n]/.test(rawTo) || rawTo.length > (254 + 1) * MAX_RECIPIENTS) return { error: 'Saisissez une adresse email valide.' };
  const seen = new Set();
  const recipients = [];
  for (const part of rawTo.split(/[,;]/)) {
    const value = part.trim();
    if (!value) continue;
    if (value.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) return { error: 'Saisissez une adresse email valide.' };
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push(value);
  }
  if (!recipients.length) return { error: 'Saisissez une adresse email valide.' };
  if (recipients.length > MAX_RECIPIENTS) return { error: 'Dix destinataires au maximum par envoi.' };
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return { error: 'L’objet doit contenir de 1 à 200 caractères.' };
  if (!body.trim() || body.length > 20000) return { error: 'Le message doit contenir de 1 à 20 000 caractères.' };
  // Link rewriting is opt-in: absent or false means links go out exactly as typed.
  const trackClicks = input.trackClicks === true;
  return { value: { recipients, subject, body, trackClicks } };
}

function base64Utf8(value) {
  return base64(encoder.encode(value)).replace(/.{1,76}/g, '$&\r\n').trim();
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

const LINK_PATTERN = /https?:\/\/[^\s<>"']+/gi;
const MAX_TRACKED_LINKS = 20;

// Trailing punctuation almost always belongs to the sentence, not the address.
function trimUrl(value) {
  return value.replace(/[.,;:!?)\]]+$/, '');
}

function extractLinks(body) {
  const seen = new Set();
  const urls = [];
  for (const match of body.matchAll(LINK_PATTERN)) {
    const value = trimUrl(match[0]);
    if (!value || value.length > 2000 || seen.has(value)) continue;
    let parsed;
    try { parsed = new URL(value); } catch { continue; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    seen.add(value);
    urls.push(value);
    if (urls.length >= MAX_TRACKED_LINKS) break;
  }
  return urls;
}

// Escape piece by piece so the only markup in the result is the anchors we add,
// and the reader still sees the real destination as the link text.
function linkifyHtml(body, tracked) {
  let html = '';
  let cursor = 0;
  for (const match of body.matchAll(LINK_PATTERN)) {
    const whole = match[0];
    const value = trimUrl(whole);
    const target = tracked.get(value);
    html += escapeHtml(body.slice(cursor, match.index));
    html += target ? `<a href="${escapeHtml(target)}">${escapeHtml(value)}</a>` : escapeHtml(value);
    html += escapeHtml(whole.slice(value.length));
    cursor = match.index + whole.length;
  }
  html += escapeHtml(body.slice(cursor));
  return html.replace(/\r?\n/g, '<br>');
}

function buildMime({ to, subject, body, htmlBody, pixelUrl, boundary }) {
  const html = `${htmlBody ?? escapeHtml(body).replace(/\r?\n/g, '<br>')}<img src="${escapeHtml(pixelUrl)}" width="1" height="1" alt="" style="display:none!important;width:1px;height:1px;border:0" />`;
  return base64Url(encoder.encode([
    `To: ${to}`,
    `Subject: =?UTF-8?B?${base64(encoder.encode(subject))}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    base64Utf8(body), `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    base64Utf8(html), `--${boundary}--`, ''
  ].join('\r\n')));
}

async function currentOwnerSession(request, env) {
  const sid = cookie(request, '__Host-housnimail_session');
  if (!/^[a-f0-9]{64}$/.test(sid) || !env.ALLOWED_GMAIL_ADDRESS?.trim()) return null;
  const session = await env.DB.prepare('SELECT session_hash, owner_hash, created_at FROM owner_sessions WHERE session_hash = ? AND created_at > ?').bind(await sha256(sid), Date.now() - 30 * 24 * 60 * 60 * 1000).first();
  const ownerHash = await sha256(env.ALLOWED_GMAIL_ADDRESS.trim().toLowerCase());
  return session && secureEqual(session.owner_hash, ownerHash) ? session : null;
}

async function currentSenderAccount(request, env, owner) {
  if (!owner) return null;
  const accountId = cookie(request, '__Host-housnimail_sender');
  if (accountId && /^[a-f0-9]{32,64}$/i.test(accountId)) {
    const selected = await env.DB.prepare('SELECT account_id, owner_hash, email, credential_ciphertext, credential_iv, created_at FROM gmail_accounts WHERE account_id = ? AND owner_hash = ?').bind(accountId, owner.owner_hash).first();
    if (selected) return selected;
  }
  return env.DB.prepare('SELECT account_id, owner_hash, email, credential_ciphertext, credential_iv, created_at FROM gmail_accounts WHERE owner_hash = ? ORDER BY created_at ASC LIMIT 1').bind(owner.owner_hash).first();
}

async function freshAccessToken(account, env) {
  let credential = await decryptJson(account, env);
  if (credential.expiresAt > Date.now() + 60_000) return { accessToken: credential.accessToken, credential };
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: credential.refreshToken, grant_type: 'refresh_token' })
  });
  const token = await response.json().catch(() => ({}));
  if (!response.ok || typeof token.access_token !== 'string') throw new Error('Gmail authorization expired. Connectez Gmail à nouveau.');
  credential = { ...credential, accessToken: token.access_token, expiresAt: Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000 };
  const encrypted = await encryptJson(credential, env);
  await env.DB.prepare('UPDATE gmail_accounts SET credential_ciphertext = ?, credential_iv = ? WHERE account_id = ?').bind(encrypted.ciphertext, encrypted.iv, account.account_id).run();
  return { accessToken: credential.accessToken, credential };
}

function sameOrigin(request, url) {
  return url.protocol === 'https:' && request.headers.get('Origin') === url.origin;
}

function extensionOrigin(request, env) {
  return /^chrome-extension:\/\/[a-p]{32}$/.test(env.EXTENSION_ORIGIN || '') && request.headers.get('Origin') === env.EXTENSION_ORIGIN;
}

function extensionResponse(data, status, env) {
  return json(data, status, { 'Access-Control-Allow-Origin': env.EXTENSION_ORIGIN, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin' });
}

function validEmail(value) {
  return typeof value === 'string' && value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value) && !/[\r\n]/.test(value);
}

async function prepareGmailTracking(request, env, owner, url) {
  const input = await readJson(request);
  const recipient = typeof input?.recipient === 'string' ? input.recipient.trim() : '';
  const recipients = recipient.split(',').map(value => value.trim());
  const subject = typeof input?.subject === 'string' ? input.subject.trim() : '';
  const senderEmail = typeof input?.senderEmail === 'string' ? input.senderEmail.trim().toLowerCase() : '';
  const idempotencyKey = typeof input?.idempotencyKey === 'string' ? input.idempotencyKey : '';
  if (!recipients.length || recipients.length > 20 || recipients.some(value => !validEmail(value))) return extensionResponse({ error: 'Vérifiez les destinataires avant d’activer le suivi.' }, 400, env);
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return extensionResponse({ error: 'Ajoutez un objet avant d’activer le suivi.' }, 400, env);
  if (!validEmail(senderEmail)) return extensionResponse({ error: 'Compte Gmail introuvable.' }, 400, env);
  if (!/^[a-f0-9-]{36}$/i.test(idempotencyKey)) return extensionResponse({ error: 'Identifiant de suivi invalide.' }, 400, env);
  const prior = await env.DB.prepare('SELECT id FROM tracked_emails WHERE owner_hash = ? AND idempotency_key = ?').bind(owner.owner_hash, idempotencyKey).first();
  if (prior) return extensionResponse({ error: 'Ce message a déjà un suivi.' }, 409, env);
  const id = randomHex(16);
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO tracked_emails(id, owner_hash, sender_email, token_hash, idempotency_key, recipient, subject, sent_at, state) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'sending')").bind(id, owner.owner_hash, senderEmail, await sha256(token), idempotencyKey, recipients.join(', '), subject, new Date().toISOString()).run();
  return extensionResponse({ id, pixelUrl: `${url.origin}/t/${token}.gif` }, 201, env);
}

async function confirmGmailTracking(request, env, owner) {
  const input = await readJson(request);
  const id = typeof input?.id === 'string' ? input.id : '';
  if (!/^[a-f0-9]{32}$/.test(id)) return extensionResponse({ error: 'Identifiant de suivi invalide.' }, 400, env);
  const result = await env.DB.prepare("UPDATE tracked_emails SET state = 'sent', sent_at = ? WHERE id = ? AND owner_hash = ? AND state = 'sending'").bind(new Date().toISOString(), id, owner.owner_hash).run();
  return extensionResponse({ confirmed: Boolean(result.meta?.changes ?? result.changes) }, 200, env);
}

async function handleOAuthStart(request, env, url) {
  const owner = await currentOwnerSession(request, env);
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY || (!owner && !env.ALLOWED_GMAIL_ADDRESS)) return json({ error: 'OAuth n’est pas encore configuré dans Cloudflare.' }, 503);
  const state = randomHex(32);
  const verifierBytes = crypto.getRandomValues(new Uint8Array(48));
  const verifier = base64Url(verifierBytes);
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/auth/google/callback`, response_type: 'code', scope: GMAIL_SCOPE, state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent' }).toString();
  return new Response(null, { status: 302, headers: { Location: auth.toString(), 'Cache-Control': 'no-store', 'Set-Cookie': cookieHeader('__Host-housnimail_oauth', `${state}.${verifier}`, 600) } });
}

async function handleOAuthCallback(request, env, url) {
  const clearState = cookieHeader('__Host-housnimail_oauth', '', 0);
  const fail = (message, status = 400) => json({ error: message }, status, { 'Set-Cookie': clearState });
  if (url.searchParams.has('error')) return fail('Google sign-in was cancelled or denied.');
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const stored = cookie(request, '__Host-housnimail_oauth');
  const dot = stored.indexOf('.');
  const savedState = dot >= 0 ? stored.slice(0, dot) : '';
  const verifier = dot >= 0 ? stored.slice(dot + 1) : '';
  if (!code || !state || !verifier || !secureEqual(state, savedState)) return fail('Connexion expirée. Recommencez depuis Housni Mail.');
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: `${url.origin}/auth/google/callback`, grant_type: 'authorization_code', code_verifier: verifier })
  });
  const token = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || typeof token.access_token !== 'string' || typeof token.refresh_token !== 'string') return fail('Google n’a pas fourni une autorisation durable. Réessayez en acceptant la demande Housni Mail.', 502);
  const profileResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${token.access_token}` } });
  const profile = await profileResponse.json().catch(() => ({}));
  const ownerSession = await currentOwnerSession(request, env);
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  if (!profileResponse.ok || !email || profile.email_verified !== true || (!ownerSession && email !== env.ALLOWED_GMAIL_ADDRESS.trim().toLowerCase())) {
    await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: token.refresh_token }) }).catch(() => {});
    return fail('Ce compte Google n’est pas autorisé à ouvrir cette instance privée de Housni Mail. Connectez d’abord le compte principal.', 403);
  }
  const ownerHash = ownerSession?.owner_hash || await sha256(email);
  const credential = { accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt: Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000 };
  const encrypted = await encryptJson(credential, env);
  const prior = await env.DB.prepare('SELECT account_id FROM gmail_accounts WHERE owner_hash = ? AND lower(email) = ? ORDER BY created_at LIMIT 1').bind(ownerHash, email).first();
  const accountId = prior?.account_id || randomHex(16);
  await env.DB.prepare('INSERT INTO gmail_accounts(account_id, owner_hash, email, credential_ciphertext, credential_iv, created_at) VALUES(?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET email = excluded.email, credential_ciphertext = excluded.credential_ciphertext, credential_iv = excluded.credential_iv').bind(accountId, ownerHash, email, encrypted.ciphertext, encrypted.iv, Date.now()).run();
  let ownerSid = '';
  if (!ownerSession) {
    ownerSid = randomHex(32);
    await env.DB.prepare('INSERT INTO owner_sessions(session_hash, owner_hash, created_at) VALUES(?, ?, ?)').bind(await sha256(ownerSid), ownerHash, Date.now()).run();
  }
  const headers = new Headers({ Location: '/', 'Cache-Control': 'no-store' });
  headers.append('Set-Cookie', clearState);
  if (ownerSid) headers.append('Set-Cookie', cookieHeader('__Host-housnimail_session', ownerSid, 30 * 24 * 60 * 60));
  headers.append('Set-Cookie', cookieHeader('__Host-housnimail_sender', accountId, 30 * 24 * 60 * 60));
  return new Response(null, { status: 303, headers });
}

async function handlePixel(url, env, token, ctx) {
  try {
    const hash = await sha256(token.toLowerCase());
    const email = await env.DB.prepare("SELECT id, recipient, subject FROM tracked_emails WHERE token_hash = ? AND state = 'sent'").bind(hash).first();
    if (email) {
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare('INSERT INTO open_events(email_id, occurred_at) VALUES(?, ?)').bind(email.id, now),
        env.DB.prepare('UPDATE tracked_emails SET opens = opens + 1, last_opened_at = ? WHERE id = ?').bind(now, email.id)
      ]);
      // The first open says it arrived; the fourth says someone keeps coming back.
      const counted = await env.DB.prepare('SELECT opens FROM tracked_emails WHERE id = ?').bind(email.id).first();
      const opens = Number(counted?.opens) || 0;
      if ((opens === 1 || opens === 4) && await claimAlert(env, email.id, `open-${opens}`)) {
        const subject = opens === 1 ? `Ouvert : ${email.subject}` : `Ouvert ${opens} fois : ${email.subject}`;
        const body = opens === 1
          ? `${email.recipient} vient d’ouvrir « ${email.subject} ».\n\nUne ouverture est un chargement de l’image de suivi, pas une preuve de lecture.`
          : `${email.recipient} a ouvert « ${email.subject} » ${opens} fois.\n\nAttention : dans un fil de réponses, les messages cités rechargent aussi leurs anciens pixels, ce qui gonfle ce total.`;
        ctx?.waitUntil(sendAlert(env, email.id, subject, body));
      }
    }
  } catch {
    // Pixels should fail closed without exposing database details to mail clients.
  }
  return new Response(PIXEL, { headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache', Expires: '0' } });
}

// Alerts are plain messages to the owner with no tracking pixel of their own,
// so an alert can never trigger another alert.
function buildAlertMime({ to, subject, body, boundary }) {
  return base64Url(encoder.encode([
    `To: ${to}`,
    `Subject: =?UTF-8?B?${base64(encoder.encode(subject))}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    base64Utf8(body), `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '',
    base64Utf8(escapeHtml(body).replace(/\r?\n/g, '<br>')), `--${boundary}--`, ''
  ].join('\r\n')));
}

// Best effort: an alert that cannot be sent must never break tracking itself.
async function sendAlert(env, emailId, subject, body) {
  try {
    const owner = (env.ALLOWED_GMAIL_ADDRESS || '').trim();
    if (!owner) return;
    const email = await env.DB.prepare('SELECT sender_account_id, owner_hash FROM tracked_emails WHERE id = ?').bind(emailId).first();
    const columns = 'account_id, owner_hash, email, credential_ciphertext, credential_iv, created_at';
    // Emails registered by the Gmail extension record a sender address but no
    // account id. The alert goes to the owner, so any of their own connected
    // accounts can send it; scoping by owner_hash never borrows another's.
    const account = await env.DB.prepare(`SELECT ${columns} FROM gmail_accounts WHERE account_id = ?`).bind(email?.sender_account_id || '').first()
      || await env.DB.prepare(`SELECT ${columns} FROM gmail_accounts WHERE owner_hash = ? ORDER BY created_at LIMIT 1`).bind(email?.owner_hash || '').first();
    if (!account) return;
    const { accessToken } = await freshAccessToken(account, env);
    const raw = buildAlertMime({ to: owner, subject, body, boundary: `housnimail_${randomHex(12)}` });
    await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw })
    });
  } catch {
    // Alerts are a convenience; tracking must keep working without them.
  }
}

// Returns true only for the caller that actually claimed this alert, so two
// simultaneous pixel loads cannot both send it.
async function claimAlert(env, emailId, kind) {
  try {
    const result = await env.DB.prepare('INSERT OR IGNORE INTO sent_alerts(email_id, kind, created_at) VALUES(?, ?, ?)').bind(emailId, kind, new Date().toISOString()).run();
    return Boolean(result?.meta?.changes);
  } catch {
    return false;
  }
}

// A click is a request from the reader's own browser, so unlike a pixel load it
// is not routed through a mail provider's image proxy.
async function handleClick(env, token, ctx) {
  try {
    const hash = await sha256(token.toLowerCase());
    const link = await env.DB.prepare('SELECT tracked_links.id, tracked_links.target_url AS targetUrl, tracked_links.email_id AS emailId, tracked_emails.recipient, tracked_emails.subject FROM tracked_links JOIN tracked_emails ON tracked_emails.id = tracked_links.email_id WHERE tracked_links.token_hash = ?').bind(hash).first();
    if (link) {
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare('INSERT INTO click_events(link_id, occurred_at) VALUES(?, ?)').bind(link.id, now),
        env.DB.prepare('UPDATE tracked_links SET clicks = clicks + 1, last_clicked_at = ? WHERE id = ?').bind(now, link.id)
      ]);
      // Alert on the first click of each link only. Every click is still counted,
      // but anyone holding a link must not be able to make the owner's Gmail send
      // one alert per request and exhaust its daily sending quota.
      if (await claimAlert(env, link.emailId, `click-${link.id}`)) {
        ctx?.waitUntil(sendAlert(env, link.emailId, `Clic : ${link.subject}`, `${link.recipient} a cliqué sur ${link.targetUrl}\n\ndans « ${link.subject} ».\n\nUn clic vient du navigateur du lecteur, il n’est pas relayé par un proxy d’images.`));
      }
      return new Response(null, { status: 302, headers: { Location: link.targetUrl, 'Cache-Control': 'no-store' } });
    }
  } catch {
    // A failed recording must never strand the reader on an error page.
  }
  return new Response('Lien introuvable.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store' } });
}

// One recipient, one copy, one tracking token. Returns the stored row, or the
// error and status that this single delivery should contribute to the response.
async function deliverToRecipient({ env, account, ownerHash, url, recipient, subject, body, trackClicks, idempotencyKey }) {
  const existing = await env.DB.prepare('SELECT id, recipient, subject, sent_at AS sentAt, last_opened_at AS lastOpenedAt, opens, (SELECT COALESCE(SUM(clicks), 0) FROM tracked_links WHERE email_id = tracked_emails.id) AS clicks, (SELECT MAX(last_clicked_at) FROM tracked_links WHERE email_id = tracked_emails.id) AS lastClickedAt, state FROM tracked_emails WHERE owner_hash = ? AND idempotency_key = ?').bind(ownerHash, idempotencyKey).first();
  if (existing) {
    if (existing.state === 'sent') return { email: existing, reused: true };
    return { email: existing, error: 'Cet envoi est déjà traité ou doit être vérifié dans Gmail avant de réessayer.', status: 409 };
  }
  // Reserve a slot in one database statement so simultaneous requests cannot race the limit.
  const now = Date.now();
  const attempt = await env.DB.prepare('INSERT INTO send_attempts(owner_hash, created_at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM send_attempts WHERE owner_hash = ? AND created_at > ?) < 10 RETURNING id').bind(ownerHash, now, ownerHash, now - 10 * 60_000).first();
  if (!attempt) return { error: 'Trop de messages en peu de temps. Patientez quelques minutes.', status: 429 };

  const id = randomHex(16);
  const token = randomHex(32);
  const sentAt = new Date().toISOString();
  await env.DB.prepare("INSERT INTO tracked_emails(id, owner_hash, sender_account_id, sender_email, token_hash, idempotency_key, recipient, subject, sent_at, state) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending')").bind(id, ownerHash, account.account_id, account.email || '', await sha256(token), idempotencyKey, recipient, subject, sentAt).run();
  // Links are rewritten only when the sender opts in; otherwise they go out as typed.
  const tracked = new Map();
  const statements = [];
  if (trackClicks) {
    for (const target of extractLinks(body)) {
      const linkToken = randomHex(32);
      statements.push(env.DB.prepare('INSERT INTO tracked_links(id, email_id, token_hash, target_url, created_at) VALUES(?, ?, ?, ?, ?)').bind(randomHex(16), id, await sha256(linkToken), target, sentAt));
      tracked.set(target, `${url.origin}/c/${linkToken}`);
    }
    if (statements.length) await env.DB.batch(statements);
  }
  const raw = buildMime({ to: recipient, subject, body, htmlBody: linkifyHtml(body, tracked), pixelUrl: `${url.origin}/t/${token}.gif`, boundary: `housnimail_${randomHex(12)}` });
  let accessToken;
  try { accessToken = (await freshAccessToken(account, env)).accessToken; }
  catch {
    await env.DB.prepare('DELETE FROM tracked_emails WHERE id = ?').bind(id).run();
    return { error: 'Autorisation Gmail indisponible. Reconnectez Gmail.', status: 401 };
  }
  let gmailResponse;
  try {
    gmailResponse = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) });
  } catch {
    await env.DB.prepare("UPDATE tracked_emails SET state = 'uncertain' WHERE id = ?").bind(id).run();
    return { error: 'Gmail n’a pas confirmé l’envoi. Vérifiez les messages envoyés avant de réessayer.', status: 502 };
  }
  if (!gmailResponse.ok) {
    await env.DB.prepare('DELETE FROM tracked_emails WHERE id = ?').bind(id).run();
    return { error: gmailResponse.status === 401 ? 'Autorisation Gmail expirée. Reconnectez Gmail.' : 'Gmail n’a pas pu envoyer ce message.', status: gmailResponse.status === 401 ? 401 : 502 };
  }
  const result = await gmailResponse.json().catch(() => ({}));
  await env.DB.prepare("UPDATE tracked_emails SET state = 'sent', gmail_message_id = ? WHERE id = ?").bind(typeof result.id === 'string' ? result.id : null, id).run();
  const email = await env.DB.prepare("SELECT id, COALESCE(NULLIF(sender_email, ''), ?) AS senderEmail, recipient, subject, sent_at AS sentAt, last_opened_at AS lastOpenedAt, opens, (SELECT COALESCE(SUM(clicks), 0) FROM tracked_links WHERE email_id = tracked_emails.id) AS clicks, (SELECT MAX(last_clicked_at) FROM tracked_links WHERE email_id = tracked_emails.id) AS lastClickedAt, state FROM tracked_emails WHERE id = ? AND owner_hash = ?").bind(account.email || env.ALLOWED_GMAIL_ADDRESS, id, ownerHash).first();
  return { email };
}

async function sendTrackedEmail(request, env, account, ownerHash, url) {
  if (!sameOrigin(request, url)) return json({ error: 'Origine de requête non autorisée.' }, 403);
  const input = await readJson(request);
  const parsed = validateMessage(input);
  if (parsed.error) return json({ error: parsed.error }, 400);
  const idempotencyKey = request.headers.get('Idempotency-Key') || '';
  if (!/^[a-f0-9-]{36}$/i.test(idempotencyKey)) return json({ error: 'Identifiant de requête invalide.' }, 400);

  const { recipients, subject, body, trackClicks } = parsed.value;
  const delivered = [];
  const failures = [];
  for (const [index, recipient] of recipients.entries()) {
    // The first recipient keeps the caller's key so a single-recipient retry stays idempotent.
    const key = index === 0 ? idempotencyKey : `${idempotencyKey}:${index}`;
    const result = await deliverToRecipient({ env, account, ownerHash, url, recipient, subject, body, trackClicks, idempotencyKey: key });
    if (result.error) failures.push({ recipient, error: result.error, status: result.status, email: result.email });
    else delivered.push(result);
  }
  if (!delivered.length) {
    const first = failures[0];
    return json({ error: first.error, ...(first.email ? { email: first.email } : {}), ...(failures.length > 1 ? { failures } : {}) }, first.status);
  }
  const emails = delivered.map(result => result.email);
  const status = failures.length ? 207 : delivered.every(result => result.reused) ? 200 : 201;
  return json({ email: emails[0], emails, ...(failures.length ? { failures } : {}) }, status);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.protocol !== 'https:') {
        url.protocol = 'https:';
        return secured(new Response(null, { status: 308, headers: { Location: url.toString() } }));
      }
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) {
        const isAuth = url.pathname.startsWith('/auth/');
        const actor = await sha256(request.headers.get('CF-Connecting-IP') || 'unknown');
        if (!await rateAllowed(isAuth ? env.AUTH_RATE_LIMITER : env.API_RATE_LIMITER, actor)) return secured(json({ error: 'Trop de requêtes. Réessayez dans une minute.' }, 429, { 'Retry-After': '60' }));
      }
      if (url.pathname.startsWith('/api/extension/')) {
        if (!extensionOrigin(request, env)) return secured(json({ error: 'Origine de requête non autorisée.' }, 403));
        if (request.method === 'OPTIONS') return secured(new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': env.EXTENSION_ORIGIN, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '600', Vary: 'Origin' } }));
        if (request.method !== 'POST') return secured(extensionResponse({ error: 'Méthode non autorisée.' }, 405, env));
        const owner = await currentOwnerSession(request, env);
        if (!owner) return secured(extensionResponse({ error: 'Connectez votre compte principal à Housni Mail dans ce navigateur.' }, 401, env));
        if (url.pathname === '/api/extension/prepare') return secured(await prepareGmailTracking(request, env, owner, url));
        if (url.pathname === '/api/extension/confirm') return secured(await confirmGmailTracking(request, env, owner));
        return secured(extensionResponse({ error: 'Route introuvable.' }, 404, env));
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        const owner = await currentOwnerSession(request, env);
        const account = await currentSenderAccount(request, env, owner);
        return secured(json({ app: 'Housni Mail', gmailConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.TOKEN_ENCRYPTION_KEY && env.ALLOWED_GMAIL_ADDRESS), trackingConfigured: url.protocol === 'https:', connected: Boolean(owner), senderReady: Boolean(account), selectedAccountId: account?.account_id || null, selectedEmail: account ? account.email || env.ALLOWED_GMAIL_ADDRESS : null, limitations: ['Les emails envoyés dans Gmail sont suivis lorsque l’extension Housni Mail est active.', 'Les transferts ne peuvent pas être comptés de façon fiable.', 'Les ouvertures mesurées sont des chargements d’image, pas une preuve de lecture.'] }));
      }
      if (request.method === 'GET' && url.pathname === '/auth/google') return secured(await handleOAuthStart(request, env, url));
      if (request.method === 'GET' && url.pathname === '/auth/google/callback') return secured(await handleOAuthCallback(request, env, url));
      const pixel = request.method === 'GET' && url.pathname.match(/^\/t\/([a-f0-9]{64})\.gif$/i);
      if (pixel) {
        // Bound public database work while keeping a valid image for mail clients.
        if (!await rateAllowed(env.PIXEL_RATE_LIMITER, 'housnimail-pixels')) return secured(new Response(PIXEL, { headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' } }));
        return secured(await handlePixel(url, env, pixel[1], ctx));
      }
      const click = request.method === 'GET' && url.pathname.match(/^\/c\/([a-f0-9]{64})$/i);
      if (click) {
        // Keyed per reader, like the API: one client flooding a link must not use up
        // the shared budget and leave every genuine reader on an error page.
        const clicker = await sha256(request.headers.get('CF-Connecting-IP') || 'unknown');
        if (!await rateAllowed(env.PIXEL_RATE_LIMITER, `housnimail-clicks:${clicker}`)) return secured(new Response('Trop de requêtes.', { status: 429, headers: { 'Content-Type': 'text/plain; charset=UTF-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } }));
        return secured(await handleClick(env, click[1], ctx));
      }

      if (request.method === 'GET' && url.pathname === '/api/accounts') {
        const owner = await currentOwnerSession(request, env);
        if (!owner) return secured(json({ accounts: [] }));
        const selected = await currentSenderAccount(request, env, owner);
        const rows = await env.DB.prepare('SELECT account_id AS id, email, created_at AS connectedAt FROM gmail_accounts WHERE owner_hash = ? ORDER BY created_at ASC').bind(owner.owner_hash).all();
        return secured(json({ accounts: (rows.results || []).map(account => ({ ...account, email: account.email || env.ALLOWED_GMAIL_ADDRESS || '', selected: account.id === selected?.account_id })) }));
      }
      if (request.method === 'POST' && url.pathname === '/api/accounts/select') {
        if (!sameOrigin(request, url)) return secured(json({ error: 'Origine de requête non autorisée.' }, 403));
        const owner = await currentOwnerSession(request, env);
        if (!owner) return secured(json({ error: 'Connectez le compte principal avant de choisir un expéditeur.' }, 401));
        const input = await readJson(request);
        const accountId = typeof input?.accountId === 'string' ? input.accountId : '';
        if (!/^[a-f0-9]{32,64}$/i.test(accountId)) return secured(json({ error: 'Identifiant de compte invalide.' }, 400));
        const account = await env.DB.prepare('SELECT account_id FROM gmail_accounts WHERE account_id = ? AND owner_hash = ?').bind(accountId, owner.owner_hash).first();
        if (!account) return secured(json({ error: 'Ce compte Gmail ne figure pas dans votre espace privé.' }, 404));
        return secured(json({ selected: true }, 200, { 'Set-Cookie': cookieHeader('__Host-housnimail_sender', account.account_id, 30 * 24 * 60 * 60) }));
      }

      if (request.method === 'GET' && url.pathname === '/api/emails') {
        const owner = await currentOwnerSession(request, env);
        if (!owner) return secured(json({ emails: [] }));
        const rows = await env.DB.prepare("SELECT id, COALESCE(NULLIF(sender_email, ''), ?) AS senderEmail, recipient, subject, sent_at AS sentAt, last_opened_at AS lastOpenedAt, opens, (SELECT COALESCE(SUM(clicks), 0) FROM tracked_links WHERE email_id = tracked_emails.id) AS clicks, (SELECT MAX(last_clicked_at) FROM tracked_links WHERE email_id = tracked_emails.id) AS lastClickedAt, state FROM tracked_emails WHERE owner_hash = ? AND state = 'sent' ORDER BY sent_at DESC LIMIT 500").bind(env.ALLOWED_GMAIL_ADDRESS || '', owner.owner_hash).all();
        return secured(json({ emails: rows.results || [] }));
      }
      if (request.method === 'POST' && url.pathname === '/api/send') {
        const owner = await currentOwnerSession(request, env);
        const account = await currentSenderAccount(request, env, owner);
        if (!owner || !account) return secured(json({ error: 'Connectez un compte Gmail avant d’envoyer.' }, 401));
        return secured(await sendTrackedEmail(request, env, { ...account, email: account.email || env.ALLOWED_GMAIL_ADDRESS }, owner.owner_hash, url));
      }
      if (request.method === 'POST' && url.pathname === '/api/disconnect') {
        if (!sameOrigin(request, url)) return secured(json({ error: 'Origine de requête non autorisée.' }, 403));
        const owner = await currentOwnerSession(request, env);
        const account = await currentSenderAccount(request, env, owner);
        if (account) {
          const credential = await decryptJson(account, env).catch(() => null);
          if (credential?.refreshToken) await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: credential.refreshToken }) }).catch(() => {});
          await env.DB.prepare('DELETE FROM gmail_accounts WHERE account_id = ? AND owner_hash = ?').bind(account.account_id, owner.owner_hash).run();
        }
        const next = owner ? await env.DB.prepare('SELECT account_id FROM gmail_accounts WHERE owner_hash = ? ORDER BY created_at LIMIT 1').bind(owner.owner_hash).first() : null;
        const headers = new Headers();
        headers.append('Set-Cookie', cookieHeader('__Host-housnimail_sender', next?.account_id || '', next ? 30 * 24 * 60 * 60 : 0));
        if (!next) headers.append('Set-Cookie', cookieHeader('__Host-housnimail_session', '', 0));
        if (!next && owner) await env.DB.prepare('DELETE FROM owner_sessions WHERE owner_hash = ?').bind(owner.owner_hash).run();
        return secured(json({ disconnected: true }, 200, headers));
      }
      if (request.method === 'DELETE' && url.pathname === '/api/emails') {
        if (!sameOrigin(request, url)) return secured(json({ error: 'Origine de requête non autorisée.' }, 403));
        const owner = await currentOwnerSession(request, env);
        if (!owner) return secured(json({ error: 'Connectez-vous avant d’effacer votre historique.' }, 401));
        await env.DB.prepare('DELETE FROM tracked_emails WHERE owner_hash = ?').bind(owner.owner_hash).run();
        return secured(json({ deleted: true }));
      }

      const asset = await env.ASSETS.fetch(request);
      return secured(asset);
    } catch (error) {
      if ([400, 413, 415, 503].includes(error.status)) return secured(json({ error: error.message }, error.status));
      return secured(json({ error: 'La requête n’a pas pu aboutir.' }, 500));
    }
  }
};
