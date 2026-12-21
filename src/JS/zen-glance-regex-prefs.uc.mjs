// ==UserScript==
// @name           Zen Glance Regex Replace (Settings Launcher)
// @description    Adds an "Open Rule Manager" button inside Sine's mod settings dialog.
// @version        0.1.0
// @include        about:preferences*
// @include        about:settings*
// ==/UserScript==

const PATH_PARTS = new URL(import.meta.url).pathname.split("/").filter(Boolean);
const MOD_ID =
  PATH_PARTS[0] === "content" && PATH_PARTS[1]
    ? PATH_PARTS[1]
    : "zen-glance-regex-replace";

const LAUNCH_BTN_ID = "zen-glance-regex-open-manager";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const cleanups = [];
let tornDown = false;

function onCleanup(fn) {
  if (typeof fn === "function") {
    cleanups.push(fn);
  }
}

function teardown() {
  if (tornDown) {
    return;
  }
  tornDown = true;
  document.getElementById(LAUNCH_BTN_ID)?.remove();
  while (cleanups.length) {
    const fn = cleanups.pop();
    try {
      fn();
    } catch {}
  }
  if (window.gZenGlanceRegexPrefs?.teardown === teardown) {
    delete window.gZenGlanceRegexPrefs;
  }
}

function getBrowserWindow() {
  return (
    window.browsingContext?.topChromeWindow ||
    window.docShell?.chromeEventHandler?.ownerGlobal ||
    Services.wm.getMostRecentWindow("navigator:browser")
  );
}

function attachButton(item) {
  if (tornDown || !item) {
    return;
  }
  const content = item.querySelector(".sineItemPreferenceDialogContent");
  if (!content) {
    return;
  }

  let wrap = document.getElementById(LAUNCH_BTN_ID);
  if (!wrap) {
    wrap = document.createElementNS(HTML_NS, "div");
    wrap.id = LAUNCH_BTN_ID;
    wrap.style.cssText =
      "display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:12px;padding-top:12px;border-top:1px solid rgba(128,128,128,0.25);";

    const hint = document.createElementNS(HTML_NS, "span");
    hint.textContent = "Edit, reorder, and test URL rewrite rules (also available in @actions).";
    hint.style.cssText = "font-size:12px;opacity:0.75;";

    const btn = document.createElementNS(HTML_NS, "moz-button");
    btn.type = "primary";
    btn.label = "Manage Regex Rules…";
    btn.addEventListener("click", () => {
      item.querySelector("dialog.sineItemPreferenceDialog")?.close?.();
      const chromeWin = getBrowserWindow();
      chromeWin?.gZenGlanceRegex?.openManager?.().catch(console.error);
    });

    wrap.append(hint, btn);
    content.append(wrap);
  }

  const ensureAtEnd = () => {
    if (!tornDown && wrap.parentNode === content && content.lastElementChild !== wrap) {
      content.append(wrap);
    }
  };
  const contentObserver = new MutationObserver(ensureAtEnd);
  contentObserver.observe(content, { childList: true });
  onCleanup(() => contentObserver.disconnect());
}

function observeSineMods() {
  let activeItem = null;
  let listObserver = null;

  const check = listEl => {
    if (tornDown || !listEl) {
      return;
    }
    const item = listEl.querySelector(`.sineItem[mod-id="${MOD_ID}"]`);
    if (item && item !== activeItem) {
      activeItem = item;
      attachButton(item);
    }
  };

  const watchList = listEl => {
    check(listEl);
    listObserver?.disconnect();
    listObserver = new MutationObserver(() => check(listEl));
    listObserver.observe(listEl, { childList: true });
    onCleanup(() => listObserver?.disconnect());
  };

  const existing = document.getElementById("sineModsList");
  if (existing) {
    watchList(existing);
    return;
  }

  const boot = new MutationObserver(() => {
    const found = document.getElementById("sineModsList");
    if (found) {
      boot.disconnect();
      watchList(found);
    }
  });
  boot.observe(document.documentElement, { childList: true, subtree: true });
  onCleanup(() => boot.disconnect());
}

try {
  window.gZenGlanceRegexPrefs?.teardown?.();
} catch {}

window.gZenGlanceRegexPrefs = { teardown };
window.addUnloadListener?.(teardown);
window.addEventListener("unload", teardown, { once: true });

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", observeSineMods, { once: true });
} else {
  observeSineMods();
}
