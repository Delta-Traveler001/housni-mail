import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);

// A fresh clone has no wrangler.jsonc: it carries the owner's own Cloudflare
// identifiers and is git-ignored. Fall back to the published example so the
// suite still runs for anyone who clones the repository.
const ownConfig = new URL('wrangler.jsonc', root);
const hasOwnConfig = existsSync(fileURLToPath(ownConfig));
const config = JSON.parse(readFileSync(hasOwnConfig ? ownConfig : new URL('wrangler.jsonc.example', root), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('extension/manifest.json', root), 'utf8'));

function extensionId(key) {
  const hash = createHash('sha256').update(Buffer.from(key, 'base64')).digest().subarray(0, 16);
  return [...hash].flatMap(byte => [byte >> 4, byte & 15]).map(value => String.fromCharCode(97 + value)).join('');
}

test('the Gmail extension asks for the narrowest possible access', () => {
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, ['https://mail.google.com/*']);
  assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.host_permissions.length, 1);
  assert.match(manifest.host_permissions[0], /^https:\/\/[^/*]+\/\*$/);
});

// Checked without naming a particular host, so a fork that points the
// extension at its own Worker still passes.
test('the extension and its background worker agree on one tracking origin', () => {
  const source = readFileSync(new URL('extension/background.js', root), 'utf8');
  const base = source.match(/const base = '([^']+)'/)?.[1];
  assert.ok(base, 'background.js must declare a base URL');
  assert.equal(manifest.host_permissions[0], `${base}/*`);
});

test('the configured extension origin matches the extension key', {
  skip: hasOwnConfig ? false : 'wrangler.jsonc is absent; wrangler.jsonc.example holds a placeholder id'
}, () => {
  assert.equal(config.vars.EXTENSION_ORIGIN, `chrome-extension://${extensionId(manifest.key)}`);
});
