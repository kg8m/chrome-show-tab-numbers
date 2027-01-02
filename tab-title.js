// Injected into tabs via `chrome.scripting.executeScript({ func: updateOne })`.
// Must stay completely self-contained with no references to outer module bindings.
export function updateOne({
  isEnabled,
  formattedNumber,
  tabName,
  patterns,
  clearFaviconBadge = false,
}) {
  let needsFaviconCleanup = false;

  if (clearFaviconBadge) {
    if (globalThis.__showTabNumbersFaviconBadge) {
      globalThis.__showTabNumbersFaviconBadge.setLabel(null);
    } else {
      document.dispatchEvent(
        new Event("chrome-show-tab-numbers-favicon-badge-teardown"),
      );
      needsFaviconCleanup = Boolean(
        document.head?.querySelector(
          "link[data-tabnum], link[data-tabnum-orig-rel], link[data-tabnum-restore]",
        ),
      );
    }
  }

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
    return needsFaviconCleanup;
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
    return needsFaviconCleanup;
  }

  const isCacheAvailable =
    isEnabled === cache.enabled &&
    formattedNumber === cache.formattedNumber &&
    tabName === cache.numberedTitle;

  if (isCacheAvailable) {
    return needsFaviconCleanup;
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

  return needsFaviconCleanup;
}
