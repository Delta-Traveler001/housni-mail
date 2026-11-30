# Housni Mail MVP plan

## Goal

Turn the current dashboard mockup into a single-user Gmail-first tracker that reports which messages this app sent, who received them, and how many tracking-pixel requests were observed. Forward counts must be shown as unavailable because an open cannot establish that a message was forwarded.

## Acceptance criteria

1. The app starts locally from a documented command and reports missing configuration clearly.
2. Gmail connection uses the narrowest practical send-only permission; OAuth state is validated and tokens are not exposed to browser JavaScript or written to logs.
3. A user can send a tracked email from the app. The server validates recipient, subject, and body; records the email only after Gmail accepts the send; and adds an opaque, unguessable tracking pixel URL.
4. The dashboard reads persisted records from the server, showing recipient, subject, send time, and observed open count. Search, open/unopened filters, and CSV export operate on real stored records.
5. The pixel endpoint records repeat requests without exposing recipient data, rejects unknown tokens, and returns a valid transparent image with privacy-conscious headers.
6. The UI never claims to measure forwards. It explains that image blocking, proxying, and prefetching make open counts estimates rather than proof of a human reading a message.
7. Disconnect and local data deletion are available; errors are useful but do not reveal secrets or stack traces.
8. Automated checks cover validation, tracking events, OAuth state handling, and the main API paths; security and manual UI review are recorded.

## Delivery slices

1. Audit the current files and lock product limits and acceptance criteria.
2. Add the local service, persistent store, secure baseline, health/config endpoints, and Gmail OAuth flow.
3. Add Gmail send and tracking-pixel recording.
4. Replace sample dashboard data with server data and add compose, connection state, search, filters, and export.
5. Verify behavior and security; document Google Cloud setup, local run, privacy limits, and production deployment prerequisites.

## Explicit limits / release gates

- This release tracks messages sent through Housni Mail only; it cannot backfill opens for messages already sent.
- Accurate public tracking needs a stable HTTPS `PUBLIC_BASE_URL` reachable by recipients. A localhost-only run can send only if that URL is supplied by a separately configured HTTPS host or tunnel.
- Google OAuth requires a user-created Google Cloud OAuth client and Gmail API enablement. Google classifies `gmail.send` as a sensitive scope and may require verification before public production use.
- Forward events are not available from email open tracking. A forwarded copy may reuse the same pixel and appear as another open, but the app cannot identify or count forwards reliably.
- The local single-user MVP is not a public multi-user production deployment. Before public hosting, add production identity, encrypted secret storage, managed database backups, monitoring, rate limits, domain verification, privacy/retention controls, and an HTTPS deployment review.

## Selected workflow

- `ecc-guide`: use it to select the live ECC workflows rather than assume commands from memory. No ECC runtime repository is part of this app folder; the active skill catalog contains the build, security-review, and verification workflows used here.
- `project-coordinator`: read project instructions and approved roots first; keep `sources/` read-only; state outcome and acceptance checks; report evidence and blockers.
- `security-review`: apply because the app will handle Gmail OAuth, recipient data, and a tracking endpoint.
- `verification-loop`: use the checks that fit this vanilla Node/HTML app and report unsupported gates rather than inventing results.

## Product finish follow-up

- Apply a restrained, accessible visual system to the live dashboard, empty states, setup notice, table, modal, and responsive layouts.
- Add a dedicated app icon and a one-click local launcher/desktop shortcut that reuses an existing server or starts it.
- Keep the existing evidence and release gates: no seeded metrics, no forwarding claims, and no implication that local setup alone enables recipient-side tracking.
- Finish with syntax checks, the local API test suite, browser first-run review, and confirmation that the Windows Desktop shortcut points to the local launcher.

