/* Zen Glance Regex Replace: shared singleton store for regex rules, L10n, and preferences.
 *
 * Shared across every browser window and about:preferences tab via ChromeUtils.importESModule.
 * Rules are persisted in <profile>/zen-glance-regex.json.
 */

import {
  applyRegexRules,
  compileRules,
  normalizeRules,
} from "./RegexLogic.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
});

const API_VERSION = 1;
const FILE_NAME = "zen-glance-regex.json";
const FILE_VERSION = 1;
const PREF_BRANCH = "zen.glance-regex.";
const CHANGED_TOPIC = "zen-glance-regex-changed";
const L10N_SOURCE = "zen-glance-regex-replace";
const L10N_LOCALES = ["en-US"];
const RESOURCE_URL = new URL("./", import.meta.url).href;

class GlanceRegexStoreImpl {
  /** @type {object[]} */
  rules = [];
  #compiled = [];
  #path = PathUtils.join(PathUtils.profileDir, FILE_NAME);
  #loaded = null;
  #dirty = false;
  #pendingSnapshot = null;
  #queue = Promise.resolve();
  #shuttingDown = false;

  constructor() {
    this.#registerL10n();
    this.#registerShutdownBlocker();
    Services.obs.addObserver(this, "quit-application-granted");
    Services.prefs.addObserver(PREF_BRANCH, this);
  }

  get apiVersion() {
    return API_VERSION;
  }

  get resourceURL() {
    return RESOURCE_URL;
  }

  get changedTopic() {
    return CHANGED_TOPIC;
  }

  get prefBranch() {
    return PREF_BRANCH;
  }

  // --- Preferences -----------------------------------------------------------

  isEnabled() {
    return Services.prefs.getBoolPref(PREF_BRANCH + "enabled", true);
  }

  setEnabled(enabled) {
    Services.prefs.setBoolPref(PREF_BRANCH + "enabled", !!enabled);
  }

  onlyHttp() {
    return Services.prefs.getBoolPref(PREF_BRANCH + "only-http", true);
  }

  setOnlyHttp(onlyHttp) {
    Services.prefs.setBoolPref(PREF_BRANCH + "only-http", !!onlyHttp);
  }

  shouldShowToast() {
    return Services.prefs.getBoolPref(PREF_BRANCH + "show-toast", false);
  }

  setShowToast(showToast) {
    Services.prefs.setBoolPref(PREF_BRANCH + "show-toast", !!showToast);
  }

  // --- Localization ----------------------------------------------------------

  #registerL10n() {
    try {
      const registry = L10nRegistry.getInstance();
      if (registry.hasSource(L10N_SOURCE)) {
        return;
      }
      const index = L10N_LOCALES.map(
        locale => `${RESOURCE_URL}locales/${locale}/zen-glance-regex.ftl`
      );
      const source = new L10nFileSource(
        L10N_SOURCE,
        "app",
        L10N_LOCALES,
        `${RESOURCE_URL}locales/{locale}/`,
        {},
        index
      );
      registry.registerSources([source]);
    } catch (e) {
      console.error("Zen Glance Regex Replace: failed to register L10n source", e);
    }
  }

  // --- Shutdown & Observers --------------------------------------------------

  #registerShutdownBlocker() {
    try {
      lazy.AsyncShutdown?.profileBeforeChange?.addBlocker(
        "ZenGlanceRegexReplace: flush pending rule writes",
        async () => {
          await this.#queue;
          if (this.#dirty) {
            await this.#save(this.#pendingSnapshot ?? this.rules).catch(console.error);
          }
        }
      );
    } catch (e) {
      console.error("Zen Glance Regex Replace: could not register shutdown blocker", e);
    }
  }

  observe(_subject, topic, data) {
    if (topic === "quit-application-granted") {
      this.#shuttingDown = true;
      try {
        Services.obs.removeObserver(this, "quit-application-granted");
      } catch {}
      try {
        Services.prefs.removeObserver(PREF_BRANCH, this);
      } catch {}
      return;
    }
    if (topic === "nsPref:changed" && typeof data === "string" && data.startsWith(PREF_BRANCH)) {
      this.#notify({ reason: "prefs", sourceId: null });
    }
  }

  #notify(payload) {
    try {
      Services.obs.notifyObservers(null, CHANGED_TOPIC, JSON.stringify(payload));
    } catch (e) {
      console.error("Zen Glance Regex Replace: notify failed", e);
    }
  }

  // --- Persistence -----------------------------------------------------------

  async load() {
    if (this.#loaded) {
      return this.#loaded;
    }
    this.#loaded = this.#readFromDisk();
    return this.#loaded;
  }

  async #readFromDisk() {
    try {
      const data = await IOUtils.readJSON(this.#path);
      if (data && Array.isArray(data.rules)) {
        this.rules = normalizeRules(data.rules);
      } else if (Array.isArray(data)) {
        this.rules = normalizeRules(data);
      } else {
        this.rules = [];
      }
    } catch (e) {
      if (!DOMException.isInstance(e) || e.name !== "NotFoundError") {
        console.error("Zen Glance Regex Replace: failed to read rules file, backing up", e);
        const backupPath = `${this.#path}.corrupt-${Date.now()}`;
        try {
          await IOUtils.move(this.#path, backupPath);
          console.warn(`Zen Glance Regex Replace: backed up corrupt file to ${backupPath}`);
        } catch (moveErr) {
          console.error("Zen Glance Regex Replace: failed to back up corrupt file", moveErr);
        }
      }
      this.rules = [];
    }
    this.#compiled = compileRules(this.rules);
    return this.rules;
  }

  async #save(rulesSnapshot) {
    const payload = {
      version: FILE_VERSION,
      rules: rulesSnapshot,
    };
    await IOUtils.writeJSON(this.#path, payload, {
      tmpPath: `${this.#path}.tmp`,
    });
    this.#dirty = false;
    this.#pendingSnapshot = null;
  }

  #enqueueSave(rulesSnapshot) {
    this.#dirty = true;
    this.#pendingSnapshot = rulesSnapshot;
    if (this.#shuttingDown) {
      return Promise.resolve();
    }
    const task = this.#queue
      .catch(() => {})
      .then(() => this.#save(rulesSnapshot));
    this.#queue = task.catch(() => {});
    return task;
  }

  /**
   * Replace the current rule list, recompile, persist, and broadcast to all windows.
   *
   * @param {object[]} nextRules
   * @param {string|null} [sourceId=null] - Origin UI instance ID
   * @returns {Promise<object[]>}
   */
  async setRules(nextRules, sourceId = null) {
    await this.load();
    const normalized = normalizeRules(nextRules);
    this.rules = normalized;
    this.#compiled = compileRules(normalized);
    this.#notify({ reason: "rules", sourceId });
    await this.#enqueueSave(normalized);
    return this.rules;
  }

  /**
   * Evaluate compiled rules against an incoming Glance URL.
   * Synchronous and zero-I/O for instant Glance opening.
   *
   * @param {string} url
   */
  rewriteUrl(url) {
    if (!this.isEnabled()) {
      return {
        url: typeof url === "string" ? url : "",
        originalUrl: typeof url === "string" ? url : "",
        changed: false,
        matches: [],
        error: null,
      };
    }
    return applyRegexRules(url, this.#compiled, {
      onlyHttp: this.onlyHttp(),
    });
  }
}

export const GlanceRegexStore = new GlanceRegexStoreImpl();
