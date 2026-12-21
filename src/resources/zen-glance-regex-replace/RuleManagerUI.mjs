/* Clean, self-contained Rule Manager UI for the browser modal dialog. */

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

const ICONS = {
  plus: "chrome://browser/skin/zen-icons/plus.svg",
  dropdown: "chrome://global/skin/icons/arrow-down-12.svg",
  edit: "chrome://browser/skin/zen-icons/edit-theme.svg",
  check: "chrome://browser/skin/zen-icons/check.svg",
  arrowUp: "chrome://browser/skin/zen-icons/arrow-up.svg",
  arrowDown: "chrome://browser/skin/zen-icons/arrow-down.svg",
  trash: "chrome://browser/skin/zen-icons/trash.svg",
  close: "chrome://browser/skin/zen-icons/close.svg",
  save: "chrome://browser/skin/zen-icons/save.svg",
  folder: "chrome://browser/skin/zen-icons/folder.svg",
  link: "chrome://browser/skin/zen-icons/link.svg",
};

const PROP_KEYS = new Set([
  "className",
  "textContent",
  "checked",
  "pressed",
  "value",
  "disabled",
  "title",
  "label",
  "iconSrc",
  "iconPosition",
  "ariaLabel",
  "ariaExpanded",
  "ariaHasPopup",
]);

function h(doc, tag, attrs = {}, children = []) {
  const el = doc.createElementNS(HTML_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null || val === false) {
      continue;
    }
    if (PROP_KEYS.has(key)) {
      if (key === "pressed") {
        el.pressed = !!val;
        el.toggleAttribute("pressed", !!val);
      } else if (key === "checked" || key === "disabled") {
        el[key] = !!val;
      } else {
        el[key] = key === "value" ? String(val) : val;
      }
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
  #getActiveTabUrl;
  #onClose;

  #instanceId = createRuleId();
  #rules = [];
  #expandedIds = new Set();
  #drafts = new Map();
  #newRuleIds = new Set();
  #dirty = false;
  #testUrl = "https://www.reddit.com/r/zen_browser";
  #testerTimer = null;
  #destroyed = false;

  #rootEl = null;
  #statusEl = null;
  #rulesListEl = null;
  #presetPopupEl = null;
  #testerInputEl = null;
  #testerResultEl = null;
  #testerStatusEl = null;
  #prefInputs = {};
  #ruleCardRefs = new Map();
  #observer = null;

  constructor({ document, window, store, container, getActiveTabUrl = null, onClose = null }) {
    this.#doc = document;
    this.#win = window;
    this.#store = store;
    this.#container = container;
    this.#getActiveTabUrl = getActiveTabUrl;
    this.#onClose = onClose;
  }

  async mount() {
    await this.#store.load();
    if (this.#destroyed) {
      return;
    }
    this.#rules = normalizeRules(this.#store.rules);
    const activeUrl = this.#safeActiveUrl();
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
        let payload = { reason: data, sourceId: null };
        if (typeof data === "string" && data.startsWith("{")) {
          try {
            payload = JSON.parse(data);
          } catch {}
        }
        if (payload.reason === "prefs") {
          this.#syncPrefInputs();
          this.#evaluateTester();
        } else if (payload.reason === "rules" && payload.sourceId !== this.#instanceId && !this.#dirty) {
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
    if (this.#dirty || this.#newRuleIds.size > 0) {
      this.#commitAllDrafts();
      void this.#flushSave();
    }
    if (this.#observer) {
      try {
        Services.obs.removeObserver(this.#observer, this.#store.changedTopic);
      } catch {}
      this.#observer = null;
    }
    try {
      this.#presetPopupEl?.hidePopup?.();
    } catch {}
    this.#presetPopupEl = null;
    this.#drafts.clear();
    this.#newRuleIds.clear();
    this.#ruleCardRefs.clear();
    this.#rootEl?.remove();
    this.#rootEl = null;
  }

  flushPendingSave() {
    if (this.#destroyed) {
      return;
    }
    if (this.#dirty || this.#newRuleIds.size > 0) {
      this.#commitAllDrafts();
      this.#renderRules();
      void this.#flushSave();
    }
  }

  reloadFromStore() {
    if (this.#destroyed) {
      return;
    }
    this.#syncPrefInputs();
    if (!this.#dirty) {
      this.#applyRemoteReload();
    }
  }

  #applyRemoteReload() {
    this.#drafts.clear();
    this.#newRuleIds.clear();
    this.#expandedIds.clear();
    this.#setStatus("Saved");
    this.#rules = normalizeRules(this.#store.rules);
    this.#renderRules();
    this.#evaluateTester();
  }

  #safeActiveUrl() {
    try {
      const url = this.#getActiveTabUrl?.();
      if (typeof url === "string" && /^https?:\/\//i.test(url)) {
        return url;
      }
    } catch {}
    return null;
  }

  #makeBtn({ type = "default", size = "default", label, iconSrc, iconPosition = "start", className, title, ariaLabel, ariaExpanded, ariaHasPopup, disabled = false, onClick }) {
    const btn = h(this.#doc, "moz-button", {
      type,
      size,
      label,
      iconSrc,
      iconPosition,
      className,
      title,
      ariaLabel,
      ariaExpanded,
      ariaHasPopup,
      disabled,
    });
    if (onClick) {
      btn.addEventListener("click", onClick);
    }
    return btn;
  }

  #buildShell() {
    this.#container.textContent = "";
    const doc = this.#doc;

    const root = h(doc, "div", { className: "zgr-root" });
    this.#rootEl = root;

    this.#statusEl = h(doc, "span", { className: "zgr-status", textContent: "Saved" });
    const closeBtn = this.#onClose
      ? this.#makeBtn({
          type: "icon ghost",
          iconSrc: ICONS.close,
          title: "Close",
          ariaLabel: "Close",
          onClick: () => this.#onClose(),
        })
      : null;

    root.append(
      h(doc, "header", { className: "zgr-header" }, [
        h(doc, "div", { className: "zgr-header-text" }, [
          h(doc, "h2", { className: "zgr-title", textContent: "Glance Regex Rules" }),
          h(doc, "p", {
            className: "zgr-subtitle",
            textContent: "Rewrite matching link URLs when opening Zen Glance.",
          }),
        ]),
        h(doc, "div", { className: "zgr-header-actions" }, [this.#statusEl, closeBtn]),
      ])
    );

    root.append(
      h(doc, "div", { className: "zgr-prefs-strip" }, [
        this.#makePrefToggle("enabled", "Enabled", () => this.#store.isEnabled(), v => this.#store.setEnabled(v)),
        this.#makePrefToggle("onlyHttp", "HTTP/HTTPS only", () => this.#store.onlyHttp(), v => this.#store.setOnlyHttp(v)),
        this.#makePrefToggle("showToast", "Show toast", () => this.#store.shouldShowToast(), v => this.#store.setShowToast(v)),
      ])
    );

    // Toolbar
    const presetBtn = this.#makeBtn({
      type: "default",
      label: "Add Preset",
      iconSrc: ICONS.dropdown,
      iconPosition: "end",
      ariaHasPopup: "menu",
      ariaExpanded: "false",
    });
    this.#buildPresetMenu(root, presetBtn);

    const fileInput = h(doc, "input", {
      type: "file",
      accept: ".json,application/json",
      hidden: "hidden",
    });
    fileInput.addEventListener("change", () => void this.#handleImportFile(fileInput));

    root.append(
      h(doc, "div", { className: "zgr-toolbar" }, [
        h(doc, "div", { className: "zgr-toolbar-group" }, [
          this.#makeBtn({
            type: "primary",
            label: "Add Rule",
            iconSrc: ICONS.plus,
            onClick: () => this.#addBlankRule(),
          }),
          presetBtn,
        ]),
        h(doc, "div", { className: "zgr-toolbar-group" }, [
          fileInput,
          this.#makeBtn({
            type: "ghost",
            size: "small",
            label: "Import",
            iconSrc: ICONS.folder,
            onClick: () => fileInput.click(),
          }),
          this.#makeBtn({
            type: "ghost",
            size: "small",
            label: "Export",
            iconSrc: ICONS.save,
            onClick: () => void this.#exportJsonFile(),
          }),
        ]),
      ])
    );

    // Live Tester Bar
    this.#testerInputEl = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono",
      value: this.#testUrl,
      placeholder: "Paste a URL to test your rules…",
      spellcheck: "false",
    });
    this.#testerInputEl.addEventListener("input", () => {
      this.#testUrl = this.#testerInputEl.value;
      if (this.#testerTimer) {
        this.#win.clearTimeout(this.#testerTimer);
      }
      this.#testerTimer = this.#win.setTimeout(() => {
        this.#testerTimer = null;
        if (!this.#destroyed) {
          this.#evaluateTester();
        }
      }, 120);
    });

    this.#testerResultEl = h(doc, "div", { className: "zgr-tester-result zgr-mono" });
    this.#testerStatusEl = h(doc, "span", { className: "zgr-pill" });

    root.append(
      h(doc, "section", { className: "zgr-tester" }, [
        h(doc, "div", { className: "zgr-tester-head" }, [
          h(doc, "span", { className: "zgr-field-label", textContent: "Test URL" }),
          this.#getActiveTabUrl
            ? this.#makeBtn({
                type: "ghost",
                size: "small",
                label: "Active Tab",
                iconSrc: ICONS.link,
                onClick: () => {
                  const active = this.#safeActiveUrl();
                  if (active) {
                    this.#testUrl = active;
                    this.#testerInputEl.value = active;
                    this.#evaluateTester();
                  }
                },
              })
            : null,
        ]),
        this.#testerInputEl,
        h(doc, "div", { className: "zgr-tester-out" }, [
          this.#testerStatusEl,
          this.#testerResultEl,
        ]),
      ])
    );

    this.#rulesListEl = h(doc, "div", { className: "zgr-rules-list" });
    root.append(this.#rulesListEl);
    this.#container.append(root);
  }

  #makePrefToggle(key, labelText, getter, setter) {
    const toggle = h(this.#doc, "moz-toggle", {
      pressed: getter(),
      ariaLabel: labelText,
    });
    toggle.addEventListener("toggle", () => {
      setter(toggle.pressed);
      this.#evaluateTester();
    });
    this.#prefInputs[key] = { toggle, getter };
    return h(this.#doc, "div", { className: "zgr-pref-item" }, [
      h(this.#doc, "span", { textContent: labelText }),
      toggle,
    ]);
  }

  #syncPrefInputs() {
    for (const { toggle, getter } of Object.values(this.#prefInputs)) {
      const pressed = !!getter();
      toggle.pressed = pressed;
      toggle.toggleAttribute("pressed", pressed);
    }
  }

  #buildPresetMenu(root, anchorBtn) {
    const doc = this.#doc;
    if (typeof doc.createXULElement !== "function") {
      anchorBtn.addEventListener("click", () => this.#addPresetRule(RULE_PRESETS[0]?.id));
      return;
    }

    const popup = doc.createXULElement("menupopup");
    popup.className = "in-menulist";
    for (const preset of RULE_PRESETS) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", preset.name);
      item.setAttribute("tooltiptext", `${preset.pattern}  →  ${preset.replacement}`);
      item.addEventListener("command", () => this.#addPresetRule(preset.id));
      popup.append(item);
    }

    popup.addEventListener("popupshown", () => {
      anchorBtn.ariaExpanded = "true";
    });
    popup.addEventListener("popuphidden", () => {
      anchorBtn.ariaExpanded = "false";
    });

    let wasOpen = false;
    anchorBtn.addEventListener("mousedown", e => {
      if (e.button === 0) {
        wasOpen = popup.state === "open" || popup.state === "showing";
      }
    });
    anchorBtn.addEventListener("click", () => {
      if (wasOpen) {
        wasOpen = false;
        return;
      }
      if (popup.state === "open" || popup.state === "showing") {
        popup.hidePopup();
      } else {
        popup.openPopup(anchorBtn, "after_start", 0, 4, false, false);
      }
    });

    this.#presetPopupEl = popup;
    root.append(popup);
  }

  #setStatus(state) {
    this.#dirty = state === "dirty";
    if (!this.#statusEl) {
      return;
    }
    this.#statusEl.classList.toggle("is-dirty", state === "dirty");
    this.#statusEl.classList.toggle("is-error", state === "error");
    this.#statusEl.textContent =
      state === "dirty"
        ? "Unsaved"
        : state === "saving"
          ? "Saving…"
          : state === "error"
            ? "Save failed"
            : "Saved";
  }

  #openDraft(rule) {
    if (!this.#drafts.has(rule.id)) {
      this.#drafts.set(rule.id, { ...rule });
    }
    this.#expandedIds.add(rule.id);
  }

  #commitDraft(ruleId) {
    const draft = this.#drafts.get(ruleId);
    const idx = this.#rules.findIndex(r => r.id === ruleId);
    this.#drafts.delete(ruleId);
    this.#newRuleIds.delete(ruleId);
    this.#expandedIds.delete(ruleId);
    if (draft && idx !== -1) {
      this.#rules[idx] = { ...draft };
    }
  }

  #commitAllDrafts() {
    for (let i = this.#rules.length - 1; i >= 0; i--) {
      const rule = this.#rules[i];
      const draft = this.#drafts.get(rule.id);
      if (
        this.#newRuleIds.has(rule.id) &&
        draft &&
        !draft.pattern.trim() &&
        !draft.replacement.trim() &&
        !draft.name.trim()
      ) {
        this.#rules.splice(i, 1);
      } else if (draft) {
        this.#rules[i] = { ...draft };
      }
      this.#drafts.delete(rule.id);
      this.#newRuleIds.delete(rule.id);
    }
    this.#dirty = false;
  }

  #discardDraft(ruleId) {
    this.#drafts.delete(ruleId);
    this.#expandedIds.delete(ruleId);
    if (this.#newRuleIds.has(ruleId)) {
      this.#newRuleIds.delete(ruleId);
      const idx = this.#rules.findIndex(r => r.id === ruleId);
      if (idx !== -1) {
        this.#rules.splice(idx, 1);
      }
    }
    this.#setStatus(this.#drafts.size > 0 ? "dirty" : "saved");
  }

  #addBlankRule() {
    if (this.#rules.length >= MAX_RULES) {
      return;
    }
    const id = createRuleId();
    const blank = {
      id,
      name: "",
      pattern: "",
      replacement: "",
      flags: "i",
      enabled: true,
      stopOnMatch: true,
    };
    this.#rules.push(blank);
    this.#newRuleIds.add(id);
    this.#openDraft(blank);
    this.#setStatus("dirty");
    this.#renderRules();
    this.#ruleCardRefs.get(id)?.patternInput?.focus();
  }

  #addPresetRule(presetId) {
    const rule = createRuleFromPreset(presetId);
    if (!rule || this.#rules.length >= MAX_RULES) {
      return;
    }
    this.#commitAllDrafts();
    this.#rules.push(rule);
    this.#saveRules({ rerender: true });
  }

  async #handleImportFile(fileInput) {
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) {
      return;
    }
    try {
      const res = importRulesJson(await file.text());
      if (!res.ok) {
        this.#setStatus("error");
        return;
      }
      this.#commitAllDrafts();
      this.#expandedIds.clear();
      this.#rules = normalizeRules([...this.#rules, ...res.rules]);
      this.#saveRules({ rerender: true });
    } catch (e) {
      console.error("Zen Glance Regex Replace: import failed", e);
      this.#setStatus("error");
    }
  }

  async #exportJsonFile() {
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
      }
    } catch (e) {
      console.error("Zen Glance Regex Replace: export failed", e);
    }
  }

  #renderRules() {
    const doc = this.#doc;
    this.#rulesListEl.textContent = "";
    this.#ruleCardRefs.clear();

    if (this.#rules.length === 0) {
      this.#rulesListEl.append(
        h(doc, "div", { className: "zgr-empty" }, [
          h(doc, "p", {
            className: "zgr-empty-title",
            textContent: "No rules yet",
          }),
          h(doc, "p", {
            className: "zgr-empty-desc",
            textContent:
              "Add a rule or pick a preset. Example: ^https?://reddit\\.com(/.*)$ → https://old.reddit.com$1",
          }),
          h(doc, "div", { className: "zgr-empty-actions" }, [
            this.#makeBtn({
              type: "primary",
              label: "Add Rule",
              iconSrc: ICONS.plus,
              onClick: () => this.#addBlankRule(),
            }),
            this.#makeBtn({
              type: "default",
              label: "Add Google Docs Preset",
              onClick: () => this.#addPresetRule("gdocs-preview"),
            }),
          ]),
        ])
      );
      return;
    }

    this.#rules.forEach((rule, index) => {
      this.#rulesListEl.append(this.#buildRuleCard(rule, index));
    });
  }

  #buildRuleCard(rule, index) {
    const doc = this.#doc;
    const isExpanded = this.#expandedIds.has(rule.id);
    if (isExpanded && !this.#drafts.has(rule.id)) {
      this.#openDraft(rule);
    }
    const active = isExpanded ? this.#drafts.get(rule.id) : rule;
    const compiled = compileRule(active);
    const isInvalid = active.pattern.length > 0 && !compiled.ok;

    const card = h(doc, "div", {
      className: `zgr-rule-card${active.enabled ? "" : " is-disabled"}${isExpanded ? " is-expanded" : ""}${isInvalid ? " has-error" : ""}`,
    });

    const toggle = h(doc, "moz-toggle", {
      pressed: active.enabled,
      ariaLabel: `Enable ${active.name.trim() || `Rule #${index + 1}`}`,
    });
    toggle.addEventListener("toggle", () => {
      active.enabled = toggle.pressed;
      rule.enabled = active.enabled;
      card.classList.toggle("is-disabled", !active.enabled);
      if (isExpanded) {
        this.#setStatus("dirty");
        this.#evaluateTester();
      } else {
        this.#saveRules({ rerender: false });
      }
    });

    const titleEl = h(doc, "span", {
      className: "zgr-summary-title",
      textContent: active.name.trim() || `Rule #${index + 1}`,
    });
    const badgeEl = h(doc, "span", { className: "zgr-pill", hidden: "hidden" });
    if (isInvalid) {
      badgeEl.textContent = "Invalid";
      badgeEl.className = "zgr-pill is-error";
      badgeEl.removeAttribute("hidden");
    }

    const previewEl = isExpanded
      ? null
      : h(doc, "span", {
          className: "zgr-summary-preview zgr-mono",
          textContent: active.pattern
            ? `${active.pattern}  →  ${active.replacement || "(empty)"}`
            : "Empty pattern — click Edit",
        });

    const summaryMain = h(
      doc,
      "div",
      { className: "zgr-summary-main", role: "button", tabindex: "0" },
      [
        h(doc, "div", { className: "zgr-summary-heading" }, [
          h(doc, "span", { className: "zgr-rule-index", textContent: `#${index + 1}` }),
          titleEl,
          badgeEl,
        ]),
        previewEl,
      ]
    );

    const toggleExpand = () => {
      if (isExpanded) {
        this.#commitDraft(rule.id);
        this.#saveRules({ rerender: true });
      } else {
        this.#openDraft(rule);
        this.#renderRules();
        this.#evaluateTester();
      }
    };
    summaryMain.addEventListener("click", toggleExpand);
    summaryMain.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggleExpand();
      }
    });

    const actions = h(doc, "div", { className: "zgr-rule-actions" }, [
      this.#makeBtn({
        type: "icon ghost",
        size: "small",
        iconSrc: ICONS.arrowUp,
        title: "Move up",
        ariaLabel: "Move up",
        disabled: index === 0,
        onClick: () => this.#moveRule(index, -1),
      }),
      this.#makeBtn({
        type: "icon ghost",
        size: "small",
        iconSrc: ICONS.arrowDown,
        title: "Move down",
        ariaLabel: "Move down",
        disabled: index === this.#rules.length - 1,
        onClick: () => this.#moveRule(index, 1),
      }),
      this.#makeBtn({
        type: isExpanded ? "primary" : "ghost",
        size: "small",
        label: isExpanded ? "Done" : "Edit",
        iconSrc: isExpanded ? ICONS.check : ICONS.edit,
        onClick: toggleExpand,
      }),
      this.#makeBtn({
        type: "icon ghost",
        size: "small",
        className: "zgr-btn-danger",
        iconSrc: ICONS.trash,
        title: "Delete rule",
        ariaLabel: "Delete rule",
        onClick: () => {
          this.#drafts.delete(rule.id);
          this.#newRuleIds.delete(rule.id);
          this.#expandedIds.delete(rule.id);
          this.#rules.splice(index, 1);
          this.#commitAllDrafts();
          this.#saveRules({ rerender: true });
        },
      }),
    ]);

    card.append(h(doc, "div", { className: "zgr-rule-summary" }, [toggle, summaryMain, actions]));

    let patternInput = null;
    if (isExpanded) {
      const nameInput = h(doc, "input", {
        type: "text",
        className: "zgr-input",
        value: active.name,
        placeholder: `Rule #${index + 1} (optional name)`,
      });
      nameInput.addEventListener("input", () => {
        active.name = nameInput.value;
        titleEl.textContent = active.name.trim() || `Rule #${index + 1}`;
        this.#onDraftEdit();
      });

      patternInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono",
        value: active.pattern,
        placeholder: "^https?://example\\.com/(.*)$",
        spellcheck: "false",
      });
      const flagsInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono zgr-flags-input",
        value: active.flags,
        placeholder: "i",
        maxlength: "6",
        spellcheck: "false",
        title: "Flags: i (ignore case), g (global)",
      });
      const replaceInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono",
        value: active.replacement,
        placeholder: "https://target.example/$1",
        spellcheck: "false",
      });
      const feedbackEl = h(doc, "div", { className: "zgr-rule-feedback" });

      const syncValidation = () => {
        const check = compileRule(active);
        if (!active.pattern) {
          card.classList.remove("has-error");
          feedbackEl.className = "zgr-rule-feedback";
          feedbackEl.textContent = "Use (...) to capture groups and $1, $2 in Rewrite to.";
        } else if (!check.ok) {
          card.classList.add("has-error");
          feedbackEl.className = "zgr-rule-feedback is-error";
          feedbackEl.textContent = check.error;
        } else {
          card.classList.remove("has-error");
          feedbackEl.className = "zgr-rule-feedback";
          feedbackEl.textContent = "Use (...) to capture groups and $1, $2 in Rewrite to.";
        }
      };

      patternInput.addEventListener("input", () => {
        active.pattern = patternInput.value;
        syncValidation();
        this.#onDraftEdit();
      });
      flagsInput.addEventListener("input", () => {
        active.flags = sanitizeFlags(flagsInput.value);
        syncValidation();
        this.#onDraftEdit();
      });
      flagsInput.addEventListener("blur", () => {
        flagsInput.value = active.flags;
      });
      replaceInput.addEventListener("input", () => {
        active.replacement = replaceInput.value;
        this.#onDraftEdit();
      });

      const stopToggle = h(doc, "moz-toggle", {
        pressed: active.stopOnMatch,
        ariaLabel: "Stop after match",
      });
      stopToggle.addEventListener("toggle", () => {
        active.stopOnMatch = stopToggle.pressed;
        this.#onDraftEdit(true);
      });

      card.append(
        h(doc, "div", { className: "zgr-rule-editor" }, [
          h(doc, "label", { className: "zgr-field" }, [
            h(doc, "span", { className: "zgr-field-label", textContent: "Name" }),
            nameInput,
          ]),
          h(doc, "div", { className: "zgr-pattern-row" }, [
            h(doc, "label", { className: "zgr-field zgr-field-grow" }, [
              h(doc, "span", { className: "zgr-field-label", textContent: "1. Match URL (Regex)" }),
              patternInput,
            ]),
            h(doc, "label", { className: "zgr-field zgr-field-flags" }, [
              h(doc, "span", { className: "zgr-field-label", textContent: "Flags" }),
              flagsInput,
            ]),
          ]),
          h(doc, "label", { className: "zgr-field" }, [
            h(doc, "span", { className: "zgr-field-label", textContent: "2. Rewrite to" }),
            replaceInput,
          ]),
          feedbackEl,
          h(doc, "div", { className: "zgr-rule-footer" }, [
            h(doc, "div", { className: "zgr-pref-item" }, [
              stopToggle,
              h(doc, "span", { textContent: "Stop after match" }),
            ]),
            this.#makeBtn({
              type: "ghost",
              size: "small",
              label: "Cancel",
              onClick: () => {
                this.#discardDraft(rule.id);
                this.#renderRules();
                this.#evaluateTester();
              },
            }),
          ]),
        ])
      );
      syncValidation();
    }

    this.#ruleCardRefs.set(rule.id, { card, badgeEl, patternInput });
    return card;
  }

  #moveRule(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= this.#rules.length) {
      return;
    }
    this.#commitAllDrafts();
    const [item] = this.#rules.splice(index, 1);
    this.#rules.splice(target, 0, item);
    this.#saveRules({ rerender: true });
  }

  #onDraftEdit(immediate = false) {
    this.#setStatus("dirty");
    if (immediate) {
      this.#evaluateTester();
      return;
    }
    if (this.#testerTimer) {
      this.#win.clearTimeout(this.#testerTimer);
    }
    this.#testerTimer = this.#win.setTimeout(() => {
      this.#testerTimer = null;
      if (!this.#destroyed) {
        this.#evaluateTester();
      }
    }, 120);
  }

  #saveRules({ rerender }) {
    this.#setStatus("saving");
    if (rerender) {
      this.#renderRules();
    }
    this.#evaluateTester();
    void this.#flushSave();
  }

  async #flushSave() {
    try {
      await this.#store.setRules(this.#rules, this.#instanceId);
      if (!this.#destroyed) {
        this.#setStatus(this.#dirty ? "dirty" : "saved");
      }
    } catch (e) {
      console.error("Zen Glance Regex Replace: save failed", e);
      if (!this.#destroyed) {
        this.#setStatus("error");
      }
    }
  }

  #evaluateTester() {
    const previewRules = this.#rules.map(r => this.#drafts.get(r.id) || r);
    const res = applyRegexRules(this.#testUrl, previewRules, {
      onlyHttp: this.#store.onlyHttp(),
    });

    this.#testerResultEl.textContent = res.url || "(empty)";
    this.#testerResultEl.classList.toggle("is-changed", res.changed);
    this.#testerResultEl.classList.toggle("is-error", !!res.error);

    if (res.error) {
      this.#testerStatusEl.className = "zgr-pill is-error";
      this.#testerStatusEl.textContent = `Fallback: ${res.error}`;
    } else if (res.changed) {
      this.#testerStatusEl.className = "zgr-pill is-match";
      this.#testerStatusEl.textContent = "Rewritten";
    } else {
      this.#testerStatusEl.className = "zgr-pill";
      this.#testerStatusEl.textContent = "No match";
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
        refs.badgeEl.className = "zgr-pill is-match";
        refs.badgeEl.removeAttribute("hidden");
      } else {
        refs.badgeEl.textContent = "";
        refs.badgeEl.setAttribute("hidden", "hidden");
      }
    }
  }
}
