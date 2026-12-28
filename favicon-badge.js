(() => {
  if (globalThis.__showTabNumbersFaviconBadge) {
    return;
  }

  // Configurable badge appearance.
  const BADGE_BG_COLOR = "#2563eb";
  const BADGE_BORDER_COLOR = "#0f172a";
  const BADGE_TEXT_COLOR = "#ffffff";
  const CANVAS_SIZE = 64;
  const BADGE_RADIUS = 19;
  const BADGE_BORDER_WIDTH = 3;
  const BADGE_FONT = "bold 28px system-ui, -apple-system, sans-serif";
  const FALLBACK_BADGE_RADIUS = 26;
  const FALLBACK_BADGE_FONT = "bold 38px system-ui, -apple-system, sans-serif";

  const OBSERVER_DEBOUNCE_MS = 200;
  const BADGE_LINK_ATTR = "data-tabnum";
  const RESTORE_LINK_ATTR = "data-tabnum-restore";
  const ORIG_REL_ATTR = "data-tabnum-orig-rel";
  const DISABLED_REL = "tabnum-disabled-icon";
  const ICON_REL_PATTERN = /(?:^|\s)icon(?:\s|$)/i;

  let currentLabel = null;
  let originalHref = null;
  let overrideHref = null;
  let lastBadgeDataUrl = null;
  let badgeLink = null;
  let observer = null;
  let debounceTimer = null;
  let renderSeq = 0;

  function isBadgeLink(node) {
    return (
      node instanceof HTMLLinkElement && node.hasAttribute(BADGE_LINK_ATTR)
    );
  }

  function isRestoreLink(node) {
    return (
      node instanceof HTMLLinkElement && node.hasAttribute(RESTORE_LINK_ATTR)
    );
  }

  function isIconRel(rel) {
    return typeof rel === "string" && ICON_REL_PATTERN.test(rel);
  }

  function getHead() {
    return document.head;
  }

  function getDefaultFaviconUrl() {
    return location.origin && location.origin !== "null"
      ? `${location.origin}/favicon.ico`
      : null;
  }

  function findOriginalIconLinks() {
    const head = getHead();
    if (!head) {
      return [];
    }

    return [...head.querySelectorAll("link")].filter((link) => {
      if (isBadgeLink(link) || isRestoreLink(link)) {
        return false;
      }

      return isIconRel(link.rel) || link.hasAttribute(ORIG_REL_ATTR);
    });
  }

  function resolveIconHref(links) {
    if (overrideHref) {
      return overrideHref;
    }

    // Prefer the last matching icon link with a non-empty href, matching browser selection order.
    // Prefer links whose media query matches (e.g., prefers-color-scheme), falling back to any link.
    let fallbackHref = null;
    for (let i = links.length - 1; i >= 0; i--) {
      const link = links[i];
      if (!link.getAttribute("href")?.trim()) {
        continue;
      }

      const href = link.href;
      if (!href) {
        continue;
      }

      if (!link.media || !window.matchMedia || window.matchMedia(link.media).matches) {
        return href;
      }

      if (!fallbackHref) {
        fallbackHref = href;
      }
    }

    return fallbackHref ?? getDefaultFaviconUrl();
  }

  function disableOriginalLinks(links) {
    for (const link of links) {
      if (link.rel !== DISABLED_REL) {
        link.setAttribute(ORIG_REL_ATTR, link.rel);
        link.rel = DISABLED_REL;
      }
    }
  }

  function restoreOriginalLinks() {
    const head = getHead();
    if (!head) {
      return 0;
    }

    let restoredCount = 0;
    for (const link of head.querySelectorAll(`link[${ORIG_REL_ATTR}]`)) {
      const origRel = link.getAttribute(ORIG_REL_ATTR);
      if (origRel !== null) {
        link.rel = origRel;
      }
      link.removeAttribute(ORIG_REL_ATTR);
      restoredCount++;
    }

    return restoredCount;
  }

  function removeRestoreLinks() {
    const head = getHead();
    if (!head) {
      return;
    }

    for (const link of head.querySelectorAll(`link[${RESTORE_LINK_ATTR}]`)) {
      link.remove();
    }
  }

  function insertRestoreLink() {
    const head = getHead();
    const defaultHref = getDefaultFaviconUrl();
    if (!head || !defaultHref) {
      return;
    }

    const link = document.createElement("link");
    link.rel = "icon";
    link.href = defaultHref;
    link.setAttribute(RESTORE_LINK_ATTR, "1");
    head.append(link);
  }

  function removeBadgeLink() {
    let removed = false;
    if (badgeLink && badgeLink.parentNode) {
      badgeLink.remove();
      removed = true;
    }
    badgeLink = null;
    lastBadgeDataUrl = null;

    const head = getHead();
    if (!head) {
      return removed;
    }

    for (const link of head.querySelectorAll(`link[${BADGE_LINK_ATTR}="1"]`)) {
      link.remove();
      removed = true;
    }

    return removed;
  }

  function upsertBadgeLink(dataUrl) {
    const head = getHead();
    if (!head) {
      return;
    }

    if (!badgeLink || !badgeLink.parentNode) {
      badgeLink = document.createElement("link");
      badgeLink.rel = "icon";
      badgeLink.type = "image/png";
      badgeLink.setAttribute(BADGE_LINK_ATTR, "1");
    }

    lastBadgeDataUrl = dataUrl;
    badgeLink.href = dataUrl;
    if (head.lastElementChild !== badgeLink) {
      head.append(badgeLink);
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load favicon image"));
      img.src = src;
    });
  }

  async function fetchFaviconDataUrl(url) {
    if (!url) {
      return null;
    }

    if (url.startsWith("data:") || url.startsWith("blob:")) {
      return url;
    }

    try {
      const response = await chrome.runtime.sendMessage({
        type: "FETCH_FAVICON",
        url,
      });
      return response?.dataUrl ?? null;
    } catch {
      return null;
    }
  }

  function drawBadge(ctx, label, { cx, cy, radius, font }) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = BADGE_BG_COLOR;
    ctx.fill();
    ctx.lineWidth = BADGE_BORDER_WIDTH;
    ctx.strokeStyle = BADGE_BORDER_COLOR;
    ctx.stroke();

    ctx.fillStyle = BADGE_TEXT_COLOR;
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, cx, cy + 1);
  }

  async function renderBadgeDataUrl(href, label) {
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_SIZE;
    canvas.height = CANVAS_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return null;
    }

    let drewIcon = false;
    const dataUrl = await fetchFaviconDataUrl(href);

    if (dataUrl) {
      try {
        const img = await loadImage(dataUrl);
        ctx.drawImage(img, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
        drewIcon = true;
      } catch {
        // Fall through to badge-only icon.
      }
    }

    if (drewIcon) {
      const margin = BADGE_RADIUS + Math.ceil(BADGE_BORDER_WIDTH / 2);
      drawBadge(ctx, label, {
        cx: CANVAS_SIZE - margin,
        cy: CANVAS_SIZE - margin,
        radius: BADGE_RADIUS,
        font: BADGE_FONT,
      });
    } else {
      drawBadge(ctx, label, {
        cx: CANVAS_SIZE / 2,
        cy: CANVAS_SIZE / 2,
        radius: FALLBACK_BADGE_RADIUS,
        font: FALLBACK_BADGE_FONT,
      });
    }

    try {
      return canvas.toDataURL("image/png");
    } catch {
      // Canvas may be tainted (e.g., cross-origin blob); fall back to badge-only icon.
      const fallbackCanvas = document.createElement("canvas");
      fallbackCanvas.width = CANVAS_SIZE;
      fallbackCanvas.height = CANVAS_SIZE;
      const fallbackCtx = fallbackCanvas.getContext("2d");
      if (!fallbackCtx) {
        return null;
      }

      drawBadge(fallbackCtx, label, {
        cx: CANVAS_SIZE / 2,
        cy: CANVAS_SIZE / 2,
        radius: FALLBACK_BADGE_RADIUS,
        font: FALLBACK_BADGE_FONT,
      });
      return fallbackCanvas.toDataURL("image/png");
    }
  }

  async function applyBadge(label) {
    const head = getHead();
    if (!head) {
      return;
    }

    removeRestoreLinks();

    const seq = ++renderSeq;
    const links = findOriginalIconLinks();
    originalHref = resolveIconHref(links);

    const dataUrl = await renderBadgeDataUrl(originalHref, label);
    if (seq !== renderSeq || currentLabel !== label || !dataUrl) {
      return;
    }

    // Re-query in case the page changed its icon links while fetching.
    const latestLinks = findOriginalIconLinks();
    disableOriginalLinks(latestLinks);
    upsertBadgeLink(dataUrl);
  }

  function scheduleRefresh() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (currentLabel !== null) {
        applyBadge(currentLabel);
      }
    }, OBSERVER_DEBOUNCE_MS);
  }

  function isRelevantMutation(mutation) {
    if (mutation.type === "attributes") {
      const target = mutation.target;
      if (!(target instanceof HTMLLinkElement) || isRestoreLink(target)) {
        return false;
      }

      if (isBadgeLink(target)) {
        if (
          mutation.attributeName === "href" &&
          target.href &&
          target.href !== lastBadgeDataUrl
        ) {
          overrideHref = target.href;
          return true;
        }
        return false;
      }

      if (mutation.attributeName === "rel") {
        // Ignore our own rel disabling mutation.
        if (target.rel !== DISABLED_REL && isIconRel(target.rel)) {
          overrideHref = null;
          return true;
        }
        return false;
      }

      if (mutation.attributeName === "href") {
        if (isIconRel(target.rel) || target.hasAttribute(ORIG_REL_ATTR)) {
          overrideHref = null;
          return true;
        }
        return false;
      }

      return false;
    }

    if (mutation.type === "childList") {
      for (const node of mutation.addedNodes) {
        if (
          node instanceof HTMLLinkElement &&
          !isBadgeLink(node) &&
          !isRestoreLink(node) &&
          isIconRel(node.rel)
        ) {
          overrideHref = null;
          return true;
        }
      }

      for (const node of mutation.removedNodes) {
        if (isBadgeLink(node) && !node.isConnected) {
          return true;
        }

        if (
          node instanceof HTMLLinkElement &&
          !isBadgeLink(node) &&
          !isRestoreLink(node) &&
          (isIconRel(node.rel) || node.hasAttribute(ORIG_REL_ATTR))
        ) {
          overrideHref = null;
          return true;
        }
      }
    }

    return false;
  }

  function startObserver() {
    if (observer) {
      return;
    }

    const head = getHead();
    if (!head) {
      return;
    }

    observer = new MutationObserver((mutations) => {
      if (currentLabel === null) {
        return;
      }

      if (mutations.some(isRelevantMutation)) {
        scheduleRefresh();
      }
    });

    observer.observe(head, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "rel"],
    });
  }

  function stopObserver() {
    clearTimeout(debounceTimer);
    debounceTimer = null;

    if (observer) {
      observer.disconnect();
      observer = null;
    }
  }

  function restore() {
    renderSeq++;
    currentLabel = null;
    originalHref = null;
    overrideHref = null;
    stopObserver();
    const hadBadge = removeBadgeLink();
    removeRestoreLinks();
    const restoredCount = restoreOriginalLinks();
    if (hadBadge && restoredCount === 0) {
      insertRestoreLink();
    }
  }

  function setLabel(label) {
    const normalized = label ?? null;

    if (normalized === null) {
      restore();
      return;
    }

    const isSameLabel = normalized === currentLabel;
    currentLabel = normalized;
    startObserver();

    if (isSameLabel && badgeLink?.parentNode) {
      return;
    }

    applyBadge(normalized);
  }

  globalThis.__showTabNumbersFaviconBadge = { setLabel };
})();
