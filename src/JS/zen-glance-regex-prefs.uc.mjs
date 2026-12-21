// ==UserScript==
// @name           Zen Glance Regex Replace (Settings UI)
// @description    Mounts the Glance Regex Rule Manager inside Sine's mod settings dialog.
// @version        0.1.0
// @include        about:preferences*
// @include        about:settings*
// ==/UserScript==

const BASE_RES = import.meta.url.startsWith("chrome://sine/")
  ? new URL("../resources/zen-glance-regex-replace/", import.meta.url).href
  : "chrome://userchrome/content/zen-glance-regex-replace/";

const EXPECTED_API_VERSION = 1;

const { GlanceRegexStore } = ChromeUtils.importESModule(
  `${BASE_RES}GlanceRegexStore.sys.mjs`
);
const { RuleManagerUI } = ChromeUtils.importESModule(
  `${BASE_RES}RuleManagerUI.mjs`
);

const PATH_PARTS = new URL(import.meta.url).pathname.split("/").filter(Boolean);
const MOD_ID =
  PATH_PARTS[0] === "content" && PATH_PARTS[1]
    ? PATH_PARTS[1]
    : "zen-glance-regex-replace";

const MOUNT_ID = "zen-glance-regex-prefs-mount";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const cleanups = [];
let itemCleanups = [];
let tornDown = false;
let mountedUi = null;

function onCleanup(fn) {
  if (typeof fn === "function") {
    cleanups.push(fn);
  }
}

function cleanupAttachedItem() {
  try {
    mountedUi?.destroy?.();
  } catch {}
  mountedUi = null;
  while (itemCleanups.length) {
    const fn = itemCleanups.pop();
    try {
      fn();
    } catch {}
  }
}

function teardown() {
  if (tornDown) {
    return;
  }
  tornDown = true;

  cleanupAttachedItem();
  document.getElementById(MOUNT_ID)?.remove();

  while (cleanups.length) {
    const fn = cleanups.pop();
    try {
      fn();
    } catch (e) {
      console.error("Zen Glance Regex Replace (Prefs): cleanup failed", e);
    }
  }
  if (window.gZenGlanceRegexPrefs?.teardown === teardown) {
    delete window.gZenGlanceRegexPrefs;
  }
}

function loadStyles() {
  const cssHref = `${GlanceRegexStore.resourceURL}zen-glance-regex.css`;
  if (window.windowUtils?.loadSheet) {
    const uri = Services.io.newURI(cssHref);
    try {
      window.windowUtils.removeSheet(uri, window.windowUtils.AUTHOR_SHEET);
    } catch {}
    window.windowUtils.loadSheet(uri, window.windowUtils.AUTHOR_SHEET);
    onCleanup(() => {
      try {
        window.windowUtils.removeSheet(uri, window.windowUtils.AUTHOR_SHEET);
      } catch {}
    });
    return;
  }
  document.getElementById("zen-glance-regex-prefs-style")?.remove();
  const link = document.createElementNS(HTML_NS, "link");
  link.id = "zen-glance-regex-prefs-style";
  link.rel = "stylesheet";
  link.href = cssHref;
  (document.head || document.documentElement).append(link);
  onCleanup(() => link.remove());
}

async function attachToModItem(item) {
  if (tornDown || !item) {
    return;
  }
  cleanupAttachedItem();

  const content = item.querySelector(".sineItemPreferenceDialogContent");
  if (!content) {
    return;
  }

  let mount = content.querySelector(`#${MOUNT_ID}`);
  if (!mount) {
    mount = document.createElementNS(HTML_NS, "div");
    mount.id = MOUNT_ID;
    content.append(mount);
  }

  mountedUi = new RuleManagerUI({
    document,
    window,
    store: GlanceRegexStore,
    container: mount,
    showGeneralPrefs: false,
  });
  await mountedUi.mount();

  if (tornDown || !item.isConnected) {
    return;
  }

  // Keep our custom editor at the bottom even if Sine appends preferences.json
  // controls asynchronously when the mod is toggled from disabled -> enabled.
  const ensureAtEnd = () => {
    if (!tornDown && mount.parentNode === content && content.lastElementChild !== mount) {
      content.append(mount);
    }
  };
  ensureAtEnd();

  const contentObserver = new MutationObserver(() => ensureAtEnd());
  contentObserver.observe(content, { childList: true });
  itemCleanups.push(() => contentObserver.disconnect());

  const dialog = item.querySelector("dialog.sineItemPreferenceDialog");
  if (dialog) {
    const onClose = () => mountedUi?.flushPendingSave?.();
    dialog.addEventListener("close", onClose);
    itemCleanups.push(() => dialog.removeEventListener("close", onClose));
  }

  const configureBtn = item.querySelector(".sineItemConfigureButton");
  if (configureBtn) {
    const onOpen = () => {
      ensureAtEnd();
      mountedUi?.reloadFromStore?.();
    };
    configureBtn.addEventListener("click", onOpen);
    itemCleanups.push(() => configureBtn.removeEventListener("click", onOpen));
  }
}

function observeSineMods() {
  if (GlanceRegexStore.apiVersion !== EXPECTED_API_VERSION) {
    console.warn(
      `Zen Glance Regex Replace: module API mismatch (got ${GlanceRegexStore.apiVersion}, expected ${EXPECTED_API_VERSION}). Restart Zen Browser to finish updating.`
    );
  }

  let activeItem = null;
  let modsListObserver = null;

  const checkModsList = listEl => {
    if (tornDown || !listEl) {
      return;
    }
    const item = listEl.querySelector(`.sineItem[mod-id="${MOD_ID}"]`);
    if (item && item !== activeItem) {
      activeItem = item;
      attachToModItem(item).catch(console.error);
    }
  };

  const watchList = listEl => {
    checkModsList(listEl);
    if (modsListObserver) {
      modsListObserver.disconnect();
    }
    modsListObserver = new MutationObserver(() => checkModsList(listEl));
    modsListObserver.observe(listEl, { childList: true });
    onCleanup(() => modsListObserver?.disconnect());
  };

  const existingList = document.getElementById("sineModsList");
  if (existingList) {
    watchList(existingList);
    return;
  }

  const bootObserver = new MutationObserver(() => {
    const found = document.getElementById("sineModsList");
    if (found) {
      bootObserver.disconnect();
      watchList(found);
    }
  });
  bootObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  onCleanup(() => bootObserver.disconnect());
}

try {
  window.gZenGlanceRegexPrefs?.teardown?.();
} catch {}

window.gZenGlanceRegexPrefs = { teardown };
window.addUnloadListener?.(teardown);
window.addEventListener("unload", teardown, { once: true });

loadStyles();
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", observeSineMods, { once: true });
} else {
  observeSineMods();
}
