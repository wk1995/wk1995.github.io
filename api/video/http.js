const { Readable } = require("stream");
const { pipeline } = require("stream/promises");

function isLocalHostname(hostname) {
  const host = String(hostname || "").toLowerCase();
  return host === "localhost"
    || host === "127.0.0.1"
    || host === "[::1]"
    || host === "::1"
    || /^127\./.test(host)
    || /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

function getRequestOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const proto = req.headers["x-forwarded-proto"]
    || (req.socket && req.socket.encrypted ? "https" : "http");
  return host ? `${proto}://${host}` : "";
}

function isTrustedOrigin(req, origin) {
  if (!origin) {
    return true;
  }
  if (origin === "null") {
    return false;
  }

  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const originHost = parsed.hostname.toLowerCase();
    const requestHost = String(req.headers["x-forwarded-host"] || req.headers.host || "")
      .replace(/:\d+$/, "")
      .toLowerCase();
    return isLocalHostname(originHost) || (requestHost && originHost === requestHost);
  } catch (error) {
    return false;
  }
}

function setCorsHeaders(req, res) {
  const origin = req && req.headers ? req.headers.origin : "";
  if (origin && isTrustedOrigin(req, origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type, Content-Disposition");
}

function rejectUntrustedRequest(req, res) {
  const origin = req.headers.origin;
  const fetchSite = String(req.headers["sec-fetch-site"] || "").toLowerCase();
  if ((origin && !isTrustedOrigin(req, origin)) || fetchSite === "cross-site") {
    res.statusCode = 403;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({ status: "error", error: "来源站点未授权" }));
    return true;
  }
  return false;
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const error = new Error("请求体过大");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  if (!chunks.length) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function linkAbortSignal(externalSignal, controller) {
  if (!externalSignal) {
    return () => {};
  }
  if (externalSignal.aborted) {
    controller.abort();
    return () => {};
  }
  const onAbort = () => controller.abort();
  externalSignal.addEventListener("abort", onAbort, { once: true });
  return () => externalSignal.removeEventListener("abort", onAbort);
}

function isRedirectStatus(status) {
  return [301, 302, 303, 307, 308].includes(status);
}

async function fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, readMode, externalSignal) {
  const controller = new AbortController();
  const unlink = linkAbortSignal(externalSignal, controller);
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    let current = new URL(url).href;
    let response = null;

    for (let hop = 0; hop <= 5; hop += 1) {
      if (!isAllowedUrl(current)) {
        throw new Error("目标地址不在允许的域名内");
      }
      response = await fetch(current, {
        ...options,
        redirect: "manual",
        signal: controller.signal,
      });
      if (!isRedirectStatus(response.status)) {
        break;
      }
      const location = response.headers.get("location");
      if (!location) {
        break;
      }
      const next = new URL(location, current).href;
      if (!isAllowedUrl(next)) {
        throw new Error("重定向目标不在允许的域名内");
      }
      current = next;
      response = null;
    }

    if (!response || isRedirectStatus(response.status)) {
      throw new Error("重定向次数过多");
    }

    if (readMode === "text") {
      return { response, data: await response.text() };
    }
    if (readMode === "json") {
      return { response, data: await response.json() };
    }
    return { response, data: null };
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("目标页面请求超时");
    }
    throw error;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    unlink();
  }
}

async function fetchTextSafe(url, options, isAllowedUrl, timeoutMs = 12000) {
  return fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, "text");
}

async function fetchJsonSafe(url, options, isAllowedUrl, timeoutMs = 12000) {
  return fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, "json");
}

async function openStreamSafe(url, options, isAllowedUrl, timeoutMs, externalSignal) {
  const controller = new AbortController();
  const unlink = linkAbortSignal(externalSignal, controller);
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    let current = new URL(url).href;
    let response = null;

    for (let hop = 0; hop <= 5; hop += 1) {
      if (!isAllowedUrl(current)) {
        throw new Error("目标地址不在允许的域名内");
      }
      response = await fetch(current, {
        ...options,
        redirect: "manual",
        signal: controller.signal,
      });
      if (!isRedirectStatus(response.status)) {
        break;
      }
      const location = response.headers.get("location");
      if (!location) {
        break;
      }
      const next = new URL(location, current).href;
      if (!isAllowedUrl(next)) {
        throw new Error("重定向目标不在允许的域名内");
      }
      current = next;
      response = null;
    }

    if (!response || isRedirectStatus(response.status)) {
      throw new Error("重定向次数过多");
    }

    if (timer) {
      clearTimeout(timer);
    }
    return {
      response,
      cleanup: () => unlink(),
    };
  } catch (error) {
    if (timer) {
      clearTimeout(timer);
    }
    unlink();
    if (error && error.name === "AbortError") {
      throw new Error("目标页面请求超时");
    }
    throw error;
  }
}

function isAllowedVideoContentType(value) {
  const type = String(value || "").split(";")[0].trim().toLowerCase();
  if (!type) {
    return true;
  }
  return type.startsWith("video/")
    || type === "application/octet-stream"
    || type === "binary/octet-stream";
}

function sanitizeFilename(value, fallback) {
  const base = String(value || fallback || "video").trim();
  return base.replace(/[\\/:*?"<>|\r\n]/g, "_").slice(0, 120) || fallback || "video";
}

async function pipeVideoResponse(req, res, upstream, filename) {
  const contentType = upstream.headers.get("content-type") || "video/mp4";
  res.statusCode = upstream.status;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  ["content-length", "content-range", "accept-ranges"].forEach((name) => {
    const value = upstream.headers.get(name);
    if (value) {
      res.setHeader(name, value);
    }
  });

  if (req.method === "HEAD") {
    res.end();
    return;
  }

  if (!upstream.body) {
    res.end();
    return;
  }

  await pipeline(Readable.fromWeb(upstream.body), res);
}

module.exports = {
  isLocalHostname,
  getRequestOrigin,
  isTrustedOrigin,
  setCorsHeaders,
  rejectUntrustedRequest,
  readJsonBody,
  fetchTextSafe,
  fetchJsonSafe,
  openStreamSafe,
  isAllowedVideoContentType,
  sanitizeFilename,
  pipeVideoResponse,
};
