(function () {
  // 部署 workers/video-resolver 后，把 wrangler 输出的 workers.dev 地址填到这里。
  // 该 Worker 同时支持抖音、小红书、微信公众号与视频号解析。
  // 留空时公网页面仍会提示解析环境未就绪；本地预览继续走 /api/* 接口。
  var PUBLIC_VIDEO_RESOLVER = "https://wk1995-video-resolver.kangw1995.workers.dev";
  var host = window.location.hostname;
  var isPrivateIpv4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|127\.)/.test(host);
  var isLocal = host === "localhost"
    || host === "127.0.0.1"
    || host === "[::1]"
    || host === "::1"
    || isPrivateIpv4;
  if (!isLocal && PUBLIC_VIDEO_RESOLVER) {
    window.WK_VIDEO_RESOLVER = window.WK_VIDEO_RESOLVER || PUBLIC_VIDEO_RESOLVER;
    window.WK_DOUYIN_RESOLVER = window.WK_DOUYIN_RESOLVER || PUBLIC_VIDEO_RESOLVER;
    window.WK_XHS_RESOLVER = window.WK_XHS_RESOLVER || PUBLIC_VIDEO_RESOLVER;
    window.WK_WECHAT_RESOLVER = window.WK_WECHAT_RESOLVER || PUBLIC_VIDEO_RESOLVER;
  }
})();
