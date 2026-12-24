# 视频解析 Worker

给 `https://wk1995.github.io/video/` 提供抖音、小红书、微信公众号与视频号解析。GitHub Pages 是静态站，浏览器不能直接读取平台响应；这个 Worker 在边缘代发请求，并代理视频内容。

免费版 Workers 每天 100,000 次请求，个人使用不需要付费。

## 部署

1. 安装并登录 Wrangler：`npx wrangler login`
2. 在本目录执行：`npx wrangler deploy`
3. 把部署后的地址填进 `assets/video-resolver-config.js` 的 `PUBLIC_VIDEO_RESOLVER`：

```js
var PUBLIC_VIDEO_RESOLVER = "https://wk1995-video-resolver.<account>.workers.dev";
```

页面加载后会把该地址同时写入 `WK_VIDEO_RESOLVER`、`WK_DOUYIN_RESOLVER`、`WK_XHS_RESOLVER` 与 `WK_WECHAT_RESOLVER`，`assets/video-resolver-config.js` 必须在 `assets/video.js` 之前加载。

## 接口

- `POST /`，body：`{ "shareText": "分享文案或链接", "platform": "douyin | xhs | wechat" }`，`platform` 可省略，Worker 会按链接自动识别
  - 抖音、小红书返回 `download_url` 直链与 `proxy_url` 代理地址
  - 微信公众号文章返回 `candidates`（每个带 `proxy_url`），文章内嵌视频号卡片时返回 `channels`、`bookmarklet` 与 `helper_page`
  - 视频号分享页链接返回 `status: "partial"` 与 `channels`，需打开 `helper_page` 在微信内取出播放地址
- `GET /?url=<download_url>` 代理视频，支持 Range

## 支持的资源域名

- 抖音：`douyinvod.com`、`douyin.com`、`iesdouyin.com`、`snssdk.com`、`amemv.com`、`zjcdn.com`、`bytecdn.cn`、`ibyteimg.com`、`zcidclink.com`
- 小红书：`xhscdn.com`、`xiaohongshu.com`
- 微信公众号 / 视频号：`mpvideo.qpic.cn`、`vweixinf.tc.qq.com`、`vv.video.qq.com`、`video.qq.com`、`finder.video.qq.com`、`channels.weixin.qq.com`

允许的来源站点通过 `wrangler.toml` 的 `ALLOWED_ORIGINS` 配置，默认包含线上站点与本地 8024 预览地址。
