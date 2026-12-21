// ==UserScript==
// @name           Zen Glance Regex Replace
// @description    Automatically rewrite link URLs using regex rules when opening Zen Glance.
// @version        0.1.0
// @include        main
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

const RES = GlanceRegexStore.resourceURL;
const XUL_NS = "http://www.mozilla.org/keymaster/gatekeeper/there.is.only.xul";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const ACTION_ID = "cmd_zenGlanceRegexManager";
const QUICK_ACTION_KEY = "zen-glance-regex";
const ACTION_ICON = "chrome://browser/skin/zen-icons/edit-theme.svg";

const windowCleanups = [];
const activeRedirects = new Set();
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

  for (const cleanup of [...activeRedirects]) {
    try {
      cleanup();
    } catch {}
  }
  activeRedirects.clear();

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
  try {
    document.l10n?.removeResourceIds?.(["zen-glance-regex.ftl"]);
  } catch {}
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
  if (tornDown || !GlanceRegexStore.shouldShowToast()) {
    return;
  }
  try {
    const manager = window.gZenUIManager;
    if (!manager?.showToast) {
      return;
    }
    const lastMatch = res.matches?.[res.matches.length - 1];
    const shown = lastMatch?.name
      ? manager.showToast("zen-glance-regex-toast-rewritten", {
          l10nArgs: { rule: lastMatch.name },
          timeout: 2500,
        })
      : manager.showToast("zen-glance-regex-toast-rewritten-generic", {
          timeout: 2500,
        });
    shown?.catch?.(e => console.error("Zen Glance Regex Replace: toast failed", e));
  } catch (e) {
    console.error("Zen Glance Regex Replace: toast failed", e);
  }
}

/**
 * Intercept the initial document HTTP request of an external Glance tab before
 * any packet leaves to the original host, using nsIHttpChannel.redirectTo().
 */
function attachOneShotChannelRedirect(browser, tab, targetSpec, rewriteRes) {
  const targetBcId = browser?.browsingContext?.id;
  if (!targetBcId) {
    return;
  }
  let finished = false;
  let timerId = null;

  const cleanup = () => {
    if (finished) {
      return;
    }
    finished = true;
    activeRedirects.delete(cleanup);
    if (timerId) {
      window.clearTimeout(timerId);
      timerId = null;
    }
    try {
      Services.obs.removeObserver(observer, "http-on-modify-request");
    } catch {}
    tab?.removeEventListener("TabClose", cleanup);
    window.removeEventListener("GlanceClose", cleanup);
  };

  const observer = {
    observe(subject, topic) {
      if (finished || topic !== "http-on-modify-request") {
        return;
      }
      let channel;
      try {
        channel = subject.QueryInterface(Ci.nsIHttpChannel);
      } catch {
        return;
      }
      const loadInfo = channel.loadInfo;
      if (
        !loadInfo ||
        loadInfo.browsingContextID !== targetBcId ||
        loadInfo.externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT
      ) {
        return;
      }
      cleanup();
      if (tornDown || tab.closing) {
        return;
      }
      try {
        channel.redirectTo(Services.io.newURI(targetSpec));
        showRewriteToast(rewriteRes);
      } catch (e) {
        console.error("Zen Glance Regex Replace: channel redirect failed", e);
      }
    },
  };

  activeRedirects.add(cleanup);
  tab.addEventListener("TabClose", cleanup, { once: true });
  window.addEventListener("GlanceClose", cleanup, { once: true });
  timerId = window.setTimeout(cleanup, 3000);

  try {
    Services.obs.addObserver(observer, "http-on-modify-request");
  } catch {
    cleanup();
  }
}

function restoreWrapper(obj, prop, wrapper, hadOwn, orig) {
  if (!obj || obj[prop] !== wrapper) {
    return;
  }
  if (hadOwn) {
    obj[prop] = orig;
  } else {
    delete obj[prop];
  }
}

function hookGlanceManager() {
  const gm = window.gZenGlanceManager;
  if (!gm) {
    return false;
  }

  const hadOwnOpen = Object.hasOwn(gm, "openGlance");
  const origOpenGlance = gm.openGlance;
  const hadOwnDetached = Object.hasOwn(gm, "openDetachedGlance");
  const origOpenDetachedGlance = gm.openDetachedGlance;
  const hadOwnOnTabOpen = Object.hasOwn(gm, "onTabOpen");
  const origOnTabOpen = gm.onTabOpen;

  let wrappedOpenGlance = null;
  let wrappedOpenDetachedGlance = null;
  let wrappedOnTabOpen = null;

  if (typeof origOpenGlance === "function") {
    wrappedOpenGlance = function (data, existingTab = null, ownerTab = null) {
      let nextData = data;
      let rewrittenRes = null;
      if (!tornDown && !existingTab && typeof data?.url === "string" && data.url.length > 0) {
        try {
          const res = GlanceRegexStore.rewriteUrl(data.url);
          if (res.changed && isAllowedByPrincipal(data.triggeringPrincipal, res.url)) {
            nextData = { ...data, url: res.url };
            rewrittenRes = res;
          }
        } catch (e) {
          console.error("Zen Glance Regex Replace: rewrite in openGlance failed", e);
        }
      }
      const promise = origOpenGlance.call(this, nextData, existingTab, ownerTab);
      if (rewrittenRes) {
        promise?.then?.(openedTab => {
          if (openedTab) {
            showRewriteToast(rewrittenRes);
          }
        })?.catch?.(() => {});
      }
      return promise;
    };
    gm.openGlance = wrappedOpenGlance;
  }

  if (typeof origOpenDetachedGlance === "function") {
    wrappedOpenDetachedGlance = function (data) {
      let nextData = data;
      let rewrittenRes = null;
      if (!tornDown && typeof data?.url === "string" && data.url.length > 0) {
        try {
          const res = GlanceRegexStore.rewriteUrl(data.url);
          if (res.changed && isAllowedByPrincipal(data.triggeringPrincipal, res.url)) {
            nextData = { ...data, url: res.url };
            rewrittenRes = res;
          }
        } catch (e) {
          console.error("Zen Glance Regex Replace: rewrite in openDetachedGlance failed", e);
        }
      }
      const promise = origOpenDetachedGlance.call(this, nextData);
      if (rewrittenRes) {
        promise?.then?.(opened => {
          if (opened) {
            showRewriteToast(rewrittenRes);
          }
        })?.catch?.(() => {});
      }
      return promise;
    };
    gm.openDetachedGlance = wrappedOpenDetachedGlance;
  }

  if (typeof origOnTabOpen === "function") {
    wrappedOnTabOpen = function (browser, uri) {
      const tab = window.gBrowser?.getTabForBrowser?.(browser);
      let pendingRedirect = null;
      if (!tornDown && tab && uri?.spec) {
        try {
          if (this.shouldOpenTabInGlance?.(tab, uri)) {
            const res = GlanceRegexStore.rewriteUrl(uri.spec);
            if (res.changed) {
              const principal =
                tab.owner?.linkedBrowser?.contentPrincipal ||
                Services.scriptSecurityManager.createNullPrincipal(
                  browser?.browsingContext?.originAttributes || {}
                );
              if (isAllowedByPrincipal(principal, res.url)) {
                pendingRedirect = { targetSpec: res.url, res };
              }
            }
          }
        } catch (e) {
          console.error("Zen Glance Regex Replace: rewrite in onTabOpen failed", e);
        }
      }

      const result = origOnTabOpen.call(this, browser, uri);
      if (pendingRedirect && tab?.hasAttribute("zen-glance-tab")) {
        attachOneShotChannelRedirect(
          browser,
          tab,
          pendingRedirect.targetSpec,
          pendingRedirect.res
        );
      }
      return result;
    };
    gm.onTabOpen = wrappedOnTabOpen;
  }

  onCleanup(() => {
    restoreWrapper(gm, "openGlance", wrappedOpenGlance, hadOwnOpen, origOpenGlance);
    restoreWrapper(
      gm,
      "openDetachedGlance",
      wrappedOpenDetachedGlance,
      hadOwnDetached,
      origOpenDetachedGlance
    );
    restoreWrapper(gm, "onTabOpen", wrappedOnTabOpen, hadOwnOnTabOpen, origOnTabOpen);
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

    let mouseDownOnBackdrop = false;
    dialogEl.addEventListener("mousedown", event => {
      mouseDownOnBackdrop = event.target === dialogEl;
    });
    dialogEl.addEventListener("click", event => {
      if (mouseDownOnBackdrop && event.target === dialogEl) {
        dialogEl.close();
      }
      mouseDownOnBackdrop = false;
    });
    dialogEl.addEventListener("close", () => {
      dialogUi?.flushPendingSave?.();
    });

    document.documentElement.append(dialogEl);

    dialogUi = new RuleManagerUI({
      document,
      window,
      store: GlanceRegexStore,
      container: mountHost,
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

function hasOtherActiveActionWindow() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (
      win !== window &&
      !win.closed &&
      win.document?.getElementById?.(ACTION_ID)
    ) {
      return true;
    }
  }
  return false;
}

function registerGlobalAction() {
  try {
    const { globalActions } = ChromeUtils.importESModule(
      "resource:///modules/ZenUBGlobalActions.sys.mjs"
    );
    if (!Array.isArray(globalActions)) {
      return;
    }
    const existingIdx = globalActions.findIndex(
      a => a.commandId === ACTION_ID
    );
    const definition = {
      command: ACTION_ID,
      commandId: ACTION_ID,
      label: "Glance Regex Rules",
      icon: ACTION_ICON,
      extraPayload: {},
      isAvailable: win => !!win?.document?.getElementById?.(ACTION_ID),
    };
    if (existingIdx >= 0) {
      globalActions[existingIdx] = definition;
    } else {
      globalActions.push(definition);
    }
  } catch (e) {
    console.warn(
      "Zen Glance Regex Replace: could not register command palette action",
      e
    );
  }
}

async function registerQuickAction() {
  try {
    const { ActionsProviderQuickActions } = ChromeUtils.importESModule(
      "moz-src:///browser/components/urlbar/ActionsProviderQuickActions.sys.mjs"
    );
    const { QuickActionsLoaderDefault } = ChromeUtils.importESModule(
      "moz-src:///browser/components/urlbar/QuickActionsLoaderDefault.sys.mjs"
    );
    if (QuickActionsLoaderDefault?.ensureLoaded) {
      await QuickActionsLoaderDefault.ensureLoaded();
    }
    if (tornDown || window.closed || !document.getElementById(ACTION_ID)) {
      return;
    }
    if (ActionsProviderQuickActions.getAction(QUICK_ACTION_KEY)) {
      ActionsProviderQuickActions.removeAction(QUICK_ACTION_KEY);
    }
    ActionsProviderQuickActions.addAction(QUICK_ACTION_KEY, {
      commands: ["glance", "glance regex", "regex"],
      icon: ACTION_ICON,
      labelText: "Glance Regex Rules",
      isUnsupported: () => {
        for (const win of Services.wm.getEnumerator("navigator:browser")) {
          if (!win.closed && win.document?.getElementById?.(ACTION_ID)) {
            return false;
          }
        }
        return true;
      },
      onPick(_queryContext, controller) {
        const win =
          controller?.browserWindow ||
          Services.wm.getMostRecentWindow("navigator:browser");
        const cmd = win?.document?.getElementById?.(ACTION_ID);
        if (cmd) {
          cmd.doCommand();
        } else {
          win?.gZenGlanceRegex?.openManager?.();
        }
        return null;
      },
    });
  } catch (e) {
    console.warn(
      "Zen Glance Regex Replace: could not register Quick Action",
      e
    );
  }
}

function unregisterActionsIfLastWindow() {
  if (hasOtherActiveActionWindow()) {
    return;
  }
  try {
    const { globalActions } = ChromeUtils.importESModule(
      "resource:///modules/ZenUBGlobalActions.sys.mjs"
    );
    if (Array.isArray(globalActions)) {
      for (let i = globalActions.length - 1; i >= 0; i--) {
        if (globalActions[i]?.commandId === ACTION_ID) {
          globalActions.splice(i, 1);
        }
      }
    }
  } catch {}
  try {
    const { ActionsProviderQuickActions } = ChromeUtils.importESModule(
      "moz-src:///browser/components/urlbar/ActionsProviderQuickActions.sys.mjs"
    );
    if (ActionsProviderQuickActions?.getAction?.(QUICK_ACTION_KEY)) {
      ActionsProviderQuickActions.removeAction(QUICK_ACTION_KEY);
    }
  } catch {}
}

function setupCommandsAndMenus() {
  const commandSet = document.getElementById("mainCommandSet");
  document.getElementById(ACTION_ID)?.remove();
  if (commandSet) {
    const cmd = xulEl("command", { id: ACTION_ID });
    cmd.addEventListener("command", () => {
      openManagerDialog().catch(console.error);
    });
    commandSet.append(cmd);
    onCleanup(() => cmd.remove());
  }

  registerGlobalAction();
  registerQuickAction().catch(console.error);
  onCleanup(unregisterActionsIfLastWindow);

  const toolsPopup = document.getElementById("menu_ToolsPopup");
  document.getElementById("zen-glance-regex-tools-item")?.remove();
  if (toolsPopup) {
    const item = xulEl("menuitem", {
      id: "zen-glance-regex-tools-item",
      "data-l10n-id": "zen-glance-regex-tools-menu",
      command: ACTION_ID,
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
  if (GlanceRegexStore.apiVersion !== EXPECTED_API_VERSION) {
    console.warn(
      `Zen Glance Regex Replace: module API mismatch (got ${GlanceRegexStore.apiVersion}, expected ${EXPECTED_API_VERSION}). Restart Zen Browser to finish updating.`
    );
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
