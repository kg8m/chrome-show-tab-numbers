const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_CACHE_SIZE = 100;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5000;

export function getSenderOrigin(sender) {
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

export function isAllowedFaviconUrl(urlString, senderOrigin) {
  if (
    typeof urlString !== "string" ||
    typeof senderOrigin !== "string" ||
    !senderOrigin ||
    senderOrigin === "null"
  ) {
    return false;
  }

  let url;
  try {
    url = new URL(urlString);
  } catch {
    return false;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return false;
  }

  return url.origin === senderOrigin;
}

export function resolveFaviconContentType(rawHeader) {
  const rawContentType =
    typeof rawHeader === "string"
      ? rawHeader.split(";")[0].trim().toLowerCase()
      : "";

  if (
    rawContentType.startsWith("text/") ||
    rawContentType === "application/json" ||
    rawContentType === "application/javascript" ||
    rawContentType.startsWith("application/xhtml")
  ) {
    return null;
  }

  if (
    !rawContentType ||
    rawContentType === "application/octet-stream" ||
    rawContentType === "binary/octet-stream"
  ) {
    return "image/x-icon";
  }

  return rawContentType;
}

export async function readResponseBytesWithLimit(response, maxBytes) {
  const contentLengthHeader = response.headers?.get("content-length");
  if (contentLengthHeader !== null && contentLengthHeader !== undefined) {
    const trimmed = contentLengthHeader.trim();
    if (trimmed !== "") {
      const contentLength = Number(trimmed);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        try {
          await response.body?.cancel?.();
        } catch {
          // Ignore cancellation errors on already-closed streams.
        }
        return null;
      }
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (!value || value.byteLength === 0) {
          continue;
        }

        const chunk =
          value instanceof Uint8Array
            ? value
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);

        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation errors.
          }
          return null;
        }

        chunks.push(chunk);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // Ignore lock release errors.
      }
    }

    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }

  if (typeof response.arrayBuffer === "function") {
    const bytes = new Uint8Array(await response.arrayBuffer());
    return bytes.byteLength > maxBytes ? null : bytes;
  }

  return null;
}

export function bytesToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = "";

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}

export function createFaviconFetcher({
  fetchImpl = fetch,
  maxBytes = DEFAULT_MAX_BYTES,
  maxCacheSize = DEFAULT_MAX_CACHE_SIZE,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const cache = new Map();

  return async function fetchFaviconAsDataUrl(urlString, senderOrigin) {
    if (!isAllowedFaviconUrl(urlString, senderOrigin)) {
      return null;
    }

    const url = new URL(urlString);
    const cached = cache.get(url.href);
    if (cached) {
      cache.delete(url.href);
      if (now() - cached.timestamp < cacheTtlMs) {
        cache.set(url.href, cached);
        return cached.dataUrl;
      }
    }

    const response = await fetchImpl(url.href, {
      redirect: "manual",
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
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

    const contentType = resolveFaviconContentType(
      response.headers?.get("content-type"),
    );
    if (!contentType) {
      return null;
    }

    const bytes = await readResponseBytesWithLimit(response, maxBytes);
    if (!bytes || bytes.length === 0) {
      return null;
    }

    const dataUrl = `data:${contentType};base64,${bytesToBase64(bytes)}`;

    cache.delete(url.href);
    if (maxCacheSize > 0) {
      if (cache.size >= maxCacheSize) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }
      cache.set(url.href, { dataUrl, timestamp: now() });
    }

    return dataUrl;
  };
}
