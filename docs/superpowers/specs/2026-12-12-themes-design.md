# Themes, a cleaner layout and a calmer Playlists page — design

Approved by Jacob on 2026-12-12 after reviewing a mockup (Default and Cornerstone, each light and dark, plus the theme
creator).

## Why

PCO Playlist Sync was built at Cornerstone. Jacob wants:

- a built-in Cornerstone Worship theme from the church's worship brand guide, as a reminder of where the app came
  from;
- an unbranded, lighter Default theme for everyone else;
- a way for any church to make its own theme in the app, without touching code.

The look should take cues from the brand guide where they help. It should otherwise follow good practice for a small
admin tool: clear, calm, readable and accessible.

He also wants the Playlists page cleaner. The list of upcoming plans, with its Skip buttons, belongs on the playlist's
Edit form, not on every card.

## Goals

- One layout for every theme, reworked so the screens feel finished and consistent:
  - a top bar with the theme's logo;
  - page headers with a small spaced-capitals label (the "kicker") above a large heading, then a thin accent line;
  - quiet cards;
  - a footer.
- Two built-in themes, Default and Cornerstone Worship, each with a light and a dark version.
- A theme creator in **Settings → Appearance**. It sets:
  - a name and a logo;
  - three colours, from which every other shade is worked out;
  - optional fine-tuning of each colour;
  - fonts, chosen from a bundled list;
  - corner style.

  It shows a live preview and warns about hard-to-read colour pairs.
- Export a theme to a file, and import one, so themes can be shared. An exported file is the documented starting point
  for making a theme by hand.
- Each person chooses light, dark or "match my computer" for themselves.
- Plans playlists with several plans get sensible name placeholders: `{plan-date}` is the date range and
  `{plan-title}` can't be used (see below).
- Playlist cards show a one-line summary of their plans. Following a plan, and skipping or un-skipping plans, move to
  the Edit form.
- A footer link to GitHub issues, "Report a problem or suggest an idea", taken from the backlog because it fits the new
  footer.

## Non-goals

- Changing what any screen does, apart from the Playlists card change above.
- Per-user themes. The theme belongs to the whole install. Only light or dark is a personal choice.
- Uploading font files. Fonts come from a bundled list of free fonts.
- A theme marketplace or a gallery of shared themes.

## Anti-goals (a failure even if it works)

- **A theme makes text hard to read.** The built-in themes meet WCAG AA contrast for text: 4.5:1 for body text, 3:1
  for large text and UI lines. The creator warns, rather than silently allowing, any pair that falls short.
- **A theme file or logo can run code or load anything from the internet.** Logos render only as images, from data
  URLs. Fonts are bundled. A theme file is plain validated data.
- **The page flashes the wrong theme on every load.**
- **A non-technical user is lost in dozens of colour pickers.** Three colours is the default path. Fine-tuning is
  optional and tucked away.
- **The Cornerstone guide's paid fonts are shipped.** Use free lookalikes.

## Approaches considered

1. **Full token editor:** every colour picked by hand, with a preview. This gives the most control, but it's
   overwhelming, and it's easy to produce unreadable combinations.
2. **Three base colours, with the rest worked out and optional fine-tuning** (chosen). It's quick for anyone, the
   shades stay consistent, the dark version comes for free, and experts can still override any colour.
3. **Themes as files only,** with docs and a template but no in-app creator. Jacob preferred the in-app creator; files
   remain as export and import.

## Decided behaviour

### Layout (same in every theme)

- **Top bar:**
  - The theme's logo, for the current light or dark mode, then the theme's name in small spaced capitals ("PCO Playlist
    Sync" for Default).
  - The main menu. The current page is shown with a 2px accent underline, not a filled pill.
  - Who's signed in, and Sign out.
  - On narrow screens the menu wraps below the bar.
- **Page header:**
  - A kicker above the heading. It's a short context label, for example "Spotify · 3 playlists" on Playlists or
    "Settings" on Appearance.
  - The heading, in the theme's heading font, then a one-line lede where the page already has one.
  - The page's main action on the right, for example **Add a playlist**.
  - A 1px accent line under the header.
- **Cards:**
  - 1px border, with the theme's corner radius.
  - A kicker line ("Setlist · Sunday Morning") above the card title.
  - Details are shown as small-caps labels with values above and below thin dividers.
  - Playlist cards sit two across on wide screens and one across below about 900px.
- **Buttons:**
  - Primary is filled with the theme's primary colour.
  - Others are outlined.
  - Destructive actions are outlined in the error colour.
- **Footer:** the app name and version, "Report a problem or suggest an idea" (linking to
  `https://github.com/jmheist/pco-playlist-sync/issues/new/choose`), and "Help" (linking to the README).
- **Sign-in, invite and setup pages:** they use the same theme: logo, heading font and colours.
- **Accessibility:** focus rings stay visible in every theme.

### The Playlists card (Jacob's change)

- **What moves:** the card no longer shows the plan list with Skip and Un-skip buttons, or the Follow selector.
- **What the card shows instead:** one summary line under the details.
  - **Setlist:**
    - "Next: Sun 20 Dec · Advent 4".
    - It adds " · Pinned" when the next plan is pinned.
    - It adds " · 1 plan skipped" (or "N plans skipped") when any plan in the window is skipped.
    - "No upcoming plans" when there are none.
  - **Songbook:** "12 plans in this songbook · 2 skipped".
  - **Plans:** "4 plans · Fri 16 Oct – Sun 18 Oct". The missing-plan note stays.
- **The Edit form gains a "Plans" section,** for setlists and songbooks, above Save:
  - the Follow selector, for setlists;
  - the plan list with Skip and Un-skip (the same rows, statuses and wording as before);
  - the playlist's skip-words field.
- **Pin and skip take effect at once:** like the card did before, these actions apply immediately. The section says
  so: "Changes here take effect right away."
  - Skip words are still saved with **Save**.
- **Settings link:** the "(all playlists)" link to `/settings#skip-words` is unchanged.
- **"(this playlist)" skips:** the link becomes plain text, because the reader is already on the Edit form, next to the
  field.

### Name placeholders for a Plans playlist with several plans (Jacob's call, 2026-12-12)

Before this change, `{plan-title}` and `{plan-date}` came from the first plan only, so a retreat playlist was named
after "Session 1" and its first day. Now:

- **One plan:** both placeholders work as before.
- **Two or more plans:**
  - **`{plan-date}`** becomes the date range of the plans, in the same short style as today:
    - "Feb 5 – 7" in one month;
    - "Jan 30 – Feb 1" across months;
    - "Dec 30 – Jan 2" across years;
    - "Feb 6" when every plan is on one day.
  - **`{plan-title}`** can't be used. Saving a name with it answers `name_placeholder_not_allowed` with: "This
    playlist has more than one plan, so {plan-title} can’t be used. Type the event’s name instead, for example
    “Winter Retreat – {plan-date}”."
  - The form shows that message inline as soon as a second plan is ticked while the name uses `{plan-title}`.
  - The help text under the name changes to match:
    - For one plan: "You can use {plan-title} and {plan-date} in the name."
    - For several plans: "You can use {plan-date} in the name. It becomes the dates of the plans, such as Feb 5 – 7."
- **A stored name that already has `{plan-title}`** on a playlist with several plans (from beta.10) keeps working at
  sync time: it uses the first plan's title, as now, so nothing breaks. The rule applies the next time the name or the
  plans are saved.

### Built-in themes

| | Default | Cornerstone Worship |
|---|---|---|
| Light background, cards, text | #faf9f6, #ffffff, #1c1e23 | #f5f2ec, #fffdf9, #0d0d0d |
| Light top bar | white | black (#0d0d0d) with off-white text |
| Light accent | green #1f6b57 (lines, kickers, buttons) | gold #a88e5c for lines; darker gold #7d6638 for kickers; black buttons |
| Dark background, cards, text | #14171c, #1b1f26, #e8eaee | #0b0b0b, #141312, #e8e2d8 |
| Dark accent | #5fbf9f | #c4a978 (lines, kickers, filled buttons with black text) |
| Heading font | Source Serif 4, semibold | Newsreader, italic, regular |
| Text font | Inter | Inter |
| Label font | Inter, spaced capitals | Montserrat, wider-spaced capitals |
| Corners | soft (8px) | square (2px) |
| Logo | the app's mark | the Cornerstone Worship mark and logotype from the brand folder |

The exact values in the mockup (`.superpowers/themes-mockup.html` when it was approved) are the reference. The plan
copies them into code.

### Theme data

A theme is plain JSON. The export file looks like this:

```json
{
  "format": "pco-playlist-sync-theme",
  "version": 1,
  "name": "Youth Night",
  "logo": { "light": "data:image/png;base64,…", "dark": null },
  "colors": {
    "light": { "background": "#fbf7f2", "text": "#1d1a1b", "accent": "#7a2e3a", "overrides": {} },
    "dark": null
  },
  "fonts": { "heading": "newsreader", "headingItalic": true, "body": "inter", "label": "montserrat" },
  "corners": "soft"
}
```

- **Colour tokens:** `colors.light.overrides` and `colors.dark.overrides` can set any named token. The plan lists the
  tokens: page, surface, text, muted text, line, top bar, top bar text, accent line, kicker, primary button, primary
  button text, and button outline.
- **Dark version:** when `dark` is null, the dark version is worked out from the light colours.
- **Status colours:** OK, warning and error stay fixed for light and dark, so they always read the same.
- **Fonts:** fonts are ids from the bundled list.
- **Logos:**
  - Data URLs of PNG, JPEG, WebP or SVG only, at most 256 KB each.
  - Rendered only through `<img>`, so an SVG's scripts never run.
  - Also used as the browser-tab icon.
- **Limits:** a name of 1 to 40 characters, and at most 20 custom themes.

### Fonts bundled

- **Sans:** Inter, Source Sans 3, Montserrat, Nunito Sans.
- **Serif:** Source Serif 4, Newsreader, Lora, Playfair Display.
- **System:** the device's own font.

All are SIL Open Font licensed. They're self-hosted from the app's own files and never loaded from Google. Each
font loads only when the active theme uses it.

### Working out shades from three colours

- The page, surface, line and muted-text colours are mixes between the background and the text colour, at fixed
  ratios.
- Accent uses:
  - the accent itself for lines;
  - a darker or lighter accent for small text, chosen so it reaches 4.5:1 on the page colour if possible;
  - the accent for the primary button, with white or black text, whichever reads better.
- **The dark version:**
  - background comes from the text colour, darkened toward near-black;
  - text comes from the background colour;
  - the accent is lightened until it reaches 4.5:1 on the dark page, if possible.

The plan pins the exact formulas so they can be tested.

### Contrast warnings in the creator

- **What's checked:**
  - text on page;
  - text on cards;
  - muted text on page;
  - kicker on page;
  - primary button text on primary;
  - top bar text on top bar.

  Each is checked in light and in dark.
- **Thresholds:** 4.5:1, or 3:1 for the accent line on the page.
- **Wording,** for example: "The accent is hard to read as text on the dark version (2.9 : 1). Try a lighter accent,
  or set the dark accent under Fine-tune."
- **Warnings don't block** saving or using a theme.

### Who can change what

- **The theme:** the active theme and custom themes are install-wide settings. Any signed-in user can change them,
  because every user is an owner or admin. Changes are audited as `theme.changed`, `theme.saved`, `theme.deleted` and
  `theme.imported`.
- **Light or dark:** "Match my computer" (the default), "Light" or "Dark" is a per-browser choice, stored in that
  browser. It's set from Settings → Appearance and from a small control in the footer.
- **Before sign-in:** the active theme is served without signing in (`GET /api/theme`), because the sign-in page uses
  it. It's not secret.

### No flash on load

The last theme the browser saw is kept in its local storage and applied before the first paint. It's then refreshed
from `/api/theme`.

## Data (expand only; one-version rollback stays safe)

- **New settings rows:** `themeId` (default `"default"`) and `customThemes` (default `[]`). No schema migration is
  needed, because settings are key and value rows.
- **On rollback:** the previous release ignores unknown settings, as already checked, and shows its old look.
- **After a rollback and re-upgrade:** custom themes come back.

## Calls made after review (Claude's, for Jacob to check)

1. **Follow selector:** it moves to the Edit form along with the plan list, because it's also a list of plans to pick
   from. The card shows "Pinned" in its summary.
2. **"(this playlist)" text:** in the Edit form's plan list it's plain text, not a link.
3. **Text font:** both built-in themes use Inter for body text and controls. A serif reads worse in dense tables and
   forms. The serif and the spaced capitals carry the brand.
4. **Small gold text:** the guide's gold is used for lines only. A darker gold is used for small text, so it stays
   readable.
5. **Footer link:** it goes to GitHub's "new issue" chooser. If no issue templates are set up, GitHub shows a blank
   issue form, which is fine.
6. **Light or dark choice:** it's stored per browser, not per user, so it needs no database change and works on the
   sign-in page.

## Left to the builder

- **The CSS restructuring,** keeping existing class names where they still fit.
- **The exact breakpoints,** within the decisions above.
- **The Cornerstone logo files:** where to keep them in the repo. Use the brand folder's SVG or PNG marks for light and
  dark.
- **How the creator's colour inputs look.** Native `<input type="color">` plus a hex text field is fine.
