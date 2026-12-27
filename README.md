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

## 视频解析与下载

视频解析页位于 `video/index.html`（视频号辅助页为 `video/channels.html`），支持粘贴分享文案或链接，解析出视频后直接下载原视频，也可以继续做水印移除和导出。

支持平台：

| 平台 | 支持的输入 | 说明 |
| --- | --- | --- |
| 抖音 | 分享文案、`v.douyin.com` 短链、视频页链接 | 优先走 feed 接口，失败时回退分享页，返回无水印地址 |
| 小红书 | 分享文案、`xhslink.com` 短链、`xiaohongshu.com` / `rednote.com` 笔记链接 | 需要视频笔记且链接带有效 `xsec_token`；图文笔记不支持 |
| 微信公众号 | 公众号文章链接、粘贴的文章 HTML/视频地址 | 自动提取文章内多个视频候选；内嵌视频号卡片会给出提示 |
| 视频号 | 视频号卡片/分享链接、微信内提取出的播放地址 | 匿名接口拿不到卡片直链，需要用 `video/channels.html` 辅助提取 |
| 其他 | 视频直链（`.mp4` / `.mov` / `.webm` 等）、普通网页 | 普通网页会尝试扫描页面中的视频资源，受跨域限制 |

### 1. 启动本地解析服务

解析抖音、小红书、微信公众号需要服务端代发请求。项目根目录执行：

```bash
node scripts/video-resolver-server.cjs
```

- 默认监听 `127.0.0.1:8024`，浏览器打开 `http://127.0.0.1:8024/video/`。
- 需要 Node.js 18+（推荐 LTS）。仓库已有本地服务时不需要重新 clone。
- 端口被占用时会自动向后顺延，以终端打印的地址为准；也可以显式指定：`PORT=8030 node scripts/video-resolver-server.cjs`。
- Windows 可双击 `scripts/start-video-preview.cmd` 启动本机预览；需要手机局域网访问时运行 `scripts\start-video-preview.cmd lan`（见“手机访问”）。
- 如果本机必须通过代理访问外网，启动时加上环境变量 `NODE_USE_ENV_PROXY=1`（Node 22+），例如：

```bash
NODE_USE_ENV_PROXY=1 node scripts/video-resolver-server.cjs
```

首次使用解析接口时，需要在页面上点一次 **“一键配置并刷新”**，或调用 `POST /api/video/env/setup`；它会在项目根目录生成被 Git 忽略的 `.video-resolver-env.json`。页面右侧“解析环境”面板会显示是否就绪，也可以点 **“一键清除配置”** 删除该文件。

### 2. 页面使用步骤

1. 打开 `http://127.0.0.1:8024/video/`（端口变化时换成终端打印的端口）。
2. 在“抖音、小红书、微信公众号、视频号分享文案或链接”输入框粘贴分享文案或链接，点击 **解析视频**。
   - 也可以直接粘贴视频直链，或粘贴包含视频的普通网页地址。
   - 如果提示“解析环境未就绪”，先点弹窗里的 **一键配置并刷新**。
3. 解析成功后，“发现的视频”区域会列出候选：
   - 卡片会显示标题、地址和来源标签（如“抖音无水印”“小红书视频”“微信公众号视频”）。
   - 点击 **下载原视频** 可直接保存原视频（走同源代理下载，带 `Content-Disposition: attachment`，手机上会保存到文件/下载目录）。
   - 勾选候选后点击 **加入选中视频**，可进入预览和处理流程；公众号文章有多个视频时会全部列出。
4. 在“已选视频队列”里点击 **操作** 载入预览。远程视频会先下载到浏览器临时资源，之后可以：
   - 在预览画面上拖拽框选水印区域，或点 **新增区域** 后用 X/Y/W/H 精确调整；
   - 选择 **柔化修复**、**马赛克** 或 **邻域填充**，调整强度；
   - 选择导出格式、帧率和是否保留原音频，点击 **导出视频**。
5. 处理大视频或导出视频建议在电脑上完成；手机端优先使用“下载原视频”。

### 3. 各平台使用细节

**抖音**

- 在抖音 App 点分享 → 复制链接，把整段分享文案粘贴到输入框即可，例如“复制打开抖音，看看…… https://v.douyin.com/xxxx/”。
- 解析结果会给出无水印直链和代理地址，页面默认使用代理地址预览和下载。

**小红书**

- 支持 `xhslink.com` 短链，以及 `xiaohongshu.com`、`rednote.com` 的 `/explore/...`、`/discovery/item/...` 笔记链接。
- 必须是视频笔记；图文笔记会提示“这条小红书笔记是图文内容，没有可解析的视频”。
- 如果返回 `error_code=300031`（笔记暂时无法浏览/页面不存在），通常说明链接缺少有效的 `xsec_token`、笔记已删除或设为私密。请在小红书 App 重新分享并复制完整链接后再试。
- 小红书直链可能有防盗链，页面会优先使用同源 `proxy_url` 下载。

**微信公众号**

- 粘贴公众号文章链接后，服务端会读取文章 HTML、播放器 iframe 和相关脚本，提取文章内的视频候选。
- 文章里有多个视频时，候选列表会全部展示，勾选需要的视频即可。
- 如果文章只嵌入了视频号卡片，不会返回可播放直链，页面会提示打开 `video/channels.html` 处理。

**视频号**

视频号卡片本身不包含可播放直链，匿名接口也无法直接解析，需要借助辅助页在微信/浏览器里取出播放地址：

1. 打开 `video/channels.html`。
2. 把页面上的 **“提取视频地址”** 书签拖到浏览器书签栏（电脑浏览器可直接拖拽）。
3. 在微信或系统浏览器里打开那篇公众号文章，点击播放视频。
4. 点击书签栏里的“提取视频地址”，脚本会提示并复制读到的播放地址（如 `mpvideo.qpic.cn`、`finder.video.qq.com` 地址）。
5. 把地址粘贴到 `channels.html` 的文本框点击 **提取**，或直接粘回视频页输入框；也可以点 **用该地址打开视频处理页** 直接跳转解析下载。

补充：

- 手机微信没有书签栏时，可在系统浏览器打开文章，或把 `channels.html` 页面提供的脚本粘到地址栏执行；也可以复制文章页面 HTML/播放地址粘到 `channels.html` 提取。
- 如果已经拿到 `mpvideo.qpic.cn`、`finder.video.qq.com`、`vweixinf.tc.qq.com` 等视频号可播放地址，可以直接粘到视频页解析下载。

**普通网页与视频直链**

- 粘贴 `.mp4` / `.mov` / `.webm` 等直链会直接作为候选视频。
- 粘贴普通网页地址时，页面会尝试在浏览器里跨域读取 HTML 并扫描 `<video>`、`og:video` 等资源；如果目标站点禁止跨域，会提示改用视频直链。

### 4. 手机访问

- **同一 Wi-Fi 局域网**：运行 `node scripts/video-resolver-server.cjs --lan`（或 `HOST=0.0.0.0 node scripts/video-resolver-server.cjs`，Windows 运行 `scripts\start-video-preview.cmd lan`）。终端会打印 `Phone / LAN` 地址，例如 `http://192.168.1.50:8024/video/`，手机连同一个 Wi-Fi 用浏览器打开即可解析和下载。首次运行需要在系统防火墙中允许 Node.js 入站访问；请只在可信 Wi-Fi 下开启，服务只暴露 `video/` 与 `assets/` 静态目录。
- **任意网络（线上使用）**：部署 `workers/video-resolver`，把地址填入 `assets/video-resolver-config.js` 的 `PUBLIC_VIDEO_RESOLVER` 并发布静态站；之后手机打开 `https://wk1995.github.io/video/` 即可。部署步骤见 `workers/video-resolver/README.md`。
- **家里电脑 + 免费隧道（无需域名和服务器）**：Windows 双击 `scripts\start-video-tunnel.cmd`。脚本会启动本机解析服务（带 `ALLOWED_ORIGINS=https://wk1995.github.io`）、建立隧道、把隧道地址自动写回 `assets/video-resolver-config.js` 并提交推送，GitHub Pages 部署后线上即可解析。默认用 Cloudflare 临时隧道（`trycloudflare.com`，国内出口 IP 常被 429 限流）；被限流时可改用 cpolar：`scripts\start-video-tunnel.cmd -Provider cpolar`（需先装 [cpolar](https://www.cpolar.com/download) 并执行 `cpolar authtoken <token>`，或传 `-CpolarToken <token>`；国内节点，免费版约 1Mbps、随机域名每 24 小时变化一次）。前提是本机已安装 Node.js、git；支持 `-NoCommit`、`-NoPush`、`-Port`、`-Origin`、`-TunnelAttempts` 参数。隧道重启后地址会变化，重新运行脚本即可。
- 手机端解析后直接点 **下载原视频** 即可保存；预览和导出大视频建议在电脑上操作。

### 5. 解析接口约定

本地服务与远端 Worker 使用相同的请求/响应结构：

- `POST /api/douyin/resolve`，JSON body: `{ "shareText": "抖音分享文案或链接" }`
- `POST /api/xhs/resolve`，JSON body: `{ "shareText": "小红书分享文案或链接" }`
- `POST /api/wechat/resolve`，JSON body: `{ "shareText": "微信公众号文章、视频号卡片或视频地址" }`
- 抖音、小红书成功返回：`{ "status": "success", "platform": "...", "title": "...", "video_id": "...", "download_url": "直链", "proxy_url": "同源代理地址" }`
- 微信公众号成功返回 `status: "success"` 和 `candidates` 列表；只有视频号卡片时返回 `status: "partial"`、`channels`、`bookmarklet` 与 `helper_page`
- `GET /api/<平台>/resolve?url=<download_url>&filename=<video_id>` 代理下载视频，支持 Range 请求
- `GET /api/video/env?platform=video` 查看本地解析环境状态，`POST /api/video/env/setup` / `cleanup` 配置或清除

示例：

```bash
curl -X POST "http://127.0.0.1:8024/api/douyin/resolve" \
  -H "Content-Type: application/json" \
  -d '{"shareText":"https://v.douyin.com/xxxx/"}'
```

### 6. 常见问题

- **页面提示解析环境未就绪 / 404 / Failed to fetch**：确认本地服务正在运行、端口一致；在页面上点“一键配置并刷新”，或检查是否使用了纯静态托管（GitHub Pages 本身没有 `/api/*` 接口，需要配置远端 Worker）。
- **小红书返回 `error_code=300031`**：链接缺少 `xsec_token`、笔记被删除或设为私密；从 App 重新复制分享链接再试。
- **公众号文章只提示视频号卡片**：属于微信限制，按上文用 `video/channels.html` 提取播放地址。
- **下载失败或预览无法拖动进度**：视频直链可能已过期或防盗链，重新解析生成新的代理地址；本地服务与 Worker 代理都支持 Range。
- **端口被占用**：服务会自动顺延端口，以终端输出为准；也可以 `PORT=8030 node scripts/video-resolver-server.cjs` 指定。
- **本机需要代理才能访问目标站点**：启动本地服务时加 `NODE_USE_ENV_PROXY=1`（Node 22+），或为系统配置代理。

### 7. 相关文件

- `video/index.html`、`video/channels.html`：视频解析/水印处理页与视频号辅助页
- `assets/video.js`、`assets/video.css`、`assets/video-resolver-config.js`：前端逻辑、样式与远端解析地址配置
- `api/douyin/resolve.js`、`api/xhs/resolve.js`、`api/wechat/resolve.js`：本地 Node 解析接口
- `api/video/env.js`：本地解析环境检查与一键配置接口
- `scripts/video-resolver-server.cjs`：本地预览与 API 服务（默认 8024）
- `workers/video-resolver/`：可选的公网远端解析 Worker（四平台统一入口）
- `scripts/check-video-resolvers.js`、`scripts/check-wechat-resolve.js`：离线解析校验脚本

## 联系方式

[kangw1995@gmail.com](mailto:kangw1995@gmail.com)

## 反馈入口

首页、聊天页和博客页的反馈按钮会直接打开仓库的新建 Issue 页面：

`https://github.com/wk1995/wk1995.github.io/issues/new`
