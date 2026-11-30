# Legacy local version

This folder holds the original single-machine version of Housni Mail, kept for
reference. **It is not the app that runs in production.** The live app is the
Cloudflare Worker in `../cloudflare/`, and the dashboard it serves is
`../cloudflare/public/`.

It is a small Node server that binds to `127.0.0.1`, stores records in a local
SQLite file, and serves its own copy of the dashboard. It predates the Worker
and does not have per-recipient pixels, link-click tracking or open alerts.

Run it with `npm start` from the repository root, or `npm run open` on Windows.
Its database lives in `legacy/data/` and is git-ignored.

Two things here are still used by the current project:

- `csv.mjs` is copied to `cloudflare/public/csv.mjs` by
  `scripts/sync-cloudflare-assets.mjs`, so edit it here rather than there.
- `server.mjs` and `csv.mjs` are still covered by the test suite.

If you are building your own Housni Mail, you can ignore this folder entirely.
