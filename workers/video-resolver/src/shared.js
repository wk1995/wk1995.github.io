export const URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/i;
export const ALL_URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/gi;

export const DOUYIN_SHARE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/121.0.2277.107 Version/17.0 Mobile/15E148 Safari/604.1",
  Referer: "https://www.douyin.com/",
};

export const DOUYIN_FEED_HEADERS = {
  "User-Agent": "com.ss.android.ugc.aweme/270401 (Linux; U; Android 13; zh_CN; Pixel 7; Build/TQ3A.230901.001; Cronet/TTNetVersion)",
  Accept: "application/json",
};

export const XHS_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Referer: "https://www.xiaohongshu.com/",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

export const WECHAT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 MicroMessenger/8.0.47 Safari/604.1",
  Referer: "https://mp.weixin.qq.com/",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

export function firstUrl(text) {
  const match = String(text || "").match(URL_PATTERN);
  return match ? match[0] : "";
}

export function allUrls(text) {
  return String(text || "").match(ALL_URL_PATTERN) || [];
}

export function sanitizeTitle(title, fallback) {
  const value = String(title || fallback || "video").trim();
  return value.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || fallback || "video";
}

export function sanitizeFilename(value, fallback) {
  const base = String(value || fallback || "video").trim();
  return base.replace(/[\\/:*?"<>|\r\n]/g, "_").slice(0, 120) || fallback || "video";
}

export function decodeEscapedText(value) {
  return String(value || "")
    .replace(/\\u0026/g, "&")
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function isRedirectStatus(status) {
  return [301, 302, 303, 307, 308].includes(status);
}

async function fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, readMode) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
    clearTimeout(timer);
  }
}

export function fetchTextWithRedirects(url, options, isAllowedUrl, timeoutMs = 12000) {
  return fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, "text");
}

export function fetchJsonWithRedirects(url, options, isAllowedUrl, timeoutMs = 12000) {
  return fetchWithRedirects(url, options, isAllowedUrl, timeoutMs, "json");
}

export async function openStreamWithRedirects(url, options, isAllowedUrl, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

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
    return response;
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("目标页面请求超时");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function isAllowedVideoContentType(value) {
  const type = String(value || "").split(";")[0].trim().toLowerCase();
  if (!type) {
    return true;
  }
  return type.startsWith("video/")
    || type === "application/octet-stream"
    || type === "binary/octet-stream";
}

export function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type, Content-Disposition",
    Vary: "Origin",
  };
}

export function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || "https://wk1995.github.io")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function resolveRequestOrigin(request, env) {
  const allowed = allowedOrigins(env);
  const originHeader = request.headers.get("Origin");
  if (originHeader) {
    return allowed.includes(originHeader) ? originHeader : "";
  }
  const referer = request.headers.get("Referer");
  if (referer) {
    try {
      const origin = new URL(referer).origin;
      return allowed.includes(origin) ? origin : "";
    } catch (error) {
      return "";
    }
  }
  return "";
}

export function json(payload, status, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
