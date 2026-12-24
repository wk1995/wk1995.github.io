import { DOUYIN_FEED_HEADERS, DOUYIN_SHARE_HEADERS, firstUrl, sanitizeTitle } from "../shared.js";

const FEED_ENDPOINTS = [
  "https://aweme.snssdk.com/aweme/v1/feed/",
  "https://api.amemv.com/aweme/v1/feed/",
];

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
      const response = await fetch(feedUrl.href, { headers: DOUYIN_FEED_HEADERS });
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
    headers: DOUYIN_SHARE_HEADERS,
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

export async function resolveDouyinShare(shareText) {
  const inputUrl = firstUrl(shareText);
  if (!inputUrl || !isDouyinUrl(inputUrl)) {
    throw new Error("未找到有效的抖音分享链接");
  }
  const shareResponse = await fetch(inputUrl, {
    headers: DOUYIN_SHARE_HEADERS,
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
