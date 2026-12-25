import {
  DOUYIN_FEED_HEADERS,
  DOUYIN_SHARE_HEADERS,
  allUrls,
  fetchJsonWithRedirects,
  fetchTextWithRedirects,
  firstUrl,
  sanitizeTitle,
} from "../shared.js";

const FEED_ENDPOINTS = [
  "https://aweme.snssdk.com/aweme/v1/feed/",
  "https://api.amemv.com/aweme/v1/feed/",
];
const FEED_HOST_PATTERN = /(?:^|\.)(?:snssdk\.com|amemv\.com)$/i;

export function isDouyinUrl(url) {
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

export function videoIdFromUrl(url) {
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

export function pickFeedItem(list, videoId) {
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

export function parseRouterData(html) {
  const raw = extractAssignedJson(html, "window._ROUTER_DATA");
  if (!raw) {
    throw new Error("从抖音 HTML 中解析视频信息失败");
  }
  return JSON.parse(raw);
}

async function resolveByFeed(videoId) {
  let lastError = null;
  for (const endpoint of FEED_ENDPOINTS) {
    try {
      const feedUrl = new URL(endpoint);
      feedUrl.searchParams.set("aweme_id", videoId);
      feedUrl.searchParams.set("aid", "1128");
      const { response, data: payload } = await fetchJsonWithRedirects(feedUrl.href, {
        headers: DOUYIN_FEED_HEADERS,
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

async function resolveBySharePage(videoId) {
  const { response, data: html } = await fetchTextWithRedirects(`https://www.iesdouyin.com/share/video/${videoId}`, {
    headers: DOUYIN_SHARE_HEADERS,
  }, isDouyinUrl, 12000);
  if (!response.ok) {
    throw new Error(`抖音视频页请求失败：${response.status}`);
  }
  const routerData = parseRouterData(html);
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

export async function resolveDouyinShare(shareText) {
  const inputUrl = allUrls(shareText).find((item) => isDouyinUrl(item)) || firstUrl(shareText);
  if (!inputUrl || !isDouyinUrl(inputUrl)) {
    throw new Error("未找到有效的抖音分享链接");
  }
  const { response: shareResponse } = await fetchTextWithRedirects(inputUrl, {
    headers: DOUYIN_SHARE_HEADERS,
  }, isDouyinUrl, 12000);
  if (!shareResponse.ok) {
    throw new Error(`抖音分享链接请求失败：${shareResponse.status}`);
  }
  const videoId = videoIdFromUrl(shareResponse.url) || videoIdFromUrl(inputUrl);
  if (!videoId) {
    throw new Error("无法从抖音跳转链接中提取视频 ID");
  }
  try {
    return await resolveByFeed(videoId);
  } catch (error) {
    return resolveBySharePage(videoId);
  }
}
