# 视频解析 Worker

给 `https://wk1995.github.io/video/` 提供抖音解析。GitHub Pages 是静态站，浏览器不能直接读取抖音响应；这个 Worker 在边缘代发请求，并代理视频内容。

免费版 Workers 每天 100,000 次请求，个人使用不需要付费。

## 部署

1. 安装并登录 Wrangler：`npx wrangler login`
2. 在本目录执行：`npx wrangler deploy`
3. 把部署后的地址写进 `assets/github-auth-config.js` 同级的页面配置，或直接改 `video/index.html` 里的：

```html
<script>
  window.WK_DOUYIN_RESOLVER = "https://wk1995-video-resolver.<account>.workers.dev";
</script>
```

这个 script 必须放在 `assets/video.js` 之前。

## 接口

- `POST /`，body：`{ "shareText": "抖音分享文案或链接" }`
- 返回 `download_url` 为抖音直链，`proxy_url` 为带 CORS 的同源代理地址
- `GET /?url=<download_url>` 代理视频，支持 Range
