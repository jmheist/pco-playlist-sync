# Themes

A theme sets the colours, fonts, corner style and logo of the whole app, including the sign-in page. One theme is in use at a time, and everyone who signs in sees it. The app comes with two: **Default** and **Cornerstone Worship**. You can make your own.

![Settings, Appearance: the themes, with the one in use marked.](images/appearance.png)

## Choose a theme

1. Sign in and open **Settings**, then the **Appearance** tab and **Change the appearance**.
2. Under **Theme**, find the one you want and choose **Use this theme**. It changes for everyone right away. The one in use says "In use".

## Light or dark

Each person chooses this for themselves, in this browser only. Use **Light or dark** at the bottom of any page, or on the Appearance page: **Match my computer**, **Light** or **Dark**. Every theme has both a light and a dark look.

## Make your own theme

On the Appearance page choose **Create a theme**. Nothing changes for anyone until you choose **Use this theme**.

- **Name.** Up to 40 characters. You can keep up to 20 of your own themes.
- **Logo.** Optional. Choose a picture for light backgrounds, and, if you like, another for dark backgrounds (the top bar and dark mode). Without a logo, the app's own mark is shown. A logo is a PNG, JPEG, WebP or SVG picture of at most 256 KB. It is stored inside the app, never loaded from the internet.
- **Colours.** Pick three: Background, Text and Accent. The app works out the cards, lines, buttons and the dark version from them. To set any colour yourself, open **Fine-tune every colour**; a colour you set stays put, and the reset button next to it hands it back to the app. You can also give the dark version its own three colours.
- **Fonts.** One for headings, one for text and one for the small capital labels. There is a choice of Inter, Source Sans 3, Montserrat, Nunito Sans, Source Serif 4, Newsreader, Lora, Playfair Display and your computer's own font. **Italic headings** is a tick box. The fonts come with the app; nothing is fetched from the internet.
- **Corners.** Square, Soft or Round.
- **Preview.** A sample page shows the theme in light or dark as you change it.

Then choose **Save theme** to keep it, or **Use this theme** to keep it and switch to it.

## What the warnings mean

If two colours are too close together, a warning appears under the colours, for example: "The accent is hard to read as text on the dark version (2.9 : 1). Try a lighter accent, or set the dark accent under Fine-tune." The number is the contrast between the two colours. Text should reach 4.5 : 1 and lines 3 : 1. A warning never stops you saving or using a theme, but a theme with warnings may be hard to read for some people.

## Export, share and import

- **Export** (on a theme's card, or in the creator) downloads a small file ending in `.pco-theme.json`.
- Send that file to another church or install. They choose **Import a theme file…** on the Appearance page, and the theme appears in their list. It is not switched on until they choose it.
- The app only accepts files in this exact format and refuses anything else. Nothing in the file can run; it holds colours, font names, a corner style and a picture.

## Upgrading and rolling back

Themes live in the app's database, so they stay through upgrades. If you roll back one release, you see that release's own look, and your custom themes come back when you upgrade again. See [Upgrade, roll back and recover](upgrade-rollback.md).

## Making a theme by hand

A theme file is plain text you can edit. This is the whole Default theme, exactly as Export writes it:

```json
{
  "format": "pco-playlist-sync-theme",
  "version": 1,
  "name": "Default",
  "logo": {
    "light": null,
    "dark": null
  },
  "colors": {
    "light": {
      "background": "#faf9f6",
      "text": "#1c1e23",
      "accent": "#1f6b57",
      "overrides": {
        "page": "#faf9f6",
        "surface": "#ffffff",
        "text": "#1c1e23",
        "muted": "#5f636c",
        "line": "#e4e1da",
        "topBar": "#ffffff",
        "topBarText": "#1c1e23",
        "accentLine": "#1f6b57",
        "kicker": "#1f6b57",
        "primary": "#1f6b57",
        "primaryText": "#ffffff",
        "buttonOutline": "#cfcbc2"
      }
    },
    "dark": {
      "background": "#14171c",
      "text": "#e8eaee",
      "accent": "#5fbf9f",
      "overrides": {
        "page": "#14171c",
        "surface": "#1b1f26",
        "text": "#e8eaee",
        "muted": "#9ca3b0",
        "line": "#2c323c",
        "topBar": "#1b1f26",
        "topBarText": "#e8eaee",
        "accentLine": "#5fbf9f",
        "kicker": "#5fbf9f",
        "primary": "#5fbf9f",
        "primaryText": "#0d1f19",
        "buttonOutline": "#3a414d"
      }
    }
  },
  "fonts": {
    "heading": "source-serif-4",
    "headingItalic": false,
    "body": "inter",
    "label": "inter"
  },
  "corners": "soft"
}
```

Rules:

- `format` must be `pco-playlist-sync-theme` and `version` must be `1`. Any other key is refused.
- `name` is 1 to 40 characters.
- Colours are written as `#rrggbb`.
- `colors.light` and `colors.dark` each have `background`, `text`, `accent` and `overrides`. Set `dark` to `null` to have the dark version worked out from the light one. `overrides` may be empty (`{}`); it may hold any of the 12 colours below.
- `logo.light` and `logo.dark` are each `null` or a picture written as a data address, `data:image/png;base64,...` (also `jpeg`, `webp` or `svg+xml`), at most 256 KB once decoded.
- `fonts.heading`, `fonts.body` and `fonts.label` are font ids from the list below, and `headingItalic` is `true` or `false`.
- `corners` is `square`, `soft` or `round`.

### The 12 colours

| Key | What it colours |
|---|---|
| `page` | Page background |
| `surface` | Cards and panels |
| `text` | Body text |
| `muted` | Secondary text |
| `line` | Borders and dividers |
| `topBar` | Top bar background |
| `topBarText` | Top bar text |
| `accentLine` | The line under the page title, the menu underline and the keyboard focus ring |
| `kicker` | Small labels, links and other accent text |
| `primary` | Main button fill |
| `primaryText` | Main button text |
| `buttonOutline` | Outlined buttons and form fields |

### Font ids

`inter`, `source-sans-3`, `montserrat`, `nunito-sans`, `source-serif-4`, `newsreader`, `lora`, `playfair-display`, `system`.

### Limits

| What | Limit |
|---|---|
| Name | 1 to 40 characters |
| Custom themes | 20 |
| Logo | PNG, JPEG, WebP or SVG, 256 KB each |
| Theme file | 1 MB |
