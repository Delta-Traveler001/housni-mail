# Baseline audit

## Scope and evidence

Reviewed `index.html`, `app.js`, `styles.css`, the project `AGENTS.md`, and the current runtime inventory. The app folder contains only a static HTML/CSS/JavaScript dashboard and has no package manifest, server, database, authentication, deployment configuration, or automated checks. The parent project instructions require all files under `sources/` to remain read-only; no source files were changed.

## Findings

| Priority | Finding | Evidence / impact |
|---|---|---|
| Blocker | Dashboard records and open counts are hard-coded examples. | The `emails` array in `app.js` is the entire data source; no API or mail account is connected. The displayed counts do not represent the user's mailbox. |
| Blocker | No email is actually sent or instrumented. | There is no server, Gmail OAuth flow, message sender, or public tracking endpoint. Existing messages cannot be retroactively instrumented. |
| Product limit | Forwarding cannot be counted from an open pixel. | A forwarded message may load the same pixel, but so can previews, proxies, image prefetching, and another device. A pixel request does not identify a forwarding action. |
| High | No persistence or account/session boundary exists. | Search and filtering only operate on in-memory sample data; reload discards app state. |
| High | No operational or release controls exist. | No run instructions, environment configuration, logging policy, privacy/retention policy, security headers, or tests are present. |
| Medium | The interface previously implied more functionality than the code provided. | Static campaign, click, PDF, and performance views were not backed by data. The navigation was reduced to the requested tracking scope in the prior change. |

## Audit conclusion

The current artifact is a visual prototype, not a functioning mail tracker. The plan therefore prioritizes one vertical slice: connect Gmail, send one tracked message, receive open-pixel events, and display the persisted recipient/open count. Forwarding will remain explicitly unavailable. Public production readiness is gated on Google OAuth setup and a stable HTTPS tracking host, neither of which is configured in this workspace.

## Implementation review

### Completed in the local MVP

- Replaced hard-coded sample records with a local Node service and SQLite-backed email/open records.
- Added Gmail OAuth authorization-code + PKCE flow using only `gmail.send`; access tokens stay in server memory.
- Added recipient/subject/body validation, safe HTML escaping, visible open-tracking disclosure, per-message unguessable pixel tokens, request idempotency, and a per-session send limit.
- Added dashboard loading, recipient search, opened/unopened filters, details, CSV export, Gmail connect/disconnect, and confirmed local-history deletion.
- Added loopback-only binding and Host/Origin checks, response security headers, strict script/style CSP, `.env` exclusion, and no external package dependencies.
- Added `README.md`, `.env.example`, `IMPLEMENTATION_PLAN.md`, and this audit. The project `sources/` tree remains untouched.

### Verification evidence

- `node --check server.mjs`: pass.
- `node --check app.js`: pass.
- `npm test`: 4 tests pass. They simulate Google token exchange and Gmail send; no real Gmail account was accessed and no email was sent.
- Browser preview at `http://localhost:3000/`: rendered the live API-backed empty state and correctly showed that OAuth configuration is missing.
- Dependency review: no third-party npm dependencies are declared.
- Diff review: this workspace mirror has no Git repository, so Git diff/status could not be used. The changed files were reviewed directly; `sources/` was not written.

### Remaining release blockers

1. No Google Cloud OAuth client is configured. Add the client's ID and secret locally to `.env`; do not send secrets in chat. Public OAuth use of `gmail.send` may require Google's sensitive-scope verification.
2. No public HTTPS tracking host is configured. Sending remains disabled until `PUBLIC_BASE_URL` is an HTTPS origin and only its `/t/` route is exposed to the internet and routed to the local service.
3. No real-account verification has been performed. After Google setup, test with a mailbox and recipient you control, then confirm actual Gmail delivery and pixel behavior across the relevant mail clients.
4. This remains a local single-user MVP. It is not safe to expose the dashboard/API publicly or to call it production-ready; multi-user auth, isolation, managed storage, retention policy, monitoring, backups, and a deployment security review remain future release gates.

### Current audit verdict

**Local MVP: ready for user configuration and controlled testing. Public production app: not ready.** Forward counts remain fundamentally unavailable; the product marks them as such instead of inferring them from opens.

## Product finish review (2026-10-25)

- Reworked the live dashboard styling around a restrained green/ink palette, with visible keyboard focus, reduced-motion handling, and clearer layout hierarchy across desktop and mobile widths.
- Added a designed first-run state with no sample metrics, more direct Gmail setup guidance, a dedicated Housni Mail mark, and concise, accurate wording about open-pixel limits.
- Added `launcher.mjs`, `npm run open`, a branded Windows icon, and `%USERPROFILE%\OneDrive\Desktop\Housni Mail.lnk`. The shortcut runs a hidden Windows Script Host wrapper, which opens the launcher; the launcher detects the existing service or starts it before opening the dashboard.
- The dashboard and app icon remain usable with local-only setup, but Gmail sending requires the user's OAuth configuration and recipient-side tracking still requires a reachable HTTPS endpoint. No real email or real Gmail account was used in this review.
- A live endpoint check found that `/favicon.svg` was omitted from the server's explicit static-asset allowlist. Added it and added a regression test for the HTML, JavaScript, CSS, SVG icon, content types, and baseline response headers.
- Verification after the fix: `node --check server.mjs`, `node --check app.js`, and `node --check launcher.mjs` pass; all 5 automated tests pass with loopback access; `/`, `/app.js`, `/styles.css`, `/favicon.svg`, `/api/config`, and `/api/emails` return HTTP 200; config truthfully reports Gmail and public tracking as unconfigured; no real email or Gmail account was used.
- The launcher was run against the live local service; the browser shows the no-data first-run state without sample activity. This verifies the local app surface, not real Gmail delivery or recipient-side tracking.

