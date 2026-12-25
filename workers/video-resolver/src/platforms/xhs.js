import { XHS_HEADERS, allUrls, decodeEscapedText, fetchTextWithRedirects, sanitizeTitle } from "../shared.js";

const XHS_HOST_PATTERN = /(?:^|\.)(?:xiaohongshu\.com|xhslink\.com|rednote\.com)$/i;

export function isXhsUrl(url) {
  try {
    return XHS_HOST_PATTERN.test(new URL(url).hostname.toLowerCase());
  } catch (error) {
    return false;
  }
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

function findNote(state, noteId) {
  const detailMap = state && state.note && state.note.noteDetailMap;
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
  return video.url ? decodeEscapedText(video.url) : "";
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

export function parseXhsNoteHtml(html, pageUrl, noteId) {
  const state = parseLooseJson(extractAssignedJson(html, "window.__INITIAL_STATE__"));
  const note = findNote(state, noteId);
  const resolvedId = (note && (note.noteId || note.id)) || noteId || "";
  const isImageNote = Boolean(note && !note.video && Array.isArray(note.imageList) && note.imageList.length);
  const videoUrl = isImageNote
    ? ""
    : (pickStreamUrl(note && note.video) || extractFallbackVideoUrl(html));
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
  const { response, data: html } = await fetchTextWithRedirects(url, {
    headers: XHS_HEADERS,
  }, isXhsUrl, 12000);
  if (!response.ok) {
    throw new Error(`小红书页面请求失败：${response.status}`);
  }
  return {
    url: response.url,
    html,
  };
}

export async function resolveXhsShare(shareText) {
  const inputUrl = allUrls(shareText).find((item) => isXhsUrl(item));
  if (!inputUrl) {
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
    video_id: parsed.noteId || noteId || `xhs_${Date.now()}`,
    title: parsed.title,
    author: parsed.author,
    download_url: parsed.videoUrl,
    source: "xiaohongshu",
  };
}
