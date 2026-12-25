const fs = require("fs");
const path = require("path");
const {
  getRequestOrigin,
  setCorsHeaders,
  rejectUntrustedRequest,
  readJsonBody,
  fetchTextSafe,
  fetchJsonSafe,
  openStreamSafe,
  isAllowedVideoContentType,
  sanitizeFilename,
  pipeVideoResponse,
} = require("../video/http");

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/121.0.2277.107 Version/17.0 Mobile/15E148 Safari/604.1",
  "Referer": "https://www.douyin.com/",
};

const FEED_HEADERS = {
  "User-Agent": "com.ss.android.ugc.aweme/270401 (Linux; U; Android 13; zh_CN; Pixel 7; Build/TQ3A.230901.001; Cronet/TTNetVersion)",
  "Accept": "application/json",
};

const FEED_ENDPOINTS = [
  "https://aweme.snssdk.com/aweme/v1/feed/",
  "https://api.amemv.com/aweme/v1/feed/",
];

const URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/i;
const ALL_URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/gi;
const VIDEO_HOST_PATTERN = /(?:^|\.)(?:douyinvod\.com|douyin\.com|iesdouyin\.com|snssdk\.com|amemv\.com|zjcdn\.com|bytecdn\.cn|ibyteimg\.com|zcidclink\.com)$/i;
const FEED_HOST_PATTERN = /(?:^|\.)(?:snssdk\.com|amemv\.com)$/i;
const CONFIG_PATH = path.resolve(process.cwd(), ".video-resolver-env.json");

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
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

function isDouyinUrl(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === "v.douyin.com"
      || hostname.endsWith(".douyin.com")
      || hostname === "iesdouyin.com"
      || hostname.endsWith(".iesdouyin.com");
  } catch (error) {
    return false;
  }
}

function isDouyinApiUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && FEED_HOST_PATTERN.test(parsed.hostname.toLowerCase());
  } catch (error) {
    return false;
  }
}

function isDouyinVideoUrl(url) {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:")
      && VIDEO_HOST_PATTERN.test(parsed.hostname.toLowerCase());
  } catch (error) {
    return false;
  }
}

function getVideoIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const queryId = parsed.searchParams.get("modal_id")
      || parsed.searchParams.get("aweme_id")
      || parsed.searchParams.get("vid");
    if (queryId && /^\d{8,}$/.test(queryId)) {
      return queryId;
    }

    const parts = parsed.pathname.split("/").filter(Boolean);
    const marker = parts.findIndex((part) => part === "video" || part === "note" || part === "slides");
    if (marker >= 0 && parts[marker + 1] && /^\d{8,}$/.test(parts[marker + 1])) {
      return parts[marker + 1];
    }

    const numeric = parts.filter((part) => /^\d{8,}$/.test(part));
    return numeric[numeric.length - 1] || "";
  } catch (error) {
    return "";
  }
}

function sanitizeTitle(title, fallback) {
  const value = String(title || fallback || "douyin-video").trim();
  return value.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || fallback || "douyin-video";
}

function pickVideoInfo(loaderData) {
  const preferredKeys = ["video_(id)/page", "note_(id)/page"];
  for (const key of preferredKeys) {
    if (loaderData && loaderData[key] && loaderData[key].videoInfoRes) {
      return loaderData[key].videoInfoRes;
    }
  }

  for (const value of Object.values(loaderData || {})) {
    if (value && value.videoInfoRes) {
      return value.videoInfoRes;
    }
  }

  return null;
}

function pickFeedPlayUrl(video) {
  const bitRates = video && Array.isArray(video.bit_rate) ? video.bit_rate : [];
  const ranked = bitRates
    .map((item) => ({
      url: item && item.play_addr && item.play_addr.url_list && item.play_addr.url_list[0],
      score: Number(item && (item.bit_rate || item.play_addr && item.play_addr.data_size)) || 0,
    }))
    .filter((item) => item.url)
    .sort((a, b) => b.score - a.score);

  return ranked[0] && ranked[0].url
    || video && video.play_addr_h264 && video.play_addr_h264.url_list && video.play_addr_h264.url_list[0]
    || video && video.play_addr && video.play_addr.url_list && video.play_addr.url_list[0]
    || video && video.download_addr && video.download_addr.url_list && video.download_addr.url_list[0]
    || "";
}

function pickFeedItem(list, videoId) {
  const items = Array.isArray(list) ? list : [];
  const item = items.find((entry) => String(entry && entry.aweme_id) === String(videoId));
  if (!item) {
    throw new Error("抖音 feed 没有返回目标视频");
  }
  return item;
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

function parseRouterData(html) {
  const raw = extractAssignedJson(html, "window._ROUTER_DATA");
  if (!raw) {
    throw new Error("从抖音 HTML 中解析视频信息失败");
  }
  return JSON.parse(raw);
}

async function resolveDouyinByFeed(videoId) {
  let lastError = null;

  for (const endpoint of FEED_ENDPOINTS) {
    try {
      const feedUrl = new URL(endpoint);
      feedUrl.searchParams.set("aweme_id", videoId);
      feedUrl.searchParams.set("aid", "1128");
      const { response, data: payload } = await fetchJsonSafe(feedUrl.href, {
        headers: FEED_HEADERS,
      }, isDouyinApiUrl, 12000);
      if (!response.ok) {
        throw new Error(`抖音 feed 请求失败：${response.status}`);
      }

      const list = Array.isArray(payload && payload.aweme_list) ? payload.aweme_list : [];
      const item = pickFeedItem(list, videoId);
      const playUrl = pickFeedPlayUrl(item && item.video);
      if (!playUrl) {
        throw new Error("抖音 feed 没有返回可下载的视频地址");
      }

      return {
        video_id: String(item.aweme_id || videoId),
        title: sanitizeTitle(item.desc, `douyin_${videoId}`),
        download_url: playUrl.replace("playwm", "play"),
        source: "douyin-feed",
      };
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("抖音 feed 没有返回可下载的视频地址");
}

async function resolveDouyinBySharePage(videoId) {
  const pageUrl = `https://www.iesdouyin.com/share/video/${videoId}`;
  const { response: pageResponse, data: html } = await fetchTextSafe(pageUrl, {
    headers: HEADERS,
  }, isDouyinUrl, 12000);
  if (!pageResponse.ok) {
    throw new Error(`抖音视频页请求失败：${pageResponse.status}`);
  }

  const routerData = parseRouterData(html);
  const videoInfo = pickVideoInfo(routerData.loaderData);
  const item = videoInfo && videoInfo.item_list && videoInfo.item_list[0];
  const playUrl = item && item.video && item.video.play_addr
    && item.video.play_addr.url_list
    && item.video.play_addr.url_list[0];

  if (!playUrl) {
    throw new Error("抖音页面没有返回可下载的视频地址");
  }

  return {
    video_id: videoId,
    title: sanitizeTitle(item.desc, `douyin_${videoId}`),
    download_url: playUrl.replace("playwm", "play"),
    source: "douyin-share-page",
  };
}

async function resolveDouyinShare(shareText) {
  const inputUrl = getAllUrls(shareText).find((item) => isDouyinUrl(item)) || getFirstUrl(shareText);
  if (!inputUrl || !isDouyinUrl(inputUrl)) {
    throw new Error("未找到有效的抖音分享链接");
  }

  const { response: shareResponse } = await fetchTextSafe(inputUrl, {
    headers: HEADERS,
  }, isDouyinUrl, 12000);
  if (!shareResponse.ok) {
    throw new Error(`抖音分享链接请求失败：${shareResponse.status}`);
  }

  const videoId = getVideoIdFromUrl(shareResponse.url) || getVideoIdFromUrl(inputUrl);
  if (!videoId) {
    throw new Error("无法从抖音跳转链接中提取视频 ID");
  }

  try {
    return await resolveDouyinByFeed(videoId);
  } catch (error) {
    return resolveDouyinBySharePage(videoId);
  }
}

async function proxyDownload(req, res) {
  const requestUrl = new URL(req.url, getRequestOrigin(req) || "http://localhost");
  const target = requestUrl.searchParams.get("url");
  const filename = sanitizeFilename(requestUrl.searchParams.get("filename"), "douyin-video") + ".mp4";

  if (!target || !/^https?:\/\//i.test(target)) {
    sendJson(res, 400, {
      status: "error",
      error: "缺少有效的视频下载地址",
    });
    return;
  }

  if (!isDouyinVideoUrl(target)) {
    sendJson(res, 400, {
      status: "error",
      error: "视频地址不在允许的抖音资源域名内",
    });
    return;
  }

  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) {
      controller.abort();
    }
  };
  res.on("close", onClose);

  try {
    const headers = {
      ...FEED_HEADERS,
      Referer: "https://www.douyin.com/",
      "Accept": "*/*",
      "Accept-Encoding": "identity",
    };
    if (req.headers.range) {
      headers.Range = req.headers.range;
    }

    const { response: upstream, cleanup } = await openStreamSafe(target, {
      headers,
    }, isDouyinVideoUrl, 30000, controller.signal);

    try {
      if (!upstream.ok || !upstream.body) {
        sendJson(res, upstream.status || 502, {
          status: "error",
          error: `视频下载失败：${upstream.status}`,
        });
        return;
      }

      if (!isAllowedVideoContentType(upstream.headers.get("content-type"))) {
        sendJson(res, 502, {
          status: "error",
          error: "上游返回的不是视频内容",
        });
        return;
      }

      await pipeVideoResponse(req, res, upstream, filename);
    } finally {
      cleanup();
    }
  } catch (error) {
    if (!res.headersSent) {
      sendJson(res, 502, {
        status: "error",
        error: error && error.message ? error.message : "视频下载失败",
      });
    } else {
      res.destroy(error);
    }
  } finally {
    res.off("close", onClose);
  }
}

module.exports = async function handler(req, res) {
  try {
    if (rejectUntrustedRequest(req, res)) {
      return;
    }
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      res.statusCode = 204;
      res.end();
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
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
    const videoInfo = await resolveDouyinShare(body.shareText || body.share_link || body.url || "");
    const origin = getRequestOrigin(req);
    const proxyPath = `/api/douyin/resolve?url=${encodeURIComponent(videoInfo.download_url)}&filename=${encodeURIComponent(videoInfo.video_id)}`;

    sendJson(res, 200, {
      status: "success",
      ...videoInfo,
      proxy_url: origin ? `${origin}${proxyPath}` : proxyPath,
      description: `视频标题: ${videoInfo.title}`,
      usage_tip: "download_url 是抖音无水印直链；proxy_url 可用于同源下载和浏览器预览。",
    });
  } catch (error) {
    sendJson(res, error && error.statusCode ? error.statusCode : 500, {
      status: "error",
      error: error && error.message ? error.message : "获取抖音无水印下载链接失败",
    });
  }
};

module.exports.resolveDouyinShare = resolveDouyinShare;
module.exports.resolveDouyinByFeed = resolveDouyinByFeed;
module.exports.resolveDouyinBySharePage = resolveDouyinBySharePage;
module.exports.isDouyinUrl = isDouyinUrl;
module.exports.getVideoIdFromUrl = getVideoIdFromUrl;
module.exports.pickFeedItem = pickFeedItem;
module.exports.parseRouterData = parseRouterData;
module.exports.getRequestOrigin = getRequestOrigin;
