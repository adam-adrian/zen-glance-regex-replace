/* Shared Rule Manager UI used by both the browser modal dialog and Sine's
 * about:preferences settings dialog.
 */

import {
  RULE_PRESETS,
  applyRegexRules,
  compileRule,
  createRuleFromPreset,
  createRuleId,
  exportRulesJson,
  importRulesJson,
  normalizeRules,
  sanitizeFlags,
} from "./RegexLogic.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";

function h(doc, tag, attrs = {}, children = []) {
  const el = doc.createElementNS(HTML_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) {
      continue;
    }
    if (key === "className") {
      el.className = val;
    } else if (key === "textContent") {
      el.textContent = val;
    } else if (key === "checked") {
      el.checked = !!val;
    } else if (key === "value") {
      el.value = String(val);
    } else if (key === "disabled") {
      el.disabled = !!val;
    } else if (key === "title") {
      el.title = String(val);
    } else {
      el.setAttribute(key, String(val));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child !== null && child !== undefined && child !== false) {
      el.append(typeof child === "string" ? doc.createTextNode(child) : child);
    }
  }
  return el;
}

export class RuleManagerUI {
  #doc;
  #win;
  #store;
  #container;
  #showGeneralPrefs;
  #getActiveTabUrl;
  #onClose;

  #rules = [];
  #testUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  #saveTimer = null;
  #isSelfWriting = false;
  #destroyed = false;
  #ioOpen = false;
  #ioStatus = null;

  #rootEl = null;
  #statusEl = null;
  #rulesListEl = null;
  #testerInputEl = null;
  #testerOutputEl = null;
  #testerMetaEl = null;
  #ioDrawerEl = null;
  #ioTextareaEl = null;
  #ioStatusEl = null;
  #prefInputs = {};
  #ruleCardRefs = new Map();

  #observer = null;

  /**
   * @param {object} options
   * @param {Document} options.document
   * @param {Window} options.window
   * @param {object} options.store - GlanceRegexStore singleton
   * @param {Element} options.container - Target mount element
   * @param {boolean} [options.showGeneralPrefs=true]
   * @param {(() => string|null)|null} [options.getActiveTabUrl=null]
   * @param {(() => void)|null} [options.onClose=null]
   */
  constructor({
    document,
    window,
    store,
    container,
    showGeneralPrefs = true,
    getActiveTabUrl = null,
    onClose = null,
  }) {
    this.#doc = document;
    this.#win = window;
    this.#store = store;
    this.#container = container;
    this.#showGeneralPrefs = showGeneralPrefs;
    this.#getActiveTabUrl = getActiveTabUrl;
    this.#onClose = onClose;
  }

  async mount() {
    await this.#store.load();
    if (this.#destroyed) {
      return;
    }
    this.#rules = normalizeRules(this.#store.rules);
    const activeUrl = this.#safeGetActiveTabUrl();
    if (activeUrl) {
      this.#testUrl = activeUrl;
    }

    this.#buildShell();
    this.#renderRules();
    this.#evaluateTester();

    this.#observer = {
      observe: (_subject, topic, data) => {
        if (this.#destroyed || topic !== this.#store.changedTopic) {
          return;
        }
        if (data === "prefs") {
          this.#syncPrefInputs();
          this.#evaluateTester();
          return;
        }
        if (data === "rules") {
          if (this.#isSelfWriting) {
            return;
          }
          this.#rules = normalizeRules(this.#store.rules);
          this.#renderRules();
          this.#evaluateTester();
        }
      },
    };
    Services.obs.addObserver(this.#observer, this.#store.changedTopic);
  }

  destroy() {
    if (this.#destroyed) {
      return;
    }
    this.#destroyed = true;
    if (this.#saveTimer) {
      this.#win.clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
      void this.#flushSave();
    }
    if (this.#observer) {
      try {
        Services.obs.removeObserver(this.#observer, this.#store.changedTopic);
      } catch {}
      this.#observer = null;
    }
    this.#ruleCardRefs.clear();
    this.#rootEl?.remove();
    this.#rootEl = null;
  }

  reloadFromStore() {
    if (this.#destroyed) {
      return;
    }
    this.#rules = normalizeRules(this.#store.rules);
    this.#syncPrefInputs();
    this.#renderRules();
    this.#evaluateTester();
  }

  #safeGetActiveTabUrl() {
    try {
      const url = this.#getActiveTabUrl?.();
      if (typeof url === "string" && /^https?:\/\//i.test(url)) {
        return url;
      }
    } catch {}
    return null;
  }

  #buildShell() {
    this.#container.textContent = "";
    const doc = this.#doc;

    const root = h(doc, "div", { className: "zgr-root" });
    this.#rootEl = root;

    if (this.#showGeneralPrefs) {
      const header = h(doc, "div", { className: "zgr-header" }, [
        h(doc, "div", { className: "zgr-header-text" }, [
          h(doc, "h2", { className: "zgr-title", textContent: "Glance Regex Replace" }),
          h(doc, "p", {
            className: "zgr-subtitle",
            textContent: "Rewrite link URLs automatically when opening Zen Glance.",
          }),
        ]),
        h(doc, "div", { className: "zgr-header-actions" }, [
          (this.#statusEl = h(doc, "span", {
            className: "zgr-status",
            textContent: "Saved",
          })),
          this.#onClose
            ? h(
                doc,
                "button",
                {
                  type: "button",
                  className: "zgr-btn zgr-btn-secondary",
                  textContent: "Close",
                },
                []
              )
            : null,
        ]),
      ]);
      if (this.#onClose) {
        header
          .querySelector(".zgr-header-actions button")
          .addEventListener("click", () => this.#onClose());
      }
      root.append(header);

      const prefsBar = h(doc, "div", { className: "zgr-prefs-bar" });
      prefsBar.append(
        this.#makePrefCheckbox("enabled", "Enable URL regex rewriting", () =>
          this.#store.isEnabled(),
        val => this.#store.setEnabled(val)),
        this.#makePrefCheckbox("onlyHttp", "HTTP/HTTPS only", () => this.#store.onlyHttp(), val =>
          this.#store.setOnlyHttp(val)),
        this.#makePrefCheckbox(
          "showToast",
          "Toast on rewrite",
          () => this.#store.shouldShowToast(),
          val => this.#store.setShowToast(val)
        )
      );
      root.append(prefsBar);
    }

    // Live URL Tester
    const tester = h(doc, "section", { className: "zgr-card zgr-tester" });
    const testerHead = h(doc, "div", { className: "zgr-section-head" }, [
      h(doc, "span", { className: "zgr-section-title", textContent: "Live URL Tester" }),
      this.#getActiveTabUrl
        ? (() => {
            const btn = h(doc, "button", {
              type: "button",
              className: "zgr-btn zgr-btn-ghost zgr-btn-xs",
              textContent: "Use Active Tab URL",
            });
            btn.addEventListener("click", () => {
              const active = this.#safeGetActiveTabUrl();
              if (active) {
                this.#testUrl = active;
                this.#testerInputEl.value = active;
                this.#evaluateTester();
              }
            });
            return btn;
          })()
        : null,
    ]);

    this.#testerInputEl = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono",
      value: this.#testUrl,
      placeholder: "Paste any URL to test against your rules...",
      spellcheck: "false",
    });
    this.#testerInputEl.addEventListener("input", () => {
      this.#testUrl = this.#testerInputEl.value;
      this.#evaluateTester();
    });

    const testerOutRow = h(doc, "div", { className: "zgr-tester-output-row" });
    this.#testerOutputEl = h(doc, "div", { className: "zgr-tester-output zgr-mono" });
    const copyResultBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-xs",
      textContent: "Copy",
    });
    copyResultBtn.addEventListener("click", () => {
      const text = this.#testerOutputEl?.textContent || "";
      if (text) {
        this.#copyText(text);
        copyResultBtn.textContent = "Copied";
        this.#win.setTimeout(() => {
          if (!this.#destroyed) {
            copyResultBtn.textContent = "Copy";
          }
        }, 1200);
      }
    });
    testerOutRow.append(this.#testerOutputEl, copyResultBtn);

    this.#testerMetaEl = h(doc, "div", { className: "zgr-tester-meta" });
    tester.append(testerHead, this.#testerInputEl, testerOutRow, this.#testerMetaEl);
    root.append(tester);

    // Toolbar
    const toolbar = h(doc, "div", { className: "zgr-toolbar" });
    const toolbarLeft = h(doc, "div", { className: "zgr-toolbar-group" });

    const addBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-primary",
      textContent: "+ Add Rule",
    });
    addBtn.addEventListener("click", () => this.#addBlankRule());

    const presetSelect = h(doc, "select", {
      className: "zgr-select",
      title: "Add a built-in example rule",
    });
    presetSelect.append(
      h(doc, "option", { value: "", textContent: "+ Add Preset…" })
    );
    for (const preset of RULE_PRESETS) {
      presetSelect.append(
        h(doc, "option", { value: preset.id, textContent: preset.name })
      );
    }
    presetSelect.addEventListener("change", () => {
      const presetId = presetSelect.value;
      presetSelect.value = "";
      if (presetId) {
        const rule = createRuleFromPreset(presetId);
        if (rule) {
          this.#rules.push(rule);
          this.#onRulesMutated({ rerender: true, immediate: true });
        }
      }
    });

    toolbarLeft.append(addBtn, presetSelect);

    const toolbarRight = h(doc, "div", { className: "zgr-toolbar-group" });
    if (!this.#showGeneralPrefs) {
      this.#statusEl = h(doc, "span", {
        className: "zgr-status",
        textContent: "Saved",
      });
      toolbarRight.append(this.#statusEl);
    }

    const ioBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary",
      textContent: "Import / Export",
    });
    ioBtn.addEventListener("click", () => this.#toggleIoDrawer());
    toolbarRight.append(ioBtn);

    toolbar.append(toolbarLeft, toolbarRight);
    root.append(toolbar);

    // Collapsible Import / Export drawer
    this.#ioDrawerEl = this.#buildIoDrawer();
    root.append(this.#ioDrawerEl);

    // Rules list
    this.#rulesListEl = h(doc, "div", { className: "zgr-rules-list" });
    root.append(this.#rulesListEl);

    this.#container.append(root);
  }

  #makePrefCheckbox(key, labelText, getter, setter) {
    const doc = this.#doc;
    const label = h(doc, "label", { className: "zgr-check-label" });
    const input = h(doc, "input", { type: "checkbox", checked: getter() });
    input.addEventListener("change", () => {
      setter(input.checked);
      this.#evaluateTester();
    });
    this.#prefInputs[key] = { input, getter };
    label.append(input, h(doc, "span", { textContent: labelText }));
    return label;
  }

  #syncPrefInputs() {
    for (const { input, getter } of Object.values(this.#prefInputs)) {
      input.checked = getter();
    }
  }

  #buildIoDrawer() {
    const doc = this.#doc;
    const drawer = h(doc, "section", { className: "zgr-card zgr-io-drawer", hidden: "hidden" });

    this.#ioTextareaEl = h(doc, "textarea", {
      className: "zgr-textarea zgr-mono",
      rows: "6",
      placeholder: 'Paste exported JSON rules here (either { "rules": [...] } or [...])',
      spellcheck: "false",
    });

    this.#ioStatusEl = h(doc, "div", { className: "zgr-io-status" });

    const copyJsonBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
      textContent: "Copy JSON",
    });
    copyJsonBtn.addEventListener("click", () => {
      const json = exportRulesJson(this.#rules);
      this.#ioTextareaEl.value = json;
      this.#copyText(json);
      this.#setIoStatus("Copied rules JSON to clipboard.", false);
    });

    const downloadBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
      textContent: "Download .json",
    });
    downloadBtn.addEventListener("click", () => this.#downloadJson());

    const fileInput = h(doc, "input", {
      type: "file",
      accept: ".json,application/json",
      hidden: "hidden",
    });
    fileInput.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) {
        return;
      }
      try {
        const text = await file.text();
        this.#ioTextareaEl.value = text;
        this.#setIoStatus(`Loaded "${file.name}". Click Replace or Append to apply.`, false);
      } catch (e) {
        this.#setIoStatus(e?.message || "Failed to read file.", true);
      }
    });

    const loadFileBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
      textContent: "Load .json file",
    });
    loadFileBtn.addEventListener("click", () => fileInput.click());

    const appendBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
      textContent: "Append Imported",
    });
    appendBtn.addEventListener("click", () => this.#applyImport(false));

    const replaceBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-primary zgr-btn-xs",
      textContent: "Replace All",
    });
    replaceBtn.addEventListener("click", () => this.#applyImport(true));

    const actions = h(doc, "div", { className: "zgr-io-actions" }, [
      copyJsonBtn,
      downloadBtn,
      loadFileBtn,
      fileInput,
      h(doc, "span", { className: "zgr-spacer" }),
      appendBtn,
      replaceBtn,
    ]);

    drawer.append(
      h(doc, "div", { className: "zgr-section-head" }, [
        h(doc, "span", { className: "zgr-section-title", textContent: "Import / Export JSON" }),
      ]),
      this.#ioTextareaEl,
      actions,
      this.#ioStatusEl
    );
    return drawer;
  }

  #toggleIoDrawer() {
    this.#ioOpen = !this.#ioOpen;
    if (this.#ioOpen) {
      this.#ioDrawerEl.removeAttribute("hidden");
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
      this.#setIoStatus("", false);
    } else {
      this.#ioDrawerEl.setAttribute("hidden", "hidden");
    }
  }

  #setIoStatus(message, isError) {
    if (!this.#ioStatusEl) {
      return;
    }
    this.#ioStatus = message;
    this.#ioStatusEl.textContent = message;
    this.#ioStatusEl.classList.toggle("is-error", !!isError);
  }

  #applyImport(replaceAll) {
    const res = importRulesJson(this.#ioTextareaEl.value);
    if (!res.ok) {
      this.#setIoStatus(res.error, true);
      return;
    }
    if (replaceAll) {
      this.#rules = res.rules;
    } else {
      this.#rules = normalizeRules([...this.#rules, ...res.rules]);
    }
    this.#onRulesMutated({ rerender: true, immediate: true });
    this.#setIoStatus(
      `${replaceAll ? "Replaced with" : "Appended"} ${res.rules.length} rule(s).`,
      false
    );
  }

  #downloadJson() {
    const doc = this.#doc;
    const blob = new this.#win.Blob([exportRulesJson(this.#rules)], {
      type: "application/json",
    });
    const url = this.#win.URL.createObjectURL(blob);
    const link = h(doc, "a", {
      href: url,
      download: "zen-glance-regex-rules.json",
    });
    doc.documentElement.append(link);
    link.click();
    link.remove();
    this.#win.setTimeout(() => this.#win.URL.revokeObjectURL(url), 1000);
  }

  #copyText(text) {
    try {
      const clipboard = Cc["@mozilla.org/widget/clipboardhelper;1"].getService(
        Ci.nsIClipboardHelper
      );
      clipboard.copyString(text);
    } catch {
      this.#win.navigator?.clipboard?.writeText?.(text).catch(() => {});
    }
  }

  #addBlankRule() {
    this.#rules.push({
      id: createRuleId(),
      name: "",
      pattern: "",
      replacement: "",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    });
    this.#onRulesMutated({ rerender: true, immediate: true });
    const added = this.#rules[this.#rules.length - 1];
    const refs = this.#ruleCardRefs.get(added.id);
    refs?.patternInput?.focus();
  }

  #renderRules() {
    const doc = this.#doc;
    this.#rulesListEl.textContent = "";
    this.#ruleCardRefs.clear();

    if (this.#rules.length === 0) {
      const empty = h(doc, "div", { className: "zgr-empty" }, [
        h(doc, "p", {
          textContent: "No regex rules yet. Add a blank rule or pick a preset to get started.",
        }),
        h(doc, "div", { className: "zgr-empty-actions" }, [
          (() => {
            const btn = h(doc, "button", {
              type: "button",
              className: "zgr-btn zgr-btn-primary",
              textContent: "+ Add Blank Rule",
            });
            btn.addEventListener("click", () => this.#addBlankRule());
            return btn;
          })(),
          (() => {
            const btn = h(doc, "button", {
              type: "button",
              className: "zgr-btn zgr-btn-secondary",
              textContent: "+ YouTube Embed Preset",
            });
            btn.addEventListener("click", () => {
              const rule = createRuleFromPreset("youtube-embed");
              if (rule) {
                this.#rules.push(rule);
                this.#onRulesMutated({ rerender: true, immediate: true });
              }
            });
            return btn;
          })(),
        ]),
      ]);
      this.#rulesListEl.append(empty);
      return;
    }

    this.#rules.forEach((rule, index) => {
      const card = this.#buildRuleCard(rule, index);
      this.#rulesListEl.append(card);
    });
  }

  #buildRuleCard(rule, index) {
    const doc = this.#doc;
    const card = h(doc, "div", {
      className: `zgr-rule-card${rule.enabled ? "" : " is-disabled"}`,
    });

    const enabledToggle = h(doc, "input", {
      type: "checkbox",
      className: "zgr-rule-enable",
      checked: rule.enabled,
      title: "Enable or disable this rule",
    });
    enabledToggle.addEventListener("change", () => {
      rule.enabled = enabledToggle.checked;
      card.classList.toggle("is-disabled", !rule.enabled);
      this.#onRulesMutated({ rerender: false, immediate: true });
    });

    const nameInput = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-rule-name",
      value: rule.name,
      placeholder: `Rule #${index + 1} (optional name)`,
    });
    nameInput.addEventListener("input", () => {
      rule.name = nameInput.value;
      this.#onRulesMutated({ rerender: false, immediate: false });
    });

    const stopLabel = h(doc, "label", {
      className: "zgr-check-label zgr-stop-label",
      title: "Stop evaluating subsequent rules once this rule matches",
    });
    const stopInput = h(doc, "input", {
      type: "checkbox",
      checked: rule.stopOnMatch,
    });
    stopInput.addEventListener("change", () => {
      rule.stopOnMatch = stopInput.checked;
      this.#onRulesMutated({ rerender: false, immediate: true });
    });
    stopLabel.append(stopInput, h(doc, "span", { textContent: "Stop" }));

    const upBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-icon",
      textContent: "▲",
      title: "Move up",
      disabled: index === 0,
    });
    upBtn.addEventListener("click", () => this.#moveRule(index, -1));

    const downBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-icon",
      textContent: "▼",
      title: "Move down",
      disabled: index === this.#rules.length - 1,
    });
    downBtn.addEventListener("click", () => this.#moveRule(index, 1));

    const dupBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-icon",
      textContent: "⧉",
      title: "Duplicate rule",
    });
    dupBtn.addEventListener("click", () => {
      this.#rules.splice(index + 1, 0, {
        ...rule,
        id: createRuleId(),
        name: rule.name ? `${rule.name} (copy)` : "",
      });
      this.#onRulesMutated({ rerender: true, immediate: true });
    });

    const delBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-icon zgr-btn-danger",
      textContent: "✕",
      title: "Delete rule",
    });
    delBtn.addEventListener("click", () => {
      this.#rules.splice(index, 1);
      this.#onRulesMutated({ rerender: true, immediate: true });
    });

    const topRow = h(doc, "div", { className: "zgr-rule-top" }, [
      enabledToggle,
      nameInput,
      stopLabel,
      upBtn,
      downBtn,
      dupBtn,
      delBtn,
    ]);

    const patternInput = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono",
      value: rule.pattern,
      placeholder: "^https?://example\\.com/(.*)$",
      spellcheck: "false",
    });

    const flagsInput = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono zgr-flags-input",
      value: rule.flags,
      placeholder: "i",
      maxlength: "6",
      spellcheck: "false",
      title: "Allowed flags: i, g, m, s, u",
    });

    const replaceInput = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono",
      value: rule.replacement,
      placeholder: "https://target.example/$1",
      spellcheck: "false",
    });

    const errorEl = h(doc, "div", { className: "zgr-rule-feedback" });

    const syncValidation = () => {
      const compiled = compileRule(rule);
      if (!rule.pattern) {
        card.classList.remove("has-error");
        errorEl.textContent = "";
      } else if (!compiled.ok) {
        card.classList.add("has-error");
        errorEl.textContent = compiled.error;
        errorEl.className = "zgr-rule-feedback is-error";
      } else {
        card.classList.remove("has-error");
        errorEl.textContent = "";
        errorEl.className = "zgr-rule-feedback";
      }
    };

    patternInput.addEventListener("input", () => {
      rule.pattern = patternInput.value;
      syncValidation();
      this.#onRulesMutated({ rerender: false, immediate: false });
    });

    flagsInput.addEventListener("input", () => {
      rule.flags = sanitizeFlags(flagsInput.value);
      syncValidation();
      this.#onRulesMutated({ rerender: false, immediate: false });
    });
    flagsInput.addEventListener("blur", () => {
      flagsInput.value = rule.flags;
    });

    replaceInput.addEventListener("input", () => {
      rule.replacement = replaceInput.value;
      this.#onRulesMutated({ rerender: false, immediate: false });
    });

    const fieldsGrid = h(doc, "div", { className: "zgr-rule-fields" }, [
      h(doc, "label", { className: "zgr-field" }, [
        h(doc, "span", { className: "zgr-field-label", textContent: "Regex" }),
        patternInput,
      ]),
      h(doc, "label", { className: "zgr-field zgr-field-flags" }, [
        h(doc, "span", { className: "zgr-field-label", textContent: "Flags" }),
        flagsInput,
      ]),
      h(doc, "label", { className: "zgr-field" }, [
        h(doc, "span", { className: "zgr-field-label", textContent: "Replace" }),
        replaceInput,
      ]),
    ]);

    card.append(topRow, fieldsGrid, errorEl);
    this.#ruleCardRefs.set(rule.id, { card, patternInput, errorEl });
    syncValidation();
    return card;
  }

  #moveRule(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= this.#rules.length) {
      return;
    }
    const [item] = this.#rules.splice(index, 1);
    this.#rules.splice(target, 0, item);
    this.#onRulesMutated({ rerender: true, immediate: true });
  }

  #onRulesMutated({ rerender, immediate }) {
    if (rerender) {
      this.#renderRules();
    }
    this.#evaluateTester();
    if (this.#ioOpen && this.#ioTextareaEl) {
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
    }
    this.#scheduleSave(immediate);
  }

  #scheduleSave(immediate) {
    if (this.#saveTimer) {
      this.#win.clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    if (this.#statusEl) {
      this.#statusEl.textContent = "Saving…";
      this.#statusEl.classList.add("is-saving");
    }
    if (immediate) {
      void this.#flushSave();
      return;
    }
    this.#saveTimer = this.#win.setTimeout(() => {
      this.#saveTimer = null;
      void this.#flushSave();
    }, 250);
  }

  async #flushSave() {
    this.#isSelfWriting = true;
    try {
      await this.#store.setRules(this.#rules);
    } catch (e) {
      console.error("Zen Glance Regex Replace: save failed", e);
    } finally {
      this.#isSelfWriting = false;
      if (!this.#destroyed && this.#statusEl) {
        this.#statusEl.textContent = "Saved";
        this.#statusEl.classList.remove("is-saving");
      }
    }
  }

  #evaluateTester() {
    const onlyHttp = this.#store.onlyHttp();
    const res = applyRegexRules(this.#testUrl, this.#rules, { onlyHttp });

    if (this.#testerOutputEl) {
      this.#testerOutputEl.textContent = res.url || "(empty)";
      this.#testerOutputEl.classList.toggle("is-changed", res.changed);
      this.#testerOutputEl.classList.toggle("is-error", !!res.error);
    }

    if (this.#testerMetaEl) {
      this.#testerMetaEl.textContent = "";
      if (!this.#store.isEnabled()) {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill is-warn",
            textContent: "Mod disabled (previewing rules only)",
          })
        );
      }
      if (res.error) {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill is-error",
            textContent: `Fallback to original: ${res.error}`,
          })
        );
      } else if (res.changed) {
        const names = res.matches
          .map(m => m.name || `#${this.#rules.findIndex(r => r.id === m.id) + 1}`)
          .join(" → ");
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill is-match",
            textContent: `Matched: ${names}`,
          })
        );
      } else {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill",
            textContent: "No rules changed this URL",
          })
        );
      }
    }

    const matchById = new Map(res.matches.map(m => [m.id, m]));
    for (const [id, refs] of this.#ruleCardRefs.entries()) {
      const match = matchById.get(id);
      refs.card.classList.toggle("is-matched", !!match);
      if (refs.card.classList.contains("has-error")) {
        continue;
      }
      if (match) {
        refs.errorEl.textContent = match.changed
          ? `Matched → ${match.after}`
          : "Matched (output unchanged)";
        refs.errorEl.className = "zgr-rule-feedback is-match";
      } else {
        refs.errorEl.textContent = "";
        refs.errorEl.className = "zgr-rule-feedback";
      }
    }
  }
}
