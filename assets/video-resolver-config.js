(function () {
  // 部署 workers/video-resolver 后，把 wrangler 输出的 workers.dev 地址填到这里。
  // 留空时公网页面仍会提示解析环境未就绪；本地预览继续走 /api/douyin/resolve。
  var PUBLIC_DOUYIN_RESOLVER = "";
  var host = window.location.hostname;
  var isLocal = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
  if (!isLocal && PUBLIC_DOUYIN_RESOLVER && !window.WK_DOUYIN_RESOLVER) {
    window.WK_DOUYIN_RESOLVER = PUBLIC_DOUYIN_RESOLVER;
  }
})();
