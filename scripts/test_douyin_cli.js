const assert = require("node:assert/strict");
const childProcess = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createStore } = require("../api/douyin/profiles.js");
const douyinArgs = require("../assets/douyin-command.js");

test("only accepts known commands with bounded, decimal parameters", () => {
  assert.deepEqual(douyinArgs("version"), ["--version"]);
  assert.deepEqual(douyinArgs("status"), ["auth", "status"]);
  assert.deepEqual(douyinArgs("videos", "1"), ["video", "list", "--count", "1"]);
  assert.deepEqual(douyinArgs("favorites", "30"), ["user", "favorites", "--count", "30"]);
  assert.deepEqual(douyinArgs("text", "9223372036854775807"), ["video", "text", "--video-id", "9223372036854775807"]);
  for (const value of [null, "0", "01", "31", "2.5", "10 --debug", "1e1"]) {
    assert.equal(douyinArgs("videos", value), null);
  }
  for (const value of ["0", "-1", "9223372036854775808", "xyz", "1; echo hi"]) {
    assert.equal(douyinArgs("text", value), null);
  }
  assert.equal(douyinArgs("auth login"), null);
});

test("local HTTP handler validates requests and limits returned data", async t => {
  let stdout;
  let failure;
  const cli = t.mock.method(childProcess, "execFile", (file, args, options, callback) => {
    assert.equal(file, "douyin-open-cli");
    assert.ok(!options.shell && options.timeout > 0);
    callback(failure, stdout, "private diagnostics");
  });
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "wk-profiles-"));
  const store = createStore(dbDir);
  t.after(() => {
    store.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  });
  const server = http.createServer(require("../api/douyin/cli.js").withStore(store));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  async function request(query, expected, headers = {}, method = "POST", payload) {
    const response = await fetch(origin + "/api/douyin/cli?" + query, {
      method, body: JSON.stringify(payload), headers: { Origin: origin, "X-WK-Douyin": "1", ...headers },
    });
    assert.equal(response.status, expected);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("access-control-allow-origin"), null);
    return response.json();
  }

  await request("action=status", 405, {}, "GET");
  await request("action=status", 403, { Origin: "https://example.com" });
  await request("action=status", 403, { "X-WK-Douyin": "" });
  await request("action=logout", 403);
  await request("action=reauth", 403);
  await request("action=remove", 403, { "X-WK-Confirm": "remove" });
  await request("action=status&profile=../oops", 404);
  await request("action=status&profile=", 404);
  await request("action=update", 403, { "X-WK-Confirm": "logout" });
  await request("action=unknown", 400);
  await request("action=videos&value=10&min=99&max=1", 400);
  await request("action=favorites&value=10&max=invalid", 400);
  await request("action=videos&value=42", 400);
  assert.equal(cli.mock.callCount(), 0);

  stdout = "douyin-open-cli version 1.0.12\n";
  assert.deepEqual(await request("action=version", 200), { version: "1.0.12" });
  stdout = '{"ok":true,"data":{"logged_in":true,"uid":"private"}}';
  assert.deepEqual(await request("action=status", 200), { loggedIn: true });
  stdout = '{"ok":true,"data":{"logged_in":true,"reauthorization_required":true}}';
  assert.deepEqual(await request("action=status", 200), { loggedIn: false });
  stdout = '{"ok":true,"data":{"items":[{"id":7123456789012345678,"access_token":"private"}]}}';
  assert.deepEqual(await request("action=videos&value=10", 200), {
    data: { items: [{ id: "7123456789012345678" }] },
  });
  assert.deepEqual(cli.mock.calls.at(-1).arguments[1], ["video", "list", "--count", "10"]);

  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wk-qr-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const file = path.join(temp, "code.png");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  fs.writeFileSync(file, Buffer.from(png, "base64"));
  stdout = JSON.stringify({ ok: true, data: { status: "pending", qr_image_path: file, private_key: "private" } });
  assert.deepEqual(await request("action=begin", 200), { pending: true, retryAfter: 2, image: "data:image/png;base64," + png });
  fs.writeFileSync(file, "invalid image");
  assert.deepEqual(await request("action=begin", 502), { error: "qrFailed" });
  stdout = '{"ok":true,"data":{"status":"pending","retry_after_seconds":3,"verification_url":"private"}}';
  assert.deepEqual(await request("action=begin", 200), { pending: true, retryAfter: 3 });
  assert.deepEqual(cli.mock.calls.at(-1).arguments[1], ["auth", "login", "--begin"]);
  stdout = '{"ok":true,"data":{"status":"success","access_token":"private"}}';
  assert.deepEqual(await request("action=complete", 200), { loggedIn: true });
  assert.deepEqual(await request("action=logout", 200, { "X-WK-Confirm": "logout" }), { loggedIn: false, revision: 1 });
  const create = name => request("action=create", 201, {}, "POST", { name, label: "工作" });
  const a = (await create("账号 A")).id;
  const b = (await create("账号 B")).id;
  await request("action=create", 409, {}, "POST", { name: "账号 A" });
  const profileCall = (id, action, expected = 200, body) =>
    request("action=" + action + "&profile=" + id, expected, { "X-WK-Confirm": action }, "POST", body);
  stdout = '{"ok":true,"data":{"logged_in":true,"open_id":"account-A"}}';
  await profileCall(a, "status");
  const authDir = () => cli.mock.calls.at(-1).arguments[2].env.DOUYIN_OPEN_CLI_AUTH_DIR;
  const aDir = authDir();
  assert.ok(aDir.startsWith(dbDir));
  stdout = '{"ok":true,"data":{"logged_in":true,"open_id":"account-B"}}';
  await profileCall(b, "status");
  assert.notEqual(authDir(), aDir);
  await profileCall(a, "status", 409);
  assert.equal(authDir(), aDir);
  await request("action=status", 200);
  assert.equal(authDir(), process.env.DOUYIN_OPEN_CLI_AUTH_DIR);
  const content = { revision: 0, draft: "A", videoId: "123", videos: [{ id: "123", likes: 2, access_token: "private" }], favorites: [] };
  await profileCall(a, "save", 200, content);
  await profileCall(a, "save", 409, content);
  assert.equal((await profileCall(b, "load")).workspace.draft, undefined);
  assert.equal((await profileCall(a, "load")).workspace.draft, "A");
  assert.ok(!JSON.stringify(await profileCall(a, "load")).includes("private"));
  const profiles = (await request("action=profiles", 200)).profiles;
  assert.equal(profiles.find(p => p.id === a).summary.likes, 2);
  assert.ok(!JSON.stringify(profiles).includes("account-A"));
  await profileCall(a, "rename", 200, { name: "账号 C", label: "新分组" });
  await profileCall(b, "logout");
  assert.ok(fs.existsSync(aDir));
  assert.equal((await profileCall(a, "load")).workspace.draft, "A");
  await profileCall(a, "remove");
  assert.ok(!fs.existsSync(aDir));
  await profileCall(a, "status", 404);
  stdout = '{"ok":true,"data":{"latest_version":"1.2.3","updated":true}}';
  assert.deepEqual(await request("action=update", 200, { "X-WK-Confirm": "update" }), { latest_version: "1.2.3", updated: true });
  assert.deepEqual(cli.mock.calls.at(-1).arguments[1], ["self", "update"]);
  await request("action=favorites&value=5&min=1000000&max=2000000", 200);
  assert.deepEqual(cli.mock.calls.at(-1).arguments[1], ["user", "favorites", "--count", "5", "--min-time", "1000000", "--max-time", "2000000"]);

  failure = { code: 1 };
  for (const [err_no, err_msg, status, expected] of [
    [28001007, "只能查自己的视频", 403, { error: "ownVideoOnly", apiCode: 28001007, apiMessage: "只能查自己的视频" }],
    [28001007, "视频 ID 无效", 400, { error: "transcriptFailed", apiCode: 28001007, apiMessage: "视频 ID 无效" }],
    [28001007, undefined, 400, { error: "transcriptFailed", apiCode: 28001007 }],
    [28001008, "access_token过期", 502, { error: "transcriptFailed", apiCode: 28001008 }],
    ["1234", "作品不可用", 502, { error: "transcriptFailed", apiCode: 1234, apiMessage: "作品不可用" }],
    [1234, "access_token=private", 502, { error: "transcriptFailed", apiCode: 1234 }],
  ]) {
    cli.mock.mockImplementationOnce((file, args, options, callback) => {
      assert.deepEqual(args, ["auth", "status"]);
      callback(null, '{"ok":true,"data":{"logged_in":true}}');
    });
    stdout = JSON.stringify({ ok: false, data: { err_no, err_msg, log_id: "private" },
      error: { code: "API_ERROR", message: "private", details: "private" } });
    assert.deepEqual(await request("action=text&value=123", status), expected);
    assert.deepEqual(cli.mock.calls.at(-1).arguments[1], ["video", "text", "--video-id", "123"]);
  }
  stdout = '{"ok":false,"error":{"code":"AUTH_REQUIRED","details":"private"}}';
  assert.deepEqual(await request("action=favorites&value=10", 401), { error: "login" });
  stdout = "invalid";
  assert.deepEqual(await request("action=status", 502), { error: "failed" });
  failure = { code: "ENOENT" };
  assert.deepEqual(await request("action=version", 503), { error: "missing" });
  failure = { killed: true };
  assert.deepEqual(await request("action=status", 504), { error: "timeout" });
});

const data = require("../assets/douyin-data.js");

test("normalizes list variants without inventing missing metrics", () => {
  const page = data.page({ data: { Cursor: "1780000000000", HasMore: true, ItemList: [
    { ItemId: "7555555555555555555", Title: "One", Statistics: { DiggCount: 0, PlayCount: 46 }, CreateTime: 1700000000 },
    { aweme_id: "2", desc: "Two", author: { nickname: "张三" }, high_quality_text: "sample" },
  ] } });
  assert.equal(page.next, "1780000000000");
  assert.equal(page.rows[0].views, 46);
  assert.equal(page.rows[0].likes, 0);
  assert.equal(page.rows[0].published, "2023-11-14T22:13:20.000Z");
  assert.equal(page.rows[1].author, "张三");
  assert.equal(page.rows[1].likes, null);
  assert.deepEqual(data.page({ items: page.rows }).rows, page.rows);
  assert.equal(data.transcript({ Data: { HighQualityText: "hello" } }), "hello");
  assert.equal(data.page({ data: { unexpected: true } }), null);
  assert.equal(data.page({ ItemIds: ["1", "2"], has_more: false, cursor: "432" }).next, "");
});

test("refresh deduplicates and maintains local categories, CSV protects formula-like titles", () => {
  const old = data.page([{ id: "2", category: "tech" }, "3"]).rows;
  const fresh = data.page(["1", { id: "2", title: '=1,"hello"' }]).rows;
  const merged = data.merge(old, fresh);
  assert.deepEqual(merged.map(item => item.id), ["1", "2", "3"]);
  assert.equal(merged[1].category, "tech");
  assert.match(data.csv(merged), /"'=1,""hello"""/);
});

test("post captions stay separate from spoken transcripts across refreshes", () => {
  const caption = "正文\n第二段 #发布话题";
  const transcript = "这是一段口播";
  const item = data.page({ Items: [{ ItemInfo: { BaseInfo: {
    Id: "123", ItemTitle: "短标题", Caption: caption, Desc: "短标题\n" + caption,
  } } }] }).rows[0];
  assert.equal(item.title, "短标题");
  assert.equal(item.caption, "短标题\n" + caption);
  assert.equal(item.text, "");
  assert.equal(data.page([{ id: "1", desc: "短", caption }]).rows[0].caption, caption);
  const reply = { err_no: 0, data: { high_quality_text: transcript } };
  assert.equal(data.transcript(reply), transcript);
  assert.equal(data.transcript({ ...reply, err_no: 28001007 }), "");
  assert.equal(data.transcript({ data: { high_quality_text: "  " } }), "");
  const updated = data.merge([{ ...item, text: transcript }], [item])[0];
  assert.equal(updated.text, transcript);
  assert.equal(updated.caption, item.caption);
  assert.deepEqual(data.page([updated]).rows[0], updated);
});

test("workspace survives restart while session directories are discarded", async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "wk-restart-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  let store = createStore(temp);
  const { id } = store.edit(null, { name: "Test" });
  const { DOUYIN_OPEN_CLI_AUTH_DIR: dir } = store.environment(id);
  if (process.platform !== "win32") assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  store.save(id, { revision: 0, videos: [], favorites: [{ id: "9", category: "学习" }], draft: "稿件", videoId: "" });
  await store.exclusive(id, async () => {
    await assert.rejects(store.exclusive(id, async () => {}), /busy/);
    await store.exclusive("default", async () => {});
  });
  store.close();
  assert.equal(fs.existsSync(dir), false);
  store = createStore(temp);
  assert.equal(store.load(id).workspace.draft, "稿件");
  assert.equal(store.load(id).workspace.favorites[0].category, "学习");
  assert.notEqual(store.environment(id).DOUYIN_OPEN_CLI_AUTH_DIR, dir);
  store.close();
});

test("Douyin CLI v1.0.12 lists join sparse details to ordered IDs and preserve images through SQLite", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wk-cover-"));
  const store = createStore(root);
  t.after(() => { store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const id = "7611111111111111111";
  const cover = "https://p3-sign.douyinpic.com/cover.jpeg?x=1";
  const details = {
    ItemInfo: {
      BaseInfo: { Id: id, OpenUserId: "creator", ItemTitle: "City", Desc: "City tour", CreateTime: 1700000000 },
      VideoInfo: { Cover: { UrlList: [cover, cover] } },
      ShareInfo: { Url: "https://www.iesdouyin.com/share/slides/" + id + "/" },
      StatisticsInfo: { DiggCountI64: 0, CommentCountI64: "12", ShareCountI64: 8, CollectCount: 15 },
    },
    RelatedUserInfo: {
      other: { BaseInfo: { OpenId: "other", Nickname: "Other" } },
      creator: { BaseInfo: { OpenId: "creator", Nickname: "Creator" } },
    },
  };
  for (const field of ["AwemeList", "Items"]) {
    const page = data.page({ err_no: 0, data: {
      ItemIds: ["99", id, "100"], [field]: [details], Cursor: 1700000000000000, HasMore: true,
    } });
    assert.deepEqual(page.rows.map(row => row.id), ["99", id, "100"]);
    assert.equal(page.next, "1700000000000000");
    const item = page.rows[1];
    assert.equal(item.kind, "note");
    assert.equal(item.title, "City");
    assert.equal(item.caption, "City tour");
    assert.equal(item.author, "Creator");
    assert.deepEqual(item.covers, [cover]);
    assert.deepEqual([item.likes, item.comments, item.shares, item.saves, item.views], [0, 12, 8, 15, null]);
    assert.deepEqual(data.merge([item], data.page([id]).rows), [item]);
    const revision = store.load("default").revision;
    store.save("default", { videos: page.rows, favorites: page.rows, revision, draft: "", videoId: "" });
    assert.deepEqual(store.load("default").workspace.favorites[1], item);
  }
  assert.equal(data.page({ ItemIds: [id], AwemeList: [] }).rows[0].id, id);
  assert.deepEqual(data.page({ Items: [], ItemIds: [] }).rows, []);
  assert.equal(data.page({ err_no: 110, data: { Items: [] } }), null);
});

test("cover fallbacks only use trusted HTTPS URLs", () => {
  const valid = "https://p1.douyinpic.com/image.jpeg";
  const item = { id: "10", images: [{ url_list: ["javascript:alert(0)", "https://douyinpic.com.invalid/a", valid] }] };
  const row = data.page([item]).rows[0];
  assert.equal(row.kind, "note");
  assert.deepEqual(row.covers, [valid]);
  assert.equal(data.page([{ ...row, covers: ["http://localhost/a", "file:///a"] }]).rows[0].covers.length, 0);
});
