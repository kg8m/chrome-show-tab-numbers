import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
  NOTIFICATION_COUNT_PATTERN,
  NUMBERED_PATTERN,
} from "./number-format.js";
import { updateOne } from "./tab-title.js";

const PATTERNS = {
  numbered: NUMBERED_PATTERN.source,
  notificationCount: NOTIFICATION_COUNT_PATTERN.source,
  flags: NUMBERED_PATTERN.flags,
};

const TITLE_STORAGE_KEY = "chromeShowTabNumbers.numberedTitle";

function createStorage() {
  const store = new Map();
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

function createDocument({ title = "", headQueryResult = null } = {}) {
  const events = [];
  return {
    title,
    events,
    head: {
      querySelector(selector) {
        return typeof headQueryResult === "function"
          ? headQueryResult(selector)
          : headQueryResult;
      },
    },
    dispatchEvent(event) {
      events.push(event);
      return true;
    },
  };
}

describe("updateOne", () => {
  let originalDocument;
  let originalSessionStorage;
  let originalFaviconBadge;

  beforeEach(() => {
    originalDocument = globalThis.document;
    originalSessionStorage = globalThis.sessionStorage;
    originalFaviconBadge = globalThis.__showTabNumbersFaviconBadge;

    globalThis.document = createDocument({ title: "Example" });
    globalThis.sessionStorage = createStorage();
    delete globalThis.__showTabNumbersFaviconBadge;
  });

  afterEach(() => {
    if (originalDocument === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = originalDocument;
    }

    if (originalSessionStorage === undefined) {
      delete globalThis.sessionStorage;
    } else {
      globalThis.sessionStorage = originalSessionStorage;
    }

    if (originalFaviconBadge === undefined) {
      delete globalThis.__showTabNumbersFaviconBadge;
    } else {
      globalThis.__showTabNumbersFaviconBadge = originalFaviconBadge;
    }
  });

  it("leaves naturally numbered titles untouched on a fresh tab in favicon mode", () => {
    for (const originalTitle of ["1. Introduction", "3.5 release notes"]) {
      globalThis.document = createDocument({ title: originalTitle });
      globalThis.sessionStorage = createStorage();

      const result = updateOne({
        isEnabled: false,
        formattedNumber: "1.",
        tabName: originalTitle,
        patterns: PATTERNS,
      });

      assert.equal(result, false);
      assert.equal(globalThis.document.title, originalTitle);
      assert.equal(globalThis.sessionStorage.getItem(TITLE_STORAGE_KEY), null);
    }
  });

  it("adds a prefix in title mode and strips it when switching to favicon mode", () => {
    globalThis.document = createDocument({ title: "Example" });

    updateOne({
      isEnabled: true,
      formattedNumber: "1.",
      tabName: "Example",
      patterns: PATTERNS,
    });

    assert.equal(globalThis.document.title, "1. Example");
    assert.equal(
      globalThis.sessionStorage.getItem(TITLE_STORAGE_KEY),
      "1. Example",
    );

    updateOne({
      isEnabled: false,
      formattedNumber: "1.",
      tabName: "1. Example",
      patterns: PATTERNS,
    });

    assert.equal(globalThis.document.title, "Example");
    assert.equal(globalThis.sessionStorage.getItem(TITLE_STORAGE_KEY), null);
  });

  it("strips the prefix after reload or session restore when sessionStorage matches tabName", () => {
    globalThis.document = createDocument({ title: "2. Dashboard" });
    globalThis.sessionStorage.setItem(TITLE_STORAGE_KEY, "2. Dashboard");

    updateOne({
      isEnabled: false,
      formattedNumber: "2.",
      tabName: "2. Dashboard",
      patterns: PATTERNS,
    });

    assert.equal(globalThis.document.title, "Dashboard");
    assert.equal(globalThis.sessionStorage.getItem(TITLE_STORAGE_KEY), null);
  });

  it("leaves the title untouched when an SPA changed it after reload", () => {
    globalThis.document = createDocument({ title: "1. Getting Started" });
    globalThis.sessionStorage.setItem(TITLE_STORAGE_KEY, "2. Old Page");

    updateOne({
      isEnabled: false,
      formattedNumber: "2.",
      tabName: "1. Getting Started",
      patterns: PATTERNS,
    });

    assert.equal(globalThis.document.title, "1. Getting Started");
    assert.equal(globalThis.sessionStorage.getItem(TITLE_STORAGE_KEY), null);
  });

  it("calls setLabel(null) and returns false when clearFaviconBadge is true and badge controller exists", () => {
    const calls = [];
    globalThis.__showTabNumbersFaviconBadge = {
      setLabel(label) {
        calls.push(label);
      },
    };
    globalThis.document = createDocument({
      title: "Example",
      headQueryResult: {},
    });

    const needsCleanup = updateOne({
      isEnabled: true,
      formattedNumber: "1.",
      tabName: "Example",
      patterns: PATTERNS,
      clearFaviconBadge: true,
    });

    assert.equal(needsCleanup, false);
    assert.deepEqual(calls, [null]);
    assert.equal(globalThis.document.title, "1. Example");
    assert.equal(globalThis.document.events.length, 0);
  });

  it("dispatches teardown event and reports orphaned badge links when controller is absent", () => {
    let seenSelector = null;
    globalThis.document = createDocument({
      title: "Example",
      headQueryResult(selector) {
        seenSelector = selector;
        return { tagName: "LINK" };
      },
    });

    const needsCleanup = updateOne({
      isEnabled: true,
      formattedNumber: "1.",
      tabName: "Example",
      patterns: PATTERNS,
      clearFaviconBadge: true,
    });

    assert.equal(needsCleanup, true);
    assert.equal(globalThis.document.events.length, 1);
    assert.equal(
      globalThis.document.events[0].type,
      "chrome-show-tab-numbers-favicon-badge-teardown",
    );
    assert.equal(
      seenSelector,
      "link[data-tabnum], link[data-tabnum-orig-rel], link[data-tabnum-restore]",
    );
    assert.equal(globalThis.document.title, "1. Example");
  });

  it("returns false when clearFaviconBadge is true and no orphaned links exist", () => {
    globalThis.document = createDocument({
      title: "Example",
      headQueryResult: null,
    });

    const needsCleanup = updateOne({
      isEnabled: false,
      formattedNumber: "1.",
      tabName: "Example",
      patterns: PATTERNS,
      clearFaviconBadge: true,
    });

    assert.equal(needsCleanup, false);
    assert.equal(globalThis.document.events.length, 1);
    assert.equal(
      globalThis.document.events[0].type,
      "chrome-show-tab-numbers-favicon-badge-teardown",
    );
  });
});
