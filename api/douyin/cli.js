const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { homedir } = require("node:os");
const { profiles, fail } = require("./profiles.js");
const douyinArgs = require("../../assets/douyin-command.js");

function isLocal(req) {
  const { remoteAddress, localPort } = req.socket;
  const host = req.headers.host;
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remoteAddress)
    && ["127.0.0.1", "localhost", "[::1]"].some(name => host === `${name}:${localPort}`)
    && req.headers.origin === `http://${host}`
    && req.headers["x-wk-douyin"] === "1";
}

function readData(key, value, context) {
  if (/token|cookie|authorization|secret|credential/i.test(key)) return undefined;
  if (typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return context.source; // Node 22+ preserves the original digits.
  }
  return value;
}

// Only accept a local PNG path supplied by the CLI, never a browser-supplied path.
function loginResult(data, send) {
  if (data.status === "success") return send(200, { loggedIn: true });
  if (data.status !== "pending") return send(409, { error: "expired" });

  const pending = {
    pending: true,
    expiresAt: data.expires_at,
    retryAfter: Number(data.retry_after_seconds) || 2,
  };
  if (data.qr_image_path) {
    try {
      const file = data.qr_image_path;
      if (!path.isAbsolute(file) || !/\.png$/i.test(file)) throw new Error();
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error();
      const png = fs.readFileSync(file);
      if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error();
      pending.image = "data:image/png;base64," + png.toString("base64");
    } catch {
      return send(502, { error: "qrFailed" });
    }
  }
  send(200, pending);
}

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) fail("large", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString()) || {};
  } catch {
    fail("invalid");
  }
}

function execute(action, args, env) {
  // Desktop launchers may not inherit the terminal PATH.
  const bin = process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || homedir(), "douyin-open-cli", "bin")
    : path.join(homedir(), ".local", "bin");
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === "PATH") || "PATH";
  const childEnv = { ...env, [pathKey]: [env[pathKey], bin].filter(Boolean).join(path.delimiter) };
  const options = { env: childEnv, timeout: action === "update" ? 120000 : 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
  return new Promise((resolve, reject) => {
    execFile("douyin-open-cli", args, options, (error, stdout) => {
      try {
        if (error?.code === "ENOENT") fail("missing", 503);
        if (error?.killed) fail("timeout", 504);
        if (action === "version") {
          const version = stdout.trim().match(/^douyin-open-cli version ([\w.+-]+)$/);
          if (error || !version) fail("failed", 502);
          return resolve({ version: version[1] });
        }
        const result = JSON.parse(stdout, action === "status" ? undefined : readData);
        const apiCode = Number(result?.data?.err_no);
        if (action === "text" && Number.isSafeInteger(apiCode) && apiCode !== 0) {
          // Only expose a short API reason. CLI diagnostics may include private request data.
          const reason = result.data.err_msg;
          const apiMessage = typeof reason === "string" && reason.length <= 160 &&
            !/token|cookie|authorization|secret|credential|bearer|log_?id|https?:|[\r\n]|[\w-]{24,}/i.test(reason)
            ? reason.trim() : undefined;
          // 28001007 covers many invalid parameters. Only the endpoint's reason identifies ownership.
          const ownerOnly = apiCode === 28001007 && /只能查(?:询)?(?:自己|本人)的(?:视频|作品)/.test(apiMessage || "");
          throw Object.assign(new Error("Transcript unavailable"), {
            publicError: ownerOnly ? "ownVideoOnly" : "transcriptFailed",
            status: ownerOnly ? 403 : apiCode === 28001007 ? 400 : 502, apiCode, apiMessage,
          });
        }
        if (error || !result?.ok) {
          if (result?.error?.code === "AUTH_REQUIRED") fail("login", 401);
          if (/EXPIRED|CANCELLED/.test(result?.error?.code)) fail("expired", 409);
          fail("failed", 502);
        }
        if (result.data == null && action !== "logout") fail("failed", 502);
        resolve(result.data);
      } catch (err) {
        reject(err instanceof SyntaxError ? Object.assign(err, { publicError: "failed", status: 502 }) : err);
      }
    });
  });
}

async function douyinCli(req, res, getStore = profiles) {
  function send(status, payload) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    res.end(JSON.stringify(payload));
  }

  if (req.method !== "POST") return send(405, { error: "method" });
  if (!isLocal(req)) return send(403, { error: "localOnly" });

  const params = new URL(req.url, "http://localhost").searchParams;
  const action = params.get("action");
  const id = params.get("profile") ?? "default";
  if (["logout", "update", "remove", "reauth"].includes(action) && req.headers["x-wk-confirm"] !== action) {
    return send(403, { error: "confirmation" });
  }
  const args = douyinArgs(action, params.get("value"), params.get("min"), params.get("max"));
  if (!args && !["profiles", "create", "rename", "remove", "load", "save"].includes(action)) {
    return send(400, { error: "invalid" });
  }

  try {
    if (action === "version") return send(200, await execute(action, args, process.env));
    if (action === "update" || action === "check") {
      const { current_version, latest_version, update_available, updated } = await execute(action, args, process.env);
      return send(200, { current_version, latest_version, update_available, updated });
    }
    const store = getStore();
    if (action === "profiles") return send(200, { profiles: store.list() });
    if (action === "create") return send(201, store.edit(null, await bodyOf(req)));
    if (action === "load") return send(200, store.load(id));
    if (action === "rename") return send(200, store.edit(id, await bodyOf(req)));
    if (action === "save") return send(200, store.save(id, await bodyOf(req)));

    await store.exclusive(id, async () => {
      if (action === "remove") return send(200, store.clear(id, true));
      const env = store.environment(id);
      async function verify() {
        const auth = await execute("status", douyinArgs("status"), env);
        store.verify(id, auth);
        return auth;
      }
      if (action === "status") {
        const { logged_in, reauthorization_required, expires_at } = await verify();
        return send(200, { loggedIn: logged_in === true && !reauthorization_required, expiresAt: expires_at });
      }
      if (["videos", "favorites", "text"].includes(action)) await verify();
      const result = await execute(action, args, env);
      if (action === "logout") {
        const cleared = store.clear(id, false);
        return send(200, { loggedIn: false, revision: cleared.revision });
      }
      if (["begin", "complete", "reauth"].includes(action)) {
        if (result.status === "success") await verify();
        return loginResult(result, send);
      }
      send(200, { data: result });
    });
  } catch (error) {
    const code = error.code === "ERR_UNKNOWN_BUILTIN_MODULE" ? "sqlite" : "storage";
    send(error.status || 500, { error: error.publicError || code, apiCode: error.apiCode, apiMessage: error.apiMessage });
  }
}

module.exports = (req, res) => douyinCli(req, res);
module.exports.withStore = store => (req, res) => douyinCli(req, res, () => store);
