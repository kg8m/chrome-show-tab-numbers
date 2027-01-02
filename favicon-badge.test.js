import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const FAVICON_BADGE_SOURCE = readFileSync(
  new URL("./favicon-badge.js", import.meta.url),
  "utf8",
);

class FakeLinkElement {
  constructor(baseHref) {
    this._baseHref = baseHref;
    this._attrs = new Map();
    this.parentNode = null;
  }

  get isConnected() {
    return this.parentNode !== null;
  }

  get rel() {
    return this._attrs.get("rel") ?? "";
  }

  set rel(value) {
    this._attrs.set("rel", String(value));
  }

  get media() {
    return this._attrs.get("media") ?? "";
  }

  set media(value) {
    this._attrs.set("media", String(value));
  }

  get type() {
    return this._attrs.get("type") ?? "";
  }

  set type(value) {
    this._attrs.set("type", String(value));
  }

  get href() {
    const raw = this._attrs.get("href");
    if (!raw || !raw.trim()) {
      return "";
    }
    try {
      return new URL(raw, this._baseHref).href;
    } catch {
      return raw;
    }
  }

  set href(value) {
    this._attrs.set("href", String(value));
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value));
  }

  hasAttribute(name) {
    return this._attrs.has(name);
  }

  removeAttribute(name) {
    this._attrs.delete(name);
  }

  remove() {
    if (!this.parentNode) {
      return;
    }
    const index = this.parentNode.children.indexOf(this);
    if (index !== -1) {
      this.parentNode.children.splice(index, 1);
    }
    this.parentNode = null;
  }
}

function createFakeDocument(baseHref = "https://example.com/page") {
  const target = new EventTarget();
  const canvasDrawHistory = [];

  const head = {
    children: [],
    get lastElementChild() {
      return this.children.at(-1) ?? null;
    },
    append(...nodes) {
      for (const node of nodes) {
        if (node.parentNode) {
          node.remove();
        }
        node.parentNode = head;
        this.children.push(node);
      }
    },
    querySelectorAll(selector) {
      const clauses = selector.split(",").map((part) => part.trim());
      return this.children.filter((node) => {
        if (!(node instanceof FakeLinkElement)) {
          return false;
        }
        return clauses.some((clause) => {
          if (clause === "link") {
            return true;
          }
          const match = /^link\[([^\]]+)\]$/.exec(clause);
          return match ? node.hasAttribute(match[1]) : false;
        });
      });
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
  };

  const document = {
    head,
    canvasDrawHistory,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    createElement(tag) {
      if (tag === "link") {
        return new FakeLinkElement(baseHref);
      }
      if (tag === "canvas") {
        const record = { drewImage: false, labels: [] };
        canvasDrawHistory.push(record);
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              beginPath() {},
              arc() {},
              fill() {},
              stroke() {},
              drawImage(img) {
                record.drewImage = true;
                record.imgSrc = img.src;
              },
              fillText(label) {
                record.labels.push(label);
              },
            };
          },
          toDataURL() {
            const label = record.labels.at(-1) ?? "";
            return `data:image/png;base64,badge-${label}-${record.drewImage ? "icon" : "fallback"}`;
          },
        };
      }
      throw new Error(`Unsupported tag: ${tag}`);
    },
  };

  return {
    document,
    addLink({ rel = "icon", href = "", media = "" } = {}) {
      const link = document.createElement("link");
      if (rel) {
        link.rel = rel;
      }
      if (href !== undefined) {
        link.setAttribute("href", href);
      }
      if (media) {
        link.media = media;
      }
      head.append(link);
      return link;
    },
  };
}

function createWorld({
  document,
  locationHref = "https://example.com/page",
  matchMedia = () => ({ matches: true }),
  sendMessage = async () => ({ dataUrl: null }),
  onImageLoad = () => true,
} = {}) {
  const url = new URL(locationHref);
  const location = { href: url.href, origin: url.origin };
  const imageLoads = [];
  const messages = [];
  const observers = [];
  const timers = new Map();
  let nextTimerId = 1;

  class FakeImage {
    constructor() {
      this.crossOrigin = undefined;
      this.onload = null;
      this.onerror = null;
      this._src = "";
    }

    get src() {
      return this._src;
    }

    set src(value) {
      this._src = value;
      const attempt = { src: value, crossOrigin: this.crossOrigin };
      imageLoads.push(attempt);
      queueMicrotask(() => {
        if (onImageLoad(attempt)) {
          this.onload?.();
        } else {
          this.onerror?.(new Error("image load failed"));
        }
      });
    }
  }

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.connected = false;
      this.disconnected = false;
      observers.push(this);
    }

    observe() {
      this.connected = true;
    }

    disconnect() {
      this.connected = false;
      this.disconnected = true;
    }

    trigger(mutations) {
      if (this.connected) {
        this.callback(mutations, this);
      }
    }
  }

  const sandbox = {
    document,
    location,
    window: { matchMedia },
    HTMLLinkElement: FakeLinkElement,
    Image: FakeImage,
    MutationObserver: FakeMutationObserver,
    Event,
    URL,
    chrome: {
      runtime: {
        async sendMessage(message) {
          messages.push({ ...message });
          return sendMessage(message);
        },
      },
    },
    setTimeout(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(FAVICON_BADGE_SOURCE, context);

  return {
    context,
    api: context.__showTabNumbersFaviconBadge,
    imageLoads,
    messages,
    observers,
    async settle() {
      for (let i = 0; i < 20; i++) {
        await Promise.resolve();
      }
    },
    async flushTimers() {
      const pending = [...timers.values()];
      timers.clear();
      for (const fn of pending) {
        fn();
      }
      await this.settle();
    },
  };
}

describe("favicon-badge", () => {
  it("resolves icon links preferring media matches, last link order, and /favicon.ico fallback", async () => {
    const { document, addLink } = createFakeDocument();
    addLink({ rel: "icon", href: "/first.png" });
    addLink({
      rel: "icon",
      href: "/dark.png",
      media: "(prefers-color-scheme: dark)",
    });
    addLink({
      rel: "icon",
      href: "/light.png",
      media: "(prefers-color-scheme: light)",
    });
    addLink({ rel: "icon", href: "   " });

    const world = createWorld({
      document,
      matchMedia: (query) => ({
        matches: query === "(prefers-color-scheme: dark)",
      }),
      sendMessage: async () => ({
        dataUrl: "data:image/png;base64,dark-icon",
      }),
    });

    world.api.setLabel("1");
    await world.settle();

    assert.deepEqual(world.messages, [
      { type: "FETCH_FAVICON", url: "https://example.com/dark.png" },
    ]);

    // When no links exist, fall back to /favicon.ico.
    const empty = createFakeDocument();
    const emptyWorld = createWorld({
      document: empty.document,
      sendMessage: async () => ({ dataUrl: "data:image/x-icon;base64,ico" }),
    });

    emptyWorld.api.setLabel("2");
    await emptyWorld.settle();

    assert.deepEqual(emptyWorld.messages, [
      { type: "FETCH_FAVICON", url: "https://example.com/favicon.ico" },
    ]);
  });

  it("uses FETCH_FAVICON for same-origin icons and crossOrigin anonymous with badge-only fallback for cross-origin icons", async () => {
    const sameOrigin = createFakeDocument();
    sameOrigin.addLink({ rel: "icon", href: "/site.png" });
    const sameWorld = createWorld({
      document: sameOrigin.document,
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,same" }),
    });

    sameWorld.api.setLabel("3");
    await sameWorld.settle();

    assert.deepEqual(sameWorld.messages, [
      { type: "FETCH_FAVICON", url: "https://example.com/site.png" },
    ]);
    assert.deepEqual(sameWorld.imageLoads, [
      { src: "data:image/png;base64,same", crossOrigin: undefined },
    ]);
    assert.equal(
      sameOrigin.document.head.querySelector("link[data-tabnum]").href,
      "data:image/png;base64,badge-3-icon",
    );

    const crossOrigin = createFakeDocument();
    crossOrigin.addLink({
      rel: "icon",
      href: "https://cdn.other.example/site.png",
    });
    const crossWorld = createWorld({
      document: crossOrigin.document,
      onImageLoad: () => false,
    });

    crossWorld.api.setLabel("4");
    await crossWorld.settle();

    assert.deepEqual(crossWorld.messages, []);
    assert.deepEqual(crossWorld.imageLoads, [
      {
        src: "https://cdn.other.example/site.png",
        crossOrigin: "anonymous",
      },
    ]);
    assert.equal(
      crossOrigin.document.head.querySelector("link[data-tabnum]").href,
      "data:image/png;base64,badge-4-fallback",
    );
  });

  it("preserves a site-updated overrideHref on restore when original links exist", async () => {
    const { document, addLink } = createFakeDocument();
    const lightLink = addLink({
      rel: "icon",
      href: "/light.png",
      media: "(prefers-color-scheme: light)",
    });
    const darkLink = addLink({
      rel: "icon",
      href: "/dark.png",
      media: "(prefers-color-scheme: dark)",
    });

    const world = createWorld({
      document,
      matchMedia: (query) => ({
        matches: query === "(prefers-color-scheme: dark)",
      }),
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,ok" }),
    });

    world.api.setLabel("1");
    await world.settle();

    const badge = document.head.querySelector("link[data-tabnum]");
    badge.href = "https://example.com/unread.png";
    world.observers[0].trigger([
      { type: "attributes", target: badge, attributeName: "href" },
    ]);

    world.api.setLabel(null);

    assert.equal(document.head.querySelector("link[data-tabnum]"), null);
    assert.equal(
      document.head.querySelector("link[data-tabnum-restore]"),
      null,
    );
    assert.equal(darkLink.rel, "icon");
    assert.equal(darkLink.href, "https://example.com/unread.png");
    assert.equal(lightLink.rel, "icon");
    assert.equal(lightLink.href, "https://example.com/light.png");
  });

  it("preserves a site-updated overrideHref as a restore link when no original links exist", async () => {
    const { document } = createFakeDocument();
    const world = createWorld({
      document,
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,ok" }),
    });

    world.api.setLabel("1");
    await world.settle();

    const badge = document.head.querySelector("link[data-tabnum]");
    badge.href = "https://example.com/dynamic.png";
    world.observers[0].trigger([
      { type: "attributes", target: badge, attributeName: "href" },
    ]);

    world.api.setLabel(null);

    assert.equal(document.head.querySelector("link[data-tabnum]"), null);
    const restoreLinks = document.head.querySelectorAll(
      "link[data-tabnum-restore]",
    );
    assert.equal(restoreLinks.length, 1);
    assert.equal(restoreLinks[0].rel, "icon");
    assert.equal(restoreLinks[0].href, "https://example.com/dynamic.png");
  });

  it("keeps the existing restore link across repeated setLabel(null) calls", async () => {
    const { document } = createFakeDocument();
    const world = createWorld({
      document,
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,ok" }),
    });

    world.api.setLabel("1");
    await world.settle();

    world.api.setLabel(null);
    const firstRestore = document.head.querySelector(
      "link[data-tabnum-restore]",
    );
    assert.ok(firstRestore);
    assert.equal(firstRestore.href, "https://example.com/favicon.ico");

    world.api.setLabel(null);
    const secondRestore = document.head.querySelector(
      "link[data-tabnum-restore]",
    );
    assert.equal(secondRestore, firstRestore);
    assert.equal(secondRestore.href, "https://example.com/favicon.ico");
  });

  it("tears down an older isolated-world instance, cleans orphaned badge links, and preserves hadInheritedBadge", async () => {
    const { document } = createFakeDocument();

    const world1 = createWorld({
      document,
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,w1" }),
    });

    world1.api.setLabel("1");
    await world1.settle();

    assert.ok(document.head.querySelector("link[data-tabnum]"));
    assert.equal(world1.observers[0].connected, true);

    // Simulate a new isolated world loading favicon-badge.js after an extension update.
    const world2 = createWorld({
      document,
      sendMessage: async () => ({ dataUrl: "data:image/png;base64,w2" }),
    });

    assert.equal(world1.observers[0].disconnected, true);
    assert.equal(world1.context.__showTabNumbersFaviconBadge, undefined);
    assert.equal(document.head.querySelector("link[data-tabnum]"), null);

    // Restoring in world2 must remember the inherited badge and insert /favicon.ico restore link.
    world2.api.setLabel(null);
    const restoreLink = document.head.querySelector(
      "link[data-tabnum-restore]",
    );
    assert.ok(restoreLink);
    assert.equal(restoreLink.href, "https://example.com/favicon.ico");

    // Firing mutations on world1's old observer does nothing.
    const beforeMessages = world1.messages.length;
    world1.observers[0].trigger([
      {
        type: "childList",
        addedNodes: [document.createElement("link")],
        removedNodes: [],
      },
    ]);
    await world1.flushTimers();
    assert.equal(world1.messages.length, beforeMessages);
  });
});
