import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  bytesToBase64,
  createFaviconFetcher,
  getSenderOrigin,
  isAllowedFaviconUrl,
  readResponseBytesWithLimit,
  resolveFaviconContentType,
} from "./favicon-fetch.js";

function createStream(chunks, { onCancel } = {}) {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]);
      } else {
        controller.close();
      }
    },
    cancel(reason) {
      onCancel?.(reason);
    },
  });
}

describe("getSenderOrigin", () => {
  it("returns the normalized origin for a top-level non-incognito HTTP/HTTPS sender", () => {
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "https://example.com:443",
        url: "https://example.com/page?a=1#hash",
        tab: { incognito: false },
      }),
      "https://example.com",
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "http://localhost:8080",
        url: "http://localhost:8080/app",
      }),
      "http://localhost:8080",
    );
  });

  it("rejects non-top-level frames and incognito tabs", () => {
    assert.equal(
      getSenderOrigin({
        frameId: 1,
        origin: "https://example.com",
        url: "https://example.com/",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        origin: "https://example.com",
        url: "https://example.com/",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "https://example.com",
        url: "https://example.com/",
        tab: { incognito: true },
      }),
      null,
    );
  });

  it("rejects opaque, missing, non-HTTP(S), mismatched, or malformed origins and URLs", () => {
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "null",
        url: "https://example.com/",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "https://example.com",
        url: "https://other.example.com/",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "chrome-extension://abcdefg",
        url: "chrome-extension://abcdefg/options.html",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "file://",
        url: "file:///tmp/test.html",
      }),
      null,
    );
    assert.equal(
      getSenderOrigin({
        frameId: 0,
        origin: "not a url",
        url: "https://example.com/",
      }),
      null,
    );
    assert.equal(getSenderOrigin(null), null);
  });
});

describe("isAllowedFaviconUrl", () => {
  it("allows same-origin HTTP and HTTPS URLs", () => {
    assert.equal(
      isAllowedFaviconUrl(
        "https://example.com/favicon.ico",
        "https://example.com",
      ),
      true,
    );
    assert.equal(
      isAllowedFaviconUrl(
        "http://localhost:3000/assets/icon.png",
        "http://localhost:3000",
      ),
      true,
    );
  });

  it("rejects cross-origin, non-HTTP(S), empty, or malformed URLs", () => {
    assert.equal(
      isAllowedFaviconUrl(
        "https://cdn.example.com/favicon.ico",
        "https://example.com",
      ),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl(
        "http://example.com/favicon.ico",
        "https://example.com",
      ),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl(
        "https://example.com:8443/favicon.ico",
        "https://example.com",
      ),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl("data:image/png;base64,AA==", "https://example.com"),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl("file:///favicon.ico", "https://example.com"),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl("not a url", "https://example.com"),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl("https://example.com/favicon.ico", ""),
      false,
    );
    assert.equal(
      isAllowedFaviconUrl("https://example.com/favicon.ico", "null"),
      false,
    );
  });
});

describe("resolveFaviconContentType", () => {
  it("normalizes image content types and strips parameters", () => {
    assert.equal(resolveFaviconContentType("image/png"), "image/png");
    assert.equal(
      resolveFaviconContentType("IMAGE/SVG+XML; charset=utf-8"),
      "image/svg+xml",
    );
    assert.equal(resolveFaviconContentType(" image/x-icon "), "image/x-icon");
  });

  it("defaults empty and generic octet-stream types to image/x-icon", () => {
    assert.equal(resolveFaviconContentType(null), "image/x-icon");
    assert.equal(resolveFaviconContentType(undefined), "image/x-icon");
    assert.equal(resolveFaviconContentType(""), "image/x-icon");
    assert.equal(
      resolveFaviconContentType("application/octet-stream"),
      "image/x-icon",
    );
    assert.equal(
      resolveFaviconContentType("binary/octet-stream; charset=binary"),
      "image/x-icon",
    );
  });

  it("blocks text, JSON, JavaScript, and XHTML responses", () => {
    assert.equal(resolveFaviconContentType("text/html; charset=utf-8"), null);
    assert.equal(resolveFaviconContentType("text/plain"), null);
    assert.equal(resolveFaviconContentType("text/javascript"), null);
    assert.equal(resolveFaviconContentType("application/json"), null);
    assert.equal(resolveFaviconContentType("application/javascript"), null);
    assert.equal(resolveFaviconContentType("application/xhtml+xml"), null);
  });
});

describe("readResponseBytesWithLimit", () => {
  it("reads and concatenates streamed chunks within the limit", async () => {
    const response = {
      headers: new Headers(),
      body: createStream([new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]),
    };

    const bytes = await readResponseBytesWithLimit(response, 5);
    assert.deepEqual(bytes, new Uint8Array([1, 2, 3, 4, 5]));
  });

  it("rejects immediately when Content-Length exceeds maxBytes", async () => {
    let cancelCalled = false;
    let getReaderCalled = false;
    const response = {
      headers: new Headers({ "content-length": "100" }),
      body: {
        getReader() {
          getReaderCalled = true;
          throw new Error("should not read stream");
        },
        async cancel() {
          cancelCalled = true;
        },
      },
    };

    const bytes = await readResponseBytesWithLimit(response, 50);
    assert.equal(bytes, null);
    assert.equal(cancelCalled, true);
    assert.equal(getReaderCalled, false);
  });

  it("cancels the stream immediately when chunks exceed maxBytes", async () => {
    let cancelCalled = false;
    let reads = 0;
    const chunks = [
      new Uint8Array([1, 2, 3]),
      new Uint8Array([4, 5, 6]),
      new Uint8Array([7, 8, 9]),
    ];
    const response = {
      headers: new Headers(),
      body: {
        getReader() {
          return {
            async read() {
              if (reads < chunks.length) {
                return { done: false, value: chunks[reads++] };
              }
              return { done: true, value: undefined };
            },
            async cancel() {
              cancelCalled = true;
            },
            releaseLock() {},
          };
        },
      },
    };

    const bytes = await readResponseBytesWithLimit(response, 5);
    assert.equal(bytes, null);
    assert.equal(cancelCalled, true);
    assert.equal(reads, 2);
  });

  it("falls back to arrayBuffer when response.body is missing", async () => {
    const okResponse = {
      headers: new Headers(),
      body: null,
      async arrayBuffer() {
        return new Uint8Array([9, 8, 7]).buffer;
      },
    };
    const bigResponse = {
      headers: new Headers(),
      body: null,
      async arrayBuffer() {
        return new Uint8Array([1, 2, 3, 4]).buffer;
      },
    };

    assert.deepEqual(
      await readResponseBytesWithLimit(okResponse, 3),
      new Uint8Array([9, 8, 7]),
    );
    assert.equal(await readResponseBytesWithLimit(bigResponse, 3), null);
  });
});

describe("bytesToBase64", () => {
  it("encodes empty, short, and multi-chunk byte arrays", () => {
    assert.equal(bytesToBase64(new Uint8Array()), "");
    assert.equal(
      bytesToBase64(new TextEncoder().encode("hello")),
      btoa("hello"),
    );

    const large = new Uint8Array(40000);
    for (let i = 0; i < large.length; i++) {
      large[i] = i & 0xff;
    }
    const encoded = bytesToBase64(large);
    const decoded = atob(encoded);
    assert.equal(decoded.length, large.length);
    assert.equal(decoded.charCodeAt(0), 0);
    assert.equal(decoded.charCodeAt(39999), 39999 & 0xff);
  });
});

describe("createFaviconFetcher", () => {
  function mockResponse({
    ok = true,
    type = "basic",
    redirected = false,
    url = "https://example.com/favicon.ico",
    contentType = "image/png",
    bytes = new Uint8Array([137, 80, 78, 71]),
    contentLength,
  } = {}) {
    const headers = new Headers();
    if (contentType !== undefined) {
      headers.set("content-type", contentType);
    }
    if (contentLength !== undefined) {
      headers.set("content-length", String(contentLength));
    }

    return {
      ok,
      type,
      redirected,
      url,
      headers,
      body: createStream(bytes.length > 0 ? [bytes] : []),
    };
  }

  it("fetches same-origin icons with credentials omitted, manual redirects, and timeout signal", async () => {
    let seenUrl;
    let seenInit;
    const fetcher = createFaviconFetcher({
      fetchImpl: async (url, init) => {
        seenUrl = url;
        seenInit = init;
        return mockResponse({
          contentType: "image/png; charset=binary",
          bytes: new Uint8Array([1, 2, 3]),
        });
      },
    });

    const dataUrl = await fetcher(
      "https://example.com/favicon.ico",
      "https://example.com",
    );

    assert.equal(seenUrl, "https://example.com/favicon.ico");
    assert.equal(seenInit.redirect, "manual");
    assert.equal(seenInit.credentials, "omit");
    assert.ok(seenInit.signal instanceof AbortSignal);
    assert.equal(
      dataUrl,
      `data:image/png;base64,${bytesToBase64(new Uint8Array([1, 2, 3]))}`,
    );
  });

  it("blocks cross-origin requests before calling fetch", async () => {
    let called = false;
    const fetcher = createFaviconFetcher({
      fetchImpl: async () => {
        called = true;
        return mockResponse();
      },
    });

    assert.equal(
      await fetcher("https://evil.example/favicon.ico", "https://example.com"),
      null,
    );
    assert.equal(called, false);
  });

  it("blocks non-OK, opaqueredirect, redirected, cross-origin response.url, disallowed content-type, empty, and oversized responses", async () => {
    const cases = [
      mockResponse({ ok: false }),
      mockResponse({ type: "opaqueredirect" }),
      mockResponse({ redirected: true }),
      mockResponse({ url: "https://other.example/favicon.ico" }),
      mockResponse({ contentType: "text/html" }),
      mockResponse({ bytes: new Uint8Array() }),
      mockResponse({ bytes: new Uint8Array([1, 2, 3, 4, 5, 6]) }),
    ];

    for (const response of cases) {
      const fetcher = createFaviconFetcher({
        maxBytes: 5,
        fetchImpl: async () => response,
      });

      assert.equal(
        await fetcher("https://example.com/favicon.ico", "https://example.com"),
        null,
      );
    }
  });

  it("evicts the least-recently-used cache entry when maxCacheSize is reached", async () => {
    const fetched = [];
    const fetcher = createFaviconFetcher({
      maxCacheSize: 2,
      fetchImpl: async (url) => {
        fetched.push(url);
        return mockResponse({ url, bytes: new Uint8Array([1]) });
      },
    });

    await fetcher("https://example.com/a.ico", "https://example.com");
    await fetcher("https://example.com/b.ico", "https://example.com");
    // Refresh a.ico so b.ico becomes the oldest entry.
    await fetcher("https://example.com/a.ico", "https://example.com");
    // Adding c.ico should evict b.ico, not a.ico.
    await fetcher("https://example.com/c.ico", "https://example.com");

    assert.deepEqual(fetched, [
      "https://example.com/a.ico",
      "https://example.com/b.ico",
      "https://example.com/c.ico",
    ]);

    // a.ico is still cached; b.ico must be refetched.
    await fetcher("https://example.com/a.ico", "https://example.com");
    await fetcher("https://example.com/b.ico", "https://example.com");

    assert.deepEqual(fetched, [
      "https://example.com/a.ico",
      "https://example.com/b.ico",
      "https://example.com/c.ico",
      "https://example.com/b.ico",
    ]);
  });

  it("expires cached entries after cacheTtlMs", async () => {
    let currentTime = 1000;
    let fetchCount = 0;
    const fetcher = createFaviconFetcher({
      cacheTtlMs: 500,
      now: () => currentTime,
      fetchImpl: async (url) => {
        fetchCount++;
        return mockResponse({ url, bytes: new Uint8Array([fetchCount]) });
      },
    });

    const first = await fetcher(
      "https://example.com/favicon.ico",
      "https://example.com",
    );
    currentTime = 1499;
    const cached = await fetcher(
      "https://example.com/favicon.ico",
      "https://example.com",
    );
    assert.equal(cached, first);
    assert.equal(fetchCount, 1);

    currentTime = 1500;
    const refreshed = await fetcher(
      "https://example.com/favicon.ico",
      "https://example.com",
    );
    assert.notEqual(refreshed, first);
    assert.equal(fetchCount, 2);
  });
});
