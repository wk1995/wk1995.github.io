#!/usr/bin/env node

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const { URL } = require("url");

const root = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const lanFlag = args.includes("--lan") || process.env.LAN === "1";
const portArg = args.find((item) => /^\d+$/.test(item));
const port = Number(process.env.PORT || portArg || 8024);
const host = process.env.HOST || (lanFlag ? "0.0.0.0" : "127.0.0.1");
const PUBLIC_DIRS = new Set(["video", "assets"]);

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function getLanAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces();
  Object.values(interfaces).forEach((entries) => {
    (entries || []).forEach((entry) => {
      if (entry && entry.family === "IPv4" && !entry.internal) {
        addresses.push(entry.address);
      }
    });
  });
  return Array.from(new Set(addresses));
}

function send(res, status, body, type) {
  res.statusCode = status;
  res.setHeader("Content-Type", type || "text/plain; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(body);
}

const REMOTE_RESOLVE_ROUTES = {
  douyin: "api/douyin/resolve.js",
  xhs: "api/xhs/resolve.js",
  wechat: "api/wechat/resolve.js",
};

const SHARE_URL_PATTERN = /https?:\/\/[^\s"'<>，。；、)）]+/gi;

function detectPlatform(shareText, explicit) {
  const value = String(explicit || "").toLowerCase();
  if (value === "douyin") {
    return "douyin";
  }
  if (value === "xhs" || value === "xiaohongshu") {
    return "xhs";
  }
  if (value === "wechat" || value === "weixin" || value === "channels") {
    return "wechat";
  }

  const urls = String(shareText || "").match(SHARE_URL_PATTERN) || [];
  for (const raw of urls) {
    let hostname = "";
    try {
      hostname = new URL(raw).hostname.toLowerCase();
    } catch (error) {
      continue;
    }
    if (hostname === "douyin.com" || hostname.endsWith(".douyin.com") || hostname === "iesdouyin.com" || hostname.endsWith(".iesdouyin.com")) {
      return "douyin";
    }
    if (hostname === "xiaohongshu.com" || hostname.endsWith(".xiaohongshu.com") || hostname === "xhslink.com" || hostname.endsWith(".xhslink.com")) {
      return "xhs";
    }
    if (hostname === "weixin.qq.com" || hostname.endsWith(".weixin.qq.com") || hostname === "finder.video.qq.com" || hostname === "mpvideo.qpic.cn" || hostname.endsWith(".mpvideo.qpic.cn") || hostname === "vweixinf.tc.qq.com" || hostname === "vv.video.qq.com") {
      return "wechat";
    }
  }
  return "";
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

// 兼容公网页面（PUBLIC_VIDEO_RESOLVER）的 POST / 调用方式，与 Cloudflare Worker 保持一致
function handleRemoteResolve(req, res) {
  const chunks = [];
  let total = 0;
  let tooLarge = false;

  req.on("data", (chunk) => {
    total += chunk.length;
    if (total > 64 * 1024) {
      tooLarge = true;
      return;
    }
    chunks.push(chunk);
  });

  req.on("error", () => {
    if (!res.headersSent) {
      sendJson(res, 400, { status: "error", error: "Bad Request" });
    }
  });

  req.on("end", () => {
    if (tooLarge) {
      sendJson(res, 413, { status: "error", error: "请求体过大" });
      return;
    }

    const raw = Buffer.concat(chunks).toString("utf8");
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch (error) {
      sendJson(res, 400, { status: "error", error: "请求体不是合法 JSON" });
      return;
    }

    const platform = detectPlatform(body.shareText, body.platform);
    const routeFile = REMOTE_RESOLVE_ROUTES[platform];
    if (!routeFile) {
      sendJson(res, 400, { status: "error", error: "未识别链接所属平台，目前支持抖音、小红书、微信公众号与视频号" });
      return;
    }

    const replay = Readable.from([Buffer.from(raw, "utf8")]);
    replay.headers = req.headers;
    replay.method = req.method;
    replay.url = `/api/${platform}/resolve`;
    replay.socket = req.socket;
    replay.httpVersion = req.httpVersion;

    try {
      require(path.join(root, routeFile))(replay, res);
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { status: "error", error: "Internal Server Error" });
      }
    }
  });
}

function routeApi(req, res) {
  let parsed;
  try {
    parsed = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
  } catch (error) {
    send(res, 400, "Bad Request");
    return true;
  }

  if (parsed.pathname === "/" && req.method === "POST") {
    handleRemoteResolve(req, res);
    return true;
  }

  const apiRoutes = [
    {
      prefix: "/api/wechat/resolve",
      file: "api/wechat/resolve.js",
    },
    {
      prefix: "/api/douyin/resolve",
      file: "api/douyin/resolve.js",
    },
    {
      prefix: "/api/xhs/resolve",
      file: "api/xhs/resolve.js",
    },
    {
      prefix: "/api/video/env",
      file: "api/video/env.js",
    },
    {
      prefix: "/api/apps",
      file: "api/apps/index.js",
      exact: true,
    },
  ];

  const route = apiRoutes.find((candidate) => {
    const pathname = parsed.pathname;
    if (candidate.exact) {
      return pathname === candidate.prefix;
    }
    return pathname === candidate.prefix || pathname.startsWith(`${candidate.prefix}/`);
  });
  if (!route) {
    return false;
  }

  const handlerPath = path.join(root, route.file);
  require(handlerPath)(req, res);
  return true;
}

function resolveStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    return { status: 400, message: "Bad Request" };
  }

  if (decoded === "/" || decoded === "") {
    return { redirect: "/video/" };
  }

  const normalized = decoded.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((segment) => segment.startsWith("."))) {
    return { status: 403, message: "Forbidden" };
  }

  const isRootIndex = normalized === "/index.html";
  if (!isRootIndex && !PUBLIC_DIRS.has(segments[0])) {
    return { status: 404, message: "Not found" };
  }

  let filePath = path.resolve(root, `.${normalized}`);
  if (decoded.endsWith("/")) {
    filePath = path.join(filePath, "index.html");
  }

  const relative = path.relative(root, filePath);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    return { status: 403, message: "Forbidden" };
  }

  return { filePath };
}

function serveStatic(req, res, parsed) {
  const resolved = resolveStaticPath(parsed.pathname);
  if (resolved.redirect) {
    res.statusCode = 302;
    res.setHeader("Location", resolved.redirect);
    res.end();
    return;
  }
  if (resolved.status) {
    send(res, resolved.status, resolved.message || "Error");
    return;
  }

  fs.readFile(resolved.filePath, (error, content) => {
    if (error) {
      send(res, error.code === "ENOENT" ? 404 : 500, error.code === "ENOENT" ? "Not found" : "Internal Server Error");
      return;
    }

    if (req.method === "HEAD") {
      res.statusCode = 200;
      res.setHeader("Content-Type", mime[path.extname(resolved.filePath).toLowerCase()] || "application/octet-stream");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end();
      return;
    }

    send(res, 200, content, mime[path.extname(resolved.filePath).toLowerCase()] || "application/octet-stream");
  });
}

function createServer() {
  return http.createServer((req, res) => {
    try {
      if (routeApi(req, res)) {
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method Not Allowed");
        return;
      }

      let parsed;
      try {
        parsed = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
      } catch (error) {
        send(res, 400, "Bad Request");
        return;
      }
      serveStatic(req, res, parsed);
    } catch (error) {
      if (!res.headersSent) {
        send(res, 500, "Internal Server Error");
      } else {
        res.destroy();
      }
    }
  });
}

function startServer() {
  const server = createServer();
  let currentPort = port;

  function listen() {
    server.once("error", (error) => {
      if (error && error.code === "EADDRINUSE" && currentPort < port + 20) {
        currentPort += 1;
        listen();
        return;
      }
      console.error(error && error.stack ? error.stack : error);
      process.exitCode = 1;
    });

    server.listen(currentPort, host, () => {
      console.log(`Video resolver preview: http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${currentPort}/video/`);
      if (host === "0.0.0.0") {
        getLanAddresses().forEach((address) => {
          console.log(`Phone / LAN: http://${address}:${currentPort}/video/`);
        });
        console.log("Open the Phone / LAN URL on a phone connected to the same Wi-Fi.");
      } else {
        console.log("Use --lan or HOST=0.0.0.0 to allow opening from a phone on the same Wi-Fi.");
      }
      console.log("Use Ctrl+C to stop the server.");
    });
  }

  listen();
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createServer, resolveStaticPath, getLanAddresses };
