const fs = require("fs");
const path = require("path");
const {
  getRequestOrigin,
  setCorsHeaders,
  rejectUntrustedRequest,
  readJsonBody,
  fetchTextSafe,
  openStreamSafe,
  isAllowedVideoContentType,
  sanitizeFilename,
  pipeVideoResponse,
} = require("../video/http");

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 MicroMessenger/8.0.47 Safari/604.1",
  "Referer": "https://mp.weixin.qq.com/",
  "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
};

const URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/i;
const VIDEO_FILE_PATTERN = /\.(?:mp4|mov|m4v|webm|mkv|avi|ogv|ogg|3gp)(?:$|[?#])/i;
const VIDEO_HOST_PATTERN = /(?:^|\.)mpvideo\.qpic\.cn$|(?:^|\.)vweixinf\.tc\.qq\.com$|(?:^|\.)vv\.video\.qq\.com$|(?:^|\.)video\.qq\.com$|(?:^|\.)finder\.video\.qq\.com$/i;
const PLAYER_HOST_PATTERN = /(?:^|\.)mp\.weixin\.qq\.com$/i;
const CHANNELS_HOST_PATTERN = /(?:^|\.)channels\.weixin\.qq\.com$|(?:^|\.)finder\.video\.qq\.com$/i;
const FETCH_TIMEOUT_MS = 12000;
const MAX_IFRAMES = 16;
const MAX_CANDIDATES = 40;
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
  return String(text || "").match(/https?:\/\/[^\s"'<>，。；、)）]+/gi) || [];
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
  const value = String(title || fallback || "wechat-video").trim();
  return value.replace(/[\\/:*?"<>|]/g, "_").slice(0, 120) || fallback || "wechat-video";
}

function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (match, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (match, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function decodeEscapedText(value) {
  let output = decodeHtmlEntities(value);
  output = output.replace(/\\x([0-9a-fA-F]{2})/g, (match, code) => String.fromCharCode(parseInt(code, 16)));
  output = output.replace(/\\\//g, "/");
  output = output.replace(/\\u([0-9a-fA-F]{4})/g, (match, code) => String.fromCharCode(parseInt(code, 16)));
  return output;
}

function cleanRawUrl(rawUrl) {
  let value = decodeEscapedText(rawUrl).trim();
  value = value.replace(/^['"(]+|['")]+$/g, "");
  value = value.replace(/[),.;，。；、）\]}]+$/g, "");

  const hardStop = value.search(/(?:&lt;|<|\\n|\\r)/i);
  if (hardStop > 0) {
    value = value.slice(0, hardStop);
  }

  return value;
}

function normalizeUrl(rawUrl, baseUrl) {
  const decoded = cleanRawUrl(rawUrl);
  if (!decoded || /^(blob:|data:|javascript:)/i.test(decoded)) {
    return "";
  }

  try {
    return baseUrl ? new URL(decoded, baseUrl).href : new URL(decoded).href;
  } catch (error) {
    return "";
  }
}

function getUrlFileName(url) {
  try {
    const parsed = new URL(url);
    const lastPart = parsed.pathname.split("/").filter(Boolean).pop();
    return lastPart ? decodeURIComponent(lastPart) : "wechat-video.mp4";
  } catch (error) {
    return "wechat-video.mp4";
  }
}

function isWechatArticleUrl(url) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    return hostname === "mp.weixin.qq.com" || hostname.endsWith(".mp.weixin.qq.com");
  } catch (error) {
    return false;
  }
}

function isChannelsHost(hostname) {
  return CHANNELS_HOST_PATTERN.test(String(hostname || "").toLowerCase());
}

function isChannelsUrl(url) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === "weixin.qq.com" && /^\/sph\//i.test(parsed.pathname)) {
      return true;
    }
    return hostname === "channels.weixin.qq.com" || hostname.endsWith(".channels.weixin.qq.com");
  } catch (error) {
    return false;
  }
}

function isLikelyVideoUrl(url) {
  if (VIDEO_FILE_PATTERN.test(url)) {
    return true;
  }

  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    if (isChannelsHost(hostname) && /(?:stodownload|\.mp4(?:$|[?#])|videoUrl|playable_url)/i.test(`${parsed.pathname}${parsed.search}`)) {
      return true;
    }
    return VIDEO_HOST_PATTERN.test(hostname) && /(?:\/mpvideo\/|\/video\/|\/videoplayer|\/getmpvideo|\/getinfo|vid=|video_id=|wxv_|stodownload|encfilekey|\.mp4(?:$|[?#]))/i.test(parsed.href);
  } catch (error) {
    return false;
  }
}

function isLikelyPlayerUrl(url) {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    return PLAYER_HOST_PATTERN.test(hostname) && /(?:readtemplate|video_player|videoplayer|vid=|wxv_|srcid=)/i.test(parsed.href);
  } catch (error) {
    return false;
  }
}

function createCandidate(url, title, source, pageUrl, videoId, meta) {
  const candidateUrl = normalizeUrl(url, pageUrl);
  if (!candidateUrl || !isLikelyVideoUrl(candidateUrl)) {
    return null;
  }

  const details = getVideoDetails(candidateUrl);

  return {
    video_id: videoId || getVideoId(candidateUrl),
    title: sanitizeTitle(title, getUrlFileName(candidateUrl)),
    download_url: candidateUrl,
    source,
    quality: details.quality,
    ext: details.ext,
    confidence: meta && meta.confidence ? meta.confidence : "medium",
  };
}

function getVideoId(url) {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get("vid")
      || parsed.searchParams.get("wxv")
      || parsed.searchParams.get("video_id")
      || parsed.searchParams.get("srcid")
      || parsed.pathname.split("/").filter(Boolean).pop()
      || "";
  } catch (error) {
    return "";
  }
}

function getVideoDetails(url) {
  const details = {
    ext: "mp4",
    quality: "unknown",
  };

  try {
    const parsed = new URL(url);
    const file = parsed.pathname.split("/").pop() || "";
    const extMatch = file.match(/\.([a-z0-9]+)(?:$|[?#])/i);
    const qualityMatch = file.match(/\.f(\d+)\./i);
    if (extMatch) {
      details.ext = extMatch[1].toLowerCase();
    }
    if (qualityMatch) {
      details.quality = `f${qualityMatch[1]}`;
    }
  } catch (error) {
    return details;
  }

  return details;
}

function dedupeCandidates(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    if (!candidate || !candidate.download_url) {
      return false;
    }

    const key = getDedupeKey(candidate.download_url);
    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function getDedupeKey(url) {
  try {
    const parsed = new URL(url);
    ["token", "expires", "expire", "wxfrom", "scene"].forEach((key) => {
      parsed.searchParams.delete(key);
    });
    return parsed.href;
  } catch (error) {
    return url;
  }
}

function candidateRank(candidate) {
  const confidenceScore = {
    high: 30,
    medium: 20,
    low: 10,
  }[candidate.confidence] || 0;
  const qualityScore = (Number((candidate.quality || "").replace(/^f/i, "")) || 0) * 10;
  const sourceScore = candidate.source === "wechat-trans-info"
    ? 6
    : candidate.source === "wechat-script"
      ? 4
      : candidate.source === "wechat-attribute"
        ? 3
        : 0;

  return confidenceScore + qualityScore + sourceScore;
}

function extractTitle(html) {
  const patterns = [
    /<meta\s+property=["']og:title["']\s+content=["']([^"']+)["']/i,
    /<meta\s+name=["']twitter:title["']\s+content=["']([^"']+)["']/i,
    /var\s+msg_title\s*=\s*['"]([^'"]+)['"]/i,
    /<title[^>]*>([\s\S]*?)<\/title>/i,
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match && match[1]) {
      return sanitizeTitle(decodeEscapedText(match[1]), "wechat-video");
    }
  }

  return "wechat-video";
}

function extractAttributeUrls(html, pageUrl) {
  const candidates = [];
  const attrPattern = /\b(?:src|data-src|href|content|video_url|ori_url|url|mpurl|play_url)=["']([^"']+)["']/gi;
  let match;

  while ((match = attrPattern.exec(html)) !== null) {
    const url = normalizeUrl(match[1], pageUrl);
    if (url && isLikelyVideoUrl(url)) {
      candidates.push(createCandidate(url, getUrlFileName(url), "wechat-attribute", pageUrl, "", {
        confidence: "high",
      }));
    }
  }

  return candidates;
}

function extractScriptVideoUrls(html, pageUrl) {
  const candidates = [];
  const decoded = decodeEscapedText(html);
  const transInfoPattern = /window\.__mpVideoTransInfo\s*=\s*\[([\s\S]*?)\];/gi;
  let transMatch;

  while ((transMatch = transInfoPattern.exec(decoded)) !== null) {
    const block = transMatch[1];
    const blockUrlPattern = /\burl\s*:\s*\(?["']([^"']+)["']/gi;
    let blockUrlMatch;

    while ((blockUrlMatch = blockUrlPattern.exec(block)) !== null) {
      const url = normalizeUrl(blockUrlMatch[1], pageUrl);
      if (url && isLikelyVideoUrl(url)) {
        candidates.push(createCandidate(url, getUrlFileName(url), "wechat-trans-info", pageUrl, "", {
          confidence: "high",
        }));
      }
    }
  }

  const patterns = [
    {
      source: "wechat-script",
      pattern: /(?:video_url|play_url|mp_video_url|mpVideoUrl|videoUrl|playUrl|ori_url|source_url|content_url|url)\s*[:=]\s*\(?["']([^"']+)["']/gi,
    },
  ];

  patterns.forEach(({ source, pattern }) => {
    let match;
    while ((match = pattern.exec(decoded)) !== null) {
      const url = normalizeUrl(match[1], pageUrl);
      if (url && isLikelyVideoUrl(url)) {
        candidates.push(createCandidate(url, getUrlFileName(url), source, pageUrl, "", {
          confidence: source === "wechat-trans-info" ? "high" : "medium",
        }));
      }
    }
  });

  return candidates;
}

function extractTextUrls(html, pageUrl) {
  const candidates = [];
  const decoded = decodeEscapedText(html);
  const urlPattern = /https?:\/\/[^\s"'<>\\]+/gi;
  let match;

  while ((match = urlPattern.exec(decoded)) !== null) {
    const url = normalizeUrl(match[0], pageUrl);
    if (url && isLikelyVideoUrl(url)) {
      candidates.push(createCandidate(url, getUrlFileName(url), "wechat-html", pageUrl, "", {
        confidence: VIDEO_FILE_PATTERN.test(url) ? "medium" : "low",
      }));
    }
  }

  return candidates;
}

function readQuotedValue(source, key) {
  const pattern = new RegExp(`(?:["']${key}["']|\\b${key})\\s*[:=]\\s*["']([^"']+)["']`, "i");
  const match = String(source || "").match(pattern);
  return match && match[1] ? decodeEscapedText(match[1]).trim() : "";
}

function isChannelsEmbedBlock(block) {
  const value = String(block || "");
  return /channels|finder|视频号|mp-common-videosnap|videosnap|export_id|object_nonce_id|short_uri|sphid/i.test(value);
}

function extractChannelsCards(html, pageUrl) {
  const decoded = decodeEscapedText(html);
  const cards = [];
  const seen = new Set();
  const blockPattern = /<(?:mp-common-videosnap|mpvideosnap|section|div|a)\b[^>]*(?:data-(?:id|url|nickname|desc|headimgurl|username|nonceid|exportid)|channels|finder)[^>]*>/gi;
  let match;

  function pushCard(card) {
    if (!card) {
      return;
    }
    const key = [card.export_id, card.short_uri, card.share_url, card.title].filter(Boolean).join("|");
    if (!key || seen.has(key)) {
      return;
    }
    seen.add(key);
    cards.push(card);
  }

  while ((match = blockPattern.exec(decoded)) !== null) {
    const block = match[0];
    if (!isChannelsEmbedBlock(block) && !/mp-common-videosnap|mpvideosnap/i.test(block)) {
      continue;
    }

    const shareUrl = normalizeUrl(
      readQuotedValue(block, "data-url")
        || readQuotedValue(block, "url")
        || readQuotedValue(block, "share_url"),
      pageUrl
    );
    const exportId = readQuotedValue(block, "data-id")
      || readQuotedValue(block, "export_id")
      || readQuotedValue(block, "data-exportid");
    const shortUri = readQuotedValue(block, "short_uri")
      || readQuotedValue(block, "data-sphid")
      || (shareUrl.match(/\/sph\/([^/?#]+)/i) || [])[1]
      || "";

    pushCard({
      kind: "channels",
      title: sanitizeTitle(
        readQuotedValue(block, "data-desc") || readQuotedValue(block, "data-nickname") || readQuotedValue(block, "title"),
        "微信视频号"
      ),
      author: readQuotedValue(block, "data-nickname") || readQuotedValue(block, "nickname"),
      export_id: exportId,
      nonce_id: readQuotedValue(block, "data-nonceid") || readQuotedValue(block, "object_nonce_id"),
      short_uri: shortUri,
      share_url: shareUrl || (shortUri ? `https://weixin.qq.com/sph/${shortUri}` : ""),
      preview_url: shortUri
        ? `https://channels.weixin.qq.com/finder-preview/pages/sph?id=${encodeURIComponent(shortUri)}`
        : "",
      playable: false,
      reason: "channels-card",
    });
  }

  const scriptPattern = /(?:mp_video_info|video_snap_info|channels_info|finder_info)\s*[:=]\s*(\{[\s\S]{20,1200}?\})/gi;
  while ((match = scriptPattern.exec(decoded)) !== null) {
    const block = match[1];
    if (!isChannelsEmbedBlock(block)) {
      continue;
    }
    const shortUri = readQuotedValue(block, "short_uri") || (readQuotedValue(block, "url").match(/\/sph\/([^/?#]+)/i) || [])[1] || "";
    pushCard({
      kind: "channels",
      title: sanitizeTitle(readQuotedValue(block, "title") || readQuotedValue(block, "nickname"), "微信视频号"),
      author: readQuotedValue(block, "nickname"),
      export_id: readQuotedValue(block, "export_id") || readQuotedValue(block, "exportId"),
      nonce_id: readQuotedValue(block, "object_nonce_id") || readQuotedValue(block, "nonce_id"),
      short_uri: shortUri,
      share_url: normalizeUrl(readQuotedValue(block, "url") || readQuotedValue(block, "share_url"), pageUrl)
        || (shortUri ? `https://weixin.qq.com/sph/${shortUri}` : ""),
      preview_url: shortUri
        ? `https://channels.weixin.qq.com/finder-preview/pages/sph?id=${encodeURIComponent(shortUri)}`
        : "",
      playable: false,
      reason: "channels-script",
    });
  }

  return cards;
}

function extractIframeUrls(html, pageUrl) {
  const urls = [];
  const iframePattern = /<iframe\b[^>]*(?:data-src|src)=["']([^"']+)["'][^>]*>/gi;
  let match;

  while ((match = iframePattern.exec(html)) !== null) {
    const url = normalizeUrl(match[1], pageUrl);
    if (url && isLikelyPlayerUrl(url)) {
      urls.push(url);
    }
  }

  const vidPattern = /\b(?:data-mpvid|data-vid|vid|mpvid)=["']?(wxv_[0-9A-Za-z_-]+|[0-9A-Za-z_-]{10,})["']?/gi;
  while ((match = vidPattern.exec(html)) !== null) {
    urls.push(createPlayerUrl(match[1]));
  }

  const scriptVidPattern = /["'](?:vid|mpvid|video_id)["']?\s*[:=]\s*["'](wxv_[0-9A-Za-z_-]+|[0-9A-Za-z_-]{10,})["']/gi;
  while ((match = scriptVidPattern.exec(html)) !== null) {
    urls.push(createPlayerUrl(match[1]));
  }

  const wxvPattern = /\bwxv_[0-9A-Za-z_-]{8,}\b/gi;
  while ((match = wxvPattern.exec(html)) !== null) {
    urls.push(createPlayerUrl(match[0]));
  }

  const seen = new Set();
  return urls.filter(Boolean).filter((url) => {
    const videoId = getVideoId(url);
    const key = videoId ? `vid:${videoId}` : url;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function buildChannelsBookmarklet() {
  const script = `(function(){var urls=[];function add(value){if(!value)return;var text=String(value);text.replace(/https?:\\/\\/[^\\s"'<>\\\\]+/g,function(url){if(/mpvideo\\.qpic\\.cn|finder\\.video\\.qq\\.com|stodownload|\\.mp4(?:$|[?#])/i.test(url)){urls.push(url.replace(/\\\\u0026/g,"&").replace(/\\\\\\//g,"/"));}});};document.querySelectorAll("video").forEach(function(node){add(node.currentSrc||node.src);});document.querySelectorAll("script").forEach(function(node){add(node.textContent);});var unique=[];urls.forEach(function(url){if(unique.indexOf(url)<0)unique.push(url);});if(!unique.length){alert("还没有读到视频地址。先点一下文章里的视频让它开始播放，再点这个书签。");return;}prompt("视频地址（已复制第一条）",unique[0]);if(navigator.clipboard){navigator.clipboard.writeText(unique.join("\\n"));}})();`;
  return `javascript:${encodeURIComponent(script)}`;
}

function createPlayerUrl(videoId) {
  if (!videoId) {
    return "";
  }

  try {
    const iframeUrl = new URL("https://mp.weixin.qq.com/mp/readtemplate");
    iframeUrl.searchParams.set("t", "pages/video_player_tmpl");
    iframeUrl.searchParams.set("auto", "0");
    iframeUrl.searchParams.set("vid", videoId);
    return iframeUrl.href;
  } catch (error) {
    return "";
  }
}

function extractAllCandidates(html, pageUrl) {
  return [
    ...extractAttributeUrls(html, pageUrl),
    ...extractScriptVideoUrls(html, pageUrl),
    ...extractTextUrls(html, pageUrl),
  ];
}

function createPlayerFallbackCandidates(iframeUrls, title, pageUrl) {
  return iframeUrls.map((iframeUrl) => {
    const videoId = getVideoId(iframeUrl);
    if (!videoId) {
      return null;
    }

    return createCandidate(iframeUrl, title, "wechat-player", pageUrl, videoId, {
      confidence: "low",
    });
  });
}

function isProxyAllowedTarget(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return VIDEO_HOST_PATTERN.test(hostname) || isChannelsHost(hostname);
  } catch (error) {
    return false;
  }
}

function attachProxyUrls(req, candidates) {
  const origin = getRequestOrigin(req);
  return candidates.map((candidate, index) => {
    if (!isProxyAllowedTarget(candidate.download_url)) {
      return candidate;
    }
    const filename = candidate.video_id || `wechat-video-${index + 1}`;
    const proxyPath = `/api/wechat/resolve?url=${encodeURIComponent(candidate.download_url)}&filename=${encodeURIComponent(filename)}`;
    return {
      ...candidate,
      proxy_url: origin ? `${origin}${proxyPath}` : proxyPath,
    };
  });
}

async function fetchText(url, referer, timeoutMs) {
  const { response, data: html } = await fetchTextSafe(url, {
    headers: {
      ...HEADERS,
      Referer: referer || HEADERS.Referer,
    },
  }, isWechatArticleUrl, timeoutMs || FETCH_TIMEOUT_MS);

  if (!response.ok) {
    throw new Error(`微信公众号页面请求失败：${response.status}`);
  }

  return {
    url: response.url,
    html,
  };
}

function extractDirectVideoCandidates(shareText) {
  const decoded = decodeEscapedText(shareText);
  const matches = decoded.match(/https?:\/\/[^\s"'<>\\]+/gi) || [];
  const candidates = [];

  matches.forEach((rawUrl) => {
    const url = normalizeUrl(rawUrl, "");
    if (!url || !isLikelyVideoUrl(url)) {
      return;
    }
    const candidate = createCandidate(url, getUrlFileName(url), "wechat-direct", url, "", {
      confidence: "high",
    });
    if (candidate) {
      candidates.push(candidate);
    }
  });

  return dedupeCandidates(candidates).map((candidate, index) => ({
    ...candidate,
    title: index === 0 ? "微信视频" : `微信视频-${index + 1}`,
  }));
}

async function resolveWechatArticle(shareText) {
  const directCandidates = extractDirectVideoCandidates(shareText);
  if (directCandidates.length) {
    return {
      title: directCandidates[0].title,
      article_url: directCandidates[0].download_url,
      iframe_count: 0,
      warnings: [],
      channels: [],
      candidates: directCandidates,
    };
  }

  const inputUrl = getAllUrls(shareText).find((url) => isWechatArticleUrl(url) || isChannelsUrl(url))
    || getFirstUrl(shareText);
  if (!inputUrl || (!isWechatArticleUrl(inputUrl) && !isChannelsUrl(inputUrl))) {
    throw new Error("未找到有效的微信公众号文章或视频号链接");
  }

  if (isChannelsUrl(inputUrl) && !isWechatArticleUrl(inputUrl)) {
    const shortUri = (inputUrl.match(/\/sph\/([^/?#]+)/i) || [])[1]
      || (inputUrl.match(/[?&]id=([^&#]+)/i) || [])[1]
      || "";
    return {
      title: "微信视频号",
      article_url: inputUrl,
      iframe_count: 0,
      warnings: ["视频号直链需要在微信内打开页面后由浏览器解析，匿名接口不再返回可播放地址。"],
      channels: [{
        kind: "channels",
        title: "微信视频号",
        share_url: inputUrl,
        short_uri: shortUri,
        preview_url: shortUri
          ? `https://channels.weixin.qq.com/finder-preview/pages/sph?id=${encodeURIComponent(shortUri)}`
          : inputUrl,
        playable: false,
        reason: "channels-share",
      }],
      candidates: [],
    };
  }

  const article = await fetchText(inputUrl);
  const title = extractTitle(article.html);
  const iframeUrls = extractIframeUrls(article.html, article.url);
  const channels = extractChannelsCards(article.html, article.url);
  const candidates = extractAllCandidates(article.html, article.url);
  const warnings = [];

  const iframeList = iframeUrls.slice(0, MAX_IFRAMES);
  const deadline = Date.now() + 20000;
  let nextIframe = 0;

  async function fetchIframeBatch() {
    while (nextIframe < iframeList.length && Date.now() < deadline) {
      const iframeUrl = iframeList[nextIframe];
      nextIframe += 1;
      try {
        const iframe = await fetchText(iframeUrl, article.url, 8000);
        candidates.push(...extractAllCandidates(iframe.html, iframe.url));
      } catch (error) {
        warnings.push(`播放器页读取失败：${error.message || iframeUrl}`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, iframeList.length) }, fetchIframeBatch));

  const resolved = dedupeCandidates(candidates)
    .sort((a, b) => candidateRank(b) - candidateRank(a))
    .map((candidate, index) => ({
      ...candidate,
      title: index === 0 ? title : `${title}-${index + 1}`,
    }));

  if (!resolved.length && !channels.length) {
    throw new Error("没有在微信公众号文章中找到可识别的视频资源");
  }

  if (!resolved.length && channels.length) {
    warnings.push("文章里的视频是视频号卡片。微信不会在文章 HTML 中给出可播放直链，打开下方解析页即可在微信里取出地址，不必 clone 本仓库。");
  }

  return {
    title,
    article_url: article.url,
    iframe_count: iframeUrls.length,
    warnings,
    channels,
    candidates: resolved.slice(0, MAX_CANDIDATES),
  };
}

async function proxyDownload(req, res) {
  const requestUrl = new URL(req.url, getRequestOrigin(req) || "http://localhost");
  const target = requestUrl.searchParams.get("url");
  const filename = sanitizeFilename(requestUrl.searchParams.get("filename"), "wechat-video") + ".mp4";

  if (!target || !/^https?:\/\//i.test(target)) {
    sendJson(res, 400, {
      status: "error",
      error: "缺少有效的视频下载地址",
    });
    return;
  }

  if (!isProxyAllowedTarget(target)) {
    sendJson(res, 400, {
      status: "error",
      error: "视频地址不在允许的微信资源域名内",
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
      ...HEADERS,
      "Accept": "*/*",
      "Accept-Encoding": "identity",
    };
    if (req.headers.range) {
      headers.Range = req.headers.range;
    }

    const { response: upstream, cleanup } = await openStreamSafe(target, {
      headers,
    }, isProxyAllowedTarget, 30000, controller.signal);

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
    const result = await resolveWechatArticle(body.shareText || body.share_link || body.url || "");
    const candidates = attachProxyUrls(req, result.candidates);
    const first = candidates[0];
    const channels = result.channels || [];
    const bookmarklet = buildChannelsBookmarklet();

    sendJson(res, 200, {
      status: candidates.length ? "success" : "partial",
      title: result.title,
      article_url: result.article_url,
      iframe_count: result.iframe_count,
      video_id: first && first.video_id,
      download_url: first && first.download_url,
      proxy_url: first && first.proxy_url,
      candidates,
      channels,
      bookmarklet,
      helper_page: "/video/channels.html",
      warnings: result.warnings,
      description: `文章标题: ${result.title}`,
      usage_tip: candidates.length
        ? "candidates 包含微信公众号文章里识别到的视频资源；proxy_url 可用于同源下载和浏览器预览。"
        : "这篇文章嵌入的是视频号。打开 helper_page，或把 bookmarklet 拖到书签栏，在微信里打开文章后点一下即可取出播放地址，不需要 clone 项目。",
    });
  } catch (error) {
    sendJson(res, error && error.statusCode ? error.statusCode : 500, {
      status: "error",
      error: error && error.message ? error.message : "获取微信公众号视频资源失败",
    });
  }
};

module.exports.resolveWechatArticle = resolveWechatArticle;
module.exports.extractChannelsCards = extractChannelsCards;
module.exports.buildChannelsBookmarklet = buildChannelsBookmarklet;
module.exports.extractDirectVideoCandidates = extractDirectVideoCandidates;
module.exports.isLikelyVideoUrl = isLikelyVideoUrl;
module.exports.isWechatArticleUrl = isWechatArticleUrl;
module.exports.isChannelsUrl = isChannelsUrl;
module.exports.isProxyAllowedTarget = isProxyAllowedTarget;
module.exports.getRequestOrigin = getRequestOrigin;
