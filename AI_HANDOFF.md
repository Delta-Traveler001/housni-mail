# Housni Mail handoff for another AI

Updated: 25 October 2026. This is a working-state guide, not a claim that every future Gmail delivery will be tracked.

## Start here

The app source is in:

`<your project folder>`

Open that **folder** in VS Code or give its path to an AI that can read files on this PC. The parent folder also contains `AGENTS.md` (read it first), a checkout of REA in `rea/`, and skill/reference material. Files under the parent's `sources/` are synced, read-only reference material; do not edit, rename, move, or delete them.

The live personal app is [Housni Mail](https://your-worker.your-subdomain.workers.dev/). The owner uses Gmail in Chrome with the unpacked extension from `courrier-studio/extension/`; the dashboard shows tracked sends and approximate opens. This is a personal project, not a public product. The user prefers plain English, one step at a time, and no repeated progress messages when nothing has changed. They do not want billing or paid services started without discussing the costs.

## What was built

- Cloudflare Worker (`cloudflare/worker.mjs`) serves the dashboard, handles Google OAuth, sends tracked mail from the dashboard composer, registers Gmail-extension tracking, returns the tracking image, redirects tracked links, sends alert emails, and exposes the owner's history.
- Cloudflare D1 database `housnimail` stores encrypted Gmail sender credentials, owner sessions, tracked-message metadata, open counts, tracked links with their click counts, and alert bookkeeping. Migrations are in `cloudflare/migrations/`.
- Chrome extension `extension/` inserts a 1×1 tracking image when the owner sends **normally from Gmail in Chrome**. Its installed extension ID is `edimoobpddbjilfconeckmlgngkllapl`; `wrangler.jsonc` limits extension API access to this origin. The owner must also be signed into the Housni Mail dashboard in the same Chrome profile. The extension does not read the inbox through Gmail API.
- Extension version `0.1.2`, 26 October 2026: the manifest declares an `action` and `background.js` handles `chrome.action.onClicked`, so clicking the toolbar icon opens the dashboard, reusing an open Housni Mail tab. Confirmed working in Chrome by the owner. No new permission was needed: `tabs.query` filtered by the Worker origin is covered by the existing `host_permissions`. The manifest `key` pins the extension ID, so removing and re-loading it unpacked keeps the ID the Worker trusts. Previous files are kept as `extension/manifest.json.bak` and `extension/background.js.bak`. The extension declares no icons, so Chrome shows a default grey letter tile.
- The older local-only implementation is `server.mjs`, `index.html`, `app.js`, and `styles.css`, with optional local SQLite in `data/`. The deployed Worker uses `cloudflare/public/` for its dashboard assets. Do not mistake the local files for the live UI.
- The original local launcher and Windows icon are `launcher.mjs`, `launch-housnimail.vbs`, and `housnimail.ico`; they are not required for the deployed Gmail extension workflow.
- The desktop shortcut `%USERPROFILE%\OneDrive\Desktop\Housni Mail.lnk` runs `launch-housnimail.vbs`. On 26 October 2026 that script was changed to open the deployed Worker URL directly. Until then it started the old local `server.mjs` on `http://localhost:3000/`, which showed the dashboard with zero emails and a Google connect button that could not work, because Google's registered redirect address belongs to the Worker origin. The previous script is kept as `launch-housnimail.vbs.bak`. `launcher.mjs` is untouched and still backs `npm run open` for local development. `README.md` and `AUDIT.md` still describe the old shortcut behaviour in places.

The user specifically wants the tracking image without an extra visible sentence in the outgoing email. The extension source now has no such sentence. On 25 October 2026, the same sentence was also removed from **both** the live Worker composer and the local server composer. The Worker change was deployed successfully as version `71afe226-6805-4ad0-abf2-558fad1f478e`. Already-sent emails cannot be changed.

## Added on the evening of 25 October 2026

All of the following is deployed and live. Final Worker version: `455b2d08-7e18-49bb-afd7-135c4648e40f`.

- **Per-recipient pixels.** `POST /api/send` accepts a comma- or semicolon-separated recipient list (max 10, duplicates collapsed case-insensitively). Each address gets its own copy, its own `tracked_emails` row, its own token and a `To:` header naming only them, so recipients are not disclosed to each other and an open is attributed to one person. Each recipient consumes one of the ten rate-limit slots. The first recipient keeps the caller's `Idempotency-Key`; later ones use `<key>:<index>`, so retries stay idempotent. The response now returns `emails` alongside the original `email`.
- **Link-click tracking.** Links in the composer body are rewritten to `/c/<token>` (max 20 per message, `http`/`https` only). `GET /c/<token>` records the click and 302-redirects to the real destination; an unknown token returns 404 and redirects nowhere. The reader still sees the genuine URL as the link text, and the plain-text MIME part keeps the original link untouched. Migration `0003_link_clicks.sql`.
- **Alerts.** An email reaches the owner on a message's **first** open, again on its **fourth**, and on **every** link click. Alert mail is built by `buildAlertMime` and deliberately carries no pixel, so alerts cannot trigger alerts. They are sent through `ctx.waitUntil`, so the tracking image and link redirects are never delayed. `sent_alerts` has `UNIQUE(email_id, kind)` so simultaneous pixel loads cannot send the same alert twice. Migration `0004_open_alerts.sql`.
- **Dashboard.** A new `Clics détectés` column (also in the CSV export), and the page now refreshes itself every 30 seconds — paused while the composer modal is open and while the tab is hidden, resuming on `visibilitychange`.
- **A composer that could actually be opened.** The `Envoyer un email suivi` modal existed in the HTML but nothing revealed it: the only button, `Ouvrir Gmail`, just calls `window.open`. A second button, `Envoyer depuis Housni Mail` (`#openComposer`), now opens it. Without this the link-click feature was unreachable.

**Scope trap worth knowing.** Link rewriting and therefore click tracking happen **only** in the dashboard composer path (`/api/send`). Sending from Gmail with the extension uses `/api/extension/prepare` and does **not** rewrite links. The owner normally writes in Gmail, so a test sent from Gmail will always show 0 clicks — that is correct behaviour, not a fault. Making clicks work from Gmail means teaching `extension/content.js` to rewrite anchors before send, plus another extension reload.

## Current verification status

- `npm test`: **26/26 passed** after the alerts work. In this environment, three tests open temporary localhost servers and require local network permission; a sandboxed run can fail with `EACCES 127.0.0.1` without indicating a code failure.
- `node scripts/security-live-check.mjs`: **23/23 passed** against the deployed site after the final publish. These are safe HTTP/security checks, not proof of a new Gmail delivery.
- **Per-recipient pixels, link clicks and alerts are covered by tests but have not been exercised in a real delivery.** The only real sends on 25 October went through the Gmail extension, so no message with a rewritten link has been delivered and clicked, and no alert has been seen arriving in the owner's inbox. Verify these before describing them as proven.
- The D1 stub in `tests/security.test.mjs` now returns write results as `{ success, meta: { changes, last_row_id } }`, matching real D1. It previously returned node:sqlite's raw shape, which silently broke any code reading `meta.changes`.
- An earlier real self-addressed Gmail send/open test showed that Gmail delivered the pixel and the dashboard recorded one tracked email and one open. That was before the most recent no-visible-sentence fix.
- **The no-visible-sentence fix is confirmed in a real Gmail delivery.** On 25 October 2026 the owner reloaded the unpacked extension, refreshed Gmail, and sent a real message at 20:53. Verified in the owner's own Chrome: the delivered body carried the tracking image (`/t/ff42504b…gif`) and **no** visible sentence, while the 18:47 message in the same thread still showed the old `Note : ce message contient un pixel de suivi des ouvertures.` The dashboard logged `Re: digidigi` at `25 oct. 2026, 20:53` with 3 opens. Already-sent messages keep the old sentence and cannot be repaired.
- A reload is still required after **any** future change to `extension/`; deploying the Worker does not refresh Chrome's unpacked extension. If a fresh send shows stale behaviour, suspect the reload before the code: check `chrome://extensions`, then confirm the Gmail compose toolbar shows the `Suivi auto ✓` button.
- Avoid sending a real email to a third party for testing. A self-addressed test is sufficient and should use the owner's chosen Gmail account.

## Important files

| Path | Purpose |
| --- | --- |
| `README.md` | General setup and feature limits; parts of its test-status text predate the latest real browser test. |
| `AI_HANDOFF.md` | This current handoff. |
| `cloudflare/worker.mjs` | Live server code, Google OAuth, send, extension registration, pixel and history APIs. |
| `cloudflare/public/` | Live dashboard HTML, JS, CSS, icon. |
| `cloudflare/migrations/` | D1 schema: initial, multi-Gmail, `0003_link_clicks.sql`, `0004_open_alerts.sql`. |
| `wrangler.jsonc` | Worker name, bindings, D1 ID, non-secret public configuration. |
| `extension/content.js` | Gmail compose interception and pixel insertion. |
| `extension/background.js` | Calls the owner's Worker from the extension. |
| `extension/manifest.json` | Extension version, ID key, host/site permissions. |
| `tests/` | Worker, security, extension and local-server checks. |
| `scripts/security-live-check.mjs` | Non-destructive live endpoint/security checks. |
| `scripts/sync-cloudflare-assets.mjs` | Checks/preserves the Cloudflare-specific dashboard assets. |
| `SECURITY_REVIEW.md`, `AUDIT.md`, `IMPLEMENTATION_PLAN.md` | Historical reviews and plans. Read with dates in mind; some status statements are superseded by this file. |

## How to continue safely

1. Read the parent's `AGENTS.md`, this file, `README.md`, and the exact source relevant to the next change.
2. Work in `courrier-studio/`, not `sources/`. Node.js 24+ and the installed dependencies are expected. If dependencies are absent, run `npm ci` from this folder.
3. Run `npm test` after a code change. Use `node scripts/security-live-check.mjs` for the deployed site's read-only health/security checks.
4. To publish Worker code, the previous successful command from this folder was `node node_modules/wrangler/bin/wrangler.js deploy --keep-vars`. `--keep-vars` preserves the existing live settings/secrets. Cloudflare authentication belongs to the owner's account and might need renewal. For dashboard asset edits, modify `cloudflare/public/`; the local `index.html`/`app.js`/`styles.css` are separate.
5. Database changes need a reviewed migration and backup/impact assessment before applying them to the live D1 database. Avoid casual edits to production data. **Always run `wrangler d1 migrations list housnimail --remote` first and confirm only your new file is pending.** `0002_multiple_gmail_accounts.sql` contains `ALTER TABLE ... ADD COLUMN` and `DROP TABLE oauth_sessions`; if the bookkeeping ever lost it, an apply would re-run those against live data. Apply the migration **before** deploying code that reads the new tables, or the history page errors.
   Wrangler cannot authenticate from a non-interactive shell. Run it in the owner's own terminal so it can open Cloudflare's OAuth page, or have them set `CLOUDFLARE_API_TOKEN` themselves. Never handle that token for them.
6. After changing extension files, Chrome's unpacked extension must be reloaded on the user's PC, followed by a Gmail tab refresh. Extension changes are **not** published by deploying the Worker.
7. Verify user-visible behavior with a new self-addressed Gmail message and check the delivered body plus Housni Mail history. Open counts are only image requests; they can be affected by Gmail caching, image blocking, prefetching, relays, or forwarding.

## Access and secrets

The folder gives another AI the **code**, not automatic access to the owner's Google, Gmail, Cloudflare, or Chrome sessions. If the AI runs on this same PC with filesystem access, give it this absolute folder path and this file. If it runs elsewhere, share a copy of the project source folder **without** `node_modules/`, `.wrangler/`, `data/`, `.env`, `.dev.vars`, browser profiles, logs, tokens, or database files. Those may contain private data or credentials. `wrangler.jsonc` has identifiers and a public OAuth client ID but no client secret.

Never paste OAuth client secrets, Cloudflare tokens, Gmail refresh tokens, encryption keys, browser cookies, or raw tracking URLs into an AI chat or commit them to source. The deployed Worker uses Cloudflare protected secrets for private settings. A different AI should request the minimum account access needed through the owner's own login/authorization, and should never assume prior authorizations carry over.

## Functional limits

- It tracks messages sent through the Chrome extension or Housni Mail's own composer. It does not retroactively track messages sent without it, and Gmail mobile is not covered.
- It records the addressed recipient and approximate pixel loads. It cannot identify who actually opened a forwarded copy or reliably count forwards.
- **Forwards cannot be counted or attributed, and no amount of work will change that.** A forward happens in the recipient's client and is never reported to the sender. A forwarded copy still carries the *original* recipient's token, so a later load is indistinguishable from the original recipient reopening the message — per-recipient pixels do not help. Gmail proxies images through `googleusercontent.com`, stripping the IP, device and location a heuristic would need. Mailsuite (formerly Mailtrack) has the same limit and says so in its own help centre; it merely infers a forward from an unusually high open count and labels the thread "Active". Keep the dashboard's `Non mesurable` rather than inventing a guess.
- **Pixel blocking cannot be detected directly.** Blocking produces silence, and silence is indistinguishable from not yet opened, read offline, in spam, or never delivered. The one sound signal is a **click with no recorded open**: the reader clearly engaged while the image never loaded. That inference only became possible once click tracking existed; it is not yet implemented as a flag.
- Click records store only timestamps — no IP address, no user agent — matching `open_events` and the project's privacy-minimal design. This is deliberate: clicks *could* expose a real IP, since they are not proxied. Changing that is the owner's decision, not an implementation detail.
- **Open counts inflate on reply threads.** A tracked reply quotes the earlier messages, and those quotes still contain their own pixels, so one tracked reply can ship several pixels at once. Opening the thread once then fires every pixel in it, and each older message's count rises again. Observed on 25 October 2026: the 20:53 reply carried four Housni Mail pixels, and the older messages in that thread had climbed to 12, 16 and 23 opens from repeated views of the same thread. Only a message that starts a fresh thread gives a count that refers to itself alone. Do not read a high number on a reply chain as a high number of readings.
- The image is not visibly rendered in the email body, but it remains discoverable in message source; never promise that tracking is impossible to detect.
- Google OAuth Testing mode may expire Gmail refresh tokens after seven days. This depends on the Google project's publication status and token conditions, not the Worker deployment.

## Added on 26 October 2026 — phone access

- The dashboard is installable on a phone home screen. `cloudflare/public/manifest.webmanifest` declares `display: standalone`, scope `/`, and PNG icons generated from `favicon.svg` with `sharp`: `icon-192.png`, `icon-512.png`, and a square `apple-touch-icon.png` (iOS applies its own rounding, so that one is deliberately not pre-rounded). `index.html` links the manifest and carries the `apple-mobile-web-app-*` tags. The Worker serves these through the existing assets fallback; no Worker code changed. Deployed version `e595d8d4-0f84-48c0-9e4e-e2c61c6749b6`.
- **A real CSS cascade bug was fixed.** A theme layer partway down `cloudflare/public/styles.css` re-sets `.main-area{margin-left:248px}` with no media query, after the `max-width:820px` rule that sets it to `0`. Source order meant the desktop margin always won, so on a phone the sidebar slid away but the content stayed pushed 248px off-screen. The fix is a `@media(max-width:820px){.main-area{margin-left:0}}` block appended at the very end of the file; **it must stay last**. Verified at 375px: no horizontal overflow, stat cards in two columns, composer modal 335px wide and usable. Previous file kept as `styles.css.bak`.
- **The Chrome extension cannot work on an iPhone.** iOS Gmail has no extensions, so sending from the phone must go through the dashboard composer (`Envoyer depuis Housni Mail`). That path is also the only one that rewrites links for click tracking, so phone sends get click tracking and Gmail-app sends never will.
- Phone notifications already work with no extra build: alert emails arrive in the owner's Gmail, and the iPhone Mail or Gmail app pushes them. Web Push would require a service worker and VAPID keys; it has not been built and is not needed for alerts to reach the phone.
- Owner sessions last 30 days (`worker.mjs`, `owner_sessions` lookup window and cookie `Max-Age`), so a phone stays signed in for a month.
- **Verified on the owner's iPhone on 26 October 2026:** Add to Home Screen works, and the Google sign-in round trip completes inside the standalone app, so `"display": "standalone"` stays. iOS gives a standalone web app its own cookie store, separate from Safari, so the sign-in must be done from inside the installed app. If that ever breaks, the fallback is `"display": "browser"` in the manifest.

## Renamed to Housni Mail on 26 October 2026

- The owner asked for the old name to appear nowhere. Everything visible is now **Housni Mail** (two words): dashboard title and wordmark, web app manifest, `api/config`'s `app` field, all French copy, alert emails, the extension (`Housni Mail for Gmail`, version `0.1.3`), the docs, and the desktop shortcut (`Housni Mail.lnk`, launching `launch-housnimail.vbs` with `housnimail.ico`). Internal identifiers use the single word `housnimail` because they cannot contain spaces: cookies `__Host-housnimail_session` / `_sender` / `_oauth`, rate-limit keys, and MIME boundaries. Deployed version `0f55eb45-499f-431a-bdb6-f03f28f791fb`; tests 26/26.
- **Renaming the cookies signed everyone out once.** Existing sessions used the old cookie names and no longer match, so the owner had to connect Gmail again on desktop and phone. This is expected, not a fault.
- **The live address deliberately still contains the old name** and was excluded from the rename: `https://your-worker.your-subdomain.workers.dev`. Do not "finish the job" by renaming it casually. Three separate things depend on it:
  1. Every tracking pixel and rewritten link in every **already-sent** email points at this host. Change it and all past tracking stops resolving.
  2. It is the registered Google OAuth redirect origin. A new host means sign-in fails until the owner adds the new callback URL in Google Cloud Console themselves.
  3. The extension's `host_permissions`, its `content.js` host check, and the Worker's `EXTENSION_ORIGIN` are pinned to it.
- Renaming the Worker in `wrangler.jsonc` changes only the first label of the address. The second label is the **account-level workers.dev subdomain**, not a per-Worker setting, so the old name cannot be removed from the URL by changing this repo at all. Removing it entirely requires the owner to change the workers.dev subdomain in the Cloudflare dashboard, or to attach a custom domain — **the latter costs money and must be discussed with the owner first.**
- The owner’s own `wrangler.jsonc` keeps its original Worker and D1 names for the same reason (the published example uses neutral ones). The D1 database name is an identifier of the live data store; renaming it is a data migration, not a cosmetic change.
- Pre-rename copies of every changed file are in the session scratchpad, and older `.bak` files in the repo still contain the previous name.

## Click-tracking on/off switch — 26 October 2026

- The composer now has a **Suivre les clics sur les liens** toggle (`#trackClicksToggle` in `cloudflare/public/index.html`). Default **off**: links go out exactly as typed, no rewriting, no `tracked_links` rows. On: links are rewritten through `/c/...` as before. The open pixel is unaffected either way — this gates link rewriting only.
- Flow: `app.js` sends `trackClicks` (boolean) in the `/api/send` body; `validateMessage` reads `input.trackClicks === true` (absent/false ⇒ no rewriting, so older callers and the extension path are unaffected); `deliverToRecipient` takes a `trackClicks` param and only runs the `extractLinks` loop when true; `sendTrackedEmail` passes it through. `linkifyHtml` with an empty map already produces clean escaped text, so no other change was needed.
- **Why off by default:** rewritten links are the most visible sign of tracking (the address shows on hover), so a clean message is the default and click tracking is a deliberate opt-in per send.
- **CSS class collision found and fixed.** The first version named the toggle `.switch`/`.switch-track`, but `styles.css` already has a `.switch` component (`.switch span::before` knob, `.switch input:checked+span`) used elsewhere. Those higher-specificity rules bled onto the new element and produced a doubled/offset knob. Renamed the new toggle to `.linkswitch`/`.linkswitch-track` so it is fully isolated. If you add UI, check for existing class names in this minified stylesheet first.
- Tests: `tests/security.test.mjs` now has the link-rewriting test sending `trackClicks:true`, plus a new test proving that without the flag no link is rewritten and `clicks` stays 0. Suite 27/27.
- Deployed version `5198a2db-557c-4015-8d60-91c30dcac69b`. Verified: the live `styles.css` (no-store fetch) contains the correct `.linkswitch input:checked+.linkswitch-track` rules and `--green` is defined; toggle defaults off. Note: the in-app preview browser cached an older stylesheet mid-session and rendered the toggle grey — that was stale cache, not a defect; a fresh load is correct.
- **Not done, by decision:** nothing was built to hide the pixel from Gmail's "Show original" or to evade image-blocking/privacy scanners. That is detection-evasion against the recipient's own inspection and was declined; the earlier attempt to add it is what a safety classifier stopped. The honest-discretion lever is the opt-out above plus, if the owner ever buys one, a custom domain so links/pixels read as ordinary infrastructure rather than a workers.dev address.
- **30 November 2026: the old local version moved to `legacy/`.** `server.mjs`, `launcher.mjs`, `app.js`, `index.html`, `styles.css`, `csv.mjs` and the root `favicon.svg` now live there, because at the repository root they looked like a second, competing app. Both resolve their paths from their own module directory, so the group moved intact; the local SQLite file is now `legacy/data/`. Updated with them: `package.json` (`start`, `open`), `scripts/sync-cloudflare-assets.mjs` (still the source of `cloudflare/public/csv.mjs`, now read from `legacy/`), and the imports in `tests/server.test.mjs` and `tests/security.test.mjs`. The desktop shortcut is unaffected: `launch-housnimail.vbs` stays at the root and only opens the deployed URL.

## Security audit, 30 November 2026 — three bugs found and fixed

Deployed as Worker version `057f417e-292b-4f85-b3c8-33f27f09ebc6`; 32/32 tests, 23/23 live checks. Each fix has a test that failed before it.

- **Click alerts were an abuse channel (the serious one).** `handleClick` called `sendAlert` on *every* request to a tracked link, and alerts are sent through the owner's own Gmail. Anyone holding one link could loop it at up to the rate limit (120/min) and burn Gmail's ~500/day sending cap in minutes, locking the owner out of sending and risking an abuse flag. Now each link alerts once, claimed through `claimAlert(env, link.emailId, \`click-${link.id}\`)`. Clicks are still all counted. **Do not move that alert back outside the claim.**
- **The click rate limiter used one global key** (`'housnimail-clicks'`), so one client flooding a link exhausted the shared budget and left every genuine reader on a 429 page. Now keyed per hashed `CF-Connecting-IP`, matching the API routes.
- **Open alerts never fired for extension-sent email.** Rows created by `/api/extension/prepare` set `sender_email` but no `sender_account_id`, so `sendAlert`'s lookup by `account_id` found nothing and returned silently. It now falls back to the oldest `gmail_accounts` row for the same `owner_hash`. Since Gmail-composed sending is the owner's main path, most alerts had been silently lost.
- **Left alone deliberately:** the pixel limiter keeps one global key. Keying it per client would not help, because Gmail fetches images through Google's shared proxy addresses, and a flood only stops opens being *recorded* — readers still receive a valid image.
- Audit also confirmed: `npm audit` reports zero vulnerabilities, the Worker imports no third-party code at runtime, extension input rejects CRLF and bounds lengths, alert MIME is base64/`escapeHtml`-encoded so it cannot be injected into, and `/c/<token>` is not an open redirect because targets are fixed at send time and restricted to http/https.
