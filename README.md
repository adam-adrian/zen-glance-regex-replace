# Zen Glance Regex Replace

Automatically rewrite link URLs using configurable regular-expression rules right when opening **Zen Glance** in [Zen Browser](https://zen-browser.app/) (via [Sine](https://github.com/CosmoCreeper/Sine)).

## Features

- **Rewrite on Glance open only** — hooks `openGlance`, `openDetachedGlance`, and external-link Glance tabs (`onTabOpen` for pinned/essential tabs). Subsequent navigation inside Glance or expanding Glance to a full tab stays untouched.
- **Built-in Rule Manager UI** in two places:
  - **Sine Mod Settings** (`Settings → Sine Mods → gear icon` on *Zen Glance Regex Replace*)
  - **Browser Modal** via **Tools → Glance Regex Rules…** (or bind a shortcut to `Open Glance Regex Rules` in `about:keyboard`)
- **Live URL Tester** — test any URL (or your active tab's URL) against your rules in real time and see which rules matched before using them.
- **Chaining & Priority** — rules run top-to-bottom with reorder (`▲` / `▼`) and per-rule **Stop** control (`stopOnMatch`).
- **Built-in Presets & Import/Export** — one-click example presets (YouTube Watch → Embed, Google Docs → Preview, Reddit → Old Reddit, X/Twitter → XCancel) plus JSON copy/download/import.
- **Safe by default** — validates rewritten URLs against Gecko's `checkLoadURIStrWithPrincipal` and optionally restricts rewrites to `http://` and `https://`, falling back to the original URL if anything is invalid.

## Storage & Preferences

- Rules are stored in `<profile>/zen-glance-regex.json`.
- Preferences under `zen.glance-regex.*`:
  - `zen.glance-regex.enabled` (`true`) — master enable toggle
  - `zen.glance-regex.only-http` (`true`) — restrict rules to `http://` and `https://` URLs
  - `zen.glance-regex.show-toast` (`false`) — show a Zen toast when a Glance URL is rewritten

## Development

```bash
npm test
```
