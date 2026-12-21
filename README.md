# Zen Glance Regex Replace

Automatically rewrite link URLs using configurable regular-expression rules right when opening **Zen Glance** in [Zen Browser](https://zen-browser.app/) (via [Sine](https://github.com/CosmoCreeper/Sine)).

## Features

- **Rewrite on Glance open only** — hooks `openGlance`, `openDetachedGlance`, and external-link Glance tabs (`onTabOpen` via `http-on-modify-request` `channel.redirectTo` so no request is sent to the original host). Subsequent navigation inside Glance or expanding Glance to a full tab stays untouched.
- **Built-in Rule Manager UI** in three entry points:
  - **Sine Mod Settings** (`Settings → Sine Mods → gear icon` on *Zen Glance Regex Replace*)
  - **URL Bar `@actions`** (`Glance Regex Rules`)
  - **Tools Menu** (**Tools → Glance Regex Rules…**)
- **Live URL Tester** — test any URL (or your active tab's URL) against your rules in real time and see which rules matched before using them.
- **Chaining & Priority** — rules run top-to-bottom with reorder (`▲` / `▼`) and per-rule **Stop** control (`stopOnMatch`).
- **Built-in Presets & Import/Export** — one-click example presets (YouTube Watch/Shorts → Embed, Google Docs → Preview, Reddit → Old Reddit, X/Twitter → XCancel) plus JSON copy, file save, and import.
- **Safe by default** — blocks nested-quantifier ReDoS patterns (`(a+)+`, etc.), caps URL/pattern length, validates rewritten URLs against an explicit scheme allowlist + Gecko's `checkLoadURIStrWithPrincipal`, and falls back to the original URL if anything is invalid.

## Storage & Preferences

- Rules are stored in `<profile>/zen-glance-regex.json` (corrupt JSON files are automatically backed up as `.corrupt-<timestamp>` rather than overwritten).
- Preferences under `zen.glance-regex.*`:
  - `zen.glance-regex.enabled` (`true`) — master enable toggle
  - `zen.glance-regex.only-http` (`true`) — restrict rules to `http://` and `https://` URLs
  - `zen.glance-regex.show-toast` (`false`) — show a Zen toast when a Glance URL is rewritten
- Note: if you update the mod to a newer version in Sine while Zen is running, restart Zen if `.sys.mjs` modules changed.

## Development

```bash
npm test
```
