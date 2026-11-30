import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname, extname, resolve } from 'node:path';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PIXEL = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64');
const MAX_BODY = 32 * 1024;
const SCOPES = 'https://www.googleapis.com/auth/gmail.send';

function readDotEnv() {
  return readFile(resolve(ROOT, '.env'), 'utf8').then(contents => {
    for (const line of contents.split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match || process.env[match[1]] !== undefined) continue;
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

export function loadConfig(env = process.env) {
  const port = Number(env.PORT || 3000);
  let publicBaseUrl = '';
  try {
    const candidate = new URL(env.PUBLIC_BASE_URL || '');
    if (candidate.protocol === 'https:' && candidate.username === '' && candidate.password === '' && candidate.pathname === '/' && !candidate.search && !candidate.hash) publicBaseUrl = candidate.origin;
  } catch {}
  let redirectUri = '';
  try {
    const callback = new URL(env.GOOGLE_REDIRECT_URI || '');
    if (callback.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(callback.hostname) && callback.pathname === '/auth/google/callback' && !callback.username && !callback.password) redirectUri = callback.toString();
  } catch {}
  return {
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 3000,
    host: '127.0.0.1',
    databasePath: resolve(ROOT, env.DATABASE_PATH || 'data/housnimail.sqlite'),
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    redirectUri,
    publicBaseUrl,
  };
}

export function validateEmailInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'Invalid message.' };
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  const subject = typeof input.subject === 'string' ? input.subject.trim() : '';
  const body = typeof input.body === 'string' ? input.body : '';
  if (to.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to) || /[\r\n]/.test(to)) return { error: 'Enter one valid recipient email address.' };
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) return { error: 'Subject must be 1–200 characters and contain no line breaks.' };
  if (!body.trim() || body.length > 20000) return { error: 'Message must be 1–20,000 characters.' };
  return { value: { to, subject, body } };
}

function encodeHeader(value) {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

export function buildTrackedMime({ to, subject, body, pixelUrl, boundary = `housnimail_${randomBytes(12).toString('hex')}` }) {
  const safeText = Buffer.from(body, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim();
  const html = `${escapeHtml(body).replace(/\r?\n/g, '<br>')}<img src="${escapeHtml(pixelUrl)}" width="1" height="1" alt="" style="display:none!important;width:1px;height:1px;border:0" />`;
  const safeHtml = Buffer.from(html, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n').trim();
  const mime = [
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '', safeText,
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '', safeHtml,
    `--${boundary}--`, ''
  ].join('\r\n');
  return Buffer.from(mime, 'utf8').toString('base64url');
}

function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`CREATE TABLE IF NOT EXISTS tracked_emails (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    idempotency_key TEXT NOT NULL UNIQUE,
    recipient TEXT NOT NULL,
    subject TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    last_opened_at TEXT,
    opens INTEGER NOT NULL DEFAULT 0 CHECK (opens >= 0),
    gmail_message_id TEXT,
    state TEXT NOT NULL CHECK (state IN ('sending','sent','uncertain'))
  );
  CREATE INDEX IF NOT EXISTS tracked_emails_sent_at ON tracked_emails(sent_at DESC);
  CREATE TABLE IF NOT EXISTS open_events (
    id INTEGER PRIMARY KEY,
    email_id TEXT NOT NULL REFERENCES tracked_emails(id) ON DELETE CASCADE,
    occurred_at TEXT NOT NULL
  );`);
  return db;
}

function json(res, status, payload, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(payload));
}

function readCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(item => {
    const index = item.indexOf('=');
    return index < 0 ? ['', ''] : [item.slice(0, index).trim(), decodeURIComponent(item.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function setCookie(res, name, value, maxAge) {
  const current = res.getHeader('Set-Cookie');
  const cookies = current ? (Array.isArray(current) ? current : [current]) : [];
  cookies.push(`${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`);
  res.setHeader('Set-Cookie', cookies);
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const requestHost = new URL(`http://${req.headers.host}`).hostname;
    const isLoopback = host => ['localhost', '127.0.0.1', '[::1]'].includes(host);
    return ['http:', 'https:'].includes(originUrl.protocol) && isLoopback(originUrl.hostname) && isLoopback(requestHost) && originUrl.host === req.headers.host;
  } catch { return false; }
}

export function isAllowedHostHeader(hostHeader) {
  try {
    const hostname = new URL(`http://${hostHeader || ''}`).hostname;
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  } catch { return false; }
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request too large.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('Invalid JSON.'), { status: 400 }); }
}

function secureEqual(left, right) {
  const a = Buffer.from(left || '');
  const b = Buffer.from(right || '');
  return a.length === b.length && timingSafeEqual(a, b);
}

function trackingUrl(base, token) { return `${base}/t/${token}.gif`; }

export function createAppServer({ env = process.env, databasePath, fetchImpl = fetch } = {}) {
  const config = loadConfig(env);
  const db = openDatabase(databasePath || config.databasePath);
  const sessions = new Map();
  const oauthAttempts = new Map();
  const sendWindows = new Map();
  const now = () => Date.now();
  const dbRecord = db.prepare('SELECT id,recipient,subject,sent_at,last_opened_at,opens,state FROM tracked_emails WHERE idempotency_key=?');

  const server = createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; connect-src 'self'");

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const cookies = readCookies(req);
    const session = sessions.get(cookies.housnimail_session);

    try {
      if (!isAllowedHostHeader(req.headers.host)) return json(res, 403, { error: 'This local service only accepts loopback requests.' });
      if (req.method === 'GET' && url.pathname === '/api/config') {
        const gmailConfigured = Boolean(config.clientId && config.clientSecret && config.redirectUri);
        return json(res, 200, {
          app: 'Housni Mail',
          gmailConfigured,
          trackingConfigured: Boolean(config.publicBaseUrl),
          connected: Boolean(session?.accessToken && session.expiresAt > now()),
          senderReady: gmailConfigured && Boolean(config.publicBaseUrl),
          limitations: ['Only emails sent through Housni Mail are tracked.', 'Forward counts cannot be determined reliably.', 'Open counts are image-load detections, not proof of a human reading the email.']
        });
      }

      if (req.method === 'GET' && url.pathname === '/api/emails') {
        const emails = db.prepare("SELECT id,recipient,subject,sent_at AS sentAt,last_opened_at AS lastOpenedAt,opens,state FROM tracked_emails WHERE state='sent' ORDER BY sent_at DESC LIMIT 500").all();
        return json(res, 200, { emails });
      }

      if (req.method === 'GET' && url.pathname === '/auth/google') {
        if (!config.clientId || !config.clientSecret || !config.redirectUri) return json(res, 503, { error: 'Google OAuth is not configured. Copy .env.example to .env and add your Google OAuth client details.' });
        const state = randomBytes(32).toString('hex');
        const verifier = randomBytes(48).toString('base64url');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        oauthAttempts.set(state, { verifier, expiresAt: now() + 5 * 60_000 });
        setCookie(res, 'housnimail_oauth_state', state, 300);
        const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        auth.search = new URLSearchParams({ client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code', scope: SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256', access_type: 'online' }).toString();
        res.writeHead(302, { Location: auth.toString(), 'Cache-Control': 'no-store' });
        return res.end();
      }

      if (req.method === 'GET' && url.pathname === '/auth/google/callback') {
        const state = url.searchParams.get('state') || '';
        const attempt = oauthAttempts.get(state);
        oauthAttempts.delete(state);
        setCookie(res, 'housnimail_oauth_state', '', 0);
        if (!attempt || attempt.expiresAt < now() || !secureEqual(state, cookies.housnimail_oauth_state)) return json(res, 400, { error: 'Sign-in expired or could not be verified. Start again from the app.' });
        if (url.searchParams.has('error')) return json(res, 400, { error: 'Google sign-in was cancelled or denied.' });
        const code = url.searchParams.get('code');
        if (!code) return json(res, 400, { error: 'Google did not return an authorization code.' });
        const tokenResponse = await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, grant_type: 'authorization_code', code_verifier: attempt.verifier }),
          signal: AbortSignal.timeout(15_000)
        });
        const token = await tokenResponse.json().catch(() => ({}));
        if (!tokenResponse.ok || typeof token.access_token !== 'string') return json(res, 502, { error: 'Google sign-in could not be completed. Check the OAuth setup and try again.' });
        const sid = randomBytes(32).toString('hex');
        sessions.set(sid, { accessToken: token.access_token, expiresAt: now() + Math.max(60, Number(token.expires_in) || 3600) * 1000 });
        setCookie(res, 'housnimail_session', sid, Math.max(60, Number(token.expires_in) || 3600));
        res.writeHead(303, { Location: '/', 'Cache-Control': 'no-store' });
        return res.end();
      }

      if (req.method === 'POST' && url.pathname === '/api/send') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'Request origin could not be verified.' });
        if (!session?.accessToken || session.expiresAt <= now()) return json(res, 401, { error: 'Connect Gmail again before sending.' });
        if (!config.publicBaseUrl) return json(res, 503, { error: 'Set PUBLIC_BASE_URL to an HTTPS address that recipients can reach before sending tracked email.' });
        if ((req.headers['content-type'] || '').split(';')[0].trim() !== 'application/json') return json(res, 415, { error: 'Use a JSON request.' });
        const parsed = validateEmailInput(await readJson(req));
        if (parsed.error) return json(res, 400, { error: parsed.error });
        const idempotencyKey = req.headers['idempotency-key'];
        if (typeof idempotencyKey !== 'string' || !/^[a-f0-9-]{36}$/i.test(idempotencyKey)) return json(res, 400, { error: 'A valid request ID is required.' });
        const existing = dbRecord.get(idempotencyKey);
        if (existing) return json(res, existing.state === 'sent' ? 200 : 409, { email: existing, error: existing.state === 'sent' ? undefined : 'This send is already being processed or needs review. Check your Gmail Sent folder before retrying.' });
        const rate = sendWindows.get(cookies.housnimail_session) || [];
        const recent = rate.filter(timestamp => timestamp > now() - 10 * 60_000);
        if (recent.length >= 10) return json(res, 429, { error: 'Too many messages in a short time. Wait a few minutes and try again.' });
        recent.push(now());
        sendWindows.set(cookies.housnimail_session, recent);

        const { to, subject, body } = parsed.value;
        const id = randomBytes(16).toString('hex');
        const pixelToken = randomBytes(32).toString('hex');
        const tokenHash = createHash('sha256').update(pixelToken).digest('hex');
        const sentAt = new Date().toISOString();
        db.prepare("INSERT INTO tracked_emails(id,token_hash,idempotency_key,recipient,subject,sent_at,state) VALUES(?,?,?,?,?,?,'sending')").run(id, tokenHash, idempotencyKey, to, subject, sentAt);
        const raw = buildTrackedMime({ to, subject, body, pixelUrl: trackingUrl(config.publicBaseUrl, pixelToken) });
        let gmailResponse;
        try {
          gmailResponse = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST', headers: { Authorization: `Bearer ${session.accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ raw }), signal: AbortSignal.timeout(20_000)
          });
        } catch {
          db.prepare("UPDATE tracked_emails SET state='uncertain' WHERE id=?").run(id);
          return json(res, 502, { error: 'Gmail did not confirm whether this message was sent. Check your Sent folder before trying again.' });
        }
        if (!gmailResponse.ok) {
          db.prepare('DELETE FROM tracked_emails WHERE id=?').run(id);
          return json(res, gmailResponse.status === 401 ? 401 : 502, { error: gmailResponse.status === 401 ? 'Gmail authorization expired. Connect Gmail again.' : 'Gmail could not send this message. Check the address and try again.' });
        }
        const result = await gmailResponse.json().catch(() => ({}));
        db.prepare("UPDATE tracked_emails SET state='sent',gmail_message_id=? WHERE id=?").run(typeof result.id === 'string' ? result.id : null, id);
        const email = db.prepare("SELECT id,recipient,subject,sent_at AS sentAt,last_opened_at AS lastOpenedAt,opens,state FROM tracked_emails WHERE id=?").get(id);
        return json(res, 201, { email });
      }

      if (req.method === 'POST' && url.pathname === '/api/disconnect') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'Request origin could not be verified.' });
        sessions.delete(cookies.housnimail_session);
        setCookie(res, 'housnimail_session', '', 0);
        return json(res, 200, { disconnected: true });
      }

      if (req.method === 'DELETE' && url.pathname === '/api/emails') {
        if (!sameOrigin(req)) return json(res, 403, { error: 'Request origin could not be verified.' });
        db.exec('DELETE FROM open_events; DELETE FROM tracked_emails;');
        return json(res, 200, { deleted: true });
      }

      const pixelMatch = req.method === 'GET' && url.pathname.match(/^\/t\/([a-f0-9]{64})\.gif$/i);
      if (pixelMatch) {
        const tokenHash = createHash('sha256').update(pixelMatch[1]).digest('hex');
        const record = db.prepare("SELECT id FROM tracked_emails WHERE token_hash=? AND state IN ('sending','sent')").get(tokenHash);
        if (record) {
          const occurredAt = new Date().toISOString();
          db.prepare('INSERT INTO open_events(email_id,occurred_at) VALUES(?,?)').run(record.id, occurredAt);
          db.prepare('UPDATE tracked_emails SET opens=opens+1,last_opened_at=? WHERE id=?').run(occurredAt, record.id);
        }
        res.writeHead(200, { 'Content-Type': 'image/gif', 'Content-Length': PIXEL.length, 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache', Expires: '0' });
        return res.end(PIXEL);
      }

      if (req.method === 'GET') {
        const assets = {
          '/': ['index.html', 'text/html; charset=utf-8'],
          '/index.html': ['index.html', 'text/html; charset=utf-8'],
          '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
          '/csv.mjs': ['csv.mjs', 'text/javascript; charset=utf-8'],
          '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
          '/favicon.svg': ['favicon.svg', 'image/svg+xml']
        };
        const asset = assets[url.pathname];
        if (asset) {
          const contents = await readFile(resolve(ROOT, asset[0]));
          res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' });
          return res.end(contents);
        }
      }

      return json(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (error.status) return json(res, error.status, { error: error.message });
      return json(res, 500, { error: 'The request could not be completed.' });
    }
  });

  return { server, db, sessions, oauthAttempts };
}

async function main() {
  await readDotEnv();
  const config = loadConfig();
  await mkdir(dirname(config.databasePath), { recursive: true });
  const { server } = createAppServer({ databasePath: config.databasePath });
  server.listen(config.port, config.host, () => console.log(`Housni Mail local server: http://${config.host}:${config.port}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch(() => { console.error('Housni Mail could not start. Check local configuration and database access.'); process.exitCode = 1; });
