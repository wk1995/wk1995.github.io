import {
  DOUYIN_FEED_HEADERS,
  WECHAT_HEADERS,
  XHS_HEADERS,
  corsHeaders,
  isAllowedVideoContentType,
  json,
  openStreamWithRedirects,
  resolveRequestOrigin,
  sanitizeFilename,
} from "./shared.js";
import { resolvePlatform } from "./platforms.js";
import { buildChannelsBookmarklet } from "./platforms/wechat.js";

const DOUYIN_HOST_PATTERN = /(?:^|\.)(?:douyinvod\.com|douyin\.com|iesdouyin\.com|snssdk\.com|amemv\.com|zjcdn\.com|bytecdn\.cn|ibyteimg\.com|zcidclink\.com)$/i;
const XHS_HOST_PATTERN = /(?:^|\.)(?:xhscdn\.com|xiaohongshu\.com|rednote\.com)$/i;
const WECHAT_HOST_PATTERN = /(?:^|\.)(?:mpvideo\.qpic\.cn|vweixinf\.tc\.qq\.com|vv\.video\.qq\.com|video\.qq\.com|finder\.video\.qq\.com|channels\.weixin\.qq\.com)$/i;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 120;
const rateBuckets = new Map();

function proxyProfile(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (DOUYIN_HOST_PATTERN.test(hostname)) {
      return {
        headers: {
          ...DOUYIN_FEED_HEADERS,
          Referer: "https://www.douyin.com/",
        },
      };
    }
    if (XHS_HOST_PATTERN.test(hostname)) {
      return {
        headers: {
          ...XHS_HEADERS,
          Accept: "*/*",
        },
      };
    }
    if (WECHAT_HOST_PATTERN.test(hostname)) {
      return {
        headers: {
          ...WECHAT_HEADERS,
          Accept: "*/*",
        },
      };
    }
    return null;
  } catch (error) {
    return null;
  }
}

function isRateLimited(request) {
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const now = Date.now();
  const bucket = (rateBuckets.get(ip) || []).filter((stamp) => now - stamp < RATE_LIMIT_WINDOW_MS);
  if (bucket.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateBuckets.set(ip, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(ip, bucket);
  if (rateBuckets.size > 5000) {
    for (const [key, stamps] of rateBuckets) {
      if (!stamps.some((stamp) => now - stamp < RATE_LIMIT_WINDOW_MS)) {
        rateBuckets.delete(key);
      }
    }
  }
  return false;
}

async function proxyVideo(request, requestUrl, url, origin) {
  const profile = proxyProfile(url);
  if (!profile) {
    return json({ status: "error", error: "视频地址不在允许的资源域名内" }, 400, origin);
  }
  const headers = {
    ...profile.headers,
    "Accept-Encoding": "identity",
  };
  const range = request.headers.get("Range");
  if (range) {
    headers.Range = range;
  }

  const upstream = await openStreamWithRedirects(url, {
    headers,
  }, (candidate) => Boolean(proxyProfile(candidate)), 30000);

  if (!upstream.ok || !upstream.body) {
    return json({ status: "error", error: `视频下载失败：${upstream.status}` }, upstream.status || 502, origin);
  }

  if (!isAllowedVideoContentType(upstream.headers.get("content-type"))) {
    return json({ status: "error", error: "上游返回的不是视频内容" }, 502, origin);
  }

  const filename = sanitizeFilename(requestUrl.searchParams.get("filename"), "video") + ".mp4";
  const responseHeaders = corsHeaders(origin);
  ["content-type", "content-length", "content-range", "accept-ranges"].forEach((name) => {
    const value = upstream.headers.get(name);
    if (value) {
      responseHeaders[name] = value;
    }
  });
  responseHeaders["Content-Disposition"] = `attachment; filename="${encodeURIComponent(filename)}"`;
  responseHeaders["Cache-Control"] = "no-store";
  responseHeaders["X-Content-Type-Options"] = "nosniff";

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

function attachProxyUrl(requestUrl, candidate, index, platform) {
  if (!proxyProfile(candidate.download_url)) {
    return candidate;
  }
  const proxyUrl = new URL(requestUrl.origin);
  proxyUrl.searchParams.set("url", candidate.download_url);
  proxyUrl.searchParams.set("filename", candidate.video_id || `${platform}-video-${index + 1}`);
  return {
    ...candidate,
    proxy_url: proxyUrl.href,
  };
}

export default {
  async fetch(request, env) {
    const origin = resolveRequestOrigin(request, env);
    if (!origin) {
      return json({ status: "error", error: "来源站点未授权" }, 403, "https://wk1995.github.io");
    }
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }
    if (isRateLimited(request)) {
      return json({ status: "error", error: "请求过于频繁，请稍后再试" }, 429, origin);
    }

    const requestUrl = new URL(request.url);
    try {
      if ((request.method === "GET" || request.method === "HEAD") && requestUrl.searchParams.get("url")) {
        return await proxyVideo(request, requestUrl, requestUrl.searchParams.get("url"), origin);
      }
      if (request.method !== "POST") {
        return json({ status: "error", error: "Method Not Allowed" }, 405, origin);
      }

      const body = await request.json();
      const shareText = body.shareText || body.share_link || body.url || "";
      const resolved = await resolvePlatform(shareText, body.platform || "");

      if (resolved.kind === "single") {
        const video = resolved.video;
        const proxyUrl = new URL(requestUrl.origin);
        proxyUrl.searchParams.set("url", video.download_url);
        proxyUrl.searchParams.set("filename", video.video_id || `${resolved.platform}-video`);
        return json({
          status: "success",
          platform: resolved.platform,
          ...video,
          proxy_url: proxyUrl.href,
          description: `视频标题: ${video.title}`,
          usage_tip: "公网页面请使用 proxy_url 预览和下载；download_url 是平台直链。",
        }, 200, origin);
      }

      const result = resolved.result;
      const candidates = (result.candidates || []).map((candidate, index) => (
        attachProxyUrl(requestUrl, candidate, index, "wechat")
      ));
      const first = candidates[0];
      return json({
        status: candidates.length ? "success" : "partial",
        platform: "wechat",
        title: result.title,
        article_url: result.article_url,
        iframe_count: result.iframe_count,
        video_id: first && first.video_id,
        download_url: first && first.download_url,
        proxy_url: first && first.proxy_url,
        candidates,
        channels: result.channels || [],
        bookmarklet: buildChannelsBookmarklet(),
        helper_page: "/video/channels.html",
        warnings: result.warnings || [],
        description: `文章标题: ${result.title}`,
        usage_tip: candidates.length
          ? "candidates 包含微信公众号文章里识别到的视频资源；proxy_url 可用于同源下载和浏览器预览。"
          : "这篇文章嵌入的是视频号。打开 helper_page，或把 bookmarklet 拖到书签栏，在微信里打开文章后点一下即可取出播放地址，不需要 clone 项目。",
      }, 200, origin);
    } catch (error) {
      return json({
        status: "error",
        error: error && error.message ? error.message : "解析视频失败",
      }, 500, origin);
    }
  },
};
