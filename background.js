import { getFaviconStyle } from "./favicon-style.js";
import {
  NOTIFICATION_COUNT_PATTERN,
  NUMBERED_PATTERN,
} from "./number-format.js";
import { numberTabs } from "./tab-number.js";

const storage = {
  get: async (key) => (await chrome.storage.sync.get([key]))[key],
};

// Store the toggle state in the session storage because the service worker is terminated when idle and its variables
// are reset. Tab IDs are valid only within a browser session, so the state doesn’t need to persist across sessions.
const toggleStateStorage = {
  get: async () => {
    const { enabled = true, disabledTabIds = [] } =
      await chrome.storage.session.get(["enabled", "disabledTabIds"]);

    return { enabled, disabledTabIds: new Set(disabledTabIds) };
  },

  // Serialize updates because each update reads, modifies, and writes the whole state asynchronously. Otherwise,
  // concurrent updates could overwrite each other’s changes.
  update: (modify) => {
    const result = toggleStateUpdateQueue.then(async () => {
      const toggleState = await toggleStateStorage.get();
      modify(toggleState);

      await chrome.storage.session.set({
        enabled: toggleState.enabled,
        disabledTabIds: [...toggleState.disabledTabIds],
      });
    });

    // Keep the queue alive even if an update fails.
    toggleStateUpdateQueue = result.catch(() => {});

    return result;
  },
};
let toggleStateUpdateQueue = Promise.resolve();

const COMMANDS = {
  "toggle-all-tabs": toggleAllTabs,
  "toggle-current-tab": toggleCurrentTab,
};
const CONTEXT_MENU = {
  "chrome-show-tab-numbers-toggle-all-tabs": {
    title: "Toggle tab numbering for all tabs",
    callback: toggleAllTabs,
  },
  "chrome-show-tab-numbers-toggle-current-tab": {
    title: "Toggle tab numbering for current tab",
    callback: toggleCurrentTab,
  },
};

createContextMenu();

const DEFAULT_DISPLAY_MODE = "title";
const FAVICON_CACHE_MAX_SIZE = 100;
const FAVICON_CACHE_TTL_MS = 5 * 60 * 1000;
const FAVICON_MAX_BYTES = 2 * 1024 * 1024;
const faviconCache = new Map();
const faviconUpdateQueues = new Map();

chrome.storage.onChanged.addListener(onStorageChanged);
chrome.tabGroups.onCreated.addListener(requestToUpdateAll);
chrome.tabGroups.onMoved.addListener(requestToUpdateAll);
chrome.tabGroups.onRemoved.addListener(requestToUpdateAll);
chrome.tabGroups.onUpdated.addListener(requestToUpdateAll);
chrome.tabs.onActivated.addListener(requestToUpdateAll);
chrome.tabs.onCreated.addListener(requestToUpdateAll);
chrome.tabs.onMoved.addListener(requestToUpdateAll);
chrome.tabs.onRemoved.addListener(requestToUpdateAll);
chrome.tabs.onUpdated.addListener(onTabUpdated);

chrome.tabs.onRemoved.addListener(onTabRemoved);
chrome.commands.onCommand.addListener(onCommand);
chrome.contextMenus.onClicked.addListener(onMenuClicked);
chrome.runtime.onMessage.addListener(onMessage);

let timer = -1;

function onStorageChanged(_changes, areaName) {
  if (areaName === "sync") {
    requestToUpdateAll();
  }
}

function onTabUpdated(_tabId, changeInfo) {
  // Ignore favicon-only updates (including our own badge injection) since `favicon-badge.js` observes `<head>`.
  if (
    changeInfo.favIconUrl !== undefined &&
    Object.keys(changeInfo).length === 1
  ) {
    return;
  }

  requestToUpdateAll();
}

async function requestToUpdateAll() {
  const { enabled } = await toggleStateStorage.get();

  if (!enabled) {
    return;
  }

  scheduleUpdateAll();
}

function scheduleUpdateAll() {
  clearTimeout(timer);
  timer = setTimeout(updateAll, 300);
}

async function updateAll() {
  clearTimeout(timer);
  const tabs = await chrome.tabs.query({ currentWindow: true });

  const collapsedTabGroups = await findCollapsedTabGroups();
  const collapsedTabGroupIds = new Set(
    collapsedTabGroups.map((tabGroup) => tabGroup.id),
  );

  const useRelativeNumber = await storage.get("useRelativeNumber");
  const useRelativeNumberSign = await storage.get("useRelativeNumberSign");
  const numberFormat = await storage.get("numberFormat");
  const displayMode =
    (await storage.get("displayMode")) ?? DEFAULT_DISPLAY_MODE;
  const faviconStyle = getFaviconStyle(await storage.get("faviconStyle"));

  // Read the toggle state after all other asynchronous operations so that the update uses the latest state. Otherwise,
  // an update started before a toggle command could overwrite the result of the command.
  const toggleState = await toggleStateStorage.get();

  const numberedTabs = numberTabs(tabs, {
    collapsedTabGroupIds,
    useRelativeNumber,
    useRelativeNumberSign,
    numberFormat,
  });

  for (const { tab, formattedNumber, badgeLabel } of numberedTabs) {
    requestToUpdateOne({
      tab,
      formattedNumber,
      badgeLabel,
      displayMode,
      faviconStyle,
      toggleState,
    });
  }
}

async function findCollapsedTabGroups() {
  try {
    return await chrome.tabGroups.query({
      windowId: chrome.windows.WINDOW_ID_CURRENT,
      collapsed: true,
    });
  } catch (error) {
    if (error.message.includes("Grouping is not supported by tabs")) {
      return [];
    }
  }
}

function requestToUpdateOne({
  tab,
  formattedNumber,
  badgeLabel,
  displayMode,
  faviconStyle,
  toggleState,
}) {
  const isTabEnabled =
    toggleState.enabled && !toggleState.disabledTabIds.has(tab.id);
  const titleEnabled =
    isTabEnabled && (displayMode === "title" || displayMode === "both");
  const faviconEnabled =
    isTabEnabled && (displayMode === "favicon" || displayMode === "both");
  const tabName = tab.title;

  // Pass the patterns as strings because the injected function can’t import modules and its arguments must be
  // JSON-serializable.
  const patterns = {
    numbered: NUMBERED_PATTERN.source,
    notificationCount: NOTIFICATION_COUNT_PATTERN.source,
    flags: NUMBERED_PATTERN.flags,
  };

  chrome.scripting
    .executeScript({
      target: { tabId: tab.id },
      func: updateOne,
      args: [{ isEnabled: titleEnabled, formattedNumber, tabName, patterns }],
    })
    .catch(() => {});

  queueFaviconBadgeUpdate(
    tab.id,
    faviconEnabled ? badgeLabel : null,
    faviconStyle,
  );
}

function queueFaviconBadgeUpdate(tabId, badgeLabel, faviconStyle) {
  const previous = faviconUpdateQueues.get(tabId) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => updateFaviconBadge(tabId, badgeLabel, faviconStyle));

  faviconUpdateQueues.set(tabId, next);
  next.finally(() => {
    if (faviconUpdateQueues.get(tabId) === next) {
      faviconUpdateQueues.delete(tabId);
    }
  });
}

async function updateFaviconBadge(tabId, badgeLabel, faviconStyle) {
  try {
    if (badgeLabel === null) {
      const [{ result: needsCleanup } = {}] =
        await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            if (globalThis.__showTabNumbersFaviconBadge) {
              globalThis.__showTabNumbersFaviconBadge.setLabel(null);
              return false;
            }
            document.dispatchEvent(
              new Event("chrome-show-tab-numbers-favicon-badge-teardown"),
            );
            return Boolean(
              document.head?.querySelector(
                "link[data-tabnum], link[data-tabnum-orig-rel], link[data-tabnum-restore]",
              ),
            );
          },
        });

      if (needsCleanup) {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ["favicon-badge.js"],
        });
        await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            globalThis.__showTabNumbersFaviconBadge?.setLabel(null);
          },
        });
      }
      return;
    }

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["favicon-badge.js"],
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (label, style) => {
        globalThis.__showTabNumbersFaviconBadge?.setLabel(label, style);
      },
      args: [badgeLabel, faviconStyle],
    });
  } catch {
    // Ignore restricted, unloaded, or closed tabs.
  }
}

function getSenderOrigin(sender) {
  if (sender?.frameId !== 0 || sender?.tab?.incognito) {
    return null;
  }

  if (
    typeof sender?.origin !== "string" ||
    sender.origin === "null" ||
    typeof sender?.url !== "string"
  ) {
    return null;
  }

  try {
    const originUrl = new URL(sender.origin);
    const frameUrl = new URL(sender.url);
    if (
      (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") ||
      originUrl.origin !== frameUrl.origin
    ) {
      return null;
    }
    return originUrl.origin;
  } catch {
    return null;
  }
}

function onMessage(message, sender, sendResponse) {
  if (message?.type !== "FETCH_FAVICON" || typeof message.url !== "string") {
    return false;
  }

  const senderOrigin = getSenderOrigin(sender);
  if (!senderOrigin) {
    sendResponse({ dataUrl: null });
    return false;
  }

  fetchFaviconAsDataUrl(message.url, senderOrigin)
    .then((dataUrl) => sendResponse({ dataUrl }))
    .catch(() => sendResponse({ dataUrl: null }));

  return true;
}

async function fetchFaviconAsDataUrl(urlString, senderOrigin) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }

  if (!senderOrigin || url.origin !== senderOrigin) {
    return null;
  }

  const cached = faviconCache.get(url.href);
  if (cached) {
    faviconCache.delete(url.href);
    if (Date.now() - cached.timestamp < FAVICON_CACHE_TTL_MS) {
      faviconCache.set(url.href, cached);
      return cached.dataUrl;
    }
  }

  const response = await fetch(url.href, {
    redirect: "manual",
    credentials: "omit",
  });
  if (
    !response.ok ||
    response.type === "opaqueredirect" ||
    response.redirected
  ) {
    return null;
  }

  if (response.url) {
    try {
      if (new URL(response.url).origin !== senderOrigin) {
        return null;
      }
    } catch {
      return null;
    }
  }

  const rawContentType =
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ||
    "";
  if (
    rawContentType.startsWith("text/") ||
    rawContentType === "application/json" ||
    rawContentType === "application/javascript" ||
    rawContentType.startsWith("application/xhtml")
  ) {
    return null;
  }

  const contentType =
    !rawContentType ||
    rawContentType === "application/octet-stream" ||
    rawContentType === "binary/octet-stream"
      ? "image/x-icon"
      : rawContentType;

  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > FAVICON_MAX_BYTES) {
    return null;
  }

  const dataUrl = `data:${contentType};base64,${bytesToBase64(bytes)}`;

  faviconCache.delete(url.href);
  if (faviconCache.size >= FAVICON_CACHE_MAX_SIZE) {
    const oldestKey = faviconCache.keys().next().value;
    faviconCache.delete(oldestKey);
  }
  faviconCache.set(url.href, { dataUrl, timestamp: Date.now() });

  return dataUrl;
}

function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}

function updateOne({ isEnabled, formattedNumber, tabName, patterns }) {
  const TITLE_STORAGE_KEY = "chromeShowTabNumbers.numberedTitle";
  const readSavedTitle = () => {
    try {
      return sessionStorage.getItem(TITLE_STORAGE_KEY);
    } catch {
      return null;
    }
  };
  const writeSavedTitle = (value) => {
    try {
      if (value === null) {
        sessionStorage.removeItem(TITLE_STORAGE_KEY);
      } else {
        sessionStorage.setItem(TITLE_STORAGE_KEY, value);
      }
    } catch {
      // Ignore restricted storage (e.g., sandboxed documents).
    }
  };

  const cache = document.showTabNumbers ?? {};
  if (!isEnabled && cache.enabled === false) {
    return;
  }

  const lastNumberedTitle =
    cache.enabled === true ? cache.numberedTitle : readSavedTitle();
  const hasAddedTitle =
    lastNumberedTitle !== null && lastNumberedTitle === tabName;

  if (!isEnabled && !hasAddedTitle) {
    cache.enabled = false;
    document.showTabNumbers = cache;
    if (lastNumberedTitle !== null) {
      writeSavedTitle(null);
    }
    return;
  }

  const isCacheAvailable =
    isEnabled === cache.enabled &&
    formattedNumber === cache.formattedNumber &&
    tabName === cache.numberedTitle;

  if (isCacheAvailable) {
    return;
  }

  const numberedPattern = new RegExp(patterns.numbered, patterns.flags);
  const notificationCountPattern = new RegExp(
    patterns.notificationCount,
    patterns.flags,
  );
  const unnumberedTitle = (tabName ?? "")
    .replace(numberedPattern, "")
    .replace(notificationCountPattern, "$1 ");

  cache.enabled = isEnabled;
  cache.formattedNumber = formattedNumber;
  cache.numberedTitle = (
    cache.enabled ? `${formattedNumber} ${unnumberedTitle}` : unnumberedTitle
  ).trim();

  writeSavedTitle(isEnabled ? cache.numberedTitle : null);

  if (isEnabled || cache.numberedTitle !== tabName) {
    document.title = cache.numberedTitle;
  }
  document.showTabNumbers = cache;
}

async function toggleAllTabs() {
  await toggleStateStorage.update((toggleState) => {
    toggleState.enabled = !toggleState.enabled;
  });

  updateAll();
}

async function toggleCurrentTab() {
  const [currentTab] = await chrome.tabs.query({
    active: true,
    lastFocusedWindow: true,
  });

  await toggleStateStorage.update((toggleState) => {
    const isDisabled = toggleState.disabledTabIds.has(currentTab.id);

    if (isDisabled) {
      toggleState.disabledTabIds.delete(currentTab.id);
    } else {
      toggleState.disabledTabIds.add(currentTab.id);
    }
  });

  updateAll();
}

async function onTabRemoved(tabId) {
  await toggleStateStorage.update((toggleState) => {
    toggleState.disabledTabIds.delete(tabId);
  });
}

function onCommand(command) {
  COMMANDS[command]();
}

function createContextMenu() {
  chrome.contextMenus.removeAll();
  for (const menuItemId in CONTEXT_MENU) {
    chrome.contextMenus.create({
      contexts: ["action"],
      id: menuItemId,
      title: CONTEXT_MENU[menuItemId].title,
    });
  }
}

function onMenuClicked(info) {
  CONTEXT_MENU[info.menuItemId].callback();
}
