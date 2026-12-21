# Zen Glance Regex Replace

Automatically rewrite link URLs using regular-expression rules right when opening **Zen Glance** in [Zen Browser](https://zen-browser.app/) (via [Sine](https://github.com/CosmoCreeper/Sine)).

Use this when you want links opened in Glance to load a cleaner, mobile, preview, or raw version of a page (for example, opening Google Docs in `/preview`, GitHub files as raw text, Wikipedia in mobile layout, or Reddit in `old.reddit.com`) — **without** affecting normal tabs or links clicked inside Glance.

---

## Where to Open the Rule Manager

- **Sine Mod Settings**: `Settings → Sine Mods` → click the gear icon on **Zen Glance Regex Replace** → **Manage Regex Rules…**.
- **URL Bar `@actions`**: type `@actions` in the address bar and select **Glance Regex Rules**.
- **Tools Menu**: **Tools → Glance Regex Rules…**.

---

## Quick Tutorial: Creating Your First Rule

1. Click **Add Rule** (or pick an example from **Add Preset**).
2. **(Optional) Name**: Give the rule a readable label, such as `Docs Preview`.
3. **1. Match URL (Regex)**: Enter a regex pattern matching the URLs you want to rewrite.
   - Example: `^(https://docs\.google\.com/document/d/[^/]+)/edit`
4. **Flags**: Usually leave as `i` (case-insensitive). Add `g` to replace every match in the URL.
5. **2. Rewrite to**: Enter the replacement URL. Use **`$1`**, **`$2`**, ... to insert text captured inside parentheses `( ... )`.
   - Example: `$1/preview`
6. Paste a sample link into the **Test URL** bar to verify your pattern matches before saving.
7. Click **Done** to save (or **Cancel** to discard unsaved edits).
8. Open a matching link in **Zen Glance** (`Alt+Click` or right-click → *Open Link in Glance*).

---

## Regex Cheat Sheet

| Syntax | Meaning | Example |
| :--- | :--- | :--- |
| `^` and `$` | Match start / end of the URL | `^https?://` matches `http://` or `https://` at the beginning |
| `\.` | Match a literal dot `.` | `reddit\.com` (unescaped `.` matches *any* character) |
| `( ... )` | Capture group — saved as `$1`, `$2`, ... | `github\.com/([^/]+)` → `$1` holds the username |
| `(?: ... )` | Non-capturing group (grouping only) | `(?:www\|new)\.` matches `www.` or `new.` |
| `[^/]+` | One or more characters except `/` | Matches a single URL path segment |
| `.*` | Any characters until the end | `(/.*)$` captures the rest of the path + query |
| `$<name>` | Named capture group | `(?<id>[a-z0-9]+)` → `$<id>` |

### Order & Chaining (`Stop after match`)
- Rules run **from top to bottom** (use `▲` / `▼` to reorder).
- **Stop after match = ON** (default): once this rule matches a URL, later rules are skipped.
- **Stop after match = OFF**: the rewritten URL continues down to the next rule.

---

## Ready-to-Use Recipes

### 1. Google Docs / Sheets / Slides → Clean Preview
- **Match URL**: `^(https://docs\.google\.com/(?:document|spreadsheets|presentation)/d/[^/]+)/(?:edit|view)(?:[?#].*)?$`
- **Flags**: `i`
- **Rewrite to**: `$1/preview`

### 2. Reddit → Old Reddit
- **Match URL**: `^https?://(?:www\.|new\.)?reddit\.com(/.*)$`
- **Flags**: `i`
- **Rewrite to**: `https://old.reddit.com$1`

### 3. Wikipedia → Mobile View (great for narrow Glance overlays)
- **Match URL**: `^https?://([a-z-]+)\.wikipedia\.org(/.*)$`
- **Flags**: `i`
- **Rewrite to**: `https://$1.m.wikipedia.org$2`

### 4. GitHub File Page → Raw File
- **Match URL**: `^https?://github\.com/([^/]+/[^/]+)/blob/(.+)$`
- **Flags**: `i`
- **Rewrite to**: `https://raw.githubusercontent.com/$1/$2`

### 5. Clean Amazon Product Links
- **Match URL**: `^https?://(?:www\.)?amazon\.com/(?:[^/]+/)?dp/([A-Z0-9]{10})(?:[/?#].*)?$`
- **Flags**: `i`
- **Rewrite to**: `https://www.amazon.com/dp/$1`

---

## Safety, Storage & Preferences

- Rules run **only when opening Glance** (`openGlance`, `openDetachedGlance`, and external links from Pinned/Essential tabs via `http-on-modify-request` `channel.redirectTo`). Navigation inside Glance or expanding to a full tab stays untouched.
- Protects against catastrophic backtracking (nested quantifiers like `(a+)+` are blocked), caps URL length (`4096`) and pattern length (`512`), validates rewritten URLs against an explicit scheme allowlist + Gecko's `checkLoadURIStrWithPrincipal`, and falls back to the original URL if anything is invalid.
- Rules are stored in `<profile>/zen-glance-regex.json` (corrupt JSON files are backed up as `.corrupt-<timestamp>` rather than overwritten).
- Preferences under `zen.glance-regex.*`:
  - `zen.glance-regex.enabled` (`true`) — master enable toggle
  - `zen.glance-regex.only-http` (`true`) — restrict rules to `http://` and `https://` URLs
  - `zen.glance-regex.show-toast` (`false`) — show a Zen toast when a Glance URL is rewritten
- Note: if you update the mod to a newer version in Sine while Zen is running, restart Zen once so cached `.mjs`/`.sys.mjs` modules reload cleanly.

## Development

```bash
npm test
```
