const fs = require("fs");
const path = require("path");

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Referer": "https://www.xiaohongshu.com/",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

const URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/i;
const ALL_URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/gi;
const XHS_HOST_PATTERN = /(?:^|\.)(?:xiaohongshu\.com|xhslink\.com|rednote\.com)$/i;
const XHS_VIDEO_HOST_PATTERN = /(?:^|\.)xhscdn\.com$|(?:^|\.)(?:xiaohongshu|rednote)\.com$/i;
const FETCH_TIMEOUT_MS = 12000;
const CONFIG_PATH = path.resolve(process.cwd(), ".video-resolver-env.json");

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Range");
  res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, Content-Type");
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  setCorsHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function getRequestOrigin(req) {
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  const isLocalHost = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host || "");
  const proto = req.headers["x-forwarded-proto"] || (isLocalHost ? "http" : "https");
  return host ? `${proto}://${host}` : "";
}

function getFirstUrl(text) {
  const match = String(text || "").match(URL_PATTERN);
  return match ? match[0] : "";
}

function getAllUrls(text) {
  return String(text || "").match(ALL_URL_PATTERN) || [];
}

function requireResolverConfigured() {
  try {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    if (config && config.configured) {
      return;
    }
  } catch (error) {
    // Missing local config means the resolver environment has not been enabled.
  }

  throw new Error("Node 解析环境未配置，请先在视频页执行一键配置");
}

function sanitizeTitle(title, fallback) {
  const value = String(title || fallback || "xhs-video").trim();
  return value.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || fallback || "xhs-video";
}

function decodeEscapedText(value) {
  return String(value || "")
    .replace(/\\u0026/g, "&")
    .replace(/\\u002F/gi, "/")
    .replace(/\\\//g, "/")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'");
}

function isXhsHost(hostname) {
  return XHS_HOST_PATTERN.test(String(hostname || "").toLowerCase());
}

function isXhsUrl(url) {
  try {
    const parsed = new URL(url);
    return isXhsHost(parsed.hostname);
  } catch (error) {
    return false;
  }
}

function isXhsVideoHost(hostname) {
  return XHS_VIDEO_HOST_PATTERN.test(String(hostname || "").toLowerCase());
}

function getNoteId(url) {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/(?:explore|discovery\/item|item)\/([0-9a-zA-Z]+)/i);
    if (match && match[1]) {
      return match[1];
    }
    return parsed.searchParams.get("noteId")
      || parsed.searchParams.get("note_id")
      || parsed.searchParams.get("id")
      || "";
  } catch (error) {
    return "";
  }
}

function extractAssignedJson(html, marker) {
  const source = String(html || "");
  const markerIndex = source.indexOf(marker);
  if (markerIndex < 0) {
    return "";
  }

  const start = source.indexOf("{", markerIndex + marker.length);
  if (start < 0) {
    return "";
  }

  let depth = 0;
  let inString = false;
  let quote = "";
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === quote) {
        inString = false;
        quote = "";
      }
      continue;
    }

    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      continue;
    }
    if (char === "{") {
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }

  return "";
}

function parseLooseJson(raw) {
  if (!raw) {
    return null;
  }

  const normalized = String(raw)
    .replace(/([:\[,]\s*)undefined(?=\s*[,\]}])/g, "$1null")
    .replace(/([:\[,]\s*)NaN(?=\s*[,\]}])/g, "$1null");

  try {
    return JSON.parse(normalized);
  } catch (error) {
    return null;
  }
}

function getInitialState(html) {
  const raw = extractAssignedJson(html, "window.__INITIAL_STATE__");
  return parseLooseJson(raw);
}

function findNote(state, noteId) {
  const noteModule = state && state.note;
  const detailMap = noteModule && noteModule.noteDetailMap;
  if (!detailMap || typeof detailMap !== "object") {
    return null;
  }

  const keys = Object.keys(detailMap);
  const orderedKeys = noteId && detailMap[noteId] ? [noteId].concat(keys) : keys;

  for (const key of orderedKeys) {
    const entry = detailMap[key];
    const note = entry && (entry.note || entry.noteInfo || entry);
    if (note && note.video) {
      return note;
    }
  }

  for (const key of orderedKeys) {
    const entry = detailMap[key];
    const note = entry && (entry.note || entry.noteInfo || entry);
    if (note) {
      return note;
    }
  }

  return null;
}

function pickStreamUrl(video) {
  if (!video) {
    return "";
  }

  const stream = video.media && video.media.stream ? video.media.stream : {};
  const groups = [stream.h264, stream.h265, stream.av1, stream.h266].filter(Array.isArray);

  for (const group of groups) {
    const ranked = group
      .map((item) => ({
        url: item.masterUrl
          || (Array.isArray(item.backupUrls) && item.backupUrls[0])
          || item.url
          || "",
        score: Number(item.bitrate || item.size || (item.width && item.height ? item.width * item.height : 0)) || 0,
      }))
      .filter((item) => item.url)
      .sort((a, b) => b.score - a.score);

    if (ranked[0]) {
      return decodeEscapedText(ranked[0].url);
    }
  }

  const originKey = video.consumer && video.consumer.originVideoKey;
  if (originKey) {
    return `https://sns-video-bd.xhscdn.com/${String(originKey).replace(/^\/+/, "")}`;
  }

  if (video.url) {
    return decodeEscapedText(video.url);
  }

  return "";
}

function extractHtmlTitle(html) {
  const source = String(html || "");
  const patterns = [
    /<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i,
    /<meta\s+content=["']([^"']+)["']\s+property=["']og:title["']/i,
    /<meta\s+name=["']twitter:title["']\s+content=["']([^"']+)["']/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i,
  ];

  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match && match[1]) {
      return sanitizeTitle(decodeEscapedText(match[1]), "xhs-video");
    }
  }

  return "";
}

function extractFallbackVideoUrl(html) {
  const decoded = decodeEscapedText(html);
  const patterns = [
    /"masterUrl"\s*:\s*"(https?:\/\/[^"]+)"/i,
    /"url"\s*:\s*"(https?:\/\/[^"]+\.mp4[^"]*)"/i,
    /<meta[^>]+property=["']og:video(?::url|:secure_url)?["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video(?::url|:secure_url)?["']/i,
  ];

  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (match && match[1]) {
      const value = match[1].replace(/[),.;，。；、）]+$/g, "");
      if (/^https?:\/\//i.test(value)) {
        return value;
      }
    }
  }

  const keyMatch = decoded.match(/"originVideoKey"\s*:\s*"([^"]+)"/i);
  if (keyMatch && keyMatch[1]) {
    return `https://sns-video-bd.xhscdn.com/${keyMatch[1].replace(/^\/+/, "")}`;
  }

  return "";
}

function parseXhsNoteHtml(html, pageUrl, noteId) {
  const state = getInitialState(html);
  const note = findNote(state, noteId);
  const resolvedId = (note && (note.noteId || note.id)) || noteId || "";
  const videoUrl = pickStreamUrl(note && note.video) || extractFallbackVideoUrl(html);
  const isImageNote = Boolean(note && !note.video && Array.isArray(note.imageList) && note.imageList.length);
  const author = note && note.user
    ? (note.user.nickname || note.user.nickName || note.user.name || "")
    : "";
  const title = sanitizeTitle(
    (note && (note.title || note.desc)) || extractHtmlTitle(html),
    resolvedId ? `xhs_${resolvedId}` : "xhs-video"
  );

  return {
    noteId: resolvedId,
    title,
    author: String(author || ""),
    videoUrl,
    isImageNote,
  };
}

async function fetchPage(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      headers: HEADERS,
      redirect: "follow",
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`小红书页面请求失败：${response.status}`);
    }

    return {
      url: response.url,
      html: await response.text(),
    };
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("小红书页面请求超时");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveXhsShare(shareText) {
  const urls = getAllUrls(shareText);
  const inputUrl = urls.find((item) => isXhsUrl(item)) || getFirstUrl(shareText);
  if (!inputUrl || !isXhsUrl(inputUrl)) {
    throw new Error("未找到有效的小红书链接");
  }

  let page = await fetchPage(inputUrl);
  let noteId = getNoteId(page.url) || getNoteId(inputUrl);
  let parsed = parseXhsNoteHtml(page.html, page.url, noteId);

  if (!parsed.videoUrl && noteId && !page.html.includes("__INITIAL_STATE__")) {
    const fallbackUrl = `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`;
    try {
      page = await fetchPage(fallbackUrl);
      parsed = parseXhsNoteHtml(page.html, page.url, noteId);
    } catch (error) {
      // Keep the original error below when the fallback fetch also fails.
    }
  }

  if (!parsed.videoUrl) {
    const blocked = /\/404(?:[/?#]|$)/.test(page.url)
      || /error_code=300031/.test(page.url)
      || /error_code=300031/.test(page.html)
      || /当前笔记暂时无法浏览/.test(page.html);
    if (blocked) {
      throw new Error("小红书笔记无法访问（error_code=300031）：笔记可能已删除、设为私密，或分享链接缺少 xsec_token；请在 App 或网页重新复制完整分享链接");
    }
    throw new Error(parsed.isImageNote
      ? "这条小红书笔记是图文内容，没有可解析的视频"
      : "小红书页面没有返回可下载的视频地址，可能需要登录或链接已过期");
  }

  return {
    platform: "xiaohongshu",
    video_id: parsed.noteId || noteId || `xhs_${Date.now()}`,
    title: parsed.title,
    author: parsed.author,
    download_url: parsed.videoUrl,
    source: "xiaohongshu",
  };
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }

  if (!chunks.length) {
    return {};
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function proxyDownload(req, res) {
  const requestUrl = new URL(req.url, getRequestOrigin(req) || "http://localhost");
  const target = requestUrl.searchParams.get("url");
  const filename = sanitizeTitle(requestUrl.searchParams.get("filename"), "xhs-video") + ".mp4";

  if (!target || !/^https?:\/\//i.test(target)) {
    sendJson(res, 400, {
      status: "error",
      error: "缺少有效的视频下载地址",
    });
    return;
  }

  let targetHost = "";
  try {
    targetHost = new URL(target).hostname;
  } catch (error) {
    targetHost = "";
  }
  if (!isXhsVideoHost(targetHost)) {
    sendJson(res, 400, {
      status: "error",
      error: "视频地址不在允许的小红书资源域名内",
    });
    return;
  }

  const headers = {
    ...HEADERS,
    "Accept": "*/*",
    "Accept-Encoding": "identity",
  };
  const range = req.headers.range;
  if (range) {
    headers.Range = range;
  }

  const upstream = await fetch(target, {
    headers,
    redirect: "follow",
  });

  if (!upstream.ok || !upstream.body) {
    sendJson(res, upstream.status || 502, {
      status: "error",
      error: `视频下载失败：${upstream.status}`,
    });
    return;
  }

  res.statusCode = upstream.status;
  setCorsHeaders(res);
  res.setHeader("Content-Type", upstream.headers.get("content-type") || "video/mp4");
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(filename)}"`);
  res.setHeader("Cache-Control", "no-store");
  ["content-length", "content-range", "accept-ranges"].forEach((name) => {
    const value = upstream.headers.get(name);
    if (value) {
      res.setHeader(name, value);
    }
  });

  if (typeof upstream.body.pipe === "function") {
    upstream.body.pipe(res);
    return;
  }

  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      res.write(Buffer.from(value));
    }
    res.end();
  } catch (error) {
    res.destroy(error);
  }
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === "OPTIONS") {
      setCorsHeaders(res);
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === "GET") {
      await proxyDownload(req, res);
      return;
    }

    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      sendJson(res, 405, {
        status: "error",
        error: "Method Not Allowed",
      });
      return;
    }

    const body = await readJsonBody(req);
    requireResolverConfigured();
    const videoInfo = await resolveXhsShare(body.shareText || body.share_link || body.url || "");
    const origin = getRequestOrigin(req);
    const proxyPath = `/api/xhs/resolve?url=${encodeURIComponent(videoInfo.download_url)}&filename=${encodeURIComponent(videoInfo.video_id)}`;

    sendJson(res, 200, {
      status: "success",
      ...videoInfo,
      proxy_url: origin ? `${origin}${proxyPath}` : proxyPath,
      description: `视频标题: ${videoInfo.title}`,
      usage_tip: "download_url 是小红书视频直链；proxy_url 可用于同源下载和浏览器预览。",
    });
  } catch (error) {
    sendJson(res, 500, {
      status: "error",
      error: error && error.message ? error.message : "获取小红书视频下载链接失败",
    });
  }
};

module.exports.resolveXhsShare = resolveXhsShare;
module.exports.parseXhsNoteHtml = parseXhsNoteHtml;
module.exports.pickStreamUrl = pickStreamUrl;
module.exports.isXhsUrl = isXhsUrl;
module.exports.getNoteId = getNoteId;
module.exports.extractAssignedJson = extractAssignedJson;
