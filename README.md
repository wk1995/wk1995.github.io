# wk1995.github.io

个人首页与博客，主题聚焦 AI 与 Android 的结合实践。

## 站点结构

- `index.html`：首页，展示个人定位、项目方向和博客入口
- `blog/`：博客列表与文章页
- `docs/`：保留的 Jekyll 文档目录，不作为当前线上首页发布源

## GitHub Pages 发布

仓库已补充 GitHub Pages Actions 工作流，默认从仓库根目录发布静态站点。

如果线上访问 `https://wk1995.github.io/` 仍然是 404，请优先检查：

1. 仓库 `wk1995/wk1995.github.io` 是否还是公开仓库
2. 仓库设置里的 `Pages` 发布方式是否切换为 `GitHub Actions`
3. 提交到 `main` 后，`Actions` 中的 `Deploy GitHub Pages` 是否执行成功

## 本地预览

这是纯静态站点，直接在浏览器打开 `index.html` 即可预览。

视频解析页支持抖音、小红书、微信公众号与视频号分享文案或链接。如果需要本地解析，请使用带 API 的本地 Node 预览服务：

```bash
node scripts/video-resolver-server.cjs
```

打开 `http://127.0.0.1:8024/video/` 后，页面会检测解析环境，并提供一键配置与一键清除配置入口。已有仓库时直接运行上面的命令即可，不需要为了解析再 clone 一次。

### 手机访问

- **同一 Wi-Fi 局域网**：运行 `HOST=0.0.0.0 node scripts/video-resolver-server.cjs`（Windows 也可双击 `scripts/start-video-preview.cmd`），终端会打印 `Phone / LAN` 地址，用手机浏览器打开该地址即可解析和下载。首次运行需要在系统防火墙中允许 Node.js 入站访问。
- **任意网络（推荐线上使用）**：部署 `workers/video-resolver`（需要先执行 `npx wrangler login`），再把部署地址填入 `assets/video-resolver-config.js` 的 `PUBLIC_VIDEO_RESOLVER` 并发布静态站；之后手机打开 `https://wk1995.github.io/video/` 即可。
- 解析结果卡片和队列里都有“下载原视频”按钮，代理下载带 `Content-Disposition: attachment`，手机浏览器会保存到文件/下载目录；编辑导出仍建议在电脑上处理大视频。

公众号文章里的视频号卡片不会带可播放直链。打开 `video/channels.html`，把页面上的书签拖到书签栏，在微信或系统浏览器里播放视频后再点一次书签，即可取出地址；取出的地址可粘回视频页解析下载。

解析接口约定：

- `POST /api/douyin/resolve`，JSON body: `{ "shareText": "抖音分享文案或链接" }`
- `POST /api/xhs/resolve`，JSON body: `{ "shareText": "小红书分享文案或链接" }`
- `POST /api/wechat/resolve`，JSON body: `{ "shareText": "微信公众号文章、视频号卡片或视频地址" }`
- 返回 `download_url` 为视频直链，`proxy_url` 为同源下载代理；公众号文章返回 `candidates` 列表
- `GET /api/<平台>/resolve?url=<download_url>&filename=<video_id>` 会代理下载 MP4（支持 Range）

线上静态站可部署 `workers/video-resolver` 作为远端解析 Worker，支持同样的四个平台；部署后把地址填入 `assets/video-resolver-config.js` 的 `PUBLIC_VIDEO_RESOLVER` 即可。

## 联系方式

[kangw1995@gmail.com](mailto:kangw1995@gmail.com)

## 反馈入口

首页、聊天页和博客页的反馈按钮会直接打开仓库的新建 Issue 页面：

`https://github.com/wk1995/wk1995.github.io/issues/new`
