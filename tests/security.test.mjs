import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import worker from '../cloudflare/worker.mjs';
import { escapeCsv } from '../legacy/csv.mjs';

const origin = 'https://housnimail.example.workers.dev';
const ownerEmail = 'owner@example.com';
const hash = value => createHash('sha256').update(value).digest('hex');
const ownerHash = hash(ownerEmail);
const sessionToken = 'a'.repeat(64);
const sessionCookie = `__Host-housnimail_session=${sessionToken}`;

function setup(t) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of ['0001_initial.sql', '0002_multiple_gmail_accounts.sql', '0003_link_clicks.sql', '0004_open_alerts.sql']) sqlite.exec(readFileSync(new URL(`../cloudflare/migrations/${file}`, import.meta.url), 'utf8'));
  t.after(() => sqlite.close());
  const statements = [];
  const db = {
    prepare(sql) {
      const make = args => ({
        bind: (...values) => make(values),
        first: async () => { statements.push(sql); return sqlite.prepare(sql).get(...args) || null; },
        all: async () => { statements.push(sql); return { results: sqlite.prepare(sql).all(...args) }; },
        // D1 reports write results under meta, so the stub must do the same.
        run: async () => { statements.push(sql); const result = sqlite.prepare(sql).run(...args); return { success: true, meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } }; }
      });
      return make([]);
    },
    batch: async queries => Promise.all(queries.map(query => query.run()))
  };
  const limit = { limit: async () => ({ success: true }) };
  const env = {
    DB: db, AUTH_RATE_LIMITER: limit, API_RATE_LIMITER: limit, PIXEL_RATE_LIMITER: limit,
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-secret',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), ALLOWED_GMAIL_ADDRESS: ownerEmail,
    EXTENSION_ORIGIN: 'chrome-extension://edimoobpddbjilfconeckmlgngkllapl'
  };
  const addSession = (sid = sessionToken, email = ownerEmail, created = Date.now()) => sqlite.prepare('INSERT INTO owner_sessions VALUES(?, ?, ?)').run(hash(sid), hash(email), created);
  return { env, sqlite, statements, addSession };
}

async function mockGoogle(t, email = ownerEmail, onSend) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(String(url));
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('client_secret'), 'test-secret');
      assert.equal(body.get('code_verifier').length, 64);
      return Response.json({ access_token: 'test-access-private', refresh_token: 'test-refresh-private', expires_in: 3600 });
    }
    if (String(url) === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ email, email_verified: true });
    if (String(url) === 'https://oauth2.googleapis.com/revoke') return new Response(null, { status: 200 });
    if (String(url) === 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send' && onSend) {
      onSend(options);
      return Response.json({ id: `mock-gmail-message-${calls.length}` });
    }
    throw new Error('Unexpected upstream request');
  });
  return calls;
}

async function connect(env, cookie = '') {
  const start = await worker.fetch(new Request(`${origin}/auth/google`, { headers: { Cookie: cookie } }), env);
  assert.equal(start.status, 302);
  const auth = new URL(start.headers.get('location'));
  assert.equal(auth.origin, 'https://accounts.google.com');
  assert.equal(auth.searchParams.get('scope'), 'openid email https://www.googleapis.com/auth/gmail.send');
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  const stateCookie = start.headers.getSetCookie()[0];
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) assert.ok(stateCookie.includes(flag));
  const stored = decodeURIComponent(stateCookie.split(';')[0].split('=')[1]);
  assert.equal(createHash('sha256').update(stored.split('.')[1]).digest('base64url'), auth.searchParams.get('code_challenge'));
  return worker.fetch(new Request(`${origin}/auth/google/callback?state=${auth.searchParams.get('state')}&code=test-code`, {
    headers: { Cookie: `${stateCookie.split(';')[0]}; ${cookie}` }
  }), env);
}

test('OAuth verifies state before contacting Google and handles malformed cookies safely', async t => {
  const { env, sqlite } = setup(t);
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Invalid OAuth must not contact Google'));
  for (const Cookie of ['', '__Host-housnimail_oauth=%invalid', '__Host-housnimail_oauth=wrong.verifier']) {
    const response = await worker.fetch(new Request(`${origin}/auth/google/callback?code=bad&state=bad`, { headers: { Cookie } }), env);
    assert.equal(response.status, 400);
    assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM gmail_accounts').get().n, 0);
});

test('only the configured owner can establish login; authorized tokens are encrypted and cookies secured', async t => {
  const { env, sqlite } = setup(t);
  const calls = await mockGoogle(t, 'someone-else@example.com');
  const denied = await connect(env);
  assert.equal(denied.status, 403);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM owner_sessions').get().n, 0);
  assert.ok(calls.includes('https://oauth2.googleapis.com/revoke'));
  t.mock.restoreAll();
  await mockGoogle(t);
  const allowed = await connect(env);
  assert.equal(allowed.status, 303);
  const cookies = allowed.headers.getSetCookie();
  assert.equal(cookies.length, 3);
  assert.ok(cookies.find(value => value.startsWith('__Host-housnimail_session=') && value.includes('HttpOnly') && value.includes('Secure')));
  const account = sqlite.prepare('SELECT * FROM gmail_accounts').get();
  assert.equal(account.email, ownerEmail);
  assert.ok(account.credential_ciphertext.length > 20);
  assert.equal(JSON.stringify(account).includes('test-refresh-private'), false);
  const key = await crypto.subtle.importKey('raw', Buffer.alloc(32, 7), 'AES-GCM', false, ['decrypt']);
  const decrypted = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(account.credential_iv, 'base64url') }, key, Buffer.from(account.credential_ciphertext, 'base64url'))));
  assert.equal(decrypted.refreshToken, 'test-refresh-private');
});

test('owner session must be unexpired and still match the configured primary account', async t => {
  const { env, addSession } = setup(t);
  addSession();
  const config = () => worker.fetch(new Request(`${origin}/api/config`, { headers: { Cookie: sessionCookie } }), env).then(response => response.json());
  assert.equal((await config()).connected, true);
  env.ALLOWED_GMAIL_ADDRESS = 'changed-owner@example.com';
  assert.equal((await config()).connected, false);
  env.ALLOWED_GMAIL_ADDRESS = ownerEmail;
  addSession('b'.repeat(64), ownerEmail, Date.now() - 31 * 24 * 60 * 60 * 1000);
  const expired = await worker.fetch(new Request(`${origin}/api/config`, { headers: { Cookie: `__Host-housnimail_session=${'b'.repeat(64)}` } }), env);
  assert.equal((await expired.json()).connected, false);
});

test('other owners cannot read records or select sender accounts, and cross-site mutations are blocked', async t => {
  const { env, sqlite, addSession } = setup(t);
  addSession();
  const foreignId = 'b'.repeat(32);
  sqlite.prepare('INSERT INTO gmail_accounts VALUES(?, ?, ?, ?, ?, ?)').run(foreignId, hash('other@example.com'), 'other@example.com', 'cipher', 'iv', Date.now());
  sqlite.prepare("INSERT INTO tracked_emails(id, owner_hash, token_hash, idempotency_key, recipient, subject, sent_at, state) VALUES(?, ?, ?, ?, ?, ?, ?, 'sent')").run('other-mail', hash('other@example.com'), hash('other-pixel'), 'key', 'private@example.com', 'private subject', new Date().toISOString());
  const headers = { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json' };
  const records = await worker.fetch(new Request(`${origin}/api/emails`, { headers }), env);
  assert.deepEqual(await records.json(), { emails: [] });
  const accounts = await worker.fetch(new Request(`${origin}/api/accounts`, { headers }), env);
  assert.deepEqual(await accounts.json(), { accounts: [] });
  const selected = await worker.fetch(new Request(`${origin}/api/accounts/select`, { method: 'POST', headers, body: JSON.stringify({ accountId: foreignId }) }), env);
  assert.equal(selected.status, 404);
  for (const [path, method] of [['/api/accounts/select', 'POST'], ['/api/disconnect', 'POST'], ['/api/emails', 'DELETE']]) {
    const response = await worker.fetch(new Request(`${origin}${path}`, { method, headers: { ...headers, Origin: 'https://attacker.example' }, body: '{}' }), env);
    assert.equal(response.status, 403, path);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM tracked_emails').get().n, 1);
});

test('large JSON bodies are bounded with and without Content-Length before database changes', async t => {
  const { env, sqlite, addSession } = setup(t);
  addSession();
  for (const declared of [true, false]) {
    const headers = { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json' };
    if (declared) headers['Content-Length'] = String(256 * 1024);
    const response = await worker.fetch(new Request(`${origin}/api/accounts/select`, { method: 'POST', headers, body: JSON.stringify({ accountId: 'a'.repeat(256 * 1024) }) }), env);
    assert.equal(response.status, 413);
  }
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM gmail_accounts').get().n, 0);
});

test('authenticated send blocks forged origins and header injection, escapes HTML and never returns credentials', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const input = { to: 'recipient@example.com', subject: 'Security test', body: '<script>alert(1)</script>' };
  const send = (value = input, originValue = origin) => worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: originValue, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-000000000001' }, body: JSON.stringify(value)
  }), env);
  assert.equal((await send(input, 'https://attacker.example')).status, 403);
  assert.equal((await send({ ...input, subject: 'Subject\r\nBcc: attacker@example.com' })).status, 400);
  assert.equal(sent.length, 0);
  const response = await send();
  assert.equal(response.status, 201);
  assert.equal(sent.length, 1);
  const payload = await response.text();
  assert.equal(/test-access-private|test-refresh-private|credential_|token_hash/.test(payload), false);
  const mime = Buffer.from(JSON.parse(sent[0].body).raw, 'base64url').toString('utf8');
  const textBody = Buffer.from(mime.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  const html = Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  assert.equal(textBody, input.body);
  assert.equal(html.includes('Note : ce message contient un pixel'), false);
  assert.ok(html.includes('&lt;script&gt;'));
  assert.equal(html.includes('<script>'), false);
  assert.match(html, /src="https:\/\/housnimail\.example\.workers\.dev\/t\/[a-f0-9]{64}\.gif"/);
  assert.equal((await send()).status, 200);
  assert.equal(sent.length, 1, 'retry with the same request ID cannot send twice');
});

test('each recipient gets a separate copy carrying its own tracking token', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const send = () => worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-0000000000aa' },
    body: JSON.stringify({ to: 'one@example.com, two@example.com; ONE@example.com', subject: 'Groupe', body: 'Bonjour' })
  }), env);
  const response = await send();
  assert.equal(response.status, 201);
  const payload = JSON.parse(await response.text());
  assert.equal(payload.emails.length, 2, 'a repeated address is only sent once');
  assert.deepEqual(payload.emails.map(email => email.recipient), ['one@example.com', 'two@example.com']);
  assert.equal(payload.email.recipient, 'one@example.com', 'the single-recipient response shape is preserved');
  assert.equal(sent.length, 2);
  const mimes = sent.map(options => Buffer.from(JSON.parse(options.body).raw, 'base64url').toString('utf8'));
  const htmls = mimes.map(mime => Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8'));
  const tokens = htmls.map(html => html.match(/\/t\/([a-f0-9]{64})\.gif/)[1]);
  assert.equal(new Set(tokens).size, 2, 'each copy carries a distinct token');
  assert.match(mimes[0], /^To: one@example\.com\r?$/m);
  assert.match(mimes[1], /^To: two@example\.com\r?$/m);
  assert.equal(mimes[0].includes('two@example.com'), false, 'recipients are not disclosed to each other');
  assert.equal((await send()).status, 200, 'retrying the same request sends nothing more');
  assert.equal(sent.length, 2);
});

test('links are rewritten, clicks are counted, and the reader reaches the real destination', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const target = 'https://example.com/offre?ref=1&x=2';
  const response = await worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-0000000000cc' },
    body: JSON.stringify({ to: 'reader@example.com', subject: 'Lien', body: `Bonjour, voici ${target}. Et javascript:alert(1) ne doit pas être suivi.`, trackClicks: true })
  }), env);
  assert.equal(response.status, 201);
  const mime = Buffer.from(JSON.parse(sent[0].body).raw, 'base64url').toString('utf8');
  const html = Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  const clickToken = html.match(/\/c\/([a-f0-9]{64})/)[1];
  assert.ok(html.includes(`>${target.replace(/&/g, '&amp;')}</a>`), 'the reader still sees the real destination as link text');
  assert.equal(html.includes('href="javascript:'), false, 'only http and https links are rewritten');
  const plain = Buffer.from(mime.split('Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  assert.ok(plain.includes(target), 'the plain-text part keeps the original link');

  const click = await worker.fetch(new Request(`${origin}/c/${clickToken}`), env);
  assert.equal(click.status, 302);
  assert.equal(click.headers.get('Location'), target);
  await worker.fetch(new Request(`${origin}/c/${clickToken}`), env);
  const history = await worker.fetch(new Request(`${origin}/api/emails`, { headers: { Cookie: sessionCookie } }), env);
  const { emails } = JSON.parse(await history.text());
  assert.equal(emails[0].clicks, 2);
  assert.equal((await worker.fetch(new Request(`${origin}/c/${'f'.repeat(64)}`), env)).status, 404);
});

test('without trackClicks, links are left exactly as written and no redirect is created', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const target = 'https://example.com/offre?ref=1&x=2';
  const response = await worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-0000000000cd' },
    body: JSON.stringify({ to: 'reader@example.com', subject: 'Lien', body: `Bonjour, voici ${target}.` })
  }), env);
  assert.equal(response.status, 201);
  const mime = Buffer.from(JSON.parse(sent[0].body).raw, 'base64url').toString('utf8');
  const html = Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  assert.equal(html.includes('/c/'), false, 'no link is rewritten through the tracker');
  assert.equal(html.includes('<a '), false, 'the body carries no injected anchor');
  assert.ok(html.includes(target.replace(/&/g, '&amp;')), 'the original link is present untouched');
  const history = await worker.fetch(new Request(`${origin}/api/emails`, { headers: { Cookie: sessionCookie } }), env);
  const { emails } = JSON.parse(await history.text());
  assert.equal(emails[0].clicks, 0, 'no click records exist for an untracked send');
});

test('alerts fire on the first and fourth open only, and carry no pixel of their own', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const response = await worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-0000000000dd' },
    body: JSON.stringify({ to: 'reader@example.com', subject: 'Alerte', body: 'Bonjour' })
  }), env);
  assert.equal(response.status, 201);
  const mime = Buffer.from(JSON.parse(sent[0].body).raw, 'base64url').toString('utf8');
  const pixelToken = Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8').match(/\/t\/([a-f0-9]{64})\.gif/)[1];

  const waits = [];
  const ctx = { waitUntil: promise => waits.push(promise) };
  const open = async () => {
    await worker.fetch(new Request(`${origin}/t/${pixelToken}.gif`), env, ctx);
    await Promise.all(waits.splice(0));
  };
  await open();
  assert.equal(sent.length, 2, 'the first open sends one alert');
  const alert = Buffer.from(JSON.parse(sent[1].body).raw, 'base64url').toString('utf8');
  assert.ok(alert.includes(`To: ${ownerEmail}`), 'the alert goes to the owner');
  assert.equal(/\/t\/[a-f0-9]{64}\.gif/.test(alert), false, 'an alert carries no pixel of its own');
  await open();
  await open();
  assert.equal(sent.length, 2, 'the second and third opens stay quiet');
  await open();
  assert.equal(sent.length, 3, 'the fourth open sends a second alert');
  await open();
  assert.equal(sent.length, 3, 'later opens stay quiet');
});

test('too many recipients is refused before anything is sent', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const response = await worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': '00000000-0000-4000-8000-0000000000bb' },
    body: JSON.stringify({ to: Array.from({ length: 11 }, (_, index) => `person${index}@example.com`).join(','), subject: 'Groupe', body: 'Bonjour' })
  }), env);
  assert.equal(response.status, 400);
  assert.equal(sent.length, 0);
});

test('concurrent sends cannot bypass the ten-message owner limit', async t => {
  const { env, addSession } = setup(t);
  let sent = 0;
  await mockGoogle(t, ownerEmail, () => { sent += 1; });
  assert.equal((await connect(env)).status, 303);
  addSession();
  const responses = await Promise.all(Array.from({ length: 15 }, (_, index) => worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': `00000000-0000-4000-8000-${String(index).padStart(12, '0')}` },
    body: JSON.stringify({ to: 'recipient@example.com', subject: 'Test', body: 'Test' })
  }), env)));
  assert.equal(sent, 10);
  assert.equal(responses.filter(response => response.status === 201).length, 10);
  assert.equal(responses.filter(response => response.status === 429).length, 5);
});

test('Gmail extension can prepare tracking only with the owner session and its exact origin', async t => {
  const { env, sqlite, addSession } = setup(t);
  addSession();
  const extension = env.EXTENSION_ORIGIN;
  const input = { recipient: 'recipient@example.com', subject: 'From Gmail', senderEmail: 'second@example.com', idempotencyKey: '00000000-0000-4000-8000-000000000055' };
  const send = (cookie, requestOrigin, body = input) => worker.fetch(new Request(`${origin}/api/extension/prepare`, { method: 'POST', headers: { Cookie: cookie, Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
  assert.equal((await send('', extension)).status, 401);
  assert.equal((await send(sessionCookie, 'https://attacker.example')).status, 403);
  assert.equal((await send(sessionCookie, extension, { ...input, recipient: 'bad\r\nBcc: attacker@example.com' })).status, 400);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM tracked_emails').get().n, 0);
  const prepared = await send(sessionCookie, extension);
  assert.equal(prepared.status, 201);
  assert.equal(prepared.headers.get('access-control-allow-origin'), extension);
  const { id, pixelUrl } = await prepared.json();
  assert.match(pixelUrl, /^https:\/\/housnimail\.example\.workers\.dev\/t\/[a-f0-9]{64}\.gif$/);
  assert.equal((await send(sessionCookie, extension)).status, 409);
  const pixelBeforeSend = await worker.fetch(new Request(pixelUrl), env);
  assert.equal(pixelBeforeSend.status, 200);
  assert.equal(sqlite.prepare('SELECT opens FROM tracked_emails WHERE id = ?').get(id).opens, 0);
  const confirm = (requestOrigin) => worker.fetch(new Request(`${origin}/api/extension/confirm`, { method: 'POST', headers: { Cookie: sessionCookie, Origin: requestOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) }), env);
  assert.equal((await confirm('https://attacker.example')).status, 403);
  assert.deepEqual(await (await confirm(extension)).json(), { confirmed: true });
  assert.deepEqual(await (await confirm(extension)).json(), { confirmed: false });
  await worker.fetch(new Request(pixelUrl), env);
  assert.equal(sqlite.prepare('SELECT opens FROM tracked_emails WHERE id = ?').get(id).opens, 1);
  assert.equal(sqlite.prepare('SELECT sender_email FROM tracked_emails WHERE id = ?').get(id).sender_email, 'second@example.com');
});

test('disconnecting the last Gmail clears cookies and invalidates every owner session', async t => {
  const { env, sqlite, addSession } = setup(t);
  await mockGoogle(t);
  assert.equal((await connect(env)).status, 303);
  addSession();
  addSession('c'.repeat(64));
  const disconnected = await worker.fetch(new Request(`${origin}/api/disconnect`, { method: 'POST', headers: { Cookie: sessionCookie, Origin: origin } }), env);
  assert.equal(disconnected.status, 200);
  const cookies = disconnected.headers.getSetCookie();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every(value => value.includes('Max-Age=0')));
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM gmail_accounts').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM owner_sessions').get().n, 0);
});

test('rate limits stop public database work and fail closed if the protection is missing', async t => {
  const { env, statements } = setup(t);
  env.API_RATE_LIMITER = { limit: async () => ({ success: false }) };
  const limited = await worker.fetch(new Request(`${origin}/api/config`), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  env.PIXEL_RATE_LIMITER = env.API_RATE_LIMITER;
  const pixel = await worker.fetch(new Request(`${origin}/t/${'a'.repeat(64)}.gif`), env);
  assert.equal(pixel.status, 200);
  assert.equal(pixel.headers.get('content-type'), 'image/gif');
  assert.equal(statements.length, 0);
  delete env.API_RATE_LIMITER;
  assert.equal((await worker.fetch(new Request(`${origin}/api/config`), env)).status, 503);
});

test('responses enforce HTTPS, strict browser protections and generic internal errors', async t => {
  const { env } = setup(t);
  const redirect = await worker.fetch(new Request('http://housnimail.example.workers.dev/'), env);
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), `${origin}/`);
  const response = await worker.fetch(new Request(`${origin}/api/config`), env);
  assert.match(response.headers.get('strict-transport-security'), /max-age=31536000/);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  env.API_RATE_LIMITER = { limit: async () => { throw new Error('secret-internal-detail'); } };
  const failure = await worker.fetch(new Request(`${origin}/api/config`), env);
  assert.equal(failure.status, 500);
  assert.equal((await failure.text()).includes('secret-internal-detail'), false);
});

test('CSV export neutralizes formulas while retaining quotes and ordinary text', () => {
  for (const value of ['=HYPERLINK("https://attacker.example")', '+1+1', '-1+1', '@SUM(1)', '  =1+1', '\t=1+1', '\r=1+1']) assert.ok(escapeCsv(value).startsWith('"\''));
  assert.equal(escapeCsv('Normal "subject"'), '"Normal ""subject"""');
  assert.equal(escapeCsv('person@example.com'), '"person@example.com"');
  assert.equal(escapeCsv(3), '"3"');
});

async function sendWithLink(t, idempotencyKey) {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const response = await worker.fetch(new Request(`${origin}/api/send`, {
    method: 'POST', headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ to: 'reader@example.com', subject: 'Lien', body: 'Voici https://example.com/offre', trackClicks: true })
  }), env);
  assert.equal(response.status, 201);
  const mime = Buffer.from(JSON.parse(sent[0].body).raw, 'base64url').toString('utf8');
  const html = Buffer.from(mime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0], 'base64').toString('utf8');
  return { env, sent, clickToken: html.match(/\/c\/([a-f0-9]{64})/)[1] };
}

test('repeated clicks on one link send a single alert, so a reader cannot exhaust the owner Gmail quota', async t => {
  const { env, sent, clickToken } = await sendWithLink(t, '00000000-0000-4000-8000-0000000000ee');
  const waits = [];
  const ctx = { waitUntil: promise => waits.push(promise) };
  for (let index = 0; index < 25; index += 1) {
    const click = await worker.fetch(new Request(`${origin}/c/${clickToken}`), env, ctx);
    assert.equal(click.status, 302, 'every click still reaches the destination');
  }
  await Promise.all(waits);
  assert.equal(sent.length, 2, 'one delivery plus one click alert, not one alert per click');
  const history = await worker.fetch(new Request(`${origin}/api/emails`, { headers: { Cookie: sessionCookie } }), env);
  assert.equal(JSON.parse(await history.text()).emails[0].clicks, 25, 'every click is still counted');
});

test('click rate limiting is per reader, so one client flooding a link cannot block other readers', async t => {
  const { env, clickToken } = await sendWithLink(t, '00000000-0000-4000-8000-0000000000ef');
  const flooder = hash('203.0.113.9');
  env.PIXEL_RATE_LIMITER = { limit: async ({ key }) => ({ success: !key.includes(flooder) }) };
  const blocked = await worker.fetch(new Request(`${origin}/c/${clickToken}`, { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env);
  assert.equal(blocked.status, 429, 'the flooding client is limited');
  const reader = await worker.fetch(new Request(`${origin}/c/${clickToken}`, { headers: { 'CF-Connecting-IP': '198.51.100.20' } }), env);
  assert.equal(reader.status, 302, 'a different reader still reaches the destination');
});

test('alerts also fire for emails registered by the Gmail extension', async t => {
  const { env, addSession } = setup(t);
  const sent = [];
  await mockGoogle(t, ownerEmail, options => sent.push(options));
  assert.equal((await connect(env)).status, 303);
  addSession();
  const headers = { Cookie: sessionCookie, Origin: env.EXTENSION_ORIGIN, 'Content-Type': 'application/json' };
  const prepared = await worker.fetch(new Request(`${origin}/api/extension/prepare`, { method: 'POST', headers, body: JSON.stringify({ recipient: 'reader@example.com', subject: 'Depuis Gmail', senderEmail: ownerEmail, idempotencyKey: '00000000-0000-4000-8000-0000000000f1' }) }), env);
  assert.equal(prepared.status, 201);
  const { id, pixelUrl } = await prepared.json();
  await worker.fetch(new Request(`${origin}/api/extension/confirm`, { method: 'POST', headers, body: JSON.stringify({ id }) }), env);
  assert.equal(sent.length, 0, 'the extension path sends nothing through the API itself');
  const waits = [];
  await worker.fetch(new Request(pixelUrl), env, { waitUntil: promise => waits.push(promise) });
  await Promise.all(waits);
  assert.equal(sent.length, 1, 'the first open of an extension-sent email alerts the owner');
});
