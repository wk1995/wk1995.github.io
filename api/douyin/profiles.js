const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const data = require("../../assets/douyin-data.js");

function fail(error, status = 400) {
  throw Object.assign(new Error(error), { publicError: error, status });
}

function privateDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(dir);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid())) fail("storage", 500);
  if (process.platform !== "win32") fs.chmodSync(dir, 0o700);
  return dir;
}

function createStore(root) {
  const { DatabaseSync } = require("node:sqlite");
  privateDirectory(root);
  const file = path.join(root, "profiles.sqlite");
  const db = new DatabaseSync(file);
  if (process.platform !== "win32") fs.chmodSync(file, 0o600);
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA secure_delete = ON;
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, group_name TEXT NOT NULL,
      owner TEXT, revision INTEGER NOT NULL DEFAULT 0, workspace TEXT NOT NULL DEFAULT '{}',
      summary TEXT NOT NULL DEFAULT '{}'
    );
    INSERT OR IGNORE INTO profiles (id, name, group_name) VALUES ('default', '默认账号', '');
  `);
  const locks = new Set();
  let sessionRoot;

  function get(id) {
    const row = db.prepare("SELECT id, name, group_name AS label, revision, owner FROM profiles WHERE id = ?").get(id);
    if (!row) fail("unknownProfile", 404);
    return row;
  }

  function list() {
    return db.prepare("SELECT id, name, group_name AS label, summary FROM profiles ORDER BY rowid").all()
      .map(row => ({ ...row, summary: JSON.parse(row.summary) }));
  }

  function edit(id, body) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!name || name.length > 40 || label.length > 24 || /[\x00-\x1f]/.test(name + label)) fail("invalidProfile");
    const exists = db.prepare("SELECT id FROM profiles WHERE name = ?").get(name);
    if (exists && exists.id !== id) fail("duplicate", 409);
    if (id) {
      get(id);
      db.prepare("UPDATE profiles SET name = ?, group_name = ? WHERE id = ?").run(name, label, id);
    } else {
      id = randomUUID();
      db.prepare("INSERT INTO profiles (id, name, group_name) VALUES (?, ?, ?)").run(id, name, label);
    }
    return { id, profiles: list() };
  }

  function load(id) {
    const row = db.prepare("SELECT revision, workspace FROM profiles WHERE id = ?").get(id);
    if (!row) fail("unknownProfile", 404);
    return { id, revision: row.revision, workspace: JSON.parse(row.workspace) };
  }

  function save(id, body) {
    get(id);
    const { revision, draft, videoId, videos, favorites } = body;
    if (!Number.isSafeInteger(revision) || typeof draft !== "string" || typeof videoId !== "string"
      || !Array.isArray(videos) || !Array.isArray(favorites)) fail("invalid");
    // Only normalized content is persisted. Exclude raw responses, credentials and QR codes.
    const workspace = { draft, videoId: videoId.slice(0, 19) };
    for (const key of ["videos", "favorites"]) {
      const page = data.page(body[key]);
      if (!page || page.skipped) fail("invalid");
      workspace[key] = page.rows;
    }
    const summary = { videos: videos.length, favorites: favorites.length, updated: Date.now() };
    for (const key of data.metrics) {
      const values = workspace.videos.map(row => row[key]).filter(n => n != null);
      if (values.length) summary[key] = values.reduce((sum, n) => sum + n, 0);
    }
    const result = db.prepare(`UPDATE profiles SET workspace = ?, summary = ?, revision = revision + 1
      WHERE id = ? AND revision = ?`).run(JSON.stringify(workspace), JSON.stringify(summary), id, revision);
    if (!result.changes) fail("conflict", 409);
    return { revision: revision + 1, summary };
  }

  // Bind a profile to the identity reported by the official CLI when available.
  function verify(id, auth) {
    if (!auth.open_id) return;
    const owner = createHash("sha256").update(String(auth.open_id)).digest("hex");
    db.prepare("UPDATE profiles SET owner = ? WHERE id = ? AND owner IS NULL").run(owner, id);
    if (get(id).owner !== owner) fail("identity", 409);
  }

  function environment(id) {
    get(id);
    if (id === "default") return process.env;
    // Only server-generated IDs are used as directory names. Never modify the parent environment.
    if (!/^[a-f0-9-]{36}$/.test(id)) fail("invalidProfile");
    if (!sessionRoot) sessionRoot = fs.mkdtempSync(path.join(root, "session-"));
    const dir = privateDirectory(path.join(sessionRoot, id));
    return { ...process.env, DOUYIN_OPEN_CLI_AUTH_DIR: dir };
  }

  function clear(id, remove) {
    get(id);
    if (remove && id === "default") fail("protected", 403);
    if (id !== "default" && sessionRoot) {
      fs.rmSync(path.join(sessionRoot, id), { recursive: true, force: true });
    }
    if (remove) {
      db.prepare("DELETE FROM profiles WHERE id = ?").run(id);
      return { profiles: list() };
    }
    db.prepare(`UPDATE profiles SET workspace = '{}', summary = '{}', owner = NULL, revision = revision + 1
      WHERE id = ?`).run(id);
    return load(id);
  }

  async function exclusive(id, task) {
    if (locks.has(id)) fail("busy", 409);
    locks.add(id);
    try { return await task(); } finally { locks.delete(id); }
  }

  function close() {
    db.close();
    if (sessionRoot) fs.rmSync(sessionRoot, { recursive: true, force: true });
  }

  return { get, list, edit, load, save, verify, environment, clear, exclusive, close };
}

// This module is cached even when the preview server reloads its route handler.
let store;
function profiles() {
  if (store) return store;
  const parent = process.platform === "win32" ? process.env.LOCALAPPDATA : os.homedir();
  store = createStore(path.join(parent || os.homedir(), ".wk1995-douyin"));
  process.once("exit", () => store.close());
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  return store;
}

module.exports = { profiles, createStore, fail };
