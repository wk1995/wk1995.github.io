#!/usr/bin/env node

const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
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

function routeApi(req, res) {
  let parsed;
  try {
    parsed = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
  } catch (error) {
    send(res, 400, "Bad Request");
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
