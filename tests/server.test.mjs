import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAppServer, isAllowedHostHeader, loadConfig, validateEmailInput } from '../legacy/server.mjs';

const env = {
  PORT: '3000',
  GOOGLE_CLIENT_ID: 'test-client-id',
  GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  PUBLIC_BASE_URL: 'https://track.example.test'
};

test('validates recipients, headers, and message size', () => {
  assert.deepEqual(validateEmailInput({ to: ' person@example.com ', subject: 'Hello', body: 'Message' }).value, {
    to: 'person@example.com', subject: 'Hello', body: 'Message'
  });
  assert.match(validateEmailInput({ to: 'bad address', subject: 'Hi', body: 'Message' }).error, /recipient/i);
  assert.match(validateEmailInput({ to: 'person@example.com', subject: 'Hi\r\nBcc: other@example.com', body: 'Message' }).error, /Subject/);
  assert.match(validateEmailInput({ to: 'person@example.com', subject: 'Hi', body: ' '.repeat(20001) }).error, /Message/);
});

test('rejects non-loopback OAuth callbacks and non-HTTPS tracking hosts', () => {
  const unsafe = loadConfig({ ...env, GOOGLE_REDIRECT_URI: 'https://attacker.example/auth/google/callback', PUBLIC_BASE_URL: 'http://track.example.test/path' });
  assert.equal(unsafe.redirectUri, '');
  assert.equal(unsafe.publicBaseUrl, '');
  assert.equal(unsafe.host, '127.0.0.1');
  assert.equal(isAllowedHostHeader('localhost:3000'), true);
  assert.equal(isAllowedHostHeader('127.0.0.1:3000'), true);
  assert.equal(isAllowedHostHeader('attacker.example'), false);
});

test('serves the dashboard assets with safe content types and security headers', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'housnimail-assets-test-'));
  const app = createAppServer({ env: {}, databasePath: join(directory, 'test.sqlite') });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    app.db.close();
    await rm(directory, { recursive: true, force: true });
  });

  const origin = `http://127.0.0.1:${app.server.address().port}`;
  for (const [route, contentType] of [
    ['/', 'text/html; charset=utf-8'],
    ['/app.js', 'text/javascript; charset=utf-8'],
    ['/csv.mjs', 'text/javascript; charset=utf-8'],
    ['/styles.css', 'text/css; charset=utf-8'],
    ['/favicon.svg', 'image/svg+xml']
  ]) {
    const response = await fetch(`${origin}${route}`);
    assert.equal(response.status, 200, `${route} should be available`);
    assert.equal(response.headers.get('content-type'), contentType);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
    assert.ok((await response.text()).length > 0);
  }
});

test('OAuth, tracked send, idempotency, and repeat pixel requests work end to end', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'housnimail-test-'));
  const databasePath = join(directory, 'test.sqlite');
  let gmailCalls = 0;
  let sentMime = '';
  const fetchImpl = async (url, options = {}) => {
    if (String(url) === 'https://oauth2.googleapis.com/token') {
      assert.equal(new URLSearchParams(options.body).get('code_verifier')?.length, 64);
      return new Response(JSON.stringify({ access_token: 'test-access-token', expires_in: 3600 }), { status: 200 });
    }
    assert.equal(String(url), 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    gmailCalls += 1;
    sentMime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString('utf8');
    return new Response(JSON.stringify({ id: 'gmail-message-1' }), { status: 200 });
  };
  const app = createAppServer({ env, databasePath, fetchImpl });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => app.server.close(resolve));
    app.db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${app.server.address().port}`;

  const authStart = await fetch(`${origin}/auth/google`, { redirect: 'manual' });
  assert.equal(authStart.status, 302);
  const authorization = new URL(authStart.headers.get('location'));
  assert.equal(authorization.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.send');
  assert.ok(authorization.searchParams.get('code_challenge'));
  const state = authorization.searchParams.get('state');
  const stateCookie = authStart.headers.getSetCookie().find(cookie => cookie.startsWith('housnimail_oauth_state='));
  const callback = await fetch(`${origin}/auth/google/callback?code=fake-code&state=${state}`, {
    headers: { Cookie: stateCookie.split(';')[0] }, redirect: 'manual'
  });
  assert.equal(callback.status, 303);
  const sessionCookie = callback.headers.getSetCookie().find(cookie => cookie.startsWith('housnimail_session=')).split(';')[0];

  const csrf = await fetch(`${origin}/api/send`, { method: 'POST', headers: { Cookie: sessionCookie, 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(csrf.status, 403);

  const idempotencyKey = '00000000-0000-4000-8000-000000000001';
  const send = () => fetch(`${origin}/api/send`, {
    method: 'POST',
    headers: { Cookie: sessionCookie, Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ to: 'person@example.com', subject: 'A tracked message', body: '<script>alert(1)</script>\nSecond line' })
  });
  const sent = await send();
  assert.equal(sent.status, 201);
  assert.equal((await sent.json()).email.opens, 0);
  assert.equal(gmailCalls, 1);
  const htmlPart = sentMime.split('Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n')[1].split(/\r\n--/)[0].replace(/\r\n/g, '');
  const htmlBody = Buffer.from(htmlPart, 'base64').toString('utf8');
  assert.ok(htmlBody.includes('&lt;script&gt;'));
  assert.ok(!htmlBody.includes('<script>'));
  assert.equal(htmlBody.includes('pixel de suivi des ouvertures'), false);
  const pixelUrl = htmlBody.match(/src="(https:\/\/track\.example\.test\/t\/[a-f0-9]{64}\.gif)"/)?.[1];
  assert.ok(pixelUrl, 'message contains an opaque HTTPS tracking pixel');

  const localPixelUrl = `${origin}${new URL(pixelUrl).pathname}`;
  assert.equal((await fetch(localPixelUrl)).status, 200);
  assert.equal((await fetch(localPixelUrl)).status, 200);
  const duplicate = await send();
  assert.equal(duplicate.status, 200);
  assert.equal(gmailCalls, 1, 'an identical request ID does not send a duplicate message');
  const records = await (await fetch(`${origin}/api/emails`)).json();
  assert.equal(records.emails.length, 1);
  assert.equal(records.emails[0].opens, 2);
  assert.equal(records.emails[0].recipient, 'person@example.com');
  const disconnected = await fetch(`${origin}/api/disconnect`, { method: 'POST', headers: { Cookie: sessionCookie, Origin: origin } });
  assert.equal(disconnected.status, 200);
  const deleted = await fetch(`${origin}/api/emails`, { method: 'DELETE', headers: { Origin: origin } });
  assert.equal(deleted.status, 200, 'local history can be cleared after Gmail is disconnected');
  assert.equal((await (await fetch(`${origin}/api/emails`)).json()).emails.length, 0);
});

test('does not start OAuth if configuration is missing', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'housnimail-test-'));
  const app = createAppServer({ env: {}, databasePath: join(directory, 'test.sqlite'), fetchImpl: async () => { throw new Error('must not call network'); } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); app.db.close(); await rm(directory, { recursive: true, force: true }); });
  const response = await fetch(`http://127.0.0.1:${app.server.address().port}/auth/google`);
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /OAuth is not configured/);
});
