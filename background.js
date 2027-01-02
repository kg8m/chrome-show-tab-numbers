import { createFaviconFetcher, getSenderOrigin } from "./favicon-fetch.js";
import {
  NOTIFICATION_COUNT_PATTERN,
  NUMBERED_PATTERN,
} from "./number-format.js";
import { canDisplayNumber, numberTabs } from "./tab-number.js";
import { updateOne } from "./tab-title.js";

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
const fetchFaviconAsDataUrl = createFaviconFetcher();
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
      toggleState,
    });
  }

  for (const tab of tabs) {
    if (collapsedTabGroupIds.has(tab.groupId) && canDisplayNumber(tab)) {
      queueFaviconBadgeUpdate(tab.id, null);
    }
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
  toggleState,
}) {
  const isTabEnabled =
    toggleState.enabled && !toggleState.disabledTabIds.has(tab.id);
  const titleEnabled =
    isTabEnabled && (displayMode === "title" || displayMode === "both");
  const faviconEnabled =
    isTabEnabled && (displayMode === "favicon" || displayMode === "both");
  const desiredBadgeLabel = faviconEnabled ? badgeLabel : null;
  const clearFaviconBadge =
    desiredBadgeLabel === null && !faviconUpdateQueues.has(tab.id);
  const tabName = tab.title;

  // Pass the patterns as strings because the injected function can’t import modules and its arguments must be
  // JSON-serializable.
  const patterns = {
    numbered: NUMBERED_PATTERN.source,
    notificationCount: NOTIFICATION_COUNT_PATTERN.source,
    flags: NUMBERED_PATTERN.flags,
  };

  const scriptPromise = chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: updateOne,
    args: [
      {
        isEnabled: titleEnabled,
        formattedNumber,
        tabName,
        patterns,
        clearFaviconBadge,
      },
    ],
  });

  if (clearFaviconBadge) {
    scriptPromise
      .then(([{ result: needsCleanup } = {}] = []) => {
        if (needsCleanup && !faviconUpdateQueues.has(tab.id)) {
          queueFaviconBadgeUpdate(tab.id, null);
        }
      })
      .catch(() => {});
  } else {
    scriptPromise.catch(() => {});
    queueFaviconBadgeUpdate(tab.id, desiredBadgeLabel);
  }
}

function queueFaviconBadgeUpdate(tabId, badgeLabel) {
  const previous = faviconUpdateQueues.get(tabId) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() => updateFaviconBadge(tabId, badgeLabel));

  faviconUpdateQueues.set(tabId, next);
  next.finally(() => {
    if (faviconUpdateQueues.get(tabId) === next) {
      faviconUpdateQueues.delete(tabId);
    }
  });
}

async function updateFaviconBadge(tabId, badgeLabel) {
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
      func: (label) => {
        globalThis.__showTabNumbersFaviconBadge?.setLabel(label);
      },
      args: [badgeLabel],
    });
  } catch {
    // Ignore restricted, unloaded, or closed tabs.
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
