const fs = require("fs");
const path = require("path");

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
const VIDEO_HOST_PATTERN = /(?:^|\.)(?:douyinvod\.com|douyin\.com|iesdouyin\.com|snssdk\.com|amemv\.com|zjcdn\.com|bytecdn\.cn|ibyteimg\.com|zcidclink\.com)$/i;
const CONFIG_PATH = path.resolve(process.cwd(), ".video-resolver-env.json");

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  setCorsHeaders(res);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function setCorsHeaders(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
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

function getVideoIdFromUrl(url) {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/").filter(Boolean);
  const videoIndex = parts.findIndex((part) => part === "video" || part === "note");

  if (videoIndex >= 0 && parts[videoIndex + 1]) {
    return parts[videoIndex + 1];
  }

  return parts[parts.length - 1] || "";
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

async function resolveDouyinByFeed(videoId) {
  let lastError = null;

  for (const endpoint of FEED_ENDPOINTS) {
    try {
      const feedUrl = new URL(endpoint);
      feedUrl.searchParams.set("aweme_id", videoId);
      feedUrl.searchParams.set("aid", "1128");
      const response = await fetch(feedUrl.href, {
        headers: FEED_HEADERS,
      });
      if (!response.ok) {
        throw new Error(`抖音 feed 请求失败：${response.status}`);
      }

      const payload = await response.json();
      const list = Array.isArray(payload.aweme_list) ? payload.aweme_list : [];
      const item = list.find((entry) => String(entry && entry.aweme_id) === String(videoId)) || list[0];
      const playUrl = pickFeedPlayUrl(item && item.video);
      if (!item || !playUrl) {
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
  const pageResponse = await fetch(pageUrl, {
    headers: HEADERS,
  });
  if (!pageResponse.ok) {
    throw new Error(`抖音视频页请求失败：${pageResponse.status}`);
  }

  const html = await pageResponse.text();
  const match = html.match(/window\._ROUTER_DATA\s*=\s*(.*?)<\/script>/s);
  if (!match || !match[1]) {
    throw new Error("从抖音 HTML 中解析视频信息失败");
  }

  const routerData = JSON.parse(match[1].trim());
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
  const inputUrl = getFirstUrl(shareText);
  if (!inputUrl) {
    throw new Error("未找到有效的抖音分享链接");
  }

  const shareResponse = await fetch(inputUrl, {
    headers: HEADERS,
    redirect: "follow",
  });
  if (!shareResponse.ok) {
    throw new Error(`抖音分享链接请求失败：${shareResponse.status}`);
  }

  const videoId = getVideoIdFromUrl(shareResponse.url);
  if (!videoId) {
    throw new Error("无法从抖音跳转链接中提取视频 ID");
  }

  try {
    return await resolveDouyinByFeed(videoId);
  } catch (error) {
    return resolveDouyinBySharePage(videoId);
  }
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
  const filename = sanitizeTitle(requestUrl.searchParams.get("filename"), "douyin-video") + ".mp4";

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
  if (!VIDEO_HOST_PATTERN.test(targetHost)) {
    sendJson(res, 400, {
      status: "error",
      error: "视频地址不在允许的抖音资源域名内",
    });
    return;
  }

  const headers = {
    ...FEED_HEADERS,
    Referer: "https://www.douyin.com/",
    "Accept": "*/*",
    "Accept-Encoding": "identity",
  };
  if (req.headers.range) {
    headers.Range = req.headers.range;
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
    sendJson(res, 500, {
      status: "error",
      error: error && error.message ? error.message : "获取抖音无水印下载链接失败",
    });
  }
};

module.exports.resolveDouyinShare = resolveDouyinShare;
module.exports.resolveDouyinByFeed = resolveDouyinByFeed;
module.exports.resolveDouyinBySharePage = resolveDouyinBySharePage;
