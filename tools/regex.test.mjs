import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_PATTERN_LENGTH,
  MAX_RULES,
  MAX_URL_LENGTH,
  RULE_PRESETS,
  applyRegexRules,
  compileRule,
  compileRules,
  createRuleFromPreset,
  exportRulesJson,
  hasUnsafeNestedQuantifier,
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

test("compileRule validates empty, oversized, ReDoS, and invalid regex patterns safely", () => {
  assert.equal(compileRule({ pattern: "", flags: "i" }).ok, false);

  const bad = compileRule({ pattern: "(unclosed", flags: "i" });
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 0);

  const tooLong = compileRule({ pattern: "a".repeat(MAX_PATTERN_LENGTH + 1), flags: "i" });
  assert.equal(tooLong.ok, false);

  assert.equal(hasUnsafeNestedQuantifier("(a+)+"), true);
  assert.equal(hasUnsafeNestedQuantifier("(.*)*"), true);
  assert.equal(hasUnsafeNestedQuantifier("([a-z]+){2,}"), true);
  assert.equal(hasUnsafeNestedQuantifier("(?:\\+foo)+"), false);
  assert.equal(hasUnsafeNestedQuantifier("(?:\\++foo)+"), true);
  assert.equal(hasUnsafeNestedQuantifier("^https://example\\.com/([A-Za-z0-9_-]{11})(?:[?&#].*)?$"), false);
  assert.equal(compileRule({ pattern: "(a+)+$", flags: "i" }).ok, false);

  const good = compileRule({ pattern: "^https://example\\.com/(.*)$", flags: "iy" });
  assert.equal(good.ok, true);
  assert.equal(good.flags, "i");
  assert.equal(good.regex.sticky, false);
});

test("applyRegexRules supports capture groups, named groups, $&, and $$ tokens", () => {
  const rules = [
    {
      id: "r1",
      name: "Named & special tokens",
      pattern: "^https://example\\.com/(?<slug>[^/]+)$",
      replacement: "https://mirror.example/item?orig=$&&name=$<slug>&cost=$$5",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];
  const res = applyRegexRules("https://example.com/widget", rules);
  assert.equal(res.changed, true);
  assert.equal(
    res.url,
    "https://mirror.example/item?orig=https://example.com/widget&name=widget&cost=$5"
  );
});

test("reusing compiled global regex preserves clean lastIndex across repeated calls", () => {
  const compiled = compileRules([
    {
      id: "g1",
      name: "Strip foo",
      pattern: "foo",
      replacement: "bar",
      flags: "gi",
      enabled: true,
      stopOnMatch: true,
    },
  ]);

  const first = applyRegexRules("https://example.com/foo/foo", compiled);
  const second = applyRegexRules("https://example.com/foo/baz", compiled);
  assert.equal(first.url, "https://example.com/bar/bar");
  assert.equal(second.url, "https://example.com/bar/baz");
});

test("applyRegexRules respects stopOnMatch false for chaining and true even when unchanged", () => {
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

  // Stop-on-match rule that matches without changing URL still halts subsequent rules.
  const noOpStop = [
    {
      id: "keep",
      name: "Keep example.com as-is",
      pattern: "^https://example\\.com(/.*)$",
      replacement: "https://example.com$1",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
    {
      id: "later",
      name: "Later rewrite",
      pattern: "example\\.com",
      replacement: "other.example",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    },
  ];
  const stopped = applyRegexRules("https://example.com/path", noOpStop);
  assert.equal(stopped.changed, false);
  assert.equal(stopped.url, "https://example.com/path");
  assert.deepEqual(
    stopped.matches.map(m => m.id),
    ["keep"]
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

test("URL scheme allowlist and MAX_URL_LENGTH boundaries behave safely", () => {
  const badRule = [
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
  const blocked = applyRegexRules("https://example.com/page", badRule, { onlyHttp: true });
  assert.equal(blocked.changed, false);
  assert.equal(blocked.url, "https://example.com/page");
  assert.ok(blocked.error);

  for (const dangerous of [
    "javascript:alert(1)",
    "data:text/html,hi",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "chrome://browser/content/browser.xhtml",
    "resource://gre/modules/AppConstants.sys.mjs",
    "view-source:https://example.com",
    "moz-extension://1234/page.html",
    "blob:https://example.com/1234",
    "jar:file:///a.jar!/b",
  ]) {
    assert.equal(validateUrl(dangerous, { onlyHttp: false }).ok, false, dangerous);
  }

  // onlyHttp: true skips non-http input URLs
  const aboutSkip = applyRegexRules(
    "about:preferences",
    [{ pattern: "^about:preferences$", replacement: "https://example.com", enabled: true }],
    { onlyHttp: true }
  );
  assert.equal(aboutSkip.changed, false);
  assert.equal(aboutSkip.url, "about:preferences");

  // onlyHttp: false permits explicitly allowlisted non-http schemes (e.g. about:, ftp:)
  const extendedRes = applyRegexRules(
    "https://example.com/settings",
    [{ pattern: "^https://example\\.com/settings$", replacement: "about:preferences", enabled: true }],
    { onlyHttp: false }
  );
  assert.equal(extendedRes.changed, true);
  assert.equal(extendedRes.url, "about:preferences");

  // MAX_URL_LENGTH boundary
  const atLimit = "https://example.com/" + "a".repeat(MAX_URL_LENGTH - "https://example.com/".length);
  assert.equal(validateUrl(atLimit).ok, true);
  assert.equal(validateUrl(atLimit + "a").ok, false);
});

test("all built-in presets compile, match expected URLs, and avoid self-loops", () => {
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
  assert.equal(
    applyRegexRules("https://m.youtube.com/shorts/dQw4w9WgXcQ?feature=share", [yt]).url,
    "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ"
  );

  const gdocs = createRuleFromPreset("gdocs-preview");
  assert.equal(
    applyRegexRules("https://docs.google.com/document/d/doc123/edit?usp=sharing", [gdocs]).url,
    "https://docs.google.com/document/d/doc123/preview"
  );
  assert.equal(
    applyRegexRules("https://docs.google.com/spreadsheets/d/sheet456/view#gid=0", [gdocs]).url,
    "https://docs.google.com/spreadsheets/d/sheet456/preview"
  );

  const reddit = createRuleFromPreset("reddit-old");
  const redditOnce = applyRegexRules("https://www.reddit.com/r/zen_browser/comments/1", [reddit]);
  assert.equal(redditOnce.url, "https://old.reddit.com/r/zen_browser/comments/1");
  const redditTwice = applyRegexRules(redditOnce.url, [reddit]);
  assert.equal(redditTwice.changed, false);
  assert.equal(redditTwice.url, redditOnce.url);

  const wiki = createRuleFromPreset("wikipedia-mobile");
  const wikiOnce = applyRegexRules("https://en.wikipedia.org/wiki/Zen_Browser", [wiki]);
  assert.equal(wikiOnce.url, "https://en.m.wikipedia.org/wiki/Zen_Browser");
  const wikiTwice = applyRegexRules(wikiOnce.url, [wiki]);
  assert.equal(wikiTwice.changed, false);

  const ghRaw = createRuleFromPreset("github-raw");
  assert.equal(
    applyRegexRules("https://github.com/adam-adrian/zen-tab-archive/blob/main/README.md", [ghRaw]).url,
    "https://raw.githubusercontent.com/adam-adrian/zen-tab-archive/main/README.md"
  );
});

test("exportRulesJson and importRulesJson roundtrip, deduplicate colliding IDs, and enforce bounds", () => {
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

  const colliding = importRulesJson(
    JSON.stringify([
      { id: "same", pattern: "^https://a\\.com$", replacement: "https://b.com" },
      { id: "same", pattern: "^https://c\\.com$", replacement: "https://d.com" },
    ])
  );
  assert.equal(colliding.ok, true);
  assert.equal(colliding.rules.length, 2);
  assert.notEqual(colliding.rules[0].id, colliding.rules[1].id);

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

  // Appending to existing rules truncates cleanly at MAX_RULES
  const existing = normalizeRules(
    Array.from({ length: MAX_RULES - 2 }, (_, idx) => ({
      id: `e-${idx}`,
      pattern: `^https://e\\.com/${idx}$`,
      replacement: "https://e.com/",
    }))
  );
  const appended = normalizeRules([...existing, ...colliding.rules, { id: "extra", pattern: "x", replacement: "y" }]);
  assert.equal(appended.length, MAX_RULES);
});
