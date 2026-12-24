const assert = require("assert");
const path = require("path");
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

  console.log("video resolver checks passed");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
