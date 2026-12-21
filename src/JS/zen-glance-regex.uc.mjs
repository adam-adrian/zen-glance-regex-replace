// ==UserScript==
// @name           Zen Glance Regex Replace
// @description    Automatically rewrite link URLs using regex rules when opening Zen Glance.
// @version        0.1.0
// @include        main
// ==/UserScript==

const BASE_RES = import.meta.url.startsWith("chrome://sine/")
  ? new URL("../resources/zen-glance-regex-replace/", import.meta.url).href
  : "chrome://userchrome/content/zen-glance-regex-replace/";

const { GlanceRegexStore } = ChromeUtils.importESModule(
  `${BASE_RES}GlanceRegexStore.sys.mjs`
);
const { RuleManagerUI } = ChromeUtils.importESModule(
  `${BASE_RES}RuleManagerUI.mjs`
);

const RES = GlanceRegexStore.resourceURL;
const XUL_NS = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const windowCleanups = [];
const activeProgressListeners = new Set();
let tornDown = false;
let dialogEl = null;
let dialogUi = null;

function onCleanup(fn) {
  if (typeof fn === "function") {
    windowCleanups.push(fn);
  }
}

function teardown() {
  if (tornDown) {
    return;
  }
  tornDown = true;

  for (const cleanup of [...activeProgressListeners]) {
    try {
      cleanup();
    } catch {}
  }
  activeProgressListeners.clear();

  try {
    dialogUi?.destroy?.();
  } catch {}
  dialogUi = null;
  try {
    dialogEl?.close?.();
    dialogEl?.remove?.();
  } catch {}
  dialogEl = null;

  while (windowCleanups.length) {
    const fn = windowCleanups.pop();
    try {
      fn();
    } catch (e) {
      console.error("Zen Glance Regex Replace: cleanup failed", e);
    }
  }
  if (window.gZenGlanceRegex?.teardown === teardown) {
    delete window.gZenGlanceRegex;
  }
}

function xulEl(tag, attrs = {}) {
  const node = document.createElementNS(XUL_NS, tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined && val !== null) {
      node.setAttribute(key, String(val));
    }
  }
  return node;
}

function loadStyles() {
  const uri = Services.io.newURI(`${RES}zen-glance-regex.css`);
  try {
    window.windowUtils.removeSheet(uri, window.windowUtils.AUTHOR_SHEET);
  } catch {}
  window.windowUtils.loadSheet(uri, window.windowUtils.AUTHOR_SHEET);
  onCleanup(() => {
    try {
      window.windowUtils.removeSheet(uri, window.windowUtils.AUTHOR_SHEET);
    } catch {}
  });
}

function isAllowedByPrincipal(triggeringPrincipal, url) {
  if (!triggeringPrincipal || typeof url !== "string" || !url.length) {
    return false;
  }
  try {
    Services.scriptSecurityManager.checkLoadURIStrWithPrincipal(
      triggeringPrincipal,
      url
    );
    return true;
  } catch {
    return false;
  }
}

function showRewriteToast(res) {
  if (!GlanceRegexStore.shouldShowToast()) {
    return;
  }
  try {
    const manager = window.gZenUIManager;
    if (!manager?.showToast) {
      return;
    }
    const lastMatch = res.matches?.[res.matches.length - 1];
    if (lastMatch?.name) {
      manager.showToast("zen-glance-regex-toast-rewritten", {
        l10nArgs: { rule: lastMatch.name },
        timeout: 2500,
      });
    } else {
      manager.showToast("zen-glance-regex-toast-rewritten-generic", {
        timeout: 2500,
      });
    }
  } catch (e) {
    console.error("Zen Glance Regex Replace: toast failed", e);
  }
}

function attachOneShotTabRedirect(browser, tab, originalSpec, targetSpec, principal, rewriteRes) {
  if (!browser?.webProgress) {
    return;
  }
  let finished = false;
  let timerId = null;

  const cleanup = () => {
    if (finished) {
      return;
    }
    finished = true;
    activeProgressListeners.delete(cleanup);
    if (timerId) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    try {
      browser.webProgress?.removeProgressListener(listener);
    } catch {}
    tab?.removeEventListener("TabClose", cleanup);
    window.removeEventListener("GlanceClose", cleanup);
  };

  const triggerRedirect = () => {
    cleanup();
    if (tornDown || tab.closing || !browser.browsingContext) {
      return;
    }
    try {
      browser.stop();
      browser.loadURI(Services.io.newURI(targetSpec), {
        triggeringPrincipal: principal,
      });
      showRewriteToast(rewriteRes);
    } catch (e) {
      console.error("Zen Glance Regex Replace: external Glance redirect failed", e);
    }
  };

  const listener = {
    QueryInterface: ChromeUtils.generateQI([
      "nsIWebProgressListener",
      "nsISupportsWeakReference",
    ]),
    onStateChange(_wp, request, stateFlags) {
      if (finished) {
        return;
      }
      const isStart =
        (stateFlags & Ci.nsIWebProgressListener.STATE_START) &&
        (stateFlags & Ci.nsIWebProgressListener.STATE_IS_REQUEST);
      if (!isStart) {
        return;
      }
      let reqSpec = "";
      try {
        reqSpec = request?.QueryInterface?.(Ci.nsIChannel)?.URI?.spec || "";
      } catch {}
      if (!reqSpec || reqSpec === originalSpec) {
        triggerRedirect();
      }
    },
    onLocationChange(_wp, _request, location) {
      if (finished) {
        return;
      }
      if (!location || location.spec === originalSpec) {
        triggerRedirect();
      }
    },
  };

  activeProgressListeners.add(cleanup);
  tab.addEventListener("TabClose", cleanup, { once: true });
  window.addEventListener("GlanceClose", cleanup, { once: true });
  timerId = window.setTimeout(cleanup, 3000);

  try {
    browser.webProgress.addProgressListener(
      listener,
      Ci.nsIWebProgress.NOTIFY_STATE_REQUEST | Ci.nsIWebProgress.NOTIFY_LOCATION
    );
  } catch {
    cleanup();
  }
}

function hookGlanceManager() {
  const gm = window.gZenGlanceManager;
  if (!gm) {
    return false;
  }

  const origOpenGlance = gm.openGlance;
  const origOpenDetachedGlance = gm.openDetachedGlance;
  const origOnTabOpen = gm.onTabOpen;

  if (typeof origOpenGlance === "function") {
    gm.openGlance = function (data, existingTab = null, ownerTab = null) {
      let nextData = data;
      if (!tornDown && !existingTab && typeof data?.url === "string" && data.url.length > 0) {
        const res = GlanceRegexStore.rewriteUrl(data.url);
        if (res.changed && isAllowedByPrincipal(data.triggeringPrincipal, res.url)) {
          nextData = { ...data, url: res.url };
          showRewriteToast(res);
        }
      }
      return origOpenGlance.call(this, nextData, existingTab, ownerTab);
    };
  }

  if (typeof origOpenDetachedGlance === "function") {
    gm.openDetachedGlance = function (data) {
      let nextData = data;
      if (!tornDown && typeof data?.url === "string" && data.url.length > 0) {
        const res = GlanceRegexStore.rewriteUrl(data.url);
        if (res.changed && isAllowedByPrincipal(data.triggeringPrincipal, res.url)) {
          nextData = { ...data, url: res.url };
          showRewriteToast(res);
        }
      }
      return origOpenDetachedGlance.call(this, nextData);
    };
  }

  if (typeof origOnTabOpen === "function") {
    gm.onTabOpen = function (browser, uri) {
      const tab = window.gBrowser?.getTabForBrowser?.(browser);
      let pendingRedirect = null;
      if (!tornDown && tab && uri?.spec && this.shouldOpenTabInGlance?.(tab, uri)) {
        const res = GlanceRegexStore.rewriteUrl(uri.spec);
        if (res.changed) {
          const principal =
            tab.owner?.linkedBrowser?.contentPrincipal ||
            Services.scriptSecurityManager.createNullPrincipal({});
          if (isAllowedByPrincipal(principal, res.url)) {
            pendingRedirect = {
              originalSpec: uri.spec,
              targetSpec: res.url,
              principal,
              res,
            };
          }
        }
      }

      const result = origOnTabOpen.call(this, browser, uri);
      if (pendingRedirect && tab?.hasAttribute("zen-glance-tab")) {
        attachOneShotTabRedirect(
          browser,
          tab,
          pendingRedirect.originalSpec,
          pendingRedirect.targetSpec,
          pendingRedirect.principal,
          pendingRedirect.res
        );
      }
      return result;
    };
  }

  onCleanup(() => {
    if (typeof origOpenGlance === "function") {
      gm.openGlance = origOpenGlance;
    }
    if (typeof origOpenDetachedGlance === "function") {
      gm.openDetachedGlance = origOpenDetachedGlance;
    }
    if (typeof origOnTabOpen === "function") {
      gm.onTabOpen = origOnTabOpen;
    }
  });
  return true;
}

async function openManagerDialog() {
  if (tornDown) {
    return;
  }
  if (!dialogEl) {
    dialogEl = document.createElementNS(HTML_NS, "dialog");
    dialogEl.id = "zen-glance-regex-dialog";

    const mountHost = document.createElementNS(HTML_NS, "div");
    dialogEl.append(mountHost);

    // Close when clicking the dialog backdrop outside its content box.
    dialogEl.addEventListener("click", event => {
      if (event.target === dialogEl) {
        dialogEl.close();
      }
    });

    document.documentElement.append(dialogEl);

    dialogUi = new RuleManagerUI({
      document,
      window,
      store: GlanceRegexStore,
      container: mountHost,
      showGeneralPrefs: true,
      getActiveTabUrl: () => window.gBrowser?.selectedBrowser?.currentURI?.spec || null,
      onClose: () => dialogEl?.close(),
    });
    await dialogUi.mount();
  } else {
    dialogUi?.reloadFromStore?.();
  }

  if (!tornDown && dialogEl && !dialogEl.open) {
    dialogEl.showModal();
  }
}

function setupCommandsAndMenus() {
  const commandSet = document.getElementById("mainCommandSet");
  document.getElementById("cmd_zenGlanceRegexManager")?.remove();
  if (commandSet) {
    const cmd = xulEl("command", { id: "cmd_zenGlanceRegexManager" });
    cmd.addEventListener("command", () => {
      openManagerDialog().catch(console.error);
    });
    commandSet.append(cmd);
    onCleanup(() => cmd.remove());
  }

  const keyset = document.getElementById("mainKeyset");
  document.getElementById("zen-glance-regex-key")?.remove();
  if (keyset) {
    const key = xulEl("key", {
      id: "zen-glance-regex-key",
      command: "cmd_zenGlanceRegexManager",
      "data-l10n-id": "zen-glance-regex-command",
    });
    keyset.append(key);
    onCleanup(() => key.remove());
  }

  const toolsPopup = document.getElementById("menu_ToolsPopup");
  document.getElementById("zen-glance-regex-tools-item")?.remove();
  if (toolsPopup) {
    const item = xulEl("menuitem", {
      id: "zen-glance-regex-tools-item",
      "data-l10n-id": "zen-glance-regex-tools-menu",
      command: "cmd_zenGlanceRegexManager",
      key: "zen-glance-regex-key",
    });
    const devToolsSep = document.getElementById("devToolsSeparator");
    if (devToolsSep?.parentNode === toolsPopup) {
      toolsPopup.insertBefore(item, devToolsSep);
    } else {
      toolsPopup.append(item);
    }
    onCleanup(() => item.remove());
  }
}

async function init() {
  if (tornDown) {
    return;
  }
  document.l10n?.addResourceIds([
    { path: "zen-glance-regex.ftl", optional: true },
  ]);
  loadStyles();
  setupCommandsAndMenus();

  await GlanceRegexStore.load().catch(console.error);
  if (tornDown || window.closed) {
    return;
  }

  if (!hookGlanceManager() && document.readyState !== "complete") {
    window.addEventListener(
      "load",
      () => {
        if (!tornDown) {
          hookGlanceManager();
        }
      },
      { once: true }
    );
  }
}

try {
  window.gZenGlanceRegex?.teardown?.();
} catch {}

window.gZenGlanceRegex = {
  openManager: openManagerDialog,
  rewriteUrl: url => GlanceRegexStore.rewriteUrl(url),
  store: GlanceRegexStore,
  teardown,
};

window.addUnloadListener?.(teardown);
window.addEventListener("unload", teardown, { once: true });

if (gBrowserInit?.delayedStartupFinished) {
  init().catch(console.error);
} else {
  Services.obs.addObserver(
    function onStartup(subject, topic) {
      if (topic !== "browser-delayed-startup-finished" || subject !== window) {
        return;
      }
      Services.obs.removeObserver(onStartup, topic);
      if (!tornDown) {
        init().catch(console.error);
      }
    },
    "browser-delayed-startup-finished"
  );
}
