import {
  WECHAT_HEADERS,
  allUrls,
  decodeEscapedText,
  fetchTextWithRedirects,
  firstUrl,
  sanitizeTitle,
} from "../shared.js";

const VIDEO_FILE_PATTERN = /\.(?:mp4|mov|m4v|webm|mkv|avi|ogv|ogg|3gp)(?:$|[?#])/i;
const VIDEO_HOST_PATTERN = /(?:^|\.)mpvideo\.qpic\.cn$|(?:^|\.)vweixinf\.tc\.qq\.com$|(?:^|\.)vv\.video\.qq\.com$|(?:^|\.)video\.qq\.com$|(?:^|\.)finder\.video\.qq\.com$/i;
const PLAYER_HOST_PATTERN = /(?:^|\.)mp\.weixin\.qq\.com$/i;
const CHANNELS_HOST_PATTERN = /(?:^|\.)channels\.weixin\.qq\.com$|(?:^|\.)finder\.video\.qq\.com$/i;
const MAX_IFRAMES = 16;
const MAX_CANDIDATES = 40;

export function isWechatArticleUrl(url) {
  try {
    const hostname = new URL(url).hostname.toLowerCase();
    return hostname === "mp.weixin.qq.com" || hostname.endsWith(".mp.weixin.qq.com");
  } catch (error) {
    return false;
  }
}

export function isChannelsHost(hostname) {
  return CHANNELS_HOST_PATTERN.test(String(hostname || "").toLowerCase());
}

export function isChannelsUrl(url) {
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

export function isWechatCdnUrl(url) {
  try {
    const parsed = new URL(url);
    return VIDEO_HOST_PATTERN.test(parsed.hostname.toLowerCase())
      || isChannelsHost(parsed.hostname);
  } catch (error) {
    return false;
  }
}

export function isLikelyVideoUrl(url) {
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

function decodeAll(value) {
  let output = decodeHtmlEntities(value);
  output = output.replace(/\\x([0-9a-fA-F]{2})/g, (match, code) => String.fromCharCode(parseInt(code, 16)));
  output = output.replace(/\\\//g, "/");
  output = output.replace(/\\u([0-9a-fA-F]{4})/g, (match, code) => String.fromCharCode(parseInt(code, 16)));
  return output;
}

function cleanRawUrl(rawUrl) {
  let value = decodeAll(rawUrl).trim();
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
  const details = { ext: "mp4", quality: "unknown" };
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

function candidateRank(candidate) {
  const confidenceScore = { high: 30, medium: 20, low: 10 }[candidate.confidence] || 0;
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
      return sanitizeTitle(decodeAll(match[1]), "wechat-video");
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
      candidates.push(createCandidate(url, getUrlFileName(url), "wechat-attribute", pageUrl, "", { confidence: "high" }));
    }
  }
  return candidates;
}

function extractScriptVideoUrls(html, pageUrl) {
  const candidates = [];
  const decoded = decodeAll(html);
  const transInfoPattern = /window\.__mpVideoTransInfo\s*=\s*\[([\s\S]*?)\];/gi;
  let transMatch;
  while ((transMatch = transInfoPattern.exec(decoded)) !== null) {
    const blockUrlPattern = /\burl\s*:\s*\(?["']([^"']+)["']/gi;
    let blockUrlMatch;
    while ((blockUrlMatch = blockUrlPattern.exec(transMatch[1])) !== null) {
      const url = normalizeUrl(blockUrlMatch[1], pageUrl);
      if (url && isLikelyVideoUrl(url)) {
        candidates.push(createCandidate(url, getUrlFileName(url), "wechat-trans-info", pageUrl, "", { confidence: "high" }));
      }
    }
  }

  const pattern = /(?:video_url|play_url|mp_video_url|mpVideoUrl|videoUrl|playUrl|ori_url|source_url|content_url|url)\s*[:=]\s*\(?["']([^"']+)["']/gi;
  let match;
  while ((match = pattern.exec(decoded)) !== null) {
    const url = normalizeUrl(match[1], pageUrl);
    if (url && isLikelyVideoUrl(url)) {
      candidates.push(createCandidate(url, getUrlFileName(url), "wechat-script", pageUrl, "", { confidence: "medium" }));
    }
  }
  return candidates;
}

function extractTextUrls(html, pageUrl) {
  const candidates = [];
  const decoded = decodeAll(html);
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
  return match && match[1] ? decodeAll(match[1]).trim() : "";
}

function isChannelsEmbedBlock(block) {
  const value = String(block || "");
  return /channels|finder|视频号|mp-common-videosnap|videosnap|export_id|object_nonce_id|short_uri|sphid/i.test(value);
}

export function extractChannelsCards(html, pageUrl) {
  const decoded = decodeAll(html);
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

export function buildChannelsBookmarklet() {
  const script = `(function(){var urls=[];function add(value){if(!value)return;var text=String(value);text.replace(/https?:\\/\\/[^\\s"'<>\\\\]+/g,function(url){if(/mpvideo\\.qpic\\.cn|finder\\.video\\.qq\\.com|stodownload|\\.mp4(?:$|[?#])/i.test(url)){urls.push(url.replace(/\\\\u0026/g,"&").replace(/\\\\\\//g,"/"));}});};document.querySelectorAll("video").forEach(function(node){add(node.currentSrc||node.src);});document.querySelectorAll("script").forEach(function(node){add(node.textContent);});var unique=[];urls.forEach(function(url){if(unique.indexOf(url)<0)unique.push(url);});if(!unique.length){alert("还没有读到视频地址。先点一下文章里的视频让它开始播放，再点这个书签。");return;}prompt("视频地址（已复制第一条）",unique[0]);if(navigator.clipboard){navigator.clipboard.writeText(unique.join("\\n"));}})();`;
  return `javascript:${encodeURIComponent(script)}`;
}

function extractDirectVideoCandidates(shareText) {
  const decoded = decodeAll(shareText);
  const matches = decoded.match(/https?:\/\/[^\s"'<>\\]+/gi) || [];
  const candidates = [];
  matches.forEach((rawUrl) => {
    const url = normalizeUrl(rawUrl, "");
    if (!url || !isLikelyVideoUrl(url)) {
      return;
    }
    const candidate = createCandidate(url, getUrlFileName(url), "wechat-direct", url, "", { confidence: "high" });
    if (candidate) {
      candidates.push(candidate);
    }
  });
  return dedupeCandidates(candidates).map((candidate, index) => ({
    ...candidate,
    title: index === 0 ? "微信视频" : `微信视频-${index + 1}`,
  }));
}

async function fetchText(url, referer, timeoutMs) {
  const { response, data: html } = await fetchTextWithRedirects(url, {
    headers: {
      ...WECHAT_HEADERS,
      Referer: referer || WECHAT_HEADERS.Referer,
    },
  }, isWechatArticleUrl, timeoutMs || 12000);
  if (!response.ok) {
    throw new Error(`微信公众号页面请求失败：${response.status}`);
  }
  return {
    url: response.url,
    html,
  };
}

export function parseWechatArticleHtml(html, pageUrl) {
  const iframeUrls = extractIframeUrls(html, pageUrl);
  return {
    title: extractTitle(html),
    iframeUrls,
    channels: extractChannelsCards(html, pageUrl),
    candidates: [
      ...extractAttributeUrls(html, pageUrl),
      ...extractScriptVideoUrls(html, pageUrl),
      ...extractTextUrls(html, pageUrl),
    ],
  };
}

export async function resolveWechatShare(shareText) {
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

  const inputUrl = allUrls(shareText).find((url) => isWechatArticleUrl(url) || isChannelsUrl(url))
    || firstUrl(shareText);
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
  const parsed = parseWechatArticleHtml(article.html, article.url);
  const candidates = parsed.candidates.slice();
  const warnings = [];

  const iframeList = parsed.iframeUrls.slice(0, MAX_IFRAMES);
  const deadline = Date.now() + 20000;
  let nextIframe = 0;

  async function fetchIframeBatch() {
    while (nextIframe < iframeList.length && Date.now() < deadline) {
      const iframeUrl = iframeList[nextIframe];
      nextIframe += 1;
      try {
        const iframe = await fetchText(iframeUrl, article.url, 8000);
        const iframeParsed = parseWechatArticleHtml(iframe.html, iframe.url);
        candidates.push(...iframeParsed.candidates);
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
      title: index === 0 ? parsed.title : `${parsed.title}-${index + 1}`,
    }));

  if (!resolved.length && !parsed.channels.length) {
    throw new Error("没有在微信公众号文章中找到可识别的视频资源");
  }
  if (!resolved.length && parsed.channels.length) {
    warnings.push("文章里的视频是视频号卡片。微信不会在文章 HTML 中给出可播放直链，打开下方解析页即可在微信里取出地址，不必 clone 本仓库。");
  }

  return {
    title: parsed.title,
    article_url: article.url,
    iframe_count: parsed.iframeUrls.length,
    warnings,
    channels: parsed.channels,
    candidates: resolved.slice(0, MAX_CANDIDATES),
  };
}
