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

const ICONS = {
  plus: "chrome://browser/skin/zen-icons/plus.svg",
  dropdown: "chrome://global/skin/icons/arrow-down-12.svg",
  flask: "chrome://browser/skin/zen-icons/selectable/flask.svg",
  brackets: "chrome://browser/skin/zen-icons/brackets-curly.svg",
  copy: "chrome://browser/skin/zen-icons/edit-copy.svg",
  save: "chrome://browser/skin/zen-icons/save.svg",
  folder: "chrome://browser/skin/zen-icons/folder.svg",
  link: "chrome://browser/skin/zen-icons/link.svg",
  edit: "chrome://browser/skin/zen-icons/edit-theme.svg",
  check: "chrome://browser/skin/zen-icons/check.svg",
  arrowUp: "chrome://browser/skin/zen-icons/arrow-up.svg",
  arrowDown: "chrome://browser/skin/zen-icons/arrow-down.svg",
  trash: "chrome://browser/skin/zen-icons/trash.svg",
  close: "chrome://browser/skin/zen-icons/close.svg",
  sliders: "chrome://browser/skin/zen-icons/sliders.svg",
  help: "chrome://browser/skin/zen-icons/help.svg",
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
  "description",
  "iconSrc",
  "iconPosition",
  "ariaLabel",
  "ariaPressed",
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
  #showGeneralPrefs;
  #getActiveTabUrl;
  #onClose;

  #instanceId = createRuleId();
  #rules = [];
  #expandedIds = new Set();
  #drafts = new Map();
  #newRuleIds = new Set();
  #dirty = false;
  #testUrl = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
  #testerTimer = null;
  #destroyed = false;
  #testerOpen = false;
  #ioOpen = false;
  #guideOpen = false;

  #rootEl = null;
  #statusEl = null;
  #rulesCountEl = null;
  #remoteBannerEl = null;
  #rulesListEl = null;
  #presetPopupEl = null;
  #testerToggleBtn = null;
  #testerDrawerEl = null;
  #testerInputEl = null;
  #testerOutputEl = null;
  #testerMetaEl = null;
  #testerChainEl = null;
  #ioToggleBtn = null;
  #ioDrawerEl = null;
  #ioTextareaEl = null;
  #ioStatusEl = null;
  #ioCountEl = null;
  #guideToggleBtn = null;
  #guideDrawerEl = null;
  #prefInputs = {};
  #ruleCardRefs = new Map();
  #lastTesterResult = null;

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
    this.#updateRuleCount();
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
          if (this.#dirty || hasFocusInside) {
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
    if (this.#dirty) {
      return;
    }
    this.#applyRemoteReload();
  }

  #applyRemoteReload() {
    this.#hideRemoteBanner();
    this.#drafts.clear();
    this.#newRuleIds.clear();
    this.#expandedIds.clear();
    this.#setDirtyStatus(false);
    this.#rules = normalizeRules(this.#store.rules);
    this.#renderRules();
    this.#updateRuleCount();
    if (this.#testerOpen) {
      this.#evaluateTester();
    }
    if (this.#ioOpen && this.#ioTextareaEl) {
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
    }
  }

  #getPreviewRules() {
    return this.#rules.map(r => this.#drafts.get(r.id) || r);
  }

  #setDirtyStatus(dirty) {
    this.#dirty = !!dirty;
    if (this.#statusEl && !this.#statusEl.classList.contains("is-saving")) {
      this.#statusEl.classList.remove("is-error");
      this.#statusEl.classList.toggle("is-dirty", this.#dirty);
      this.#statusEl.textContent = this.#dirty ? "Unsaved" : "Saved";
    }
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
      return true;
    }
    return false;
  }

  #commitAllDrafts() {
    let changed = false;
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
        this.#drafts.delete(rule.id);
        this.#newRuleIds.delete(rule.id);
        this.#expandedIds.delete(rule.id);
        changed = true;
        continue;
      }
      if (draft) {
        this.#rules[i] = { ...draft };
        changed = true;
      }
      this.#drafts.delete(rule.id);
      this.#newRuleIds.delete(rule.id);
    }
    if (this.#drafts.size === 0) {
      this.#setDirtyStatus(false);
    }
    return changed;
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
    this.#setDirtyStatus(this.#drafts.size > 0);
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

  #makeButton({
    type = "default",
    size = "default",
    label,
    iconSrc,
    iconPosition = "start",
    className,
    title,
    ariaLabel,
    ariaPressed,
    ariaExpanded,
    ariaHasPopup,
    disabled = false,
    onClick,
  }) {
    const btn = h(this.#doc, "moz-button", {
      type,
      size,
      label,
      iconSrc,
      iconPosition,
      className,
      title,
      ariaLabel,
      ariaPressed,
      ariaExpanded,
      ariaHasPopup,
      disabled,
    });
    if (onClick) {
      btn.addEventListener("click", onClick);
    }
    return btn;
  }

  #makeIcon(src, className = "zgr-inline-icon") {
    return h(this.#doc, "span", {
      className,
      style: `--zgr-icon: url("${src}")`,
      "aria-hidden": "true",
    });
  }

  #buildShell() {
    this.#container.textContent = "";
    const doc = this.#doc;

    const root = h(doc, "div", { className: "zgr-root" });
    this.#rootEl = root;

    this.#statusEl = h(doc, "span", {
      className: "zgr-status",
      textContent: "Saved",
    });

    if (this.#showGeneralPrefs) {
      const closeBtn = this.#onClose
        ? this.#makeButton({
            type: "icon ghost",
            iconSrc: ICONS.close,
            title: "Close",
            ariaLabel: "Close",
            onClick: () => this.#onClose(),
          })
        : null;

      const header = h(doc, "header", { className: "zgr-header" }, [
        h(doc, "div", { className: "zgr-header-text" }, [
          h(doc, "h2", { className: "zgr-title", textContent: "Zen Glance Regex Replace" }),
          h(doc, "p", {
            className: "zgr-subtitle",
            textContent: "Automatically rewrite matching link URLs right when opening Zen Glance.",
          }),
        ]),
        h(doc, "div", { className: "zgr-header-actions" }, [this.#statusEl, closeBtn]),
      ]);
      root.append(header);

      const prefsCard = h(doc, "section", { className: "zgr-prefs-card" }, [
        this.#makePrefRow(
          "enabled",
          "Enable URL regex rewriting",
          "Apply matching rules when opening links in Zen Glance.",
          () => this.#store.isEnabled(),
          val => this.#store.setEnabled(val)
        ),
        this.#makePrefRow(
          "onlyHttp",
          "Restrict to HTTP / HTTPS",
          "Only match and produce standard web URLs.",
          () => this.#store.onlyHttp(),
          val => this.#store.setOnlyHttp(val)
        ),
        this.#makePrefRow(
          "showToast",
          "Show rewrite toast",
          "Display a brief notification when a Glance URL is rewritten.",
          () => this.#store.shouldShowToast(),
          val => this.#store.setShowToast(val)
        ),
      ]);
      root.append(prefsCard);
    }

    // Remote-change conflict banner (shown if another window saves while editing here)
    const reloadBannerBtn = this.#makeButton({
      type: "default",
      size: "small",
      label: "Reload Rules",
      onClick: () => {
        this.#applyRemoteReload();
      },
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

    const addBtn = this.#makeButton({
      type: "primary",
      label: "Add Rule",
      iconSrc: ICONS.plus,
      onClick: () => this.#addBlankRule(),
    });

    const presetBtn = this.#makeButton({
      className: "zgr-preset-btn",
      type: "default",
      label: "Add Preset",
      iconSrc: ICONS.dropdown,
      iconPosition: "end",
      ariaHasPopup: "menu",
      ariaExpanded: "false",
      title: "Insert a built-in example rule",
    });
    this.#buildPresetMenu(root, presetBtn);

    toolbarLeft.append(addBtn, presetBtn);

    const toolbarRight = h(doc, "div", { className: "zgr-toolbar-group zgr-toolbar-utilities" });
    this.#rulesCountEl = h(doc, "span", { className: "zgr-rules-count" });

    const metaGroup = h(doc, "div", { className: "zgr-toolbar-meta" }, [
      this.#rulesCountEl,
      !this.#showGeneralPrefs ? this.#statusEl : null,
    ]);

    this.#testerToggleBtn = this.#makeButton({
      className: "zgr-drawer-toggle",
      type: "default",
      label: "Test URL",
      iconSrc: ICONS.flask,
      ariaPressed: "false",
      onClick: () => this.#toggleTesterDrawer(),
    });

    this.#ioToggleBtn = this.#makeButton({
      className: "zgr-drawer-toggle",
      type: "default",
      label: "Import / Export",
      iconSrc: ICONS.brackets,
      ariaPressed: "false",
      onClick: () => this.#toggleIoDrawer(),
    });

    this.#guideToggleBtn = this.#makeButton({
      className: "zgr-drawer-toggle",
      type: "ghost",
      label: "Guide",
      iconSrc: ICONS.help,
      ariaPressed: "false",
      title: "How to write Glance regex rules and examples",
      onClick: () => this.#toggleGuideDrawer(),
    });

    toolbarRight.append(metaGroup, this.#testerToggleBtn, this.#ioToggleBtn, this.#guideToggleBtn);
    toolbar.append(toolbarLeft, toolbarRight);
    root.append(toolbar);

    // Collapsible URL Tester Drawer
    this.#testerDrawerEl = this.#buildTesterDrawer();
    root.append(this.#testerDrawerEl);

    // Collapsible Import / Export Drawer
    this.#ioDrawerEl = this.#buildIoDrawer();
    root.append(this.#ioDrawerEl);

    // Collapsible Quick Guide Drawer
    this.#guideDrawerEl = this.#buildGuideDrawer();
    root.append(this.#guideDrawerEl);

    // Rules list (primary focus)
    this.#rulesListEl = h(doc, "div", { className: "zgr-rules-list" });
    root.append(this.#rulesListEl);

    this.#container.append(root);
  }

  #buildPresetMenu(root, anchorBtn) {
    const doc = this.#doc;
    if (typeof doc.createXULElement !== "function") {
      anchorBtn.addEventListener("click", () => this.#addPresetRule(RULE_PRESETS[0]?.id));
      return;
    }

    const popup = doc.createXULElement("menupopup");
    popup.className = "zgr-preset-popup in-menulist";

    for (const preset of RULE_PRESETS) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", preset.name);
      item.setAttribute("tooltiptext", `${preset.pattern}  →  ${preset.replacement}`);
      item.addEventListener("command", () => this.#addPresetRule(preset.id));
      popup.append(item);
    }

    popup.append(doc.createXULElement("menuseparator"));
    const addAllItem = doc.createXULElement("menuitem");
    addAllItem.setAttribute("label", "Add All Presets");
    addAllItem.addEventListener("command", () => this.#addAllMissingPresets());
    popup.append(addAllItem);

    popup.addEventListener("popupshown", () => {
      anchorBtn.ariaExpanded = "true";
      anchorBtn.classList.add("is-open");
    });
    popup.addEventListener("popuphidden", () => {
      anchorBtn.ariaExpanded = "false";
      anchorBtn.classList.remove("is-open");
    });

    let wasOpenOnMouseDown = false;
    anchorBtn.addEventListener("mousedown", event => {
      if (event.button === 0) {
        wasOpenOnMouseDown = popup.state === "open" || popup.state === "showing";
      }
    });
    anchorBtn.addEventListener("click", () => {
      if (wasOpenOnMouseDown) {
        wasOpenOnMouseDown = false;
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

  #addPresetRule(presetId) {
    const rule = createRuleFromPreset(presetId);
    if (!rule || this.#rules.length >= MAX_RULES) {
      return;
    }
    this.#commitAllDrafts();
    this.#rules.push(rule);
    this.#saveRules({ rerender: true });
  }

  #addAllMissingPresets() {
    this.#commitAllDrafts();
    const existingKeys = new Set(this.#rules.map(r => `${r.pattern}\0${r.replacement}`));
    let added = 0;
    for (const preset of RULE_PRESETS) {
      if (this.#rules.length >= MAX_RULES) {
        break;
      }
      const key = `${preset.pattern}\0${preset.replacement}`;
      if (existingKeys.has(key)) {
        continue;
      }
      const rule = createRuleFromPreset(preset.id);
      if (rule) {
        this.#rules.push(rule);
        existingKeys.add(key);
        added++;
      }
    }
    if (added > 0) {
      this.#saveRules({ rerender: true });
    }
  }

  #buildTesterDrawer() {
    const doc = this.#doc;
    const tester = h(doc, "section", {
      className: "zgr-card zgr-drawer zgr-tester",
      hidden: "hidden",
    });

    const testerHead = h(doc, "div", { className: "zgr-section-head" }, [
      h(doc, "div", { className: "zgr-section-title-group" }, [
        this.#makeIcon(ICONS.flask),
        h(doc, "span", { className: "zgr-section-title", textContent: "Live URL Tester" }),
      ]),
      this.#getActiveTabUrl
        ? this.#makeButton({
            type: "ghost",
            size: "small",
            label: "Use Active Tab",
            iconSrc: ICONS.link,
            onClick: () => {
              const active = this.#safeGetActiveTabUrl();
              if (active) {
                this.#testUrl = active;
                this.#testerInputEl.value = active;
                this.#evaluateTester();
              }
            },
          })
        : null,
    ]);

    this.#testerInputEl = h(doc, "input", {
      type: "text",
      className: "zgr-input zgr-mono",
      value: this.#testUrl,
      placeholder: "Paste any URL to preview how active rules rewrite it…",
      spellcheck: "false",
    });
    this.#testerInputEl.addEventListener("input", () => {
      this.#testUrl = this.#testerInputEl.value;
      this.#scheduleTester();
    });

    const resultHeader = h(doc, "div", { className: "zgr-section-head" }, [
      h(doc, "span", { className: "zgr-section-subtitle", textContent: "Rewritten Result" }),
      (this.#testerMetaEl = h(doc, "div", { className: "zgr-tester-meta" })),
    ]);

    const testerOutRow = h(doc, "div", { className: "zgr-tester-output-row" });
    this.#testerOutputEl = h(doc, "div", { className: "zgr-tester-output zgr-mono" });
    const copyResultBtn = this.#makeButton({
      type: "ghost",
      size: "small",
      label: "Copy",
      iconSrc: ICONS.copy,
      onClick: () => {
        const text = this.#testerOutputEl?.textContent || "";
        if (text) {
          this.#copyText(text);
          copyResultBtn.label = "Copied";
          copyResultBtn.iconSrc = ICONS.check;
          this.#win.setTimeout(() => {
            if (!this.#destroyed) {
              copyResultBtn.label = "Copy";
              copyResultBtn.iconSrc = ICONS.copy;
            }
          }, 1200);
        }
      },
    });
    testerOutRow.append(this.#testerOutputEl, copyResultBtn);

    this.#testerChainEl = h(doc, "div", { className: "zgr-tester-chain", hidden: "hidden" });

    tester.append(testerHead, this.#testerInputEl, resultHeader, testerOutRow, this.#testerChainEl);
    return tester;
  }

  #toggleTesterDrawer() {
    this.#testerOpen = !this.#testerOpen;
    if (this.#testerToggleBtn) {
      this.#testerToggleBtn.classList.toggle("is-active", this.#testerOpen);
      this.#testerToggleBtn.ariaPressed = this.#testerOpen ? "true" : "false";
    }
    if (this.#testerOpen) {
      this.#testerDrawerEl.removeAttribute("hidden");
      this.#evaluateTester();
      this.#testerInputEl?.focus();
    } else {
      this.#testerDrawerEl.setAttribute("hidden", "hidden");
      this.#lastTesterResult = null;
      this.#clearTesterHighlights();
    }
  }

  #makePrefRow(key, labelText, descText, getter, setter) {
    const doc = this.#doc;
    const toggle = h(doc, "moz-toggle", {
      pressed: getter(),
      ariaLabel: labelText,
    });
    toggle.addEventListener("toggle", () => {
      setter(toggle.pressed);
      if (this.#testerOpen) {
        this.#evaluateTester();
      }
    });
    this.#prefInputs[key] = { toggle, getter };

    return h(doc, "div", { className: "zgr-pref-row" }, [
      h(doc, "div", { className: "zgr-pref-copy" }, [
        h(doc, "span", { className: "zgr-pref-label", textContent: labelText }),
        h(doc, "span", { className: "zgr-pref-desc", textContent: descText }),
      ]),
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

  #buildIoDrawer() {
    const doc = this.#doc;
    const drawer = h(doc, "section", {
      className: "zgr-card zgr-drawer zgr-io-drawer",
      hidden: "hidden",
    });

    this.#ioTextareaEl = h(doc, "textarea", {
      className: "zgr-textarea zgr-mono",
      rows: "6",
      placeholder: 'Paste exported JSON rules here (either { "rules": [...] } or [...])',
      spellcheck: "false",
    });

    this.#ioStatusEl = h(doc, "div", { className: "zgr-io-status" });
    this.#ioCountEl = h(doc, "span", { className: "zgr-pill" });

    const copyJsonBtn = this.#makeButton({
      type: "default",
      size: "small",
      label: "Copy JSON",
      iconSrc: ICONS.copy,
      onClick: () => {
        const json = exportRulesJson(this.#rules);
        this.#ioTextareaEl.value = json;
        this.#copyText(json);
        this.#setIoStatus("Copied rules JSON to clipboard.", false);
      },
    });

    const downloadBtn = this.#makeButton({
      type: "default",
      size: "small",
      label: "Save .json…",
      iconSrc: ICONS.save,
      onClick: () => void this.#saveJsonFile(),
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
        this.#setIoStatus(`Loaded "${file.name}". Choose Append or Replace All to apply.`, false);
      } catch (e) {
        this.#setIoStatus(e?.message || "Failed to read file.", true);
      }
    });

    const loadFileBtn = this.#makeButton({
      type: "default",
      size: "small",
      label: "Load .json…",
      iconSrc: ICONS.folder,
      onClick: () => fileInput.click(),
    });

    const appendBtn = this.#makeButton({
      type: "default",
      size: "small",
      label: "Append",
      onClick: () => this.#applyImport(false),
    });

    const replaceBtn = this.#makeButton({
      type: "primary",
      size: "small",
      label: "Replace All",
      onClick: () => this.#applyImport(true),
    });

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
        h(doc, "div", { className: "zgr-section-title-group" }, [
          this.#makeIcon(ICONS.brackets),
          h(doc, "span", { className: "zgr-section-title", textContent: "Import / Export JSON" }),
        ]),
        this.#ioCountEl,
      ]),
      this.#ioTextareaEl,
      actions,
      this.#ioStatusEl
    );
    return drawer;
  }

  #toggleGuideDrawer(forceOpen = null) {
    this.#guideOpen = typeof forceOpen === "boolean" ? forceOpen : !this.#guideOpen;
    if (this.#guideToggleBtn) {
      this.#guideToggleBtn.classList.toggle("is-active", this.#guideOpen);
      this.#guideToggleBtn.ariaPressed = this.#guideOpen ? "true" : "false";
    }
    if (this.#guideOpen) {
      this.#guideDrawerEl.removeAttribute("hidden");
    } else {
      this.#guideDrawerEl.setAttribute("hidden", "hidden");
    }
  }

  #buildGuideDrawer() {
    const doc = this.#doc;
    const drawer = h(doc, "section", {
      className: "zgr-card zgr-drawer zgr-guide-drawer",
      hidden: "hidden",
    });

    const guideExamples = [
      {
        title: "Clean Amazon product links",
        before: "https://www.amazon.com/Some-Product/dp/B08N5WRWNW/ref=sr_1_1",
        after: "https://www.amazon.com/dp/B08N5WRWNW",
        pattern: "^https?://(?:www\\.)?amazon\\.com/(?:[^/]+/)?dp/([A-Z0-9]{10})(?:[/?#].*)?$",
        replacement: "https://www.amazon.com/dp/$1",
        flags: "i",
      },
      {
        title: "GitHub file page → raw content",
        before: "https://github.com/user/repo/blob/main/README.md",
        after: "https://raw.githubusercontent.com/user/repo/main/README.md",
        pattern: "^https?://github\\.com/([^/]+/[^/]+)/blob/(.+)$",
        replacement: "https://raw.githubusercontent.com/$1/$2",
        flags: "i",
      },
      {
        title: "Google Docs → clean Preview view",
        before: "https://docs.google.com/document/d/abc123/edit?usp=sharing",
        after: "https://docs.google.com/document/d/abc123/preview",
        pattern: "^(https://docs\\.google\\.com/(?:document|spreadsheets|presentation)/d/[^/]+)/(?:edit|view)(?:[?#].*)?$",
        replacement: "$1/preview",
        flags: "i",
      },
    ];

    const cheatItems = [
      ["^https?://", "Match http:// or https:// at the start of the URL."],
      ["\\.", "Escape dots in domain names (example\\.com)."],
      ["(.*)  →  $1", "Parentheses capture text; $1, $2 reuse it in Rewrite to."],
      ["Flags: i / g", "i ignores upper/lower case; g replaces every match in the URL."],
      ["Stop after match", "On: stop once matched. Off (Chain): pass rewritten URL to next rule."],
    ];

    drawer.append(
      h(doc, "div", { className: "zgr-section-head" }, [
        h(doc, "div", { className: "zgr-section-title-group" }, [
          this.#makeIcon(ICONS.help),
          h(doc, "span", { className: "zgr-section-title", textContent: "Quick Guide & Examples" }),
        ]),
        this.#makeButton({
          type: "ghost",
          size: "small",
          label: "Close",
          onClick: () => this.#toggleGuideDrawer(false),
        }),
      ]),
      h(doc, "ol", { className: "zgr-guide-steps" }, [
        h(doc, "li", {
          textContent: "Click Add Rule (or pick a Preset) and enter a regex pattern in 1. Match URL.",
        }),
        h(doc, "li", {
          textContent: "Enter the target URL in 2. Rewrite to (use $1, $2 for captured parts), then click Done to save.",
        }),
        h(doc, "li", {
          textContent: "Open any matching link in Zen Glance (e.g. Alt+Click or Open Link in Glance) — rules run once on open, top to bottom.",
        }),
      ]),
      h(doc, "div", { className: "zgr-guide-grid" },
        cheatItems.map(([token, desc]) =>
          h(doc, "div", { className: "zgr-guide-cheat" }, [
            h(doc, "code", { className: "zgr-mono zgr-guide-token", textContent: token }),
            h(doc, "span", { className: "zgr-guide-desc", textContent: desc }),
          ])
        )
      ),
      h(doc, "div", { className: "zgr-guide-examples" },
        guideExamples.map(ex =>
          h(doc, "div", { className: "zgr-guide-example" }, [
            h(doc, "div", { className: "zgr-section-head" }, [
              h(doc, "strong", { className: "zgr-guide-ex-title", textContent: ex.title }),
              this.#makeButton({
                type: "default",
                size: "small",
                label: "Add Rule",
                iconSrc: ICONS.plus,
                onClick: () => {
                  if (this.#rules.length >= MAX_RULES) {
                    return;
                  }
                  this.#commitAllDrafts();
                  this.#rules.push({
                    id: createRuleId(),
                    name: ex.title,
                    pattern: ex.pattern,
                    replacement: ex.replacement,
                    flags: ex.flags,
                    enabled: true,
                    stopOnMatch: true,
                  });
                  this.#saveRules({ rerender: true });
                },
              }),
            ]),
            h(doc, "div", { className: "zgr-guide-ex-urls zgr-mono" }, [
              h(doc, "span", { textContent: `${ex.before}  →  ${ex.after}` }),
            ]),
            h(doc, "div", { className: "zgr-guide-ex-code zgr-mono" }, [
              h(doc, "span", { textContent: `Regex: ${ex.pattern}` }),
              h(doc, "span", { textContent: `Rewrite: ${ex.replacement}` }),
            ]),
          ])
        )
      )
    );

    return drawer;
  }

  #toggleIoDrawer() {
    this.#ioOpen = !this.#ioOpen;
    if (this.#ioToggleBtn) {
      this.#ioToggleBtn.classList.toggle("is-active", this.#ioOpen);
      this.#ioToggleBtn.ariaPressed = this.#ioOpen ? "true" : "false";
    }
    if (this.#ioOpen) {
      this.#ioDrawerEl.removeAttribute("hidden");
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
      this.#updateRuleCount();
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
    this.#drafts.clear();
    this.#newRuleIds.clear();
    this.#expandedIds.clear();
    if (replaceAll) {
      this.#rules = res.rules;
      this.#saveRules({ rerender: true });
      this.#setIoStatus(`Replaced with ${res.rules.length} rule(s).`, false);
      return;
    }

    const prevCount = this.#rules.length;
    const merged = normalizeRules([...this.#rules, ...res.rules]);
    const addedCount = Math.max(0, merged.length - prevCount);
    const droppedCount = res.rules.length - addedCount;
    this.#rules = merged;
    this.#saveRules({ rerender: true });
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
    this.#setDirtyStatus(true);
    this.#updateRuleCount();
    this.#renderRules();
    const refs = this.#ruleCardRefs.get(id);
    refs?.patternInput?.focus();
  }

  #updateRuleCount() {
    const total = this.#rules.length;
    const enabledCount = this.#rules.filter(r => r.enabled).length;
    if (this.#rulesCountEl) {
      this.#rulesCountEl.textContent =
        total === 0
          ? "No rules"
          : enabledCount === total
            ? `${total} rule${total === 1 ? "" : "s"}`
            : `${enabledCount}/${total} active`;
    }
    if (this.#ioCountEl) {
      this.#ioCountEl.textContent = `${total} / ${MAX_RULES} rules`;
    }
  }

  #renderRules() {
    const doc = this.#doc;
    this.#rulesListEl.textContent = "";
    this.#ruleCardRefs.clear();

    if (this.#rules.length === 0) {
      const empty = h(doc, "div", { className: "zgr-empty" }, [
        this.#makeIcon(ICONS.sliders, "zgr-inline-icon zgr-empty-icon"),
        h(doc, "div", { className: "zgr-empty-copy" }, [
          h(doc, "p", {
            className: "zgr-empty-title",
            textContent: "No regex rules configured",
          }),
          h(doc, "p", {
            className: "zgr-empty-desc",
            textContent:
              "Create a custom pattern or insert a built-in preset to automatically rewrite links when opening Zen Glance.",
          }),
        ]),
        h(doc, "div", { className: "zgr-empty-actions" }, [
          this.#makeButton({
            type: "primary",
            label: "Add Blank Rule",
            iconSrc: ICONS.plus,
            onClick: () => this.#addBlankRule(),
          }),
          this.#makeButton({
            type: "default",
            label: "How it works",
            iconSrc: ICONS.help,
            onClick: () => this.#toggleGuideDrawer(true),
          }),
          this.#makeButton({
            type: "default",
            label: "YouTube Embed Preset",
            onClick: () => this.#addPresetRule("youtube-embed"),
          }),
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

  #formatSummaryPreview(rule) {
    if (!rule.pattern) {
      return "Empty pattern — click Edit to configure";
    }
    return `${rule.pattern}  →  ${rule.replacement || "(empty)"}`;
  }

  #buildRuleCard(rule, index) {
    const doc = this.#doc;
    const isExpanded = this.#expandedIds.has(rule.id);
    if (isExpanded && !this.#drafts.has(rule.id)) {
      this.#openDraft(rule);
    }
    const activeRule = isExpanded ? this.#drafts.get(rule.id) : rule;
    const compiledInitial = compileRule(activeRule);
    const isInvalidInitial = activeRule.pattern.length > 0 && !compiledInitial.ok;

    const card = h(doc, "div", {
      className: `zgr-rule-card${activeRule.enabled ? "" : " is-disabled"}${isExpanded ? " is-expanded" : ""}`,
    });

    const enabledToggle = h(doc, "moz-toggle", {
      className: "zgr-rule-enable",
      pressed: activeRule.enabled,
      ariaLabel: `Enable ${activeRule.name.trim() || `Rule #${index + 1}`}`,
      title: "Enable or disable this rule",
    });
    enabledToggle.addEventListener("toggle", () => {
      activeRule.enabled = enabledToggle.pressed;
      rule.enabled = activeRule.enabled;
      card.classList.toggle("is-disabled", !activeRule.enabled);
      this.#updateRuleCount();
      if (!isExpanded) {
        this.#saveRules({ rerender: false });
      } else {
        this.#setDirtyStatus(true);
        if (this.#testerOpen) {
          this.#evaluateTester();
        }
      }
    });

    const titleText = activeRule.name.trim() || `Rule #${index + 1}`;
    const indexPill = h(doc, "span", {
      className: "zgr-rule-index",
      textContent: `#${index + 1}`,
    });
    const summaryTitleEl = h(doc, "span", {
      className: "zgr-summary-title",
      textContent: titleText,
    });
    const chainBadgeEl = h(doc, "span", {
      className: "zgr-pill zgr-chain-badge",
      textContent: "Chain",
      title: "Continues to subsequent rules after matching",
      hidden: activeRule.stopOnMatch ? "hidden" : null,
    });
    const badgeEl = h(doc, "span", { className: "zgr-pill zgr-rule-badge", hidden: "hidden" });

    const summaryPreviewEl = h(doc, "span", {
      className: "zgr-summary-preview zgr-mono",
      textContent: this.#formatSummaryPreview(activeRule),
    });

    const summaryText = h(
      doc,
      "div",
      {
        className: "zgr-summary-main",
        role: "button",
        tabindex: "0",
        "aria-expanded": isExpanded ? "true" : "false",
      },
      [
        h(doc, "div", { className: "zgr-summary-heading" }, [
          indexPill,
          summaryTitleEl,
          chainBadgeEl,
          badgeEl,
        ]),
        isExpanded ? null : summaryPreviewEl,
      ]
    );

    const toggleExpand = () => {
      if (this.#expandedIds.has(rule.id)) {
        this.#commitDraft(rule.id);
        this.#saveRules({ rerender: true });
      } else {
        this.#openDraft(rule);
        this.#renderRules();
        if (this.#testerOpen) {
          this.#evaluateTester();
        }
      }
    };

    summaryText.addEventListener("click", toggleExpand);
    summaryText.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleExpand();
      }
    });

    const editBtn = this.#makeButton({
      type: isExpanded ? "primary" : "ghost",
      size: "small",
      label: isExpanded ? "Done" : "Edit",
      iconSrc: isExpanded ? ICONS.check : ICONS.edit,
      onClick: toggleExpand,
    });

    const upBtn = this.#makeButton({
      type: "icon ghost",
      size: "small",
      iconSrc: ICONS.arrowUp,
      title: "Move rule up",
      ariaLabel: "Move rule up",
      disabled: index === 0,
      onClick: () => this.#moveRule(index, -1, "up"),
    });

    const downBtn = this.#makeButton({
      type: "icon ghost",
      size: "small",
      iconSrc: ICONS.arrowDown,
      title: "Move rule down",
      ariaLabel: "Move rule down",
      disabled: index === this.#rules.length - 1,
      onClick: () => this.#moveRule(index, 1, "down"),
    });

    const delBtn = this.#makeButton({
      type: "icon ghost",
      size: "small",
      className: "zgr-btn-danger",
      iconSrc: ICONS.trash,
      title: "Delete rule",
      ariaLabel: "Delete rule",
      onClick: () => {
        const wasNewOnly = this.#newRuleIds.has(rule.id) && this.#drafts.size <= 1;
        this.#drafts.delete(rule.id);
        this.#newRuleIds.delete(rule.id);
        this.#expandedIds.delete(rule.id);
        this.#rules.splice(index, 1);
        if (wasNewOnly && !this.#dirty) {
          this.#updateRuleCount();
          this.#renderRules();
          return;
        }
        this.#commitAllDrafts();
        this.#saveRules({ rerender: true });
      },
    });

    const summaryRow = h(doc, "div", { className: "zgr-rule-summary" }, [
      enabledToggle,
      summaryText,
      h(doc, "div", { className: "zgr-rule-actions" }, [upBtn, downBtn, editBtn, delBtn]),
    ]);
    card.append(summaryRow);

    let patternInput = null;
    let feedbackEl = null;
    if (isExpanded) {
      const nameInput = h(doc, "input", {
        type: "text",
        className: "zgr-input",
        value: activeRule.name,
        placeholder: `Rule #${index + 1} (optional name)`,
      });
      nameInput.addEventListener("input", () => {
        activeRule.name = nameInput.value;
        summaryTitleEl.textContent = activeRule.name.trim() || `Rule #${index + 1}`;
        this.#onDraftInput();
      });

      patternInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono",
        value: activeRule.pattern,
        placeholder: "^https?://example\\.com/(.*)$",
        spellcheck: "false",
      });

      const flagsInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono zgr-flags-input",
        value: activeRule.flags,
        placeholder: "i",
        maxlength: "6",
        spellcheck: "false",
        title: "Allowed flags: i, g, m, s, u",
      });

      const replaceInput = h(doc, "input", {
        type: "text",
        className: "zgr-input zgr-mono",
        value: activeRule.replacement,
        placeholder: "https://target.example/$1",
        spellcheck: "false",
      });

      feedbackEl = h(doc, "div", { className: "zgr-rule-feedback" });

      const syncValidation = () => {
        const compiled = compileRule(activeRule);
        if (!activeRule.pattern) {
          card.classList.remove("has-error");
          feedbackEl.className = "zgr-rule-feedback";
          feedbackEl.textContent = "Supports $1, $<name>, $&, and $$ replacement tokens.";
        } else if (!compiled.ok) {
          card.classList.add("has-error");
          feedbackEl.className = "zgr-rule-feedback is-error";
          feedbackEl.textContent = compiled.error;
        } else {
          card.classList.remove("has-error");
          this.#updateExpandedRuleFeedback(activeRule, feedbackEl);
        }
      };

      patternInput.addEventListener("input", () => {
        activeRule.pattern = patternInput.value;
        summaryPreviewEl.textContent = this.#formatSummaryPreview(activeRule);
        syncValidation();
        this.#onDraftInput();
      });

      flagsInput.addEventListener("input", () => {
        activeRule.flags = sanitizeFlags(flagsInput.value);
        syncValidation();
        this.#onDraftInput();
      });
      flagsInput.addEventListener("blur", () => {
        flagsInput.value = activeRule.flags;
      });

      replaceInput.addEventListener("input", () => {
        activeRule.replacement = replaceInput.value;
        summaryPreviewEl.textContent = this.#formatSummaryPreview(activeRule);
        syncValidation();
        this.#onDraftInput();
      });

      const stopToggle = h(doc, "moz-toggle", {
        pressed: activeRule.stopOnMatch,
        ariaLabel: "Stop running later rules if this matches",
      });
      stopToggle.addEventListener("toggle", () => {
        activeRule.stopOnMatch = stopToggle.pressed;
        chainBadgeEl.toggleAttribute("hidden", activeRule.stopOnMatch);
        this.#onDraftInput({ immediateTester: true });
      });

      const stopControl = h(doc, "div", { className: "zgr-stop-control" }, [
        stopToggle,
        h(doc, "div", { className: "zgr-stop-copy" }, [
          h(doc, "span", { className: "zgr-stop-label", textContent: "Stop after match" }),
          h(doc, "span", {
            className: "zgr-stop-hint",
            textContent: "Skip later rules when matched",
          }),
        ]),
      ]);

      const cancelBtn = this.#makeButton({
        type: "ghost",
        size: "small",
        label: "Cancel",
        onClick: () => {
          this.#discardDraft(rule.id);
          this.#updateRuleCount();
          this.#renderRules();
          if (this.#testerOpen) {
            this.#evaluateTester();
          }
        },
      });

      const dupBtn = this.#makeButton({
        type: "ghost",
        size: "small",
        label: "Duplicate",
        iconSrc: ICONS.copy,
        onClick: () => {
          if (this.#rules.length >= MAX_RULES) {
            return;
          }
          this.#commitAllDrafts();
          const source = this.#rules[index] || activeRule;
          const dupId = createRuleId();
          const dup = {
            ...source,
            id: dupId,
            name: source.name ? `${source.name} (copy)` : "",
          };
          this.#rules.splice(index + 1, 0, dup);
          this.#openDraft(dup);
          this.#saveRules({ rerender: true });
        },
      });

      const body = h(doc, "div", { className: "zgr-rule-editor" }, [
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
          stopControl,
          h(doc, "div", { className: "zgr-rule-footer-actions" }, [dupBtn, cancelBtn]),
        ]),
      ]);

      card.append(body);
      syncValidation();
    } else if (isInvalidInitial) {
      card.classList.add("has-error");
      badgeEl.textContent = "Invalid";
      badgeEl.className = "zgr-pill is-error zgr-rule-badge";
      badgeEl.removeAttribute("hidden");
    }

    this.#ruleCardRefs.set(rule.id, {
      rule: activeRule,
      card,
      badgeEl,
      patternInput,
      feedbackEl,
      upBtn,
      downBtn,
    });
    return card;
  }

  #updateExpandedRuleFeedback(rule, feedbackEl) {
    if (!feedbackEl || !rule.pattern) {
      return;
    }
    const compiled = compileRule(rule);
    if (!compiled.ok) {
      feedbackEl.className = "zgr-rule-feedback is-error";
      feedbackEl.textContent = compiled.error;
      return;
    }
    if (!this.#testerOpen || !this.#lastTesterResult) {
      feedbackEl.className = "zgr-rule-feedback";
      feedbackEl.textContent = "Supports $1, $<name>, $&, and $$ replacement tokens.";
      return;
    }
    const matched = this.#lastTesterResult.matches.find(m => m.id === rule.id);
    if (matched) {
      feedbackEl.className = "zgr-rule-feedback is-match";
      feedbackEl.textContent = matched.changed
        ? `Matches test URL → ${matched.after}`
        : "Matches test URL (URL unchanged)";
      return;
    }
    compiled.regex.lastIndex = 0;
    const directHit = compiled.regex.test(this.#testUrl);
    if (directHit) {
      feedbackEl.className = "zgr-rule-feedback is-muted";
      feedbackEl.textContent = !rule.enabled
        ? "Matches test URL (rule currently disabled)"
        : "Matches test URL directly, but skipped by an earlier Stop rule";
    } else {
      feedbackEl.className = "zgr-rule-feedback is-muted";
      feedbackEl.textContent = "Does not match current test URL.";
    }
  }

  #moveRule(index, delta, direction) {
    const target = index + delta;
    if (target < 0 || target >= this.#rules.length) {
      return;
    }
    this.#commitAllDrafts();
    const [item] = this.#rules.splice(index, 1);
    this.#rules.splice(target, 0, item);
    this.#saveRules({ rerender: true });
    const refs = this.#ruleCardRefs.get(item.id);
    const focusTarget =
      direction === "up"
        ? target > 0
          ? refs?.upBtn
          : refs?.downBtn
        : target < this.#rules.length - 1
          ? refs?.downBtn
          : refs?.upBtn;
    focusTarget?.focus?.();
  }

  #onDraftInput({ immediateTester = false } = {}) {
    this.#hideRemoteBanner();
    this.#setDirtyStatus(true);
    if (this.#testerOpen) {
      if (immediateTester) {
        this.#evaluateTester();
      } else {
        this.#scheduleTester();
      }
    }
  }

  #saveRules({ rerender }) {
    this.#hideRemoteBanner();
    this.#setDirtyStatus(false);
    this.#updateRuleCount();
    if (rerender) {
      this.#renderRules();
    }
    if (this.#testerOpen) {
      this.#evaluateTester();
    }
    if (this.#ioOpen && this.#ioTextareaEl) {
      this.#ioTextareaEl.value = exportRulesJson(this.#rules);
    }
    if (this.#statusEl) {
      this.#statusEl.textContent = "Saving…";
      this.#statusEl.classList.remove("is-error", "is-dirty");
      this.#statusEl.classList.add("is-saving");
    }
    void this.#flushSave();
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
        if (failed) {
          this.#statusEl.textContent = "Save failed";
        } else {
          this.#statusEl.classList.toggle("is-dirty", this.#dirty);
          this.#statusEl.textContent = this.#dirty ? "Unsaved" : "Saved";
        }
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
      if (refs.feedbackEl && !refs.card.classList.contains("has-error")) {
        refs.feedbackEl.className = "zgr-rule-feedback";
        refs.feedbackEl.textContent = "Supports $1, $<name>, $&, and $$ replacement tokens.";
      }
    }
  }

  #evaluateTester() {
    const onlyHttp = this.#store.onlyHttp();
    const res = applyRegexRules(this.#testUrl, this.#getPreviewRules(), { onlyHttp });
    this.#lastTesterResult = res;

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

    if (this.#testerChainEl) {
      this.#testerChainEl.textContent = "";
      if (res.matches.length > 0) {
        const names = res.matches
          .map((m, idx) => `${idx + 1}. ${m.name?.trim() || "Untitled Rule"}`)
          .join("  →  ");
        this.#testerChainEl.append(
          h(this.#doc, "span", {
            className: "zgr-tester-chain-label",
            textContent: `Matched: ${names}`,
          })
        );
        this.#testerChainEl.removeAttribute("hidden");
      } else {
        this.#testerChainEl.setAttribute("hidden", "hidden");
      }
    }

    const matchedIds = new Set(res.matches.map(m => m.id));
    for (const [id, refs] of this.#ruleCardRefs.entries()) {
      const matched = matchedIds.has(id);
      refs.card.classList.toggle("is-matched", matched);
      if (refs.feedbackEl && !refs.card.classList.contains("has-error")) {
        this.#updateExpandedRuleFeedback(refs.rule, refs.feedbackEl);
      }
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
