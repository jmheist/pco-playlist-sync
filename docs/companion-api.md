# Companion / scripting API

PCO Playlist Sync has a small HTTP API for Bitfocus Companion, Stream Deck and scripts. With it you can check
status and refresh playlists without signing in to the web UI.

The API only reads from Planning Center. A refresh writes only to the Spotify playlists you have mapped, and it
never adds an explicit track.

## Authentication

1. In the web UI go to **Settings**, then the **Connections** tab, scroll to **API keys**, then **Create key**. Give it a name such as "Companion".
2. Copy the key (it starts with `pps_`). **It is shown only once.** Only a hash is stored. If you lose the key,
   revoke it and create a new one.
3. Send the key on every request in the `X-API-Key` header.

```
X-API-Key: pps_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

An API key can use **only** the endpoints listed below. Every other endpoint (users, settings, review, logs,
backups, mappings) returns `401` for a key. A revoked or unknown key also gets `401`. A signed-in browser session
can call these endpoints too.

Use HTTPS (or a trusted LAN) when you can. Anyone who has the key can trigger syncs.

All examples assume the app runs at `http://192.168.1.50:8888`:

```sh
export PPS=http://192.168.1.50:8888
export KEY=pps_xxxxxxxxxxxxxxxx
```

## Endpoints

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/status` | Every mapping's state, how many songs need review, and the connection status |
| `GET` | `/api/playlists` | Lists the mapped playlists (use their `id` to refresh one) |
| `POST` | `/api/playlists/:id/refresh` | Syncs one mapping now |
| `POST` | `/api/refresh-all` | Syncs every enabled mapping now |
| `POST` | `/api/sync/all` | Same as `/api/refresh-all` |
| `POST` | `/api/sync/mappings/:id` | Same as `/api/playlists/:id/refresh` |

A POST request needs no body. If you send one, it must be JSON (`Content-Type: application/json`).

### `GET /api/status`

```sh
curl -s -H "X-API-Key: $KEY" "$PPS/api/status"
```

```json
{
  "mappings": [
    {
      "id": "0b9f…",
      "name": "Sunday Morning – Setlist",
      "type": "setlist",
      "enabled": true,
      "state": "ok",
      "attentionReason": null,
      "lastSyncedAt": "2026-12-13T14:00:02.120Z",
      "trackCount": 6
    }
  ],
  "needsReview": 1,
  "connections": {
    "pco": { "connected": true },
    "spotify": { "connected": true, "needsReconnect": false }
  }
}
```

- `type` is one of `setlist`, `songbook` or `plan`.
- `state` is one of `ok`, `needs_attention` or `frozen`.
- `attentionReason` is set when `state` is `needs_attention`. It is one of `choose_plan`, `no_upcoming`,
  `playlist_missing`, `connection_broken` or `sync_error`. It can also be `waiting_for_songs` with `state` = `ok`:
  a setlist whose next plan has no songs yet plays the last plan's songs meanwhile, so nothing needs doing.
- `trackCount` is the number of tracks in the playlist after its last successful sync. It is `null` until the
  mapping has synced once. `/api/status` and `/api/playlists` read only the app's database. They never call
  Spotify or Planning Center, so polling them is cheap.
- `needsReview` counts songs that are waiting for someone to choose a match in the web UI.

Suggested Companion feedback: show the button red when any mapping has `state` = `needs_attention`, amber when
`needsReview` > 0, and green otherwise.

### `GET /api/playlists`

```sh
curl -s -H "X-API-Key: $KEY" "$PPS/api/playlists"
```

```json
[
  {
    "id": "0b9f…",
    "name": "Sunday Morning – Setlist",
    "type": "setlist",
    "enabled": true,
    "state": "ok",
    "attentionReason": null,
    "lastSyncedAt": "2026-12-13T14:00:02.120Z",
    "spotifyPlaylistId": "37i9dQZF1DXcBWIGoYBM5M",
    "spotifyUrl": "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"
  }
]
```

### `POST /api/playlists/:id/refresh`

```sh
curl -s -X POST -H "X-API-Key: $KEY" "$PPS/api/playlists/0b9f…/refresh"
```

```json
{
  "mappingId": "0b9f…",
  "name": "Sunday Morning – Setlist",
  "result": "updated",
  "state": "ok",
  "attentionReason": null,
  "added": ["spotify:track:…"],
  "removed": []
}
```

`result` is one of:

- `updated`: the playlist changed.
- `unchanged`: the playlist already matched.
- `skipped`: the mapping is disabled or frozen, or it is waiting (see `attentionReason`).
- `error`: the sync failed. See `error` and `attentionReason`.

A failed sync still returns HTTP `200` with `result: "error"`. An unknown `id` returns `404`.

### `POST /api/refresh-all`

```sh
curl -s -X POST -H "X-API-Key: $KEY" "$PPS/api/refresh-all"
```

```json
{
  "runId": "5c1e…",
  "trigger": "api",
  "status": "ok",
  "startedAt": "2026-12-13T14:00:00.000Z",
  "finishedAt": "2026-12-13T14:00:02.120Z",
  "results": [ { "mappingId": "0b9f…", "result": "unchanged", "...": "as above" } ]
}
```

- `status` is `ok` (no errors), `partial` (some mappings failed) or `error` (all failed, or a connection-wide
  failure stopped the run). When a connection-wide failure stops the run, `error` says why.
- If a full sync is already running, this request waits for that sync to finish and returns its result. It does
  not start a second sync.

## Errors

Errors are JSON in the form `{ "code": "...", "error": "human readable message" }`.

| Status | `code` | Meaning |
|---|---|---|
| 401 | `unauthorized` | The key is missing, unknown or revoked, or the endpoint doesn't accept API keys |
| 404 | `not_found` | No mapping with that id |
| 409 | `pco_not_connected` | Planning Center isn't connected yet |
| 409 | `spotify_reconnect_required` | Spotify must be reconnected in the web UI |
| 503 | `restarting` | The app is restarting after a backup restore. Retry shortly |
| 415 | `unsupported_media_type` | A body was sent without `Content-Type: application/json` |
| 503 | `spotify_unavailable` | Spotify is down or rate limiting. Try again later (see `retryAfterMs`) |

## Bitfocus Companion setup

Use the **Generic: HTTP Requests** module:

- **Refresh all** button: a POST action to `http://<host>:8888/api/refresh-all` with the header
  `X-API-Key: pps_…`.
- **Refresh one playlist** button: a POST action to `http://<host>:8888/api/playlists/<id>/refresh`. Get the id
  from `GET /api/playlists`.
- **Status feedback**: poll `GET /api/status`, for example every 5–10 seconds. Each poll reads only the database.
