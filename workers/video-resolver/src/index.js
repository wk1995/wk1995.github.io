const SHARE_HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/121.0.2277.107 Version/17.0 Mobile/15E148 Safari/604.1",
  Referer: "https://www.douyin.com/",
};

const FEED_HEADERS = {
  "User-Agent": "com.ss.android.ugc.aweme/270401 (Linux; U; Android 13; zh_CN; Pixel 7; Build/TQ3A.230901.001; Cronet/TTNetVersion)",
  Accept: "application/json",
};

const FEED_ENDPOINTS = [
  "https://aweme.snssdk.com/aweme/v1/feed/",
  "https://api.amemv.com/aweme/v1/feed/",
];

const URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/i;
const VIDEO_HOST_PATTERN = /(?:^|\.)(?:douyinvod\.com|douyin\.com|iesdouyin\.com|snssdk\.com|amemv\.com|zjcdn\.com|bytecdn\.cn|ibyteimg\.com|zcidclink\.com)$/i;

function allowedOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "https://wk1995.github.io")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  if (!origin) {
    return allowed[0] || "*";
  }
  return allowed.includes(origin) ? origin : "";
}

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type",
    Vary: "Origin",
  };
}

function json(payload, status, origin) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function firstUrl(text) {
  const match = String(text || "").match(URL_PATTERN);
  return match ? match[0] : "";
}

function videoIdFromUrl(url) {
  const parsed = new URL(url);
  const parts = parsed.pathname.split("/").filter(Boolean);
  const marker = parts.findIndex((part) => part === "video" || part === "note");
  if (marker >= 0 && parts[marker + 1]) {
    return parts[marker + 1];
  }
  const numeric = parts.filter((part) => /^\d{8,}$/.test(part));
  return numeric[numeric.length - 1] || parts[parts.length - 1] || "";
}

function sanitizeTitle(title, fallback) {
  const value = String(title || fallback || "douyin-video").trim();
  return value.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || fallback || "douyin-video";
}

function pickVideoInfo(loaderData) {
  const preferred = ["video_(id)/page", "note_(id)/page"];
  for (const key of preferred) {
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
  const ranked = (video && Array.isArray(video.bit_rate) ? video.bit_rate : [])
    .map((item) => ({
      url: item && item.play_addr && item.play_addr.url_list && item.play_addr.url_list[0],
      score: Number(item && (item.bit_rate || (item.play_addr && item.play_addr.data_size))) || 0,
    }))
    .filter((item) => item.url)
    .sort((a, b) => b.score - a.score);

  return (ranked[0] && ranked[0].url)
    || (video && video.play_addr_h264 && video.play_addr_h264.url_list && video.play_addr_h264.url_list[0])
    || (video && video.play_addr && video.play_addr.url_list && video.play_addr.url_list[0])
    || (video && video.download_addr && video.download_addr.url_list && video.download_addr.url_list[0])
    || "";
}

async function resolveByFeed(videoId) {
  let lastError = null;
  for (const endpoint of FEED_ENDPOINTS) {
    try {
      const feedUrl = new URL(endpoint);
      feedUrl.searchParams.set("aweme_id", videoId);
      feedUrl.searchParams.set("aid", "1128");
      const response = await fetch(feedUrl.href, { headers: FEED_HEADERS });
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

async function resolveBySharePage(videoId) {
  const response = await fetch(`https://www.iesdouyin.com/share/video/${videoId}`, {
    headers: SHARE_HEADERS,
  });
  if (!response.ok) {
    throw new Error(`抖音视频页请求失败：${response.status}`);
  }
  const html = await response.text();
  const match = html.match(/window\._ROUTER_DATA\s*=\s*(.*?)<\/script>/s);
  if (!match || !match[1]) {
    throw new Error("从抖音 HTML 中解析视频信息失败");
  }
  const routerData = JSON.parse(match[1].trim());
  const info = pickVideoInfo(routerData.loaderData);
  const item = info && info.item_list && info.item_list[0];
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

async function resolveShare(shareText) {
  const inputUrl = firstUrl(shareText);
  if (!inputUrl) {
    throw new Error("未找到有效的抖音分享链接");
  }
  const shareResponse = await fetch(inputUrl, {
    headers: SHARE_HEADERS,
    redirect: "follow",
  });
  if (!shareResponse.ok) {
    throw new Error(`抖音分享链接请求失败：${shareResponse.status}`);
  }
  const videoId = videoIdFromUrl(shareResponse.url);
  if (!videoId) {
    throw new Error("无法从抖音跳转链接中提取视频 ID");
  }
  try {
    return await resolveByFeed(videoId);
  } catch (error) {
    return resolveBySharePage(videoId);
  }
}

function isAllowedVideoUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && VIDEO_HOST_PATTERN.test(parsed.hostname);
  } catch (error) {
    return false;
  }
}

async function proxyVideo(request, url, origin) {
  if (!isAllowedVideoUrl(url)) {
    return json({ status: "error", error: "视频地址不在允许的抖音资源域名内" }, 400, origin);
  }
  const headers = {
    ...FEED_HEADERS,
    Referer: "https://www.douyin.com/",
  };
  const range = request.headers.get("Range");
  if (range) {
    headers.Range = range;
  }
  const upstream = await fetch(url, { headers, redirect: "follow" });
  const responseHeaders = corsHeaders(origin);
  ["content-type", "content-length", "content-range", "accept-ranges"].forEach((name) => {
    const value = upstream.headers.get(name);
    if (value) {
      responseHeaders[name] = value;
    }
  });
  responseHeaders["Cache-Control"] = "no-store";
  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request, env) {
    const origin = allowedOrigin(request, env);
    if (!origin) {
      return json({ status: "error", error: "来源站点未授权" }, 403, "https://wk1995.github.io");
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const requestUrl = new URL(request.url);
    try {
      if (request.method === "GET" && requestUrl.searchParams.get("url")) {
        return await proxyVideo(request, requestUrl.searchParams.get("url"), origin);
      }
      if (request.method !== "POST") {
        return json({ status: "error", error: "Method Not Allowed" }, 405, origin);
      }

      const body = await request.json();
      const video = await resolveShare(body.shareText || body.share_link || body.url || "");
      const proxyUrl = new URL(requestUrl.origin);
      proxyUrl.searchParams.set("url", video.download_url);
      proxyUrl.searchParams.set("filename", video.video_id);
      return json({
        status: "success",
        ...video,
        proxy_url: proxyUrl.href,
        usage_tip: "公网页面请使用 proxy_url 预览和下载；download_url 是抖音直链。",
      }, 200, origin);
    } catch (error) {
      return json({
        status: "error",
        error: error && error.message ? error.message : "解析抖音视频失败",
      }, 500, origin);
    }
  },
};
