import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../cloudflare/worker.mjs';

function testEnv(overrides = {}) {
  return {
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    API_RATE_LIMITER: { limit: async () => ({ success: true }) },
    PIXEL_RATE_LIMITER: { limit: async () => ({ success: true }) },
    DB: {
      prepare() {
        return { bind() { return { first: async () => null, all: async () => ({ results: [] }), run: async () => ({ success: true }) }; } };
      },
      batch: async () => []
    },
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    ...overrides
  };
}

test('Cloudflare dashboard configuration exposes no OAuth secrets or account identity', async () => {
  const response = await worker.fetch(new Request('https://housnimail.example.workers.dev/api/config'), testEnv({
    GOOGLE_CLIENT_ID: 'public-client-id',
    GOOGLE_CLIENT_SECRET: 'must-not-leak',
    TOKEN_ENCRYPTION_KEY: 'must-not-leak-either',
    ALLOWED_GMAIL_ADDRESS: 'private@example.com'
  }));
  const config = await response.json();
  assert.equal(response.status, 200);
  assert.equal(config.gmailConfigured, true);
  assert.equal(JSON.stringify(config).includes('must-not-leak'), false);
  assert.equal(JSON.stringify(config).includes('private@example.com'), false);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
});

test('unauthenticated cloud requests cannot read history or send mail', async () => {
  const env = testEnv();
  const history = await worker.fetch(new Request('https://housnimail.example.workers.dev/api/emails'), env);
  assert.deepEqual(await history.json(), { emails: [] });
  const send = await worker.fetch(new Request('https://housnimail.example.workers.dev/api/send', {
    method: 'POST', headers: { Origin: 'https://housnimail.example.workers.dev', 'Content-Type': 'application/json' }, body: '{}'
  }), env);
  assert.equal(send.status, 401);
});

test('the public tracking route returns a non-cached image without exposing token data', async () => {
  const token = 'a'.repeat(64);
  const response = await worker.fetch(new Request(`https://housnimail.example.workers.dev/t/${token}.gif`), testEnv());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /image\/gif/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.ok((await response.arrayBuffer()).byteLength > 0);
});

test('Google connection stays disabled until private owner and OAuth secrets are configured', async () => {
  const response = await worker.fetch(new Request('https://housnimail.example.workers.dev/auth/google'), testEnv());
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /Cloudflare/);
});
