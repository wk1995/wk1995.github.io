const assert = require("assert");
const resolver = require("../api/wechat/resolve");

const article = `
<html>
  <head><title>测试文章</title></head>
  <body>
    <mp-common-videosnap
      data-id="export/UzFfAgtgekIEAQAAAA"
      data-nickname="示例视频号"
      data-desc="一条视频号内容"
      data-url="https://weixin.qq.com/sph/AzExample01"
      data-nonceid="1234567890"
      data-headimgurl="https://wx.qlogo.cn/finderhead/example">
    </mp-common-videosnap>
    <iframe src="https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&vid=wxv_1234567890abcdef"></iframe>
    <script>
      window.__mpVideoTransInfo = [{ url: "https://mpvideo.qpic.cn/0bc3aaa/example.f10002.mp4" }];
    </script>
  </body>
</html>
`;

const cards = resolver.extractChannelsCards(article, "https://mp.weixin.qq.com/s/example");
assert.strictEqual(cards.length, 1, "should find the channels card");
assert.strictEqual(cards[0].kind, "channels");
assert.strictEqual(cards[0].short_uri, "AzExample01");
assert.strictEqual(cards[0].playable, false);
assert.ok(cards[0].preview_url.includes("finder-preview"), "preview url should point at the channels page");

const bookmarklet = resolver.buildChannelsBookmarklet();
assert.ok(bookmarklet.startsWith("javascript:"), "bookmarklet should be runnable from a bookmark");
assert.ok(!bookmarklet.includes("git clone"), "bookmarklet must not require cloning the repo");

console.log("wechat channels checks passed");
