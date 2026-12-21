# wk1995.github.io

个人首页与博客，主题聚焦 AI 与 Android 的结合实践。

## 站点结构

- `index.html`：首页，展示个人定位、项目方向和博客入口
- `blog/`：博客列表与文章页
- `douyin/`：抖音工作台，管理作品、收藏和文稿
- `docs/`：保留的 Jekyll 文档目录，不作为当前线上首页发布源

## GitHub Pages 发布

仓库已补充 GitHub Pages Actions 工作流，默认从仓库根目录发布静态站点。

如果线上访问 `https://wk1995.github.io/` 仍然是 404，请优先检查：

1. 仓库 `wk1995/wk1995.github.io` 是否还是公开仓库
2. 仓库设置里的 `Pages` 发布方式是否切换为 `GitHub Actions`
3. 提交到 `main` 后，`Actions` 中的 `Deploy GitHub Pages` 是否执行成功

## 本地预览

这是纯静态站点，直接在浏览器打开 `index.html` 即可预览。

视频解析页如果需要解析抖音分享链接或微信公众号文章，请使用带 API 的本地 Node 预览服务：

```bash
node scripts/video-resolver-server.cjs
```

打开 `http://127.0.0.1:8024/video/` 后，页面会检测解析环境，并提供一键配置与一键清除配置入口。

解析接口约定：

- `POST /api/douyin/resolve`，JSON body: `{ "shareText": "抖音分享文案或链接" }`
- `POST /api/wechat/resolve`，JSON body: `{ "url": "微信公众号文章链接" }`
- 返回 `download_url` 为视频直链，`proxy_url` 为同源下载代理
- `GET /api/douyin/resolve?url=<download_url>&filename=<video_id>` 会代理下载 MP4

## 抖音工作台

从首页进入 `/douyin/`。GitHub Pages 可生成 CLI 命令、导入 JSON、整理收藏和编辑文稿。扫码登录、账号查询、版本管理和分享链接解析需要本地服务。

按[官方安装指南](https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md)安装 `douyin-open-cli` 并加入 PATH，在仓库根目录用 Node.js 22.13 或更高版本启动服务（建议 Node.js 24 LTS）。

```bash
douyin-open-cli --version
node scripts/video-resolver-server.cjs
```

打开 [本地抖音工作台](http://127.0.0.1:8024/douyin/)，点击「扫码登录」。阅读使用说明，用抖音扫码授权后点击「我已确认」。如果已通过 `douyin-open-cli auth login` 在终端登录，点击「检查状态」即可。

- **我的作品和我的收藏**在登录后首次打开对应标签时自动加载，按网格展示封面、标题和互动数据。点击卡片可在抖音打开原作，接口仅返回 ID 的条目也保留链接。「刷新列表」替换当前列表，「加载更多」按接口游标追加。「筛选与管理」中可选日期、导入导出或「同步最新」，同步时按 ID 合并首屏内容。作品按发布时间查询，收藏按收藏时间查询。
- **数据备份**可将当前筛选结果导出为 JSON 或 CSV。本机服务按账号保存列表、分类和编辑中的文稿，纯静态页面只在当前页面保留数据。退出账号或换设备前请先导出，恢复列表和分类时在对应模块导入 JSON。编辑后的文稿可单独保存为 Markdown。
- **作品分析**根据已加载的作品生成排行和按发布日期汇总的图表，缺失指标不计入统计。接口返回字段取决于授权和作品类型，可展开查询 JSON 核对。
- **文稿与 AI**支持按数字作品 ID 查询文稿，也可手动粘贴。总结、分析、改写和标题优化会在本站聊天页生成待发送草稿，确认发送前不会请求模型。
- **视频工具**复用 `/api/douyin/resolve`。按页面提示启用本地解析后，可解析并下载本人或已获授权的视频。
- **CLI 管理**支持检测版本、检查更新和确认升级。Windows 或手动安装的版本可能需按官方指南重新安装。

本地接口 `POST /api/douyin/cli` 只接受回环地址上的同源请求和预设命令。打开页面或切换账号时读取本机数据并检查登录状态，已登录时自动同步当前作品或收藏列表。浏览器直接从抖音的图片服务加载封面。退出和升级需在页面单独确认。不要将本地服务反向代理到公网。

### 多账号与换机验证

1. 在新设备安装 Node.js 和官方 CLI，进入项目根目录执行 `node scripts/video-resolver-server.cjs`，打开 [抖音工作台](http://127.0.0.1:8024/douyin/)。确认「CLI 管理」能看到版本号。首次启动时 Node 可能提示 SQLite 仍为实验功能。
2. 选「默认账号」，用 A 扫码或复用本机 CLI 登录。加载作品，在「文稿与 AI」中输入一段便于识别的草稿。
3. 点击「添加账号」，填写 B 的备注和分组，保存后用 B 扫码。确认 B 的列表和草稿独立。加载 B 的收藏，给任意条目添加分类。
4. 来回切换 A、B，核对登录状态、作品、收藏、分类和文稿。「账号对比」可按分组与指标查看已保存的汇总，不会自动拉取账号内容。
5. 等待「已保存到本机」再刷新或重启。重启后新增账号要重新扫码，列表和草稿仍保留。若需要测试退出，请先导出备份。「退出登录」会清空该账号的本机数据。「管理」中的「移除账号」还会删除账号备注和分组。默认账号不可移除。

**本机存储范围**

- 默认账号沿用官方 CLI 当前系统用户的授权。新增账号使用各自的 `DOUYIN_OPEN_CLI_AUTH_DIR`，由 CLI 在私有临时目录中写入未加密凭据。使用可信的单用户设备。用 Ctrl+C 正常停服时清理这些临时目录。强制结束或断电可能留下 `session-*` 目录。请先停止所有本地服务，再清理残留的临时目录。换机请重新扫码，切勿复制授权文件。
- 账号备注、分组、作品、收藏、分类、文稿等保存在用户目录的 `.wk1995-douyin/profiles.sqlite`（Windows 在 `%LOCALAPPDATA%\.wk1995-douyin`），不随 Git 同步。数据库不保存授权文件、二维码或原始接口响应。CLI 返回账号标识时，工作台只保存摘要并检查重新授权时是否误扫了另一个账号。
- 同一台设备的不同标签页可各自选择账号。若同时修改同一个账号，旧页面会提示冲突，先导出需保留的修改再重新读取。建议每台设备仅运行一个本地服务。
- 运行 `node --test scripts/test_douyin_cli.js` 可离线验证接口、账号隔离、持久化和数据处理，无需登录。

## 联系方式

[kangw1995@gmail.com](mailto:kangw1995@gmail.com)

## 反馈入口

首页、聊天页和博客页的反馈按钮会直接打开仓库的新建 Issue 页面：

`https://github.com/wk1995/wk1995.github.io/issues/new`
