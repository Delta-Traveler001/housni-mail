# Housni Mail security review — 25 October 2026

## Scope and current status

Reviewed the deployed Cloudflare application, its Worker and dashboard source, database migrations, local server, deployment configuration, dependency lockfile and tests using the `security-review` and `ecc-guide` skills. The older AUDIT.md describes earlier development stages; this report supersedes its Cloudflare configuration and security status.

No critical vulnerability or public credential exposure was confirmed in the checks performed. Several defense and session-management gaps were found, fixed, and deployed to `https://clairmail.clairmail-tracker.workers.dev/` as Worker version `6f7ff426-701b-4108-bf84-9d3533557220`. The user's Chrome session remains connected to Gmail.

## Findings and corrections

| Finding | Impact | Correction | Deployment status |
|---|---|---|---|
| The local deployment tool depended on undici 7.29.1, with three upstream advisories (including a high severity denial of service). | Affects Wrangler/Miniflare on the developer PC; these packages are not included in the deployed Worker. The affected EventSource/SRI paths are not part of Housni Mail's runtime. | Pin the transitive dependency to 7.30.1 via an npm override and update the lockfile. | Installed locally; npm audit reports zero known vulnerabilities. |
| Worker JSON requests had no application size bound. | An authenticated caller could force unnecessarily large allocations before input validation. | Read the stream with a 128 KiB byte limit; reject oversized declared or streamed bodies, malformed JSON and unsupported content types. | Live. |
| Worker JSON helper spread a Headers object as a plain object. | Disconnect responses lost their Set-Cookie headers, leaving stale sender/session cookies in the browser. Server-side session deletion still protected the last active session. | Preserve Headers correctly, including multiple Set-Cookie values. | Live. |
| Disconnecting the final Gmail account removed only the current owner session. | Other existing browser sessions could remain logged in after the final account was disconnected. | Invalidate all sessions belonging to that owner when their final Gmail connection is removed. | Live. |
| Existing sessions were not checked against the currently configured owner address. | Changing the primary address would not by itself invalidate a former owner's sessions. | Require each session's owner hash to match the configured primary address. | Live. |
| Public API, OAuth and tracking requests lacked application throttling; sending used separate count and insert statements. | Abuse could consume free request/database quotas. Concurrent requests could race the intended owner send cap. | Add Workers rate-limit bindings (OAuth 20/minute per hashed source address; API 120/minute per hashed source address; public tracking database work 120/minute per Cloudflare location). Reserve owner send slots atomically in one SQL statement, capped at ten per ten minutes. | Live; no database migration required. |
| CSV quoting did not neutralize spreadsheet formulas in subjects or other fields. | An exported cell starting with a formula marker could be interpreted by spreadsheet software. Fields are entered by the app owner, so this is a defense against unsafe exports, not an inbound-email exploit. | Prefix dangerous formula-leading text and control characters with an apostrophe before CSV escaping. | Live for Cloudflare dashboard; also fixed locally. |
| No application HSTS header or explicit HTTPS redirect; malformed cookie encoding produced a generic server error. | Missing additional transport hardening and avoidable error handling failures. | Add HSTS and HTTPS redirect; treat malformed cookie encoding as an absent cookie. Keep internal credential errors generic. | Live. |
| Cloudflare-specific UI incorrectly claimed that records stayed in a local database. | Misleading description of where personal tracking data is stored. | Identify Cloudflare storage accurately and describe encryption specifically for Gmail authorizations. | Live. |
| Deployment artifacts and .dev.vars were not explicitly ignored. | Future accidental version-control inclusion of local credential files or build artifacts. | Ignore .wrangler/ and .dev.vars files. No Git repository exists here, so history could not be audited. | Applied locally. |

## Verified controls

- Initial sign-in accepts only the configured, verified primary Google email. Secondary sender accounts can be linked only from an existing owner session.
- OAuth uses a random state value, an HttpOnly/Secure host-only temporary cookie and PKCE S256. Invalid states are rejected before Google token exchange. SameSite=Lax is deliberate for Google's cross-site return; origin checks protect state-changing API requests.
- Gmail authorization requests only identity/email and gmail.send. There is no inbox-reading scope in this application.
- Access and refresh tokens are encrypted with AES-256-GCM before D1 storage. Tests decrypt the stored result with the test key to verify it contains the intended credential while the stored row contains no plaintext token.
- Owner session tokens are unguessable, stored hashed in D1, expire after 30 days, and use HttpOnly/Secure host-only cookies.
- History and sender-account queries are scoped to the current owner. Selecting an account belonging to another owner is rejected.
- SQL input uses bound parameters. Email address and header validation prevent CR/LF header injection. Email HTML and displayed text fields are escaped.
- State-changing APIs check the exact Origin. Sending additionally requires JSON, a request identifier and an authenticated selected Gmail account. Retrying a completed request identifier does not send twice.
- Tracking tokens are random 256-bit values; only their hashes are stored. The tracking endpoint returns an image without exposing recipients, stored records or database errors.
- CSP restricts scripts to the same origin without unsafe-inline/unsafe-eval. Framing is denied, MIME sniffing is disabled, referrers are suppressed and JSON data is not cached.
- Public static assets contain only the intended dashboard files. A targeted source secret scan found no matching credential patterns. Live checks found no publicly served environment, deployment configuration, server source or lockfile.

## Verification evidence

- `npm test`: **20 passing, zero failures**. Includes real in-memory SQLite migrations and queries with mocked Google/Gmail responses, owner isolation, OAuth state/PKCE, credential encryption, forged origins with a valid owner session, header injection, HTML escaping, request limits, expired sessions, last-account session invalidation, concurrent send limiting, CSV safety and generic errors. No real mail was sent.
- `npm audit --json` after the override: **zero known vulnerabilities** across production and development dependencies.
- Wrangler deployment dry run: **passes**, includes five static assets and all three rate-limit bindings.
- `node scripts/security-live-check.mjs`: **20/20 pass after deployment**, including the previously missing HSTS header. Live probes use no session cookie; cross-origin mutations are rejected before they can write data. No live stress test, deletion or real mail send was performed.
- Live Chrome observation after deployment: the user's primary Gmail is connected, the compose button is enabled, and the updated storage footer appears. This does not replace a real delivery/open test.

## Remaining operational items and limits

1. Publishing and live verification are complete. After the user expressly authorized the Cloudflare OAuth permissions, Wrangler authenticated through the Windows credential store and deployed Worker version `6f7ff426-701b-4108-bf84-9d3533557220`. The authenticated dashboard and all 20 live checks passed.
2. Cloudflare's token list previously contained two active API tokens: `Housni Mail deployment v5` and the older `patient-star-002f`. The older token retained account-level Workers Scripts Write and D1 Write. Wrangler now has a working OAuth login, so review and revoke obsolete API tokens when appropriate; do not delete them silently during an audit.
3. Cloudflare rate-limit counters are approximate and separate per Cloudflare location. They reduce database abuse but cannot guarantee protection against a distributed attack or exhaustion of the free Workers request allowance. Throttled pixel requests intentionally return the image without adding an open event, so counts can under-report during a flood.
4. The dashboard shell and tracking URL remain publicly reachable. Personal history and Gmail operations require the owner session; knowing the URL does not grant that session. A stolen valid owner session or compromised Cloudflare deployment account is still a trust-boundary failure.
5. Google Testing mode may require Gmail reconnection after seven days. This is separate from the owner's 30-day app session. The audit does not certify Google's or Cloudflare's account infrastructure, the entire PC, browser extensions or all possible future attacks.
6. A real Gmail delivery/open test remains outstanding. Opens are approximate image loads; forwarding cannot be reliably confirmed or counted.

References checked: [Google web-server OAuth guidance](https://developers.google.com/identity/protocols/oauth2/web-server), [Google OAuth best practices](https://developers.google.com/identity/protocols/oauth2/resources/best-practices), [Cloudflare Workers rate-limit bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Dependency advisory details were obtained from npm audit.
