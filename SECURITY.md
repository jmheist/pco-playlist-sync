# Security

## Report a problem

Please report security problems privately, not in a public issue.

1. Open the project's page on GitHub (`jmheist/pco-playlist-sync`).
2. Go to the **Security** tab.
3. Choose **Report a vulnerability** and describe what you found: what you did, what happened, and which version you ran.

This uses GitHub's private vulnerability reporting, so only the maintainers see it. You will get a reply there. Please give us a reasonable time to fix the problem before you share it publicly.

Do not include real Planning Center tokens, Spotify secrets or the contents of `secret.key` in a report. Describe where they were exposed instead.

## Supported versions

Fixes go into the newest stable release. Run the newest stable release (see [Upgrade, roll back and recover](docs/upgrade-rollback.md)).

## Where secrets live

Everything the app keeps is in one data folder (`/data` inside the container, `./data` next to `compose.yaml` by default).

| File | What it holds |
|---|---|
| `data/app.db` | The database: playlists, matches, users, the audit log. Planning Center and Spotify credentials in it are **encrypted**. Passwords are stored only as argon2id hashes. API keys are stored only as hashes. |
| `data/secret.key` | The 32-byte key that encrypts the stored credentials. The app creates it on first start with permissions `0600` and never overwrites it. |
| `data/backups/` | Database backups made before upgrades. Same protection as `app.db`. |
| `data/tls/` | The HTTPS certificate and private key, only when `TLS_MODE` is `selfsigned` or `files`. |

What this means for you:

- Treat the data folder as secret. Anyone who has **both** `app.db` and `secret.key` can read your Planning Center token and Spotify credentials. Keep backups of the folder somewhere only trusted people can reach.
- Back up `secret.key` with the database, but never together in a place that others can read. If `secret.key` is lost or replaced, the stored credentials cannot be decrypted. The app never uses wrong values: it treats Planning Center and Spotify as disconnected, shows Reconnect banners, and logs the names (never the values) of the credentials it cannot decrypt. Restore the original `secret.key`, or reconnect both in Setup.
- If you think the folder was exposed, revoke the Planning Center token in Planning Center, change the Spotify app's client secret (or remove the app) on the Spotify developer dashboard, and enter the new values in the app. Revoke any Companion API keys under **Settings**.
- The Companion API key is shown once when created. Only a hash is kept.

## What the app can and cannot do

- It only reads from Planning Center. It cannot change your plans, people or giving.
- It asks Spotify for permission to read and edit your playlists, and nothing else.
- It does not send your data to anyone other than Planning Center, Spotify, and two small lookups: the daily GitHub release check and a YouTube oEmbed lookup (`www.youtube.com/oembed`) that fetches the titles of videos linked in Planning Center song attachments (only the video link is sent).
- Plain HTTP is fine on a trusted network. For anything else, put it behind HTTPS (see the [README](README.md#https)).
- Set `TRUST_PROXY=true` only behind your own reverse proxy. It trusts the forwarded address headers of every hop.
- Sign-in is rate limited, sessions use HTTP-only cookies, and every sign-in, change and sync is recorded in the audit log.
