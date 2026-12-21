import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_RULES,
  RULE_PRESETS,
  applyRegexRules,
  compileRule,
  compileRules,
  createRuleFromPreset,
  exportRulesJson,
  importRulesJson,
  normalizeRule,
  normalizeRules,
  sanitizeFlags,
  validateUrl,
} from "../src/resources/zen-glance-regex-replace/RegexLogic.mjs";

test("sanitizeFlags keeps only allowed flags in canonical order", () => {
  assert.equal(sanitizeFlags("gyiuzm"), "igmu");
  assert.equal(sanitizeFlags("iii"), "i");
  assert.equal(sanitizeFlags(null), "");
});

test("compileRule validates empty and invalid regex patterns safely", () => {
  assert.equal(compileRule({ pattern: "", flags: "i" }).ok, false);
  const bad = compileRule({ pattern: "(unclosed", flags: "i" });
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 0);

  const good = compileRule({ pattern: "^https://example\\.com/(.*)$", flags: "iy" });
  assert.equal(good.ok, true);
  assert.equal(good.flags, "i");
  assert.equal(good.regex.sticky, false);
});

test("applyRegexRules rewrites matching URLs and supports capture groups", () => {
  const rules = [
    {
      id: "r1",
      name: "Docs preview",
      pattern: "^(https://docs\\.google\\.com/document/d/[^/]+)/edit(?:\\?.*)?$",
      replacement: "$1/preview",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];
  const res = applyRegexRules(
    "https://docs.google.com/document/d/abc123/edit?usp=sharing",
    rules
  );
  assert.equal(res.changed, true);
  assert.equal(res.url, "https://docs.google.com/document/d/abc123/preview");
  assert.equal(res.matches.length, 1);
  assert.equal(res.matches[0].name, "Docs preview");
});

test("applyRegexRules respects stopOnMatch false for chaining and true for early exit", () => {
  const chained = [
    {
      id: "r1",
      name: "Upgrade http",
      pattern: "^http://",
      replacement: "https://",
      flags: "i",
      enabled: true,
      stopOnMatch: false,
    },
    {
      id: "r2",
      name: "Old Reddit",
      pattern: "^https://(?:www\\.)?reddit\\.com(/.*)$",
      replacement: "https://old.reddit.com$1",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
    {
      id: "r3",
      name: "Should not run",
      pattern: "old\\.reddit\\.com",
      replacement: "wrong.example",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];

  const res = applyRegexRules("http://www.reddit.com/r/zen_browser", chained);
  assert.equal(res.changed, true);
  assert.equal(res.url, "https://old.reddit.com/r/zen_browser");
  assert.deepEqual(
    res.matches.map(m => m.id),
    ["r1", "r2"]
  );
});

test("applyRegexRules skips disabled and invalid rules without failing valid ones", () => {
  const rules = [
    {
      id: "bad",
      name: "Broken",
      pattern: "[unclosed",
      replacement: "x",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
    {
      id: "off",
      name: "Disabled",
      pattern: "example\\.com",
      replacement: "disabled.example",
      flags: "i",
      enabled: false,
      stopOnMatch: true,
    },
    {
      id: "good",
      name: "Valid",
      pattern: "^https://example\\.com/(.*)$",
      replacement: "https://rewritten.example/$1",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];

  const compiled = compileRules(rules);
  assert.equal(compiled.length, 1);

  const res = applyRegexRules("https://example.com/hello", compiled);
  assert.equal(res.changed, true);
  assert.equal(res.url, "https://rewritten.example/hello");
});

test("applyRegexRules blocks unsafe schemes and invalid rewritten URLs with fallback", () => {
  const rules = [
    {
      id: "xss",
      name: "Bad rewrite",
      pattern: "^https://example\\.com/.*$",
      replacement: "javascript:alert(1)",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];
  const res = applyRegexRules("https://example.com/page", rules, { onlyHttp: true });
  assert.equal(res.changed, false);
  assert.equal(res.url, "https://example.com/page");
  assert.ok(res.error);

  // Even when onlyHttp is false, dangerous schemes remain blocked.
  assert.equal(validateUrl("javascript:alert(1)", { onlyHttp: false }).ok, false);
  assert.equal(validateUrl("file:///etc/passwd", { onlyHttp: false }).ok, false);
  assert.equal(validateUrl("about:config", { onlyHttp: true }).ok, false);
});

test("all built-in presets compile and match expected URLs", () => {
  assert.ok(RULE_PRESETS.length >= 4);
  for (const preset of RULE_PRESETS) {
    const rule = createRuleFromPreset(preset.id);
    assert.ok(rule);
    assert.equal(compileRule(rule).ok, true);
  }

  const yt = createRuleFromPreset("youtube-embed");
  assert.equal(
    applyRegexRules("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s", [yt]).url,
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
  );
  assert.equal(
    applyRegexRules("https://youtu.be/dQw4w9WgXcQ?si=abc", [yt]).url,
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
  );

  const x = createRuleFromPreset("x-xcancel");
  assert.equal(
    applyRegexRules("https://x.com/zenbrowser/status/123", [x]).url,
    "https://xcancel.com/zenbrowser/status/123"
  );
});

test("exportRulesJson and importRulesJson roundtrip and enforce bounds", () => {
  const initial = [
    normalizeRule({
      id: "r1",
      name: "Test",
      pattern: "^https://a\\.com/(.*)$",
      replacement: "https://b.com/$1",
      flags: "i",
      enabled: true,
      stopOnMatch: false,
    }),
  ];
  const json = exportRulesJson(initial);
  const imported = importRulesJson(json);
  assert.equal(imported.ok, true);
  assert.equal(imported.rules.length, 1);
  assert.equal(imported.rules[0].pattern, "^https://a\\.com/(.*)$");
  assert.equal(imported.rules[0].stopOnMatch, false);

  const bareArray = importRulesJson(
    JSON.stringify([{ pattern: "^https://a\\.com$", replacement: "https://b.com" }])
  );
  assert.equal(bareArray.ok, true);
  assert.equal(bareArray.rules.length, 1);

  assert.equal(importRulesJson("{bad").ok, false);
  assert.equal(importRulesJson("{}").ok, false);

  const oversized = Array.from({ length: MAX_RULES + 20 }, (_, idx) => ({
    id: "dup",
    pattern: `^https://example\\.com/${idx}$`,
    replacement: "https://example.com/",
  }));
  const bounded = normalizeRules(oversized);
  assert.equal(bounded.length, MAX_RULES);
  assert.equal(new Set(bounded.map(r => r.id)).size, MAX_RULES);
});
