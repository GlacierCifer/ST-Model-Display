# 模块地图（代码导读）

> 改动「输入 -> 延后保存/渲染」类功能前，先读 [`BATCH_SAVE_RULES.md`](BATCH_SAVE_RULES.md)；老版本点「更新后端与前端」失败的版本分诊见 [`OLD_VERSION_UPGRADE.md`](OLD_VERSION_UPGRADE.md)。
> 快照：1.19.73（模块地图部分可能早于最新重构；路径以当前目录为准）。给「想找某个功能在哪个文件」的人（包括 AI 下个会话）用。
> 运行时酒馆加载 `bundle.js` + `style.css` + 当前语言 `locales/<locale>.json`；「测试中」相关 chunk
> 在打开设置/开发工具时才从根目录的 `stmd-*.js` 加载。`modules/` 下的文件是 esbuild 源码输入，
> 放哪个子目录不影响运行（改好 import 就行）；文案源在 `modules/messages/<locale>/<namespace>.json`。

## 加载约束（真正不能随便挪的）

酒馆扩展加载器只认扩展根目录下的 `manifest.json`，再按它里面的 `js` / `css`（相对扩展根）加载资源。
所以真正受限的是这些被路径写死的地方：

| 路径 | 为什么 |
|---|---|
| `manifest.json`（根） | 扩展加载器只读根下它；`Updater.js` / `ModelDisplay.js` 还会 `fetch(new URL('manifest.json', extensionRoot()))` 读版本 |
| `bundle.js`、`style.css`（根） | `manifest.json` 的 `js` / `css` 字段指向（`bundle.js?v=<version>`）。可挪到子目录，但要同时改 manifest 与 `build.mjs` 的输出 |
| `stmd-*.js`（根） | esbuild splitting 的按需 chunk（Beta / Devtools / 共享块），必须放扩展根目录：酒馆外部模块的相对路径按根目录深度生成（如 `../../../../script.js`），放子目录会 404 |
| `locales/<locale>.json`（根） | 运行时按当前语言 fetch；由 `modules/messages/<locale>/*.json` 在 build 时合并生成，文件名必须与语言目录一致 |
| `modules/model_icons/*.svg` | `modules/ModelDisplay.js` 里 `new URL('modules/model_icons/' + filename, extensionRoot())`，运行时按相对路径加载 |
| `script.js`（根） | 只是 `build.mjs` 的 entry（ST 不直接加载它）；挪了要改 build 入口 |

其余（`modules/**`、`shared/`、`test/`、文档）放哪都行，因为都被打包进 `bundle.js` 或只给测试/构建用。

## 顶层

| 路径 | 做什么 |
|---|---|
| `script.js` | 源码入口：设置面板 HTML（6 个页签、卡片流）、装配各模块 `init`、面板事件绑定（含更新按钮） |
| `modules/` | 源码模块（`scrollbar/` `beta/` `shared/` `model_icons/` 等）与 `messages/<locale>/*.json` 文案源 |
| `style.css` | 扩展的全部样式（面板、卡片、滚动条、渲染器、打码等） |
| `build.mjs` | esbuild 打包：`script.js` → `bundle.js` + `stmd-*.js`（splitting）；合并 `locales/*.json`；写入版本/语言列表/扩展根 |
| `manifest.json` | 版本号（唯一的版本来源）、`js` / `css` 带 `?v=`、更新说明 |
| `test/` | `run.mjs` 纯逻辑单测（当前 182 项）；`*-harness.mjs` 需要真酒馆的 DOM 夹具；`ui/` 离线面板夹具 |
| `types/` | 酒馆本体模块的 shim 声明（CI 拿不到它们）+ 全局补丁 |
| `docs/` | 本文件 + README 截图 |

## modules/ 顶层（按域大致分组）

### 显示 / 聊天

| 文件 | 做什么 |
|---|---|
| `ModelDisplay.js` | 每条消息时间戳旁显示「当次生成模型名」；关键词映射成图标/自定义文案 |
| `Placeholder.js` | 输入框占位文字替换（角色标语）+ 标语注入 |
| `DetailsFold.js` | 消息里折叠框的底部「收起」按钮 + 合动画 |
| `LongChat.js` | 长聊天离屏跳过渲染（`content-visibility: auto`，60 楼以上才生效） |
| `GlobalFont.js` | 全局字体替换（字体文件/规则，可跨设备同步） |
| `ThemeColor.js` | 壁纸取色 → 主色/重点色 → CSS 变量 `--stmd-accent` / `--stmd-wall-dominant` |
| `DayNight.js` | 昼夜模式：跟随设备/固定日夜间，切壁纸、切主题、**页面底色**（页面主色 / 自定义颜色） |
| `PrivacyMask.js` | 打码：替换 `***` / 黑框 `█` / 模糊；名字、头像、正文 |
| `PersonaBranch.js` | 原生人设面板里的分支（建立/成为/移除/切换、文件夹收拢、排序、分页） |
| `RecentFolders.js` | 主页「最近聊天」按角色分组文件夹 |
| `CharacterDeleteWorldbook.js` | 删除角色后提示是否一起删除它关联的主世界书；还有别的卡也关联时列出名字提醒 |
| `Renderer.js` | Apple 专研渲染器（前端卡、流式卡渲染、iframe 挂载/回收） |
| `RendererTakeover.js` | 与其它渲染器（酒馆助手等）的接管/恢复 |
| `RegexBatch.js` | 正则开关批量生效：拨动先记下，关闭正则面板后统一保存并 reload 一次（不碰酒馆源码） |
| `EditBatch.js` | 人设编辑批量保存：角色表单/用户人设描述失焦时才保存一次，成功提示由 batchNotify 控 |
| `WorldInfoBatch.js` | 世界书编辑批量保存：挂起防抖后的 `/api/worldinfo/edit`，离开条目区/切换书/收面板时统一发一次 |
| `Platform.js` | 平台检测（苹果渲染器用） |
| `PointerSort.js` | 共享指针拖拽内核（预设/正则/世界书列表排序用） |
| `FolderBackdrop.js` | 自建文件夹（预设 / 世界书 / 正则）共用的底色层 |
| `Toast.js` | 轻提示（优先用酒馆自带 toastr） |
| `util.js` | 公共小工具（escapeHtml 等） |

### 世界书

| 文件 | 做什么 |
|---|---|
| `WorldInfoUI.js` | 世界书面板（chips 显示 / 紧凑条目） |
| `WorldInfoDrag.js` | 世界书条目拖拽 |
| `WorldInfoFold.js` | 世界书条目折叠 |
| `WorldInfoFolders.js` | 世界书文件夹视图 |
| `WorldInfoGroups.js` | 世界书分组（只当过滤器） |
| `WorldInfoMobileFit.js` | 世界书移动端防横向溢出 |
| `WorldInfoToolbar.js` | 世界书工具栏收纳 |

### 预设 / 正则

| 文件 | 做什么 |
|---|---|
| `PresetCollapse.js` | 预设界面折叠（采样/上下文/Logit 等设置块） |
| `PresetDrag.js` | 预设提示词列表指针拖拽 |
| `PresetGroups.js` | 预设分组（起止范围式） |
| `RegexDrag.js` | 正则列表（全局/角色/预设）指针拖拽 |
| `RegexGroups.js` | 正则脚本分组文件夹 |

### 后台 / 网络 / 性能

| 文件 | 做什么 |
|---|---|
| `ResumeGen.js` | 后台生成恢复：生成走插件代理、回来按捕获补全；保存结果以 fetch 观察器为准 + 退避重试（1.17.220） |
| `GenState.js` | ResumeGen 的状态集中处：pending/recovered、`genRuntime`、`pendingForChat`（纯逻辑可单测） |
| `SaveGzip.js` | 保存设置压缩（`Content-Encoding: gzip`；本机/内网不接管） |
| `SettingsCache.js` | 设置请求复用 L1：get 缓存/去重；save 去重（支持 ST 压缩后的 Uint8Array）+ 在飞合并 |
| `SettingsPersist.js` | 设置跨会话复用：Service Worker 缓存 `/api/settings/get` 整份响应（按后端 hash） |
| `Updater.js` | 检查更新 / 更新 / 清理重装（走酒馆 `/api/extensions/*`） |
| `Backend.js` | 后端（tavern-tools）能力发现与缓存 |
| `FeatureHost.js` | 模块挂载表：有后端 + 用户开着 → 才挂 fetch 接管等 |
| `Boot.js` | 启动测速：欢迎页/完全稳定耗时 + 启动时间线（面板「启动测速」） |
| `PerfLog.js` | 卡顿日志：longtask / 慢请求 / 事件慢，20 秒批量上报；面板卡顿排行 |
| `Beta.js` | 「测试中」编排：探测、挂载、动作执行 |
| `AvatarOptimize.js` | 用户头像优化：懒加载 + 缩图（默认手机开/电脑关） |

### 子目录

| 路径 | 做什么 |
|---|---|
| `modules/scrollbar/` | `Scrollbar.js` 门面拆出来的部件：`core.js`（逻辑/状态）、`settings.js`（设置面板）、`style.js`（生成 CSS）、`overlay.js`（自绘滚动条）、`debug.js`、`deps.js`（ST 依赖集中） |
| `modules/beta/` | 「测试中」的内部件：`constants.js`、`classify.js`（HTTP→状态，纯函数）、`features.js`（功能清单）、`panels.js`、`render.js`（面板 HTML，纯函数）、`Devtools.js`（黑框终端 + 实时后端，打包成懒加载 `devtools.js`） |
| `modules/shared/` | 纯逻辑/公共：`stream.js`（流式切段/前端卡判定）、`privacy-rules.js`、`day-night.js`（昼夜解析 + 页面底色兜底色）、`persona-branch.js`（树）、`net.js`（内网判定）、`request-headers.js`（CSRF 头）、`extension-root.js`（扩展根/版本） |
| `modules/model_icons/` | 10 个模型图标 svg（运行时按 `modules/model_icons/<file>` 加载） |

## 测试入口

| 命令 | 说明 |
|---|---|
| `npm test` | `test/run.mjs` 纯逻辑单测（当前 182 项，不需要浏览器） |
| `npm run typecheck` | `tsc --noEmit`（checkJs + JSDoc） |
| `npm run test:ui` | 离线面板夹具（不依赖酒馆） |
| `node test/*-harness.mjs` | 需要本机酒馆在跑的 DOM 夹具（流式/主页/模型/滚动条/昼夜/占位） |
| `npm run build` | 重建 `bundle.js` + `devtools.js`（改完源码必须重建并把产物一起提交） |
