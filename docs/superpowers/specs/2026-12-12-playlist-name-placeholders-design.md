# Playlist names from the plan: design

Short design, approved by Jacob on 2026-12-12.

## Why

A setlist playlist always plays the next plan, but its name never changes. Jacob wants the name to say which plan it is, for example "Member's Event/Night of Prayer – Event Setlist", and to update when the setlist moves on.

## What

- Two placeholders in a playlist name: `{plan-title}` (the plan's title; its date when the plan has none, as Planning Center shows) and `{plan-date}` (the service date in the organization's time zone, for example "Dec 13").
- Allowed for **setlist** playlists (renamed whenever the followed plan or its title changes) and **plan** playlists (filled from their one plan). Not allowed for **songbook** playlists, which cover many plans.
- Placeholders are matched case-insensitively. Anything else in braces that looks like a placeholder (`{plan-name}`) is refused as unknown, so typos never reach Spotify.

## Form

- Under the name field, on setup and the Playlists page: a line listing the placeholders, each a button that inserts it at the cursor, and a preview of the name right now.
- A problem (songbook with a placeholder, or an unknown one) shows at once, inline, in the app's red error style with a warning icon and a red field outline. A **Remove placeholders** button strips them and tidies leftover separators. Save stays disabled until the name is valid; Enter moves focus to the field and the message is announced.

## Server

- New nullable column `mappings.name_template` (migration 0002). `mappings.name` keeps the current rendered name. Rolling back one release is safe: the older code ignores the column, keeps the last name and stops renaming.
- The API validates templates (`name_placeholder_not_allowed`, `name_placeholder_unknown`), so the companion API gets the same rules.
- Sync renames the Spotify playlist only when it applies tracks for a plan and the rendered name differs from the current one. Waiting, frozen and error states leave the name alone. Names are cut to Spotify's 100 characters. The only Spotify change is the name; Planning Center stays read-only.

## Approaches considered

- **Template column plus rendered name (chosen):** rollback-safe and cheap to compare.
- Store the template in `name` and render on the fly: an older release would rename playlists to the raw `{plan-title}` text on rollback.
- Rename from a separate job: more moving parts for no gain; the sync already knows the plan.
