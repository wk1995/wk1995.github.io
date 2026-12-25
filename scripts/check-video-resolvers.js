const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { pathToFileURL } = require("url");

const xhs = require("../api/xhs/resolve");
const wechat = require("../api/wechat/resolve");

function workerModule(relativePath) {
  return import(pathToFileURL(path.resolve(__dirname, "..", "workers", "video-resolver", "src", relativePath)).href);
}

async function main() {
  function buildStateHtml(state, titleTag) {
    const json = JSON.stringify(state).replace('"__UNDEF__"', "undefined");
    return `<html><head><meta property="og:title" content="${titleTag || "测试小红书视频"}"></head><body><script>window.__INITIAL_STATE__=${json};</script></body></html>`;
  }

  // 小红书：优先选择 h264 中码率最高的流，并兼容 __INITIAL_STATE__ 中的 undefined
  const xhsHtml = buildStateHtml({
    note: {
      noteDetailMap: {
        "65abc123": {
          note: {
            noteId: "65abc123",
            title: "测试笔记",
            desc: "笔记描述",
            user: { nickname: "作者甲" },
            video: {
              media: {
                stream: {
                  h264: [
                    { masterUrl: "https://sns-video-bd.xhscdn.com/low.mp4", bitrate: 500000 },
                    { masterUrl: "https://sns-video-bd.xhscdn.com/high.mp4", bitrate: 2000000 },
                  ],
                  h265: [
                    { masterUrl: "https://sns-video-bd.xhscdn.com/h265.mp4", bitrate: 3000000 },
                  ],
                },
              },
            },
          },
        },
      },
    },
    unused: "__UNDEF__",
  });
  const parsed = xhs.parseXhsNoteHtml(xhsHtml, "https://www.xiaohongshu.com/explore/65abc123", "65abc123");
  assert.strictEqual(parsed.noteId, "65abc123");
  assert.strictEqual(parsed.title, "测试笔记");
  assert.strictEqual(parsed.author, "作者甲");
  assert.strictEqual(parsed.videoUrl, "https://sns-video-bd.xhscdn.com/high.mp4");

  // 小红书：originVideoKey 回退
  const originKeyHtml = buildStateHtml({
    note: {
      noteDetailMap: {
        abc: {
          note: {
            noteId: "abc",
            video: { consumer: { originVideoKey: "pre_post/abc.mp4" } },
          },
        },
      },
    },
  });
  const originParsed = xhs.parseXhsNoteHtml(originKeyHtml, "https://www.xiaohongshu.com/explore/abc", "abc");
  assert.strictEqual(originParsed.videoUrl, "https://sns-video-bd.xhscdn.com/pre_post/abc.mp4");

  // 小红书：无状态数据时从 og:video 回退
  const ogHtml = `<meta property="og:video" content="https://sns-video-hw.xhscdn.com/fallback.mp4">`;
  const ogParsed = xhs.parseXhsNoteHtml(ogHtml, "https://www.xiaohongshu.com/explore/og", "og");
  assert.strictEqual(ogParsed.videoUrl, "https://sns-video-hw.xhscdn.com/fallback.mp4");

  // 小红书：图文笔记识别
  const imageHtml = buildStateHtml({
    note: {
      noteDetailMap: {
        img: { note: { noteId: "img", imageList: [{ url: "a.jpg" }] } },
      },
    },
  });
  const imageParsed = xhs.parseXhsNoteHtml(imageHtml, "https://www.xiaohongshu.com/explore/img", "img");
  assert.strictEqual(imageParsed.isImageNote, true);
  assert.strictEqual(imageParsed.videoUrl, "");

  assert.strictEqual(xhs.isXhsUrl("https://xhslink.com/a/abc123"), true);
  assert.strictEqual(xhs.isXhsUrl("https://www.xiaohongshu.com/explore/65abc123"), true);
  assert.strictEqual(xhs.isXhsUrl("https://www.rednote.com/discovery/item/68b6c79e000000001d039581"), true);
  assert.strictEqual(xhs.isXhsUrl("https://example.com/explore/65abc123"), false);
  assert.strictEqual(xhs.getNoteId("https://www.xiaohongshu.com/discovery/item/65abc123?xsec_token=t"), "65abc123");

  // 微信公众号 / 视频号：直接视频地址提取
  const direct = wechat.extractDirectVideoCandidates("https://finder.video.qq.com/251/20302/stodownload?encfilekey=abc&token=xyz");
  assert.strictEqual(direct.length, 1);
  assert.strictEqual(direct[0].source, "wechat-direct");

  // 视频号卡片链接不触发网络请求，直接返回 channels 提示
  const channelsPage = await wechat.resolveWechatArticle("https://weixin.qq.com/sph/AzExample01");
  assert.strictEqual(channelsPage.candidates.length, 0);
  assert.strictEqual(channelsPage.channels.length, 1);
  assert.strictEqual(channelsPage.channels[0].short_uri, "AzExample01");

  // Worker：小红书解析与 Node 端保持一致
  const workerXhs = await workerModule("platforms/xhs.js");
  const workerParsed = workerXhs.parseXhsNoteHtml(xhsHtml, "https://www.xiaohongshu.com/explore/65abc123", "65abc123");
  assert.strictEqual(workerParsed.videoUrl, "https://sns-video-bd.xhscdn.com/high.mp4");
  assert.strictEqual(workerXhs.isXhsUrl("https://xhslink.com/m/abc"), true);
  assert.strictEqual(workerXhs.isXhsUrl("https://www.rednote.com/discovery/item/68b6c79e000000001d039581"), true);

  // Worker：公众号文章解析与视频号卡片提取
  const workerWechat = await workerModule("platforms/wechat.js");
  const articleHtml = `<html><head><title>测试文章</title></head><body>
    <mp-common-videosnap data-id="export/abc" data-nickname="示例视频号" data-desc="一条视频号内容" data-url="https://weixin.qq.com/sph/AzExample01" data-nonceid="123"></mp-common-videosnap>
    <iframe src="https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&vid=wxv_1234567890abcdef"></iframe>
    <script>window.__mpVideoTransInfo = [{ url: "https://mpvideo.qpic.cn/0bc3aaa/example.f10002.mp4" }];</script>
  </body></html>`;
  const workerArticle = workerWechat.parseWechatArticleHtml(articleHtml, "https://mp.weixin.qq.com/s/example");
  assert.strictEqual(workerArticle.channels.length, 1);
  assert.ok(workerArticle.candidates.length >= 1, "should extract article video candidates");
  assert.ok(workerArticle.candidates.some((item) => item.download_url.includes("mpvideo.qpic.cn")));
  assert.strictEqual(workerWechat.isWechatArticleUrl("https://mp.weixin.qq.com/s/abc"), true);
  assert.strictEqual(workerWechat.isChannelsUrl("https://weixin.qq.com/sph/AzExample01"), true);
  assert.strictEqual(workerWechat.isLikelyVideoUrl("https://finder.video.qq.com/251/20302/stodownload?encfilekey=abc"), true);
  assert.ok(workerWechat.buildChannelsBookmarklet().startsWith("javascript:"));

  // Worker：平台自动识别
  const workerPlatforms = await workerModule("platforms.js");
  assert.strictEqual(workerPlatforms.detectPlatform("https://v.douyin.com/abc/"), "douyin");
  assert.strictEqual(workerPlatforms.detectPlatform("https://xhslink.com/a/abc"), "xhs");
  assert.strictEqual(workerPlatforms.detectPlatform("https://mp.weixin.qq.com/s/abc"), "wechat");
  assert.strictEqual(workerPlatforms.detectPlatform("https://weixin.qq.com/sph/abc"), "wechat");
  assert.strictEqual(workerPlatforms.detectPlatform("https://finder.video.qq.com/251/20302/stodownload?encfilekey=abc"), "wechat");
  assert.strictEqual(workerPlatforms.detectPlatform("https://example.com/page"), "");

  // Worker：统一入口返回带代理地址的结果（直接视频地址不触发网络请求）
  const workerEntry = (await workerModule("index.js")).default;
  const env = { ALLOWED_ORIGINS: "https://wk1995.github.io" };
  const directResponse = await workerEntry.fetch(new Request("https://resolver.example/", {
    method: "POST",
    headers: { Origin: "https://wk1995.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ shareText: "https://finder.video.qq.com/251/20302/stodownload?encfilekey=abc" }),
  }), env);
  const directPayload = await directResponse.json();
  assert.strictEqual(directResponse.status, 200);
  assert.strictEqual(directPayload.status, "success");
  assert.strictEqual(directPayload.platform, "wechat");
  assert.ok(directPayload.candidates.length === 1);
  assert.ok(directPayload.candidates[0].proxy_url.startsWith("https://resolver.example/?url="));

  const channelsResponse = await workerEntry.fetch(new Request("https://resolver.example/", {
    method: "POST",
    headers: { Origin: "https://wk1995.github.io", "Content-Type": "application/json" },
    body: JSON.stringify({ shareText: "https://weixin.qq.com/sph/AzExample01" }),
  }), env);
  const channelsPayload = await channelsResponse.json();
  assert.strictEqual(channelsPayload.status, "partial");
  assert.strictEqual(channelsPayload.channels.length, 1);
  assert.strictEqual(channelsPayload.helper_page, "/video/channels.html");

  const rejected = await workerEntry.fetch(new Request("https://resolver.example/?url=https://example.com/a.mp4", {
    method: "GET",
    headers: { Origin: "https://evil.example" },
  }), env);
  assert.strictEqual(rejected.status, 403);

  // 安全与健壮性：图文笔记不回退推荐流视频
  const imageWithRecommendHtml = buildStateHtml({
    note: {
      noteDetailMap: {
        img2: { note: { noteId: "img2", imageList: [{ url: "a.jpg" }] } },
      },
    },
  }).replace("</body>", '<script>var recommend={"masterUrl":"https://sns-video-bd.xhscdn.com/recommend.mp4"};</script></body>');
  assert.strictEqual(xhs.parseXhsNoteHtml(imageWithRecommendHtml, "https://www.xiaohongshu.com/explore/img2", "img2").videoUrl, "");
  assert.strictEqual(workerXhs.parseXhsNoteHtml(imageWithRecommendHtml, "https://www.xiaohongshu.com/explore/img2", "img2").videoUrl, "");

  // 抖音：严格匹配 aweme_id、数字 ID 与分号结尾的 ROUTER_DATA
  const douyin = require("../api/douyin/resolve");
  assert.strictEqual(douyin.getVideoIdFromUrl("https://www.douyin.com/video/notanid"), "");
  assert.strictEqual(douyin.getVideoIdFromUrl("https://www.douyin.com/video/7696849558059355402"), "7696849558059355402");
  assert.throws(() => douyin.pickFeedItem([{ aweme_id: "11111111" }], "22222222"));
  const routerHtml = '<script>window._ROUTER_DATA = {"loaderData":{"video_(id)/page":{"videoInfoRes":{"item_list":[{"desc":"x","video":{"play_addr":{"url_list":["https://v.douyin.com/a"]}}}]}}}};</script>';
  assert.ok(JSON.stringify(douyin.parseRouterData(routerHtml)).includes("item_list"));
  const workerDouyin = await workerModule("platforms/douyin.js");
  assert.strictEqual(workerDouyin.videoIdFromUrl("https://www.douyin.com/video/notanid"), "");
  assert.throws(() => workerDouyin.pickFeedItem([{ aweme_id: "11111111" }], "22222222"));
  assert.ok(JSON.stringify(workerDouyin.parseRouterData(routerHtml)).includes("item_list"));

  // 微信书签正则转义双端一致
  const nodeBookmarklet = decodeURIComponent(wechat.buildChannelsBookmarklet().slice("javascript:".length));
  const workerBookmarklet = decodeURIComponent(workerWechat.buildChannelsBookmarklet().slice("javascript:".length));
  assert.ok(nodeBookmarklet.includes("stodownload|\\.mp4"));
  assert.ok(!nodeBookmarklet.includes("stodownload|\\\\.mp4"));
  assert.ok(workerBookmarklet.includes("stodownload|\\.mp4"));

  // 非微信域名的直链不附带不可用的代理地址
  assert.strictEqual(wechat.isProxyAllowedTarget("https://example.com/foo.mp4"), false);
  assert.strictEqual(wechat.isProxyAllowedTarget("https://mpvideo.qpic.cn/x.mp4"), true);
  const nonWechatDirect = await wechat.resolveWechatArticle("https://example.com/foo.mp4");
  assert.strictEqual(nonWechatDirect.candidates.length, 1);
  assert.strictEqual(nonWechatDirect.candidates[0].proxy_url, undefined);

  // 本地请求来源与内容类型校验
  const httpHelpers = require("../api/video/http");
  assert.strictEqual(httpHelpers.getRequestOrigin({ headers: { host: "192.168.1.50:8024" }, socket: {} }), "http://192.168.1.50:8024");
  assert.strictEqual(httpHelpers.getRequestOrigin({ headers: { host: "example.com", "x-forwarded-proto": "https" }, socket: {} }), "https://example.com");
  assert.strictEqual(httpHelpers.isTrustedOrigin({ headers: { host: "192.168.1.50:8024" } }, "http://192.168.1.50:8024"), true);
  assert.strictEqual(httpHelpers.isTrustedOrigin({ headers: { host: "127.0.0.1:8024" } }, "https://evil.example"), false);
  assert.strictEqual(httpHelpers.isAllowedVideoContentType("text/html"), false);
  assert.strictEqual(httpHelpers.isAllowedVideoContentType("video/mp4"), true);
  await assert.rejects(
    httpHelpers.readJsonBody({ [Symbol.asyncIterator]: async function* () { yield Buffer.alloc(70000); } }),
    (error) => error.statusCode === 413
  );

  // 本地服务静态文件边界与畸形 URL
  const serverModule = require("../scripts/video-resolver-server.cjs");
  assert.strictEqual(serverModule.resolveStaticPath("/%E0%A4%A").status, 400);
  assert.strictEqual(serverModule.resolveStaticPath("/.video-resolver-env.json").status, 403);
  assert.strictEqual(serverModule.resolveStaticPath("/scripts/test_apps_api.js").status, 404);
  assert.strictEqual(serverModule.resolveStaticPath("/..%2f..%2fsecret.txt").status, 403);
  assert.ok(serverModule.resolveStaticPath("/video/index.html").filePath.endsWith(path.join("video", "index.html")));

  // 前端配置：私网地址保持走本地 API
  const configSource = fs.readFileSync(path.resolve(__dirname, "..", "assets", "video-resolver-config.js"), "utf8")
    .replace('var PUBLIC_VIDEO_RESOLVER = "";', 'var PUBLIC_VIDEO_RESOLVER = "https://worker.example";');
  function runConfig(hostname) {
    const sandbox = { window: { location: { hostname } } };
    vm.runInNewContext(configSource, sandbox);
    return sandbox.window;
  }
  assert.strictEqual(runConfig("192.168.1.50").WK_VIDEO_RESOLVER, undefined);
  assert.strictEqual(runConfig("localhost").WK_VIDEO_RESOLVER, undefined);
  assert.strictEqual(runConfig("wk1995.github.io").WK_VIDEO_RESOLVER, "https://worker.example");

  // 本地服务集成：拒绝跨站来源、畸形 URL 不崩溃
  const realFetch = global.fetch;
  const testServer = serverModule.createServer();
  await new Promise((resolve) => testServer.listen(0, "127.0.0.1", resolve));
  const testPort = testServer.address().port;
  try {
    const crossSite = await realFetch(`http://127.0.0.1:${testPort}/api/video/env?platform=video`, {
      headers: { Origin: "https://evil.example" },
    });
    assert.strictEqual(crossSite.status, 403);
    const malformed = await realFetch(`http://127.0.0.1:${testPort}/%E0%A4%A`);
    assert.strictEqual(malformed.status, 400);
    const page = await realFetch(`http://127.0.0.1:${testPort}/video/`);
    assert.strictEqual(page.status, 200);
  } finally {
    await new Promise((resolve) => testServer.close(resolve));
  }

  // Worker 代理：拒绝 HTML 透传、带下载头，无来源拒绝
  const originalFetch = global.fetch;
  try {
    global.fetch = async () => new Response("<html>bad</html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
    const htmlProxy = await workerEntry.fetch(new Request("https://resolver.example/?url=https://mpvideo.qpic.cn/x.mp4&filename=test", {
      method: "GET",
      headers: { Origin: "https://wk1995.github.io" },
    }), env);
    assert.strictEqual(htmlProxy.status, 502);

    global.fetch = async () => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "3" },
    });
    const videoProxy = await workerEntry.fetch(new Request("https://resolver.example/?url=https://mpvideo.qpic.cn/x.mp4&filename=test", {
      method: "GET",
      headers: { Origin: "https://wk1995.github.io" },
    }), env);
    assert.strictEqual(videoProxy.status, 200);
    assert.ok((videoProxy.headers.get("content-disposition") || "").includes("attachment"));
    assert.strictEqual(videoProxy.headers.get("x-content-type-options"), "nosniff");
    assert.ok((videoProxy.headers.get("access-control-expose-headers") || "").toLowerCase().includes("content-disposition"));
  } finally {
    global.fetch = originalFetch;
  }
  const noOrigin = await workerEntry.fetch(new Request("https://resolver.example/?url=https://mpvideo.qpic.cn/x.mp4", {
    method: "GET",
  }), env);
  assert.strictEqual(noOrigin.status, 403);

  console.log("video resolver checks passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
