/* Pure regex rule validation, compilation, evaluation, and import/export helpers.
 * Kept free of Gecko/DOM dependencies so it can be unit-tested directly under Node.
 */

export const MAX_RULES = 200;
export const MAX_URL_LENGTH = 32768;
export const ALLOWED_FLAGS = ["i", "g", "m", "s", "u"];

const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "chrome:",
  "resource:",
  "about:",
]);

export const RULE_PRESETS = [
  {
    id: "youtube-embed",
    name: "YouTube Watch -> Embed (nocookie)",
    pattern: "^https?://(?:www\\.)?(?:youtube\\.com/watch\\?(?:[^#]*&)?v=|youtu\\.be/)([A-Za-z0-9_-]{11})(?:[?&#].*)?$",
    replacement: "https://www.youtube-nocookie.com/embed/$1",
    flags: "i",
    enabled: true,
    stopOnMatch: true,
  },
  {
    id: "gdocs-preview",
    name: "Google Docs / Sheets / Slides -> Preview",
    pattern: "^(https://docs\\.google\\.com/(?:document|spreadsheets|presentation)/d/[^/]+)/(?:edit|view)(?:[?#].*)?$",
    replacement: "$1/preview",
    flags: "i",
    enabled: true,
    stopOnMatch: true,
  },
  {
    id: "reddit-old",
    name: "Reddit -> Old Reddit",
    pattern: "^https?://(?:www\\.|new\\.)?reddit\\.com(/.*)$",
    replacement: "https://old.reddit.com$1",
    flags: "i",
    enabled: true,
    stopOnMatch: true,
  },
  {
    id: "x-xcancel",
    name: "X / Twitter -> XCancel",
    pattern: "^https?://(?:www\\.|mobile\\.)?(?:x|twitter)\\.com(/.*)$",
    replacement: "https://xcancel.com$1",
    flags: "i",
    enabled: true,
    stopOnMatch: true,
  },
];

let fallbackCounter = 0;

/**
 * Generate a unique rule ID.
 *
 * @returns {string}
 */
export function createRuleId() {
  fallbackCounter += 1;
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `rule-${Date.now()}-${fallbackCounter}`;
}

/**
 * Keep only valid, non-sticky regex flags in canonical order.
 *
 * @param {string} rawFlags
 * @returns {string}
 */
export function sanitizeFlags(rawFlags) {
  if (typeof rawFlags !== "string") {
    return "";
  }
  const present = new Set();
  for (const ch of rawFlags) {
    if (ALLOWED_FLAGS.includes(ch)) {
      present.add(ch);
    }
  }
  return ALLOWED_FLAGS.filter(flag => present.has(flag)).join("");
}

/**
 * Normalize a rule object into a canonical shape.
 *
 * @param {unknown} raw
 * @param {number} [index=0]
 * @returns {object|null}
 */
export function normalizeRule(raw, index = 0) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const id =
    typeof raw.id === "string" && raw.id.trim().length > 0
      ? raw.id.trim().slice(0, 128)
      : `rule-${index + 1}-${createRuleId()}`;
  const name = typeof raw.name === "string" ? raw.name.slice(0, 120) : "";
  const pattern = typeof raw.pattern === "string" ? raw.pattern : "";
  const replacement = typeof raw.replacement === "string" ? raw.replacement : "";
  const flags = sanitizeFlags(typeof raw.flags === "string" ? raw.flags : "i");
  const enabled = raw.enabled !== false;
  const stopOnMatch = raw.stopOnMatch !== false;
  return {
    id,
    name,
    pattern,
    replacement,
    flags,
    enabled,
    stopOnMatch,
  };
}

/**
 * Normalize and bound an array of raw rules, deduplicating IDs.
 *
 * @param {unknown} rawRules
 * @returns {object[]}
 */
export function normalizeRules(rawRules) {
  if (!Array.isArray(rawRules)) {
    return [];
  }
  const out = [];
  const seenIds = new Set();
  for (let i = 0; i < rawRules.length && out.length < MAX_RULES; i++) {
    const rule = normalizeRule(rawRules[i], i);
    if (!rule) {
      continue;
    }
    if (seenIds.has(rule.id)) {
      rule.id = createRuleId();
    }
    seenIds.add(rule.id);
    out.push(rule);
  }
  return out;
}

/**
 * Compile a single rule's regex without throwing.
 *
 * @param {object} rule
 * @returns {{ ok: true, regex: RegExp, flags: string } | { ok: false, error: string }}
 */
export function compileRule(rule) {
  if (!rule || typeof rule.pattern !== "string" || rule.pattern.length === 0) {
    return { ok: false, error: "Pattern cannot be empty." };
  }
  const flags = sanitizeFlags(rule.flags);
  try {
    const regex = new RegExp(rule.pattern, flags);
    return { ok: true, regex, flags };
  } catch (e) {
    return { ok: false, error: e?.message || "Invalid regular expression." };
  }
}

/**
 * Precompile all enabled, valid rules for fast runtime evaluation.
 * Invalid rules are skipped cleanly at runtime without affecting valid ones.
 *
 * @param {object[]} rules
 * @returns {Array<{ rule: object, regex: RegExp }>}
 */
export function compileRules(rules) {
  const compiled = [];
  if (!Array.isArray(rules)) {
    return compiled;
  }
  for (const raw of rules) {
    const rule = normalizeRule(raw);
    if (!rule || !rule.enabled) {
      continue;
    }
    const res = compileRule(rule);
    if (res.ok) {
      compiled.push({ rule, regex: res.regex });
    }
  }
  return compiled;
}

/**
 * Validate a candidate URL before handing it to Zen Glance.
 *
 * @param {unknown} url
 * @param {{ onlyHttp?: boolean }} [options]
 * @returns {{ ok: true, url: string } | { ok: false, reason: string }}
 */
export function validateUrl(url, { onlyHttp = true } = {}) {
  if (typeof url !== "string" || url.length === 0) {
    return { ok: false, reason: "Result URL is empty." };
  }
  if (url.length > MAX_URL_LENGTH) {
    return { ok: false, reason: "Result URL exceeds maximum length." };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "Result is not a valid URL." };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (onlyHttp) {
    if (protocol !== "http:" && protocol !== "https:") {
      return { ok: false, reason: `Blocked scheme "${protocol}" (HTTP/HTTPS only).` };
    }
  } else if (BLOCKED_SCHEMES.has(protocol)) {
    return { ok: false, reason: `Blocked unsafe scheme "${protocol}".` };
  }
  return { ok: true, url: parsed.href };
}

/**
 * Evaluate compiled or raw rules against an input URL in a single top-to-bottom pass.
 *
 * @param {string} inputUrl
 * @param {Array<object | { rule: object, regex: RegExp }>} rulesOrCompiled
 * @param {{ onlyHttp?: boolean }} [options]
 * @returns {{
 *   url: string,
 *   originalUrl: string,
 *   changed: boolean,
 *   matches: Array<{ id: string, name: string, before: string, after: string, changed: boolean }>,
 *   error: string | null,
 * }}
 */
export function applyRegexRules(inputUrl, rulesOrCompiled, { onlyHttp = true } = {}) {
  const result = {
    url: typeof inputUrl === "string" ? inputUrl : "",
    originalUrl: typeof inputUrl === "string" ? inputUrl : "",
    changed: false,
    matches: [],
    error: null,
  };

  const inputCheck = validateUrl(inputUrl, { onlyHttp });
  if (!inputCheck.ok) {
    return result;
  }

  if (!Array.isArray(rulesOrCompiled) || rulesOrCompiled.length === 0) {
    return result;
  }

  let current = inputUrl;
  for (const item of rulesOrCompiled) {
    const isCompiled = item && item.regex instanceof RegExp && item.rule;
    let rule;
    let regex;
    if (isCompiled) {
      rule = item.rule;
      regex = item.regex;
    } else {
      rule = normalizeRule(item);
      if (!rule || !rule.enabled) {
        continue;
      }
      const compiled = compileRule(rule);
      if (!compiled.ok) {
        continue;
      }
      regex = compiled.regex;
    }

    regex.lastIndex = 0;
    if (!regex.test(current)) {
      continue;
    }
    regex.lastIndex = 0;

    let next;
    try {
      next = current.replace(regex, rule.replacement);
    } catch (e) {
      result.error = e?.message || "Replacement failed.";
      continue;
    }

    result.matches.push({
      id: rule.id,
      name: rule.name,
      before: current,
      after: next,
      changed: next !== current,
    });
    current = next;

    if (rule.stopOnMatch) {
      break;
    }
  }

  if (current === inputUrl) {
    return result;
  }

  const outputCheck = validateUrl(current, { onlyHttp });
  if (!outputCheck.ok) {
    result.error = outputCheck.reason;
    result.url = inputUrl;
    result.changed = false;
    return result;
  }

  result.url = current;
  result.changed = current !== inputUrl;
  return result;
}

/**
 * Serialize rules to pretty JSON for export.
 *
 * @param {object[]} rules
 * @returns {string}
 */
export function exportRulesJson(rules) {
  return JSON.stringify(
    {
      version: 1,
      rules: normalizeRules(rules),
    },
    null,
    2
  );
}

/**
 * Parse imported JSON (either `{ rules: [...] }` or `[...]`).
 *
 * @param {string} jsonText
 * @returns {{ ok: true, rules: object[] } | { ok: false, error: string }}
 */
export function importRulesJson(jsonText) {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    return { ok: false, error: "JSON input is empty." };
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    return { ok: false, error: e?.message || "Invalid JSON." };
  }
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.rules)
      ? parsed.rules
      : null;
  if (!rawList) {
    return { ok: false, error: "Expected a JSON array or an object with a \"rules\" array." };
  }
  const rules = normalizeRules(
    rawList.map(r => {
      if (!r || typeof r !== "object") {
        return null;
      }
      // Give imported rules fresh IDs if missing or duplicate.
      return { ...r, id: typeof r.id === "string" && r.id.trim() ? r.id : createRuleId() };
    })
  );
  return { ok: true, rules };
}

/**
 * Instantiate a preset as a new independent rule with a fresh ID.
 *
 * @param {string} presetId
 * @returns {object|null}
 */
export function createRuleFromPreset(presetId) {
  const preset = RULE_PRESETS.find(p => p.id === presetId);
  if (!preset) {
    return null;
  }
  return {
    id: createRuleId(),
    name: preset.name,
    pattern: preset.pattern,
    replacement: preset.replacement,
    flags: preset.flags,
    enabled: true,
    stopOnMatch: preset.stopOnMatch,
  };
}
