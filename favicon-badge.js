(() => {
  if (globalThis.__showTabNumbersFaviconBadge) {
    return;
  }

  const CANVAS_SIZE = 64;
  const BADGE_STYLE = {
    bgColor: "#2563eb",
    borderColor: "#0f172a",
    textColor: "#ffffff",
    radius: 23,
    borderWidth: 2.5,
    font: "900 38px system-ui, -apple-system, sans-serif",
    fallbackRadius: 29,
    fallbackFont: "900 48px system-ui, -apple-system, sans-serif",
  };

  const OBSERVER_DEBOUNCE_MS = 200;
  const BADGE_LINK_ATTR = "data-tabnum";
  const RESTORE_LINK_ATTR = "data-tabnum-restore";
  const ORIG_REL_ATTR = "data-tabnum-orig-rel";
  const DISABLED_REL = "tabnum-disabled-icon";
  const TEARDOWN_EVENT = "chrome-show-tab-numbers-favicon-badge-teardown";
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

  function findPreferredIconLink(links) {
    // Prefer the last matching icon link with a non-empty href, matching browser selection order.
    // Prefer links whose media query matches (e.g., prefers-color-scheme), falling back to any link.
    let fallbackLink = null;
    for (let i = links.length - 1; i >= 0; i--) {
      const link = links[i];
      if (!link.getAttribute("href")?.trim() || !link.href) {
        continue;
      }

      if (
        !link.media ||
        !window.matchMedia ||
        window.matchMedia(link.media).matches
      ) {
        return link;
      }

      if (!fallbackLink) {
        fallbackLink = link;
      }
    }

    return fallbackLink;
  }

  function resolveIconHref(links) {
    if (overrideHref) {
      return overrideHref;
    }

    return findPreferredIconLink(links)?.href ?? getDefaultFaviconUrl();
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
      return [];
    }

    const restoredLinks = [];
    for (const link of head.querySelectorAll(`link[${ORIG_REL_ATTR}]`)) {
      const origRel = link.getAttribute(ORIG_REL_ATTR);
      if (origRel !== null) {
        link.rel = origRel;
      }
      link.removeAttribute(ORIG_REL_ATTR);
      restoredLinks.push(link);
    }

    return restoredLinks;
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

  function insertRestoreLink(href = getDefaultFaviconUrl()) {
    const head = getHead();
    if (!head || !href) {
      return;
    }

    const link = document.createElement("link");
    link.rel = "icon";
    link.href = href;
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

    for (const link of head.querySelectorAll(`link[${BADGE_LINK_ATTR}]`)) {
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

  function loadImage(src, { crossOrigin } = {}) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      if (crossOrigin) {
        img.crossOrigin = crossOrigin;
      }
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to load favicon image"));
      img.src = src;
    });
  }

  async function fetchFaviconDataUrl(url) {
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

  async function loadFaviconImage(href) {
    if (!href) {
      return null;
    }

    if (href.startsWith("data:") || href.startsWith("blob:")) {
      try {
        return await loadImage(href);
      } catch {
        return null;
      }
    }

    let iconUrl;
    try {
      iconUrl = new URL(href, location.href);
    } catch {
      return null;
    }

    if (iconUrl.protocol !== "http:" && iconUrl.protocol !== "https:") {
      return null;
    }

    if (iconUrl.origin === location.origin) {
      const dataUrl = await fetchFaviconDataUrl(iconUrl.href);
      if (dataUrl) {
        try {
          return await loadImage(dataUrl);
        } catch {
          // Fall through to in-page CORS image load.
        }
      }
    }

    // Load cross-origin icons (and same-origin icons that redirected or failed background fetch)
    // in-page with CORS so the browser enforces SOP/CORS without exposing cross-origin pixels.
    try {
      return await loadImage(iconUrl.href, { crossOrigin: "anonymous" });
    } catch {
      return null;
    }
  }

  function drawBadge(ctx, label, { cx, cy, radius, font }) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = BADGE_STYLE.bgColor;
    ctx.fill();
    if (BADGE_STYLE.borderWidth > 0) {
      ctx.lineWidth = BADGE_STYLE.borderWidth;
      ctx.strokeStyle = BADGE_STYLE.borderColor;
      ctx.stroke();
    }

    ctx.fillStyle = BADGE_STYLE.textColor;
    ctx.font = font;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, cx, cy + 2);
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
    const img = await loadFaviconImage(href);

    if (img) {
      try {
        ctx.drawImage(img, 0, 0, CANVAS_SIZE, CANVAS_SIZE);
        drewIcon = true;
      } catch {
        // Fall through to badge-only icon.
      }
    }

    if (drewIcon) {
      const margin =
        BADGE_STYLE.radius + Math.ceil(BADGE_STYLE.borderWidth / 2);
      drawBadge(ctx, label, {
        cx: CANVAS_SIZE - margin,
        cy: CANVAS_SIZE - margin,
        radius: BADGE_STYLE.radius,
        font: BADGE_STYLE.font,
      });
    } else {
      drawBadge(ctx, label, {
        cx: CANVAS_SIZE / 2,
        cy: CANVAS_SIZE / 2,
        radius: BADGE_STYLE.fallbackRadius,
        font: BADGE_STYLE.fallbackFont,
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
        radius: BADGE_STYLE.fallbackRadius,
        font: BADGE_STYLE.fallbackFont,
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
    hadInheritedBadge = false;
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
    const preservedHref = overrideHref;
    currentLabel = null;
    originalHref = null;
    overrideHref = null;
    stopObserver();

    const hadBadge = removeBadgeLink() || hadInheritedBadge;
    hadInheritedBadge = false;
    const restoredLinks = restoreOriginalLinks();

    if (preservedHref) {
      removeRestoreLinks();
      const targetLink =
        restoredLinks.length > 0 ? findPreferredIconLink(restoredLinks) : null;
      if (targetLink) {
        targetLink.href = preservedHref;
      } else {
        insertRestoreLink(preservedHref);
      }
    } else if (restoredLinks.length > 0) {
      removeRestoreLinks();
    } else if (hadBadge) {
      removeRestoreLinks();
      insertRestoreLink();
    }
  }

  function setLabel(label) {
    const normalized = label ?? null;

    if (normalized === null) {
      restore();
      return;
    }

    const isSame = normalized === currentLabel;
    currentLabel = normalized;
    startObserver();

    if (isSame && badgeLink?.parentNode) {
      return;
    }

    applyBadge(normalized);
  }

  function teardown() {
    renderSeq++;
    currentLabel = null;
    originalHref = null;
    overrideHref = null;
    lastBadgeDataUrl = null;
    badgeLink = null;
    hadInheritedBadge = false;
    stopObserver();
    document.removeEventListener(TEARDOWN_EVENT, teardown);
    delete globalThis.__showTabNumbersFaviconBadge;
  }

  // Stop any older instance left running in a previous isolated world after an extension update.
  document.dispatchEvent(new Event(TEARDOWN_EVENT));
  let hadInheritedBadge = removeBadgeLink();
  document.addEventListener(TEARDOWN_EVENT, teardown);

  globalThis.__showTabNumbersFaviconBadge = { setLabel };
})();
