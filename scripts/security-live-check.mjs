// Safe live checks: no cookies, credentials, email sends, or same-origin writes.
// The origin is supplied by the caller so this repository names no particular
// deployment: node scripts/security-live-check.mjs https://your-worker.workers.dev
const origin = (process.argv[2] || process.env.HOUSNIMAIL_ORIGIN || '').replace(/\/$/, '');
if (!origin) {
  console.error('Usage: node scripts/security-live-check.mjs <https://your-worker-origin>');
  process.exit(2);
}
const results = [];
async function get(path) {
  return fetch(`${origin}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
}
const configResponse = await get('/api/config');
const config = await configResponse.json();
results.push({ check: 'anonymous configuration hides accounts and credentials', pass: configResponse.status === 200 && config.connected === false && config.selectedEmail === null && !/secret|refreshToken|accessToken/.test(JSON.stringify(config)) });
for (const [path, key] of [['/api/emails', 'emails'], ['/api/accounts', 'accounts']]) {
  const response = await get(path);
  const data = await response.json();
  results.push({ check: `anonymous ${key} is empty`, pass: response.status === 200 && Array.isArray(data[key]) && data[key].length === 0 });
}
for (const path of ['/.env', '/.dev.vars', '/wrangler.jsonc', '/cloudflare/worker.mjs', '/server.mjs', '/package-lock.json']) {
  const response = await get(path);
  const text = await response.text();
  results.push({ check: `${path} is not publicly served`, pass: response.status === 404 || (response.headers.get('content-type')?.includes('text/html') && text.includes('<!DOCTYPE html>')) });
}
const home = await get('/');
for (const [header, expected] of [['x-content-type-options', 'nosniff'], ['x-frame-options', 'DENY'], ['referrer-policy', 'no-referrer']]) results.push({ check: header, pass: home.headers.get(header) === expected });
results.push({ check: 'strict script and frame policy', pass: /script-src 'self'/.test(home.headers.get('content-security-policy')) && /frame-ancestors 'none'/.test(home.headers.get('content-security-policy')) });
results.push({ check: 'HSTS', pass: /max-age=/.test(home.headers.get('strict-transport-security')) });
const oauth = await get('/auth/google');
const cookies = oauth.headers.getSetCookie();
results.push({ check: 'OAuth cookie is secure and short lived', pass: oauth.status === 302 && cookies.some(cookie => cookie.startsWith('__Host-housnimail_oauth=') && ['HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=600'].every(flag => cookie.includes(flag))) });
const callback = await get('/auth/google/callback?state=invalid&code=invalid');
results.push({ check: 'invalid OAuth callback rejected', pass: callback.status === 400 });
for (const [path, method] of [['/api/send', 'POST'], ['/api/accounts/select', 'POST'], ['/api/disconnect', 'POST'], ['/api/emails', 'DELETE']]) {
  const response = await fetch(`${origin}${path}`, { method, redirect: 'manual', headers: { Origin: 'https://attacker.example', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
  results.push({ check: `cross-site ${method} ${path} blocked`, pass: [401, 403].includes(response.status) });
}
const extensionOrigin = 'chrome-extension://edimoobpddbjilfconeckmlgngkllapl';
const preflight = await fetch(`${origin}/api/extension/prepare`, { method: 'OPTIONS', headers: { Origin: extensionOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }, signal: AbortSignal.timeout(15000) });
results.push({ check: 'only the private extension origin receives CORS access', pass: preflight.status === 204 && preflight.headers.get('access-control-allow-origin') === extensionOrigin && preflight.headers.get('access-control-allow-credentials') === 'true' });
for (const requestOrigin of [extensionOrigin, 'https://attacker.example']) {
  const response = await fetch(`${origin}/api/extension/prepare`, { method: 'POST', headers: { Origin: requestOrigin, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(15000) });
  results.push({ check: `${requestOrigin === extensionOrigin ? 'anonymous' : 'foreign-origin'} extension registration blocked`, pass: response.status === (requestOrigin === extensionOrigin ? 401 : 403) });
}
console.log(JSON.stringify({ origin, checks: results.length, passed: results.filter(item => item.pass).length, results }, null, 2));
if (results.some(item => !item.pass)) process.exitCode = 1;
