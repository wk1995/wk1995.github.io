const DouyinData = (() => {
  const metrics = ["views", "likes", "comments", "saves", "shares"];
  const fields = ["id", "title", "author", "published", "category", ...metrics, "text", "caption"];
  const aliases = {
    views: ["views", "playCount", "viewCount", "playNum"],
    likes: ["likes", "diggCount", "likeCount", "diggNum"],
    comments: ["comments", "commentCount", "commentNum"],
    saves: ["saves", "collectCount", "favoriteCount", "collectNum"],
    shares: ["shares", "shareCount", "shareNum"],
  };

  // CLI responses may mix upstream PascalCase and snake_case fields.
  function lookup(object) {
    const values = new Map(Object.entries(object || {}).map(([key, value]) =>
      [key.replaceAll("_", "").toLowerCase(), value]));
    return (...keys) => {
      for (const key of keys) {
        const value = values.get(key.toLowerCase());
        if (value != null && value !== "") return value;
      }
    };
  }

  function date(value) {
    if (!value) return null;
    const n = Number(value);
    const result = new Date(!Number.isFinite(n) ? value : n < 1e11 ? n * 1000 : n > 1e14 ? n / 1000 : n);
    return Number.isNaN(result.getTime()) ? null : result;
  }

  function coverUrls(...sources) {
    const urls = new Set();
    for (const source of sources) {
      if (!source) continue;
      const list = typeof source === "string" || Array.isArray(source)
        ? source : lookup(source)("urlList", "url");
      for (const value of Array.isArray(list) ? list : [list]) {
        if (typeof value !== "string") continue;
        try {
          const url = new URL(value);
          // Imported JSON should not cause requests to arbitrary hosts on the local network.
          if (url.protocol === "https:" && !url.username && !url.password && !url.port
            && /(^|\.)(douyinpic|douyincdn|douyin|iesdouyin|byteimg|pstatp)\.com$/i.test(url.hostname)) {
            urls.add(url.href);
          }
        } catch { /* A cover URI without a full URL is not a usable image. */ }
        if (urls.size === 3) return [...urls];
      }
    }
    return [...urls];
  }

  function record(raw) {
    if (typeof raw === "string" || typeof raw === "number") raw = { id: raw };
    const outer = lookup(raw);
    const item = lookup(outer("itemInfo", "awemeInfo", "item", "aweme", "videoDetail") || raw);
    const base = lookup(item("baseInfo"));
    const video = lookup(item("videoInfo", "video"));
    const get = (...keys) => base(...keys) ?? item(...keys) ?? outer(...keys) ?? video(...keys);
    const id = String(get("itemId", "videoId", "awemeId", "id") ?? "");
    if (!/^[1-9]\d{0,18}$/.test(id)) return null;

    // RelatedUserInfo may also contain mentioned users. Match the post owner explicitly.
    const owner = get("openUserId");
    const related = Object.values(outer("relatedUserInfo") || {}).map(user => lookup(user)("baseInfo"));
    const author = get("author", "authorName", "nickname", "authorInfo")
      ?? related.find(user => owner && lookup(user)("openId") === owner);
    const images = get("images");
    const share = lookup(get("shareInfo"))("url") || "";
    const photo = get("kind") === "note" || /\/share\/(note|slides)\//.test(share) || !!images?.length;
    // Desc usually contains both the short ItemTitle and the full post caption.
    const description = String(get("desc", "description") || "").trim();
    const caption = String(get("caption") || "").trim();
    const result = {
      id,
      title: String(get("title", "itemTitle", "desc", "caption", "description", "videoTitle") || ""),
      caption: description.length >= caption.length ? description : caption,
      author: typeof author === "string" ? author : String(lookup(author)("nickname", "name") || ""),
      published: date(get("published", "createTime", "publishTime"))?.toISOString() || "",
      category: String(outer("category") || "").slice(0, 48),
      text: String(get("highQualityText", "text") || ""),
      kind: photo ? "note" : "video",
      covers: coverUrls(get("covers", "coverUrl"), video("cover", "originCover"), get("cover"), images?.[0]),
    };
    const stats = lookup(get("statistics", "stats", "stat", "statisticsInfo", "itemStats"));
    for (const metric of metrics) {
      const names = aliases[metric];
      const value = stats(...names, ...names.map(name => name + "I64")) ?? get(...names);
      result[metric] = /^\d+$/.test(value) ? Number(value) : null;
    }
    return result;
  }

  function page(data) {
    let cursor, more;
    for (let depth = 0; depth < 5 && data; depth++) {
      const get = lookup(data);
      if (Number(get("errNo"))) return null;
      cursor = get("cursor", "nextCursor", "maxCursor") ?? cursor;
      more = get("hasMore", "hasNext") ?? more;
      const ids = get("itemIds", "itemIdList", "videoIds", "awemeIds", "videoIdList");
      const list = Array.isArray(data) ? data : get("items", "itemList", "videos", "videoList", "awemeList",
        "collectList", "favorites", "list", "publishList", "videoInfoList", "itemInfoList", "videoItemList",
        "collectVideoList", "records");
      if (Array.isArray(list) || Array.isArray(ids)) {
        const entries = Array.isArray(list) ? list : [];
        const details = entries.map(record).filter(Boolean);
        // The CLI returns a full ordered ID list and sometimes only a subset of details.
        const ordered = Array.isArray(ids) ? ids.map(record).filter(Boolean) : [];
        const byId = new Map([...ordered, ...details].map(row => [row.id, row]));
        const rows = [...byId.values()];
        if ((entries.length || ids?.length) && !rows.length) return null;
        const next = ![0, "0", false, "false"].includes(more) && /^[1-9]\d{0,18}$/.test(cursor) ? String(cursor) : "";
        return { rows, next, skipped: entries.length - details.length };
      }
      data = get("data", "result", "response");
    }
    return null;
  }

  function transcript(data) {
    for (let depth = 0; depth < 5 && data; depth++) {
      const get = lookup(data);
      if (Number(get("errNo"))) return "";
      const text = get("highQualityText", "text");
      if (typeof text === "string" && text.trim()) return text.trim();
      data = get("data", "result", "response");
    }
    return "";
  }

  function merge(existing, incoming, append = false) {
    const map = new Map(existing.map(item => [item.id, item]));
    for (const item of incoming) {
      const prior = map.get(item.id);
      if (prior && !item.title && !item.caption && !item.author && !item.published && !item.covers?.length &&
          metrics.every(key => item[key] == null)) {
        map.set(item.id, { ...prior, text: item.text || prior.text, category: prior.category || item.category });
        continue;
      }
      map.set(item.id, {
        ...item, category: prior?.category || item.category, text: item.text || prior?.text || "",
        caption: item.caption || prior?.caption || "",
        covers: item.covers?.length ? item.covers : prior?.covers || [],
      });
    }
    if (append) return [...map.values()];
    return [...new Set([...incoming.map(row => row.id), ...map.keys()])].map(id => map.get(id));
  }

  function csv(rows) {
    const escape = value => {
      let cell = String(value ?? "");
      if (/^[\s]*[=+@-]|^[\t\r\n]/.test(cell)) cell = "'" + cell;
      return '"' + cell.replaceAll('"', '""') + '"';
    };
    return "\uFEFF" + [fields.join(","), ...rows.map(row => fields.map(key => escape(row[key])).join(","))].join("\r\n");
  }

  return { metrics, date, page, transcript, merge, csv };
})();
if (typeof module !== "undefined") module.exports = DouyinData;
