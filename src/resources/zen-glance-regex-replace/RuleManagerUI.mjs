/* Shared Rule Manager UI used by both the browser modal dialog and Sine's
 * about:preferences settings dialog.
 */

import {
  MAX_RULES,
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

  #instanceId = createRuleId();
  #rules = [];
  #expandedIds = new Set();
  #testUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  #saveTimer = null;
  #testerTimer = null;
  #destroyed = false;
  #testerOpen = false;
  #ioOpen = false;

  #rootEl = null;
  #statusEl = null;
  #remoteBannerEl = null;
  #rulesListEl = null;
  #testerToggleBtn = null;
  #testerDrawerEl = null;
  #testerInputEl = null;
  #testerOutputEl = null;
  #testerMetaEl = null;
  #ioToggleBtn = null;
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
    if (this.#testerOpen) {
      this.#evaluateTester();
    }

    this.#observer = {
      observe: (_subject, topic, data) => {
        if (this.#destroyed || topic !== this.#store.changedTopic) {
          return;
        }
        let payload = { reason: data, sourceId: null };
        if (typeof data === "string" && data.startsWith("{")) {
          try {
            payload = JSON.parse(data);
          } catch {}
        }

        if (payload.reason === "prefs") {
          this.#syncPrefInputs();
          if (this.#testerOpen) {
            this.#evaluateTester();
          }
          return;
        }
        if (payload.reason === "rules") {
          if (payload.sourceId === this.#instanceId) {
            return;
          }
          const hasFocusInside =
            this.#rootEl &&
            this.#doc.activeElement &&
            this.#rootEl.contains(this.#doc.activeElement);
          if (this.#saveTimer || hasFocusInside) {
            this.#showRemoteBanner();
            return;
          }
          this.#applyRemoteReload();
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
    if (this.#testerTimer) {
      this.#win.clearTimeout(this.#testerTimer);
      this.#testerTimer = null;
    }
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

  flushPendingSave() {
    if (this.#destroyed || !this.#saveTimer) {
      return;
    }
    this.#win.clearTimeout(this.#saveTimer);
    this.#saveTimer = null;
    void this.#flushSave();
  }

  reloadFromStore() {
    if (this.#destroyed) {
      return;
    }
    this.#syncPrefInputs();
    if (this.#saveTimer) {
      return;
    }
    this.#applyRemoteReload();
  }

  #applyRemoteReload() {
    this.#hideRemoteBanner();
    this.#rules = normalizeRules(this.#store.rules);
    this.#renderRules();
    if (this.#testerOpen) {
      this.#evaluateTester();
    }
    if (this.#ioOpen && this.#ioTextareaEl) {
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
    }
  }

  #showRemoteBanner() {
    this.#remoteBannerEl?.removeAttribute("hidden");
  }

  #hideRemoteBanner() {
    this.#remoteBannerEl?.setAttribute("hidden", "hidden");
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
            ? h(doc, "button", {
                type: "button",
                className: "zgr-btn zgr-btn-secondary",
                textContent: "Close",
              })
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

    // Remote-change conflict banner (shown if another window saves while editing here)
    const reloadBannerBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
      textContent: "Reload Rules",
    });
    reloadBannerBtn.addEventListener("click", () => {
      if (this.#saveTimer) {
        this.#win.clearTimeout(this.#saveTimer);
        this.#saveTimer = null;
      }
      this.#applyRemoteReload();
    });
    this.#remoteBannerEl = h(
      doc,
      "div",
      { className: "zgr-remote-banner", hidden: "hidden" },
      [
        h(doc, "span", {
          textContent: "Rules were updated elsewhere. Reload to discard local unsaved changes.",
        }),
        reloadBannerBtn,
      ]
    );
    root.append(this.#remoteBannerEl);

    // Primary Toolbar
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
      h(doc, "option", { value: "", textContent: "+ Preset…" })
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

    this.#testerToggleBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary",
      textContent: "Test URL",
    });
    this.#testerToggleBtn.addEventListener("click", () => this.#toggleTesterDrawer());

    this.#ioToggleBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-secondary",
      textContent: "Import / Export",
    });
    this.#ioToggleBtn.addEventListener("click", () => this.#toggleIoDrawer());

    toolbarRight.append(this.#testerToggleBtn, this.#ioToggleBtn);
    toolbar.append(toolbarLeft, toolbarRight);
    root.append(toolbar);

    // Collapsible URL Tester Drawer
    this.#testerDrawerEl = this.#buildTesterDrawer();
    root.append(this.#testerDrawerEl);

    // Collapsible Import / Export Drawer
    this.#ioDrawerEl = this.#buildIoDrawer();
    root.append(this.#ioDrawerEl);

    // Rules list (primary focus)
    this.#rulesListEl = h(doc, "div", { className: "zgr-rules-list" });
    root.append(this.#rulesListEl);

    this.#container.append(root);
  }

  #buildTesterDrawer() {
    const doc = this.#doc;
    const tester = h(doc, "section", {
      className: "zgr-card zgr-tester",
      hidden: "hidden",
    });

    const testerHead = h(doc, "div", { className: "zgr-section-head" }, [
      h(doc, "span", { className: "zgr-section-title", textContent: "Test URL" }),
      this.#getActiveTabUrl
        ? (() => {
            const btn = h(doc, "button", {
              type: "button",
              className: "zgr-btn zgr-btn-ghost zgr-btn-xs",
              textContent: "Use Active Tab",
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
      placeholder: "Paste a URL to test against your active rules…",
      spellcheck: "false",
    });
    this.#testerInputEl.addEventListener("input", () => {
      this.#testUrl = this.#testerInputEl.value;
      this.#scheduleTester();
    });

    const resultHeader = h(doc, "div", { className: "zgr-section-head" }, [
      h(doc, "span", { className: "zgr-section-title", textContent: "Result" }),
      (this.#testerMetaEl = h(doc, "div", { className: "zgr-tester-meta" })),
    ]);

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

    tester.append(testerHead, this.#testerInputEl, resultHeader, testerOutRow);
    return tester;
  }

  #toggleTesterDrawer() {
    this.#testerOpen = !this.#testerOpen;
    this.#testerToggleBtn?.classList.toggle("is-active", this.#testerOpen);
    if (this.#testerOpen) {
      this.#testerDrawerEl.removeAttribute("hidden");
      this.#evaluateTester();
      this.#testerInputEl?.focus();
    } else {
      this.#testerDrawerEl.setAttribute("hidden", "hidden");
      this.#clearTesterHighlights();
    }
  }

  #makePrefCheckbox(key, labelText, getter, setter) {
    const doc = this.#doc;
    const label = h(doc, "label", { className: "zgr-check-label" });
    const input = h(doc, "input", { type: "checkbox", checked: getter() });
    input.addEventListener("change", () => {
      setter(input.checked);
      if (this.#testerOpen) {
        this.#evaluateTester();
      }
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
      textContent: "Save .json…",
    });
    downloadBtn.addEventListener("click", () => {
      void this.#saveJsonFile();
    });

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
    this.#ioToggleBtn?.classList.toggle("is-active", this.#ioOpen);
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
      this.#expandedIds.clear();
      this.#onRulesMutated({ rerender: true, immediate: true });
      this.#setIoStatus(`Replaced with ${res.rules.length} rule(s).`, false);
      return;
    }

    const prevCount = this.#rules.length;
    const merged = normalizeRules([...this.#rules, ...res.rules]);
    const addedCount = Math.max(0, merged.length - prevCount);
    const droppedCount = res.rules.length - addedCount;
    this.#rules = merged;
    this.#onRulesMutated({ rerender: true, immediate: true });
    if (droppedCount > 0) {
      this.#setIoStatus(
        `Appended ${addedCount} rule(s) (${droppedCount} skipped: limit is ${MAX_RULES}).`,
        false
      );
    } else {
      this.#setIoStatus(`Appended ${addedCount} rule(s).`, false);
    }
  }

  async #saveJsonFile() {
    const json = exportRulesJson(this.#rules);
    try {
      const fp = Cc["@mozilla.org/filepicker;1"].createInstance(Ci.nsIFilePicker);
      fp.init(this.#win.browsingContext, "Export Glance Regex Rules", Ci.nsIFilePicker.modeSave);
      fp.appendFilter("JSON Files", "*.json");
      fp.defaultString = "zen-glance-regex-rules.json";
      fp.defaultExtension = "json";
      const res = await new Promise(resolve => fp.open(resolve));
      if (res === Ci.nsIFilePicker.returnOK || res === Ci.nsIFilePicker.returnReplace) {
        await IOUtils.writeUTF8(fp.file.path, json);
        this.#setIoStatus(`Saved rules to ${fp.file.leafName}.`, false);
      }
      return;
    } catch (e) {
      console.warn("Zen Glance Regex Replace: filepicker fallback", e);
    }

    const doc = this.#doc;
    const blob = new this.#win.Blob([json], { type: "application/json" });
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
    const id = createRuleId();
    this.#rules.push({
      id,
      name: "",
      pattern: "",
      replacement: "",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    });
    this.#expandedIds.add(id);
    this.#onRulesMutated({ rerender: true, immediate: true });
    const refs = this.#ruleCardRefs.get(id);
    refs?.patternInput?.focus();
  }

  #renderRules() {
    const doc = this.#doc;
    this.#rulesListEl.textContent = "";
    this.#ruleCardRefs.clear();

    if (this.#rules.length === 0) {
      const empty = h(doc, "div", { className: "zgr-empty" }, [
        h(doc, "p", {
          textContent: "No regex rules yet. Add a rule or pick a preset to rewrite Glance URLs.",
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
    const compiledInitial = compileRule(rule);
    const isInvalidInitial = rule.pattern.length > 0 && !compiledInitial.ok;
    if (isInvalidInitial) {
      this.#expandedIds.add(rule.id);
    }
    const isExpanded = this.#expandedIds.has(rule.id);

    const card = h(doc, "div", {
      className: `zgr-rule-card${rule.enabled ? "" : " is-disabled"}${isExpanded ? " is-expanded" : ""}`,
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

    const titleText = rule.name.trim() || `Rule #${index + 1}`;
    const previewText = rule.pattern
      ? `${rule.pattern}  →  ${rule.replacement || "(empty)"}`
      : "Empty pattern — click Edit to configure";

    const summaryTitleEl = h(doc, "span", {
      className: "zgr-summary-title",
      textContent: titleText,
    });
    const summaryPreviewEl = h(doc, "span", {
      className: "zgr-summary-preview zgr-mono",
      textContent: previewText,
    });
    const badgeEl = h(doc, "span", { className: "zgr-pill zgr-rule-badge", hidden: "hidden" });

    const summaryText = h(doc, "div", { className: "zgr-summary-main" }, [
      h(doc, "div", { className: "zgr-summary-heading" }, [summaryTitleEl, badgeEl]),
      isExpanded ? null : summaryPreviewEl,
    ]);

    const toggleExpand = () => {
      if (this.#expandedIds.has(rule.id)) {
        this.#expandedIds.delete(rule.id);
      } else {
        this.#expandedIds.add(rule.id);
      }
      this.#renderRules();
      if (this.#testerOpen) {
        this.#evaluateTester();
      }
    };

    summaryText.addEventListener("click", toggleExpand);

    const editBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-xs",
      textContent: isExpanded ? "Done" : "Edit",
    });
    editBtn.addEventListener("click", toggleExpand);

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

    const delBtn = h(doc, "button", {
      type: "button",
      className: "zgr-btn zgr-btn-ghost zgr-btn-icon zgr-btn-danger",
      textContent: "✕",
      title: "Delete rule",
    });
    delBtn.addEventListener("click", () => {
      this.#expandedIds.delete(rule.id);
      this.#rules.splice(index, 1);
      this.#onRulesMutated({ rerender: true, immediate: true });
    });

    const summaryRow = h(doc, "div", { className: "zgr-rule-summary" }, [
      enabledToggle,
      summaryText,
      h(doc, "div", { className: "zgr-rule-actions" }, [editBtn, upBtn, downBtn, delBtn]),
    ]);
    card.append(summaryRow);

    let patternInput = null;
    if (isExpanded) {
      const nameInput = h(doc, "input", {
        type: "text",
        className: "zgr-input",
        value: rule.name,
        placeholder: `Rule #${index + 1} (optional name)`,
      });
      nameInput.addEventListener("input", () => {
        rule.name = nameInput.value;
        summaryTitleEl.textContent = rule.name.trim() || `Rule #${index + 1}`;
        this.#onRulesMutated({ rerender: false, immediate: false });
      });

      patternInput = h(doc, "input", {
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

      const errorEl = h(doc, "div", { className: "zgr-rule-feedback is-error" });

      const syncValidation = () => {
        const compiled = compileRule(rule);
        if (!rule.pattern) {
          card.classList.remove("has-error");
          errorEl.textContent = "";
        } else if (!compiled.ok) {
          card.classList.add("has-error");
          errorEl.textContent = compiled.error;
        } else {
          card.classList.remove("has-error");
          errorEl.textContent = "";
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

      const stopLabel = h(doc, "label", {
        className: "zgr-check-label",
      });
      const stopInput = h(doc, "input", {
        type: "checkbox",
        checked: rule.stopOnMatch,
      });
      stopInput.addEventListener("change", () => {
        rule.stopOnMatch = stopInput.checked;
        this.#onRulesMutated({ rerender: false, immediate: true });
      });
      stopLabel.append(
        stopInput,
        h(doc, "span", { textContent: "Stop running later rules if this matches" })
      );

      const dupBtn = h(doc, "button", {
        type: "button",
        className: "zgr-btn zgr-btn-secondary zgr-btn-xs",
        textContent: "Duplicate",
      });
      dupBtn.addEventListener("click", () => {
        const dupId = createRuleId();
        this.#rules.splice(index + 1, 0, {
          ...rule,
          id: dupId,
          name: rule.name ? `${rule.name} (copy)` : "",
        });
        this.#expandedIds.add(dupId);
        this.#onRulesMutated({ rerender: true, immediate: true });
      });

      const body = h(doc, "div", { className: "zgr-rule-editor" }, [
        h(doc, "label", { className: "zgr-field" }, [
          h(doc, "span", { className: "zgr-field-label", textContent: "Name" }),
          nameInput,
        ]),
        h(doc, "div", { className: "zgr-pattern-row" }, [
          h(doc, "label", { className: "zgr-field zgr-field-grow" }, [
            h(doc, "span", { className: "zgr-field-label", textContent: "If URL matches (Regex)" }),
            patternInput,
          ]),
          h(doc, "label", { className: "zgr-field zgr-field-flags" }, [
            h(doc, "span", { className: "zgr-field-label", textContent: "Flags" }),
            flagsInput,
          ]),
        ]),
        h(doc, "label", { className: "zgr-field" }, [
          h(doc, "span", { className: "zgr-field-label", textContent: "Rewrite to" }),
          replaceInput,
        ]),
        errorEl,
        h(doc, "div", { className: "zgr-rule-footer" }, [stopLabel, dupBtn]),
      ]);

      card.append(body);
      syncValidation();
    } else if (isInvalidInitial) {
      badgeEl.textContent = "Invalid";
      badgeEl.className = "zgr-pill is-error zgr-rule-badge";
      badgeEl.removeAttribute("hidden");
    }

    this.#ruleCardRefs.set(rule.id, { card, badgeEl, patternInput });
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
    this.#hideRemoteBanner();
    if (rerender) {
      this.#renderRules();
    }
    if (this.#testerOpen) {
      if (immediate) {
        this.#evaluateTester();
      } else {
        this.#scheduleTester();
      }
    }
    if (this.#ioOpen && this.#ioTextareaEl) {
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
    }
    this.#scheduleSave(immediate);
  }

  #scheduleTester() {
    if (this.#testerTimer) {
      this.#win.clearTimeout(this.#testerTimer);
    }
    this.#testerTimer = this.#win.setTimeout(() => {
      this.#testerTimer = null;
      if (!this.#destroyed && this.#testerOpen) {
        this.#evaluateTester();
      }
    }, 120);
  }

  #scheduleSave(immediate) {
    if (this.#saveTimer) {
      this.#win.clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    if (this.#statusEl) {
      this.#statusEl.textContent = "Saving…";
      this.#statusEl.classList.remove("is-error");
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
    let failed = false;
    try {
      await this.#store.setRules(this.#rules, this.#instanceId);
    } catch (e) {
      failed = true;
      console.error("Zen Glance Regex Replace: save failed", e);
    } finally {
      if (!this.#destroyed && this.#statusEl) {
        this.#statusEl.classList.remove("is-saving");
        this.#statusEl.classList.toggle("is-error", failed);
        this.#statusEl.textContent = failed ? "Save failed" : "Saved";
      }
    }
  }

  #clearTesterHighlights() {
    for (const refs of this.#ruleCardRefs.values()) {
      refs.card.classList.remove("is-matched");
      if (!refs.card.classList.contains("has-error")) {
        refs.badgeEl.textContent = "";
        refs.badgeEl.setAttribute("hidden", "hidden");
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
            textContent: "Mod disabled (preview only)",
          })
        );
      }
      if (res.error) {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill is-error",
            textContent: `Fallback: ${res.error}`,
          })
        );
      } else if (res.changed) {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill is-match",
            textContent: `Rewritten (${res.matches.length} rule${res.matches.length === 1 ? "" : "s"})`,
          })
        );
      } else {
        this.#testerMetaEl.append(
          h(this.#doc, "span", {
            className: "zgr-pill",
            textContent: "Unchanged",
          })
        );
      }
    }

    const matchedIds = new Set(res.matches.map(m => m.id));
    for (const [id, refs] of this.#ruleCardRefs.entries()) {
      const matched = matchedIds.has(id);
      refs.card.classList.toggle("is-matched", matched);
      if (refs.card.classList.contains("has-error")) {
        continue;
      }
      if (matched) {
        refs.badgeEl.textContent = "Matched";
        refs.badgeEl.className = "zgr-pill is-match zgr-rule-badge";
        refs.badgeEl.removeAttribute("hidden");
      } else {
        refs.badgeEl.textContent = "";
        refs.badgeEl.setAttribute("hidden", "hidden");
      }
    }
  }
}
