# PCO Playlist Sync reports Worker

A Cloudflare Worker plus a D1 database. It receives the anonymous daily usage reports the app sends
(`POST /v1/report`), stores them, and serves a password-protected stats page at `/` (user `jacob`).
Reports older than 400 days are deleted by a daily cron. The sender's IP and country are never stored.

## One-time setup

Run these from this folder.

1. `npm install`
2. `npx wrangler login`
3. `npx wrangler d1 create pco-playlist-sync-reports` (paste the printed id into `wrangler.toml` as `database_id`)
4. `npx wrangler d1 migrations apply pco-playlist-sync-reports --remote`
5. `npx wrangler secret put STATS_PASSWORD` (use a long random ASCII password, e.g. the output of `openssl rand -base64 24`)
6. `npx wrangler deploy`
7. Copy the printed Worker URL (no path; the app appends `/v1/report`) into `DEFAULT_REPORTING_URL` in the app.

## Development

- `npm test` runs the handler tests (plain Vitest, in-memory store).
- `npm run typecheck`

`src/validate.ts` mirrors `ReportV1` in the app's `src/shared/report.ts` and has no dependencies. The root
test `test/server/reporting/workerContract.test.ts` keeps the two in step.
