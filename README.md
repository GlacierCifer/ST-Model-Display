# 小美化集 · SillyTavern 扩展

把酒馆里几件「想改但没处改」的小事收在一个面板里：模型名、输入框文案、折叠框、滚动条、字体、壁纸取色、打码、主页分组，外加一个为 iOS / macOS WebKit 写的前端卡渲染器。

![设置面板总览](docs/screenshots/panel-overview.png)

> 当前版本 **1.9.25** ｜ 适配 SillyTavern 1.12+（1.19.x 为当前主要测试版本）

## 功能一览

| 功能 | 做什么 | 默认 |
|---|---|---|
| **模型名称显示** | 在每条消息的时间戳旁显示当次生成用的模型名；可按关键词映射成图标 + 自定义文案 | 开 |
| **输入框文字替换** | 把发送框的占位文案换成角色设定里的标语，支持手动填写与自动提取；兼容用伪元素或背景 SVG 画占位文案的主题 | 开 |
| **折叠框底部收起** | 给消息里的折叠框补一个底部「收起」按钮，长回复不用再滚回顶部 | 开 |
| **滚动条美化** | 系统淡出 / 自绘两种模式。自绘支持色条、文字/符号、图片、SVG 四种材质，可调宽度/圆角/最短长度/空心/位置，白名单选择生效界面 | 关 |
| **全局字体替换** | 导入字体文件或字体规则，全局应用（含可选跨设备同步） | 关 |
| **壁纸取色** | 从当前壁纸计算主色/重点色，输出 CSS 变量供主题与滚动条使用 | 关 |
| **打码模式** | 按规则给名字、头像、正文打码；三种样式：替换 `***`、黑框 `█`、模糊 | 关 |
| **主页按角色分组** | 把「最近聊天」按角色折叠成文件夹，置顶与删除照旧可用 | 关 |
| **Apple 专研渲染器** | 接管 AI 输出里的前端卡（```` ```html ````），针对 iOS / iPadOS / macOS WebKit 优化：不注入任何第三方库、离屏不挂载、按需接管 | 关 |

### 滚动条

支持「色条 / 文字·符号 / 图片 / SVG」四种材质，空心描边、贴左贴右、命中区可调；面板里带一个真实可滚的预览框。

![滚动条设置](docs/screenshots/scrollbar.png)

- 只有被勾选的界面用自绘条，其余界面走「系统条 + 染色」；这几个界面在布局上互斥（一级/二级菜单、抽屉侧栏），不会同屏。
- iOS 不渲染 `::-webkit-scrollbar`，因此自绘条是唯一能改粗细/形状的方案。

### 输入框文字替换

- 主题用 `::before` / `::after` 的 `content: var(--x)` 承载文案时，只改那个变量：主题的字体、字距、定位、动画全部保留；
- 主题把文案画成背景 SVG 时（`::placeholder` 透明 + `:placeholder-shown` 铺 `data:image/svg+xml`），直接改写那张图里的 `<text>`：字体、颜色、字号、基线都跟着主题走，文案比原图宽时按比例加宽画布，不会被裁掉；
- 认不出的 SVG 结构（多行 `<text>`、`foreignObject` 等）：退回原生占位文字，并关掉主题的背景图，避免两层文案叠在一起。

### 打码模式

![打码设置](docs/screenshots/privacy.png)

- **替换 `***`**、**黑框 `█`** 都在「渲染前」完成，不改 DOM、不产生包装节点；
- **模糊** 落在节点上（`filter`），只有选它才会有合成层开销；
- 头像跟随名字：名字命中规则时，同一张卡里的头像一起打码；
- **只用于截图分享时的视觉遮挡，不是安全隔离**：打码只改当前页面的显示，不改存档；导出或分享聊天文件时不会带打码。

### Apple 专研渲染器

![渲染器设置](docs/screenshots/renderer.png)

- 只接管「前端卡渲染」这一件事；开启时若检测到其它渲染器在工作，会提示接管并在关闭时恢复；
- 离屏不挂载、按需挂载（每 16ms 最多一张）、切后台释放（8 秒宽限）；
- 卡片默认不接收指针事件：滚动优先，点一下才激活交互。

### 外观

![外观设置](docs/screenshots/appearance.png)

## 安装

**方式一（推荐）**：酒馆 → 扩展（积木图标）→ 安装扩展 → 填仓库地址：

```
https://github.com/GlacierCifer/ST-Model-Display
```

**方式二**：手动放到扩展目录后刷新页面。

```bash
cd 你的酒馆/data/<用户名>/extensions
git clone https://github.com/GlacierCifer/ST-Model-Display.git
```

装好后在「扩展设置」里找到 **小美化集**。所有功能默认关闭的会在面板里标灰色，打开后再点「应用」（滚动条/打码这类有独立开关的按各自面板来）。

## 使用要点

- **更新**：manifest 开了 `auto_update`，酒馆会提示有新版本；也可以在面板右上角点云朵图标检查更新（同时问三个镜像、取最高的版本号，CDN 缓存不会让它误报「已是最新」）。
- **手机更新后界面没变**：酒馆加载扩展入口没有版本号参数，iOS Safari 容易吃旧缓存——强制刷新，或在 App 里清一次缓存。
- **滚动条的「应用 / 清除样式」**：面板里的改动只是预览，点「应用」才写进设置；点「清除样式」回到系统滚动条。
- **打码的「应用 / 还原」**：规则同样要点「应用」；替换词与黑框会在应用/还原时自动重渲一次当前聊天（否则已显示的消息不会变）。

## 兼容性与已知限制

- 需要酒馆 1.12+（1.19.x 为当前测试版本）。打码的渲染前替换依赖 `messageFormatter` 钩子，老版本会自动退回 DOM 扫描（功能一致，成本略高）。
- 与「酒馆助手（JS-Slash-Runner）」的渲染器共用时会提示接管；两边同时开会对同一条消息重复包装。
- 渲染器只处理「完整文档型」前端卡（含 `<body>` 或成对的 `<html>…</html>`），教程里出现 `<html>` 字样的代码块不会被当成卡执行。
- 头像优化不随本扩展发布：它需要自建的 `tavern-avatar` 服务端插件（把派生的展示图/大图生成到 `/avatar-display/`），前端显示脚本由后端自己注入。装了本扩展但没有该后端的酒馆不会发任何 `/avatar-display/` 请求。

## 目录结构

```
manifest.json          # 扩展清单（版本、加载入口、更新说明）
script.js              # 入口：设置面板 + 各模块装配
style.css              # 面板与卡片的样式
modules/
  ModelDisplay.js      # 模型名称
  Placeholder.js       # 输入框文案（含标语注入）
  DetailsFold.js       # 折叠框收起
  Scrollbar.js         # 自绘滚动条
  GlobalFont.js        # 全局字体
  ThemeColor.js        # 壁纸取色
  PrivacyMask.js       # 打码
  RecentFolders.js     # 主页按角色分组
  Renderer.js          # Apple 专研渲染器
  RendererTakeover.js  # 与其它渲染器的接管/恢复
  Platform.js          # 平台与特性自检
  Updater.js           # 检查更新
  util.js              # 公共小工具（escapeHtml）
  shared/
    stream.js          # 流式切段/签名/前端卡判定（纯逻辑，可单测）
    privacy-rules.js   # 打码规则：正则、黑框字符、替换（纯逻辑，可单测）
test/
  run.mjs              # 纯逻辑自测：node test/run.mjs
docs/screenshots/      # README 用图
```

## 自测

```bash
node test/run.mjs              # 16 项纯逻辑断言（切段、签名、正则、黑框、替换），不需要浏览器
node test/stream-harness.mjs   # 10 项流式集成断言，需要本地酒馆在跑（默认 127.0.0.1:8000）
node test/home-harness.mjs     # 9 项主页分组断言（展开/折叠/置顶/开关还原/重绘重建）
node test/model-harness.mjs    # 9 项模型名称断言（无图标不叠标签、图标晚到、换模型重画）
node test/scrollbar-harness.mjs # 3 项滚动条断言（overlay 注入、清除、无脚本错误）

# 或者一次跑完（需要浏览器与本地酒馆）
npm run test:all               # = test（纯逻辑）+ test:dom（三个 DOM 夹具）
```

DOM 夹具默认找 `D:/chrome-win/chrome.exe`（找不到就退到 Edge），Playwright 从
`STMD_PLAYWRIGHT` → 当前环境 → 本机工具目录依次找；路径都会在报错里列出来。

流式夹具的做法：不动扩展代码，在页面里伪造一条「带前端卡的最后一条消息」+ 假 chat 数组，
再按真实顺序发 `generation_started → stream_token_received → generation_ended`，断言 DOM：
未闭合的块不渲染、闭合后卡夹在原文位置、后续 token 不重建 iframe、生成结束保留视图、
编辑/切聊天能交还原生渲染。改流式逻辑前先跑它。

## 更新日志

见 [CHANGELOG.md](CHANGELOG.md)。版本号规则见 [VERSIONING.md](VERSIONING.md)。

## 许可

暂未指定开源许可。如果你要二次分发或修改后发布，请先开 issue 说一声。
