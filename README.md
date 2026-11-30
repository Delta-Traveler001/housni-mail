# Housni Mail

[![tests](https://github.com/Delta-Traveler001/housni-mail/actions/workflows/tests.yml/badge.svg)](https://github.com/Delta-Traveler001/housni-mail/actions/workflows/tests.yml)

Housni Mail is a local, single-user Gmail email tracker. It sends tracked messages through Gmail and records the recipient, subject, send time, and requests for an opaque open-tracking pixel. It does not read your mailbox or import old sent mail.

![The Housni Mail dashboard, signed out](docs/dashboard.jpg)

## Build your own

This project is open source so that anyone can run their own copy. Nothing in this repository connects to the original author's account: there are no API keys, no OAuth client secret, no Gmail credentials and no tracking data. You bring your own Cloudflare account, your own Google OAuth client and your own Gmail address, and you get a completely independent instance.

Two things you must change after cloning:

1. Copy `wrangler.jsonc.example` to `wrangler.jsonc`, then fill in your own Cloudflare account ID and D1 database ID. The real `wrangler.jsonc` is deliberately not published.
2. Point the extension at your own Worker. Both `extension/manifest.json` (`host_permissions`) and `extension/background.js` (`base`) ship with the placeholder `https://your-worker.your-subdomain.workers.dev`; replace it in both with the URL Cloudflare printed when you deployed. The two must match, and a test checks that they do. To check a running deployment, pass its address to the live check: `node scripts/security-live-check.mjs https://your-worker.workers.dev`.

Then follow **Free personal Cloudflare deployment** below. Expect to spend most of the time in Google Cloud rather than in this code: the Gmail send scope is classified as sensitive, so read the OAuth notes carefully.

## Gmail browser extension

The `extension/` folder contains a private Chrome extension for composing in the Gmail website. It adds a **Suivi auto** control to Gmail's compose window. When you press Gmail's normal Send button, the extension registers an opaque tracking image with the owner-only Housni Mail Worker, inserts the 1×1 image into the Gmail draft, then lets Gmail send the message. The image is not shown in the message body, although it remains inspectable in the message source. If registration fails, Gmail sending continues without Housni Mail tracking. The extension does not contain Google OAuth credentials or read the inbox through the Gmail API.

The extension needs Chrome access to `mail.google.com` to edit drafts and access to the Housni Mail Worker to register tracking. Install it from Chrome's Extensions page using **Developer mode → Load unpacked** and select this project's `extension` folder. Chrome may ask for site access. The owner must already be signed into Housni Mail in the same Chrome profile. Only the configured extension ID is accepted by the Worker.

This Gmail integration still needs a real browser send/open acceptance test after installation. Gmail's interface can change, and another tracking extension can conflict; do not assume a message was tracked until it appears in the Housni Mail history. The extension's registration and database security tests pass locally, but those tests cannot prove that Gmail preserved the image in a delivered message. Gmail mobile is not covered.

## What it can and cannot tell you

- It can list and search messages sent through Housni Mail.
- It counts requests to each message's tracking pixel. Email privacy features, image blocking, relays, and prefetching can undercount or overcount; a count is not proof that a person read the message.
- Messages sent from the Housni Mail dashboard or Gmail extension carry the 1×1 tracking image without a visible note. Recipients can still inspect message source or block remote images.
- It cannot identify or count forwarded messages. A forwarded copy may cause another pixel request, but that is indistinguishable from other opens.
- Messages already sent before tracking was inserted cannot be tracked retroactively.
- Gmail send requires Google's `gmail.send` scope. Google currently classifies it as sensitive, so public OAuth use may require Google verification. The app requests no mailbox-reading scope.

## Run locally

This is the original single-machine version, now kept in `legacy/`. The live app is the Cloudflare Worker described in the next section; use this only if you want a local-only copy.

1. Install Node.js 24 or newer.
2. Copy `.env.example` to `.env`.
3. In a Google Cloud project, enable Gmail API and create an OAuth client for a local web app. Add `http://localhost:3000/auth/google/callback` as an authorized redirect URI. Enter that client's ID and secret in `.env`.
4. Configure `PUBLIC_BASE_URL` as an HTTPS origin that recipients can reach. Its `/t/` path must be routed to this app's `/t/` route. The upstream request must use a loopback `Host` header (for example `127.0.0.1:3000`). Do not expose the local dashboard or `/api/` routes to the public internet.
5. Run `npm start` and open `http://localhost:3000`.
6. Choose **Connecter Gmail**, approve the send-only Gmail permission, then compose a tracked message.

After the first setup, start Housni Mail with `npm run open`. On Windows, the included desktop shortcut uses this launcher: it starts the local service if needed and opens the dashboard in your browser. The dashboard can be used locally before Gmail is configured; sending and recipient-side tracking stay disabled until both OAuth and the public HTTPS tracking address are ready.

The Google OAuth consent screen must be configured in your Google Cloud project. While an app is in testing, Google may limit which accounts can authorize it. Housni Mail does not contain a Google client ID or secret; never paste those values into source code or a chat.

## Free personal Cloudflare deployment

The `cloudflare/` version is intended for one personal owner who may connect several personal Gmail sender accounts. The first sign-in must use the address configured as `ALLOWED_GMAIL_ADDRESS`; after that owner session is established, the owner can add and switch between other verified Gmail sender accounts. Each account's refresh token is encrypted in D1 with `TOKEN_ENCRYPTION_KEY`, and sent-email records retain the selected sender address. The app does not read inboxes. Its static dashboard contains no tracking records; history and sending require the private owner session. The opaque `/t/<token>.gif` endpoint is the only route recipients need to reach publicly. The `workers.dev` address is public, so do not treat the URL as an access control.

1. Copy `wrangler.jsonc.example` to `wrangler.jsonc`. In Cloudflare, create a D1 database named `housnimail`, then put its database ID and your Cloudflare account ID into that file. `wrangler.jsonc` is git-ignored so your own identifiers are never committed.
2. From this folder, authenticate Wrangler with `npx wrangler login`.
3. Add `TOKEN_ENCRYPTION_KEY` and `ALLOWED_GMAIL_ADDRESS` with `npx wrangler secret put <NAME>` (the command prompts locally; do not send secrets in chat). `ALLOWED_GMAIL_ADDRESS` is only the first, owner account. Generate a 32-byte base64 encryption key locally with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.
4. Run `npx wrangler d1 migrations apply housnimail --remote` and `npm run cloudflare:deploy`. Migration `0002_multiple_gmail_accounts.sql` moves the existing encrypted sender credential into the account table, keeps the owner session, adds sender attribution to the email history, then removes the obsolete credential table. Cloudflare prints the stable HTTPS `workers.dev` URL.
5. In Google Cloud, enable the Gmail API and configure the OAuth consent screen. Housni Mail requests only `openid`, `email`, and the sensitive `gmail.send` scope. Add `https://<your-worker>.<your-subdomain>.workers.dev/auth/google/callback` as an authorized redirect URI.
6. Save the OAuth values using `npx wrangler secret put GOOGLE_CLIENT_ID` and `npx wrangler secret put GOOGLE_CLIENT_SECRET`, then run `npm run cloudflare:deploy` again. Open the worker URL and sign in first with the address in `ALLOWED_GMAIL_ADDRESS`. Use **Ajouter un compte** to connect more Gmail senders; choose the sender in the left sidebar before composing. The first owner account is the only account that can establish the private dashboard session.

Google OAuth Testing mode can make refresh tokens expire after seven days. That behavior is controlled by Google's publication setting, not by Housni Mail code; add your own sender accounts as test users while the app is in Testing. Moving the consent screen to Production can avoid that fixed Testing expiry but may show an unverified-app warning, is subject to Google's user cap and review rules, and does not prevent Google from revoking access. The owner session remains limited to the configured primary address; additional Gmail accounts are sender accounts only. Only tracking image requests need to be reachable publicly. Cloudflare's free limits can pause requests when exceeded. Gmail open counts remain approximate, and forwards are not measurable.

## Data and privacy

- The server binds to `127.0.0.1` only. SQLite stores recipients, subjects, send times, open counts, and opaque token hashes in `legacy/data/housnimail.sqlite`.
- OAuth access tokens remain in server memory and are not saved to the database. Gmail may need to be reconnected after the short-lived access token expires or the server restarts.
- The raw tracking token is included in each email's image URL, but only its SHA-256 hash is stored locally. Pixel requests do not need recipient details in the URL.
- Use **Effacer mon historique** to remove stored tracking records and counts. Disconnecting Gmail clears the active in-memory authorization session; it does not delete history.
- This local MVP is not designed for multiple users or public hosting. Before public deployment, add user authentication, account isolation, encrypted secret management, a managed database, retention controls, monitoring, and a reviewed HTTPS-only deployment. Expose only the pixel endpoint publicly in the meantime.

## Checks

Run the automated suite with `npm test`. It uses Node's built-in test runner and does not require installing dependencies.

## Licence

MIT. See [LICENSE](LICENSE). You may use, change and redistribute this, including commercially, as long as the copyright notice stays. It comes with no warranty.
