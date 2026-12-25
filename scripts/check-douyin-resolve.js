const assert = require("assert");
const resolver = require("../api/douyin/resolve");

const share = process.argv[2] || "https://v.douyin.com/mPz3g_dqJwo/";

async function main() {
  const result = await resolver.resolveDouyinShare(share);
  assert.ok(result.video_id, "video id missing");
  assert.ok(/^https?:\/\//.test(result.download_url), "download url missing");
  assert.ok(!result.download_url.includes("playwm"), "watermark play url should be rewritten");
  assert.strictEqual(result.source, "douyin-feed");

  const head = await fetch(result.download_url, {
    method: "GET",
    headers: {
      "User-Agent": "com.ss.android.ugc.aweme/270401 (Linux; U; Android 13; zh_CN)",
      "Referer": "https://www.douyin.com/",
      Range: "bytes=0-1",
    },
    redirect: "follow",
  });
  assert.ok(head.status === 200 || head.status === 206, `download probe failed: ${head.status}`);

  console.log(JSON.stringify({
    video_id: result.video_id,
    title: result.title,
    source: result.source,
    download_status: head.status,
    content_type: head.headers.get("content-type"),
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
