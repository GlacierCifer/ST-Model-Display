## 1.20.0 — 2027-01-01

### 聊天顶栏（新功能，默认关闭）

- 在小美化集里新增自有「聊天顶栏」（`modules/ChatTopBar.js`）：参考旧 Chat Top Bar 的交互重新实现，**不是独立扩展、也不修改旧 `Extension-TopInfoBar` 的文件**；设置路径为 **小美化集 → 聊天 → 聊天顶栏**，默认关闭。
- 控件：[刷新] [当前角色/群聊记录] [搜索] [上翻页] [下翻页]。记录下拉列出当前角色的聊天记录（群聊同样支持），切换走酒馆现有前端 API；搜索只高亮当前聊天 `.mes_text` 的命中词（不隐藏/不筛选消息）；短按约 85% 视口平滑翻页，长按约 0.55 秒回顶/回底（长按后不额外触发短按）；刷新按钮就地二次确认（2.5 秒内再点执行整页刷新，点别处/Esc 取消）。
- 底色三档：**全透明**（默认）/ **整条模糊** / **仅搜索和下拉框模糊**。模块样式自包含，不依赖旧插件或主题专用规则。
- 布局：浮层定位 + `#chat` 内 spacer，`#chat` 顶部仍为 0；载入/切换聊天重写 `#chat` 内容时自动补回 spacer 并保持贴底；避开 `#show_more_messages` 的 `order:-1`，同时让滚动条 overlay 轨道保持 `order:-9999`（spacer 用 `-9998`），修掉两者同时开启时滑块可能反向/停半路的冲突。
- 说明：旧 `Extension-TopInfoBar` 若还启用，会和新栏各显示一条；本次不自动禁用或隐藏它（由用户自行关闭/移除）。云酒馆的旧插件目录已由用户移除。

### 启动诊断与性能日志

- 性能优化页顶部新增「导出启动诊断」按钮（在「高级 → 测试中 → 性能优化」，不需要展开详情）：一键下载 `stmd-startup-diag-*.json`，包含插件/酒馆/后端版本、启动时间线、模块初始化耗时与失败、加速补丁逐项状态、已安装/已加载扩展、关键接口与资源耗时、UI 冲突快照、错误记录和设备环境；不含聊天正文/账号/令牌，资源 URL 去查询串，错误与调用栈做脱敏。
- 原来的「导出诊断日志」实际只管后台生成恢复，已改名「导出恢复诊断」，避免和新按钮点混。
- 恢复诊断去重：后台生成恢复面板已经挂载时，卡顿排行里的同名备用入口自动隐藏；后端不可用或恢复功能关闭时才保留卡顿排行里的备用入口，避免整页出现两个「导出恢复诊断」。
- 日志/性能记录瘦身：启动测速观察器在启动结算后断开，主页出现后断开 `#chat` 的 MutationObserver；「记录卡顿日志」关闭时真正卸载观察器/定时器/监听并清空待传队列，重新开启再装回；启动诊断不再单独装长任务观察器，长任务统一由卡顿日志记录。
- 新写入的慢请求遥测只记录 pathname，不再带查询串（历史遥测文件里的旧 URL 需另行清理）。
- 验证：前端单测 303 项、聊天顶栏离线夹具 73/73、UI 夹具 30/30、`npm run verify` 6 项；云端 430×932 Chromium 移动模拟全流程 17/17（含三档底色、滚动条跟随、导出按钮/内容/隐私检查）、日志清理探针 8/8、恢复诊断去重探针 2/2。**真实 iPhone WebKit 上的长按/模糊手感未单独验证。**
- 本次前端发布，后端仍为 **0.8.134**，不需要更新后端。

## 1.19.162 — 2027-01-01

### 前端退出/重启后的消息取回通知

- 冷启动识别：本页加载前（`startedAt < BOOT_AT`）已开始、还没取回的后台捕获，作为“退出/重启后待取回”的旧捕获单独跟踪；本页内新开始的生成不算。
- 旧捕获仍在 `running` 时，在输入框上方显示既有阶段条 **`正在取回结果…`**，不覆盖新生成的 `正在组装提示词…` 等阶段；每次 sync 仍确认 `running` 就重置 120 秒无进展计时，连续 120 秒没有确认才收起，之后再次确认 `running` 会重新显示。切聊天、卸载包装器/关闭功能时只收起自己显示的 recovering；阶段显示子开关关闭时不显示阶段条。
- 取回完成通知：冷启动自动补回/确认完成后，复用既有“后台生成已完成，已补回聊天（N 字）”提示；覆盖 **`backendCommitted` 本地已完整直接 ack**、`chatHasCapture` 保存后 ack 等原本静默的路径。与 `finalizeCapture` / `reformatBackendMessage` 已有的提示按捕获 id 去重，同一条只通知一次；冲突提示、手动处理、空捕获清理、过期清理不弹“已取回”；同一页面内已通知/已放弃的捕获在切聊天/重挂后不重复提示（`ignored`/`notified` 保留）。
- 启动时机：后端探测通过并挂载 fetch 包装器之后立刻主动触发一次 `recover()`（仍在后端检测之后，不提前挂载）；本页已开始新生成或 `pending` 是本页写入时跳过这次触发，交给原有恢复时机。
- 配套后端 **0.8.134** 修复补丁尾标记在 HTML 中泄漏成可见文字：升级后端后需重放一次补丁（`materialize --patches materialized` 或面板补丁对账）；前端通知本身不依赖该修复。
- 前端单测 265 项通过（新增 11 项冷启动取回归档：running 显示/续期、完成只通知一次、静默 ack 路径通知、本页生成不误报、新生成不被覆盖、显示开关关闭、冲突/空清理/过期不通知、被别处清理 prune、切聊天/卸载收起、已通知记录保留）。

## 1.19.161 — 2026-12-31

### 启动优化：取消后台生成恢复的提前挂载

- 用户反馈打开功能后冷启动/刷新酒馆明显变慢，并指出“加载放在后端检测之后就行，没必要提前”。1.19.158 为解决刚进页面立刻点生成被误判直连，给 `resumeGen` 增加了 `eagerWhenInstalled`：`FeatureHost.applyFeatures` 在 `await Backend.discover(...)` 之前就安装 fetch 包装器。现在按用户要求移除该提前挂载，恢复为 **先探测后端、补能力表，再按能力/版本挂载** 的原启动顺序；`ResumeGen` 不再提前挂 fetch 包装器。
- 保留真正的防直连误判修复：`Backend.available()` 在已知有效版本遇到一次临时探测 error 时仍按版本判断（`missing`/无版本/版本过低才不可用），`Backend.mode()` 有版本缓存时视为 installed；包装器在已挂载时仍只对 confirmed missing 或版本 < `0.8.131` 直连，`error/unknown` 先尝试代理、404 HTML 安全回退。新测试覆盖“探测未完成前不挂载、探测成功后才挂载并接管、missing 后卸载”。
- 取舍：冷启动/后端探测很慢时，如果用户刚进酒馆立刻点生成，包装器可能还没挂上，这一轮会走原生直连；用户明确接受这个取舍。后端检测完成后的正常生成仍走代理捕获。
- 前端单测 254 项通过（删掉 3 项提前挂载用例，新增 4 项“不提前挂载/探测完成后再挂载”回归）。

## 1.19.160 — 2026-12-31

### 补回结果期间不再误显示“已结束”

- 根因：切后台后代理 fetch 以 `TypeError`（Load failed）断开，包装器已显示 `连接中断，等待后台恢复…`；但酒馆外层 Generate 收尾会 emit `GENERATION_ENDED`，`ResumeGen` 当时无条件 `finishStage('ended')`，于是结果还没补回页面就提前显示“已结束”。云端实锤：服务端 15:47:34 已确认捕获，15:48:14 生成完成（正文 3185 / 推理 4384），15:48:44 后端写入，前端 15:49:05 才真正恢复并 ack。中间约 1 分钟的阶段条显示了“已结束”，容易让人以为可以重试；重试的新生成会和恢复写回撞车，第一版被覆盖（用户已重新生成，不恢复旧记录）。
- 新增阶段 `recovering`（中文 `正在取回结果…` / 英文 `Retrieving result…`，info 灯），`reconnecting → recovering` 沿用同一次生成的计时，不写任何“切后台/保持前台”提示；阶段显示开关关闭时同样不显示。
- 开始跟踪“服务端已确认接管”的捕获：捕获确认轮询看到 `running`（`generation-received`）时记下 id/type/index。`GENERATION_ENDED` 时若阶段仍处于 `reconnecting`/`recovering` 且 pending 就是这条确认捕获，不再结束，改为 `showStage('recovering')`，并记诊断 `generation-ended`（`recovery-pending`）。正常成功完成、无确认捕获、pending 已不在时仍按原逻辑短暂显示“已结束”；用户停止仍显示“已停止”。新一轮主生成开始会清掉旧恢复跟踪，绝不覆盖新生成的阶段。
- 恢复真正把结果写回/补回聊天并保存（`incremental` / `write-back` applied、重载后本地完整 ack、`ackCapture` 成功、冲突追加成功、空/过期清理等）之后，才 `finishStage('ended')` 短暂显示“已结束”再隐藏。等待 ack、冲突选择、网络重试期间保持“正在取回结果…”；选择“以后再说”会收起阶段条而不是显示已结束。
- 兜底：确认捕获 60 秒无进展（页面可见且不在恢复/等用户选择）时先主动触发一轮 `recover()`，再给 5 秒宽限；仍无进展则收尾并记 `generation-ended/recovery-timeout`，**不清 pending**，网络恢复后恢复流程仍可把结果补回。页面隐藏时不计超时，切回前台重新计时；恢复每看到该捕获（running/已提交）都会续期，正常生成超过 60 秒也不会误收尾。
- 前端单测 253 项通过（新增 9 项覆盖：断线 + ENDED → recovering、挂起 ack 期间保持 recovering、写回后才 ended、正常完成仍直接 ended、STOPPED 不翻回、无确认/pending 不进 recovering、60s 超时兜底、新生成竞态、冲突等待/丢弃）。

## 1.19.159 — 2026-12-30

### 生成阶段提示做成可选项

- 「后台生成恢复」面板顶部新增子开关 **“在输入框上方显示生成阶段”**（`#stmd_resume_stage_enabled`，默认开启）。它只控制阶段行是否显示，不是独立 Beta 功能、不新增恢复总开关；关掉后代理捕获、续流、写回、恢复诊断照常工作。
- 设置存 `stmd.gen.stage.enabled`（只有明确 `'0'` 才关闭；读取失败/隐私模式默认开启）。关闭时立即收起当前阶段行、移除 `stmd-gen-stage-active`、停计时，并停掉“捕获确认”轮询（不再请求 `/generation/get`）；重新开启后下一次阶段事件恢复正常显示。
- 恢复面板去掉原先的静态说明句，改为这个子开关；中英文文案同步。未开启阶段提示时仍记录 `generation-start` / `generation-send`，恢复行为不受影响。
- 前端单测 244 项通过。

## 1.19.158 — 2026-12-30

### 手机端阶段行收进输入框卡片

- 根因：1.19.156/1.19.157 的阶段行插在 `#form_sheld` 里、`#send_form` 之前，把 `#form_sheld` 撑高；iOS玻璃主题在触屏下给 `#form_sheld::before/::after` 画了圆角光晕（`inset:0`），而 `#send_form` 的玻璃背景从自身顶部开始，于是状态行被包进一层额外的圆角容器，看起来像“多出一个跟输入框类似的框”。
- 现在 `#stmd_gen_stage` 作为 `#send_form` 的第一个全宽子行（`#nonQRFormItems` 之前），和输入区共用同一张玻璃卡片；`#form_sheld` 的圆角光晕只包一个盒子。状态行显示时给 `#send_form` 加 `stmd-gen-stage-active`，隐藏主题顶部拖拽横线并取消 `row-gap`；隐藏、卸载时恢复。仍是无底色、无边框；桌面与窄屏都生效。

### 4px 小号发光指示灯

- 阶段圆点从 7px 改成 4px 核心、无底色无边框，用多层 `box-shadow` 做灯圈与柔光（参考 iOS玻璃主题 checkbox 的亮灯效果）：`info` 用文字色柔光，`ok` 用 `--progSuccessColor` 绿色亮灯，`warn` 用 `--SmartThemeQuoteColor` 琥珀亮灯，`muted`（结束/停止）变暗且不发光；静态发光，不闪。

### 发送阶段不再等模型响应头

- 代理请求开始后，每 500ms（首次延迟 500ms）轻量轮询 `GET /generation/get?id=<id>&light=1`，最多 16 次/约 9 秒；后端一创建捕获且 `status==='running'`，立刻切到 `{{char}}正在输入…` 并记诊断 `generation-received`，不再等上游模型返回响应头。
- 代理响应 resolve/reject、404 直连、safe-retry 直连、上游错误、网络失败、用户停止/Abort、卸载时都会立刻停止轮询；轮询回调再次确认仍处于 `sending` 且未中止，晚到结果不会覆盖 `direct`/`reconnecting`/`stopped`。

### 修复“刚进页面/探测超时又被判成直连”

- 云端实锤：0.8.133 正常（真实生成已经由代理捕获并保存）；但 14:35 一次生成只有 `generation-start`、没有 `generation-send`，服务器也没收到 `/gen-proxy`，直接打了原生 `/api/backends/chat-completions/generate`。原因是页面刚加载时后端探测可能一次超时：`Backend.discover` 记 `result:'error'` 并把 `absentUntil` 设到 60 秒后，`Backend.available` 因此返回 false，包装器就绕过了代理；而 FeatureHost 仍因能力缓存保持挂载。
- `Backend.available()` 改为：`missing`/无版本/版本低于最低要求才不可用；已知有效版本遇到一次探测网络错或超时（`result:'error'`）仍按版本判断为可用。`absentUntil` 继续限制 `discover` 重试频率与 `knownAbsent`。`Backend.mode()` 在缓存仍有版本时也视为 `installed`，避免临时 error 把老用户判成没装后端。
- 包装器只在“确认没有后端”（`missing`/`knownAbsent`）或“明确版本过旧”（版本存在且 < `0.8.131`）时原生直连，并新增诊断事件 `generation-direct`（`backend-known-absent` / `backend-too-old`）。`error`/`unknown` 时仍先尝试代理，代理路由 404 HTML 会走原有安全回退。
- `FeatureHost` 新增仅给 `resumeGen` 的“提前挂载”：`installed` 且用户开启恢复时，在后端探测 `await` 之前先挂 fetch 包装器；探测最终确认 missing、版本过旧、能力明确不可用、用户关闭或切纯前端时再正常卸载。这样刚进页面、后端还没确认好时点生成，也会先尝试代理而不是直接直连。
- 前端单测 239 项通过（新增覆盖阶段行在输入框卡片内、旧节点搬移、4px LED/无底色、捕获 running 提前切换、404 不误报、safe-retry/停止后晚到轮询不覆盖、Backend 超时后仍可用、error/unknown 走代理、0.8.130/knownAbsent 才直连、提前挂载与卸载）。

## 1.19.157 — 2026-12-30

### 生成阶段提示：去掉底色/边框，改为纯文字状态行

- 输入框上方的 `#stmd_gen_stage` 不再有半透明底色、边框和圆角；改为直接显示在输入区上方的一行小字（圆点 + 阶段文字 + 很小的已用时），只通过圆点颜色区分普通/生成/警示状态，不抢视线，也不再像额外浮层或胶囊条。
- 保留位置（`#form_sheld` 内、`#send_form` 之前）、阶段切换、角色名、直连区分、计时和停止按钮兜底逻辑；窄屏间距略微收紧。

## 1.19.156 — 2026-12-30

### 后台生成恢复：输入框上方显示生成阶段

- 新增 `ResumeStage.js`（只由 `ResumeGen` 使用，**不注册独立功能/开关**；沿用“后台生成恢复”总开关）：在 `#form_sheld` 内、`#send_form` 之前显示紧凑的一行状态条（`#stmd_gen_stage`），隐藏时不占位，`pointer-events:none`，走酒馆主题变量，窄屏缩小字号；关闭/卸载恢复时移除并停表。
- 阶段（不显示“先别切后台/可切后台”等提示语，只显示阶段文字 + 很小的已用时）：
  - `GENERATION_STARTED`（非 dryRun、normal/regenerate/swipe/continue，恢复已启用且包装器已挂载）→ `正在组装提示词…`；
  - fetch 包装器真正开始代理请求 → `正在发送内容…`；
  - 代理响应 HTTP 2xx（后端已收到并开始捕获）→ `{{char}}正在输入…`，角色名优先取当前 `ctx.name2`（群聊取当前说话人），再取 `{{char}}` 替换/角色卡名，兜底“角色”；
  - safe-retry 直连原地址、404 HTML 后端不存在回退、knownAbsent/低版本直接透传 → `正在直连生成…`（与已接管的“正在输入”严格区分，不再诱导用户以为可切后台）；
  - 断流切 `/generation/raw` 续流 → `正在续流…`；网络失败/代理非安全错误 → `连接中断，等待后台恢复…`；
  - `GENERATION_ENDED`/`GENERATION_STOPPED` → 短暂 `已结束`/`已停止` 后隐藏（STOPPED 可覆盖先到的 ENDED）；新生成开始时重置计时。
- 新增诊断事件 `generation-start`（提示词组装开始）与 `generation-send`（代理请求真正发出）；以后导出可区分“开始过但请求没发出”。恢复面板只加中性说明“生成时输入框上方会显示当前阶段。”，不加新开关。

### 修复：提示词未发出时点停止，发送/停止按钮都消失

- 原因：酒馆 `deactivateSendButtons()` 用 `body[data-generating=true]` 隐藏 `#send_but` 并显示 `#mes_stop`；`stopGeneration()` 只隐藏停止按钮，发送按钮要等外层 Generate Promise 的 `unblockGeneration()`；请求还在组装提示词阶段就被切后台冻结时，外层迟迟走不到恢复按钮，于是两个按钮都消失。
- 现在监听 `GENERATION_STOPPED`：显示“已停止”，并排 1.5 秒兜底；到点若仍 `generating` 且 `readPending()` 为空（没有服务器捕获），先取酒馆模块调 `setSendButtonState?.(false)`（兼容旧版 ST），再调 `ctx.activateSendButtons()` 恢复发送按钮并收起阶段条。有 pending 时绝不调用该兜底，继续走原 stopServer/watchdog/recover；正常 `GENERATION_ENDED` 仍由酒馆恢复，不用兜底。
- 前端单测 227 项通过；新增阶段切换/角色名/直连警示/关闭卸载/结束收尾/停止兜底/诊断事件共 7 项。

## 1.19.155 — 2026-12-30

### 恢复诊断日志与一键导出

- 新增 `ResumeDiag.js`：本地环形缓冲（最多 120 条、7 天，刷新/切后台仍在）+ 批量上报（约 1 秒防抖、每批 30 条）到后端 `/generation/event`；后端不可用或接口 404/403 时静默降级，不阻塞恢复。
- 记录恢复决策元数据：生成请求网络失败/代理错误/safe-retry、流续传、正常完成、ack 成功/被拒、保存失败、`recover` 的每条路径（ack / reformat-backend / incremental / reload / wait / conflict / claim-fail / write-fail / manual / expired / empty-clean / watchdog）、watchdog 404、冲突选择等；不记录聊天正文、聊天标题、chatId、消息对象、请求头或密钥。
- 导出 JSON 合并本地事件和服务端事件（按 at+kind+id+decision+reason 去重、时间正序），包含扩展/后端版本、完整设备环境、当前 pending/运行状态、服务端脱敏捕获摘要；文件名 `stmd-gen-diagnostics-YYYY-MM-DD-HHMMSS.json`。**不含聊天正文、聊天标题、chatId、请求头或密钥。**
- 设备信息采集（纯本地）：扩展版本、User-Agent、浏览器名称/版本（Chrome/Edge/Firefox/Safari/微信/Opera/三星等；Chromium 优先 UA-CH 的 fullVersionList）、系统名称/版本（Android 版本优先 UA-CH platformVersion，避免被 UA 冻结值误导）、设备型号（Android 优先 UA-CH `model`，iOS 记 iPhone/iPad；占位符 `K`/`wv` 不记成机型，并标注 `deviceModelSource: ua-ch/ua/unknown`）、平台/架构/位数、语言/时区、屏幕/视口/DPR、触控、移动端、独立窗口状态。
- UI：后台生成恢复面板始终显示“导出诊断日志”按钮和说明（补丁未加载也显示，在折叠外）；性能页 PerfLog 面板也有同一入口（后端不可用、恢复卡被隐藏时仍可导出）。点击后按钮显示“导出中…/已导出/导出失败”。
- 兼容：`MIN_BACKEND` 保持 0.8.131，不强制旧后端升级；诊断接口缺失时导出本地事件与环境（`server.ok=false` 说明原因），恢复不受影响。服务端诊断账本需后端 0.8.132。
- 前端单测 220 项；新增覆盖设备解析（UA-CH / Android / iOS / Windows）、白名单与环形缓冲、上报、导出合并去重、无后端降级、按钮入口、恢复冲突/已提交 ack 事件。`verify:backend` 加入 `test-gen-diagnostics`（7 步）。

## 1.19.154 — 2026-12-30

### P0：只有确认请求没到酒馆才允许直连重发

- 代理自己的错误（`x-tt-proxy-error: 1`）只有在同时带 `x-tt-proxy-safe-retry: 1` 时才允许 `original(input, init)` 直连重发；超时 504、HTTPS 已连接后的错误、上游自己的 502/504 都不再重发，避免重复生成、重复计费。
- 404 HTML 的“后端不存在”回退与上游 JSON 404 处理保留；没有 safe-retry 的代理错误返回错误响应，捕获与 pending 保留给恢复。
- `MIN_BACKEND` 提到 **0.8.131**；更低版本的后端即使能力表可用也不接管（Beta 页门槛与中英文 `oldBackend` 文案同步），避免旧协议下出现 504 直连/短正文误判。

### P0：完成标记 `stmdGenFinal` 与后端已提交半截保护

- 流式响应正常读完、原始 SSE 续流读到结束哨兵、非流式成功响应、`finalizeCapture` 写回后都记录完成；`MESSAGE_RECEIVED` 时给消息 `extra.stmdGenFinal = true` 并同步当前 `swipe_info`，在酒馆保存前写入；流中断/停止不打标记。
- `chatHasCapture` / `findCaptureMessage` 对带本次 id 且含 `stmdGenFinal` / `stmdBackend` / `stmdBackendFormatted` 的消息按完整处理；没有完成标记的半截仍按“正文严格前缀”判断。
- 后端已写入但本地同 id 只是半截时不再直接 ack，改为增量替换/补回或等待恢复；`chatMetadata.integrity = committedIntegrity` 只在真正接管（增量写回、reformat、reload）之前对齐，本地比后端新、未接管时不动。

### P1：并发与恢复收尾

- 后端已提交的增量写回遇到酒馆仍在流式生成时先等待；旧 `backendCommitted` 捕获不会停掉当前另一条生成。
- recover 遇到冲突、claim 失败、写回失败继续处理后面的捕获，不再整批阻塞；冲突提示 120 秒自动消失后到点自动再给一次处理入口，120 秒内不重复刷屏，用户选“以后再说”仍保持延后。
- watchdog 遇到 `/generation/get` 404（捕获已不存在）立即强制收尾、清 pending、恢复按钮并触发 recover，不再永远卡在“生成中”。

### P2：验证流水线

- `scripts/verify-backend.mjs` 加入 `test-gen-capture`、`test-gen-commit`、`test-gen-proxy`，现共 6 步；前端单测 212 项。

## 1.19.153 — 2026-12-30

### 后台恢复改为增量渲染，不再整页 reload

- 后端已直接写入时，`recover()` 不再默认 `reloadCurrentChat`：
  - 本地已有这条消息的（后端原文）：只更新这一条并保存；
  - 本地仍能对上锚点（normal / regenerate / swipe / continue）：用酒馆自己的 `saveReply` 增量补回/替换这一条；
  - 重新生成时 ST 已把旧回复从内存 pop 掉（`no-old-reply`、本地长度正好等于 `meta.index`）：只补回一条新回复，不重载整页；
  - 只有其他无法增量处理的冲突、且本地没有比服务端更新时才回退整页重载。
- 后端 0.8.130 在捕获里保存写入时轮换的新 `integrity`（`committedIntegrity`）；前端保存前对齐 `chatMetadata.integrity`，增量保存能通过酒馆的完整性检查。
- 重载后仍按原逻辑补跑 `cleanUpMessage`/正则并 ack；没有生成时不触发。

## 1.19.152 — 2026-12-30

### 修复：重新生成后本地缺了旧回复，后端已写入却不重载

- 事故：重新生成时酒馆先把旧回复从 `ctx.chat` 里 pop 掉；流被切后台/网络打断后，本地最后一条变成 user。`reconcileCapture` 报 `no-old-reply`，旧逻辑要求 `generatingNow()` 或 `localPlan.action === 'apply'` 才重载，于是后端明明已写入、捕获也还在，前端却卡在冲突提示/不拉取（日志：`commit ok=1 index=370`、`net-error`，捕获未 ack）。
- 现在 `backendCommitted` 且本地没有这条完整回复时：只要本地聊天长度不超过后端应有长度（`meta.index + 1`），就按后端文件重载，不再要求旧回复还在内存里；本地已有更新消息（长度更大）才不重载。重载后照常补跑 `cleanUpMessage`/正则、保存、ack。
- 补单测：本地只剩 user（旧回复已被 pop）时仍能从后端文件重载并 ack。

## 1.19.151 — 2026-12-30

### 修复：切后台时代理网络失败被误当成「代理失败」删捕获 + 直连重发

- 事故证据：用户点击发送后切后台，浏览器报 `Load failed`；旧代码在 fetch 包装器的 catch 里把它当成代理失败，`ackCapture(id, 'fallback-error')` 删掉捕获，然后 `return original(...)` 直连重发——既可能二次调用模型，又让已生成/已由后端写入的回复无法被前端恢复，出现“前端没消息”。
- 现在网络层错误（`Load failed` / `Failed to fetch`）**不 ack、不消费 pending、不直连重发**：只记 `gen-ping?net-error=1`，`scheduleRecover(2000)`，把错误抛回酒馆；捕获保留在服务端，页面回来/网络恢复后由 `recover()` 用 `/generation/sync` 找回，必要时从后端写入的文件重载并格式化。
- 补单测：网络失败时只尝试一次代理请求，不回退 `/api/backends/...`，不 ack，pending 保留。

## 1.19.150 — 2026-12-30

### 修复：内存里有回复 ≠ 已保存，不能凭这个 ack 删捕获

- 事故证据：15:09 那条捕获结束 `status=ok` 后，前端以 `already-in-chat` ack 删除了它，但聊天 JSONL 从 04:03 起再没变过。原因是 `recover()` 用内存里的 `ctx.chat` 判断“已经在聊天里”，而浏览器流式保存可能没成功（切后台/断网/保存被中断）。
- 现在前端 `chatHasCapture` 命中后先触发一次保存，**不直接 ack**；等 `onChatSaveSettled` 确认保存成功、且服务端 `/generation/ack` 核对聊天文件里确实有这条完整回复并删除捕获后，才标 recovered、清 pending。ack 被拒（409 `not-persisted`）会继续重试。
- 服务端同步加磁盘验证（后端 0.8.128），即使旧前端或别的客户端再按内存判断来 ack，也不会误删。
- `onChatSaveSettled` 现在等 ack 成功后才标记 recovered；保存成功先清 pending（保存已确认），避免旧 pending 留给下一轮。

## 1.19.149 — 2026-12-30

### 后台直接写入的回复由前端补跑清理/正则

- 后端直接写入的原文带 `stmdBackend` / `stmdBackendRawHash`；前端回来发现这条消息还没格式化时，用模型原文重新跑一遍酒馆自己的 `cleanUpMessage` 和推理正则，更新 `mes` / `swipes` / `swipe_info` / 推理后通过酒馆保存，再 ack 删除捕获。**不调用模型 API。**
- 如果用户在原始消息上改过字（哈希对不上），不覆盖用户改动，直接按用户版本收尾。
- `continue` 的思维链只对新追加部分做正则（后端记录 `stmdPrevReasoningLen`）；`swipe` 只格式化新滑动。
- 原先 1.19.148 的“后端写入 → 前端重载并直接 ack 原文”改为“重载 → 前端格式化 → 保存 → ack”。

## 1.19.148 — 2026-12-30

### 后台生成：后端直接写聊天文件；切后台不再卡死在“生成中”

- **后端直接写**：后端 0.8.126 起，主生成完成后若浏览器没有在延迟窗口内认领/确认，服务端按生成锚点把回复直接写进聊天 JSONL（打 `stmdGenId` + `stmdBackend` 标记）。浏览器退出/被杀，聊天文件本身也会更新。
- **前端以文件为准**：`recover()` 看到 `backendCommitted` 且本地聊天还没有这条回复时，不再 `saveReply`：先停掉本地卡住的生成，再用酒馆自己的 `reloadCurrentChat` 从文件重载，最后 ack 删除捕获。没有进行中的生成就不触发。
- **修卡死**：`recover` / `watchdog` / `claim` / `ack` / `stop` 的请求都加了 8–12 秒超时；`recovering` / `watchBusy` 超过 30 秒视为过期，避免切后台后一个挂起的 fetch 把整个恢复链路永久锁死；服务端捕获已完成超过 20 秒而本地还停在“生成中”时，直接停本地流并恢复，不等下一轮看门狗。
- **认领放宽**：出错/停止但已有内容的捕获也允许被认领写回（后端一致修改）。

## 1.19.147 — 2026-12-30

### 界面：启动速度上方留白；恢复配套补丁默认收起

- 性能页「启动速度」折叠行上方增加 14px 留白，不再贴着页签顶边。
- 「后台生成恢复」的配套补丁折叠改为**默认收起**（和其他折叠一样，不单独记忆展开状态）。

## 1.19.146 — 2026-12-30

### 界面：启动速度回到性能页顶端；角色卡去重并入体积优化；折叠改用小图标

- 性能页顺序固定为：启动速度（顶端，默认只露「完全稳定时间」一行，其余内容与卡顿排行一起折叠）→ 后台生成恢复 → 启动加速补丁。
- 启动速度折叠右侧的箭头改为「秒表」小图标徽章，文字在「详情 / 收起」之间切换。
- 内存优化：角色卡去重并入「体积优化」折叠；体积优化现在是 3 项（角色卡去重、聊天备份清理、扩展体积清理），摘要显示「已开启 x/3」。图像优化仍为 3 项（角色卡头像优化、人设头像优化、背景图自动压缩）。

### 后台生成恢复：切后台回来停在思考中、刷新后新回复丢失

- **真正打通续流**：酒馆的 `forwardFetchResponse` 不设置 Content-Type，插件代理以前退回 `text/plain`，前端只认 `text/event-stream`，导致可续流包装从未挂上。现在后端对「请求体 `stream:true` 且上游 2xx」的响应标为 `text/event-stream`；前端也按请求体的 `stream:true` 判断流式（非 JSON），两处都兜住。
- **不再丢掉半截内容**：恢复时 `error` / `stopped` 的捕获只要已有正文或思维链，不再直接 ack 删除，而是像酒馆自己的出错/停止一样，按锚点用 `saveReply` 写回；只有完全空的捕获才清掉。短回复（不足 4 字）也不再被跳过。
- **内容去重不再误判**：`chatHasCapture` 的内容兜底跳过了「带着另一次捕获 id 的消息」和「regenerate 中被替换的旧回复」；旧版本消息保留兜底。避免重新生成出同样文字时，把新捕获当成已在聊天里删掉。
- **诊断**：`/generation/ack` 现在带上原因（saved / already-in-chat / empty-stopped / discarded 等），后端日志可查捕获为什么被删；代理在捕获结束时记录 id、状态、正文/思维链长度和原始续流是否可用（只记长度，不记内容）。

## 1.19.144 — 2026-12-30

### 界面：性能/内存页折叠整理

- 启动速度：默认只显示「本次完全稳定时间」一行（`#stmd_boot_total`），复制/清空按钮、欢迎页/扩展就绪、时间线、历史记录、说明，以及**卡顿排行**全部收进同一个折叠；点击这一行展开。
- 性能页顺序：后台生成恢复 → 启动速度（折叠，内含卡顿排行）→ 启动加速补丁。
- 内存优化：角色卡头像优化 / 人设头像优化 / 背景图自动压缩收进「图像优化」折叠，聊天备份清理 / 扩展体积清理收进「体积优化」折叠；两个折叠默认收起，摘要显示「已开启 x/y」，开关变化实时更新。角色卡去重仍单独一项。

## 1.19.143 — 2026-12-30

### 界面：后台生成恢复升级为主打卡片，配套补丁收拢到它下面

- 「后台生成恢复」从性能页最下面挪到**最上面**，作为小优化集性能页第一项（标题、说明、开关、状态提示一张卡）。
- 归属于它的两个补丁 `chat-append-client` / `chat-append-server`（聊天保存增量）从「启动加速」列表里拆出来，收拢到恢复卡片下面、默认展开；它们的开关、帮助说明、状态与原来一致。
- 「启动加速」总开关改为不联动这两个补丁（后端 0.8.124 `/patches/group` 支持 `exclude`），避免关启动加速时把恢复的配套补丁一起关掉。

## 1.19.142 — 2026-12-30

### 修复：模型思考时切后台，回来卡在半截思维链

- 根因：手机切后台后旧 fetch 的 `reader.read()` 往往既不结束也不报错（Promise 一直挂着），之前只在读流报错时才续流，所以页面回来仍停在被冻结时的半截内容。
- 切回前台（`visibilitychange`）、网络恢复（`online`）、`pageshow` 时主动中止挂起的旧流（只中止代理这条连接，插件继续收上游、不影响酒馆 stop），立即从已交付字节走 `/generation/raw` 续上，继续喂酒馆自己的流式解析器。
- 借鉴 AI-HUB 的流活性判定：35 秒没收到任何真实字节且页面在前台时，也主动判定旧连接挂死并续流；原始缓存不可用才退回「完成后按酒馆原生流程写回」。
- 需后端 0.8.123。

## 1.19.141 — 2026-12-30

### 后台生成恢复：页面存活时的断线续流

- 生成响应改由可续流的 `ReadableStream` 透传：正常时按酒馆的读取节奏逐块直通（highWaterMark 0，不预取、不解析）；读流报错（不是用户点停止）时，从**已交付给酒馆的字节数**请求后端 `/generation/raw`，把剩余原始 SSE 字节继续喂给酒馆自己的流式解析器。酒馆感知不到中断，照常走 `cleanUpMessage` / `saveReply` / 事件 / 保存。
- 原始缓存有上限/会过期（后端 2MB/条、32MB 全局、结束后 10 分钟释放）；缓存不可用（410）或页面被杀后重新打开，仍走 1.19.140 的「完成后经酒馆原生收尾写回」兜底。
- 需后端 0.8.123。

## 1.19.140 — 2026-12-30

### 后台生成恢复：写入认领 + 幂等重连 + 半截自愈

- 写回前向服务端 `claim`（30 秒租约，写回期间自动续租）；别的设备/标签页正在写时只等待、不重复 `saveReply`；放弃写回显式 `release`，保存成功 `ack` 删除捕获并清租约。
- 轮询改为幂等调度：同一时刻只留一个待触发定时器，连续等待按 2s→4s→8s（封顶 10s）退避并带随机抖动，成功收尾/保存成功后清零；看门狗与轮询改用 `light=1`，不再每次拉全文。
- 半截/占位自愈：页面没被杀但流断了、酒馆内存/磁盘里已有占位或半截回复时，普通回复替换该条；swipe 已存半截新滑动时原地替换该滑动；continue 已存「原文 + 半截续写」时按原文前缀剥离后重写完整版；用户改过的半截仍走冲突选择，不静默覆盖。
- 需后端 0.8.122。

## 1.19.139 — 2026-12-30

### 后台生成恢复：服务端缓存 + 酒馆原生收尾写回（方案 A）

- 撤销未发布的 1.19.136–1.19.138 双写/改写方案：不再绑定 `/api/chats/save` 做磁盘对账，也不再让服务端直接写聊天文件。聊天文件始终只由酒馆写；服务端只缓冲生成结果（含思维链，后端 0.8.121 起保留 7 天）。
- 生成请求带锚点 meta（`x-tt-meta`）：生成类型、位置、前后消息指纹、swipe 数、重新生成被替换的旧回复指纹、群聊说话人。回来时按锚点判断：普通回复追加、重新生成替换旧回复、swipe 加新滑动、continue 在原文后续写；放不回原位就弹选择（追加到末尾 / 以后再说 / 丢弃），不静默合并。
- 写回严格走酒馆自己的收尾流程：`cleanUpMessage` → `saveReply`（普通 / swipe / appendFinal）→ `MESSAGE_RECEIVED` / `CHARACTER_MESSAGE_RENDERED` 事件 → 浏览器保存；正则、思维链、变量/记忆等依赖事件的扩展都会照常处理。消息带 `extra.stmdGenId` 标记，刷新/换设备不重复补。
- 只在保存确认成功（或用户丢弃）后回调后端 `/generation/ack` 删除捕获；没保存成功前捕获保留，自动退避重试保存。`online` / `pageshow` / 切回前台 / 换聊天 / 20 秒轻量巡检都会触发同步；不再无条件重载聊天，避免丢内存里的新内容。
- 仅接管普通 / 重新生成 / swipe / continue；quiet（摘要等内部调用）与 impersonate 保持原样。支持群聊（按捕获里的说话人临时切角色再走 saveReply）。

## 1.19.135 — 2026-12-29

### 放大头像适配加入小美化集主面板开关（默认开）

- 新卡片 `zoomedAvatarFit`（tabs: common appearance，小美化集主面板「外观」页，搜索可搜 放大头像/顶栏/close 等）：开关 `#misc_zoomed_avatar_fit_toggle`，默认开（`extension_settings.misc_beautify.display.zoomedAvatarFit !== false`），文案 `script.card.zoomedAvatarFit.title/note` 中英。
- 关掉时 `ZoomedAvatarFit.setEnabled(false)` 会把 .zoomed_avatar 上我们设的 inline max-height/max-width（important）去掉，回到酒馆原生 90vh/90dvw 行为；重新开就 schedule 重新算。设置存 extension_settings 并 saveSettingsDebounced。
- 该开关纯前端（module 里 import script + extension_settings），不新增后端字段；后端仍是 0.8.118。

## 1.19.134 — 2026-12-29

### 修复（点开 char / user 大头像后，方屏/矮屏 + 安卓 Edge 看不到右上角关闭 X）

- 现象：小屏/方屏手机上点开头像大图，右上角 X 被顶栏按钮盖住 → 看不见也点不到（原生只限制 max-width:90dvw 与 max-height:90vh，90vh 在矮屏 + 浏览器顶底栏下会把大图顶部顶到 #top-bar 后面）。
- 新模块 `modules/ZoomedAvatarFit.js`（init 里 runModule 调用）：MutationObserver 发现 .zoomed_avatar（非 .template_element）后，算
  `可用高度 = min(顶栏 #top-bar 的 bottom 到输入框 #form_sheld/#send_form 的 top 的距离 - 16px, innerHeight*0.9, visualViewport.height*0.9)`，
  （浏览器自己的顶/底栏用 visualViewport.height 再收一次；form.top 也和可见底边取 min）
  再按图片 naturalWidth/naturalHeight 比例算出 max-width = 可用高度*比例（同时不超过 visibleWidth*0.9）。
  用 `style.setProperty('max-height'/'max-width', …, 'important')` 盖过原生 !important；图片未 decode 完时在 load 后重算；window resize / orientationchange / visualViewport resize 都重新 fit。桌面同样生效（只收紧不合规的尺寸）。
- 云上 415×520 方屏模拟（Chromium mobile）：修前 .zoomed_avatar 顶 26、close 31–63 与 #top-bar(0–44) 重叠；修后 za 61–459（顶栏底 44、输入框顶 458）、close 66–98、elementFromPoint 命中 closeZoom。360×640 不变。

## 1.19.133 — 2026-12-29

### 回退版（让已更新到 1.19.131/132 的用户回到 1.19.130 的行为）

- 1.19.131/132 + 0.8.116/117 的 Safari 头像缓存 bust 方案引发了「进主页头像又闪」、且竺笋实测仍不生效。已按要求回退到 1.19.130 / 0.8.115（revert 提交 addd8f6 / 24277df）。
- 但 1.19.130 < 1.19.132 的版本号会让自动更新认为「没有新版」。这里**只把版本号升到 1.19.133，代码内容与 1.19.130 完全一致**（没有新功能、没有 bust、没有 bust 补丁）。已更新到 1.19.132 的人正常点更新即可拿到回退后的行为。
- 更新后建议用浏览器自带的「清除缓存」功能清一次缓存；也可以点版本号旁刷新按钮 →「刷新页面缓存」。

## 1.19.130 — 2026-12-27

> 更新后建议**用浏览器自带的「清除缓存」功能**自己清一次缓存再刷新（桌面 Ctrl+Shift+Delete；手机浏览器 设置 → 隐私与安全 → 清除浏览数据）。这里说的是用户操作浏览器清缓存，不是插件里的「刷新页面缓存」按钮。

### 新增「刷新页面缓存」+ 更新后刷新默认走它

- 实测背景：ST 的 /script.js 响应 `Cache-Control: public, max-age=60, stale-while-revalidate=86400`；reconcile 后同一浏览器 reload 仍会拿到旧脚本（要等 60s / 强刷）。JS 没有清浏览器 HTTP 缓存的 API，但可以 `fetch(url,{cache:'reload'})` 强制回源校验（ETag/Last-Modified），随后 reload 就会拿新文件。
- 新模块 `modules/CacheRefresh.js`：`revalidatePageCache()` 对 `/index.html`、`/script.js`、`/style.css`、`/login.html` + 本轮已加载的同源 .js/.css/.html 做 `cache:'reload'`（一次 6 个并发）；清 `stmd-settings-*` 的 Cache Storage；SW `update()`；`reloadWithCacheRefresh({onStart})` 后 `location.reload()`。
- 版本号旁刷新按钮 `#misc_quick_refresh_btn`：改为 ST 的 `callGenericPopup` + `customButtons` 弹窗，两个选项「普通刷新」/「刷新页面缓存」（CUSTOM1/CUSTOM2），取消或 Esc 什么都不做；popup 导入失败时退回旧 confirm 并走缓存刷新。
- **更新后的刷新**：小美化集自身更新（`script.js` 的 askReload 之后）、小优化集自更新完成按钮 `stmd_beta_selfUpdate_reload`、通用特性面板的 `_reload`（Beta.js）、酒馆本体更新面板的 `_reload`（panels.js 的 bindTavernUpdatePanel）都改走 `reloadWithCacheRefresh()`。
- 文案：`script.quickRefresh.chooseHtml/normal/cache/refreshing`、`script.update.reloadHtml`、`beta.updateCompleteReload`、`script.panel.reloadTitle` 中英同步。

## 1.19.129 — 2026-12-27

### 角色卡头像直链配套（后端 0.8.115）

- `RecentFolders.js` 的 `thumbnailUrl` 不再自己硬拼 `/thumbnail?type=avatar&file=…`：改为从 script.js 导入 `getThumbnailUrl` 并调用 `getThumbnailUrl('avatar', avatar)`。后端 0.8.115 的 `persona-avatar-direct-url` 补丁给它返回 `/avatar-display/<名字>.jpg` → 主页文件夹重建的行第一次渲染也是直链（不再 native→换 src）。
- 未装新后端的回退：getThumbnailUrl 还是原生 /thumbnail，行为同旧版（RecentFolders 仍正常）。
- 其余 AvatarOptimize（人设）逻辑不变；`getThumbnailUrl` 的 avatar 分支不读 `stmd.avatar.enabled`（人设开关管不到角色卡）。

## 1.19.128 — 2026-12-27

### 头像优化：源头直接引用优化图（配后端 0.8.114 的新补丁 persona-avatar-direct-url）

- 后端 `getThumbnailUrl` 的 persona 分支直接返回 `/api/plugins/tavern-tools/avatar-thumb?w=768&v=2&file=…`（开关：`stmd.avatar.enabled !== '0'`），酒馆默认第一次渲染就用优化图 → 不再「原生缩略图 → 扫描换 src → 闪」。
- `AvatarOptimize` 保留做旧数据兜底（已存旧 URL 的 force_avatar 等）；新增 `revertDirectAvatarThumbs()`：关掉头像优化（cleanup/refresh 的 disabled 分支）时把源头直链 avatar-thumb 的图按 `file` 改回 `/thumbnail?type=persona&file=…`，否则关了开关旧图还赖着。
- 其它不改：原图/导出/上传/选择人设等功能都用原图路径与 avatar id，不受缩略图 URL 影响。

## 1.19.127 — 2026-12-27

### 调整（撤掉 1.19.126 的 localStorage 缓存：改由后端 0.8.112 把开场配置物化成静态 JS）

- 1.19.126 的 SplashCache 只是弱网兜底（新设备首次/清缓存时仍会默认，跨设备还可能先显示旧缓存）。竺笋指出应该「改了就改了」：物化后启动不用再 fetch，只在开启/关闭/读状态时运行。
- 删 `modules/SplashCache.js`，撤掉 `features.js` / `panels.js` 里写缓存的两处调用（回到 1.19.125 的代码）；`localStorage['stmd.splash.cache.v1']` 旧键不再读取（无害残留）。
- 配合后端 **0.8.112**：保存开场设置时生成 `/img/stmd-splash-config.js`（`window.__stmdSplashConfig = {...}`），新补丁 `st-logo-splash-config` 在 index.html 的 script.js 之前同步加载；`st-logo-splash-custom` 直接同步读配置套用，不再 fetch `/img/stmd-splash.json`。
- 1.19.125 的探测自动慢重试 / online 重探保留（那是读取面板状态用的，弱网等能读再说）。

## 1.19.126 — 2026-12-27

### 修复（弱网时自定义开场退回默认：加本地缓存）

- 反馈：用户弱网时开场变回默认（截图 Logo 变回 ST 默认图、正在初始化也是默认文案）。原因：物化的 `st-logo-splash-custom` 补丁要在启动时 fetch `/img/stmd-splash.json`（logo 符号 / 齿轮符号 / 初始化文字 / 位置缩放都在这个 JSON 里），fetch 慢或失败就停在默认外观。
- 新文件 `modules/SplashCache.js`：`cacheSplashInfo(info)` 把服务器 splashInfo 转成 manifest 形状写 `localStorage['stmd.splash.cache.v1']`（`splashInfoToManifest` 导出）。
- `features.js` 的 `logoPatches` interpret（探测 `/patches?group=logo` 拿到的 `body.splash`）和 `panels.js` 保存 `/splash-settings` 成功后都调用 `cacheSplashInfo` 刷新缓存；所以打开过设置面板/改过开场后就有缓存。
- 配套后端 **0.8.111** 的 `st-logo-splash-custom` after：先用 `localStorage['stmd.splash.cache.v1']` 的缓存 `queueMicrotask` 套一遍（首屏绘制前），再 fetch `/img/stmd-splash.json` 校正并更新缓存；fetch 失败保持缓存外观（首次无缓存才回默认）。
- 部署注意：改了已有补丁 after，`deploy:backend` 后必须 `POST /api/plugins/tavern-tools/patches/reconcile` 才会写进云上 ST 的 `public/script.js`。

## 1.19.125 — 2026-12-27

### 改进（后端探测超时后自动恢复）

- 反馈：用户手机 5G+VPN 页面显示「请求超时 / 网络不可达（12 秒）」、Logo 替换等后端功能变「后端不可用」；她当时同时在下载/更新游戏，带宽被占满。
- 原因：`PROBE_TIMEOUT_MS=12000`；首次探测失败后只自动退避重试 4 次（2/4/6/8 秒），之后放弃、等用户点「重新检测」或切回前台。网络被占用超过约 1 分钟就一直显示离线。
- 改：`Beta.scheduleProbeRetry()` 前 4 次沿用快退避，之后**每 15 秒慢速重试一次**（单一 timer，`_probeRetryTimer`）；`ensureProbed()` 还监听 `window online`，断网/代理恢复时立刻 `probeAll({force:true})`。后端一回来，探测状态和各功能（含 Logo 替换）自动恢复，无需手动「重新检测」。
- 文案：`beta.requestTimeout` 中英文补上「可能网络被下载/游戏更新占满」和「会自动重试」。
- 说明：12 秒阈值本身没动（弱网下改小会误杀）；只是失败后不再永久放弃。
## 1.19.124 — 2026-12-27

### 文案（去掉多余说明）

- `script.roleSearch.note` 中英文里「纯前端，不依赖小优化集后端」/「Front-end only, no backend required」删掉：放在小美化集前端模块里就是默认纯前端，不用额外写。

## 1.19.123 — 2026-12-27

### 调整（人设头像优化默认全设备开 + 覆盖全酒馆的 /thumbnail?type=persona）

- 起因：1.19.122 后竺笋发现「闪动前」那版头像其实是酒馆原生 /thumbnail?type=persona（96×144），问为什么还出现原生缩略图、能不能整个酒馆默认都只用优化后的图。
- `AvatarOptimize.enabled()`：没手动选过时从「手机开、电脑关」改成**一律开**（有后端 >=0.8.11 且头像优化功能挂上时才真换图；手动关仍优先，并存 `stmd.avatar.enabled`）。相应测试从「手机默认开、电脑默认关」改成「所有设备默认开」；`betaFeatures.avatarOptimize.note` 中英文同步。
- `AVATAR_IMGS` 增加 `img[src*="/thumbnail?type=persona"]`：聊天消息里的 User 头像、当前人设预览、人设连接列表等凡是用酒馆 persona 缩略图的地方都换成 /avatar-thumb?w=768（.zoomed_avatar 大图仍跳过，原图/导出不动）。角色头像本来就是 tavern-tools 转的 /avatar-display，不在此列。
- 搜索结果卡（1.19.122）已第一帧就调用 `AvatarOptimize.applyTo`，默认开后桌面也直接是优化图；不会再出现「先原生 /thumbnail 再换 /avatar-thumb」的情况。
- 注意 /avatar-thumb 仍只在后端可用时启用；纯前端不装后端时回退到酒馆原生缩略图。

## 1.19.122 — 2026-12-27

### 修复（录屏定位：不是列表重画，是头像缩图 120ms 后才换 src 导致的空白帧）

- 用户录屏（iPhone ReplayKit，1.97s）：0.9–1.0s 人设搜「爱」→ 爱丽丝结果卡显示（含头像）；1.1–1.3s **头像变空白**、名字还在；1.4s 头像回来。列表并没有重画。
- 根因：小美化集自己的 `AvatarOptimize` 用 MutationObserver 看 body，新卡片插入后的 120ms `scan` 会把 `#user_avatar_block img` 的 src 从酒馆的 `/thumbnail?type=persona...` 换成 `/api/plugins/tavern-tools/avatar-thumb?w=768&v=2&file=...`（手机默认开；有后端才换）。浏览器要重新加载新 URL → 过程中头像空白。原列表的头像早已换好/缓存所以看不出；我们新克隆的卡先显示的是旧 src。
- 修：`AvatarOptimize` 导出 `applyTo(img)`（内部就是原来的 `applyToImage`）；`RoleSearchLite._nativePersonaBlock` 在设置 src 后**立刻** `AvatarOptimize.applyTo(avatarImg[0])`，这样插入的第一帧就是最终缩图地址（手机上有缓存或直接加载缩图），不再有「原图→120ms 后换缩图→空白」。未启用 AvatarOptimize / 没后端 / 非 png 时它本来就不改 src，行为不变。
- 1.19.121 的 300ms 防抖保留（逐字输入仍受益）；但本次录屏的二次显示不是它引起的。

## 1.19.121 — 2026-12-27

### 修复（搜索后结果闪一下又重画）

- 原因：搜索的输入防抖是 160ms。逐字输入（尤其输入法逐字提交）时，第一字停一下就会先按第一字算一次并显示，第二字到了再按完整词重画一次 → 肉眼就是「先显示结果 → 闪一下 → 又显示」。快速连打（相邻输入 <160ms）时本来就只画一次（已用云上 MutationObserver 时间线验证：单次 fill 只有 1 次 paint；delay 350ms 逐字打会出现 2 次）。
- 改：`DEBOUNCE_MS` 160 → 300ms，与酒馆原生搜索的防抖接近；逐字输入的中间结果基本被合并，只在停顿后按最终词画一次。只改等待时间，不改匹配/排序/开关行为。
- 注：如果输入停顿超过 300ms，仍会先按当时的词显示一版（这是搜索的预期）；逐字打完再停就不会闪。

## 1.19.120 — 2026-12-27

### 调整（两个开关移到小美化集主面板，纯前端不依赖后端）

- 功能本身一直是纯前端、代码全在 小美化集的 `modules/RoleSearchLite.js`，不调任何小优化集接口；但入口先前挂在「小优化集（测试中）→ 显示优化 → 其它」里，看起来像后端功能。
- 现在主面板新增一张卡「角色搜索轻量结果」（常用 / 角色页签）：卡片总开关 = `roleSearchLite`，展开后的复选框「人设搜索只按人设名称匹配」= `personaSearchNameOnly`。设置键、默认值（都开）、行为都不变。
- `modules/beta/features.js` 里的 `roleSearchLite` / `personaSearchNameOnly` 两行已移除（避免两套开关不同步）；Beta 显示优化分组回到 30 项（其它 2）。`betaFeatures.*` 旧文案暂留未用。
- 新旧开关走同一个 `RoleSearch.setEnabled/setNameOnlyEnabled`，任一入口改的设置完全一致；没有小优化集后端也能用（整块 UI 都在小美化集自己的设置面板里）。

## 1.19.119 — 2026-12-27

### 新增（人设搜索：只按人设名称匹配，可切回原生模糊搜索）

- 云上实测酒馆原生人设搜索是「名字 + 描述」的 Fuse 模糊搜索（threshold 0.2）：搜「爱」回 12/14 条（爱丽丝 0，其余 0.0087~0.0506 都是描述里沾边的），搜「的」14/14，搜「神」3/14，搜「zzzz」0。只换展示不换结果集的话，人设这一块和原版看不出区别。
- 显示优化 → 其它新增开关（feature id `personaSearchNameOnly`，设置 `display.personaSearchNameOnly`，默认开）：在原生模糊搜索结果里只保留「人设名包含关键词」的人设（不区分大小写），仍按原生相关度分数排序；关闭 = 酒馆原生的模糊搜索（名字 + 描述）结果集。切换会立刻重算正在显示的搜索结果。
- 例：搜「爱」→ 只剩 爱丽丝；搜「的」→ 无名字命中 → 目前显示没有匹配。依赖 `roleSearchLite` 开着才生效。

## 1.19.118 — 2026-12-27

### 调整（搜索结果改用酒馆原生词条样式，主题 / 自定义 CSS 照样命中）

- 1.19.116 的结果行是自绘的「头像 + 名字」小条，不吃用户主题 CSS —— 比如 `#rm_print_characters_block :is(.character_select…)`、`#user_avatar_block .avatar-container` 这类写了容器 id 的规则压根命中不到。
- 现在结果卡**直接放进原容器**（`#rm_print_characters_block` / `#user_avatar_block`）：搜索时给容器加 `data-stmd-role-searching`，用 CSS 只把原列表子项（`:not([data-stmd-role-owned])`）藏起来，DOM 不动；再追加我们生成的结果卡，**保留原容器 id 这把 CSS 作用域**。
- 结果卡用酒馆自己的原生模板 / builder 生成：虚拟角色复刻 `script.js` 的 `getCharacterBlock`（`#character_template .character_select` 克隆 + ch_name / 描述 / 版本号 / 收藏星标 / 标签 `printTagList`），群聊调 `group-chats.js` 的 `getGroupBlock`，文件夹调 `tags.js` 的 `getTagBlock`，人设复刻 `personas.js` 的 `getUserAvatarBlock`（`#user_avatar_template .avatar-container` 克隆、描述补三行、`selected/default_persona` 类）。
- 点结果仍然走原生委托：角色/群聊/文件各自 `.character_select` / `.group_select` / `.bogus_folder_select`；人设卡现在真的在 `#user_avatar_block` 里，走原生 `#user_avatar_block .avatar-container` → `setUserAvatar`，不再手调。点击时先清搜索态（清输入、去 searching 属性），结果节点留到 click 传播完（`setTimeout 0`）再清，避免原生委托找不到节点。
- 加了 MutationObserver：搜索期间若有别的逻辑触发原生 `printCharacters()` / `getUserAvatars()` 把容器重建了，自动按当前搜索词补画一遍结果（原生打印的列表也被 searching 属性继续藏着）。
- 顺带修 1.19.116 里人设结果的 selected 状态（按 `personas.user_avatar` 标）；`more` 按钮 / 头部提示 / 清除搜索仍是自有 `.stmd-role-result-*`（不超过结果卡的外观）。

## 1.19.116 — 2026-12-27

### 新增（显示优化 · 角色搜索：只显示结果，不重建整页）

- 适用酒馆自带的「角色管理」（虚拟角色）和「人设管理」（用户角色）两个搜索框。
- 问题：原生搜索每敲一个字都会走一遍 `printCharacters()` / `getUserAvatars()`，
  清空并重建整个分页列表（分页插件重初始化 + 当页所有角色卡 / 人设卡 DOM 重建）。
  数量多时肉眼看到整块列表闪动、重排、重算样式。
- 现在：输入时在捕获阶段拦下原生 `input`（输入法组字期间不搜），仍用酒馆自己的
  `entitiesFilter + getEntitiesList` / `personasFilter` 算搜索结果（匹配规则、标签/文件夹
  过滤都一样），但只在自己的轻量结果列表里显示「头像 + 名字」（前 80 条，可「再显示」）。
  原列表整块隐藏、DOM 不动；清空搜索只是取消隐藏，不重排版。
- 点结果仍走原生选择逻辑：虚拟角色 / 群聊 / 文件夹走原有的 `.character_select` /
  `.group_select` / `.bogus_folder_select` 委托事件（`selectCharacterById` /
  `openGroupById` / `chooseBogusFolder` 原样触发），人设走 `setUserAvatar`；选完自动清空搜索。
- 设置：`extension_settings.misc_beautify.display.roleSearchLite`，默认开；
  在「小美化集 → 显示优化 → 其它」有开关（走 Beta 现有的 directToggle 机制）。
  关掉时移除监听、结果框和注入样式，并还原视图，等于这段代码没打过。
- 新文件 `modules/RoleSearchLite.js`；`script.js` 接入 init；`features.js` 增加开关行；
  `messages/{zh,en}/roleSearch.json` + `betaFeatures.roleSearchLite.*` 文案。

## 1.19.115 — 2026-12-26

### 调整（iOS 实色兜底别发黑：重点色占比 22% → 48%）

- 1.19.114 的 iOS 实色底是 `--stmd-solid-blur-tint` 78% + `--stmd-accent` 22%。
  当前重点色 `#b8b8b8` 混完后是 `#2c3133`，视觉上像黑的，用户反馈"取色不是黑的"。
- 改成 52% 暗底 + **48% 重点色**（`color-mix(in srgb, var(--stmd-solid-blur-tint) 52%, var(--stmd-accent, …) 48%)`）。
  以当前重点色 #b8b8b8 算得到约 #5b5e60，正文 `#d5deda` 对比度约 4.76:1，既不黑也还能读。
- 只在 `html.stmd-ios` 生效；其他设备仍走透明 `backdrop-filter`；iOS 仍 `backdrop-filter:none`。

## 1.19.114 — 2026-12-26

### 回退（选择条回页面内 sticky，保留透明模糊 CSS）

- 回退 1.19.111–113 的 `#chat` 外浮条、滚动同步和 z-index 调整；`RecentFolders.js` 恢复到 1.19.110 的实现：
  选择条回到原 `.stmd-folder-body` 内 `position: sticky`，不再抖、不再浮在其它栏目上。
- `style.css` 保留 1.19.111 的透明底 + `backdrop-filter`（16px）：Chrome 等允许嵌套的浏览器仍有实时模糊；
  Safari 18.4+ 会忽略嵌套在 `#chat` backdrop-filter 下的子 blur，所以 iOS 上改成**插件重点色的实色底**：
  `color-mix(in srgb, var(--stmd-solid-blur-tint) 78%, var(--stmd-accent, var(--SmartThemeQuoteColor, #7fb3a3)) 22%)`，
  `backdrop-filter: none`。iPhone/iPad/iPod 的 UA（含 iPadOS desktop）由 `script.js` 给 `<html>` 加 `stmd-ios` class。
  不支持 backdrop-filter 的浏览器仍退回 `--stmd-solid-blur-tint` 自适应实色底，所以夜间不会发白。
- 删除菜单保留上一版的透明模糊（它挂在 body 顶层，不受嵌套限制）；1.19.110 的 `callGenericPopup` 主题确认框和
  `syncAdaptiveSolidTint()` 自适应实色兜底保留。

## 1.19.113 — 2026-12-26

### 修复（选择条浮条盖住其他栏目）

- `mountSelectBarPortal` 固定条的 `z-index` 原来写死 `4000`，而顶栏的抽屉/设置区是 `top-settings-holder { z-index: 3006 }`，
  所以打开其它栏目后选择条还会浮在它们上面。
- 现在挂到 body 顶层的选择条只取 `#chat` 的 computed z-index + 1（iOS玻璃是 30 → 31），
  既能压住主页内容，又会自然被 z-index 3006 的顶栏抽屉盖住；主题换别的 z-index 也自动跟。

## 1.19.112 — 2026-12-26

### 调整（选择条滚动跟随时减抖）

- `mountSelectBarPortal` 的滚动同步原来是 `scroll` 触发后只排一个 `requestAnimationFrame`；会晚一帧，
  所以选择条（fixed 在 body 顶层）跟着里面的列表滚时会抖。现在 `scroll` 事件里先同步 `update()` 一次，
  下一帧再补一次；监听改为 `{capture: true, passive: true}`。位置计算/占位/恢复逻辑不变。

## 1.19.111 — 2026-12-26

### 样式（主页文件夹删除弹层改成无色模糊玻璃）

- `.stmd-delete-menu` 和 `.stmd-select-bar` 在支持 `backdrop-filter` 时改成 `background: transparent` + blur（18px / 16px），
  不再显示实色或白色底；不支持 blur 的浏览器保留上一版的主题自适应实色兜底。
- **以前加 blur 看不见的两个原因**：一是有实色 background 挡在 backdrop-filter 前，透明了才能看到；
  二是选择条原来在 `#chat` 里，而主题给 `#chat` 自己加了 `backdrop-filter: blur(14px)`，Safari 18.4+ 会忽略
  嵌套后代的 backdrop-filter（WebKit Bug 290817，按规范属预期行为）。
- 选择条不再留在 `#chat` 里：进入选择模式时把它移到 `body` 顶层 `position: fixed`，原位置放同高占位防跳动；
   监听 scroll（捕获）/ resize / 文件夹 body 的 class，按占位的滚动边界同步 top/left/width，折叠文件夹时隐藏、重开时出现，
   退出/切聊天/停用/列表重建都还原回原位。这样 Safari 顶部祖先没有 backdrop-filter，选择条 blur 才能生效。
- 删除确认还是酒馆的 `callGenericPopup` 主题弹窗（上一版改的），不动。

## 1.19.110 — 2026-12-26

### 修复（夜间模式下主页文件夹的删除弹窗白底）

- 根因：`--stmd-solid-blur-tint` 原本取 `--SmartThemeBlurTintColor` 的 RGB 再把 alpha 拉成 1。
  `iOS玻璃·夜` 里它是 `rgba(255,255,255,0)`，拉成实色就是白板（删除菜单和选择条都用它）。
- 实色底板改从更接近页面底色的 `--SmartThemeChatTintColor` 取 RGB；再由 `script.js` 的
  `syncAdaptiveSolidTint()` 拿当前正文色做对比度检查：对比不足时按正文亮度反推深/浅中性底板。
  监听 root/body 属性、系统深浅色变化和 `stmd:day-night`，换主题会重算。
  同一变量也用于升级弹窗、提示词拖拽幽灵、全局聊天搜索、提示词查看器，它们也一起跟随。
- 主页文件夹的 `window.confirm` 三处（单个聊天 / 批量选择 / 整个文件夹）改用 SillyTavern 的
  `callGenericPopup`，确认框跟随主题的夜间玻璃弹窗，不再弹系统白框；没有该 API 时仍退回 confirm。

## 1.19.109 — 2026-12-25

### 微调（设置折叠栏间距 + 齿轮）

- 「设置」折叠栏到上方「小优化集」的间距：`.stmd-advanced` 的 `margin-top` 从 4px 调到 12px，
  实测空隙 12px，和「渲染器 → 小优化集」的 12px 一致。
- 设置折叠栏右侧的 `fa-chevron-down` 换成 `fa-gear`（`stmd-group-settings-gear`，装饰性 aria-hidden），
  不再用向下箭头；点击展开时齿轮转 180°，收起时转回，`0.36s cubic-bezier(.22,1,.36,1)` 过渡。

## 1.19.108 — 2026-12-25

### 调整（点开时三个点消失，不再旋转）

- 展开时不再把 `…` 旋转 180°；改成 `opacity:0 + pointer-events:none` 让三个点直接淡出消失。
- 点击 `…` 后焦点转到第一个展开的图标，Tab 顺序顺着图标往右；离开图标组/点外面后照旧自动收起，三个点回来。
- 折叠时 `…` 的 `tabindex` 恢复 0；展开后为 -1，避免 Tab 停在一个看不见的按钮上。
- 展开后的图标默认从右往左依次是 **升级（检查更新）→ 搜索 → 刷新 → 企鹅**；
  实际 DOM / Tab 顺序从左到右 = 企鹅、刷新、搜索、升级。设置里四个勾选框仍按原来的 刷新 / 更新 / 搜索 / 反馈 排列。
- 「设置」二级折叠栏改成和上方「Apple 专研渲染器 / 小优化集」一样的 `stmd-group` 折叠头：
  `stmd-group-head` 的 `▾` 箭头、整条可点；圆角 12px 玻璃底，背景/描边/阴影全用 `currentColor`，
  重点色只做很淡的环境光（`--stmd-accent`，没有就退回主题的 `SmartThemeQuoteColor`），开合时玻璃感点亮。
  默认折叠；搜索命中「高级」里的设置时用原来的 group head click 打开。

## 1.19.107 — 2026-12-25

### 调整（仿 iOS 玻璃的点开向左展开 + 高级设置折叠）

- 右上角不再弹纵向菜单，改成 **版本号左边一个 `…`**；点一下把未直接显示的图标在 `…` 左边依次展开。
  动画照 iOS 玻璃消息操作栏那套：各项占位常驻，用 `clip-path`、`opacity`、`translateX`、`scale` 过渡，
  从右往左 30ms 错峰；不触发布局。`…` 打开时 rotate 180 + scale 1.1。
- 失去焦点后自动收起：`focusout` 后如果焦点不在图标组内就关；点外面（`pointerdown`）、窗口 `blur` 也关；Esc 收起并把焦点还给 `…`。
  折叠的图标 `tabindex=-1` + `aria-hidden=true`；展开后可 Tab 到，`aria-expanded` 同步。
  DOM 顺序是 `…` 在前、图标组在后，靠 CSS `order` 让视觉上图标在左、`…` 在右、版本号在最右，这样键盘 Tab 顺序顺。
- 高级 tab：调试日志、模块设置、右上角图标统一收进 `details.stmd-advanced-fold`，summary 文案「设置」，默认折叠；
  搜索命中「模块设置」/「右上角图标」时会自动打开这个折叠框。

## 1.19.106 — 2026-12-25

### 修复（默认仍能看到右上角四个图标）

- 1.19.105 里四个图标本身已经 `hidden`，但 `#stmd_icon_overflow_menu` 的
  `#misc_beautify_settings .stmd-icon-menu { display:flex; }` 与 `#misc_beautify_settings [hidden] { display:none; }`
  同优先级、并且在后面 → `hidden` 属性被压掉，`…` 菜单默认就一直展开，看起来像四个图标没隐藏。
- 把全局 `#misc_beautify_settings [hidden]` 改成 `display:none !important;`。现在默认只显示版本号 + 一个 `…`，
  点 `…` 才向左展开；四个图标仍按 `uiPrefs.headerIcons` 显隐。

## 1.19.105 — 2026-12-25

### 新增（自定义分类分组 + 右上角图标可配置）

- **右上角图标**：`高级 → 右上角图标` 可分别勾选「刷新页面 / 检查更新 / 全局搜索 / 反馈许愿」直接显示。
  **默认全部不勾选**：只留版本号 + 一个 `…`（`#stmd_icon_overflow_btn`）。未勾选的图标收进 `…` 的横向菜单，点开向左展开，
  点菜单项等于点原图标；全勾上后 `…` 自动隐藏。所有设置保存在 `extension_settings.misc_beautify.uiPrefs.headerIcons`。
- **模块设置**：`高级 → 模块设置`：
  - 勾「使用自定义分类」后，顶部标签只显示自己建的分类（可任意命名成 1、2、3…）；「高级」始终保留、不参与分配；没有归类的模块自动进「未分类」。
  - 可新建 / 删除 / 上下移动分类；每个分类里逐个勾选要展示的顶层模块（12 张功能卡 + 渲染器 + 测试中，共 14 个）。
  - 默认 `useCustomGroups=false`，完全不改现有 6 个标签的版式；「恢复默认分类」可一键清空自定义。
  - 搜索、面包屑、搜索结果点击跳转、只看已开都跟着自定义分类走。
- 设置存在 `extension_settings.misc_beautify.uiPrefs`（`useCustomGroups`、`customGroups: [{id,name,modules}]`、`headerIcons`）。

## 1.19.104 — 2026-12-25

### 调整（反馈入口缩小为图标，不再显示群号）

- 去掉 1.19.103 在搜索框下方那行大字「Bug 反馈 / 功能许愿：QQ 群 1076467416 / 点击群号复制」；
  改成 `version-row` 最右端一个小 QQ 企鹅图标（`fa-brands fa-qq`，与刷新/检查更新/全局搜索同一排、同一套淡色 hover/focus 样式）。
- 图标 hover/aria-label 是「Bug 反馈 / 功能许愿：点击复制 QQ 群号」，点击仍复制 `1076467416`；
  toast 不再带数字：成功「已复制 QQ 群号」，失败「复制失败，请检查剪贴板权限」。键盘 Enter/空格也能触发。
- README 顶部也不再直接写群号；说明改为「设置面板右上角的小聊天图标，点一下会复制 QQ 群号」。

## 1.19.103 — 2026-12-25

### 新增（Bug 反馈 / 功能许愿渠道）

- 设置面板顶部（搜索框下方）新增一行：**Bug 反馈 / 功能许愿：QQ 群 1076467416**，旁边写「点击群号复制」。
- 群号是按钮，点击后复制 `1076467416`，并 toast 提示「已复制 QQ 群号」；复制失败会提示手动记下群号。
  中英文文案都走 `script.feedback.*` 的 i18n。
- `README.md` 顶部也加了一行这个 QQ 群号。

## 1.19.102 — 2026-12-24

### 改进（聊天备份预览显示是哪个角色）

- 预览逐行在文件名前加上角色名：后端 `wouldDeleteFiles` 新增 `avatar`（由 ST 的 `getBackupKey` 规则反查
  `characters/*.png` 的头像名）；前端再用 `SillyTavern.getContext().characters` 把头像名换成角色卡显示名
  （例如 `竺言蹊1.png` → `竺言蹊`）。
- 预览行变成：`• 竺言蹊 · chat____1_526492e3_20261224-120154.jsonl · 156 条消息 · 1.41 MB`；
  找不到对应角色（角色卡已删 / 群聊等）就显示「未知角色」。
- 顺手删掉 `betaPatches.parallel-activate-extensions.why`（中英文）里的「第三方优化插件鸡尾酒+ 也是靠改这一行拿到启动收益」一句；其余兼容性说明里正常的鸡尾酒对比没动。

## 1.19.101 — 2026-12-24

### 改进（聊天备份清理：预览列出要删的文件）

- 后端 `/backups/status` 和 `/backups/prune` 的响应新增 `wouldDeleteFiles`（只含 `name` / `key` / `messages` / `size`，不含绝对路径）。
- 「聊天备份清理」新增 `formatResult`：点「预览删除」后，回执从只有「会删 N 份，省 X MB」变成下方逐行列出
  `chat_<key>_<时间>.jsonl · N 条消息 · X MB`；超过 60 条时显示前 60 条 +「还有 N 份未列出」。
- `.stmd-beta-line` 增加 `white-space: pre-line`，否则 textContent 里的换行会被压成一行。

## 1.19.100 — 2026-12-24

### 补修（壁纸缩略图收起的三个点仍随主题/昼夜变色）

- 1.19.99 只把 `.mobile-only-menu-toggle` 外层设成白字，但三个点本身是里面的 `<i class="fa-solid fa-ellipsis-vertical">`；
  iOS玻璃 的 `html body .drawer-content :is(.fa-solid, …)` 会直接给这个 `i` 上 `--qt-ui-text` 的颜色（它随主题/昼夜变），
  外层继承的白字管不到它。
- 把 `#Backgrounds .bg_example .mobile-only-menu-toggle i` 也加入 `color:#fff !important` 的恢复规则。

## 1.19.99 — 2026-12-24

### 修复（背景墙缩略图操作按钮 / 壁纸名深底深字）

- 酒馆原版 `css/backgrounds.css`：`.bg_example .jg-menu { background-color: rgba(0,0,0,.5); }` 是写死的半透明黑底，不随主题/昼夜变；
  `.bg_example .jg-button { color: white }`、手机菜单按钮 `color:white` 原本也是白字；`.BGSampleTitle` 用 `var(--SmartThemeBodyColor)` 并压深色渐变。
- 实际测量当前 `iOS玻璃` 主题的 `custom-style` 有高优先级通用规则
  `html body :is(.drawer-content, .popup, #dialogue_popup) :is(h1,…div…) { color: rgb(48,71,73) }`，把 `.jg-button` / 手机操作菜单按钮 / 壁纸标题压成了深色 → 深底深字。
- `style.css` 新增只作用于 `#Backgrounds .bg_example` 的恢复规则：`.jg-menu .jg-button`、`.mobile-only-menu-toggle`、`.BGSampleTitle` 强制 `color:#fff !important`。
  底色仍用 ST 原版 `rgba(0,0,0,.5)`，未改昼夜逻辑，也不影响其它位置的文字。云上实测这三处颜色会回到白色。

## 1.19.98 — 2026-12-24

### 修复（启动时误报「未找到山水壁纸」）

- 根因：酒馆的 `/bg <名字>` 命令不是查后台接口，而是在当前 DOM 的 `.bg_example[bgfile]` 里做 Fuse 搜索。
  页面刚启动时背景墙还没渲染，DayNight 的 `apply('init')` 已经调用 /bg → 命令弹「未找到名称为 "山水.webp" 的背景」，
  然后旧逻辑读到文件列表确实有同名文件就以 `missing` 结束，也不会重试；localStorage 记录因此一直不写，每次载入都重复弹。
- 修复：`applyWallpaper` 先通过 `/api/backgrounds/all` 做真实文件名解析（兼容后缀不同），再用新
  `waitForBackgroundDom(name, 6000ms)`（MutationObserver）等 `.bg_example[bgfile=实际文件名]` 出现后才发 `/bg`。
  超时或列表里确实没有该文件时静默返回 missing，不再触发 `/bg` 的误报 toast。后缀匹配当前已是实际名时返回 matched 而不是错误。
- 新增未做 fake 立即重试：等待的是同一个 DOM 列表，避免在空列表上连发多次 /bg 刷 toast。

## 1.19.97 — 2026-12-23

### 改进（设置搜索：从顶层筛选改为设置项级结果）

- 搜索不再只是把顶层卡片隐藏/显示：现在会生成结果列表。每条结果带面包屑（如 `测试中 › 性能 › …`）、功能标题和命中摘要，
  命中的词用 `<mark>` 高亮；多个词（空格分开）要同时命中，大小写不敏感。
- 搜索范围：顶层功能卡片、渲染器分组、`测试中` 的每个 beta 功能行 / 逐项补丁行、以及 `高级`。`测试中` 内的具体功能直接作为独立结果；
  普通「测试中」介绍/启动测速等非功能行只在没有具体功能命中时回退成一条分组结果。
- 点击结果：清空搜索 → 切到该功能所属的主分类 → 展开顶层卡片 / 渲染器组 / `测试中` 分组及显示分组 → 切到对应的 `测试中` 页签 →
  滚动到目标并短暂描边（`stmd-search-flash`）。在搜索框按 Enter 打开第一条结果。
- 搜索模式继续支持「只看已开」：卡片按开关、beta 功能行/补丁按自身 checkbox 过滤，不再整组排除 `测试中`。
- 新增纯函数模块 `modules/shared/settings-search.js`（分词/全词匹配/高亮摘要，摘要拼 HTML 前先转义），单测 3 项。
  搜索框 placeholder 改为「搜索设置（功能 / 选项 / 关键词）」；结果数文案 `script.search.found`。

## 1.19.96 — 2026-12-23

### 新增（slogan 单独调字号）

- slogan 面板（自动提取那一块）新增「slogan 字号」数值输入：6–96px，留空/0 = 跟随主题（默认）。
  只作用于 `placeholderSource === 'auto'` 的 slogan 占位文字；`custom` / 世界书来源不受影响，输入框里用户打的字也不受影响。
- 原生 `::placeholder` 通过 `worldbook-slogan-font-style` 里的 `font-size: Npx !important` 覆盖；
  主题用 `::before` / `::after` 承载 slogan 时也会把它的伪元素选择器一起写进去。
  主题用 `font-size: 0` 隐藏原生占位文字时，原来的 `font-size: revert` 也改成按设置值覆盖。
- 设置保存后 200ms 防抖重新应用；切换来源/关闭插件时旧 style 标签会被 `resetInjected` 清掉。

## 1.19.95 — 2026-12-23

### 调整（slogan 内容前的 ✦❋ 去掉了）

- `placeholder.sloganPromptPrefix`（中英文）的格式从 `<div hidden class="slogan-container">✦❋{{内容}}</div>` 改成 `<div hidden class="slogan-container">{{内容}}</div>`：
  `slogan-container` 类本身就是标识符，前面的两个装饰符号没有参与识别，只是多余输出。
- 识别从 `div[hidden]` 改为优先 `div.slogan-container`（找不到才退回 `div[hidden]`，兼容旧消息/其它隐藏 div）；
  旧的 `✦❋` 仍会用 `^\s*✦❋\s*` 去掉，但改成 slogan 面板里的一个开关 **「兼容旧版 slogan：去掉内容开头多余的 ✦❋」**（`placeholder.stripSloganPrefix`，默认开，老记录不受影响；关掉就不去）。
  切换开关会立刻重新读取最新一条 AI 消息里的 slogan。
- 英文 smoke 的 CJK 检查也顺带排除了用户自定义的 Logo/齿轮符号预览和「当前符号」状态（不然用户填个中文/符号就会被误判成 UI 文案）。

## 1.19.94 — 2026-12-23

### 修正（预览初始化文字字体不要硬编码）

- 撤回 1.19.93 给 `#stmd_preview_text` 加的 `font-family: 'Noto Sans', sans-serif`。预览文字只保留字号、字重、字距、行高这些布局值，**字体家族继承当前主题**；
  换主题 / 主题字体变了，预览会跟着变。1.19.93 的字体采样是启动主题字体尚未生效时的值，会跟实际用户主题脱节。
- 其余不变：字号 1.25rem、字重 500、letter-spacing .02em、行高 normal、颜色继承主题。

## 1.19.93 — 2026-12-23

### 优化（总预览的初始化文字字体对齐启动画面）

- 实测启动瞬间 `.splash-message` 的字体：`font-family: "Noto Sans", sans-serif`、`font-size: 20px`、`font-weight: 500`、
  `letter-spacing: 0.4px (0.02em)`、`line-height: normal`；加载完成后 `--mainFontFamily` 变成主题字体（如 Inter / Noto Sans SC / PingFang SC），
  所以之前在设置抽屉里继承到的是主题字体，和真实启动文字不一样。
- 给 `#stmd_preview_text` 补上 `font-family: 'Noto Sans', sans-serif; line-height: normal;`（字号/字重/字距/透明度原本已对齐）。
  颜色仍继承当前主题文字色（保证浅色/深色主题下都看得清，不照搬启动时的具体颜色值）。
- 只改总示意图里的文字；单齿轮预览和其他预览未动。

## 1.19.92 — 2026-12-23

### 修复（预览齿轮仍偏小：抽屉图标字号规则把内层 i 缩成了 0.9rem）

- 1.19.91 把 `#stmd_preview_gear` 调到 45px，但真实截图里齿轮还是小：酒馆有一条
  `html body .drawer-content :is(.fa-solid, .fa-regular, .fa-brands) { font-size: 0.9rem; }`（14.4px），
  把内层 `<i class="fa-solid fa-gear">` 卡到 14.4px；外层 45px 没传给图标。
- 修复：给预览里的 `<i>` 加内联 `font-size: inherit`，变成继承外层 45px（宽高 90px）。符号模式/图片模式不受这条规则影响。
- 实测（云上 computed style）：外层 45px，修前内层 14.4px；修后内层也继承 45px。

## 1.19.91 — 2026-12-23

### 修复（启动画面示意底色）

- `#stmd_splash_preview` 去掉深色底，改成和上面图标预览相同的 `rgba(128,128,128,.08)` 淡底 + 保留边框。
- `#stmd_splash_stage` 去掉深色渐变和固定白字；示意里的 Logo / 齿轮 / 文字现在继承当前主题文字色，深色/浅色主题下都看得清。
- 齿轮示意不再用设置面板里的 `em`：真实启动的 `#load-spinner` 用 `fa-3x`，启动瞬间 body=15px → 字号 `3 × 15px = 45px`、方框 90px。页面加载完成后酒馆会按字体缩放把 body 变成 11.25px（预览里用它会变成 33.75px，还是偏小），所以这里用启动瞬时基准 15px 写成 px（字号 ×3、宽高 ×6），和真实启动一致；跟着视口 resize 重算。
- 示意比例与位置/缩放逻辑不变（仍按当前视口 `innerWidth × innerHeight` 绘制）。

## 1.19.90 — 2026-12-22

### 修复（启动画面示意比例）

- 示意框不再固定 220px 高、用缩小版组件尺寸画。现在以 **当前浏览器视口的 `innerWidth × innerHeight`** 为舞台真实宽高，
  按面板可用宽度等比缩放整体（`transform: scale`），内部沿用真实启动画面的：居中列、`gap: 4rem`、Logo 150px/50vw、
  齿轮 3em 字号/2em 方框、提示文字 1.25rem 样式；位置数值也在真实视口坐标里生效后再整体缩放。
- 随窗口 resize / 横竖屏变化自动重新算比例（ResizeObserver + resize 事件，面板被替换时会自动解除监听）；显示页签打开后也能由 ResizeObserver 触发 fit。
- 更新 `betaPanels.layout.previewNote` 中英文：说明是按当前视口等比缩小。

## 1.19.89 — 2026-12-22

### 新增（启动画面自定义：符号 / 位置 / 缩放）

- **Logo、旋转齿轮都支持符号/文字**：在各自的上传图片旁新增「用符号」输入（最多 12 个字符，1–2 个为宜），输入如 `🌸`、`☯` 或 `爱` 就能当 Logo / 齿轮。符号优先于图片；上传新图或「恢复默认」会清掉符号；「清除符号」回退到图片 / 默认 `fa-gear`。
- **位置和缩放**：Logo / 齿轮 / 初始化文字三项各有一组 X 偏移、Y 偏移（px）和缩放（%）；-500~500 / 10~400%。新增一个示意图，输入数值即时跟着动；保存后刷新页面生效。
- 配套后端 0.8.108（`/splash-settings` 接受 `logoSymbol` / `gearSymbol` / `layout`，`stmd-splash.json` 带上这些字段；上传图片/重置自动清符号）与 `st-logo-splash-custom` 补丁扩展（用 `translate` / `scale` 单独属性，不覆盖 `fa-spin` 的 rotate）。
- `betaPanels` 中英文词条新增；后端对符号做 12 字符裁切、布局数字夹到范围（坏数据也只会回默认）。

## 1.19.88 — 2026-12-22

### 工程（无运行时行为变化）

- 新增 `npm run test:regression` 浏览器回归：`test/regression/batch-save.mjs` 在本地酒馆沙箱里实际跑
  正则批量开关（含 1.19.86 的「拨关闭 → 拖动 → 不回弹」）、角色/用户人设批量、世界书批量挂起/补发、
  以及 `regex-disabled-no-reload` 关闭正则编辑不重渲染。14/14 通过；不并入 `verify`/CI（需要沙箱酒馆）。
  配套 README 写清前置条件、会改哪些沙箱数据、源码补丁未物化时自动 skip。
- 新增 `docs/BATCH_SAVE_RULES.md`：1.19.84–87 复盘出来的硬规则——「先改数据，再延迟副作用」、规范数据来源表、复查清单。
- 新增 `docs/OLD_VERSION_UPGRADE.md`：老版本点「更新后端与前端」失效的版本分诊（<1.17.202 没有联合更新；1.17.202–1.19.74 的 12 秒超时；≥1.19.75 五分钟后才有）。
- `docs/MODULES.md` 顶部加了这两份文档的入口；`package.json` 增 `test:regression` 脚本。

## 1.19.87 — 2026-12-22

### 配套（小优化集 0.8.107：关闭的正则编辑/拖动不再重渲染整楼）

- 新增性能补丁 `regex-disabled-no-reload` 的中英文说明文案（小优化集设置 → 测试中 → 性能补丁）：`betaPatches.regex-disabled-no-reload.title/why/fix`。
- 本版前端没有新增逻辑；行为由小优化集 0.8.107 的酒馆源码补丁实现：编辑前后都关闭的正则条目只保存不 `reloadCurrentChat()`；拖动时只有启用条目相对顺序变化才重载。

## 1.19.86 — 2026-12-22

### 修复（正则批量开关 + 拖动/编辑重画列表）

- 1.19.84 的正则批量开关只把改动记在 pending、等关面板时才写 `script.disabled`。如果关面板前做了会 `loadRegexScripts()` 的操作（拖动排序、编辑/新增/删除、移动分类、批量操作等），列表会按**旧**的 `script.disabled` 重画 → 刚才关闭的条目看起来又被开启了；关面板后虽然数据最终写对，但界面已不同步。
- 现在 `RegexBatch.record()` 在捕获到开关后**立刻把 `script.disabled` 写入内存脚本对象**；保存（`saveScriptsByType`）和 `reloadCurrentChat()` 仍等到关闭正则面板时统一做一次。这样任何重画列表的操作都拿到新状态，拖完开关不会再被弹回。
- 根因是“pending 只看界面/DOM，不看数据”——所有会重画正则列表的入口都受影响；已在内存层修，不是只堵拖动排序这一处。

## 1.19.85 — 2026-12-22

### 新增（显示优化：世界书编辑批量保存）

- 新增模块 `modules/WorldInfoBatch.js`：世界书条目的输入仍即时更新 `worldInfoCache`（生成/UI 看到最新），但酒馆的 `saveWorldDebounced` 停手 1 秒后发出的 `/api/worldinfo/edit` 请求先被挂起（只保留每本书最新的一笔）。离开条目编辑区、切换世界书或收起世界书面板（含页面隐藏）时才真正发出去一次；切换世界书前先补存旧书，避免 `saveWorldDebounced` 被新书的输入重置而丢改动。
- 只挂起防抖保存：`saveWorldInfo(..., true)` 的立即保存（重命名 / 导入 / 我们的占位符模块等）通过调用栈识别并直接放行，不会把 `await` 它的操作卡住。
- 新增「显示优化 → 世界书」开关「世界书编辑：批量保存」（默认开）；成功 toast 仍由共用的「批量生效后提醒」（batchNotify）控制。

## 1.19.84 — 2026-12-22

### 新增（显示优化：正则开关 / 人设编辑批量生效 + 可关的成功提示）

- **正则开关批量生效**（新模块 `modules/RegexBatch.js`）：酒馆原来每拨一次 `.disable_regex` 就 `saveRegexScript()` → `loadRegexScripts()` + `reloadCurrentChat()`，连拨 5 个 = 整楼重格式化 5 遍。现在在捕获阶段拦下开关的 `input` / 开关图标点击，先记 pending、页面勾选照常变；**关闭正则面板（或整个扩展设置抽屉）后**统一写回全局/预设/角色正则、按类型保存，并只 `reloadCurrentChat()` 一次。不碰酒馆源码/正则数据格式；与正则分组（getter 包装）、正则拖拽兼容（写 disabled 走 setter）。批量按钮、增删改、移动仍走原行为。
- **人设编辑批量保存**（新模块 `modules/EditBatch.js`）：角色表单停手 1s 会自动 `#create_button` 提交整张角色卡（`saveCharacterDebounced`）——改为拦下这个 jQuery trigger（用户自己点 Save 不拦），离开角色表单/切走页面时才保存一次；用户人设描述 `#persona_description` 每次 input 会更新模型 + 1s 后保存整份设置——现在输入先暂存（列表预览/token 数也暂等），失焦时补发一次 input 让酒馆自更新模型、token 数与 PERSONA_UPDATED。**角色编辑和用户人设都不是只改显示，确实会在停顿后保存；这两处也一并批量化。**
- 新增三个「显示优化」开关（默认开）：「正则：开关批量生效」「人设编辑：批量保存」「批量生效后提醒」（受同一个 batchNotify 控制，可安静生效）。

## 1.19.83 — 2026-12-22

### 修复（人设头像优化：换头像后要清缓存才生效）

- 根因在后端 `/avatar-thumb` 的响应头：给人设头像（`1797…-.png` 这类文件名）回了 `public, max-age=31536000, immutable`。但酒馆改人设头像时用 `overwrite_name` **覆盖同一个文件**（`uploadPersonaAvatar`），URL 没变 → 浏览器一年不回源 → 只有清缓存才看到新图。
- 前端缩图 URL 加 `&v=2`（`file` 仍保持最后一个参数），先换 URL 甩掉浏览器里已经 immutable 的旧缓存；后端 0.8.106 同时改成 `Cache-Control: no-cache`，之后每次用前靠 ETag / Last-Modified 自动校验，换头像立刻生效。
- 角色卡头像不走 `/avatar-thumb`（只换 `User Avatars` / `type=persona`），不受这个问题影响。

## 1.19.82 — 2026-12-22

### 新增（兼容重型前端：允许前端卡访问酒馆页面）

- 新增默认关闭的选项 **「允许前端卡访问酒馆页面（兼容重型前端）」**：打开后给卡片 iframe 加回 `allow-same-origin`（1.19.74 之前一直有）。卡片因此能用 `localStorage`（例如「喵喵选择器」读主题）、`window.parent.document` / `triggerSlash`（点选项把文字回填到聊天输入框）——依赖同源能力的重型前端恢复正常。开启前会弹确认；改动会重建当前卡片。
- 修复「耶和华认为接下来……」分支选择器不出现选项：源码第一句 `localStorage.getItem(...)` 在 opaque-origin 沙箱里抛 `SecurityError`，`DOMContentLoaded` 回调中断，`#options-container` 一直为空。与主题（iOS 玻璃）无关，酒馆助手/小白X 同源所以一直能用。
- 代价：开启后卡片可读酒馆页面 / cookie、以你的身份调用接口。仅对信任的预设/卡片开启；默认保持隔离。

### 调整（Apple 渲染器设置重新分组）

- 一长串设置分成「加载」「识别与重建」「兼容 · 会降低安全性」三块淡底小卡片；渲染深度与同时存活上限并排，说明收紧为一句，减少纵向噪音。
- 开关仍在同一处：宽松识别、只重建有变化的卡、允许前端卡访问酒馆页面。

## 1.19.81 — 2026-12-22

### 新增（可选：生成结束后只重建有变化的卡）

- 沿用 1.19.80 的「结束后不信流式快照」修复（默认行为不变：丢弃该楼流式视图 → 按最终 DOM 深层重扫）。新增 Apple 渲染器选项 **「生成结束后只重建有变化的卡」**，默认关闭。
- 打开后，结束时先用最终 DOM 重算流式切段：没变化的卡保留原 iframe（不重载），只重建内容变化 / 漏掉 / 多出的卡；并对文字段签名、卡片 hash、节点顺序和数量逐项核对。只要核对不上（嵌套 pre、切分异常、异常中止等），自动退回原来的整楼重扫，不会为了省重建而留下漏卡。
- 保留视图期间，后续任何扫描（包括 #chat 的 DOM 插入事件兜底）都会先核对视图与当前 DOM；对不上就丢掉视图、按当前 DOM 重扫。生成结束后才插入/重排的卡（楼层中间被插件/正则补上的内容）也能补渲染。
- 代价/取舍：打开可省去没有变化的卡的 iframe 重建与闪动；默认关闭时最稳。改开关只影响下一次生成结束，不用重载已有卡片。

## 1.19.80 — 2026-12-22

### 修复（生成结束后不再信任流式快照：丢掉流式宿主，按最终 DOM 深层重扫）

- 旧逻辑在生成结束时保留 `.stmd-stream-view`（为了少一次 iframe 重建）；但 `renderPre` 只要看到这个视图，整楼的 `.mes_text pre` 就会直接 return。流式切分一旦漏卡（重型前端、正则重排时概率更高），结束后就永远补不回来——普通事件扫描、DOM 兜底和面板的「重新扫描」也一样被挡住。1.17.249 只修了「pre 被正则包进容器」这一种，其他成因仍会卡住。
- 现在 `GENERATION_ENDED` / `GENERATION_STOPPED` / 30 秒看门狗都走同一套收尾：丢弃最后一楼的流式视图 → `requestScan({ all: true })` 按最终 DOM 深层扫描并重建卡片。酒馆助手和小白X 都在生成结束后按当前 DOM 重扫，这一版让 Apple 渲染器对齐这个行为。
- 代价：生成结束时这一楼的卡会重建一次 iframe（与酒馆助手/小白X 相同），不再保留「结束后不重建」的优化。

## 1.19.79 — 2026-12-22

### 自家界面英文名统一为 ST-Beautify（学酒馆助手的「自己界面用 i18n」部分）

- 设定面板标题、分类标签和英文文案里的旧英文名 `Beautify Kit` 全部统一为 **`ST-Beautify`**；中文界面仍是「小美化集」。扩展管理器继续用静态双语 `ST-Beautify / 小美化集`。
- 说明：这相当于「酒馆助手」的做法——它的 `Tavern Helper` 来自自己的 `i18n/en.json`，只在自家界面显示英文；SillyTavern 的 Manage Extensions 仍显示它的中文 `display_name`。我们无法让 ST 管理器按语言动态切名，因此管理器使用静态双语（ST-Prompt-Template 的 `Prompt Template/提示词模板` 先例）；自家界面则真正按语言显示中文/英文。

## 1.19.78 — 2026-12-22

### 扩展管理器显示名改成静态双语：ST-Beautify / 小美化集

- ST 的 Manage Extensions 只显示 `manifest.display_name`，不经过语言切换；参考 `ST-Prompt-Template` 的 `"Prompt Template/提示词模板"`，改用静态双语 **`ST-Beautify / 小美化集`**：英文用户能看懂“美化”，老用户也认得出“小美化集”。
- 说明：`酒馆助手` 的 `Tavern Helper` 来自它自己的 `i18n/en.json`，只在它自己的界面里翻译；英文界面管理器仍显示“酒馆助手”，并非管理器双语。本插件采用静态双语来同时满足两边识别。

## 1.19.77 — 2026-12-22

### 扩展管理器英文名改成 ST-Beautify

- 1.19.76 用的 `ST-Model-Display` 是仓库历史名，字面像「模型显示」子功能，和整个「小美化集」对不上；按用户选择改成 **`ST-Beautify`**（直译“美化”，简洁好记）。
- SillyTavern 的 Manage Extensions 直接显示 `manifest.display_name`，不走 i18n；这个静态字段只能放一个名字。中文名「小美化集」仍在设置面板、中文标题和文档里。

## 1.19.76 — 2026-12-22

### 扩展管理器里的名称改成英文（ST-Model-Display）

- SillyTavern 1.20.1 的「管理扩展」直接显示 `manifest.json` 的 `display_name`，不会经过 `t()` 或 `manifest.i18n` 本地化；这个静态字段只能放一个名字。原先写的是「小美化集」，英文界面里也仍显示中文。
- 改为与 GitHub 仓库一致的英文名 **`ST-Model-Display`**；中文名「小美化集」继续用于设置面板/文档/中文标题。这样英文界面和扩展管理器都有可读的英文名。

## 1.19.75 — 2026-12-22

### 修复「更新后端」超时：12 秒客户端拦截 + 重启状态误报

- **更新请求的 12 秒超时**：`selfUpdate` 的 `POST /update` 之前沿用探测请求默认 12 秒超时。旧版后端（如 0.8.87）跨十几个版本更新时，后端要 `git pull` + 跑安装脚本，弱网/慢机很容易超过 12 秒，前端会提前 abort，看起来像「更新失败/超时」。现在该动作单独带 `timeoutMs: 300000`（5 分钟），`runAction` 会把它原样传给 `fetchJson`（冲突逐项重试也保留）。酒馆本体升级的两个 POST 同样放宽。
- **重启超时区分原因**：等待重启的 60 秒轮询现在记录 `/health` 的最后状态；若接口仍返回 200 但 `uptime` 是旧进程，显示新提示「更新已执行，但后端仍由旧进程响应……请手动重启一次酒馆」——通常是该机器的酒馆不在 systemd/supervisor 管理下；而不是笼统报「连不上/网络问题」。若后端一直无响应，才显示更新超时并提示检查进程/日志/网络。
- 单测新增：自更新/酒馆升级 POST 动作带 >=5 分钟超时；`runAction` 将 `timeoutMs` 透传给 `fetchJson`。
- 说明：这是前端提示与等待策略的修复；若某人 0.8.87 的 `一键更新` 已经超时，先刷新页面看是否已是 0.8.105（文件可能已更新、只差重启），旧进程未重启时需手动重启一次。

## 1.19.74 — 2026-12-22

### 安全加固：用户数据型 HTML 注入与高风险渲染隔离

- **世界书拖拽标题 XSS**：拖拽 ghost 的标题来自条目 `comment`（可随世界书 JSON 导入/分享）；之前直接进 `innerHTML`，现在 `escapeHtml`。`WorldInfoDrag.js`
- **Apple 前端卡渲染隔离**：`Renderer.js` 的 iframe 去掉 `allow-same-origin`（原先 `allow-scripts + allow-same-origin` 让任意消息里的本地 HTML 卡能以同源身份读 parent/DOM/cookie、调用酒馆接口）。基础样式/量高脚本改为随 srcdoc 注入 head；高度仍走 postMessage，只读态点击转发也改成 postMessage。**代价：开启「苹果专研渲染」时，依赖访问酒馆页面/接口/本地存储的卡片会受限；纯展示/卡内交互不受影响。**
- **自定义 SVG 净化**：滚动条素材（`scrollbar/overlay.js`、`settings.js`）和模型自定义 SVG（`ModelDisplay.js`）不再把原始字符串塞进 `innerHTML`；新增 `sanitizeSvgMarkup()`（DOMParser 白名单：几何/渐变元素，删 `on*`、`style`、外链 href、javascript:、外部 url()）。`util.js`
- **字体名转义**：`GlobalFont.js` 的 `<option>` 标签/值走 `escapeHtml`；写进 `@font-face` 与 `--mainFontFamily` 的字体名做 CSS 字符串转义（挡住 `"` 破句 + CSS 注入）。
- **其他后端/设置元数据转义**：`PerfLog.js` 遥测 `feature`、数值字段；`Placeholder.js` 自定义占位符/slogan；`WorldInfoGroups.js` 分组颜色白名单；`beta/panels.js` 补丁 id/target/upstream、更新 tag/branch/version；`Boot.js` 时间线记录时间。
- `test:ui` 新增 SVG 净化回归（onload/script/外链/foreignObject/img 去掉，内部渐变保留）。
- 发布工具链去重：`deploy-cloud.mjs` / `deploy-backend-cloud.mjs` 共用 `deploy-files.mjs`，并在镜像前拒绝 `.env` / 私钥 / 凭据类敏感文件名；`release:check` 改为调用 `verify-backend.mjs`，不再内联重复三步。

## 1.19.73 — 2026-12-22

### 让 Beta 懒加载真正避开启动：面板空闲兜底 3s → 15s；共享块拆分实验

- `schedulePanelBuild()` 的空闲兜底从 3s 改到 15s：原来 3s 空闲就把设置面板建起来并拉起 `stmd-Beta-*`（121.8 KB），等于在 Boot 的「完全稳定」之前又加载/解析了测试中整套。现在启动阶段不再请求 Beta chunk；用户点开 Extensions 抽屉 / 点开设置区 / 键盘打开时仍然立刻构建（云上实测点 Extensions 后约 1.4s 面板就绪）。
- 按启动基线继续试了「消除 shared chunk」的方向：试过把 Beta 收回主包 + Devtools 单独打包（迁移到 1.19.72 的 messages 全局共享字典使 Devtools 可用）。结果：shared chunk 删除后 `extensionLoadedAt` 只早约 150ms，绝对 `welcome/settled` 反而回到噪声范围、且丢了 Beta 懒加载，因此**回退该实验**，保留 1.19.72 的拆分结构；这也说明之前把 310ms 全归因于 shared chunk RTT 不准确，启动时间主要受酒馆页面本身调度/波动影响（详见 `docs/perf-baseline-20261222.md` 的后续实验）。
- `npm run smoke:cloud` 改为走真实用户路径：检查打开设置前不加载 Beta chunk，再点 Extensions 触发构建；中英文仍全部通过。真实浏览器基线（1.19.72 初始版 vs 1.19.73 延后版）记录在 `docs/perf-baseline-20261222.md` / `.json`。
- 1.19.73 启动载荷：5 个请求 / 239 KB（1.19.72 初始版 6 / 266 KB，1.19.71 2 / 302 KB）；绝对 welcome/settled 在更晚窗口复测为 9831/10642 ms（漂移约 1s），不能据此认为变快或变慢；字节与请求数才是这轮可确定的收益。
- 发布/验收工具链：新增 `npm run verify`（i18n:check + 单测 + typecheck + UI + build 产物 hash 同步，约 10s）、`npm run deploy:cloud`（默认先 verify → sha256 增量上传 + 自动建目录/删远端多余文件 → 云上冒烟；部署前备份到 `/root/stmd-deploy-backups/`，冒烟失败自动回滚；实测成功部署与强制失败回滚）和增强后的 `npm run release:check`（verify + 后端 test-routes/audit-originals/test-materialize + 版本/CHANGELOG/git 对齐）；`ssh2` 加入 devDependencies。
- push 后收尾：新增 `npm run release:sync`（要求本地前后端都已 push；云端两个 git 仓库 fetch/reset 对齐、`/opt/stmd-server` → `/opt/tavern-tools` 运行时同步、重启 `st:st_00`、备份可自动回滚、云上冒烟含后端 `/status` 版本核对；`--tag` / `--push-tag` 可打 `v<manifest.version>` 前端 tag）；`smoke:cloud` 增加可选 `--backend-version` 校验；`--backend-runtime-only` 用于只重同步后端运行时并实测通过。
- 后端 push 前预览：新增 `npm run deploy:backend`（先跑后端 3 项测试 → 按 sha256 镜像本地后端工作区到 `/opt/stmd-server` → 备份工作区 → 上传时按 `.gitattributes` 把 CRLF 文本规范成 LF 并保留可执行位 → 同步运行时/重启/冒烟/金丝雀；失败恢复工作区备份并重同步旧运行时）；实测默认流程通过（0.8.104 预览 + 冒烟 + 金丝雀）。
- 兼容性金丝雀：新增 `npm run compat:canary`（只读：实际酒馆版本 vs 后端报告、三组补丁 supported/unsupported、conflict/unknown/partial/missing、启用补丁是否 applied、物化模式与 modified/unmanaged/missing 文件）；`release:sync` 收尾默认也跑金丝雀，`--skip-canary` 可跳；实测酒馆 1.20.1 + 0.8.104 全部通过（34 补丁：33 applied + 1 official-fixed，21 个启用，17 个文件 patched）。

## 1.19.72 — 2026-12-22

### 多语言按语言分包 + 按需加载（启动优化）

- 文案源从「一个模块一份中英对照 JS」改成 `modules/messages/<locale>/<namespace>.json`：`zh/` 是唯一手写源，`en/` 用新增的 `npm run i18n:sync` 同步新增 key（先复制中文占位，不覆盖已有英文译文）；配套 `npm run i18n:watch`、`npm run i18n:check`、`node scripts/i18n-sync.mjs --init <locale>`。
- 构建生成 `locales/zh.json` / `locales/en.json`；运行时 `loadLocaleMessages()` 按酒馆 locale 只 fetch 当前语言包（`en-US → en`、`zh-TW → zh`，未知 locale 回退 zh；加载失败回退 zh），不再下载另一种语言。`MESSAGES` 改成「已加载语言」的测试视图；`PerfLog` / `Placeholder` / `RendererTakeover` 的历史中文标识改为 `modules/shared/legacy-ui-ids.js` 里的内部数据，不再依赖双语 MESSAGES。
- 启动拆包：`Beta`（测试中整套功能 + 面板 + 开发工具）移出主包，设置面板首次构建时才动态 import；`Devtools` 并入同一个按需图，不再单独生成 `devtools.js`；`Beta` 121.7 KB / `Devtools` 16.6 KB 作为按需 chunk 放在扩展根目录（`stmd-*.js`，不放子目录以保持酒馆外部模块相对路径正确）。主 `bundle.js` 从约 995 KB 降到约 548.8 KB，首屏加载主包 + 2 个共享块 + 当前语言包（6 个请求）。
- 顺手补齐英文模式「扩展体积清理」里后端返回的 scope 标签：`用户` / `全局` 现在按当前语言显示，不再漏中文。
- 新增 `test/ui` 夹具装 locale 包的方式；`test/run.mjs` 新增 per-locale 源文件结构测试；`i18n:check` 可查缺 key、占位符、仍为中文的待翻译项。
- 同步脚本增加「过期译文」检测：`modules/messages/.i18n-state.json` 记录上次确认的中文/英文 hash；中文改了而英文未改时，`i18n:sync` 提示、`i18n:check` 报错，但不会覆盖旧英文；更新英文后自动解除；确认旧译文仍可用时跑 `npm run i18n:accept`（仅刷新基线）。新增隔离夹具回归测试。
- 新增正式开发脚本：`npm run smoke:cloud`（中英文云上验收：语言包隔离、Beta/Devtools 懒加载、复数、补丁列表、缺 key/报错）与 `npm run perf:baseline`（Boot `welcomeMs` / `settledMs` 启动基线，可 `--expect-version` 对比旧版）。2026-12-22 第一组 A/B（1.19.71 vs 1.19.72，各 3 次冷缓存）：扩展加载后初始化约快 0.6s，但绝对 welcome/settled 在噪声内；当时猜测 shared chunk 多一轮 RTT，后续实验（见 1.19.73）表明归因不准确。结论和原始数据在 `docs/perf-baseline-20261222.md` / `.json`。

## 1.19.71 — 2026-12-22

### 文案复数与整句优化（按业界 i18n 做法）

- `t(key, { count })` 现在用 `Intl.PluralRules` 按 locale 选择复数类别：英文自动查 `key.one`（`few`/`many` 等同理），没有变体退回原句；中文只有 `other`，行为不变。共给 58 处含 count 的文案补了英文 `.one` 单数句，去掉大部分 `file(s)` / `item(s)` / `chat(s)` 手写复数。
- 顺手把 3 处「翻译片段再拼成句子」改成整句 key：世界书折叠条 `foldBarCollapse` / `foldBarShow`（带 count 复数）、滚动条方向摘要 `summaryPlaceLeft` / `summaryPlaceRight`；冲突确认 prompt 也传 `count` 走单数变体。之后直接嵌套 `t()` 的复合消息为 0。
- 新增 `modules/messages/README.md` 复数约定说明；`MESSAGES` 现为 1785 条。测试补充 count=1/0/2 与中英文分支断言。

## 1.19.69 — 2026-12-22

### 补丁文案彻底改由前端维护

- 补丁的 `title` / `why` / `fix` 不再从后端拿：前端 `betaPatches.js` 是唯一来源，按补丁 id 覆盖全部 **34 条**（iOS 3 + 性能 27 + Logo 4），共 102 条中英文。
- 之前 Logo 组的 4 条补丁说明也还来自后端（英文模式是中文），这次一起补上。
- `patchText` 不再回退后端中文：缺译文时直接露出 `betaPatches.<id>.<field>` key 并触发控制台警告，缺字看得见。后端 meta 已同步删掉文案字段（tavern-tools 0.8.104），以后新增补丁只需在前端 `betaPatches.js` 加中英文。
- 测试：补丁文案完整性测试覆盖 34 个 id；未知 id 断言「露出缺失 key」；本地有后端仓库时还会对账后端 `patches/` 的补丁 id 和前端 `betaPatches`，新增补丁漏写文案会直接测试失败。共 180 项通过。

## 1.19.68 — 2026-12-22

### 显示优化分组顺序微调

- 「修复」（iOS）分组从显示优化最前面挪到最后——平时用不到，不挡在前面的常用显示优化前面；分组内容不变（iOS 专属修复 + 移动端防溢出）。
- 测试的分组顺序/计数断言同步更新。

## 1.19.67 — 2026-12-22

### iOS 修复移到「显示优化 → 修复」；补丁说明英文化

- 「iOS 专属修复」从内存优化底部移到显示优化页，单独成二级分组「修复」（英文 Fixes）；它的「世界书：移动端防横向溢出」子项随父项一起移动。显示优化顶部说明同步写明「修复」需要后端。
- iOS 修复 3 条 + 性能补丁 27 条的后端 `title` / `why` / `fix` 全部补了英文（新增 `modules/messages/betaPatches.js`，按补丁 id 存中英文）。面板按当前语言显示；以后后端新增未翻译的补丁先回退后端原文，不会显示空行。
- 补丁标题 / why / fix 在 HTML 模板里做了转义（含 `</head>`、代码花括号这类片段的说明现在能正常显示，不再被当 HTML）。
- 切到显示优化页时也会正常触发探测（不再只认内存优化页）。测试：分组断言更新，新增补丁文案完整性/中英文取值测试，共 179 项通过。

## 1.19.66 — 2026-12-22

### 修复主题半透明色导致的弹窗透底

- 首页文件夹的删除菜单（删除整个文件夹 / 选择要删除的聊天）之前直接引用主题的 `--SmartThemeBlurTintColor`；当前主题里它是 `rgba(247, 250, 247, 0.35)`，菜单会透出背后的聊天文字。现在取该颜色的 RGB、把 alpha 强制为 1（保留随主题/昼夜变色，只去掉透明），底板变成实色。
- 同一类问题一起修了：文件夹多选时的吸底选择条、测试中的更新弹窗、预设拖拽的跟随卡片。四处共用新的 `--stmd-solid-blur-tint`；不支持相对颜色语法的旧浏览器退回原变量。
- 只动颜色透明度，不改布局、圆角、边框、阴影和文案。

## 1.19.65 — 2026-12-22

### 文案表按模块拆分

- `modules/shared/messages.js` 只保留 `t()` / `currentLocale()` 和合并入口；1622 条文案按 key 前缀拆进 `modules/messages/` 下 50 个模块文件（文件名就是 namespace，例如 `betaFeatures.js`、`tavernAudio.js`、`script.js`）。改哪个模块的文案只改对应文件，每个文件顶部标了来源模块；目录里附 README 对照表。
- 合并入口里逐个 import + 展开，运行时 `MESSAGES` 和 `t()` 的用法不变；新增测试检查每个 fragment 的中英文/占位符、key 前缀与文件名一致、fragment 之间没有重复 key、没有漏 import。
- 测试解析钩子只把仓库里不存在的酒馆路径换成 stub，不会再把 `modules/messages/script.js` 误认成酒馆入口。
- 测试 178 项通过（较 1.19.64 新增 fragment 完整性测试 1 项）。

## 1.19.64 — 2026-12-22

### 文案集中化：全插件所有界面文案迁入 messages.js + t()

- 全量迁移：`script.js` 设置面板、测试中 / 后端更新 / 补丁面板 / 卸载流程、世界书 / 预设 / 正则分组、渲染器、主页分组、全局查找、输入框、模型显示、全局字体、壁纸取色、昼夜模式、打码、人设分支、音频播放器、滚动条、启动测速、卡顿日志、相关 toast / confirm / prompt / title / aria-label / placeholder。所有固定文案都放进 `modules/shared/messages.js` 的 `key → { zh, en }` 表，动态句子改成整句 + `{name}` 占位。
- 英文补全：新增完整英文文案；旧 `i18n/en.json` 里已有的译文优先沿用。新增 `placeholder.sloganPromptPrefix` 等英文模式里仍夹中文的兜底。
- 退役旧机制：删除 `i18n/en.json`、`modules/shared/i18n.js`（DOM 观察器 / 正则 / 原生弹窗翻译），manifest 不再挂 `i18n` 映射，`Toast` 不再二次翻译。以后新增文案只需改 `messages.js`。
- 防遗漏测试：`test/run.mjs` 新增源码扫描——除明确白名单（日志 / 内部搜索词 / 内部存储键 / CSS 注释）外，JS 字符串和模板里不允许再出现中文界面文案；源码里每个静态 `t('key')` 必须在 `MESSAGES` 中存在；英文表不允许夹中文。
- 同步更新：`scripts/release-check.mjs` 检查 `messages.js` 存在且 manifest 不再挂旧词典；测试 177 项通过，UI 夹具 27 项通过。

## 1.19.62 — 2026-12-22

### 文案集中化：迁移 PromptViewer、WorldInfoToolbar

- PromptViewer 的菜单项、标题、按钮、状态、错误提示与动态消息统计全部改用 messages.js 的 t()；动态计数用 {count}/{tokens} 占位，不再依赖 DOM 观察器或旧词典。
- messages.js 增加若干通用按钮词条（刷新/关闭/展开全部/收起全部/复制全部）和 promptViewer.* 词条；原先散落的 20 多条中文提示也有了英文。
- WorldInfoToolbar 的书级/条目级菜单标签、组标题、「工具」按钮、折叠显示入口全部改用 t()；数组只存 key，渲染时按当前语言取文。
- 测试补 promptViewer / worldInfoToolbar 的英文、中文和变量替换断言。

## 1.19.61 — 2026-12-22

### 文案集中化试点：messages.js + t()

- 新增 modules/shared/messages.js：key → { zh, en } 放在同一张表里，原位置直接用 t('detailsFold.collapse')；带变量的句子用 {count}/{action} 占位，不再写正则。
- 首批迁移 DetailsFold 底部按钮（文字 + aria-label）和 WorldInfoFold 折叠条（两个更新点）；从 en.json 移除对应旧词条，并删除“已折叠 N 项”的正则；旧 i18n.js 继续服务未迁模块。
- 新增测试：MESSAGES 每条中英文齐全且占位符一致；t() 按 en/zh locale 取文、变量替换正确。

## 1.19.60 — 2026-12-22

### 折叠框底部收起按钮 i18n 补漏

- en.json 补「▴ 点击收起 ▴」→「▴ Click to collapse ▴」、「收起此折叠框」→「Collapse this block」、状态「开 · 消息底部收起」→「On · Collapse button at bottom of messages」。
- 顺带补世界书折叠条动态句「已折叠 N 项 · 收起/显示」→「Collapsed N items · Collapse/Show」与裸词「收起」「显示」。

## 1.19.59 — 2026-12-21

### i18n 回归测试 + 发布检查脚本

- test/run.mjs 增加酒馆本体升级 / 重启 / 超时 / 对账动态提示的英文回归测试（19 条），以后若删词条或改坏 mode 会被测试抓到。
- 新增 scripts/release-check.mjs（npm run release:check）：检查前后端工作区干净、HEAD 与本地记录的 origin/main 一致、版本号在 manifest/VERSION/CHANGELOG/bundle URL 中一致，避免同版本重发缓存、未推就放云这些坑。

## 1.19.58 — 2026-12-21

### i18n：酒馆本体升级 / 后端更新 / 重启等待 / 超时 / 补丁对账

- 补「正在更新并等待酒馆重启回来…」「更新超时：等了约 60 秒仍连不上…」「升级第 x/y 步：…」「重启完成（约 x 秒）」这些动态提示的英文模式和词条，共 948 条词条。
- 同步补了「更新完成后补丁对账」「替换/跳过冲突文件」「重启后恢复辅助服务」「更新确认弹窗」和升级步骤 label（抓取官方版本 / 检出目标版本 …）。
- 只改前端 i18n，不动后端/补丁。

## 1.19.57 — 2026-12-21

### 初始化文字：可点击复制全角空格

- 在「初始化文字」下面加一个小的虚线代码方块：点一下就把全角空格（U+3000）复制到剪贴板，并有「已复制」提示；不会自动往文字里插东西，粘到某行行首即可做错位。

## 1.19.56 — 2026-12-21

### 初始化文字的按钮样式

- 输入文字下面的「保存文字 / 恢复默认文字」按钮包进 .stmd-beta-actions，和齿轮下面的按钮共用同一套样式；文本框改为整行宽。

## 1.19.55 — 2026-12-21

### i18n

- 补新增启动画面补丁说明（「修复：」那行）的英文译文。

## 1.19.54 — 2026-12-21

### 启动画面自定义文字的换行

- 「初始化文字」改用多行文本框：可手动换行；启动遮罩设置 white-space: pre-line 并居中，最多 120 个字符（换行也算 1 个）。
- 同一份启动画面自定义补丁更新后已重新物化到云端 script.js。

## 1.19.53 — 2026-12-21

### 显示优化 → Logo：新增「旋转齿轮」「初始化文字」自定义

- Logo 面板现在还有「旋转齿轮」：可上传 PNG / JPG / WebP / GIF 当启动遮罩的齿轮；默认仍是 Font Awesome 的 fa-gear + CSS fa-spin（2 秒线性一圈）。静态图继续用 CSS 旋转；GIF / 动画 WebP 保留自己的动画，可选「跟随酒馆旋转」关掉 CSS 那层。可一键恢复默认齿轮。
- 新增「初始化文字」：文本框（≤120 字，纯文本）可改启动遮罩的 Initializing…；留空 = 恢复默认。
- Logo 上传现在也保留 GIF / 动画 WebP；PNG / JPG 仍缩到最长边 1024 并转 PNG。登录页 / 欢迎页 / 启动画面的 Logo 引用不变。
- 需要后端 0.8.101+（新增启动画面补丁；旧后端时这两块不显示）。英文词条同步新增。

## 1.19.52 — 2026-12-21

### i18n 小修

- 启动历史里的「完全稳定 xx 秒 / 欢迎页 xx 秒」去掉残留的「秒」单位，输出 Fully settled xx s / Welcome screen xx s；「—」也翻成英文。

## 1.19.51 — 2026-12-21

### i18n：补昼夜/启动明细/字体未缓存/设置复用等状态句，再升版本刷新缓存

- 词条 855 条；补「当前角色没有关联世界书」、字体「未缓存」、昼夜状态分段（主题/壁纸/页面底色）、启动时间线的长任务为 0 / 最长 —、欢迎页等待中、历史记录里的「完全稳定 xx 秒 / 欢迎页 xx 秒」。
- i18n 增加「按 · 分段翻译」的回退：昼夜/启动明细等由多段拼成的状态行，每段各自查词典或模式。
- 补「未启用：xxx」「N 项官方修复」「N 项未兼容」、设置跨会话复用的「此环境不支持 / 需 HTTPS / 不是后端问题：浏览器没有 Service Worker…」等动态详情。
- 版本号 1.19.50 → 1.19.51，避免再次撞上 1 小时 bundle 缓存。

## 1.19.50 — 2026-12-21

### i18n：按验收反馈补齐，并升版本强制刷新缓存的 bundle

- 英文版词条 827 条；补回人设分支条的写法（建立分支 / 成为分支 / 移除分支、排序 / 移动等）、苹果专研渲染器的「专研可用」徽标、分支相关的动态提示。
- i18n 观察器现在也盯带 `stmd-` 前缀的注入 UI（人设面板、世界书工具条等）和 `<optgroup label>` 属性，不只看设置面板；不扫聊天正文。
- 版本号 1.19.49 → 1.19.50：bundle URL 变了，之前被 1 小时强缓存锁在旧 1.19.49 bundle 的页面会直接拿到最新 i18n。

## 1.19.49 — 2026-12-21

### i18n：接入酒馆自带的本地化机制，先上一版英文界面

- `manifest.json` 增加 `i18n` 映射：`en / en-us / en-gb / en-ca / en-au / en-nz / en-ie / en-in / en-sg / en-za` → `i18n/en.json`。走酒馆自己的 `addExtensionLocale → addLocaleData`，不改酒馆源码、不改它自带的 locale 文件。
- 新增 `modules/shared/i18n.js`：用 `getContext().translate()` 把 `#misc_beautify_settings` 里的文本节点和 `title` / `placeholder` / `aria-label` 过一遍；用 MutationObserver 跟住面板动态文案（状态 chip、按钮文案等）。只碰我们这个容器，不碰聊天内容 / 角色名 / 世界书名。
- `i18n/en.json` 803 条 + `i18n.js` 里的动态句子模式（数字/耗时/进度等）：外层导航、五个页签、显示/性能/内存各功能标题 + 效果/说明、主要按钮与状态词、安装指引、iOS 修复、预设/世界书/正则/渲染逐项开关、性能补丁的说明/修复描述、启动测时与排行表、原生 confirm/alert/prompt 与 toast 文案等。中文原文就是 key；没有译文的条目自动原样中文。
- 中文界面不受影响（translate 原文返回原文）；要切到英文，酒馆「用户设置 → 语言」选 English（或浏览器 / localStorage 的 `language` 是英文 locale）并刷新。

## 1.19.48 — 2026-12-21

### 说明：酒馆本体升级只支持 git checkout 的酒馆

- 「酒馆本体升级」的 `?` 说明补上前提：酒馆目录必须是 **git checkout**（有 `.git`，`origin` 能拉到官方 tag / release 分支；官方 git clone 或按 tag 拉取的 detached HEAD 都行）。**下载 zip 解压 / 手动拷贝 / 没有 `.git` 的装法不能用这里的升级**，请按官方方式升级；Docker 部署请在宿主机更新镜像。
- 配套后端（0.8.100）：`/status` 与 `/update/tavern` 的可用性现在**统一要求酒馆目录有 `.git`**（以前有服务管理器的 Linux 即使不是 git 也报可用，点下去会先还原物化补丁、再在 `git fetch` 处失败）。Termux 原来就查 `.git`；现在 systemd/supervisor 路线也查。不可用时直接给出「酒馆目录不是 git checkout」的说明。

## 1.19.47 — 2026-12-21

### 界面统一：逐项开关里的折叠子项改成和源码补丁一样的「两按钮」

- 「逐项开关」折叠里，保存设置压缩 / 设置跨会话复用 / 世界书：移动端防横向溢出 这三个非源码子项，原来是原生 checkbox 标签（一个绿点 +「已启用」），和上面的「应用 / 还原」按钮行长得不一样。
- 现在统一成同样样式的两个按钮 **「启用」/「关闭」**：背后仍是原来的 checkbox + change 逻辑，状态互斥（已启用时「启用」置灰，反之「关闭」置灰；不可用时都置灰），点击效果不变。
- 只改 `modules/beta/render.js` 的折叠子项模板和 `Beta.js` 的按钮点击/状态同步；不改功能逻辑与后端接口。

## 1.19.46 — 2026-12-21

### 修复：新建 / 删除 / 导入世界书后 `world_names` 被设置缓存挡住（配合 1.19.45）

- `SettingsCache` 的 `/api/settings/get` 会复用 20 秒；`/api/worldinfo/edit|delete|import` 成功后现在立即清掉这份缓存（同时丢掉 settings-payload-cache 放在 globalThis 的短缓存）。否则 `deleteWorldInfo()` 末尾的 `updateWorldInfoList()` 会拿到旧名单：新建的世界书看不到、刚删的还在（验证 1.19.45 时发现）。
- 后端 0.8.99 同步修了 `world-info-reuse` 物化后 `updateWorldInfoList()` 里残留 `const data = await result.json();` → 抛 `ReferenceError: result is not defined` 的旧 bug（否则新建/删除/导入世界书后的列表刷新中断，`deleteWorldInfo()` 也不返回 true）。
- 「删除角色时提示关联世界书」的开关、文案和行为见 1.19.45；默认开启。

## 1.19.45 — 2026-12-21

### 新增：删除角色时提示是否一起删除关联世界书

- 删除角色后（角色列表删除、批量删除、`/deletechar` 等走酒馆 `deleteCharacter` 的路径），如果角色卡主世界书字段有值，就弹窗：**「一起删除」/「保留世界书」**。选一起删除会走酒馆自己的 `deleteWorldInfo()`；选保留什么都不删。
- 同一本世界书还有别的角色卡关联时，弹窗会提醒：**另有 N 张卡也关联这本世界书：xxx、xxx。删除后它们会失去这个关联。**（同名卡按卡数照列；不会自动改其它卡的世界书关联。）
- 只认角色卡自己的主世界书（`character.data.extensions.world`，即角色编辑里的「世界书」下拉），不碰额外世界书 charLore。默认开启；位置在「小优化集 → 显示优化 → 世界书」，关掉会直接摘掉监听器。

## 1.19.44 — 2026-12-21

### 启动提速：世界书「推荐全局设置」值没变时不再重放 13 个事件

- `TavernOptimize.applyRecommendedLorebook()` 改成先比较当前 DOM 值，**只有真的不一样才写入并触发** `input` / `change`。以前每次启动都会对着已经是推荐值的 13 个字段（10 个 input + 3 个 change）重放事件；实测白耗约 40 ms（「酒馆助手优化迁移」因此一直是初始化模块里最慢的 33.5–64.8 ms）。
- 结果不变：首次启用、值被改偏、或换预设后仍会写回推荐值并触发原有事件。纯性能改动，不改设置项、不新增开关。

## 1.19.43 — 2026-12-21

### 修中文按钮竖排：查看提示词 / 音乐播放器（顺带全局查找）

- 根因：酒馆的 `.menu_button` 是 `width:min-content`。中文可在任意字之间换行，所以「展开全部 / 刷新 / 添加 / 导入」这类只有两个字的按钮在 flex 行里被压成 **1 个字宽**，看起来像竖着的。
- 给这些区域的 `.menu_button` 补 `width:auto; white-space:nowrap; flex:none`：
  - PromptViewer 顶部按钮「刷新 / 展开全部 / 复制全部」，并让 actions 行不再被摘要挤压缩窄（`flex:0 0 auto`）。
  - TavernAudio 的 `.stmd-audio-root .menu_button` 全部覆盖（添加、导入、播放、暂停、上下移等）。
  - GlobalChatSearch 的「搜索」按钮同样处理。
- 顺手把音频卡片边框的 `rgba(128,128,128,.35)` 换成主题变量 `--SmartThemeBorderColor`。没有改酒馆本体样式，只改了我们自己生成的按钮。

## 1.19.42 — 2026-12-21

### 新增「查看提示词」：魔法棒菜单入口 + dry-run 捕获最终 prompt

- 新模块 `modules/PromptViewer.js`，在下方魔法棒（扩展）菜单末尾增加「查看提示词」。
- 打开后调用 `SillyTavern.getContext().generate('normal', {}, true)` 发 ST 原生 dry-run（虚拟）请求；用一次性 `GENERATE_AFTER_DATA` 监听拿最终 `generate_data.prompt`。ST 在 dryRun 分支发请求前就 return，不会调用模型；`GENERATE_AFTER_DATA` 在所有 prompt 修改之后触发（包含 ChatSquash）。
- 弹窗展示：消息条数、总 token 数（用 ST 的 getTokenCountAsync；失败不影响查看）、每条 role / 预览 / token、点开查看完整内容；支持全部展开/收起、复制全部、刷新重新捕获；正在真实生成时会阻止查看，避免干扰。
- 只读，不改提示词/聊天/预设；模态配色继续用主题变量（ChatTint 强制不透明 + Body 色派生层级），并跟随 visualViewport 适配手机可见区域。无设置开关。

## 1.19.41 — 2026-12-21

### 手机键盘弹出时全局查找弹窗不再贴顶

- iOS 弹键盘时布局视口不缩、只有 `visualViewport` 变矮；原来的 fixed 遮罩 `inset:0` 还是整屏高，`align-items:center` 居中在整屏中心，于是可见部分看起来跑到顶部。
- 打开全局查找后把遮罩的 top/left/width/height 同步到 `window.visualViewport`，并监听它的 resize/scroll 与 window resize；键盘弹出/收起时实时重算，弹窗在键盘上方的可见区域里继续居中。
- 遮罩改 `box-sizing:border-box`，弹窗 `max-height` 改用 `100%`（不再依赖 `86vh`，因为 `vh` 不会跟着手机键盘缩）；无 `visualViewport` 的环境保留原 CSS 兜底。新增一条测试。

## 1.19.40 — 2026-12-21

### 全局查找弹窗改回纯主题配色：不再写死任何色值

- 1.19.39 的固定深色底（`#1e2327` 等）全部撤掉。现在底板用 `rgb(from var(--SmartThemeChatTintColor) r g b / 1)`：只取主题 tint 的 RGB、强制 alpha=1（有些主题把它的 alpha 设成 0，直接拿会透明），所以白天是浅色底、晚上是深色底；文字用 `--SmartThemeBodyColor`。
- 输入框 / 按钮 / 结果项用 `color-mix(in srgb, var(--SmartThemeBodyColor) 7~16%, 底板)` 做同主题的浅深层次；边框、悬停、命中高亮全部用 `--SmartThemeBorderColor` / `--SmartThemeQuoteColor` 等主题变量。遮罩只留 `backdrop-filter: blur()`，不再画黑色半透明层。
- 没有固定 hex / rgba 配色；配色随当前主题和昼夜切换。

## 1.19.39 — 2026-12-21

### 全局查找弹窗：实色底板 + 页面正中

- 弹窗底板不再用主题的 `--SmartThemeBlurTintColor`（当前 iOS 玻璃主题这个值是透明 / 半透明的，会透出底下的文字）。改为不透明深色底 `#1e2327`、亮色文字，并显式给搜索输入框、按钮、结果项配上实色背景与对比色，确保看得清。
- 遮罩 `align-items: center`，弹窗在页面正中（水平+垂直）；最大高度 86vh，结果多时仍可在内部滚动。

## 1.19.38 — 2026-12-21

### 迁来的功能默认关闭；酒馆助手同开时弹冲突确认；Logo / 渲染分组

- 默认值改关：预设安全 3 项、优化 4 项、ChatSquash/MacroNest、音频总开关（首次迁移也不再继承酒馆助手的 `enabled=true`；渠道的开关/音量模式保留）。云端已有数值一并重置为关。
- 新增 `shared/tavern-helper.js`：`isTavernHelperEnabled()` 看扩展实时状态。`setEnabled(true)` 时若酒馆助手仍启用，`confirm()` 提醒「会和酒馆助手冲突，可能重复保存 / 互相覆盖」，取消就不改任何设置。Beta 的开关由 setState 自动翻回 false；音频外层卡片也会把勾选框拉回真实状态；预设防误触锁头同走这个入口。
- 精简 9 个迁来功能的说明（只讲效果，不再写酒馆助手出处/对比）；代码里的内部注释和 changelog 不受影响。
- 显示优化分组：`酒馆 Logo 替换` 的组名改为 `Logo`（feature title 仍为「酒馆 Logo 替换」）；三个聊天渲染项 `长对话离屏跳过 / 窗口外图片不加载 / 只渲染最近 N 条消息` 单独归入新组 `渲染`（title 不变）。`displayGroup` 可覆盖由标题自动推组。

## 1.19.37 — 2026-12-21

### 修正分类：四个纯前端优化从「性能优化」页挪到「显示优化」页

- 「性能优化」页属于「小优化集（测试中）」，里面大多是后端源码补丁，容易让人以为只渲染最近 N 条 / 最大化上下文 / 世界书推荐设置 / 禁用不兼容选项也是后端功能。它们实际都是纯前端（`backend:false`），已移到「显示优化」自己的分组：
  - 聊天：只渲染最近 N 条消息 → 显示优化 → 聊天（因此显示优化分组变为 Logo 1 / 世界书 7 / 预设 11 / 正则 2 / 聊天 3，共 24 项）
  - 最大化上下文 / 世界书推荐全局设置 / 禁用不兼容选项 → 显示优化 → 预设
- 没有改功能逻辑；只是页面位置改对。性能优化页恢复只有启动加速补丁 / 保存设置压缩 / 设置跨会话复用。

## 1.19.36 — 2026-12-21

### 迁移后的新默认设置立即落盘

- `SPresetExtras` 与 `TavernAudio.init()` 后各补一次 `saveSettingsDebounced()`：`presetChatSquash/presetMacroNest` 默认值、从 `tavern_helper.audio` 克隆的 `misc_beautify.audio` 不再只存在内存里，刷新/卸载酒馆助手后仍是我们的配置。

## 1.19.35 — 2026-12-21

### 完整迁入酒馆助手「音频」+ ChatSquash / MacroNest

- **音频播放器**：新增设置卡片「BGM / 环境音播放器」（常用 / 聊天）。完整迁入 BGM / 环境音两个通道：开关、音量、静音、进度、播放/暂停、当前曲目、模式（单曲循环 / 列表循环 / 随机 / 播完停止）、播放列表增删改排序 / 批量导入；`/audioenable`、`/audioplay`、`/audioselect`、`/audioimport`、`/audiomode` 五条斜杠命令。新数据在 `extension_settings.misc_beautify.audio` 与 `chat_metadata.misc_beautify_audio`；旧 `tavern_helper.audio` / `tavern_helper.bgm|ambient` 首次读取时自动克隆迁移（不改旧数据）。顺手修了酒馆助手 `play=false` 被当 true 的旧 bug。
- **ChatSquash（聊天记录合并与后处理）**：新增开关「预设：聊天记录合并与后处理」，读当前预设的 `extensions.SPreset.ChatSquash`；覆盖合并角色/前后缀/分隔符/post script/stop string/re_split/条件标签等。关掉本项 = 完全绕过；小猫之神 3.75 的 1686 字后处理脚本已做逐字节对比，结果一致。没有照抄 v2 的 `eventSource.on` 劫持（ST 1.20.1 不需要）。
- **MacroNest（宏嵌套解析）**：新增开关「预设：宏嵌套解析」，只在当前预设 `MacroNest=true` 且本项开启时临时包装 `promptManager.preparePrompt`，保留结构化 content，关掉即恢复原函数。
- 这两项来自「预设内置正则 v2」的附带功能，只迁这两项（小猫之神 3.75 只用到它们）；`ToolBindings / MessageInjections / OutputPreprocessing` 等仍未迁、该预设也没开。

## 1.19.34 — 2026-12-21

### 全局查找：搜所有聊天记录（酒馆 1.20.1 /api/chats/search）

- 新增模态框 `GlobalChatSearch.js`：输入关键词（空格分词）→ `POST /api/chats/search {query, all:true, max:100}`；显示归属角色/群名、聊天文件名、命中摘录、消息数、最后时间。
- 入口：设置面板版本行新增放大镜按钮，或 `Ctrl+Shift+F`；Esc 关闭；输入自动防抖搜索并取消旧请求。
- 点结果：角色聊天走 `selectCharacterById → openCharacterChat`，群聊走 `group-chats.openGroupById → openGroupChat`；打开后在 `ctx.chat` 里找命中楼层，必要时用 `showMoreMessages` 补齐旧楼层，滚动到该楼并高亮 3 秒。若只命中文件名则提示「没有具体楼层」。
- 只查聊天正文 / 文件名，不查世界书 / 角色卡 / 预设；结果上限 100 条。没有改聊天内容。

## 1.19.33 — 2026-12-21

### 性能优化：把酒馆助手实际生效的四项优化迁进「性能优化」页

- **聊天：只渲染最近 N 条消息**：对应 `better_message_to_load`，把「要加载 # 条消息」变成「最多渲染 # 条消息」，新回复后自动移除旧楼层 DOM，删楼自动补回；数字仍用酒馆原生的聊天截断设置（当前 10），步长改为 1。
- **预设：最大化上下文长度**：对应 `maximize_preset_context_length`，启动 / 切换预设时把 `openai_max_context` 与解锁开关设为 2,000,000。
- **预设：世界书推荐全局设置**：对应 `force_recommended_worldbook_global_settings`，按酒馆助手的推荐值写世界书全局设置（深度 2 / 预算 100% / character_first / recursive 等）。
- **预设：禁用不兼容选项**：对应 `disable_incompatible_option`，按酒馆助手原逻辑设 6 个 `power_user` 兼容性选项。

没有搬 `better_character_update / export / deletion` 与 `save_preset_when_saving_preset_entries` 四个开关：4.12.3 源码里只有设置 schema / UI，没有实际实现。后两项优化（世界书推荐值、禁用不兼容选项）是写一次用户设置、关掉只停止以后覆盖，不回滚已写值。

## 1.19.32 — 2026-12-21

### 预设安全三件套融入小美化集（替换酒馆助手的三个预设脚本）

新增「显示优化 → 预设」三项（默认开，纯前端，不需要后端）：

- **预设：保存条目时同步保存预设**：点提示词条目弹窗的保存后，额外触发酒馆原生「更新当前预设」；解决上游 issue #1616 的「条目保存只是内存、切预设就丢」。不再依赖酒馆助手脚本去点保存按钮。
- **预设：防误触锁定**：点「导入预设」旁的锁头切换；锁住 `#openai_settings` 内的输入 / 下拉 / 文本域，只放过 `#stream_toggle`、`#openai_show_thoughts`、`#completion_prompt_manager`（提示词条目）与弹窗。只恢复自己锁过的字段（不把原生 disabled 强开），并用 MutationObserver 补锁后来渲染的输入；穿透了「预设界面折叠」后旧脚本只锁到一半的问题。
- **预设：内置正则随预设生效**：沿用酒馆 1.20.1 原生的预设脚本存储（`extensions.regex_scripts`）与允许名单；切到有预设正则的预设时自动 `allowPresetScripts` 并刷当前聊天。保留酒馆助手脚本的 预设→全局→角色 执行顺序：只重排 `SCRIPT_TYPES` 的属性顺序，不劫持 `Object.values`。关掉恢复默认顺序，不撤销已经放行的预设。

取舍：不加载酒馆助手 v2 的远程 CDN 注入脚本（290KB），不复制它的整包功能；不照抄「解锁全部字段」的做法。旧版三个酒馆助手脚本在同一批设置里停用（只是取消启用，不删脚本）。

## 1.19.31 — 2026-12-21

### 修复：预设分组数据被清空

- 根因在 `PresetGroups.decorate()`：当 `directPromptItems(list)` 暂时为空（切预设 / 页面刚开 / Prompt Manager 懒渲染）时，它仍把 `state.groups` 裁成空、把 `state.map` 全删，然后 `persist()` 把 `presetGroupsStore` 写成 `{groups:[],map:{}}`。所以只有预设分组丢了，世界书 / 正则分组正常。
- 现在 `items.length === 0` 时直接 return，不修剪也不 persist；等 prompt 列表渲染后由 MutationObserver 再调用 decorate。
- 已从云端备份 `settings_default-user_20261220-184938.json` 恢复当前预设「「自定义」起源」的 **12 组 / 158 条映射**；恢复前的 settings 另存到 `/root/stmd-backups/settings-before-preset-restore-20261221-0940.json`。

## 1.19.30 — 2026-12-21

### 人设头像的放大图不再被缩图接管（修 user 头像大图闪动的另一半）

- 酒馆点开 user 头像后会把原图（`User Avatars/...`）放进 `.zoomed_avatar`；我们的全局兜底扫描又把它换成 `avatar-thumb`，与酒馆的 izoomify 放大（在 src / data-izoomify-url 间切换）打架。
- `applyToImage` 现在直接跳过 `.zoomed_avatar` 内的图片，放大图保持酒馆原生的原图路径（角色卡头像本来就是这条路，所以正常）；列表小图仍走 768 缩图。

## 1.19.29 — 2026-12-21

### 修人设头像优化的容器选择器：之前覆盖不到 #user_avatar_block / #persona_management 的图

- `querySelectorAll(`${CONTAINERS} img`)` 的 CSS 选择器列表只把 `img` 套到了最后一个 `#user_avatar`；前三个容器实际没匹配到图片，人设缩图并没有应用到列表里。
- 改成每个容器都单独 `... img` 的 `AVATAR_IMGS`，并在 `refresh()` 里复用。配合 1.19.28 的 `?w=768&file=…` 参数顺序，人设缩图才真正生效且点开大图不闪。

## 1.19.28 — 2026-12-21

### 修复：点 user 头像的大图会剧烈闪动

- 根因：酒馆点击 `.mes .avatar` 放大时用 `src.substring(src.lastIndexOf('=') + 1)` 取人设文件名。1.19.17 把人设缩图地址写成 `?file=…&w=768` 后，它取到的是 `768`，判不出对应人设，放大图没有走到原图路径，触发异常缩放。
- 现在缩图 URL 改成 `?w=768&file=…`，把 `file` 留在最后一个查询参数；酒馆能正确认出人设并走回原来的大图逻辑。角色卡头像不受影响。

## 1.19.27 — 2026-12-21

### Logo 从后端回正时同步本地开关，徽章正确显示「已启用」

- 1.19.23 的 `toggleFromBody` 只把勾选框勾上，没有把本地 `logoPatches.enabled` 改回 true；徽章仍按旧值算成「可用」。
- 现在 `syncToggleFromBackend` + `toggleFromBody` 会把本地 enabled 一起回正并重新 setState 一次；后端已物化时 Logo 显示「已启用」。状态与复选框不再可能显示不同。

## 1.19.26 — 2026-12-21

### 已启用的功能徽章统一显示「已启用」

- `setState` 里只要状态是 ready、没有自定义 label（如补丁总开关的 已物化 / 已还原）且功能开关为开，徽章就从「可用」改成 **已启用**；关着 / 未启用时仍显示「可用」（表示这台机器有能力）。

## 1.19.25 — 2026-12-21

### iOS 专属修复里的「世界书：移动端防横向溢出」样式对齐补丁条目

- 不再在条目里显示「效果：…」那行（挪进 `?` 说明里），高度与上面的换壁纸补丁一致。
- 新增 `enabledStateLabel`：这一项的徽章显示「已启用 / 已关闭」（原来是「可用」），和补丁条目同款。

## 1.19.24 — 2026-12-21

### 位置调整：Logo 归显示优化，世界书移动端防溢出归 iOS 专属修复

- 「酒馆 Logo 替换」从内存优化移到 **显示优化**（显示优化里唯一需要后端的功能；页面 intro 同步注明）。
- 「世界书：移动端防横向溢出」(`wiMobileFit`) 从显示优化收进 **iOS 专属修复 → 逐项开关**；内存页顶层不再重复显示。它本来就是纯前端注入，这次只挪位置、不动逻辑。
- 显示优化分组变为：酒馆 Logo 替换 1、世界书 7、预设 3、正则 2、聊天 2（共 15）。

## 1.19.23 — 2026-12-21

### Logo 开关状态从后端实际状态回正

- 新增 `toggleFromBody`：Logo 这一项的勾选以 `/patches?group=logo` 三个补丁是否全部 applied 为准；即使本地设置没同步（例如从 API 开过），页面刷新后也不会出现「后端已替换、开关还是关」。

## 1.19.22 — 2026-12-21

### 新增「酒馆 Logo 替换」：上传图片 + 物化补丁

- 测试中 → 内存优化页底部新增「酒馆 Logo 替换」：上传自己的图（PNG/JPG/WebP，浏览器转 PNG，最长边 1024，保留透明），再打开上面的开关。
- 开关开启会物化 3 个文本补丁（登录页 / 欢迎页 / 启动画面），把 Logo 地址指向 `/img/stmd-logo.png`；关闭即还原回 `/img/logo.png`，上传的图保留，下次不用重传。
- 补丁默认关闭（`defaultEnabled:false`）；因为要能先上传图，新增 `alwaysMount`（关闭时也挂上传面板）。
- 面板显示当前 Logo 预览、是否自定义、图片大小；另有「恢复默认图」按钮。上传后要刷新页面/重新打开页面让浏览器取新图。

## 1.19.21 — 2026-12-21

### 逐项摘要：补上「未兼容 / 官方修复」计数

- `updateFoldSummary()` 会在子项探测回来时重写逐项摘要，它之前还是旧算法：25 个性能补丁超支持区间时又被写成 `x/27 已启用 · 未启用：<25 个补丁名>`。
- 现在与面板渲染同一套算法：排除官方修复和未兼容的补丁再算分母；显示 `25 项未兼容（酒馆 1.20.1 不在已审计区间）`，这些补丁不再出现在「未启用」清单里。

## 1.19.20 — 2026-12-21

### 补丁面板在探测数据变化后真正重画

- `setState` 之前只有「酒馆本体升级」会在 body 变化时重画面板；其它自定义面板（iOS 专属修复 / 本体性能补丁 / 去重 / 扩展清理）数据变了也只更新徽章和标题，面板内容停在旧状态。
- 现在自定义 `renderPanel` 的 body 变化会重画。这样开着总开关/应用一个补丁后，列表会立即从「已关闭」变成「已启用 / 未兼容」，不再看起来像应用没生效。
- 逐项操作的回执（「已更新 N 个文件」）会在重画后补回新的提示行，不会丢。

## 1.19.19 — 2026-12-21

### 补丁状态修正：版本不支持显示「未兼容」+ 开总开关后各补丁面板自动刷新

- 1.20.1 上 25 个本体性能补丁都超出 `supports`（最高 1.19.1）。后端 `/patches` 现在优先返回 `status: 'unsupported'`，不再因为总开关开着就显示已启用，也不再把不同的锚点状态显示成「冲突 / 已关闭」。
- 前端状态徽章新增「未兼容」（橙色）；这些补丁的「应用」按钮禁用、不进入「未启用」清单。
- 逐项摘要显示 `25 项未兼容（酒馆 1.20.1 不在已审计区间）`；行摘要显示 `25 项未兼容当前酒馆版本 1.20.1`。
- 开启/关闭物化总开关后，自动一起重探 iOS 专属修复 / 本体性能补丁两个面板；逐项应用或还原后也顺手重探总开关。之前只刷新总开关自己，面板会停在旧状态，看起来像「应用不了」。

## 1.19.18 — 2026-12-21

### 统一更新进度：只用升级脚本的 n/8，不再混 n/4

- 去掉了前端自造的 `更新进度 1/4 ~ 4/4`。之前和升级脚本写进度文件的 `升级第 n/8 步` 混着显示，同一次升级会一会儿 n/8 一会儿 n/4。
- 酒馆本体升级期间统一显示 `升级第 n/8 步：<脚本当前步骤>…已等 X 秒`；脚本还没回报步骤时显示不带数字的「正在更新并等待酒馆重启回来…已等 X 秒」。
- 「更新后端与前端」没有脚本进度文件，也只用不带编号的阶段文字（自动撤离 → 更新并等待重启 → 恢复辅助服务 → 完成）+ 已等秒数。

## 1.19.17 — 2026-12-21

### 人设头像优化：画质提升到与角色卡头像同档

- 缩图由 256px WebP q82 改为 **长边 768 · WebP q86**（保留透明），与角色卡展示图同档（长边 768 / q86）；单张约 10–80 KB。
- 1.19.1 的人设列表用的是酒馆自己的 `/thumbnail?type=persona`（96×144，高分屏发糊），之前我们只给它加懒加载、没换地址。现在从 URL 的 `file` 参数取出原图名，换成我们的 `/avatar-thumb?w=768`；取不到/转换失败仍回退到原图地址。
- 面板里的估算（原 7 KB/张）和说明文案同步更新为 768 长边 WebP q86。

## 1.19.16 — 2026-12-21

### 已还原 / 已关闭的徽章统一用灰色

- `interpret()` 现在可以给徽章指定 `tone`；补丁总开关关闭后的「已还原」徽章从绿色「可用」色调改为灰色（`data-tone="off"`）。「装了后端」取消勾选后的「已关闭」徽章同样是灰色。

## 1.19.15 — 2026-12-21

### 拆开两套开关：「后端装没装」与「物化总开关」

- 取消「这台机器装了『小优化集』后端扩展」勾选：只关闭前端对后端的探测/接管，一个后端请求都不发；后端和已经物化的源码保持原样、不会失效。各功能显示「已关闭」，版本条显示「已关闭」；重新勾选即可恢复。
- 关闭「补丁总开关（源码物化）」：只调 `/patches/mode` 把已经物化的酒馆源码全部还原原版（状态显示 **已还原**）；不再 park/封存后端，也不会把前端切成纯前端或不影响人设头像优化等独立后端功能。
- 开启仍走 `/patches/unpark` + rematerialize，成功后显示 **已物化**；确认文案同步改写。

## 1.19.14 — 2026-12-21

### 补丁总开关：关掉后状态显示「已还原」并澄清作用范围

- `补丁总开关（源码物化）` 关掉 / 升级前自动撤离后，状态标签显示 **已还原**（之前无论开、关都是「可用」）；已写进源码时显示 **已物化**。
- 说明文案写清：它只管会改酒馆源码的 iOS 修复 / 性能补丁。人设头像优化、角色卡去重、背景压缩等后端功能不改酒馆源码、各有自己的开关，不会跟着关，仍会显示「可用」。

## 1.19.13 — 2026-12-21

### iOS 专属修复：背景菜单看不见加入补丁 + 官方修复状态

- 新增 iOS 补丁「换壁纸：手机点 ⋮ 后菜单看不见」（`public/css/mobile-styles.css`）：补齐 `opacity:1; visibility:visible; transform:scale(1)`，审计区间 1.13.5–1.20.1。
- 「换壁纸：手机端菜单点不动」的支持区间延长到 1.20.1。
- 「角色卡替换 / 更新」补丁仍止于 1.19.1；1.20.0 起上游已修（PR #6250），面板显示「官方修复」，不再给应用 / 还原按钮，也不计入未启用清单。
- iOS 修复的顶部计数把「官方修复」也计入已修复，并单独注明「N 项官方修复」。

## 1.19.12 — 2026-12-21

### 更新 / 升级进度提示

- 「更新后端与前端」/「酒馆本体升级」过程显示步骤与已等秒数：`更新进度 1/4` 自动撤离 → `2/4` 等待更新并重启（每秒刷新已等 N 秒）→ `3/4` 恢复辅助服务 / 重新对账 → `4/4` 完成。
- 酒馆本体升级会读后端升级脚本写的进度文件：`升级第 N/8 步` —— 自动撤离 / 确认版本 / 抓取官方版本 / 检出目标版本 / 安装依赖 / 重新物化补丁 / 重启酒馆 / 升级流程完成。
- 进度请求超时 1.5 秒；重启空档接口断开时忽略进度、继续等待，不影响更新。

## 1.19.11 — 2026-12-21

### 修「补丁总开关」确认点否仍被关 + 更新前自动撤离

- 点补丁总开关、弹出关闭确认时选「否」：之前浏览器已经把勾翻过去，前端还继续把设置写成关闭、切到纯前端、把状态标成已封存（实际后端源码没动）。现在确认放在改任何设置之前，选「否 / 取消」只把勾翻回去，设置和模式一个都不改。
- 同样修了确认后动作失败（冲突 / 请求错误）时开关没翻回去的问题：失败会把开关和偏好恢复，并重新探测后端真实状态。
- 点「更新后端与前端」/「酒馆本体升级」时，自动先还原已物化的酒馆源码并停掉辅助服务（撤离）；更新完重启后再恢复辅助服务并按当前开关重新对账，不用先手动关补丁总开关。
- 修「酒馆本体升级」的等重启误报：升级脚本运行中旧进程仍会回 health 200，之前 3 秒就提示「重启完成」；现在核对 health 的 uptime，确实换成新进程才算重启完成。
- 补丁总开关的提示文案同步改成：点更新会自动还原；只有手动 git pull 才需要先关。

## 1.19.10 — 2026-12-21

### 修复「酒馆本体升级 → 重新检查」点了没反应

- 「酒馆本体升级」是自定义面板，之前只在挂载时画一次：点「重新检查」其实发出了 `GET /update/tavern`，但拿到新 tag 后不会重画，界面一直停在旧文字。现在版本 / 状态一变就重画，内容没变时不重画（保住下拉框已选的版本）。
- 点击时按钮显示「检查中…」、结果行给出「检查完成：官方最新 x.y.z」；查不到也会按后端说明显示原因。
- 配合后端 0.8.90 的 `tagsRefreshing`：官方 tag 缓存过期时后端先回旧值并后台刷新，前端每 1.5 秒自动再查（最多 12 次），查到新版本号后自动更新界面，不用反复手动点。
- 这也修好了升级重启完成后，面板里的当前版本号不跟着变的问题。

## 1.19.9 — 2026-12-20

### 提示统一左对齐

- 「正在翻看……」的临时提示和最终回复上方的常驻提示，统一改成左对齐。
- 之前临时提示用 flex 居中但宽度按内容收缩，常驻提示用 text-align:center，所以会出现刚出现靠左、重新打开页面又居中的情况；现在去掉了居中对齐。
- 文本默认就会沿书写方向左对齐；这里显式写 left 只是避免被主题样式改回去。

## 1.19.8 — 2026-12-20

### 澄清：「别纠结」只限工具选择

- 1.19.7 的提示词限定为「只在决定是否调用这个工具时」适用；明确不影响正文创作、角色扮演和正常思考。

## 1.19.7 — 2026-12-20

### 翻设备：工具提示增加「按剧情第一反应快速判断」

- 两个工具的系统提示和工具说明各补一句：按当前剧情第一反应判断是否调用，不要反复权衡或逐条分析工具说明。
- 只是提示词层面的引导，不能保证压住模型的推理时长；真正可控的是酒馆的思考强度设置和调用频率设置。

## 1.19.6 — 2026-12-20

### 微调：两楼中间的提示居中显示

- 给「正在翻看……」提示行补上整行宽度，避免被聊天区的弹性布局挤到左边。

## 1.19.5 — 2026-12-20

### 翻设备：提示回到两楼中间，不占系统楼层，也不进回复正文

- 撤销 1.19.4「把提示并进最终回复」的做法。提示现在显示在用户楼和最终回复之间的单独一行小字里，不在回复正文里，也不是系统消息楼层。
- 提示文字仍保存在最终回复的 extra 里（`.stmdToolHint`），刷新/回看历史时还在；中间思维链占位和 `Tool calls` 记录照旧删掉。
- 原因是之前把常驻提示做成了系统消息，主题下系统楼层样式会露出来；现在不再生成那个系统消息。

## 1.19.4 — 2026-12-20

### 翻设备：提示并回最终回复，不再单独占楼

- 「角色名正在翻看你的设备……」/「角色名正在翻看你和XX的聊天记录……」改为显示在最终回复正文顶部的一行小字（用酒馆的 messageFormatter 钩子，只影响显示，不改正文存档）。
- 中间思维链占位和 `Tool calls` 记录仍会删掉；不再留下独立的系统提示楼层。最终只剩一条角色回复。
- 「至少隔多少楼」的冷却标记跟着最终回复的 extra 保存（`stmdPhoneHint` / `stmdChatRecordHint`），判断逻辑不变。
- 旧版留下的独立提示楼不会自动并入（当前云酒馆那一条会手工迁移）。

## 1.19.3 — 2026-12-20

### 翻设备：内部两个功能加明显分区

- 「查看设备内容」和「查看聊天记录」各自放进带边框、标题和独立开关的小分区，一眼能看出是同一张卡片里的两个功能。

## 1.19.2 — 2026-12-20

### 翻设备：内部两个功能各有独立开关，说明精简

- 总开关打开后，「查看设备内容」和「查看聊天记录」各有一个独立的子开关，可以只开其一。
- 卡片说明只留用途、两个数值（0 = 不限制）和「每次调用多一次模型请求（共 2 次）」的提醒；去掉面向开发者的工具名与实现细节。

## 1.19.1 — 2026-12-20

### 合并：翻聊天记录收进「翻设备」同一张卡片

- 1.19.0 的「翻聊天记录」单独卡片并入「翻设备」卡片，标题统一叫「翻设备」；`聊天` 页签里不再有独立的聊天记录条目或开关。
- 一个总开关同时启用两个只读工具（`read_player_device_contents` 看设备内容、`read_user_chat_history` 看聊天记录）。卡片内部是两节：设备内容（不给看的角色名单、至少隔多少楼），翻聊天记录（单次最多条数、至少隔多少楼）。
- 两套频率设置仍然各自独立，单次内防重复（`tool_choice = "none"`）、常驻小提示、后台生成兼容都不变。原来 1.19.0 单独的 `stmd_chat_records.enabled` 不再使用。

## 1.19.0 — 2026-12-20

### 新功能：翻聊天记录 · 玩家与其他角色的记录

- `聊天` 页签新增卡片「翻聊天记录·玩家与其他角色的记录」，默认关闭。开启后注册只读工具 `read_user_chat_history`：按角色名找该角色最近更新的一段聊天，返回最新的 `count` 条 user / 角色消息（按时间从旧到新）；不返回系统消息、工具记录和聊天文件头。
- 工具说明和提示都限定：只有剧情里确实有合理机会/理由看到记录时才调用，不按关键词、也不强制。`count` 由模型按情景决定（例如紧急偷窥只看 1～2 条）。
- 卡片选项：单次最多条数（用户设的硬上限；0 = 不限制，由模型按 count 自己决定）；调用频率「至少隔多少楼允许一次」（0 = 不限制；数字只是最低间隔，不要求到点就调）。
- 沿用翻设备的「不给看的角色」名单。聊天记录调用轮沿用 1.18.6 的压实方式：中间思维链占位删除，`Tool calls` 记录改成常驻小提示「角色名正在翻看你和XX的聊天记录……」。
- 翻设备新增同样的「至少隔多少楼允许一次」设置（默认 0 = 不限制）。两工具的频率各自独立；单次内防重复（tool_choice=none）保持不变。
- 面板新增 API 提醒：调用一次工具通常是 2 次模型请求（先决定调用，再带结果写完整回复）；不调用仍 1 次。读取聊天本身是本机酒馆请求，不走模型 API。

## 1.18.6 — 2026-12-20

### 翻设备：保留「正在翻看你的设备……」提示

- 1.18.5 在最终回复到达后把「正在翻看……」也一起移除了。现在改成**常驻的小提示**：它是一条 `smallSysMes` 样式的小行（没有头像、没有名字栏），排在 user 和最终回复之间；刷新、看历史记录、导出后都还在。
- 中间那条「正文为空、只有思维链」的助手占位仍然删除；原来的 `Tool calls` 记录改写成这条提示，并去掉 `tool_invocations` / `reasoning`，以后不再当工具调用进入模型上下文。最终回复自己的思维链不动。
- 生成中途失败或停止，仍然恢复显示被藏起来的原楼层，不丢内容。

## 1.18.5 — 2026-12-20

### 翻设备：工具调用压成一行提示 + 一条回复

- 以前一次看设备会多出两条楼层：一个正文为空、只剩思维链的助手占位，加上一条系统层的 `Tool calls: 查看玩家随身设备` 记录，最后才是完整回复。
- 现在：调用后先隐藏这两条楼层，在聊天里显示一行居中的「角色名正在翻看你的设备……」；最终回复到达后删掉那两条中间楼层，只留下最终回复一条。最终回复自己的思维链保留；查看设备那一次的思维链丢弃。
- 工具调用前如果模型已经写了正文，就不折叠，保持原样（不丢字）。混了别的工具的轮次也不折叠。
- 只挂酒馆事件（`TOOL_CALLS_RENDERED` / `MESSAGE_RECEIVED` / `MESSAGE_UPDATED` / `GENERATION_ENDED`），不改核心。与「后台生成恢复」兼容：同页恢复把回复填进最后一条时会触发 `MESSAGE_UPDATED`，走同一套折叠；生成中失败/停止会恢复显示被藏的楼层。整页重载后内存里没有待折叠状态，残留楼层照原样显示，不丢内容。

## 1.18.4 — 2026-12-20

### 修复（翻设备）：第一次调用工具后卡住没反应

- 1.18.3 为防模型连调两次，在首次调用后把工具声明和引导提示一起撤掉。云酒馆日志显示，随后的续写请求里两者都没了，首段输出从几十秒变成 3 分多钟；其中一次被上游判 `upstream_first_output_timeout`（504）。
- 现在恢复：工具声明和引导提示始终保留。首次调用过之后，在请求组装完成的 `CHAT_COMPLETION_SETTINGS_READY` 事件里把 `tool_choice` 设为 `none` —— 模型看得到自己在工具循环里，但不能再调第二次；用户下一句开始后自动恢复 `auto`。
- 如果模型仍硬要再调一次，工具会返回一句「本轮已经读过…请直接继续写正文」，不再重复把名单塞一遍。
- 引导词补一句：上文已有工具结果时，直接按结果继续写正文，不要重复调用。

## 1.18.3 — 2026-12-20

### 翻设备：同一轮里不再重复提供工具

- 云酒馆实测里，一轮用户发言出现过两次 `read_player_device_contents` 调用：第一次调用 → 一条只有思考、没有正文的助手消息 → 第二次调用 → 正文。
- 原因是模型在工具结果回传后的续写请求里又决定调用了一次；1.19.1 的 Interleaved Thinking 默认关闭时，上一轮思考不会随工具调用回传，模型等于从头判断。扩展本身不会重复执行一次调用。
- 现在 `shouldRegister` 会检查“当前用户消息之后是否已调用过这个工具”：调用过之后，续写请求里不再给模型提供它，也就无法再调第二次。拿到结果后模型只能直接继续写正文。
- 提示词和工具说明也补了一句「每次回复调用一次就够，拿到结果后直接继续写，不要重复调用」。
- 只是同一轮内的限制；用户下一句话开始后会重新提供工具，隐藏名单与设置不变。

## 1.18.2 — 2026-12-20

### 改叫「翻设备 · 玩家设备内容」：不再局限于手机通讯录

- 概念从「手机通讯录 / 联系人」扩展为「玩家随身设备里的内容」：返回的条目可能是联系人、应用、助手、模拟器、工具、资料等，不再预设都是联系人，也不写死是手机。
- 工具改名为 `read_player_device_contents`，返回 `{ count, items }`（原 `contacts`）；显示名改为「查看玩家随身设备」。提示词允许角色按世界观称手机 / 终端 / 通讯器 / 随身设备，并要求不要一律说成联系人。
- 卡片标题改为「翻设备·玩家设备内容」；搜索词覆盖 设备 / 手机 / 终端 / 通讯器 / 通讯录 / 联系人 / 应用 / 助手 / 模拟器 / 工具。「不给看的角色」名单不变。
- 旧工具 `read_player_phone_contacts` 不再注册；设置键仍用 `stmd_phone_contacts`，已有的开关和隐藏名单照旧生效。

## 1.18.1 — 2026-12-20

### 查手机：加了「不给看的角色」列表

- 展开「查手机·玩家角色通讯录」卡片后，能看到当前角色库的列表：可按名字搜索、勾选不给看的角色（打勾 = 不出现），并显示「已隐藏 X / 共 Y 个」。
- 工具返回联系人时按角色卡头像过滤；打勾的角色不会出现在 `read_player_phone_contacts` 的 `contacts` 里。
- 名单存在 `extension_settings.stmd_phone_contacts.hiddenAvatars`（按头像文件名，改名不影响）；关掉再开也保留。新导入 / 删除角色后点列表右上角刷新，或收起再展开卡片重读。
- 列表本身只在打开设置面板时生成，不占常规聊天请求的 token；工具返回里也不会带隐藏角色名。

## 1.18.0 — 2026-12-20

### 新功能：查手机 · 玩家角色通讯录

- 在「小美化集 → 聊天」新增开关「查手机·玩家角色通讯录」，默认关闭。
- 开启后注册只读工具 `read_player_phone_contacts`：把玩家角色卡库里的角色名作为「手机通讯录联系人」交给模型；只返回名字（`count` + `contacts`），不含设定、头像或聊天内容。
- system 里加一条引导：当角色在剧情里想看玩家手机、想知道手机里都有谁、想了解玩家联系人/社交圈时调用；把返回的名字当作手机里看到的内容继续演。模型没有这种意图时不要调用。
- 需要 Chat Completion 模型支持工具调用，并在 AI Response Configuration 打开 Enable function calling；续写、扮演、后台静默提示不能触发工具。提示只在模型支持工具调用时才会进入 prompt。
- 关掉开关：注销工具、移除提示、解绑切聊天事件；等于没装这段功能。
- 切聊天 / 开新聊天时酒馆会清空 extension_prompts，已监听 CHAT_CHANGED 重新挂提示。

## 1.17.259 — 2026-12-20

### 修复：文件夹闭合时点「删除聊天 → 选择要删除的聊天」不展开

- 文件夹的聊天行是懒加载的：合着时没有勾选行，以前进入选择模式后还得自己手动展开。
- 现在从「选择要删除的聊天」进入时，如果文件夹还合着，会先自动展开（复用标题的展开逻辑、加载这一页聊天并挂上勾选框）；已经展开的文件夹保持不动。

## 1.17.258 — 2026-12-20

### 折叠框太不显眼：加了整条可见的横条

- 「运行环境与升级」和「显示优化」四组折叠的标题，从只有一个小三角 + 文字，改成整条带底色 / 细边框 / 圆角的横条（hover 会加深一点），一眼看得出能点。
- 仍然是 currentColor 的透明度混色，不新增固定颜色；显示优化的组名和右侧项数保持原样。

## 1.17.257 — 2026-12-20

### 小优化集：收起不常用的维护区；显示优化按面板分组折叠

- 「运行环境 → 兼容性提醒 → 后端已安装（卸载）→ 开发工具 → 补丁总开关 → 酒馆本体升级 → 怎么装后端」收进一个「运行环境与升级」折叠；已装后端的默认收起，纯前端首次设置时默认展开。
- 「显示优化」的 15 个开关按被优化的面板分成 4 组折叠：世界书 8 项、预设 3 项、正则 2 项、聊天 2 项；每组标题右侧显示项数，默认收起，点开看原来的开关与说明。

## 1.17.256 — 2026-12-20

### 更新完成的提示：不再报“更新 0 个文件”，按实际结果说清怎么生效

- 没有补丁文件需要改写时，只说「更新完成，刷新页面即可生效」。
- 有补丁文件被更新时，中间加「更新了 X 个补丁文件」；如果其中有 `src/**` 服务端补丁，就说明需要重启酒馆后再刷新，前端补丁仍是刷新页面即可。
- 不再用「补丁对账通过：更新 0 个文件」这种容易被误读成“没更新”的文案。

## 1.17.255 — 2026-12-20

### 修复：手机上更新弹框跑到屏幕上方，看不全内容

- 酒馆移动端把 `body` 设成 fixed、`html` 带 transform/perspective；更新弹框的遮罩只写 `inset: 0` 时，固定的包含块只有约 36px 高，弹框纵向居中后顶部落到屏幕外。
- 给遮罩明确的 `100vh` / `100dvh` 高度（`bottom:auto`）。390×844 的手机视口中，弹框由 top=-210 变成 top≈194，标题到按钮完整在屏幕里。
- 桌面端排版不变。

## 1.17.254 — 2026-12-20

### 扩展体积清理默认折叠：只显示「N 个扩展」，点开才看到列表与清理选项

- 「扩展体积清理」的列表、清理动作和「清理所选…」按钮收进折叠区；默认折叠时，工具栏右侧只显示「▸ N 个扩展」。
- 点「N 个扩展」展开：恢复原来的列表、每个扩展点开后的体积详情、清理动作与按钮；再点一次收起。
- 折叠时点「全部扫描」「全选」「反选」或排序会自动展开，避免操作落在看不见的列表上。

## 1.17.253 — 2026-12-20

### 更新弹框显示「新版本更新内容」

- 点「更新」后弹出的说明里，除了版本号和更新步骤，现在会列出前后端各自新版本的更新内容（CHANGELOG 中比本机新的条目）：小标题、项目符号、行内代码都做了排版。
- 更新内容来自 `0.8.89` 的 `/update/check`：后端 `changes`、前端 `frontends[].changes`。旧版后端没这些字段时，弹框退回原来的说明。
- 参考「酒馆助手」的更新提示：提示条 → 点「更新」→ 弹出版本说明，而不是只给一句「要更新了」。

## 1.17.252 — 2026-12-20

### 更新入口：版本号放标题右上角，有新版本才显示横条，点开是更新说明

- 「这台机器装了『小优化集』后端扩展」标题右上角改为显示当前版本：`前端 1.17.252 · 后端 0.8.88`（纯前端时只显示前端版本）。
- 原来搬进这一块的「更新后端与前端」整行拿掉了。现在只有前端或后端任一有新版本时，标题下方才出现「检测到新版本」横条；右边是新版更新按钮（小图标 + 更新）。没更新就不显示横条。
- 点「更新」弹页面内更新说明：列出前端/后端的版本变化，并显示原有更新流程说明；有「取消」和「更新」两个按钮。点「更新」后沿用原来的更新、重启、补丁对账流程。
- 更新中 / 重启时在原位置显示进度和刷新按钮；等酒馆重启回来后点「刷新页面」。
- 前端与后端的更新检查：后端 `/update/check` 新增报告前端 git 安装的版本与是否有更新（配套 stmd-server 0.8.88）。

## 1.17.251 — 2026-12-20

### 调整（「更新后端与前端」并进「这台机器装了『小优化集』后端扩展」里面）

- 原来单独占一条顶部固定行的「更新后端与前端」，现在放到「这台机器装了『小优化集』后端扩展」这一块的下面：它自己的开关、`?` 说明、更新状态、检查更新 / 立即更新按钮都原样保留。
- 只有勾了后端模式（后端已安装）才显示这块；纯前端模式保持原样，不在「没装后端」的地方摆一个不能用的更新入口。
- 更新流程、开关和按钮的绑定都没改；只是看的位置并到了一起。

## 1.17.250 — 2026-12-20

### 调整（Apple 专研渲染器关闭后的标题条：保留形状，熄灭重点色和光，显示「未启用」）

- 关闭 Apple 专研渲染器时，标题条不再退回默认的无样式灰条：保留 12px 圆角、毛玻璃底、内描边与中性阴影；去掉重点色渐变、底部光带和状态点的光晕。
- 标题行右侧常显状态标签：开启显示「运行中」，关闭显示「未启用」；关闭状态同样隐藏箭头，整条标题仍可点开。
- 玻璃底和中性描边改成开启 / 关闭共用；开启时的重点色仍完全沿用 `--stmd-accent`（以及它混出的 `--stmd-render-accent`），没有写死颜色。

## 1.17.249 — 2026-12-20

### 修复（正则美化把 `<pre>` 包进容器时，同一条回复只有部分前端卡能渲染）

- 流式切分只认 `.mes_text` 的直接子节点 `<pre>`；正则美化可能把一部分 `<pre>` 包进 `<div>` 等容器，导致同一回复里直接子的卡能渲染、嵌套的卡继续显示成代码块，且旧流式视图还会挡住后续正常扫描。
- 现在流式扫描发现嵌套的前端 `<pre>` 就释放该楼的流式视图，生成结束后由深层 `.mes_text pre` 扫描把所有卡统一渲染。普通（直接子 `<pre>`）消息的流式路径不变。
- 若生成结束后正则才重排 DOM：正常扫描遇到「已有流式宿主 + 发现嵌套前端 `<pre>`」也会丢掉宿主并就地深层渲染。

## 1.17.242 — 2026-12-20

- 说明文本不再用「同酒馆助手」「和全局字体替换一样」这类需要先知道别的功能/插件的比较；「宽松识别」标签和说明改为只写识别范围本身。

## 1.17.241 — 2026-12-20

- 精简「宽松识别」下方的说明：只保留默认范围、打开后额外认的三个片段和「同酒馆助手」。

## 1.17.240 — 2026-12-20

### 修复（渲染深度把系统消息也算进最近 N 楼，生图工具调用时 HTML 卡被挤出窗口）

- 「渲染深度」改成只数非系统消息（`is_system` 的 Tool calls 记录、隐藏的生图消息不占名额），与酒馆助手 `depth_ignore_hidden` 同一口径；0 仍为全部楼层。
- 深度门槛在每次扫描时按当前 `chat` 重算：从末尾往前取第 depth 条非系统消息的 `mesid` 作为最小可渲染编号。

## 1.17.239 — 2026-12-19

### 优化（Apple 渲染器切会话：不再每次整个 destroy+init，改学酒馆助手的全量重算 + 按消息重算）

- 1.17.238 用「每个 CHAT_CHANGED / CHAT_LOADED / CHAT_CREATED 都 destroy+init」来保证新会话恢复，
  能修好但太重：每次切会话重新绑所有事件、观察器、平台/高亮，还会重复跑接管检查。
- 现在照酒馆助手的做法分三种入口：
  - `CHAT_LOADED`（酒馆把当前聊天加载并画完的可靠信号，也是酒馆助手 `rerenderAll` 用的）：只重建**渲染状态**
    （流式复位、卸下已挂 iframe、清记录和挂载队列、还原旧包裹、重接 IO/DOM 观察器 → 从当前 DOM 全量扫描），
    不拆事件监听、不重绑平台与 hljs；
  - `CHAT_CHANGED` 轻复位 + 扫一次，`CHAT_CREATED` 扫一次，不再全量重建；
  - 普通消息事件仍只扫那条消息；DOM 观察器兜底也改成收集发生变动的 `mesid`，只 `requestScan(messageId)`，
    找不到 mesid 才全量扫。另外会检查 `#chat` 节点是否被换掉并重接 observer。
- `MESSAGE_DELETED` 改成全量扫描（删除楼层后，渲染深度的起点会变，和酒馆助手一样需要重新核对）。
- 本地 WebKit 实测：选聊天、DOM 无事件插入消息、同 mesid 替换消息、开新会话都正常渲染；
  全程 `init` / `destroy` 调用数保持 0（没有再把开关整套重开）。`npm run typecheck` / `npm run build` / `npm test`（145 项）通过。

## 1.17.238 — 2026-12-19

### 修复（每次开新会话都要把 Apple 渲染器关一下再开才渲染）

- 用户确认：开新会话后代码块保持原文；手动把 Apple 渲染器关闭再开就恢复。手动开关走的是
  `destroy() → init()`（完整重建）；原来的 `CHAT_CHANGED` 只做局部复位 + 扫一次。
- 现在切聊天/新会话/聊天加载完成（`CHAT_CHANGED` / `CHAT_LOADED` / `CHAT_CREATED`）都会自动走同一套
  `destroy() → init()`：旧的 DOM 观察器、记录、事件绑定、扫描队列全部重建，`init()` 会立即扫一次、
  1.2 秒后再扫一次，并重新绑定当前 `#chat`。同一轮切换的几个事件用 60ms 合并，避免重复重建闪烁。
- 本地沙箱新会话未复现该漏扫，但选择会话后会确认：事件 → 自动 destroy/init → 新会话第一张 HTML 卡正常渲染
  （`.stmd-render`=1、iframe=1）。`npm run typecheck` / `npm run build` / `npm test`（145 项）全部通过。

## 1.17.237 — 2026-12-19

### 修复（宽松识别范围过宽，把下拉框等小片段也塞进 iframe → 改为酒馆助手同款判定）

- 1.17.236 的宽松识别放得太宽：常见 HTML 标签开头（`<details>`、`<select>`、`<style>` 等）、
  含 `<script>`、纯网址、`language-html` 都会当卡，结果正常的小下拉框被塞进 iframe，显示成很小的滑动窗口。
- 核对酒馆助手源码 `src/util/is_frontend.ts` 的 `isFrontend()`：
  `['html>', '<head>', '<body'].some(tag => content.includes(tag))`。
  1.17.237 的宽松识别只额外认这三个子串（大小写敏感，与酒馆助手一致）：含 `html>`、`<head>`、`<body` 的代码块才当卡；
  不再按 `<div>`/`<details>`/`<style>` 开头、`<script>`、纯网址或代码语言 class 扩大范围。严格模式不变。
  参考：https://github.com/N0VI028/JS-Slash-Runner/blob/7f657ac654a077bbbc5e171a3e0e70589e244f0e/src/util/is_frontend.ts
- 测试：新增/调整宽松判定（`html>`、`<head>`、`<body` 认；`<div>`、`<details>`、`<style>`、`<script>`、纯网址、大写 `<HEAD>` 不认），
  `npm run typecheck` / `npm run build` / `npm test`（145 项）通过。

## 1.17.236 — 2026-12-19

### 新增（Apple 专研渲染器：宽松识别开关，兼容其他渲染器会显示的代码块）

- 用户反馈：插件的 HTML 代码块本身正确，其他渲染器能显示，但 Apple 渲染器不认——因为默认只认 `<body>` 或完整的
  `<html>…</html>`。现在在 Apple 渲染器设置里新增「宽松识别（兼容其他渲染器）」开关，**默认关闭**，严格模式不变。
- 打开后，这些代码块也会当前端卡（正常扫描 + 流式切段 + 跳过代码高亮都同步生效）：
  含 `<!doctype html` / `<html` / `<script` / `<!-- xb-src: -->`；
  以常见 HTML 标签开头（`<div>`、`<style>`、`<svg>`、`<canvas>`、`<table>`、`<p>`、`<h1>`…）；
  整段只有 http(s) 网址；或代码语言是 html/htm/svg/xml。
  普通 JS/Python 代码仍不渲染；但教程里含 `<script>` 的示例、纯网址代码块在宽松模式下也可能被当卡——
  这就是兼容其他渲染器的代价，不需要时关掉开关。
- 开关保存在 Apple 渲染器设置里；切换时会 destroy/init 重新判断当前聊天里的所有消息。本地 WebKit 测试：
  两段 `<div>` 片段（没有 body/html）严格模式 0 张卡、`.stmd-render`=0；打开宽松识别后 `.stmd-render`=2、iframe=2。
  新增宽松识别测试 2 组，`npm run typecheck` / `npm run build` / `npm test`（145 项）全部通过。

## 1.17.235 — 2026-12-19

### 修复（Apple 渲染器冷启动/重启后不接管代码块；小白X默认值识别）

- 主因（其他渲染器都关着也会发生）：酒馆/插件拼提示词时的预演会发 `GENERATION_STARTED`，第三个参数
  `dryRun=true`，随后**没有** `GENERATION_ENDED`。之前一律当真实生成，把 `rt.isGenerating` 钉在 true；
  冷启动打开聊天后，最后一条消息的 HTML 卡会被 `renderPre()` 的「生成中最后一条交给流式处理」分支跳过，
  所以非流式插件吐出的正文一直显示原始代码块。手点「检测并接管」会先 destroy（复位生成态）再 init，所以当场好。
- 修复：`GENERATION_STARTED` 忽略 `dryRun === true`；收到 `CHARACTER_MESSAGE_RENDERED` /
  `USER_MESSAGE_RENDERED` 时若还卡在「生成中」但从未收到任何流式 token，就复位生成态再扫描；
  另加 `#chat` 的 MutationObserver 兜底：插件直接写 `.mes_text` 而不发酒馆标准事件时，220ms 后补扫一次。
- 本地沙箱复现：重载页面后打开带两张 `body/html` 前端卡的聊天，曾捕获到 `dryRun:true` 的
  `GENERATION_STARTED`（`generating=true`）；修复后 `generating=false`、`.stmd-render`=2、iframe=2；
  再直接向 `#chat` 追加一张不经事件的卡，1 秒内也被自动包成 `.stmd-render`（3 张）。

- 原因：小白X 的 `renderEnabled` 默认是「开」（源码判断 `!== false`，设置里没有这个键时也算开）；
  旧版接管逻辑只认 `=== true`，所以当小白X的旧设置里没保存这个键时，被误判为关闭——既不关它、也不记 `tookOver`，
  下次重启小白X先渲染，我们的 Apple 渲染器就接不到卡；手点「检测并接管」时重新初始化一次才抢到。
- 修复：`listActiveRenderers()` 对小白X按它的真实默认判断（总开关 `enabled !== false` 且 `renderEnabled !== false`），
  并补 DOM 证据 `iframe.xiaobaix-iframe` / `.xiaobaix-iframe-wrapper`；接管时优先点小白X自己的
  `#xiaobaix_render_enabled` 开关，让它的 `cleanupRenderer()` 立刻清掉已渲染的网页。
- Apple 渲染器启动时的自动补接管不再只认以前记下的 `tookOver`：只要本渲染器已开启且检测到别的渲染器在工作，就补关并合并
  `tookOver`；初始化当下没看到、或对方晚加载，会在 1 秒 / 3 秒后再补查。
- 本地沙箱模拟（小白X设置只有 `{enabled:true}`、没有 renderEnabled；我们的渲染器 enabled=true、tookOver=[]）：
  重载后 `tookOver` 自动出现 `{id:'lwb',prev:true}`，`LittleWhiteBox.renderEnabled=false`；再次重载保持；
  重新把它设为 true 并重载，会自动再接管。typecheck / build / 143 项测试通过。

## 1.17.234 — 2026-12-19

### 新增（显示优化：聊天窗口外的图片不加载，实验开关）

- 在「小美化集 → 显示优化」新增「聊天：窗口外的图片不加载」，和「聊天：长对话离屏跳过」并列，默认关闭。
  只处理当前聊天消息里的图片（`.mes_text` / `.mes_reasoning` / `.mes_img`），不碰头像、背景、图标。
- 做法：用 IntersectionObserver 盯住每张消息图片。滚出聊天视口时把原 `src/srcset` 暂存到 WeakMap，
  换成 1x1 占位图，并用**卸载前的显示宽高**占住位置；滚回可视区域再恢复原地址。
  开启瞬间会立即卸掉窗口外已加载的图；关掉开关会断开观察并恢复所有原属性。
  不改聊天记录、图片文件、消息顺序，也不删缓存。`content-visibility` 只跳过布局绘制，这里不能替代它。
- 极限测试（本地 ST 1.19.1 沙箱）：72 条消息、36 张 1600×2000 大图（约 460MB 解码像素）。
  WebKit 下开启前已加载 36 张，开启后只有 2 张；滚到顶部只加载 1/2 号图、中部 19/20 号、底部 35/36 号；
  聊天总高度、滚动位置保持稳定（21441px），关掉开关 36 张全部恢复。
  重开页面且开关保留时，进入聊天只加载可见的 35/36 两张。
  **注意**：Windows 上的 WebKit 模拟没有测到进程内存明显下降（桌面 WebKit 内存统计不可靠），
  Chrome/Edge 也同样只是减少加载图片数量；真实 iPhone 的「是否少刷新、是否顺滑」还要在手机上验证。
  如果手机仍卡，下一步是「缩略图 + 点击看原图」或限制一次渲染的楼层数。

## 1.17.233 — 2026-12-19

### 修复（Apple 专研渲染器「运行中」指示灯的光晕不跟随取色）

- 「运行中」角标的灯点本身已经用 `--stmd-render-rim`（来自壁纸 / 主题重点色 `--stmd-accent`）自动取色，
  但外圈光晕还写死成粉红 `rgba(255,143,138,.8)`，换壁纸或主题后灯点和光晕颜色对不上。
  现在光晕改用 `color-mix(in srgb, var(--stmd-render-rim) 80%, transparent)`，与灯点同源；取不到重点色时仍退回主题强调色。

## 1.17.232 — 2026-12-18

### 修复（0.8.78 聊天增量保存让「后台生成恢复」的保存确认失灵）

- ResumeGen.js 的 CHAT_SAVE_RE 只认 /api/chats/save 与 /api/chats/group/save；聊天增量保存把普通保存改走
  /api/chats/append 后，恢复流程的保存成功响应观察不到 → toast 显示「保存失败，稍后自动重试」。
- 现在正则也认 /api/chats/append（同样要 res.ok 才算成功）。实测/逻辑：恢复合并后第一次 saveChat 走 append 即可被观察到并 confirm。

## 1.17.231 — 2026-12-18

### 修复（「设置跨会话复用」不可用时的误导文案）

- 「不可用」不一定代表后端挂了：iOS App 的 WKWebView 默认不提供 Service Worker。现在 SettingsPersist 的 interpret 会返回
  自定义 label：没有 Service Worker 时显示「此环境不支持」，不是安全上下文时显示「需 HTTPS」，并把原因写成 
  「不是后端问题：…」；说明文字也补了 iOS App 的限制。
- 新增机制：feature 的 interpret 可返回 label 覆盖默认的 STATE_TEXT 文案（modules/Beta.js setState）。

## 1.17.230 — 2026-12-18

### 文案（性能优化页：「启动加速」改名「本体性能补丁」）

- 后端 0.8.73 新增 `wi-token-budget`（世界书预算逐条计 token）。这组补丁已经不只管启动，
  把「性能优化」页里这组的标题从「启动加速」改成「本体性能补丁」，说明改成覆盖设置、世界书预算等运行时优化。
- 说明里写清开关语义：每项的「应用 / 还原」就是单独开关；还原 = 从酒馆源码里拿掉这段改动，
  再按当前开关全量物化（同一文件上的其它补丁保留）——关掉就等于这段代码没打过。
- 补丁列表由后端 `/api/plugins/tavern-tools/patches?group=perf` 动态下发：后端装上新补丁后，
  前端自动多出一行带「应用 / 还原」的开关，不需要改扩展代码。

## 1.17.229 — 2026-12-18

### 样式（滚动条按钮：去掉毛玻璃，底色跟随主题体色）

- 试过 `backdrop-filter` 和毛玻璃纹理图：Safari 18.4+ 里祖先抽屉自带 backdrop-filter → 子元素 blur 失效
  （WebKit Bug 290817 判 INVALID=正确行为），静态图片又不能真把底下的字糊掉，所以不折腾了：
  按钮底 = 主题体色 15% 半透明（hover 24%），字色 inherit 主题、边框 24% / 55% 都不变。
- 删掉 `assets/sb-frost.png`（不再使用的纹理图）。

## 1.17.228 — 2026-12-18

### 样式（滚动条按钮毛玻璃加重）

- `.stmd-sb-btn` 的 `backdrop-filter` 从 `blur(8px)` 调到 **`blur(14px)`**（`-webkit-` 同步），
  让按钮下面滚过的正文模糊到看不清；底色仍主题体色 7%、圆角 999px。

## 1.17.227 — 2026-12-18

### 样式（滚动条「应用 / 清除样式」按钮加轻毛玻璃）

- `.stmd-sb-btn` 加 `backdrop-filter: blur(8px)`（+ `-webkit-` 前缀），底色仍跟随主题体色 7%；
  按钮下滚过的正文被轻模糊掉、不再透字。不支持 backdrop-filter 的浏览器退回原来的半透明底。

## 1.17.226 — 2026-12-18

### 修复（滚动条「应用 / 清除样式」那一行不再吸底悬浮）

- 原因：1.17.141 把设置改成单页卡片流后，`.stmd-card { overflow: hidden }` 让卡片自己变成了滚动容器，
  卡片里 `.stmd-sb-actions { position: sticky; bottom: 0 }` 的吸底就失效了（以前放在 inline-drawer 里没有这层祖父）。
- 改：`.stmd-card` 的 `overflow` 改成 `clip`（保留圆角裁剪，但不建立滚动容器；不认 clip 的旧浏览器退回 `hidden`）。
- 沙盒（390×844）实测：外观 → 滚动条展开，scrollTop=0 时按钮行底边贴在滚动区底部（828 vs 834），
  往下滚到原位后回到行内正常滚动。

## 1.17.225 — 2026-12-18

### 修复（壁纸取色：Safari 过渡期读到旧图 → 不自动更新）+ 样式（滚动条「应用 / 清除样式」按钮）

- 补 1.17.224：`#bg1` 有 `transition: background-image`（`--animation-duration-3x` = 375ms）。
  Chrome 过渡期间 `getComputedStyle` 返回 `cross-fade(旧, 新)`，取最后一个 url 能读到新图；
  **iOS Safari 过渡期间返回的还是旧图** → 80ms 后那次 `checkWallpaper` 看到「没变」直接 return，
  之后就没有任何触发了。以前有 4 秒轮询时过渡结束自然会被补上，1.17.222 之前去掉轮询后才暴露。
  现在给 `#bg1` 等元素加 `transitionend` 监听 + 800ms 后二次检查（1.17.224 的 settings_updated /
  visibilitychange / 15s 兜底 / 失败重试保留）。
- 滚动条「应用 / 清除样式」：之前用的 `.menu_button` 被主题压成透明——
  主题对抽屉 `.menu_button` 的 `background: transparent; border: none` 里 `:is()` 带了 `#extensionsMenu`，
  优先级高过我们的 id 规则。现改为 `.stmd-sb-btn`，和人设分支的「建立分支 / 成为分支」同一套主题色药丸：
  边框 = 主题体色 24%，底 = 体色 7%，hover 55% / 12%，圆角 999px，字色继承主题（不再固定颜色）。

## 1.17.224 — 2026-12-18

### 修复（换壁纸后「壁纸取色」不自动更新）

- 线上现象（12-18 08:36 云上数据）：`background` 已切到 `金色.jpg`，但 `stmd_theme_color.imageUrl`
  还停在 `山水.webp`（updatedAt 是换壁纸之前）→ 颜色一直是旧壁纸的灰。
- 加固（modules/ThemeColor.js）：
  - 触发源补全：除 `#bg1/#bg_custom/.bg` 的 style 观察与 `force_set_background` / `chat_id_changed` 外，
    新增 `SETTINGS_UPDATED`（`/bg` → saveSettings 成功后必发）、`visibilitychange` 回前台、以及
    可见时每 15 秒一次的轻量兜底检查（只读一次 computed background-image，不发请求）；
  - 判断基准改成「上次成功取色的 settings.imageUrl」：失败时 imageUrl 不变，下一次检查还会再试；
    取色失败后同一张图 60 秒冷却，避免反复解码；
  - 同源壁纸不再设 `img.crossOrigin='anonymous'`：iOS Safari 上带 crossOrigin 的图片命中缓存 304 时
    canvas 可能被判 tainted（getImageData 抛 SecurityError，表现就是永远沿用旧色）；跨域才设。
- 沙盒验证：`/bg` 换两张壁纸、以及昼夜模式切换壁纸，`--stmd-wall-dominant` / `window.STModelDisplay.theme`
  / settings 三处都跟着变；142 项单测、typecheck、build 通过。

## 1.17.223 — 2026-12-17

### 新增（外观 → 昼夜模式：页面底色）

- 场景：有些插件会把页面元素下推 / 撑高，露出来的 html 画布是浏览器默认的纯黑或纯白，跟主题很不协调。
  昼夜模式里新增一条「页面底色（露出的网页底色）」：
  - 颜色来源二选一：`使用页面主色` 或 `自定义颜色`（取色器）；
  - 「页面主色」的取值顺序：壁纸取色的主色（`--stmd-wall-dominant`）→ 重点色（`--stmd-accent`）→
    酒馆主题的 `--SmartThemeBlurTintColor` 兜底；
  - 实现：独立的 `<style>` 给 `html` 设 `background-color: var(--stmd-page-bg) !important`；不改 `body`
    的毛玻璃 tint、不改主题 CSS；关掉开关 / 关掉昼夜模式总开关 / 没取到色时整块移除恢复原样；
  - 监听 `stmd:theme-color`：换壁纸后主色模式会自动跟着更新；
  - 需要「昼夜模式」总开关开着（壁纸 / 主题动作可以不选），面板里写明了提示。
- 新增 2 条单测（页面底色的设置归一化、主色→重点色→tint 的兜底顺序），142 项通过。
- 沙盒实测：勾选后 html 底色生效（自定义 `#123456` → `rgb(18,52,86)`；主色模式取到 `#7fb3a3`），
  关闭后 style 被移除、html 恢复透明；面板 UI 正常渲染与绑定，无 console error。
- 文档：新增 `docs/MODULES.md` 模块地图（61 个模块文件各做什么 + 加载路径约束）；README 目录结构、
  版本号、昼夜模式说明同步更新。纯文档，不改代码。

## 1.17.222 — 2026-12-17

### 性能（设置保存：修好被 ST 自带 gzip 绕过的去重 + 在飞合并）

- 调查（云上 4 天 telemetry + nginx access.log + 服务器实测）：
  - `/api/settings/save` 是最大的慢请求：4 天 456 次 ≥1.5s，中位 2.0s、p90 4.2s、最大 29s；
  - 线上 `config.yaml` 的 `performance.requestCompression.enabled=true`，酒馆自己会在 `saveSettings` 里
    把 1.4MB 的紧凑 JSON gzip 成约 470KB 的 `Uint8Array` 再交给 fetch；
  - 我们的「保存去重」只认 `typeof body === 'string'` → **ST 压缩一开，保存去重整个失效**；
  - 服务器端实测（2 核小机）：读 26ms + parse 18ms + stringify(pretty) 28ms + 写 7ms、gzip 55ms，
    **不是 2 秒的主因**；大头是 470KB 经由移动网络传到海外服务器的上传时间 + RTT。
  - nginx 日志：1.5 天 246 次保存；90 次和上一次间隔 ≤2s，最长 10 秒内 38 次（都是全量快照）。
- `modules/SettingsCache.js`：
  - 去重支持 `Uint8Array`（逐字节比较）→ 酒馆自带 gzip 后的相同内容也能跳过；
  - 一份保存在飞时不再 await 它（旧代码最多等 8 秒）再各发一份：最新快照压成 pending，
    对酒馆先回 `{ok:true,deferred:true}`，等前一份落地后只发最新那份；8 秒还没落地就强制发，不无限等；
  - 延迟发出的那份如果和已保存内容相同也跳过；`stats.coalesced` 计数。
- 新增 3 条单测（gzip 后去重 / 在飞合并 / 排队同内容跳过），140 项通过。
- 说明：按 nginx 实际到达时刻模拟，在飞合并能少发约 2–9%（按 2s–3s 在飞估）；
  去重能省多少取决于重复快照比例（要用线上 stats 验证）。这只是把空转的重复上传省掉，
  **单次 470KB 的移动网络上传时间不会因此变短**。

## 1.17.221 — 2026-12-17

### 性能（设置面板构建拆帧 + 全局观察器早退）

- 设置面板：HTML 仍一次插入，但 10 个模块的事件绑定 / 初始状态刷新改成「一步一个任务」
  （优先 `scheduler.yield()`，退化 `setTimeout(0)`），不再把约 100ms 的绑定工作挤在同一个长任务里。
  `__stmdBoot.panel` 记下 content / parse / bind / after 四段耗时；4x CPU 节流下测过面板构建拆帧前后的各段。
- 观察器早退（聊天流式输出时 DOM 每秒变很多次，以前每次都要跟着做无用检查）：
  - 人设分支：`#PersonaManagement` 抽屉没打开时，body 的 MutationObserver 直接 return，
    不排队 `inject`、不扫 `addedNodes`（打开抽屉时另有 click 处理会补注入）。
  - 头像优化：只有新增节点里真的出现 `<img>` 才排 120ms 的 `scan(document)`（以前每次 childList 变化都排）。
  - 折叠框：没有子元素的叶子节点（且不是 details / iframe 本身）跳过子树查询，
    省掉流式输出里大量 `<span>` / `<br>` 之类小节点的 querySelectorAll。
- 单测 137 项通过；typecheck / build 通过；沙盒实测面板仍能正常构建（10 张卡、60 个开关、切 tab 正常）。

## 1.17.220 — 2026-12-17

### 修复（后台恢复后回复只在内存里；刷新后点重新生成被当成新消息）

- 根因（沙盒真 ST e2e 实证）：断网期间原流仍把数据读完，酒馆 `onFinishStreaming → saveChatConditional → saveChat`
  的保存请求被 `ERR_INTERNET_DISCONNECTED` 拒绝；`saveChat` 自己 catch 掉错误（只 console.error + toastr），
  `saveChatConditional` 照常解锁。我们却在 clone 流读完后立刻 `markRecovered + consumePending`，
  切回前台 `recover()` 命中 `alreadyRecovered` 直接 return —— 回复只在内存，刷新只剩 user 消息；
  再点「重新生成」，酒馆按 `last.is_user` 当成新发送（不删上一条）。
- 现在「流读完」只记 `genRuntime.unsaved`；保存成败以 fetch 观察器看到的 `/api/chats/save`
  （含群聊 `/api/chats/group/save`）真实响应为准：成功才 `markRecovered + consumePending`；
  失败保留 pending 并退避重试（0.5s → 30s），`online` / `visibilitychange` / `recover()` 时立刻再试一次。
- `recover()` 的「已一致 / 补全 / 追加」三个分支统一走 `persistChatAfterRecovery`：成功才算收尾，
  保存失败时 toast 提示「保存失败，稍后自动重试」。之前只在合并分支补存、且 `alreadyRecovered` 提前 return
  的写法覆盖不到「原流读完但收尾保存失败」这条主路径。
- 新增 1 条单测（拖网保存失败保留 pending，网络恢复后自动补存成功才收尾），137 项通过。
- 沙盒 e2e 验证：断网 10.5s → 联网后聊天文件落盘（最后一条 assistant 31 字）→ 刷新仍在 →
  重新生成只替换最后一条（fake 请求数 +1、不新增 user 消息）；生成中断后重载页面也能补回并落盘。

## 1.17.219 — 2026-12-17

### 工程（后台生成恢复：状态集中到 GenState，行为不变 + 生成结束清 quiet 标记）

- 新增 `modules/GenState.js`：pending / recovered 的 localStorage 读写、`consumePending` 的 id 校验、
  「这条 pending 还算不算当前这一轮」的 `pendingForChat`、以及原来散在 ResumeGen 上的
  `_stuck / _retry / _recovering / _watchBusy / currentGenerationType` 统一收进 `genRuntime`。
- `recover()` 和 5 秒 watchdog 现在用同一份 `pendingForChat`，不再各写一份 chatId / 时间判断。
- 监听 `GENERATION_ENDED` 清 `generationType`：以前 quiet 的标记会留到下一次 `GENERATION_STARTED`，
  中间若有不发 STARTED 的 `generateRaw` 请求，会被误当 quiet 而绕过捕获。
- 新增 3 条 GenState 单测（136 项通过）。

## 1.17.218 — 2026-12-17

### 修复（后台生成恢复：群聊的 latest 索引缺失）

- 以前 `x-tt-chat` 只在非群聊时发；群聊的 chatId 是群聊文件名，没这个头服务端就不会
  登记 `generation/latest` 索引（pending 丢了就找不回捕获）。现在群聊也带。
- 新增 1 条回归断言（132 → 133 项）。

## 1.17.217 — 2026-12-17

### 修复（后台生成恢复：剩下的几个会吞内容 / 误判的坑）

- text-completions 的流也是 SSE；捕获类型统一按 chat 解析（`choices[0].text`），
  不再把 `data: {...}` 原文当正文补回来。
- quiet 辅助生成（摘要 / 扩展内部调用）不再走代理：不写 pending、不捕获，
  免得冲掉主生成的 pending 或被当成聊天回复补回聊天。
- 上游返回 502 不再自动重发原地址（会重复生成、重复扣费）；
  只有后端自己打的 `x-tt-proxy-error` 头才回退原地址。
- 流式占位消息是 `"..."` 时（还没收到第一个字就切后台）现在也能自动补上；
  补全时同步更新 `swipes[swipe_id]`，以后点滑动 / 重生成不会退回 `"..."`。
- 新增 3 条回归测试 + 1 条 text-completions 捕获类型断言（132 项通过）。

## 1.17.216 — 2026-12-17

### 修复（后台生成恢复把上一条旧回复当成本次结果，新的 user 消息像被吞掉）

- 根因：一次生成**正常结束**后 `stmd.gen.pending` 永远不清。用户发下一条消息、
  新请求还没把新 id 写进 pending 的那段时间里，`recover()` / 5 秒 watchdog 读到的是
  **上一次已完成的捕获**：会把上一条回复原样再追加一遍，还会 `stopGeneration()`
  把这次真正的新生成停掉。云酒馆 12-16 的聊天里已确认到 3 次（行 17=15、31=29、5≈3）。
- 响应被酒馆**正常读完**后：标记这条捕获已处理并消费 pending（`clone()` 的副本只用来等流结束，
  不影响酒馆读原响应；断流/停止不算正常收尾，仍交给后台恢复）。清 pending 带 id 校验，
  慢半拍的旧请求收尾不会清掉新一次生成的 pending。
- `pending` 记下 `chatId`；`recover()` / `watchdog()` 只认当前聊天的 pending；
  旧格式（没有 chatId）的 pending 不再自动合并。
- 防呆：pending 的 `startedAt` 早于最后一条 user 消息的 `send_date` → 视为上一轮残留，
  不拿去查恢复、不自动合并。
- 监听 `GENERATION_STARTED`（非 quiet、非 dryRun）：新一轮生成一开始就作废旧 pending，
  覆盖「已进入生成态、请求还没发出」的窗口。
- `running` 但还没吐到 4 个字时也继续 3 秒轮询（以前 `text.length < 4` 直接 return，不排重试）。
- 新增 4 条回归测试（`test/run.mjs`）：正常读完消费 pending；旧 pending 不追加旧回复；
  跨聊天的 pending 不参与恢复；新一轮生成开始作废旧 pending。改前 4 条全失败，改后全过（129 项）。

## 1.17.215 — 2026-12-17

### 面板安装说明补齐 0.8.70 合并与旧用户升级路径
- 「怎么装后端」教程新增：头像自 0.8.70 并入 `tavern-tools` 主插件，不再需要独立 `tavern-avatar`；
  旧独立插件在升级时由安装器整目录备份到 `ROOT/backup/legacy-tavern-avatar/`，派生图/链接/页面注入自动接续。
- 补充旧用户路径：先在酒馆扩展管理器更新前端到 1.17.214+，再到「测试中」点「更新后端与前端」；
  后端更新前新前端的头像检查/重建暂时不可用，更新到 0.8.70 后恢复；没有更新按钮或失败时走一键命令/终端向导。
- 头像状态增加后端最低版本 0.8.70 的门槛：旧后端直接显示「后端版本过旧」并说明要更新，不再让按钮打到不存在的接口。
- 更新按钮说明补上“旧独立头像插件会自动备份迁移”。

## 1.17.214 — 2026-12-17

### 角色卡头像优化改走 tavern-tools 主插件内置模块
- 配合后端 0.8.70：头像优化的「检查」「重建派生图」改走 `/api/plugins/tavern-tools/avatar/check` 与 `/rebuild`；
  不再依赖独立的 `tavern-avatar` 插件，升级迁移由安装器自动处理。
- 修复点“检查”把派生图未同步（409）显示成“后端报错”的误导：后端现在用 `synced:false` 返回检查结果，
  界面提示“点重建派生图”，并保留面板与重建按钮；重建失败展示最后两行输出，不再吞掉原因。
- 更新头像说明和兼容性文档：需要后端 0.8.70+ 使用新路径；旧版后端与旧版独立插件不兼容新前端动作。

## 1.17.213 — 2026-12-17

### 优化（人设「更多」下拉宽度）
- 原生人设「更多」下拉从撑满剩余宽度改为自适应宽度，上限 7em；标签不再 flex:1。
  左侧人设操作按钮获得更多空间，窄一点时不再被挤到第二排。
- 只改宽度，高度和选项不变；「更多...」里仍是原生的「Link to Persona Lorebook」。

## 1.17.212 — 2026-12-17

### 调整（点文件夹头像）
- 当前人设不在该分支树里时，点文件夹头像等同于点名称/标签：先切到该树当前角色，
  不展开分支选择；已经在该树里时，再点头像才弹出分支选择。

## 1.17.211 — 2026-12-17

### 兼容（无分支角色）
- 当前角色没有可切换的分支时，排序下拉自动并入第一排，紧跟「建立分支 / 成为分支」
  后面，不再单独占第二排；有分支可切换时才把「排序 + 切换分支」放第二排。

## 1.17.210 — 2026-12-17

### 优化（人设分支栏排版）
- 分支栏改三排：第一排「人设分支」+ 建立 / 成为 / 移除；第二排「排序模式」+
  「切换分支」下拉；第三排只在衍生优先且当前树有分支时出现「当前第 X 位，移动到第 Y 位」。
- 排序下拉框右侧给箭头留出 30px 内边距，箭头不再压在「默认排序 / 衍生优先」文字上。

## 1.17.209 — 2026-12-17

### 修复（分支头像问号 & 切分支闪烁）
- 分支选择弹窗的头像改用 `User Avatars` 直链，不再走 `thumbnail?type=avatar`
  （会落到 characters 目录）；分页过滤后不在 DOM 的分支头像也能正常显示。
- 当前页切换分支/主干时不再整表调用原生重绘，只更新文件夹卡的封面和姓名；
  只有目标主干不在当前页时才重新渲染并翻页，避免“闪一下”。

## 1.17.208 — 2026-12-17

### 修复（搜索分支角色）
- 人设搜索框有内容时，临时按酒馆原生搜索结果展示：分支卡不再被过滤/收拢，
  可以按分支自己的名字、备注搜到并直接点选。
- 清空搜索后恢复文件夹收拢、「衍生优先」排序和按主干计数的分页。

## 1.17.207 — 2026-12-17

### 新增（人设列表排序）
- 人设分支栏增加「排序」选择：默认排序跟随酒馆自己的排序；衍生优先把有分支的
  主干排在最前，按第一次建分支的顺序排列，其余人设保持原生顺序。
- 在衍生优先下，有分支的树显示「当前第 X 位，移动到第 Y 位」，可把整棵树插到
  指定名次；顺序保存在扩展设置里。
- 分支卡不再进入原生分页：分页只统计主干和独立人设，不再为隐藏分支留空位；
  切分支/翻页按主干位置计算。

## 1.17.206 — 2026-12-17

### 修复（分支跨页收拢 & 文件夹位置）
- 文件夹固定在**主干卡**的位置：主干在第一页时，文件夹永远在第一页那个位置；
  当前分支在第几页都不会把文件夹带走。封面/姓名/备注仍显示当前分支。
- 所有分支卡（不管主干在不在当前页）都隐藏，不再出现「主干在第一页、分支在第三页
  还能看到」的情况；切分支后翻回主干所在页。
- 封面用独立覆盖层，不再依赖原生头像 img，避免懒加载/头像扩展把封面改回主干。

## 1.17.205 — 2026-12-16

### 新增（移除分支）
- 分支操作栏增加「移除分支」：叶子分支直接抽出为独立人设；主角色或还带下级的节点
  先用酒馆原生确认框说明「其下 N 个角色会解组」，确认后才移除。
- 移除节点会递归清理它和全部后代的分支记录，所有角色本身都保留；主角色本身不移除。
- 修正程序化切分支时被「点堆叠头像」捕获拦截、误开分支列表的问题。

## 1.17.204 — 2026-12-16

### 修复（切分支提示「没找到」）
- 目标分支不在当前页 / 被搜索过滤 / 正在原生重绘时，不再报「没找到」：
  改走酒馆原生 `setUserAvatar`，再 `getUserAvatars(true, avatar)` 重画并翻到目标页，
  随后同步补堆叠。
- 当前人设改读原生 personas 模块的 `user_avatar`，不再依赖页面上是否有选中卡；
  模块拿不到时仍回退旧的卡片/名字路径。

## 1.17.203 — 2026-12-16

### 更新重启等待不再依赖外网
- 更新后的“酒馆回来没有”改用本地 `/health` 探活；原先前端调 `/update/check`，该接口会 `git fetch`，
  网络抖动时会把已经重启成功的后端误判为掉线，也会让补丁对账迟迟不开始。

## 1.17.202 — 2026-12-16

### 面板更新 / 卸载接入最新流程与安装提示
- **一键卸载后端**：先调用新后端只读预检，展示可还原数量和将原样保留的冲突文件；确认后才卸载。
  默认保留 ROOT 备份，只有第二次明确确认才彻底删除；旧后端没有预检接口时提示先更新，不会误走旧卸载。
- **更新后端与前端**：标题和确认框说明现在会一起更新 Git 安装的前端扩展。更新完成重启后，
  若更新前已物化补丁，会调用新对账接口并按现有开关重放；冲突改为逐个询问 **1 是 / 2 否 / 3 跳过并继续**。
  选 2 只停止本轮补丁应用，已完成的更新保留。
- 所有补丁动作的冲突提示也改为逐文件 1/2/3（不再只有确定/取消），并向后端传 `skipExternal`。
- 安装教程去掉旧提交固定链接，改为 `main`；补充安卓交互向导、Git 控制脚本自更新和离线降级说明。
- 需要后端 0.8.65+ 才支持预检与更新后对账；旧后端会提示先更新。
- 首次迁移：请先在酒馆扩展管理器把小美化集更新到 1.17.202 或更新，再更新后端到 0.8.65；
  旧后端进程仍是旧代码，首次升级不会自动带回前端和新的更新后对账流程。

## 1.17.201 — 2026-12-16

### 补丁冲突改为先询问再替换
- 应用/开启补丁时，如果后端报告有些酒馆源码文件不是当前版本的官方原版（可能被其他插件或手工改过），
  现在会列出文件并明确询问。选“取消”不会重试、不写任何源码；选“确定”才让后端先另存冲突快照、再备份替换。
- 适用于补丁总开关、分组开关、单个补丁应用以及补丁内的开关操作；没有冲突时不多一次询问。

## 1.17.200 — 2026-12-15

### 一键脚本更新到安装后自检版
- 安装指引里的三端一键命令从后端 `52d98aa` 改到 `d63463d`：安装完会逐项打印图像 / 去重功能自检（可用 / 不可用 + 原因）。

## 1.17.199 — 2026-12-15

### 修复：纯前端模式看不到「怎么装后端」
- 首次打开「测试中」且没有选择「这台机器装了后端扩展」时，`ensureProbed()` 没有调用 `updateGuide()`，
  隐藏的安装指引一直不会显示。现在纯前端模式也会正确展示「怎么装后端」与一键命令。

## 1.17.198 — 2026-12-15

### 「怎么装后端」改用一键脚本
- 「测试中」面板的安装说明现在默认给三端一键命令：云酒馆、安卓 Termux、Windows。
  首次安装和旧版升级共用同一条，不用 cd、不用判断自己装没装过。
- 安卓命令内置 4 个下载地址自动轮换；Windows 用 WebClient 按 UTF-8 读取后执行。
  说明文字同步：自动补 Node / Git / Python / Pillow、自动换源、旧版冲突询问卸载重装。
- 旧的手动安装步骤保留在默认收起的「手动安装（备用）」里，一键能跑通不需要看。

## 1.17.197 — 2026-12-15

### 安装指南修正（安卓 / 鸿蒙）
- 安装命令改用 Termux 实测依赖：先 `pkg update && pkg upgrade -y`，装 `nodejs-lts`、`python`、`python-pillow`；
  不再建议 `pip install pillow`。加 `node -v` 检查和 `libicu…not found` 的修复提示。
- 明确前提：必须先 `cd` 到酒馆根目录（能看到 `server.js` 和 `data/`）。
- 安装器会自动开启 `enableServerPlugins` 并备份 config；补上 `services.sh start`、更新前端和 HarmonyOS NEXT 不支持的提醒。
- 修正 Python/Pillow 依赖说法：去重只需 Python，头像缩图/背景压缩/预模糊才需要 Pillow。

## 1.17.196 — 2026-12-15

### 优化（终端闲置自动刷新暂停）
- 黑框会话在展开且可见时仍然约 1 秒增量刷新；但连续 60 秒没有输入/输出后自动暂停（清掉 1 秒 timer，
  meta 显示「空闲 · 自动刷新已暂停；发送或点『刷新会话』继续」）。发送命令、手动刷新、重新展开或页面重新可见会恢复。
- 配合后端 0.8.57 的 30 分钟闲置会话回收；「实时后端」的手动/3秒/10秒日志轮询不受影响。
- 修复：手动刷新/打开面板会刷新 lastActivity，避免刚点刷新又被判定空闲。

## 1.17.195 — 2026-12-15

### 后端终端升级为可交互的持久会话
- 输入框发送的内容原样写给持久 shell 的 stdin（空发送 = 回车），所以可以回答 `Y/n`、行式输入/REPL；
  输出与输入回显显示在「后端终端（黑框）」自己原来的输出区，不混进「实时后端」的酒馆日志。
- 会话运行且黑框展开可见时每约 1 秒增量刷新；新增「刷新会话」「重开会话」按钮。
  隐藏页面/收起黑框/未运行时不会发请求。重启后端后的自动等恢复、重新探测、刷新日志都保留。
- 仍是普通管道会话（不是 PTY）：全屏 TUI / 直接读 tty 的密码提示不行。

### 实时后端日志轮询
- 新增刷新间隔下拉：**手动刷新（默认） / 每 3 秒 / 每 10 秒**；收起、隐藏、或选回「手动刷新」就停止请求。
  输出上限仍为酒馆 stdout/stderr 合计 300 行，带来源与刷新时间。

## 1.17.194 — 2026-12-15

### 更正（实时后端的真实含义）
- 「实时后端」不是源码查看器，是**酒馆控制台（开始.bat 那个黑框）的最近输出**。
  删除源码选择下拉 / 文件读取 UI，改成只读日志面板 + 「刷新最新」按钮；展开时取一次，
  之后点刷新重新请求 `/api/plugins/tavern-tools/log?lines=300`。显示 stdout/stderr 来源与刷新时间。
- Windows 的 开始.bat 没日志文件：插件从加载后开始捕获控制台输出（启动最前面几行看不到）；
  云端读 supervisor 的 st.out.log / st.err.log；Termux 读 TT_ST_LOG 的 st.log。

## 1.17.193 — 2026-12-15

### 修正（实时后端查看对象）
- 之前理解偏了：实时后端看的是 tavern-tools 的安装源码。现在按本意改为 **SillyTavern 自身安装目录的服务端源码**
  （`server.js`、`src/**` 等，由后端 0.8.51 的 /code/list 提供），不含 data/config/secrets/public。
- 标签显示 `SillyTavern 1.19.1 · N 个文件`，默认选中 `server.js`；代码说明同步改写。

## 1.17.192 — 2026-12-15

### 修复
- 主题给输入框加了白玻璃渐变背景（`background-image: linear-gradient(...)`），即使 `background-color`
  已改成深色也会显成灰底。现在黑框输入框强制 `background-image: none`，底色 #05070a，只留细描边；
  发送按钮也去掉主题渐变。

## 1.17.191 — 2026-12-15

### 重构（开发工具真正懒加载）
- 「后端终端 / 实时后端」从主 bundle 拆成独立的 `devtools.js` chunk：勾选「启用开发工具」才
  `import()`，终端与源码查看的 JS 不再进首屏 bundle，也不发 /terminal/info、不加载代码列表。
  不勾选时页面启动只显示一个复选框，不请求终端/源码接口；刷新后默认关闭。
- `Beta.js` 只保留开关、懒加载入口和 /status 探测结果；终端/代码查看逻辑搬到 `modules/beta/Devtools.js`。
- 顶栏开关文案改为「按需加载」。

## 1.17.190 — 2026-12-15

### 修复
- 单行输入框的占位符带平台名会换行被截断；改回简短的「输入命令，Ctrl+Enter 发送」。

## 1.17.189 — 2026-12-15

### 修复（真实主题下的黑框）
- 主题里 `html body :is(.drawer-content,…) :is(h2,label,button,…,input,select,textarea) { color: #304749 }`
  的高优先级选择器（没有 `!important`）把黑框的提示字又压回了深色。
  改用更高优先级 + `!important` 锁死黑框内所有固定色；说明字 / 占位符放大到 12px，平台 / meta 11px。
- `$`、输入框、发送按钮改为垂直居中；输入框默认缩成一行（可手工拉高）。

### 默认关闭（手动点亮）
- 新增「启用开发工具：后端终端 / 实时后端」复选框，**每次页面加载默认未勾选**（不写 localStorage）。
  不勾选时后端终端和实时后端两块都不显示；只保留一次判断管理员权限用的轻量 `/terminal/info`，
  不加载源码列表、不执行任何命令。勾选后才显示两个折叠块并自动展开黑框；刷新页面后恢复默认关闭。

## 1.17.188 — 2026-12-15

### 文案
- 黑框说明改为「仅管理员账户可用；命令权限等同运行酒馆的账号」，与 0.8.50 管理员闸门一致。
- 重启恢复后把实时后端的版本标签改成「点开读取」，避免还显示重启前的旧列表状态。

## 1.17.187 — 2026-12-15

### 修复
- 实测重启时 nginx 会先返回 502（不是 fetch 直接断），终端把它当成了失败。
  现在 502 / 503 / 504 / 无响应都按「连接中断，可能正在重启」处理，等待 `/health` 恢复后自动重新探测状态。

## 1.17.186 — 2026-12-15

### 改进（黑框可读性 + 重启自动恢复）
- 黑框固定深色底 + 固定高对比文字，不再受主题色影响：说明文字、平台名、占位符、输出、退出码回显都提亮。
- 实时终端里执行重启类命令（如 `supervisorctl restart st:st_00`）导致连接断开时，不再当失败：
  自动轮询 `/health` 等酒馆恢复，然后强制重新探测全部状态，并在输出区提示「状态已重新获取」。
  停止命令没有拉起时，等 90 秒超时会明确提示手动启动。

## 1.17.185 — 2026-12-15

### 新增：实时后端 + 管理员权限
- 小优化集新增可折叠「实时后端」：只读查看当前安装目录里实际在跑的后端源码；
  下拉选文件、显示大小/修改时间、点刷新重新从磁盘读。
- 多人安全：终端、实时后端、一键卸载只对管理员账户显示/可用（同步 0.8.50 后端管理员闸门）。
  单用户默认用户不受影响。
- 修复升级后样式缓存：`manifest.json` 的 js/css 由构建脚本自动带 `?v=<version>`，避免再出现新 bundle / 旧 style.css 的错位。

## 1.17.184 — 2026-12-15

### 修复
- 后端终端输入框里的 Ctrl+Enter 冒泡到酒馆全局快捷键，会弹出「重新生成最后一条消息」确认框；
  现在发送后阻止事件冒泡，只执行终端命令。

## 1.17.183 — 2026-12-15

### 新增（后端终端 / 黑框）
- 小优化集面板里内嵌「后端终端（黑框）」折叠块：根据后端检测出的平台显示 Termux / Linux bash / Windows PowerShell，
  显示当前目录与提示符；在输入框写命令，点「发送」或 Ctrl+Enter，直接在执行酒馆的这台机器上跑。
- 输出区显示 stdout / stderr / 退出码 / 耗时；后端忙、超时、输出过长都会标出来；只允许同时跑一条命令。
- 兼容：前端先于后端更新时，如果旧后端没有 `/terminal/info`，终端入口自动收起，不留 404 黑框。
- 安全：入口仍在登录态 + CSRF 后，权限等同运行酒馆的系统账号；多人共享账号需谨慎。

## 1.17.182 — 2026-12-15

### 新增（小优化集一键卸载后端）
- 「小优化集」面板顶部新增「一键卸载后端」：确认后让后端还原物化补丁、停辅助服务、摘掉
  tavern-avatar 的 index.html 注入与派生图，删除 tavern-tools / tavern-avatar 插件和后端安装目录。
  前端小美化集、角色卡和聊天数据不受影响；Termux / systemd 自动重启，Windows 提示手动重启。
- 卸载成功后回到纯前端模式并自动刷新。

### 安装指引（已进入酒馆根目录前提）
- 云酒馆 / 安卓 Termux / Windows PowerShell 分成三套初次安装命令，分别给出复制按钮。
- 补旧版用户升级说明（pull 已有源码目录后重跑安装器，不用卸载）。

## 1.17.181 — 2026-12-15

### 新增（世界书文件夹补齐整体操作）
- 世界书文件夹头增加整组开关、重命名、取消文件夹分组（删除组）三个操作，和预设/正则一致。
- 整组关闭只影响参与世界书生成，不改每条条目自己的开关；界面上的「开启数/总数」仍按条目自己的开关统计。
- 世界书文件夹整体的关闭状态通过 WORLDINFO_ENTRIES_LOADED 事件在生成用的临时条目副本上生效，不写回世界书数据。

## 1.17.180 — 2026-12-15

### 修复（世界书文件夹收起时挨太近）
- 世界书文件夹收起时，成员行隐藏后文件夹头会直接挨着下一个文件夹头；
  给收起的文件夹和下一个文件夹头之间补 10px 间距（仅世界书列表）。

## 1.17.179 — 2026-12-15

### 调整（展开的文件夹与下一个文件夹之间留空）
- 预设分组、世界书文件夹、正则文件夹：展开中的文件夹最后一条和下一个文件夹头之间留 10px 空隙，
  不再视觉上黏在一起；文件夹收起时成员隐藏，不触发这个间距。

## 1.17.178 — 2026-12-15

### 调整（文件夹文字大小跟随主题）
- 预设分组、世界书文件夹、正则文件夹的文件夹头、计数、操作和「＋建组」都不再写 `font-size`，
  字号和排布交给酒馆/主题；世界书原来的 15px 和正则头部的 0.94em 一起去掉。

## 1.17.177 — 2026-12-14

### 新增（正则：分组文件夹 + 总开关 + 开启数/总数）
- 全局 / 预设 / 角色三个正则列表都能建文件夹：列表头「＋ 建组」→ 点起点、点终点 → 输名字；
  文件夹头可折叠、改名、删除，显示「开启数/总数」和组开关（只过滤运行，不动每条脚本自己的开关）。
- 组开关不改脚本的 disabled：把脚本对象的 disabled 包成 getter（运行时 真实开关 || 组被关），
  界面和保存（toJSON）都保留真实开关；关闭功能会还原成普通属性。
- 分组状态存扩展设置（按脚本 id），不写进正则脚本。

### 新增（三处自建文件夹展开时的窗口边框 + 整体底色）
- 预设 / 世界书 / 正则：文件夹展开时，在列表底层放一个边框容器（FolderBackdrop.js），
  从文件夹头下沿包住整组条目；不改条目自己的底色/间距/圆角，连续成员按 DOM 相邻分块，
  不包裹 DOM，不影响拖拽和顺序保存；面板显示/尺寸变化时自动重算。
- 窗口用主题边框色 + 主题强调色 10% 的浅底色（`color-mix` 取 `--SmartThemeQuoteColor`，
  没定义时退回 `currentColor`，不再写死绿色）；贴着文件夹头的那块去掉顶边和
  顶部圆角，文件夹头展开时下角变方，看起来就是文件夹头那条横条的底部向下延伸成一个窗口，
  把条目包在里面。
- 折叠后窗口随成员一起隐藏；预设列表的底色/边框/圆角用更具体的选择器避开了主题
  `#left-nav-panel .range-block` 对 div 的覆盖。

### 修复
- 打开世界书时文件夹组不显示、要切一下分组过滤才出现：酒馆异步渲染条目时，
  文件夹观察器会先于分组模块同步当前书名运行，那时分组还挂在旧书名下；分组模块在
  书名真正变化后补一次文件夹重画（只在书名变化时补，避免文件夹重画反过来触发循环）。
- 正则列表头「＋ 建组」对齐：全局正则标题行原来不是 flex，按钮会掉到下一行；
  补成单行 flex 后，三块列表头都像预设/角色那样把按钮放在同一行右侧。
- 正则拖拽 itemSelector 从 `li[id]` 改为 `.regex-script-label[id]`（1.19.x 行是 div）；
  拖拽期间正则分组暂停重建。
- 正则文件夹整条头可点折叠（以前只有小箭头）；修复折叠后展开不回来的隐藏 class 残留。
- 正则行不再被主题的 `.regex-script-label` 规则拆成多行：清理主题 custom_css 里
  对应的三条规则，扩展不再加单行覆盖。

## 1.17.163 — 2026-12-14

### 修复（1.17.162 的计数刷新）
- 1.17.162 用 `observe(list, { attributes: true })` 盯条目 class，但 MutationObserver
  的 attributes 只盯被 observe 的节点本身，盯不到子行——条目开关切换后数字不变。
- 改成逐行 `observe(row, { attributes: true, attributeFilter: ['class'] })`，
  列表结构变化时由 `render()` 重新挂；切换条目开关只刷新「开启/总数」，不重建视图。

## 1.17.162 — 2026-12-14

### 新增（文件夹头显示「开着几条 / 共几条」）
- 世界书文件夹头：`N 条` → `开启数/总数`（如 `1/5`），悬停提示写明「已启用 1 / 共 5」。
  条目开关只改条目自己的 class，文件夹观察器现在也盯直属条目的 class：
  只刷新数字，不重建整个文件夹视图（避免开关一下条目就闪一次）。
- 预设分组头：`N 条` → `开启数/总数`，按酒馆自己的 `completion_prompt_manager_prompt_disabled`
  判断；组开关（关组只过滤生成、不动每条开关）不改变这个数。
- 口径说明：数字数的是**条目自己的开关**；文件夹/分组的「组开关」是另一层，旁面有它自己的状态。

## 1.17.161 — 2026-12-14

### 修复（1.17.160 没生效：事件监听方式不对）
- 1.17.160 用 `addEventListener('inline-drawer-toggle', ...)` 监听，但酒馆是用 jQuery 的
  `.trigger('inline-drawer-toggle')` 派发的——**原生监听收不到**，等于没改。
- 改成优先 `jQuery(...).on('inline-drawer-toggle', ...)`（没有 jQuery 才退回原生监听），
  展开/收起时于 `slideToggle` 之前同步应用折叠与头部布局。
- 线上逐帧探针复核：展开高度单调增长到最终值，不再先撑到完整高度再缩回去。

## 1.17.160 — 2026-12-14

### 修复（世界书条目展开时「抖一下」）
- 原因：条目第一次展开时，酒馆才把编辑内容注入（`inline-drawer-toggle` 事件里），
  紧接着 `script.js` 用 `slideToggle` 按**未折叠**内容算目标高度；
  我们的「条目折叠」等 MutationObserver 的 70ms 才把块收起来 →
  动画先把框撑到完整高度，折叠生效后又缩回去 = 抖一下。
- 修法：在 `inline-drawer-toggle` 事件里**同步**应用折叠；条目头部控件也改成在同一事件里
  同步搬进/搬回内容区（原来用 0/240/520ms 定时器，动画中途改布局同样会跳）。
  点击后的定时兜底只保留一次「动画结束后的全量校准」。
- 单元测试 117 ✓、UI 夹具 27 ✓、类型检查 0 错误；线上用逐帧高度探针复核。

## 1.17.159 — 2026-12-14

### 新增（能力位协商：不再靠版本号猜后端有什么）
- `Backend.capability(name)`：三态（有 / 没有 / 没听说过），给「能力优先、版本兜底」用。
  `cap()` 保持原语义（不知道 = 不判死），两者分工写进注释。
- 发现走 /env 或 /health 时拿不到能力明细 → `Backend.wantCapabilities()` 按需补一次
  `/status`，补到就 emit，挂载表自动重算。**不放在 discover 里自动发**：那会让每次探测
  都多一个请求，也数不清测试发了几次。
- 挂载（`FeatureHost`）：后端报了这条能力就以它为准，没报才退回版本判断——
  以后后端换实现/拆模块，前端不用跟着改版本号。
- 探测（`Beta.probe`）：能力表明确说「这台机器没有」时，直接写原因、不再打那个接口。
- 11 条功能声明了 `capability`：去重 / 两个头像 / 背景压缩 / 备份清理 / 扩展清理 /
  自更新 / 酒馆升级 / iOS 修复 / 性能补丁 / 设置复用。
- 测试 112 → 117：能力三态、能力优先、版本兜底、按需补全各一条。

## 1.17.158 — 2026-12-14

### 修复（1.17.157 的回归，线上只活了几分钟）
- `panels.js` 里补丁面板渲染折叠子项时还在调 `module.featureRowHtml(...)`，
  而 1.17.157 把这个方法搬去了 `beta/render.js` → 展开「启动加速 / iOS 修复」时报
  `e.featureRowHtml is not a function`。改成直接引用 render.js 的纯函数。
- `test:ui` 增加补丁面板用例（渲染主项 + 折叠子项、检查「逐项开关」摘要）——
  这类「方法搬走、调用点没跟上」的错单测抓不到，离线夹具能抓。

## 1.17.157 — 2026-12-14

### 工程（纯结构重构，运行时行为不变）
- `modules/Beta.js` 1103 → 921 行：面板 HTML 生成搬到 `modules/beta/render.js`
  （`featureRowHtml` / `tabsHtml` / `pageHtml` / `guideHtml` / `panelHtml`，全是纯函数）。
  `Beta.js` 只剩编排：探测、挂载、动作执行、重启等待。
  `panelHtml` 需要模块实例（自定义面板回调），改成显式传参，不再靠 `this`。
- README 补上 `beta/` 目录结构说明（之前完全没写）。
- 验证：`typecheck` 0 错误、`npm test` 112、`npm run test:ui` 25、线上真机 40/40。

## 1.17.156 — 2026-12-14

### 工程（没有新功能，运行时行为不变）
- **类型检查**：接入 `tsc --checkJs`（`npm run typecheck`，CI 卡住）。127 条错误清到 0，
  全靠 JSDoc 边界断言与补齐契约，**没有一条 `@ts-ignore`**。为此加了 `tsconfig.json`、
  `types/st-shims.d.ts`（酒馆本体模块占位）、`types/globals.d.ts`（DOM 现实补丁 + 全局声明）。
  `Element` 统一放宽的理由写在 `types/globals.d.ts` 文件头——300 多处逐一断言不如把类型检查的
  力气留给真正会错的契约。
- **UI 夹具**：`npm run test:ui`（25 项，离线渲染真实面板模块，不需要酒馆在后端）。覆盖布局、
  展开详情、排序切换、全选/反选、清理组包、窄屏按钮不被挤成竖排。CI 新增独立 `ui` job。
- 顺带修出的真实问题：`*/scripts/*.js` 的通配环境模块从来没生效（TS 只认单个 `*`）；
  `globals.d.ts` 的 `hidden: boolean` 与 lib.dom 的 `boolean | "until-found"` 冲突，误报约 10 条。
- 记录一个**已知功能缺口**（这次没改行为）：`ResumeGen` / `SaveGzip` 的 fetch 包装只认字符串和
  `Request`，`fetch(new URL(...))` 会静默不接管。要修时把 `input?.url` 换成 `input instanceof URL ? input.href : input?.url`。

## 1.17.155 — 2026-12-14

### 修复（预估会算出「可省 > 总体积」）
- 「安全可省」夹上限：`min(松散对象, .git 体积 - pack 体积)`。线上就出现过
  小美化集自己的「安全可省 40.66 MB」比「git 历史 39.57 MB」还大 —— 因为
  `count-objects` 的 size 按磁盘块算，比文件真实内容大。后端 0.8.42 同步修了，
  这里保留同一套兜底：后端没跟上时前端自己算，也不会再自相矛盾。

## 1.17.154 — 2026-12-14

### 新增（扩展体积清理：按「安全可省」排序）
- 列表顶部加了排序切换：**总体积** / **安全可省**（松散对象 + 垃圾文件，不动 git 历史）。
  列表右侧显示的就是当前排序指标，悬停能看到两个数；勾选后的合计也跟着指标走。
- 展开详情多一行「安全可省 ~X MB」，并标出「已是浅克隆，没有历史可裁」——
  线上 24 个扩展有 23 个本来就是 depth=1，以前照样报「裁历史可省 135 MB」。
- 详情里的 git 行改成「松散对象 7.71 MB（75 个）/ 打包 139.28 MB」：以前的标签写反了。
- 需要后端 0.8.41（预估改成用松散对象体积）；后端没跟上时前端按同一套定义自己算，不会出现
  「压实 git 51 MB」和「安全可省 7.7 MB」自相矛盾。

## 1.17.153 — 2026-12-14

### 新增（扩展体积清理：一次扫全部）
- 「全部扫描」按钮：并发 3 个请求把机器上所有扩展都探一遍，边扫边出行，
  扫完按体积从大到小排序；顶部汇总「已扫 N 个 · 合计 X」。
- 列表每行可展开看详情：源码 / git 历史 / 依赖缓存 / 垃圾文件四项构成、
  文件数与分支、四个清理动作各自预计能省多少、垃圾文件示例。
- 行首勾选框支持多选，「全选 / 反选」批量改；「清理所选…」按勾选的扩展逐个清理，
  危险动作仍然要二次确认，清完立刻重扫那一个、把数字改对。
- 列表限高自己滚（52vh / 380px），动作勾选和「清理所选…」不会被长列表顶出屏幕。

### 修复（「探测」按钮变成竖排）
- 原因是按钮在 flex 行里被长下拉挤到只剩 16px 宽，两个汉字放不下就一行一个字，
  看着像竖排。改成 `flex: 0 0 auto; white-space: nowrap`，任何宽度都不会再拆字。
  （新的列表布局里已经没有那个单选下拉了。）

## 1.17.152 — 2026-12-14

### 修复（切角色时整表闪一下）
- 人设列表被酒馆原生重绘后，用 MutationObserver 快路径**同步补堆叠**，
  不再等 120ms 的合并检查，避免先露出整表、再收拢的那一帧闪烁。
- 点卡片选人设时下一帧补一次；程序化切分支后立即补一次、再在 rAF 补一次。

## 1.17.151 — 2026-12-14

### 修复（人设分支列表）
- 选中别的角色时，原来的分支树不再解组：所有有分支的树都各自收成一张代表卡；
  当前人设所在的树用当前分支当封面，其它树用根当封面。
- 点任意一棵树的堆叠头像，弹窗列的是**那棵树**的分支，不再只按当前人设的树。

## 1.17.150 — 2026-12-14

### 修复（人设分支）
- 分支编号改为「整棵树现有最大编号 + 1」：在分支上继续建分支会接着 2、3…，
  不再回到「同位异构体 1」；不同角色的树仍各自从 1 开始。
- 「成为分支」不再覆盖已有备注：有备注保留用户原标注，只有空备注才写
  「同位异构体 N」；成功提示也显示实际备注。

## 1.17.149 — 2026-12-14

### 优化（点堆叠头像）
- 点堆叠卡头像改为酒馆原生弹窗：用 3 列人设卡网格列出同树所有分支
  （头像 / 姓名 / 备注），当前分支高亮；内容最高 52vh，超出内部滚动。
- 点角色切换、点「关闭」或 Esc 取消；弹窗关掉后人设管理面板仍开着。
- 修正「当前人设」判定：人设面板打开时以原生选中的卡为准
  （`user_avatar` 可能滞后一拍），否则切分支后仍按旧根/旧分支算堆叠。

## 1.17.148 — 2026-12-14

### 新增（人设分支列表）
- 同一棵树的人设卡在原生列表里收成一张：当前分支/根保留，其余分支卡隐藏；
  当前头像后面叠最多 2 张照片，右下角用半透明数字角标显示同树总人数。
- 视觉按品牌照片堆叠的做法处理：3px 打印边、柔和双层阴影、4°/8° 轻扇形、
  背层压暗 + 薄雾 / 高光，悬停时轻微展开；`prefers-reduced-motion` 下关闭动画。
- 点堆叠卡的头像会弹出一排同树头像（半透明玻璃面板）：点谁切谁，当前项有白圈；
  点空白或 Esc 关闭，切换后面板仍停在人设管理里。
- 当前是哪个分支，露出的封面、姓名、备注就是哪个；切分支后整组自动跟过去。

### 只影响显示
- 只加 class / 图层，不动 `personas` / `persona_descriptions` / 分支记录，也不拦截原生点击、
  重命名、删除。停用插件或重载后没有插件时，所有分支卡恢复原生显示。
- 当前卡不在本页（分页 / 搜索过滤掉）时不隐藏任何卡，避免误藏。

## 1.17.147 — 2026-12-14

### 调整（只看已开）
- 恢复之前的过滤：**只看已开时不显示小优化集**。组里没有单一总开关，
  不再为它做特殊保留，也不判断组内功能有没有开。

## 1.17.146 — 2026-12-14

### 修复（设置面板）
- 卡片展开后第二次点击不收起的 bug：折叠时 `closeCards` 先把当前卡 `slideUp`，
  后面的 `slideToggle` 又把它展开一次，所以第三次点击才收。现在只在展开时关别的卡，
  并用 `slideDown` / `slideUp` 按状态执行，不再依赖 toggle 的当前显隐。

## 1.17.145 — 2026-12-14

### 调整（只看已开）
- 小优化集是特殊分组：不再参与「只看已开」的开关判断，也不看组里有没有开启的功能；
  只要当前在「高级」标签，就保留它。

## 1.17.144 — 2026-12-14

### 优化（小优化集标题）
- 烧瓶图标从标题左侧移到右侧，替代原来的折叠箭头；展开时图标轻微倾斜，
  不再需要另放一个 chevron。

## 1.17.143 — 2026-12-14

### 优化（分类与小优化集标题）
- 分类改成 **常用 / 聊天 / 角色 / 外观 / 隐私 / 高级**：
  - 聊天：模型名称、输入框文字、折叠框；
  - 角色：人设分支、主页按角色分组；
  - 外观：滚动条、全局字体、壁纸取色、昼夜模式；
  - 高级：渲染器、小优化集、调试；渲染器仍然出现在常用页作快捷入口。
- 小优化集标题改成独立的「实验台」风格：烧瓶图标 + 「测试中」小标签 +
  虚线边框 + 斜向薄雾，和渲染器的「运行中」绿光区分开。

### 代码
- 标签页新增 `roles` 分类；设置键不变，旧标签选择会按原键继续工作。

## 1.17.142 — 2026-12-14

### 优化（设置面板）
- 面板结构定为「顶部标签页 + 卡片流」：**常用 / 聊天 / 外观 / 隐私 / 高级**。
  标签只切下方的卡片，标签选择会记住（localStorage），不用每次重新找。
- 常用页放高频开关；聊天、外观、隐私各自收口，高级放主页分组、渲染器、
  「小优化集（测试中）」和调试。
- 搜索改为跨标签搜索：输入时所有标签里的匹配卡片一起出现，标签变淡；
  点任意标签会清空搜索并切回该标签。
- 保留「只看已开」、卡片右侧直接开关、点卡片展开详情（一次只开一张）、
  关闭功能灰显留原位、卡片状态摘要。

### 代码
- 新标签页避开测试页已有的 `.stmd-tab` 类，改用 `.stmd-panel-tab`，
  从类名层面消除样式冲突；新面板 CSS 不再使用 `!important`。
- 搜索框直接用酒馆原生 `.text_pole`，不再自绘一层输入框。

## 1.17.141 — 2026-12-14

### 优化（设置面板）
- 面板从「分组折叠 → 功能 → 详细设置」改成单页卡片流：功能按
  「显示与聊天 / 外观 / 隐私与主页 / 渲染 / 测试」排列，卡片右侧直接开关，
  点卡片其它位置展开详情，一次只展开一张；不用再先点分组、再找「详细设置」。
- 顶部加搜索（支持「昼夜」「打码」「滚动条」这类关键词）和「只看已开」过滤。
- 关闭的功能灰显但**留在原位**，不再被自动搬进「停用功能」抽屉，位置固定。
- 卡片副标题直接显示当前状态（如「跟随设备 · 壁纸 + 主题」「3 条规则」）。
- 调试日志移到面板底部「调试」，不再占顶部位置；渲染器的「运行中」标题条和
  「小优化集（测试中）」分组保持原样。
- 设置键完全不变，已有配置不受影响。

### 修复（设置面板）
- DayNight / ThemeColor 关闭总开关时不再隐藏自己的设置容器（现在由卡片展开控制），
  避免切换后详情被 `display: none` 卡住。

## 1.17.140 — 2026-12-14

### 修复（人设分支）
- 手机端点「建立分支 / 成为分支」像没反应：原来自己画的遮罩挂在 body 上，酒馆默认
  user.css 给 `html` 加了 `transform`，手机布局下 `html` 高度是 0，遮罩跟着变 0 高，
  选择框只露出屏幕顶部一条；点弹窗里的按钮还会被酒馆当成「点了抽屉外面」，人设面板直接关掉。
  现在两个选择框（头像 / 挂到谁下面）改用酒馆自己的 `callGenericPopup`，
  层级、手机视口、Esc、点外面都交给酒馆处理，不再有这层自定义遮罩。
- 「建立分支 / 成为分支」执行期间防重复点击。
- 建立分支时「沿用原头像 / 上传新头像」必然失败（上传接口 400）：把
  `getRequestHeaders()` 里的 `Content-Type: application/json` 一起传给了 FormData，
  覆盖了 multipart 的 boundary。现在上传时只保留 CSRF 等其它头。

### 新增（人设分支开关）
- 小美化集 → 聊天显示 → 「人设分支」总开关：关掉后人设面板里的分支控件立即消失，
  已有的分支关系保留在设置里；重新打开即可恢复。

## 1.17.139 — 2026-12-14

### 修复（人设分支）
- 「建立分支」提示“先选一个当前人设”：1.19 里 `powerUserSettings.user_avatar` 不一定有值。
  现在按四个来源依次取：user_avatar → 面板里被选中的卡片 → 聊天锁定的人设 → 面板上显示的名字反查。
- 按钮竖着排：酒馆的 `.menu_button` 在窄容器里会撑满一行，强制按内容宽度并排；下拉改成可伸缩。

## 1.17.138 — 2026-12-14

### 修复（人设分支真的出现）
- 1.19.1 的 DOM 里没有 id="persona_management"，之前的选择器全部落空 → 注入直接 return。
  改成按类找 `.persona_management_right_column`，再退 `.persona_management` 容器。
## 1.17.137 — 2026-12-14

### 修复（人设分支入口）
- 1.19 把人设世界书收进了地球按钮的弹窗，主面板里没有 .persona_world 块，导致按钮一直没出现。
  现在入口放在「当前人设」名字/图标那一行的下面：自己的「切换分支」下拉 + 「建立分支」「成为分支」两个按钮。
- 弹窗里的原生世界书下拉若存在，仍会追加一组「切换分支」（两个入口都能用）。

## 1.17.136 — 2026-12-14

### 新增（人设分支·头像）
- 建立分支前先选头像：**沿用原头像**（复制一份）或**上传新头像**（选图 → 走 /api/avatars/upload）。
  取消则什么都不做。姓名/描述/世界书仍按原规则继承，备注仍是「同位异构体 N」，建完在原生面板可随意改。

## 1.17.135 — 2026-12-14

### 修复（人设分支）
- 注入改为幂等：内容没变就不再重建。否则自己造成的 DOM 变化会再触发 MutationObserver，
  流式生成时变成每 120ms 重建一次下拉。
- 切分支时把酒馆自己的 change 处理器可能写进 lorebook 的假世界书名（stmd-branch:xxx）还原回原值，
  设置里不会留下脏数据。

## 1.17.134 — 2026-12-14

### 新增（人设分支 / 同位异构体）
- 人设面板的「世界书」下拉下面多两个按钮：**建立分支**、**成为分支**；同一个下拉里多一组「切换分支」。
- 建立分支：复制当前人设（头像另存一份，走酒馆自己的 `/api/avatars/upload`），
  姓名/描述/位置/世界书全部照搬，只把备注（`title`）写成「同位异构体 N」，
  N = 当前人设下已有分支数 + 1。
- 成为分支：把当前人设挂到另一个人设下面；选择框排除自己和自己的后代，防成环。
- 切换分支：下拉里列出同一棵树里的其他人设（显示「姓名 · 备注」），点一下 = 点酒馆自己那张人设卡，
  走原生切换逻辑（聊天锁、头像、事件都跟着走）。
- 关系存在扩展自己的 `extension_settings.stmd_persona_branch`，不动酒馆原生字段；
  人设被原生删除后自动清理孤儿记录。纯前端，不需要后端插件。
- 已知限制：刚建立的分支，酒馆的人设列表不一定会立刻重绘（不同版本监听的事件名不同），
  重新打开人设面板即可看到。

## 1.17.133 — 2026-12-14

### 优化（昼夜面板）
- 预设里的壁纸/主题已经不存在时，下拉不再显示一个「假的已选中」选项，而是定位到「未选择」，
  由用户自己重选；旧名字仍留在列表里标「找不到 / 不存在」，设置里的旧值不清掉（文件改名回来还能救）。
- 壁纸能按同名不同后缀对上的，保持选中并显示「（同名：实际文件）」，不用重选。

## 1.17.132 — 2026-12-14

### 修复（昼夜主题）
- 冷启动时不再误报「主题找不到」：主题下拉还没建好时列表是空的，
  旧逻辑据此直接判缺失；现在空列表交给酒馆自己执行，看 `powerUserSettings.theme` 是否真的变了。

## 1.17.131 — 2026-12-14

### 优化（昼夜壁纸）
- 昼夜壁纸改为「先按完整文件名匹配，对不上再按主名 + 任意后缀兜底」：
  背景图被压缩成 `.webp` 之后，预设里记的 `.png` 仍然能换上（同名不同后缀自动接上）。
- 两种都对不上才报「壁纸找不到」；面板下拉里这种情况显示 `旧名（同名：实际文件）`，不再误报缺失。
- 匹配逻辑抽到 `modules/shared/day-night.js`（纯函数），补了 4 条单测；只按主名匹配，
  不做前缀/模糊匹配 —— 宁可报缺失，也不会悄悄换成另一张壁纸。

## 1.17.130 — 2026-12-14

### 修复（模型名注入）
- 模型名标签改用 `escapeHTML` 后再拼进 `innerHTML`。
  `displayName` 可能来自消息元数据 `extra.model`（API 返回的模型名，或导入的聊天文件里带的字段），
  之前未转义：被污染的中转 / 别人给的聊天记录里塞 `<img src=x onerror=...>` 会在渲染时执行。

## 1.17.129 — 2026-12-13

### 修复（全局世界书选择器）
- 补上柏宝箱「全局世界书」选择器的窄屏约束：
  - 显示块 `width/max-width:100%`，chip 内文字可折行；
  - 下拉浮层强制左右各留 8px，宽度不超过视口；
  - 选项文字允许换行，不再撑宽。

## 1.17.128 — 2026-12-13

### 修复（世界书激活块）
- 手机窄屏下 `#WIMultiSelector .range-block-range` 在 flex 行里会被压成 0 宽，
  导致 chips/Select2 只剩十几像素，看起来既不换行也不显示。
- 现在强制它单独占满一行（`flex: 1 1 100%`），chips 才有完整宽度换行。

## 1.17.127 — 2026-12-13

### 修复（移动端世界书面板）
- 手机窄屏下整个 `#WorldInfo` 面板不超过视口，不再被世界书 chips 撑宽；
- 原生 Select2 多选允许换行，长世界书名可在 chip 内折行；
- 我们自己的 wiQuickPick chips 也从横向滚动改为换行；
- 桌面端不生效；原有世界书防溢出开关继续控制。

## 1.17.126 — 2026-12-13

### 默认开启（长聊天离屏渲染）
- 真实长聊天手动验证通过（进入/滚动正常，体感更快）；默认改为开启。
- 保留显示优化开关，检测到柏宝箱同类优化仍自动让位。

## 1.17.125 — 2026-12-13

### 重做（长聊天离屏渲染）
- 只加 `content-visibility: auto` + `contain-intrinsic-size`，不加 `contain`；
- 只在切聊天/加载更多/生成结束 + 500ms 后应用一次，不再逐条 `MESSAGE_RENDERED` 重算；
- 最近 8 楼保持正常，避免滚动/生成时被跳过；
- 生成中不动；检测到柏宝箱同类优化自动让位；默认关闭，先在真实长聊天上验证再决定是否默认开启。

## 1.17.124 — 2026-12-13

### 修复（纯前端保存设置）
- 纯前端模式（没有后端）下，`SettingsCache` 仍会 defer `/api/settings/save` 25 秒并先回
  `{"ok":true,"deferred":true}`；用户马上关页/刷新时延迟队列没发出去，就会看到
  「设置延迟保存失败，请再保存一次」。
- 现在只有 `Backend.mode() === 'installed' && Backend.available()` 时才 defer；
  纯前端保存直接走 ST 原生保存，不再合成成功。

## 1.17.123 — 2026-12-13

### 回滚
- 撤回 1.17.122 的长聊天 `content-visibility` 开关：实测点进聊天页反而变慢。
  进入聊天时逐条加类 + `contain` 会触发额外布局/滚动计算；先停用，后续按柏宝箱的
  高度缓存 + 底部锚点完整方案重做，再单独做 A/B。

## 1.17.122 — 2026-12-13

### 新增（显示优化）
- 长聊天离屏跳过渲染：楼层 ≥30 时给 `#chat` 加 `content-visibility: auto`，
  最近 4 楼保持正常；只影响布局/绘制，不改消息内容与顺序。
- 检测到柏宝箱 longChatRender 时自动让位，开关在显示优化里。

## 1.17.121 — 2026-12-13

### 优化（弱网后端发现）
- `Backend.discover` 的 `/env`、`/health`、`/status` 超时从 2/2/4 秒放宽到 **3/3/6 秒**：
  手机弱网下 2 秒卡在 RTT 边缘，会把可用后端误判成「不可用」；网络错仍然立刻停，不逐个等。

## 1.17.120 — 2026-12-13

### 修复（官方 tag 后台查询时的文案）
- `/update/tavern` 冷缓存会返回 `tagsPending: true`，旧前端把 `tagsError` 里的「正在后台查询」
  当成失败显示；现在单独识别「查询中…」，并在下拉里提示稍后重新检查。

## 1.17.119 — 2026-12-13

### 优化（弱网 / 手机上「满屏后端不可用」）
- 「测试中」一次会发十几条探测，弱网加首屏下载时全挤在 8 秒超时里，看起来像后端挂了；
  现在改成 **3 条一批**，`update/check`、`update/tavern` 这类 git 网络探测排到最后。
- 探测超时 8 秒 → 12 秒，超时提示同步更新。

## 1.17.118 — 2026-12-13

### 性能（世界书展开同步）
- 不再为所有收起条目搬 DOM：只有真正展开的条目才把位置/深度控件和三个操作图标移到正文；
  收起时还给头部（CSS 隐藏）。
- 翻页/换书/首次加载不再为整页 25–100 条逐条搬节点；正常展开只处理当前这一条。
- 保留关闭重开的节点缓存，操作行不会因正文重建丢失。
## 1.17.117 — 2026-12-13

### 性能（世界书展开同步）
- 去掉列表整棵子树的 class/style 监听：主题动画、hover、token 计数都会改这些属性，
  原来会让同步在空闲时反复全量扫描。
- 改为只监听列表直接子节点（翻页/换书/重建），展开/收起仍由点击和 OpenAll 定时器触发；
  首次加载/切书补两次同步。
- 缓存机制保留，关闭重开第一个条目仍不会丢操作行。
## 1.17.116 — 2026-12-13

### 修复（世界书条目展开状态同步）
- `WorldInfoUI` 现在监听条目 class/style 变化，不再只靠点击事件；第一个条目、自动展开、OpenAll 等路径也会把
  位置/深度/顺序/触发%和移动/复制/删除同步到正文。
- 修复“有的条目展开后有操作行、有的没有；第一个条目固定没有”的时序问题。
## 1.17.115 — 2026-12-13

### 调整（世界书条目操作）
- 移动 / 复制 / 删除不常用，不再放回标题行；挪到展开内容顶部，收起时自然看不到。
- 所有条目规则一致：收起时都没有这三个图标，展开后都在正文顶部。
- 如果连展开时也不想看到，可在「折叠显示…」里勾「移动 / 复制 / 删除」。
## 1.17.114 — 2026-12-13

### 修复
- 「折叠显示…」面板改挂到 `#WorldInfo`（不再放在 #world_popup 里），展开条目的详情 textarea 不会再压住面板。
- 世界书的移动/复制/删除三个小图标回到标题行，所有条目一致显示；不再只在展开时出现、也不再被移进正文顶部。
## 1.17.113 — 2026-12-13

### 调整（文件夹头）
- 去掉世界书/预设文件夹头前面的 folder 图标；主页文件夹本来也没有这个标志，保持原生行样式更干净。
- 世界书文件夹头同时去掉没有实际意义的组开关，只保留箭头、名称、条数。
## 1.17.112 — 2026-12-13

### 新增（世界书：标签 + 文件夹双视图）
- 世界书分组仍是一套归属：行首圆点/下拉过滤做标签；同一份 map 可切换到文件夹视图。
- 文件夹视图把当前页有成员的组画成可折叠文件夹，文件夹头沿用世界书条目行的原生外观（透明底、原生边框、10px 圆角），不另造绿色卡片。
- 分组管理器新增「框选建组…」：当前页点起点、悬停、点终点，最后取名；只框当前页。

### 调整（预设文件夹）
- 预设组头改成原生提示词行的外观（原生边框/内边距），加文件夹图标；不再是自定义绿色组头。
## 1.17.111 — 2026-12-13

### 调整（预设组头）
- 点组头空白处或组名 = 展开/折叠；改名改到右侧的小铅笔按钮，避免误触改名。
- 组头保持 30px 一行；组名、条数、组开关、改名、删除都在同一行。

### 新增（显示优化：世界书移动端防横向溢出）
- 参考云酒馆 iOS 玻璃主题：窄屏把 `#world_popup` 固定为 92vw + border-box，页面不再左右划。
- 默认开启，桌面端不生效；关掉恢复原生宽度。
## 1.17.110 — 2026-12-13

### 新增（预设分组：起止范围式）
- 建组改为柏宝箱式：点「＋ 建组」→ 点起点 → 悬停预览范围 → 点终点 → 输入组名。
- 组名在范围选完后填写；空名不创建；新组默认折叠。
- 支持点起点再次取消、Esc/取消按钮退出；范围高亮（起点/终点/中间）。
- 分组改为显式成员 map；拖拽条目跨组头即换组，组头插在第一个成员前；组头压缩为 30px 一行。
## 1.17.109 — 2026-12-13

### 修复（主题展开时给条目头加内边距）
- 部分主题在条目展开时把 `.inline-drawer-header` 的上下 padding 从 2px 改成 8px，头部仍会变高；
  现在强制上下 2px，收起/展开头部高度一致，标题行不再上下跳。
## 1.17.108 — 2026-12-13

### 调整（世界书条目展开）
- 展开时不再把「位置/深度/顺序/触发%」和移动/复制/删除塞回标题行；这些控件移到展开内容顶部，
  标题行的拖拽、组、开关、条目标题、展开箭头位置保持和收起时一致，头部高度固定。
- 「推荐折叠」默认套改为当前实际使用的一套（19 项）：新增逻辑、可选过滤器、扫描深度、区分大小写、
  完整单词、组评分、自动化 ID；不再默认折叠不可递归 / 防止进一步递归 / 主要关键字 / 头部控件。
## 1.17.107 — 2026-12-13

### 新增（世界书条目折叠）
- 世界书条目「工具」→「折叠显示…」二级面板：按字段勾选要折叠的项，默认勾「推荐折叠」一套
  （额外匹配来源、递归等级、包含组、组权重、粘性、冷却、延迟、递归开关、角色过滤、触发器、底部旧控件）。
- 勾选块在展开条目里 `display:none` 收起，条目底部出现「已折叠 N 项 · 显示」临时展开；配置存扩展设置，不写条目。
- 世界书行展开箭头移到最右，工具入口从「⋯」改成可见的「工具」文字按钮 + 箭头。
- 折叠功能依赖工具收纳；工具收纳关掉时自动恢复全部内容，避免藏了却没入口。
## 1.17.106 — 2026-12-13

### 修复（后台生成恢复后最新一条变成纯文本 / 一堆 HTML 标签）
- 回到前台补全最后一条时，旧代码直接 `textContent = data.text`，把 Markdown、代码围栏、
  前端卡的 HTML 全部拍成可见文本——所以看起来像「最新一条突然不渲染了」。
- 现在用酒馆自己的 `messageFormatting` 重新渲染，并触发 `MESSAGE_UPDATED`，
  渲染器能继续把代码块变成卡；取不到格式化函数时才回退纯文本。

## 1.17.105 — 2026-12-13

### 修复（「升级到所选版本」按钮是白底）
- 这个按钮和版本下拉放在同一行（`.stmd-tavern-pick`），不在 `.stmd-beta-actions` 里，
  所以没吃到那套透明按钮样式，露出主题默认的白底；现在补上同样的边框 / 透明底 / 悬停，
  下拉行改成等宽换行，窄栏也不会挤爆。

## 1.17.104 — 2026-12-13

### 修复（「显示优化」整页提示找不到后端）
- 显示优化这 9 条是纯前端功能、没有 `probePath`，却仍被探测流程当成后端功能：请求 `/undefined`
  拿到 404，整页显示「找不到后端」，而且会把 404 写进后端缓存——这也是「刷新偶发检测不到后端」的另一半原因。
- 现在纯前端功能直接标「就绪」，不再发任何后端请求。

## 1.17.103 — 2026-12-13

### 修复（重启/刷新后卡在「检测中」或误报没后端）
- 后端探测失败（404 / 网络错）时提前返回，运行环境行停在「检测中…」而且不再重试；
  现在会把环境行落成「后端不可达」，并按 2/4/6/8 秒自动**强制**重查。
- 重试和切回前台都改走 `force`：以前会被「不存在」的 5 分钟缓存挡住，重试等于空转。
- 只有插件自己的探测路径 404 才算「没装后端」；自定义探测（保存压缩打 `/api/ping`）404
  不再把整个后端拉黑。

## 1.17.102 — 2026-12-13

### 说明
- 安装教程最上方补一句：安装前请先阅读上方兼容性提醒。

## 1.17.101 — 2026-12-13

### 修复（纯前端模式的运行环境行）
- 纯前端模式没走 probeAll，`运行环境` 一直停在「检测中」；现在显示「纯前端模式（未启用后端）」，
  检测到后端时显示「检测到后端 vX（未启用）」。
## 1.17.100 — 2026-12-13

### 修复（后端检测按钮可读性）
- 「检测到后端 vX，启用」按钮在部分主题下是白字透明底；补上主题色背景/边框，保证看得见。
## 1.17.99 — 2026-12-13

### 修复（纯前端模式的显示优化页签）
- 纯前端模式下 `ensureProbed` 提前去检测后端，绕过了 `probeAll`，导致显示优化九条一直是「未检测」、复选框全灰；
  现在纯前端分支会先把 `backend:false` 的功能标成可用。
## 1.17.98 — 2026-12-13

### 修复（后端检测）
- 纯前端模式下点「检测本机后端」时，检测结果会写入缓存，旧逻辑会让 `Backend.mode()` 自动变成 installed；
  现在检测前先把「纯前端」显式钉住，只提示、不自动启用。
- 补上 `renderBackendMode` 的检测按钮回显（1.17.97 改了模板但方法漏改）。
## 1.17.97 — 2026-12-13

### 新增（共享指针拖拽）
- 抽出 `PointerSort` 共享内核：预设提示词、正则三个列表（全局/角色/预设）都改成按住手柄即拖，
  不再依赖 jQuery UI 长按；顺序保存仍走各列表原来的 update / stop 回调。
- 预设拖拽保留分组归属：松手后按落点前面的组头更新分组，再重绘组头。

### 改进（后端提示）
- 纯前端模式下后端功能不再显示「未检测到后端」，改为「未检测」；
- 展开面板时轻量探测一次，检测到后端就显示「检测到后端 vX，启用」按钮；不自动改用户选择。
## 1.17.96 — 2026-12-13

### 修复（预设分组头在窄左栏的显示）
- 左栏只有约 280px：组头不再显示 tokens 小字，把宽度留给组名，避免「核心…」这种截断。
## 1.17.95 — 2026-12-13

### 新增（显示优化：预设分组 / 预设折叠）
- **预设：分组开关**：在提示词列表里插入分组头，可折叠、改名、删除；组开关只让这组不参与生成，
  不动每条自己的开关。点行首小圆点可把单条放进分组，拖到组头下面也会归组。
- **预设：界面折叠**：采样 / 上下文 / Logit 收进默认折叠的「预设设置」，提示词列表保持展开。
- 分组数据存扩展设置（按预设名分），不写预设文件；组开关包 getPromptCollection / isPromptDisabledForActiveCharacter，
  只过滤生成，不改 prompt_order。
## 1.17.94 — 2026-12-13

### 新增（显示优化：工具栏收纳 + 世界书分组）
- **世界书：工具栏收纳**：书级保留「创建 / 编辑下拉」，导入、导出、重命名、复制、删除收进「⋯」；
  条目级保留「新建 / 搜索 / 排序 / 分页」，展开全部、收起全部、回填备注、写回排序、刷新收进「⋯」。
  挪的是原按钮节点，事件绑定不动；关掉开关按原位置放回。
- **世界书：分组过滤**：工具栏「全部分组」下拉按组筛选，行首小圆点给单条设置分组；
  分组存在扩展设置里（按书名分），**不写进世界书条目**。过滤走酒馆 `worldInfoFilter`，
  分页/搜索/排序都基于过滤后的结果，不是只隐藏当前页。
- 浮动菜单留在 `#WorldInfo` 内部并对 fixed 定位做了一次校准：点菜单不会把世界书抽屉关掉。
## 1.17.93 — 2026-12-13

### 修复（世界书拖拽的切书保护）
- 拖拽前核对当前编辑器里的书是否就是抓取 stop 回调时那本；切换世界书后的 80ms 窗口内不会误把顺序写到上一本书。
- 列表重渲染后同步更新「当前书」标记。
## 1.17.92 — 2026-12-13

### 新增（显示优化：世界书指针拖拽）
- 替换酒馆的 jQuery UI sortable：手柄常显、按下即拖（移动端不再长按 750ms），
  只移动幽灵和一条落点虚线；松手后把行挪到落点，再调用酒馆原来 sortable 的 stop 回调，
  由酒馆自己写 displayIndex 并保存——不碰数据层。
- 需要先把排序切到「自定义」；否则顺序没有意义（会提示，不自动切）。
- 只支持当前页内拖动，跨页仍然不支持。关掉开关恢复原生拖拽。
## 1.17.91 — 2026-12-13

### 修复（激活世界 chips 的操作补齐）
- 点 chip 文字 = 原生 Select2 的「点选中的世界 → 在下方编辑器打开」；× 仍然是取消激活。
  之前换成 chips 后丢了这个入口，现在补回来。
## 1.17.90 — 2026-12-13

### 修复（显示优化开关）
- 「显示优化」两条开关不再按后端功能挂空面板（`directToggle`）；开关只改设置并立即生效，面板不出现空的详情区。
## 1.17.89 — 2026-12-13

### 新增（显示优化页签）
- 「测试中 → 显示优化」不再是空页签：新增两条纯前端开关，不依赖后端，纯前端模式也能用。
- **世界书：激活世界快捷选择**：原生多选框 / Select2 换成 chips + 可搜索下拉；选中项仍写回原生 select，
  生成逻辑不变。书多时一搜就到，取消激活点 ×。
- **世界书：紧凑条目**：折叠时只留标题 / 关键词 / 开关，位置、深度、顺序、概率和移动 / 复制 / 删除
  收进展开区；展开后与酒馆原版一致。
- 两条都默认开；关掉开关会恢复酒馆原样（DOM 与样式都会还原）。后续显示优化继续放这个页签。

## 1.17.88 — 2026-12-13

### 修复（手动模式的误导入口）
- Windows / Termux 等手动安装下，「后端更新」「酒馆本体升级」探测到 409 + 原因后会显示「不可用」并收起按钮，
  不再出现点了必然报错的入口。
- 封存（关闭总开关）时区分自动/手动重启：手动安装提示“请手动重启酒馆”，不再说“酒馆重启后刷新即可”。

## 1.17.87 — 2026-12-13

### 说明
- 安装引导补充：头像缩图 / 背景压缩 / 角色卡去重需要 Python + Pillow（可选），没有也能装，只是这几项会灰着。

## 1.17.86 — 2026-12-13

### 新增（安装引导支持 Windows / macOS / Termux）
- 引导里给两段命令：Linux 服务器（systemd）用 `install.sh`；Windows / macOS / 安卓 Termux / 无 systemd 用
  `node install.mjs`（手动模式，不要 sudo），各自一个复制按钮。
- 教程补了 Windows 怎么在酒馆文件夹里开 PowerShell，并说明手动模式没有开机自启/定时压缩/nginx，功能仍可用。
- 面板顶部兼容性提醒保留。

## 1.17.85 — 2026-12-13

### 新增（兼容性提醒）
- 「测试中」顶部常驻一条提醒：和「鸡尾酒（Cocktail）」「柏宝库」等同样做后端优化 / 请求改写的插件可能冲突
  （重复接管设置或生成请求），建议只启用一套；TT酒馆等独立应用暂未做兼容。
- 安装引导新增「④ 注意」，装之前就能看到同样的说明。

## 1.17.84 — 2026-12-13

### 修复
- 安装指引的显隐反了：以前只有「已经装好后端」的人才看得到「怎么装后端」，没装的人反而看不到。
  现在没装（或还停在纯前端模式）的人能看到，装好后收起。

## 1.17.83 — 2026-12-13

### 改进（安装引导可直接用了）
- 放开面板里的安装指令：去掉「调试中，暂未开放」的遮罩，新用户能看到并复制。
- 引导改成「先进酒馆文件夹、再开终端」：不写路径、不猜文件夹名（叫 st / SillyTavern / 1.19.0 都行），
  脚本只认当前目录里的 `server.js` 和 `data/`；并给了 Linux 桌面、1Panel/宝塔、安卓 Termux 三种开终端的方式。
- 安装命令改成幂等的两行：已经 clone 过会自动 `git pull`，不会卡在「目录已存在」。

## 1.17.82 — 2026-12-13

### 说明（安装引导）
- 面板里的安装指引改成「先 cd 进酒馆目录，再 clone 到 `/opt/stmd-server` 并运行 `install.sh`」；
  不再假设酒馆目录叫 `SillyTavern-1.19.1`，也不假设仓库克隆在当前目录。酒馆版本不限。
- 说明本机 Windows / macOS 装不了后端（要 systemd 常驻服务），得在跑酒馆的 Linux 上装。

## 1.17.81 — 2026-12-13

### 调整（登录查一次，之后保持）
- 切回前台不再重新探测后端：已经查到「可用」就保持结论，只有从未连上过时才自愈重试。
- 挂载表在前台只按已有结论重算，不再触发 `/env` 发现请求。
- 想强制刷新：点面板上的「重新检测」，或刷新页面（等同重新登录）。

### 测试
- 新增「前台重挂不再重新探测」用例（101 项）。

## 1.17.80 — 2026-12-13

### 优化（少发请求、少卡一下）
- 同一轮探测里共用同一路径的功能只请求一次：`avatar` 与 `avatarOptimize` 都用 `/status`，
  首次打开「测试中」从 2 次降到 1 次（那接口要跑 python + 扫目录）。
- 主页「置顶 / 取消置顶」只重排，不再为一个星标重拉 200 条最近聊天；重命名/删除仍然重拉（文件真的变了）。

### 说明
- 详情折叠的 `getComputedStyle` 是每个 `details` 首次处理时调用一次，缓存收益很小、改动有视觉风险，这轮没动。

### 测试
- 新增「同一轮同路径只探测一次」用例（100 项）。

## 1.17.79 — 2026-12-13

### 优化（探测不再铺张）
- 运行环境 `/env` 加并发去重：首轮 15 个功能同时探测时只发一个请求（以前会同时打十几个）。
- 切回前台不再无脑重探：后端已确认可用时 2 分钟内跳过整轮（手机来回切 App 不会变成请求风暴）。
- 能力接口自己返回的 JSON 404（例如没有备份目录时的 `/backups/status`）不再被当成「没装后端」，
  避免把整个后端拉黑 5 分钟、连带摘掉头像缩图 / SW。
- 探测记版本时保留已发现的能力表：以前每次 `note(version)` 都会把 caps 清空，能力门控形同虚设。
- 补丁总开关不再 probe 两次（动作内部已经按 `refresh` 探过）。

### 优化（弱网与内存）
- 后端发现：第一个端点网络错就停，不再挨个等 `/env` → `/health` → `/status` 三次超时。
- 打码模式：清理已经离开文档的旧文本节点（重渲会不断产生新节点，旧的长会话里只涨不降）。

### 测试
- 新增 3 条：能力 404 不拉黑后端、记版本不清能力表、网络错只试一个端点（99 项）。

## 1.17.78 — 2026-12-13

### 修复（关掉的功能要真的关掉）
- 渲染器：`destroy()` 现在逐个 `removeListener` 并复位登记，token 回调也先判开关。以前关闭后监听不摘，
  每个 token 仍会触发一次扫描，重开还会在旧监听上再叠一层。
- 后台生成恢复：`recover` / `watchdog` / `stopServer` 先判用户开关。关掉后切回前台不会再往聊天里补内容；
  性能页的开关现在会立即触发挂载表重算（以前只写 localStorage，fetch 包装要等下一次 `visibilitychange` 才摘）。
- 模块挂载表：`mount` 同步抛错或异步 reject 时，先尽力 `unmount`、并且不标记已挂。
  以前异步失败会被记成「已挂」永不重试，同步失败会留下半挂资源、下次再包一层 fetch。
- 卡顿日志：启动时是关的，本会话再打开会补装采集器（以前 `started` 先置位再早退，必须刷新一次才生效）。

### 修复（保存与冷启动）
- 冷启动 25 秒窗口的保存：窗口过后旧快照还没发出时，新保存直接淘汰旧快照，避免旧的后到覆盖新设置；
  延迟保存失败会重试一次，仍失败就 toast 提示（以前只有一条 `console.warn`，用户以为存好了）。

### 说明
- 人设头像的真实统计依赖后端 0.8.19：0.8.18 扫的是 `avatars/`，酒馆实际目录是 `User Avatars`，
  所以数字一直是 0。前端逻辑不用改。

### 测试
- 新增 3 条：`mount` 同步/异步失败、旧快照淘汰（96 项）。

## 1.17.77 — 2026-12-13

### 修复
- 保存压缩的可用性探测误用了「按 JSON 解析」的封装：酒馆 `/api/ping` 成功返回 **204 空响应**，
  解析失败被当成网络超时，误报「后端不可用」。改为直接 fetch 并认 204。
## 1.17.76 — 2026-12-13

### 修复（判断标准统一：能开 = 真能用）
- 保存设置压缩不再只看「后端在不在」：本机/内网地址直接判不可用（它本来就跳过）；
  公网地址真发一个 gzip 小请求给酒馆，服务端能解才算可用，不能就禁用并写原因；
  浏览器不支持压缩流也判不可用。
- 人设头像优化改用后端统计出的真实张数/体积。
## 1.17.75 — 2026-12-13

### 改进
- 折叠头不再靠悬停：直接写成「逐项开关（14/15 已启用） · 未启用：设置跨会话复用」。
  iOS/触屏没有鼠标也能一眼看到差的是哪几项。
## 1.17.74 — 2026-12-13

### 新增
- 人设头像优化：后端 0.8.18 起会扫 `avatars/` 目录（只 stat，不读图片），行下显示真实数字
  「效果：16 张 · 原图 9.0 MB → 缩图后约 0.1 MB」；没上传过头像时显示「还没上传人设头像」。
- 折叠头「x/y 已启用」加了悬停提示：列出具体哪几项没启用/不可用，不再只有数字。
## 1.17.73 — 2026-12-13

### 修复
- 性能页和内存页各有一个补丁面板，折叠头用了同一个 id，导致 iOS 专属修复的折叠头显示成性能页的 14/15。
  现在 id 按功能区分，iOS 固定 2/2，性能页单独 15/15（不可用项会减少）。
## 1.17.72 — 2026-12-13

### 调整
- 人设头像优化的收益小字改成和「角色卡头像优化」同款样式：`stmd-beta-effect`（字号 0.8em、行高 1.65、ready 时提亮），
  文案统一以「效果：」开头；删掉临时自定义的 `.stmd-beta-benefit`。
## 1.17.71 — 2026-12-13

### 修复
- 功能行是两列 grid，新增的「收益 / 不可用原因」小字没跨行，被挤进第二列和标题并排（看起来字全挤在一起）。
  现在这些行统一 `grid-column: 1 / -1`，整行占满、正常换行。
## 1.17.70 — 2026-12-13

### 修复
- 「逐项开关（x/15 已启用）」现在只把**可用且开着**的子项算进去：
  不可用的（比如设置复用提示不安全上下文）不再被当成已启用，会显示 14/15；
  子项开关变化时折叠头立即刷新。
## 1.17.69 — 2026-12-13

### 改进
- 设置跨会话复用不可用时，原因里带上**当前地址 / 是否安全上下文 / 浏览器有没有 Service Worker**，方便判断是地址问题还是浏览器问题。
## 1.17.68 — 2026-12-13

### 调整
- 分组标题「启动加速补丁」→「**启动加速**」（里面已经不只源码补丁）。
- 保存设置压缩 / 设置跨会话复用的问号说明里写清楚：它们不改酒馆文件、不需要重启，
  一个改的是保存请求（gzip），一个用浏览器缓存 + 后端内容指纹。
## 1.17.67 — 2026-12-13

### 调整
- 「保存设置压缩」「设置跨会话复用」不再单独分段：删掉「其余后端优化」分隔，直接排在 13 个补丁后面；
  开关文字也改成和补丁条目一致的「已启用 / 已关闭」。
## 1.17.66 — 2026-12-13

### 调整
- 「逐项开关」头直接按总数算：`逐项开关（15/15 已启用）`。
  13 个补丁 + 保存设置压缩 + 设置跨会话复用 都算「启动加速补丁」这一组，不再拆「补丁 x/13 + 2 项设置」。
## 1.17.65 — 2026-12-13

### 调整
- 「逐项开关」折叠头的统计改成总数口径：`共 15 项：补丁 13/13 已启用 + 2 项设置`
  （13 个补丁 + 保存设置压缩 + 设置跨会话复用）。
## 1.17.64 — 2026-12-13

### 新增
- 「人设头像优化」行下面加一行常驻的「实际收益」小字（首屏省约 9 MB；列表头像单张约 7 KB），问号里仍是完整功能说明。
- 通用能力：功能定义里加 `benefit` 就会在标题下显示一行收益小字，后续其它功能也能用。
## 1.17.63 — 2026-12-13

### 调整
- 「启动加速补丁」行上的开关就是这一组的总开/总关（走 `/patches/group`）；面板里重复的那个「总开关」勾选框和「全部已启用」小字已删除。
- 折叠里的「保存设置压缩」「设置跨会话复用」外观对齐补丁条目（同样的卡片头、问号、状态 chip、底部开关）。
- 修：折叠头部统计变量丢失导致面板报 `applied is not defined`。
## 1.17.62 — 2026-12-13

### 改进
- 「用不了」的功能（不可用 / 响应不认识 / 后端报错）现在把**原因直接写在行下面**，不再只放在 chip 的悬停提示里。
  例如「需要后端 0.8.14 起」「当前不是安全上下文（https / localhost）」「fingerprint-unavailable」。
## 1.17.61 — 2026-12-13

### 调整
- 「保存设置压缩」「设置跨会话复用」收进「启动加速补丁」的「逐项开关」折叠里，性能页不再单独占行。
  （关闭「启动加速补丁」这一行时，这两项也会跟着收起。）
- 折叠里的子项照样有独立开关，切换即时生效（补丁列表下面多一段「其余后端优化」）。
## 1.17.60 — 2026-12-13

### 调整（面板布局：一个项目一个开关，不再套重复的）
- 「保存设置压缩」「设置跨会话复用」「人设头像优化」都改成**行上单开关**，删掉面板里重复的勾选框。
- 「设置跨会话复用」从性能页下方那张独立卡片，并进「性能优化」的逐项开关。
- 「后台生成恢复」移到「卡顿排行」下面。
- 性能页顺序：启动测速 → 卡顿排行 → 后台生成恢复 → 启动加速补丁 → 保存设置压缩 → 设置跨会话复用。
## 1.17.59 — 2026-12-13

### 调整（「小优化集（测试中）」整组 = 后端；未装时整组只是装饰）
- 「保存设置压缩」归为后端功能（它要求酒馆服务端能收 gzip 请求体）。
- 纯前端模式（「这台机器装了后端扩展」未勾选）：
  - 整组显示常驻横幅「纯前端模式：本组是后端功能，已全部关闭」；
  - **组内每一个开关都显示为关闭 + 不可点**（设置复用卡片、后台生成恢复、保存压缩、补丁、清理等全部）；
  - 不探测、不发请求、不挂载任何东西。
- 已安装模式：
  - 每项功能按实际能力决定能否开启；不可用 → 开关灰掉、显示关闭并写明原因（版本不够 / 接口不可用）；
  - 「后台生成恢复」在能力不可用时显示关闭 + 禁用，并在后端状态变化时自动重算；
  - 「人设头像优化」要求后端 ≥0.8.11 且缩图能力可用；
  - 「保存设置压缩」gzip 保存失败一次会**自动关掉自己**并落回明文，不再反复伪装开着。
## 1.17.58 — 2026-12-13

### 修复（本机/内网地址不再改保存请求）
- 新增 `modules/shared/net.js`：识别 localhost / 127.x / ::1 / 10.x / 172.16-31.x / 192.168.x / 169.254.x / *.local / *.lan。
- 本机/内网环境：
  - `SaveGzip` **完全不再接管**保存（不压缩、不重发）；以前会对本机的保存请求做 gzip，本地服务/中间层不一定认，失败后还要再发一份明文；
  - `SettingsCache` 的保存分支直接透传（**不延迟、不去重、不伪造 200**），只保留 `/settings/get` 的拉取复用。
  本地带宽本来不值钱，这样扩展对「保存」这件事零介入——跟没装一样。
- 外网地址行为不变（仍按需 gzip + 拉取复用）。
- 诊断：新增 `window.__stmdLastSave`（状态码 / 是否 gzip / 字节数 / 错误），出问题让用户贴一行即可。
## 1.17.57 — 2026-12-13

### 改进（用户已声明「装了后端」时，发现要更积极，别前后接不上）
- 发现顺序：`/env`（0.8.12+，便宜）→ `/health`（0.8.17+，毫秒级）→ `/status`（兜底）。
  `/status` 会跑 python 探测，慢机器上容易超时，不再用它做第一判据。
- 网络错 / 5xx **自动重试一次**（间隔 600ms），一次抖动不再直接判「不可用」。
- 缓存窗口收紧：找到后端 5 分钟内不重复问；找不到 5 分钟后自动重试；网络错 1 分钟后再试。
  之前的 24h/7d 太保守，装上/重启后端后要等很久才恢复。
- 切回前台（visibilitychange）时重新核对一次：后端没了就及时摘掉，不拖到下次刷新。
- 用户选「未安装」时依旧 0 请求（纯前端），以上所有探测都不会发生。
## 1.17.56 — 2026-12-13

### 新增（把「装没装后端」的选择交给用户）
- 「测试中」顶部新增一行总选择：**这台机器装了「小优化集」后端扩展**。
  - 不勾（默认）：纯前端模式——不探测、不发任何请求，后端功能全部不挂载，酒馆就像没装过后端；
  - 勾上：先探测一次 `/status`，再按能力 + 各项开关挂载；取消勾选立刻摘掉（SW 注销 / fetch 还原）。
- 默认值：老用户如果之前已经成功发现过后端（有 v2 记录）自动视为「已安装」，不会被突然关掉；新用户默认纯前端。
- 纯前端模式下：面板整组显示「未检测到后端」、不逐条探测、不显示「重新检测」。
## 1.17.55 — 2026-12-13

### 重构（前端只管样式 / 探测 / 开关；接管改为「默认不接管」）
- 新增 `modules/FeatureHost.js`：依赖后端的功能先注册，由它统一决定挂不挂。
  **挂载条件 = 探到后端 + 能力可用 + 用户开着**；任何一条不满足就立刻 `unmount` 摘掉。
  没装后端的用户：不包 fetch、不注册 SW、不改头像地址——前端样式照常。
- 新增 `modules/Backend.js` 的「能力发现」：启动后空闲时查一次 `/status` 并缓存
  （有后端 24h、没后端 7d、网络错 15min），失败只记状态不打扰；面板「重新检测」强制重查。
- 生成代理：fetch 包装从「启动就装」改成可挂载模块（`installFetchWrapper` / `unmountFetchWrapper`），
  关掉「后台生成恢复」或后端消失会真的把 `window.fetch` 还原。
- 头像缩图：加 `cleanup()`（摘观察器、缩图换回原图），同样按后端能力挂载。
- 设置跨会话复用：注册/注销也走挂载表；没后端时不再探测 `/settings/hash`。
- 恢复 / 看门狗 / 停止通知：没确认后端时直接返回，不再空打接口。
- 面板文案：404/未安装显示「未检测到后端」、网络错显示「后端不可用」，不再说成「连不上后端」。
## 1.17.54 — 2026-12-13

### 修复（没装后端的人被「后端请求」打扰）
- 新增 `modules/Backend.js`：只在**面板探测到后端**之后，才允许发 `/api/plugins/tavern-tools/*` 请求。
  没有这个记忆时一个请求都不发——以前没装后端的人每次冷启动都会在控制台看到 404。
- 「设置跨会话复用」：没探测到后端 / 后端低于 0.8.14 时不探测、不注册；卡片显示「需要后端」而不是「未就绪」。
  装好后打开一次「测试中」并点「重新检测」，之后本浏览器自动记住（存 localStorage，不必每次开面板）。
- 面板探测：先用一次 `GET /status` 确认后端在不在；不在就直接把整组标成「未检测到后端」，
  不再让 13 条功能各撞一个 404。已知不存在时连这一次也不发（除非点「重新检测」）。
- **修一个误导性文案**：没装后端时酒馆返回的是 HTML 404 页，`fetchJson` 解析失败后按「状态 0」处理，
  面板因此显示「连不上后端」——用户以为服务器坏了。现在非 2xx 的响应保留真实状态码，显示「未检测到后端」。
- 卡顿上报（telemetry）、卡顿排行、生成代理的探针（gen-ping）、头像缩图：全部过 `Backend` 门。
  生成代理遇到「插件不存在（HTML 404）」会直接退回原地址并记住，不再把 404 当成生成响应。
## 1.17.53 — 2026-12-13

### 修复
- 「设置跨会话复用」卡片在 Service Worker 还在安装时显示「未就绪」后就不再刷新（注册是异步的，面板可能先建好）。
  现在会每 1.5 秒复查最多 6 次，文案改成「注册中…」。
## 1.17.52 — 2026-12-13

### 新增（设置跨会话复用）
- 性能优化页新增「设置跨会话复用」卡片（默认开）：注册一个 Service Worker，把 `/api/settings/get` 的整份响应缓存下来；
  下次冷启动先用后端的内容指纹比对，没变就直接用缓存（省掉约 0.92 MB 下载），变了才重新拉。
- 为什么必须是 Service Worker：实测 1.19.1 第一次 settings/get 在 ~992 ms 就发了，而第三方扩展模块到 ~1742 ms 才求值，
  扩展里包 `window.fetch` 永远拦不到这一次。SW 在页面脚本之前就能接手。
- 只在「装了后端 + https/localhost」时启用；关掉开关 = 注销 SW + 删缓存。

### 修复（审计发现）
- 冷启动保存合并在真正发出去之前就记了「已保存」：一旦那次请求失败，之后内容相同的保存会被去重跳过 → 永久丢设置。现在只在上传成功后才记账，失败会清空。
- `ResumeGen` 的 uuid 兜底是常量 `\`：非安全上下文（http 内网）下所有生成共用一个 id，捕获互相覆盖、后台恢复一次后永久失效。现在改成时间戳+随机数。
- `ResumeGen.recover()` 没有并发锁：切回前台时 `visibilitychange` 和 `chat_id_changed` 会同时进来，同一条回复被 push 两遍、saveChat 两次。现在加了 in-flight 锁。
- 看门狗把「查不到捕获记录」（404/500/反代 502/非 JSON）当成「没在生成」，15–20 秒后误杀真实生成。现在只有拿到明确的服务端结论才动手。
- 去重面板「清理完成但没报告」分支引用了未定义的 `body` → ReferenceError，按钮永远停在「清理中…」。
- `SaveGzip` 用对象展开复制 headers：遇到 `Headers` 实例会把 X-CSRF-Token 丢光 → 403，然后白跑一趟明文重发。改用 `new Headers()`。
- `Boot` 的 resource 观察器往一个没人读的数组里永久 push（整页资源条目都留着）；采样循环每 250 ms 扫 4 遍资源时序。删掉数组、每 tick 只扫一遍。
- 人设头像：1.19.1 起列表用的是酒馆自己的 `/thumbnail?type=persona`，原来的正则匹配不到 → 懒加载和缩图整块空转。现在识别这种 URL（只加懒加载，不换成我们的 256px 缩图，因为酒馆的缩略图更小）；并修了「关掉再打开不生效」。
# 更新日志

## 1.17.51 — 2026-12-13

### 调整（启动加速补丁：一个总开关 + 折叠明细）
- 「启动加速补丁」现在只有一个总开关（全开 / 全关），逐项开关收进折叠区。
- 总开关走 `/patches/group`：按酒馆版本自适应——没审计过的补丁自动跳过并提示跳过了几个，
  不会盲目全打；标了「仅反代」的补丁在直连时不参与。
## 1.17.50 — 2026-12-13

### 调整（面板归位）
- 「人设头像优化」从性能页搬进「内存优化」，紧跟在「角色卡头像优化」下面，格式与它一致（卡片 + 开关 + 说明）。
- 「保存设置压缩」从卡顿面板搬出来，放到「性能优化」页「启动加速补丁」下面。
- 「卡顿排行」上移到「启动速度」下面，默认折叠详情；只露出「记录卡顿日志」这个开关。
- 「后台生成恢复」单独一块，放到性能页最下面。
## 1.17.49 — 2026-12-13

### 新增（运行环境检测 / 按反代置灰）
- 面板顶部显示「运行环境：反代 / 直连」。
- 标了 `requiresProxy` 的功能在直连时置灰，徽章显示原因（「仅反代访问可用」），点按钮也会被拦下并说明。
  留了 `requiresDirect` 的对称能力。
## 1.17.48 — 2026-12-13

### 优化（用户头像：首屏少下 9 MB）
- 实测 `/User Avatars/` 有 16 张 512px PNG（共 9 MB），全在人设列表里、**首屏看不见**却每次冷启动都下完。
- 现在列表头像加 `loading=lazy`：容器不可见就不加载；真正打开人设列表时才下。
- 打开「用户头像优化」（性能页，默认手机开/电脑关）后，列表头像改用插件 `/avatar-thumb?w=256`
  生成 256px WebP（单张约 25 KB），原图、导出、聊天里的大头像都不受影响；转换失败自动退回原图。
## 1.17.47 — 2026-12-13

### 新增（升级到指定版本）
- 「酒馆本体升级」面板加版本下拉（官方 tag 列表），可以升级/回退到任意已发布版本；
  另保留「升级到最新正式版」和「切到 release 分支跟随」。
## 1.17.46 — 2026-12-13

### 新增（面板：酒馆本体升级）
- 「测试中」顶部新增「酒馆本体升级」：显示当前版本 / tag 或分支 / 提交 + 官方最新正式版。
- 两个按钮：「升级到最新正式版」和「切到 release 分支跟随」。后端会先还原物化、升级完按审计区间
  决定是否自动重新物化，最后重启酒馆；面板沿用「等酒馆回来」的提示。
## 1.17.45 — 2026-12-13

### 修复（物化模式下点单个补丁的「应用/还原」会绕开备份记录）
- 面板提示会说明：物化模式下关掉一个补丁 = 该文件还原原版 → 按当前开关全量重放。
- 失败原因翻译成人话：版本闸门 / 前置补丁没开 / 文件被外部改过 / 备份缺失。
- 成功提示改成「已更新 N 个文件」。
## 1.17.44 — 2026-12-13

### 修复（1.17.43 的保存合并没有生效）
- 酒馆 1.19.1 自己会先把保存的 body gzip 成 Blob（`compressRequest`），所以 `init.body` 不是字符串，
  上一版按「字符串 body」判断，等于什么都没压住。
- 现在不管 body 是字符串还是 Blob 都会压住，到点只发最后一份；窗口 45 秒 → **25 秒**
  （3.5 MB 的 body 超过 keepalive 的 64 KB 上限，页面关闭时只能尽量补发，不能保证）。
- 诊断：`window.__stmdSaveStats`（seen / deduped / deferred / flushed）。
## 1.17.43 — 2026-12-13

### 优化（冷启动少传 4 份设置整包）
- 实测：一次冷启动里酒馆会连发 **5 次** `POST /api/settings/save`，每次约 **3.5 MB**（压缩后 ~1 MB），
  而且 5 份内容**完全一样**（只是各扩展激活时各存一次快照，后一份必然覆盖前一份）。
- 现在页面加载后 45 秒内的保存先「压住」，到点只发最后一份；页面被关/切走时立刻补发（keepalive）。
  窗口过后恢复即时保存。可用 `localStorage['stmd.savesync.holdMs']` 调整窗口（0 = 关闭）。
- 诊断计数：`window.__stmdSaveStats`（seen / deduped / deferred / flushed）。
## 1.17.42 — 2026-12-13

### 新增（面板：补丁总开关）
- 「小优化集 → 测试中」顶部加总开关，一个勾选框控制所有后端补丁的物化 / 还原；
  状态以服务端为准（刷新页面、换设备都不会显示错）。
- 常驻提醒（不用点问号就能看到）：**升级酒馆前必须先关掉这里**，否则 git pull 会冲突；
  升级后需要在新版上重新适配，适配期间这些优化都用不了。
- 关掉 = 用备份还原原版并校验 sha1；开启 = 把启用中的补丁写进酒馆源码。
  两个方向都有确认框，执行完会提示「刷新页面生效，改到 src/** 要重启酒馆」。
## 1.17.41 — 2026-12-13

### 修复（「已追加一条」其实没落盘）
- 酒馆的 `addOneMessage()` 只负责渲染，**不会**把消息塞进 `chat` 数组（源码原话：调用方要先
  `chat.push()` 再调它）。上一版漏了这一步：提示说已追加，聊天文件却一个字没变。
- 现在先 `chat.push(message)` 再渲染、再 `saveChat()`。
## 1.17.40 — 2026-12-13

### 修复（后台生成的回复和酒馆抢聊天文件）
- 后端不再替我们往聊天文件里追加：捕获取回后由扩展合并进内存、`saveChat()` 保存一次
  —— 聊天文件的唯一写入者是浏览器（酒馆保存时整份原子重写）。
- 捕获保留期 10 分钟 → 24 小时；同一条捕获仍然只处理一次。
- 只在「这条捕获就是本浏览器发起的那一条」时自动合并；换设备或 pending 丢了只弹按钮
  （复制 / 放入输入框），不自动把旧回复插进已经聊远了的话题。
## 1.17.39 — 2026-12-13

### 优化（设置请求复用搬进扩展，再退 4 个补丁）
- 启动时整份设置原本要被拉 3 遍（自己 / world-info / quick-reply）。现在扩展在 fetch 层做
  20 秒响应复用 + 并发合流：同一请求只出网一次，保存设置后缓存立即失效。
- 保存设置按内容去重：body 与上次成功保存逐字节相同就不上传（整包约 4.5 MB）。
- 因此退役 4 个改酒馆源码的补丁：`settings-payload-cache`、`settings-save-dedupe`、
  `world-info-reuse`、`quick-reply-reuse`。补丁面 15 个 → 11 个。
- 返回的是**完整原始响应**，不裁剪字段；缓存没命中、非 2xx、任何异常都退回原始请求。

## 1.17.38 — 2026-12-13

### 调整（停止通知搬进扩展，不再改酒馆源码）
- 点「停止」时由扩展自己通知插件销毁上游请求（`/generation/stop`），不再依赖 `gen-stop-notify` 补丁。
- 补丁面从 18 个降到 15 个：生成捕获、断开不中止上游、停止通知这三个都不再需要改酒馆文件
  （生成请求全部走插件代理本身就把这三件事做掉了）。
- 停止通知不清 pending：前端卡在「生成中」时，看门狗还得靠它查服务端状态。

## 1.17.17 — 2026-12-13

### 修复（切后台后生成卡住 / 停止无效）
- 停止生成时通知插件销毁上游请求（gen-stop-notify 补丁 + /generation/stop）。
- 捕获已结束时若酒馆仍处于「生成中」，回来自动复位状态。

## 1.17.16 — 2026-12-12

### 调整（后台生成恢复加开关）
- 面板「性能优化」里可关；关闭后生成请求完全不走代理（等于没装）。
- 非 2xx 的上游响应不再被当成可恢复内容。

## 1.17.15 — 2026-12-12

### 新增（后台生成恢复，实验性）
- 生成请求经插件代理，服务端同时存文本；页面切后台被冻结/断流后，回来取回期间生成的内容。
- 最后一条消息是空占位时直接填入；否则弹提示（复制 / 放入输入框）。代理失败自动回退原地址。

## 1.17.14 — 2026-12-12

### 修复（卡顿日志没有数据）
- PerfLog 的 ST 导入层级少了一层（模块目录应 5 层），导致脚本 404、采集未启动。

## 1.17.13 — 2026-12-12

### 新增（日志导出）
- 卡顿面板加「复制排行」「复制最近事件」「导出 JSON」：别人报卡顿直接贴文本，我读 JSON 看完整数据。

## 1.17.12 — 2026-12-12

### 新增（卡顿排行 / 长线性能日志）
- 只记录慢事件：longtask ≥120ms、慢请求 ≥1.5s、启动到就绪；20 秒批量上报，平时不占 CPU。
- 每条带「当时在点什么」的功能标签（角色列表 / 设置 / 聊天…），面板里按总耗时排名。
- 开关可关：关闭后不采集、不上报。

## 1.17.11 — 2026-12-12

### 调整（启动加速补丁改为开关）
- 后端升级为运行时补丁（--import 引擎、零落盘）后，补丁列表从「应用/还原」按钮改为开关：
  已启用 / 已关闭，服务端补丁标「需重启」；关闭再刷新即回到酒馆原版。
- 旧后端（文件模式）仍显示应用/还原，向后兼容。

## 1.17.10 — 2026-12-12

### 调整（启动日志改为事件驱动）
- 资源完成用 PerformanceObserver、输入框可用用 APP_READY 事件、
  主页渲染用 MutationObserver、遮罩消失用属性/节点变化；轮询只作兜底。
- 时间点不再被 250ms 轮询量化，启动期少一个定时器循环。

## 1.17.9 — 2026-12-12

### 修补（面板误报「后端响应不认识」）
- 原因：探针超时 3 秒，弱网下后端第一次 /status 要跑脚本（1–2 秒）+ 往返，
  会出现「响应头到了、body 没读完」被 abort；response.json() 抛错后 body=null，
  被判成「后端响应不认识」。
- 修法：超时改成 8 秒；body 读不出来时按「连不上后端」处理（state=offline），
  真正的结构不认识才显示「响应不认识」，并在标题里带上响应体前 160 字。

## 1.17.8 — 2026-12-12

### 修补（启动日志把遮罩解除时间记错）
- 之前把「遮罩解除」记成了扩展加载时刻；现在只有真的看到遮罩由显示变消失才记，
  并且采样会一直持续到最近聊天也完成。

## 1.17.7 — 2026-12-12

### 新增（手机上的启动日志）
- 「性能优化」页新增「本次启动明细」：从**导航开始**记录到
  遮罩解除 / 输入框可用 / 主页渲染 / 设置请求完成 / 角色列表完成 / 最近聊天完成 / 背景列表完成，
  以及扩展脚本数和长任务统计；点「复制日志」可复制 JSON。
- 用途：手机上打不开控制台，启动慢时复制这段日志就能直接定位是哪一步卡住。

## 1.17.6 — 2026-12-12

### 性能（冷启动）
- **32 个模块合并成 `bundle.js`**：酒馆里扩展的每个 `import` 都是一个独立请求，
  直连酒馆（HTTP/1.1，同源 6 连接）时 34 个文件要排 5–6 轮，再叠加四层依赖。
  现在冷启动只剩 `bundle.js` + `style.css` 两个请求。源码结构不变，发版前跑 `npm run build`。
- **设置面板改成懒建**：激活时只插抽屉外壳，面板内容在「设置区第一次可见 / 直接点开 /
  空闲兜底」时构建。皮肤、打码、模型名等不依赖面板的初始化照旧第一时间跑。
- 打包后版本号写死在 `bundle.js` 里，启动不再为面板上那个版本号多发一次 `manifest.json`。
- 昼夜模式不再在启动时预拉壁纸列表：列表等面板建好后再拉；状态行会在面板建好后补画
  （之前面板没建时写的状态会丢）。

## 1.17.5 — 2026-12-12

### 调整
- 设置分组标题由「测试中」改为「**小优化集（测试中）**」，和「小美化集」区分开：
  这一组放的是依赖自建后端的能力与补丁，不是外观。
## 1.17.4 — 2026-12-12

### 调整（补丁不再混在 iOS 修复里）
- 「iOS 专属修复」只列 iOS 那两个 bug（角色卡替换/更新、换壁纸菜单），请求改成 `?group=ios`。
- 启动加速相关补丁（设置复用 / 预设与主题按需加载 / 扩展并行激活 / 首屏初始化并行）
  移到「性能优化」页签，排在启动测速下面，请求 `?group=perf`。
- 两个列表都沿用同一套「应用 / 还原」逻辑，标「需重启」的仍需重启酒馆。
## 1.17.3 — 2026-12-12

### 修补（能用的功能标题也是灰的）
- 现象：后端在线、右上角写着「可用」，但功能标题（如「角色卡头像优化」）仍是灰的。
- 原因：那条「未启用的行淡显」是给主设置区的复选框用的（`.checkbox_label.stmd-off` opacity 0.5），
  它同样命中了「测试中」的行——可用但没开启，不等于不可用。
- 修法：淡显只作用于非「测试中」的行；测试中的行改成按探测状态（`data-state`）淡显，
  只有 idle / unavailable 才变淡。
## 1.17.2 — 2026-12-12

### 修补（后端可用但整块仍是灰的）
- 现象：「测试中」的标题和说明一直是灰的（opacity 0.55），看起来像没有后端。
- 原因：CSS 里 `.stmd-group[data-group="beta"] > .stmd-group-head { opacity: .55 }` 是无条件压暗，
  本意是「没有后端时置灰」，但没有和后端状态挂钩。
- 修法：压暗改挂 `.stmd-group-offline`，由 `Beta.updateGuide()` 按探测结果决定——
  探测中不压暗；全部探测完且没有任何功能可用（= 没有后端）才压暗。
## 1.17.1 — 2026-12-12

### 调整（启动测速只说两个数）
- 去掉「扩展 / 功能」用时排行：相邻脚本间隔里混着浏览器调度噪声，只能看量级，参考价值不大。
- 改成两个从导航开始算的时间点：**欢迎页稳定**（聊天区有内容且 0.5 秒没卡顿）、**完全稳定**
  （所有扩展脚本到齐、1.2 秒内没有新请求和长任务）。原来只看「本扩展初始化完成」，会低估真实等待时间。
- 里程碑是后台轮询补记的：先落一条「扩展就绪」记录，欢迎页 / 完全稳定到了再就地更新同一条历史。
## 1.17.0 — 2026-12-12

### 新增（启动测速）
- 「测试中 → 性能优化」新增启动测速：本次启动总用时、首屏可用时间、请求数、传输量；
  下面是按「扩展 / 本扩展功能」从多到少排的用时排行（下载 / 初始化 / 合计 / 大小）。
- 只读浏览器的资源时序，不发任何请求；结果留在本机 `localStorage`（最近 10 次，可一键清空历史）。
- 「详情」里展开导航四个分项与超过 12 行的排行；末位扩展的初始化时间标 ≈。
- 口径写在面板底部：总用时 = 导航开始 → 本扩展初始化完成；单个扩展的「初始化」是相邻脚本之间的间隔，
  含浏览器调度噪声，只看量级、不当精确值。

### 调整（面板）
- 「测试中」拆成「内存优化 / 性能优化 / 显示优化」三个内部标签，记忆上次选择；
  「后端更新」与安装指引固定在标签栏上方，不随标签切换。
- 显示优化页先放一句占位说明：显示相关设置仍在上面各组。
- 切换标签只切 `hidden`，不重建 DOM，所以展开的「?」、开关和已打开的面板都不会丢。

## 1.16.10 — 2026-12-12

### 调整（面板）
- 角色卡去重：V2 / V3 的差异说明不再常驻面板，收进标题旁的「?」里（这类内容不常读）。
- 「灰字」只用于不可用状态：功能可用时，关键数据与效果行恢复正常颜色（之前用 opacity 压暗，
  看起来像被禁用）。

## 1.16.9 — 2026-12-12

### 修复（面板）
- iOS 专属修复的每条不再用单独一行「查看说明」：改成标题旁一个「?」，状态（已修复/未应用）固定在行尾。
- 状态徽章不再被隐藏（之前 idle/off 会被 `display:none`，导致「未应用」看不见）。
- 顺带修掉一个悬空选择器：删旧规则时把安装指引的 padding/margin 套到了 off 状态的徽章上，
  使徽章被撑到 37px、看起来掉到下一行。

## 1.16.8 — 2026-12-12

### 调整（直连也能用）
- 角色卡去重不再走 nginx 的 `/tt-maintenance/`，改走插件路由
  `/api/plugins/tavern-tools/maintenance/*`（插件转发到本机 8931）。
- 效果：直连 `http://IP:8000` 的人也能用去重；反代用户不受影响。

## 1.16.7 — 2026-12-12

### 修复（面板排版）
- 「?」被挤到第二行、把「可用」也带下去：根因是标题在窄屏折成两行，
  问号与徽章被垂直居中到第二行。
- 现在：标题强制单行（过长省略号截断，完整标题/说明在「?」里）、问号紧跟标题、
  状态徽章固定在行尾，三者同一行，不再换行。

## 1.16.6 — 2026-12-12

### 修复
- 拆分 `Beta.js` 时漏导入 `PROBE_TIMEOUT_MS`，导致所有请求直接抛 ReferenceError（真机一跑就暴露）。
  补了两条回归测试：`fetchJson` 网络失败折成 `status: 0`、非 2xx 保留状态码。
- 测试框架原来是同步的，异步用例会互相踩（后一个用例的桩污染前一个），改为「先入队、最后串行 await」。

## 1.16.5 — 2026-12-12

### 重构（不改行为）
- `Beta.js` 从 928 行拆成四块：`beta/constants.js`（文案与参数）、`beta/classify.js`（探测分类，纯函数）、
  `beta/features.js`（功能清单，每条自带 `interpret`/`effect`/`formatResult`）、`beta/panels.js`（三个自定义面板）。
- 删掉「按响应字段猜文案」的 `formatActionMessage` 主体：每个功能自己格式化回执，后端改字段不会悄悄显示「完成」。
- 参数集中：重启等待的宽限/轮询/上限不再散落在代码里。
- 新增 `.github/workflows/test.yml`：每次 push 跑语法检查 + 46 条单元测试（不引入依赖）。

### 界面
- 「查看说明」不再独占一行：每条功能标题旁一个「?」，点开才显示说明（角色卡去重现在也有）。
- 「后端更新」固定排在这一部分最上面。
- 安装教程改成折叠块：检测到后端已安装后**默认收起**，想看再点开。

## 1.16.4 — 2026-12-12

### 调整
- 测试中面板不再默认铺大段说明：默认只留「状态 + 关键数据 + 效果 + 操作按钮」，
  具体解释（为什么这么做、要注意什么）收进每个功能下面的「查看说明」折叠里。
- iOS 专属修复的每条 bug 也一样：默认只显示标题、修复状态和按钮，根因/修法/上游链接收进折叠。

## 1.16.3 — 2026-12-12

### 新增
- 「头像优化」面板多一行**效果**：打开角色列表 / 进入角色 / 群聊头像这些位置，
  头像从卡内原图（均 X MB）换成派生图（均 Y MB），首屏 N 张少加载约 Z MB。
- 「背景压缩」也多一行效果：换背景时每张平均多大、超限的有几张会压到约 1/10；
  如果全部达标就直说「已经最快，压缩帮不上忙」。

## 1.16.2 — 2026-12-12

### 新增
- 背景图自动压缩：多一个「估算能省多少」——服务器会在内存里真的压一遍（不落盘），
  告诉你「N 张超限，X MB → Y MB，可省 Z MB」，再由你决定要不要压。
- 角色卡头像优化：多一个「看派生图占用」——显示派生图目录总大小与大图大小（可删、插件会重建）。

## 1.16.1 — 2026-12-12

### 修复（后端更新后的提示）
- 现象：点「立即更新」后，面板闪一下「后端报错」，还得自己手动刷新。
- 原因：更新会重启酒馆，而前端在拿到响应后立刻又探测了一次——那段接口本来就是断的。
- 修法：识别到 `restarting` 就不再探测，改为**等它起来**——
  先给 3 秒宽限，然后每 1.5 秒探一次（最多约 60 秒）；
  起来了显示「重启完成（约 N 秒）：点『刷新页面』」，并露出刷新按钮；
  等不到则提示手动刷新 + 检查进程。

## 1.16.0 — 2026-12-12

### 新增（测试中 → iOS 专属修复）
- 列出酒馆前端在 iOS / Safari 上的已知 bug，每条显示**当前修复状态**（已修复 / 未应用 / 冲突 / 目标文件不存在），可一键应用或还原。
- 首批两个：
  - 角色卡「替换 / 更新」没反应（上游 PR #6250：文件选择器在 await 之后才触发，iOS 忽略点击）；
  - 换壁纸菜单点不动（重命名 / 删除）：Safari 在 click 前把焦点移到 body，blur 收菜单吃掉了点击。
- 补丁改的是酒馆自己的前端文件：应用后刷新页面生效；酒馆升级会覆盖，回来重新应用即可（状态会变回「未应用」）。

## 1.15.1 — 2026-12-12

### 调整（测试中 → 角色卡去重）
- 「自动去重」改成可选：默认关闭，面板里有开关，勾了才在每次保存后自动清理。
- 面板内写明 V2 / V3 的差别与代价：
  - V3 规格上多了 `assets`（媒体资源）和更细的元数据；
  - 酒馆保存时两块内容其实一致（只差 spec 标记）；
  - 代价是**兼容性**（老工具只读 chara）与**体积**（元数据翻倍）；
  - 去重删 ccv3 留 chara，带 V3 专属内容的卡会被跳过。

## 1.15.0 — 2026-12-12

### 调整（测试中 → 角色卡去重）
- 面板改成三颗按钮：刷新状态 / **对比两份数据** / **清理完全相同的**。
- 「对比」会先把卡分类：内容完全相同、内容不同、只有一份、解析失败，并给出数字。
- 「清理」只动内容完全相同的卡（保留 V2 那份）；内容不同的**直接跳过**，结果里会列出被跳过的卡名。
- 内容不同的那些留到以后单独处理（下一步做），现在不会被误删。

## 1.14.1 — 2026-12-12

### 调整
- 「后端更新」现在更新完会自动重启酒馆（先回响应再重启，页面断开几秒属正常）。
- 后端修复：`install.sh --update` 不再丢掉 `--no-nginx` / `--no-config`。

## 1.14.0 — 2026-12-12

### 新增（测试中 → 后端更新）
- 检查后端落后几个提交；一键 `git pull` + 重跑 `install.sh`（只更新程序与服务，不动 nginx 与酒馆配置）。
- 后端没有 git 仓库时会自动克隆到 `/opt/stmd-server`（首次自举），之后就能一键更新。
- 更新完成会明确提示「需要重启一次酒馆」——插件代码跑在酒馆进程里，不重启不生效。

## 1.13.0 — 2026-12-12

### 新增（测试中 → 扩展体积清理）
- 列出酒馆里所有扩展（全局 + 用户），选中任意一个点「探测」，按类别显示体积：
  **源码 / git 历史 / 依赖缓存（node_modules、__pycache__）/ 垃圾文件（*.bak、*.log 等）**。
- 四档清理动作，按风险分级：
  - 压实 git 历史（`git gc`）：安全，保留历史，只压对象；
  - 删垃圾文件：安全，只删 `*.bak` / `*.orig` / `*.log` / `.DS_Store`；
  - 删依赖/缓存目录：谨慎，扩展若依赖会报错，需要重装；
  - 裁掉 git 历史（`--depth=1`）：**危险**，历史不可回滚，之后更新可能失败。
- 默认只勾选两项安全动作；点了「清理所选」要过两道确认，危险动作会额外提示不可回滚。
- 清理前后都会显示体积，结果逐项列出成功/失败。

### 说明
- 依赖后端 `tavern-tools` 的 `/api/plugins/tavern-tools/extensions*`；没有后端时这一条是灰的。
- 路径做白名单校验，只允许操作扩展根目录下的子目录，不会误删酒馆本体。

## 1.12.3 — 2026-12-12

### 调整（更新按钮改走酒馆自己的通道）
- 版本判断改用酒馆的 `POST /api/extensions/version`：服务端 `git fetch` + 比对，
  **和扩展页面显示「可更新」是同一套逻辑**。不经过任何 CDN，也不受浏览器网络影响。
- 流程：点更新 → 服务端判断 → 有更新则先展示 CHANGELOG 里「本地 → 最新」的段落 → 确认后
  走酒馆自己的更新接口（服务器端 `git pull`）→ 完成后再问「立即刷新 / 稍后」。
- 老版本酒馆没有这个接口时自动退回原来的浏览器侧多镜像探测（并保留强制更新入口）。

## 1.12.2 — 2026-12-12

### 调整（更新流程，抄酒馆助手的做法）
- 点更新时先拉仓库里的 `CHANGELOG.md`，切出「本地版本 → 最新版本」之间的段落放进确认弹窗，
  这样点「更新」之前就知道要装什么；拉不到就退回一句兜底提示。
- 更新完成后**不再弹第二遍**：原来更新后还有一个「立即刷新 / 稍后」的弹窗，现在只留一条 toast
  （刷新页面后生效），省掉重复的说明。
- 删掉随之失去用处的 `promptAfterUpdate` / `notifyIfUpdated` 与相关死代码。

## 1.12.1 — 2026-12-12

### 修复（更新检查误报「已是最新」）
- 现象：云端明明已经是 1.12.0，面板仍提示「已是最新版本 v1.10.2」。
- 原因：版本探测走浏览器打 jsDelivr / raw，而 jsDelivr 对 `@main` 缓存很久，
  实测 `?t=时间戳` 也击不穿（只有换 commit 路径才换缓存）；其余镜像在部分网络下又拿不到，
  「取最高」于是取到旧版本 —— 而真正的下载是**服务器 git pull**，那条网一直是好的。
- 修法：
  - 更新检查多一个**不走 CDN 的 GitHub API 源**（`/repos/.../contents/manifest.json`）；
  - 「探测不到」或「说已是最新」时，弹出**强制更新**入口（跳过版本比对，直接服务器 git pull）；
  - 每个源的探测结果写进调试日志，下次一眼能看出是缓存旧了还是全没通。
- 提醒：探测（浏览器 → CDN）与下载（服务器 → GitHub）是两条网，探测失败不代表更新不可用。

## 1.12.0 — 2026-12-12

### 新增（测试中 → 安装指引）
- 「测试中」里多了一个安装指引窗口：电脑 / 安卓（Termux + SSH）/ 云酒馆（控制台终端）三种入口，
  以及一段**不可编辑、可一键复制**的安装命令。
- 显示条件是「这台机器已经装了后端」（任意一条能力可用）。没装的人看不到这个窗口——
  现阶段还没调好，不想让手快的用户照着装。
- 命令文本当前**遮盖**（模糊 + 不可选 + 复制按钮禁用），调好后把 `INSTALL_COMMAND_MASKED` 改成 `false` 即开放。

## 1.11.2 — 2026-12-12

### 调整（测试中）
- 「测试中」分组挪到**最后**并整体压暗：它依赖自建后端，对普通用户没有意义，不该挡在常用功能前面。
- 检测不到后端时不显示状态标签（原来会挂一个「未检测到后端」的灰标签，反而显得像坏了）。

### 修复
- 执行动作后，状态行里的「几份备份 / 可清几份」会被动作回执覆盖成 0。现在拆成两行：
  上面是当前状态，下面是上一次操作的结果。

## 1.11.1 — 2026-12-12

### 新增（测试中）
- **聊天备份清理**：探测 `tavern-tools` 的 `/backups/status`，面板上可以「刷新状态 / 预览会删哪些 / 立即清理」。
  规则：每个聊天只保留**最新 5 个不同长度**的备份，同长度的重复份会被清掉——酒馆默认按 mtime 留 N 份，
  同一长度的重复份会挤占名额，历史跨度就没了。

### 说明
- 背景压缩那条的探测由「后端文件在不在」升级为「脚本真能跑」，跑不起来会显示原因（比如 Windows 缺 `fcntl`），不会假装可用。

## 1.11.0 — 2026-12-12

### 新增（「测试中」分组）
- 设置面板新增「测试中」分组，专门放**依赖自建后端**的功能。这类功能的前提是服务器上另外跑了一个服务，绝大多数用户没有——所以行为是写死的：
  - 展开这一组时才探测后端，一次会话一次，点「重新检测」才会再探；
  - 探测失败只写调试日志：不弹提示、不刷控制台红字、不自动重试；
  - 检测不到时整块置灰、开关不可点、面板不渲染、不发任何业务请求；
  - 检测通过也只是「可用」，功能默认关闭，勾选后才出现操作面板；
  - 运行中后端消失（404 / 网络错）→ 面板自动收起、开关变灰。
- 首批三条（都要自建后端，没有就永远是灰的）：
  - **角色卡去重**：走 `/tt-maintenance/`，页面同源调用（不走 App 直连）；
  - **角色卡头像优化**：走 `tavern-avatar` 服务端插件的 `/status` `/check` `/rebuild`；
  - **背景图自动压缩**：走 `tavern-tools` 服务端插件的 `/bg-shrink/*`。

### 修复（会拖垮整个面板）
- 「测试中」最初误用了裸的 `extension_settings` / `saveSettingsDebounced`。酒馆从没把这两个挂到全局（1.10.2 的更新按钮就是栽在这），真实页面里会抛 `ReferenceError`，连带整个设置面板插不进去。现在改由 `script.js` 注入依赖。

### 调整
- CSRF 请求头抽成 `modules/shared/request-headers.js`，更新检查与「测试中」共用一份，避免两处各写一遍再各栽一次。

### 测试
- 新增 9 项纯逻辑断言：版本比较、HTTP 层分类、头像/背景的响应解释器、探测路径必须同源。
- 新增真浏览器冒烟 20 项：三条功能在没有后端时全部灰掉、不渲染面板、控制台零错误；后端中途消失时面板自动收起。

## 1.10.2 — 2026-12-12

### 修复（「检查更新」按钮每次都失败，并弹出一整页 HTML）
- 根因：酒馆从 1.12 起给所有写接口加了 CSRF 校验，请求头里没有 `X-CSRF-Token` 就回 403。而 `modules/Updater.js` 取令牌的方式是读 `globalThis.getRequestHeaders`——酒馆从来没把这个函数挂到全局（它是 `/script.js` 的模块导出），于是这个分支永远取不到值，`/api/extensions/update` 一直裸奔到服务端，被拦下。
- 被拦下的 403 响应体是 Express 兜底的一整页 HTML 错误页；旧代码把响应体按 200 字截断后直接当错误信息，所以 toast 里显示的是 `<!DOCTYPE html> … ForbiddenError: Invalid CSRF token …`。
- 现在令牌从酒馆自己的 `/csrf-token` 取（和前端首屏初始化同一个接口），不依赖模块路径，也不受「令牌变量有没有被导出」影响。每次点更新取一次，页面开很久的老标签页也不会拿过期令牌。
- `post()` 的失败信息收口到 `describeFailure()`：403 归一成一句「酒馆的安全校验没通过（CSRF），请刷新页面后再试…」；服务端回 HTML 错误页时只说「酒馆返回了错误页（HTTP xxx）」；JSON 报错仍保留服务端原话（截 200 字）。

### 修复（错误提示的标签会骗人）
- 外层 toast 文案从「检查更新失败」改成「更新失败」：版本比对本身是能成的，失败发生在更新/重装那一步。
- `reinstall()` 里「删除扩展目录」这一步原来没包 try，失败会把原始错误直接抛到最外层；现在包住并说明「删除扩展目录失败」，只有「目录已删、重新克隆失败」时才给重装建议。

### 测试
- `npm run test` 33 项全过（新增 5 项专门盯这次修复：令牌有没有带上、取不到令牌时的退路、403 的 HTML 不再进提示、服务端文字照原样保留、重装的删除失败有明确标签）。本次改动不碰 `pickHighestVersion` / `manifestSources` 等既有被测逻辑；`requestHeaders()` 只在真正发请求时读 `/csrf-token`，Node 侧 import 该模块不联网。

## 1.10.1 — 2026-12-12

### 修复（面板插入失败不再静默）
- 设置面板依赖酒馆的 `#extensions_settings` 容器。以前等不到容器时只往控制台写一条 `console.warn`——手机上没有控制台，用户看到的结果就是「装了但没有面板」，既没有提示，也不知道下一步做什么。现在改成 `console.error` + 一条带下一步建议的 toast（刷新重试 / 到「扩展」页确认已启用）。
- toastr 不可用时不抛错，退回只有控制台那条。

### 调整（声明最低酒馆版本）
- `manifest.json` 补 `minimum_client_version: 1.12.0`。低于这个版本时由扩展管理器明确提示并跳过加载，而不是装好后部分功能静默不工作（`:has()` 相关样式、主题色取色都要求较新的前端）。

### 清理（产物卫生）
- 移走扩展目录里的 `modules/Placeholder.js.bak-20261204233806`（12-04 的本地快照，早已过期；`.gitignore` 本就没收录它，但放在扩展目录里会被一起下载到用户端）。
- 删掉 `modules/scrollbar/debug.js` 里一行空的 `import { } from './deps.js'`（拆分时留下的残句，没有用到任何导入）。
- 去掉 `script.js` 文件末尾的 7 行空行。

### 测试
- `npm run test` 28 项全过（纯逻辑断言，本次未改动被测逻辑）。

## 1.10.0 — 2026-12-11

### 新增（昼夜模式）
- 「外观」组里多一个二级菜单「昼夜模式」：`跟随设备 / 固定日间 / 固定夜间` 三态。
- **总开关**：和「全局字体替换」一样是「勾选框 + 详细设置」，关掉就整块停手（不切主题、不换壁纸、不装设备监听）。
- 切换昼夜时按预设做两件事，都可以单独关：
  - **昼夜壁纸**：日间/夜间各选一张酒馆壁纸，切模式时换；
  - **按昼夜换主题**：日间/夜间各选一个酒馆主题（UI Theme），切模式时换。
- 「跟随设备」读的是设备的 `prefers-color-scheme`，设备日夜变化时再按预设切一次；回到前台时补比一次，只有真的变了才动。**两个动作都没配时不装任何监听**（跟随就什么都不做）。
- **上次记录：刷新不再强制切换。** 每次切换成功都会在本机（localStorage）记下「上次切到了哪一档、用的哪个主题/壁纸」；页面载入、设备昼夜变化、回到前台这类自动路径发现记录和目标一致时直接跳过，不会再把主题拉回去。你手动换主题后刷新，主题就保持你选的那个。
- 手动操作（点模式按钮、改预设）不走「上次记录」，点了就一定执行；另外有一个「按当前模式重新应用」按钮，用来无视记录再钉一次。
- 面板底部有一行状态，写清这次到底做了什么：切到哪个主题、换到哪张壁纸、哪一档还没选、名字已不存在、这次因为上次记录而跳过、或者这个聊天锁了背景所以画面上看不到变化。

### 说明（边界）
- 昼夜模式**不改变酒馆自身的配色认知**：不写主题 CSS、不碰 `color-scheme`、不假装设备是亮/暗。CSS 的 `prefers-color-scheme` 由浏览器按系统求值，页面脚本改不了——CSSWG #10249 的结论是 `color-scheme` 只影响 `light-dark()` 和浏览器自己的控件，不影响这个媒体查询；`@container color-scheme()` 目前浏览器还没实现（Edge / WebKit 实测都会被整段丢弃）。所以「让页面以为现在是昼/夜」这条路走不通，能真正换外观的只有换壁纸和换主题。
- 模式存在 `extension_settings`（账号级，跟本扩展其它设置一致）：固定日/夜是整账号一份；只有「跟随设备」才是每台设备按自己的系统走。
- 换主题会连该主题的 `custom_css` 一起换（酒馆的机制），所以配昼夜主题时请配两个「完整」的主题。

### 修复（昼夜模式 · 列表同步）
- 在酒馆里新加壁纸 / 新导入主题之后，面板里的下拉会自己跟上，不用刷新页面：
  - 盯酒馆自己的两个容器（`#bg_menu_content` 壁纸墙、`#themes` 主题下拉），它增删节点时只置一个「脏」标记——**不轮询、不加常驻定时器、不发请求**；
  - 真正拉列表要等面板可见：面板从隐藏变可见（IntersectionObserver）、展开「详细设置」、打开总开关时各拉一次，一次「加壁纸」的代价最多是面板可见时的一次小 POST；
  - 面板没打开时只记脏，等下次打开再拉；同名并发只跑一次。

### 调整（壁纸取色）
- 也改成和「全局字体替换」一致的总开关：勾选框 + 详细设置。原来藏在面板里的「启用壁纸取色」并到了这个总开关，不再有两处开关。

### 测试
- `test/run.mjs` 补 7 组纯逻辑断言：非法模式值回退、跟随设备按设备昼夜取预设、固定模式忽略设备、开关关掉/这一档没选时不产生动作、名字去空格、只有「跟随 + 至少一个动作」才装监听、上次记录比对（同档同目标才算做过，任何一项不同都要重做）。
- 新增 `test/day-night-harness.mjs`（26 项，需要本地酒馆）：用酒馆自带的四个轻量主题（Azure / Cappuccino / Dark Lite / 极简灰）逐个切过去；固定夜间切主题+换壁纸、固定日间切回、两种固定模式都不装监听、跟随+有动作装监听、跟随+没动作卸监听、总开关关掉时什么都不做也不装监听、上次记录一致时自动路径跳过、强制时仍然执行、面板三态按钮/总开关/重新应用按钮/四个下拉齐全、壁纸墙与主题下拉的变动都会被观察到、**刷新后保持用户手动选的主题（不被预设拉回）**、页面无脚本错误；结束前把主题、壁纸和插件设置都还原。

## 1.9.28 — 2026-12-11

### 移除（头像优化）
- 「角色卡头像优化」不再随本扩展发布。它依赖自建的 `tavern-avatar` 后端（把派生图生成到 `/avatar-display/`），普通用户没有这套后端，装了就会偶发失败请求；现在这段「显示」逻辑由后端插件自己往页面注入，装了后端的酒馆照旧用派生图
- 顺带修掉这功能的一个死锁：还在探测后端的那段时间里，只要第一张头像在加载完成前被酒馆重绘掉，队列就永远卡住（`_probing` 不释放），头像再也换不过去。搬到后端的那份不再做「探测后端是否存在」，一张失败只回退一张，不会拖垮整批

### 修复（更新检查）
- 版本检查改为同时问四个镜像（gcore / jsDelivr / fastly / raw）并取**最高**版本号。以前是「第一个有响应的就用」，gcore 缓存还停在旧版时会误报「已是最新」——发 1.9.27 当天实测同一时刻：gcore `1.9.25`、jsDelivr `1.9.26`、fastly `1.9.27`、raw `1.9.27`
- 四个镜像并行请求，检查耗时取最慢的那个，不再一个接一个等；镜像不通只影响它自己
- 新增 `fastly.jsdelivr.net`：jsDelivr 的各个域名是各自独立的缓存，实测 fastly 比 gcore 新两个版本

### 测试
- `test/run.mjs` 补 5 组断言：镜像取最高（旧的不覆盖新的、按数字比较 `1.9.9 < 1.9.10`、跳过拿不到的、全一样时原样返回）、镜像列表必须都是 https 且都指向 `manifest.json`
- 云酒馆实测：聊天 8 张 + 角色列表 100 张头像全部改指 `/avatar-display/`，点开大图取 `big/*.webp`，无页面脚本错误

## 1.9.27 — 2026-12-11

### 修复（更新检查）
- 版本检查改成同时问三个镜像（gcore / jsDelivr / raw）并取**最高**的版本号。以前是「第一个有响应的就用」，刚发版时 gcore 缓存还停在上一版，就会误报「已是最新」（1.9.26 发布当天实测：gcore 回 1.9.25，检查结果就是没有更新）
- 三个镜像并行请求，检查耗时取最慢的那个，不再一个接一个等
- 某个镜像不通只影响它自己，另外两个照常参与比对

### 测试
- `test/run.mjs` 补 4 组断言：旧镜像不覆盖新镜像、版本按数字比较（`1.9.9` < `1.9.10`）、拿不到的镜像跳过、三个都一样时原样返回
- 云酒馆上实测五种镜像组合（旧/旧/新、旧/挂/挂、挂/新/挂、全挂、乱序），结论依次是 `1.9.26`、`1.9.25`、`1.9.26`、`null`、`1.9.10`

## 1.9.26 — 2026-12-11

### 兼容（输入框文字替换）
- 支持把占位文案画成背景 SVG 的主题（如「失温雨季」）：这类主题用 `::placeholder` 透明把原生文字藏掉，再靠 `:placeholder-shown` 铺一张 `data:image/svg+xml` 当文案。插件现在直接改写图里的 `<text>`，主题的字体、颜色、字号、字距、基线全部沿用，不再出现「插件文案不生效、图上还是主题原文」
- 文案比原图宽时按比例加宽画布（背景是 `background-size: auto 22px`，字不变形、不被裁）
- 主题用 `var(--x)` 承载、直接写 `data:` URL、`;base64`、写在 `@media` 里的都能认；当前不生效的那套媒体查询会跳过

### 修复（输入框文字替换）
- 主题整份切换后，缓存里的样式规则已经脱钩（往失效规则上写样式不生效，看起来像「切换主题后插件失灵」）；现在会校验规则是否还挂在生效的样式表上，脱钩就重扫
- 点进输入框占位文案消失：主题常把 `::placeholder` 和 `:focus::placeholder` 成对设成透明，现在两条都覆盖；还原补上 `-webkit-text-fill-color` 和 `font-size`（只还原 `color` 挡不住这类主题藏字）
- 没有可注入的文案时不再把 placeholder 清空：背景 SVG 主题靠 `:placeholder-shown` 才铺图，属性全空在 WebKit 上会连主题自己的图一起藏掉
- SVG 结构认不出时（多行 `<text>`、`foreignObject` 等）退回原生占位文字，并关掉主题的背景图，避免两层文案叠在一起

### 测试
- 新增 `test/placeholder-harness.mjs`（17 项断言）：改写、加宽、无文案、撤销、直写版、兜底、伪元素老路、普通主题；已挂进 `npm run test:dom`，本地与云酒馆都跑过

## 1.9.25 — 2026-12-09

### 修复（头像优化）
- 后端不存在时，首次扫描不再一次发出整批 `/avatar-display/` 失败请求：先串行试一张，成功才放开整批，连续 3 张失败才判定后端未安装（以前第一次失败虽然会停手，但同一批请求已经全发出去了）
- 单张派生图缺失（404）不再直接停用整个功能：只有连续失败达到阈值才停，正常的头像继续优化
- `MESSAGE_RENDERED` 等事件按楼层只扫刚更新的那条消息，不再每条新消息都扫描整个聊天；流式正文的 `.mes_text` 子树直接跳过
- 设置说明从「角色卡列表 / 聊天头像」改为「聊天头像」，与实际扫描范围一致

### 测试
- 新增 `test/scrollbar-harness.mjs`：滚动条 overlay 模式注入/清除的 DOM 夹具（3 项断言），补上拆分后缺失的运行时回归

## 1.9.24 — 2026-12-09

### 优化（头像优化）
- 收编为标准模块：观察目标从整页收窄到 `#chat` + 顶层 `body`，并接入酒馆的渲染事件补扫；关掉时真正解绑
- 后端不存在时第一次失败即停手（以前每张头像都会先请求一次 `/avatar-display/` 再回退，等于白跑一次失败请求）
- 修好「第一张 404 会留下破图」：现在先回退原图，再判断后端是否存在

### 修复（设置面板）
- 各模块 `bindSettingsEvents` 加防重入守卫：热重载或重复初始化不再双触发
- 绑定位置统一到模块绑定块（以前 RecentFolders / PrivacyMask 散在主面板事件里）

### 维护
- `console.log` 收敛到统一 `debug()`，主面板新增「调试日志」开关；主页分组关掉时补 `RecentFolders.stop()` 解绑
- 滚动条模块按职责拆分：`modules/Scrollbar.js`（2208 行）→ 门面 27 行 + `modules/scrollbar/{core,style,overlay,debug,settings}.js`；行为不变（`buildCss` / `_shadowCss` 输出快照 21 组逐字一致）

## 1.9.23 — 2026-12-08

### 性能（渲染器 · 高度同步）
- 卡片内 CSS 高度动画会让 ResizeObserver 每帧触发，旧逻辑每帧向宿主发一条 height 消息（实测 1 秒动画约 52 条/秒）。现在 2px 内的小抖动合并、大变化按 60ms 节流、动画结束后补发最终高度：同一动画 83 → 15 条，最终高度不差
- 宿主不再为微小的逐帧变化反复读布局、写高度

### 修复（渲染器 · 消息查找）
- `requestScan` / `streamScan` / 楼数兜底不再限定 `#chat > .mes`，改为后代选择器：主题或扩展在消息外再套一层容器时，流式接管仍然生效
- 流式夹具额外验证「消息外再包一层容器」的结构（10/10 通过）

## 1.9.22 — 2026-12-07

### 修复（壁纸取色）
- 主题给 `#bg1` 配置 `transition: background-image` 时，换壁纸不会自动取色：过渡期间浏览器把计算值写成 `cross-fade(url(旧图) …, url(新图))`，旧逻辑只取第一个 `url(...)`，于是永远判定「壁纸未变」。现在取最后一个 url（目标壁纸），并把观察器回调延后 80ms，等过渡开始后再读
- 手动「立即提取」不受影响；同一张壁纸不会重复取色

## 1.9.21 — 2026-12-07

### Apple 专研渲染器
- 面板整理：状态区只显示平台短标签；渲染深度/同时存活上限改左右布局；三个操作按钮等分横排（修复按钮被压成 21px、中文竖排），面板高度 481 → 349/352px
- 修复：开启后折叠标题条仍灰显（isGroupActive 未识别 render）→ 按真实 enabled 状态显示
- 渲染器固定为小美化集第一组（不参与启用/停用排序、不进停用抽屉）；运行时折叠箭头让位给「运行中」标签，点标题/标签仍照常开合
- 标题条改为「系统折叠条 + currentColor 玻璃 + 重点色环境光」：文字/箭头/标签全部继承主题色，深浅主题都能读；底部重点色轮廓光
- 开启/关闭约 0.5s 过渡：确认接管后才点亮；关闭熄灭回灰条，标签文字延迟 0.5s 清理
- 产品名统一为「Apple 专研渲染器」


## 1.9.20 — 2026-12-07

### 修复（模型名称显示）
- 同一张消息复用同一个原生图标、模型名变化时，旧标签删除后没有重画、图标还被隐藏。现在删除旧标签的同时复位 icon 的「已注入」标记，标签会按新模型重画
- `model-harness.mjs` 增加 3 条断言：同一 icon 换模型后仍只有一个标签、显示新名字、原生图标保持隐藏

### 文档
- README 补充打码说明：打码只用于截图分享时的视觉遮挡，只改显示、不改存档；导出或分享聊天文件不会带打码

## 1.9.19 — 2026-12-07

### 修复（模型名称显示）
- **没有原生图标时标签重复叠加**（1.9.17 引入的回归）：以前防重只靠原生图标上的 data 标记，而酒馆的「显示模型图标」默认是关的——没有图标就没有闸门，每次补扫都会再插一个标签。现在以「这条消息里已有同模型标签」判重；晚到的原生图标会顺手隐藏并打标；模型变了则删掉重画

### 修复（主页分组）
- **多选状态下切聊天会卡死**：_selecting 只在退出多选时清，面板被酒馆重建后标志还在，列表不再重建、也没有「取消」入口。现在切聊天、列表重建、还原原生列表时都会复位，run() 也会自愈

### 测试 / 工程
- 新增 test/model-harness.mjs（6 项：无图标不叠标签、重复补扫、图标晚到、无脚本错误）
- package.json 增加 test:dom / test:all；test 仍是「无浏览器、秒跑」的纯逻辑断言
- Playwright 加载器：环境变量 → 当前环境 → 本机目录（存在才试）；Windows 绝对路径转 file://；失败时列出尝试过的路径
- 修正 shared/stream.js 顶部注释（</body> 早已不在前端卡正则里）

## 1.9.18 — 2026-12-07

### 维护（状态封装）
- **23 个模块级可变状态收进一个 rt 对象**：挂载记录、流式状态、事件绑定标志、语法高亮补丁、交互状态……以前它们散在 Renderer.js 顶层，改一处要记得清哪些全凭人肉。纯常量（DEFAULTS、MEASURE_SCRIPT、BASE_CSS…）仍留在顶层
- **唯一的复位入口 resetStreamRuntime()**：切聊天、关闭渲染器都走它。之前这些复位散在事件分支里，漏清一个就是一类 bug（「切聊天后最后一楼被当流式」就是 isGenerating 与 streamRawText 没一起清）
- 行为不变：16 项纯逻辑 + 10 项流式夹具 + 9 项主页夹具全部通过

### 说明
- 这次只搬状态、不改流程；真正的行为变化留给以后有真实问题再做

## 1.9.17 — 2026-12-07

### 修复（模型名称显示）
- **改读酒馆的消息元数据**：以前从图标的 title 里切「 - 」拿模型名——模型名自身带「 - 」会被切坏，而且依赖酒馆先把图标画出来。现在优先读 chat[mesid].extra.model（酒馆在生成开始时就写好的真名），图标解析只作为老消息的兜底
- **不再依赖酒馆的「显示模型图标」设置**：那个开关关着时酒馆根本不画图标，我们的功能会静默失效。现在没有图标就挂在时间戳后面，照常显示
- 原生图标缺失时不再因空引用跳过（找不到图标也会正确插入）

### 实测
- 图标开关关闭 + 模型名 deepseek - v3：显示「DeepSeek deepseek - v3」（旧版这里要么不显示，要么截成 v3）
- 图标开关打开 + gpt-4o：原生图标隐藏，显示「GPT gpt-4o」
- 16 项纯逻辑 + 10 项流式夹具均通过

## 1.9.16 — 2026-12-07

### 修复（主页分组）
- **回主页时文件夹不再生成、露出原始聊天列表**：酒馆回主页会重绘 .recentChatList，而我们之前在列表元素上打的「已构建」标记（dataset.stmdBuilt）会留下来；run() 看到标记就直接 return，于是列表停在酒馆的原生样子。现在标记只在「我们的文件夹行还真的在」时才算数，发现行被换掉就重建
- **直接盯住列表本身**：新增列表级观察器（childList），酒馆「就地替换列表内容」也能发现；面板换新节点时观察器自动重挂

### 实测
- 模拟酒馆就地清空列表（保留旧标记）：约 **360ms** 后文件夹自动重建（38 个）
- 本地真实流程（进聊天 → 回主页）文件夹保持正常；16 项纯逻辑断言 + 10 项流式夹具均通过

## 1.9.15 — 2026-12-07

### 启动 / 首屏
- **去掉入口里盲等的 1000ms**：以前 $(document).ready 之后固定等 1 秒才开始初始化设置面板与各模块；扩展设置容器是酒馆 index.html 里的静态节点，脚本执行时通常已经在，现在立刻尝试，缺失时按帧重试（最多约 2 秒）
- **初始化顺序按「谁影响第一屏」重排**：渲染器提到最前（以前排在壁纸取色 ~94ms、滚动条 ~79ms 之后，等于卡片多裸奔约 170ms）；打码、模型名、输入框紧随其后；壁纸取色→滚动条仍在它们之前所需的位置

### 实测（本机，从页面开始计时）
- 初始化开始：4717ms → **3024ms**
- 设置面板出现：4177ms → **3110ms**
- 第一条消息仍在 ~2.1s 渲染，接管窗口从约 2.0s 缩到约 **0.9s**

### 说明
- loading_order 保持 999：实测把它改成 1 并没有让脚本更早执行——脚本执行被酒馆启动时的长任务挡住，排队位置不是瓶颈；保留「最后加载」也是为了让位给其它渲染器
- 剩下的约 0.9s 是酒馆自身启动时主线程被占满造成的，扩展侧无法再提前；除非改用 CSS 级占位（会连带影响普通代码块），暂不做

## 1.9.14 — 2026-12-07

### 性能（按实测只改真正贵的地方）
- **主页分组：观察器回调 0.34ms/次 → 0.004ms/次（约 86 倍）**。以前每次 DOM 变动都在回调里跑两个 `document.querySelector` 全文档扫描（找主页面板、找选择模式）；现在主页面板缓存 + `isConnected` 校验，选择模式用模块内标志
- **渲染器批量扫描**：`getContext()` 与 `#chat` 每批只取一次，分给该批所有消息（以前每条消息各问一次）
- **主页分组：同一角色的并发请求合并**（`fetchTotal` / `fetchAllChats` 共用同一个 Promise），展开与重绘撞在一起时不再重复发请求

### 说明
- **没有做跨模块的「查询总线」**：实测 50 次流式重写，我们所有 MutationObserver 合计 0.5ms，同一场景页面其余观察器（酒馆本体 + 其它扩展）合计 1420ms。为 0.03% 的收益引入共享缓存层，会让「开关互不影响」这条变脆，不值得

## 1.9.13 — 2026-12-07

### 修复（输入框 · 世界书）
- 「世界书」模式改用酒馆官方接口 `loadWorldInfo` / `saveWorldInfo`，不再依赖酒馆助手的 iframe：裸 ST 也能用，换角色、改世界书都会立即跟随，启动不再等 15 秒轮询
- 创建「输入框」条目改用 1.19 的字段（`disable` / `key`），不再写已改名的 `enabled` / `insertionorder` / `secondarykeys`

### 性能 / 体验
- 模型名称：改字体、前缀、覆盖名不再每按一个键就整段聊天重排（250ms 防抖，字号即时生效）；恢复扫描先走廉价查询；删楼后不再套用错位的历史楼层号
- 输入框文案：自定义文案输入 200ms 防抖；样式表扫描按签名缓存，主题不变时直接复用
- 壁纸取色：记录上次取色所用壁纸，壁纸未变直接沿用色值（不再每次解码整张图）；「立即提取」可强制重算
- 主页分组：只给露在外面的文件夹查总数，折叠的等展开时再查；「删除该角色」改为全量删除（确认框数字 = 实际删除数，4 并发）；群聊行不再被 `hidden` 挡住；数字设置改 `change` 触发
- 滚动条 `.stmd-tracked` 只保留当前容器，换容器/关闭时摘掉，不再永久锁死横向滚动

### 修复（打码）
- 替换词 `***` 在 Markdown 前转义，不再变成横线/斜体
- 开关开着时自动沿用上次应用的规则（刷新/重开不再需要重点「应用」）
- 生成中禁止重渲并提示；切换打码方式会重渲一次（模糊能生效）
- `title` / `alt` / `aria-label` 里的真名一起打码（悬停提示不再泄露）

### 修复（渲染器 / 折叠框 / 更新提示）
- 去掉高度过渡，iOS 滚动补偿真正生效；完整文档卡补基础 CSS；单独的 `</body>` 不再触发自动执行；流式卡进 IntersectionObserver；「查看源码」不再被扫描关掉
- 折叠框回收已移除 iframe 的 document 与观察器
- 面板里看过更新说明后，刷新不再重复弹一次

## 1.9.12 — 2026-12-07

### 修复
- **主页分组删聊天改走酒馆自己的流程**：以前直接打 /api/chats/delete，删的如果是当前正打开的聊天，酒馆还停在已删文件上，继续发消息会把文件写回来、界面状态也对不上。现在调用 deleteCharacterChatByName，它会自动换一个聊天并广播 CHAT_DELETED；角色卡已被删时才退回裸接口
- **更新提示兜底**：manifest 的 postUpdate 不是酒馆标准字段，从「扩展管理器」更新时看不到更新说明。现在记住上次看到的版本，版本变了就轻轻提示一次（首次安装不打扰）
- **等世界书 iframe 不再无限轮询**：以前每 100ms 递归找「页面第一个 iframe」，装上前端卡后第一个 iframe 往往不是世界书面板，世界书模式会静默失效；现在只认带 getCurrentCharPrimaryLorebook 的窗口，15 秒超时放弃并记一条日志，关掉开关也会停掉轮询

### 可达性
- 分组头与「详细设置」补上 aria-expanded，键盘/读屏能知道开合状态

## 1.9.11 — 2026-12-07

### 性能（流式渲染）
- **切段不再整条克隆 + 序列化**：以前每 ~90ms 把整条消息的 DOM 深拷贝一遍、再逐段序列化成 HTML 字符串。现在只遍历节点做切分，写 DOM 时才按「节点数 + 长度 + 首尾字符」的签名判断哪一段真的变了，只重建那一段（流式时通常只有最后一段在长）
- **内容没变直接跳过扫描**：我们自己写 DOM 也会触发观察器，以前会被自己的写入再唤起一轮扫描；现在带签名闸门，空跑直接返回
- **切后台不排队**：document.hidden 时不再排扫描

### 维护（不减功能，只减以后要跟着酒馆改的成本）
- 设置面板里 7 套「勾选框 + 详细设置子面板」的复制粘贴收敛成 renderToggleRow()（面板 HTML 结构、id 顺序、文案逐项比对过，完全一致）
- escapeHtml 原来在 5 个模块里各写一份，统一到 modules/util.js
- 删掉两个没人用的模块：CustomCss.js（空壳）、QuickRefresh.js（14 行，并入 script.js）
- 键盘可达性：分组头、刷新、检查更新这三个 role=button 之前只有 click，键盘按不动
- 彻底重装：先删目录再克隆，克隆失败会重试一次，仍失败则明确提示手动安装地址（以前扩展会直接消失）
- 折叠框不再探进本扩展渲染器的 iframe（前端卡里的界面不该被折叠样式侵入）

### 工程
- 加 .gitattributes（* text=auto eol=lf），行尾统一为 LF：之前 Windows 与服务器两端各自写文件，CRLF/LF 来回翻，真改动被「整文件差异」埋掉

## 1.9.10 — 2026-12-07

### 打码：黑框改成文本层（零 DOM）
- 「黑框」不再用 CSS 色块包节点，改成把命中的每个非空白字符换成 \`█\`（空格与换行保留，行内断行位置不变）。和「替换词」一样走渲染前钩子 → 不写 DOM、不产生包装节点
- 结果：三种样式里只有「模糊」需要 DOM（filter 必须落在元素上）；黑框与替换词在流式输出时完全零 DOM 开销
- 原生黑条用的 \`.stmd-mask-bar\` 样式与类一起删掉；面板里该选项改名为「黑框 █」
- 观感差异：宽度按字符数走（等宽字体下拉丁字母可能略宽于原来的色块），换来的是零 DOM

## 1.9.9 — 2026-12-07

### 性能（打码：按「最便宜的层干活」重排）
- **正文（替换词模式）改走酒馆渲染前钩子**：`messageFormatter.addHook`（AFTER_REGEX，纯文本同步返回）。正文在变成 DOM 之前就被替换掉——不写 DOM、不触发重排、不产生包装节点；改的是显示副本，存档不受影响
- **DOM 通道只管名字/楼层**：正文交给钩子后，观察器与扫描直接跳过 `.mes_text`；流式输出时正文每帧重写不再触发扫描
- **头像跟着名字走**：名字命中才把同一张卡里的头像一起打码（触发点从正文命中改成名字命中）
- 黑框 / 模糊必须落在节点上（背景色、filter），这两种样式仍走 DOM

### 说明
- 「替换词」模式现在需要重渲当前聊天才看得到效果（点应用 / 还原时会自动重渲一次）——这是渲染前方案的必要代价
- 酒馆版本没有该钩子时自动退回上一版的 DOM 增量扫描（功能不变，成本略高）

## 1.9.8 — 2026-12-07

### 性能（打码模式）
- **不再每次滚动都扫全页**：以前滚动停 200ms 就对整页每个文本节点跑一次 getBoundingClientRect 判断可见性——一次滚动要几千次强制布局，手机上是主要卡顿源（这一点与选哪种打码样式无关）。现在只在「内容真的变了」时处理变化的那一小块；滚动、改尺寸、开合抽屉都不再触发扫描
- **不再看视口**：打码改的是内容，看不见的地方改了也不影响观感；去掉逐节点布局读取后，一次全量扫描从「几千次强制布局」降到「纯遍历 + 正则」
- **不再观察 class / style 属性**：我们自己的打码就会改这两个属性，以前每打一处都会再触发一次全页重扫
- **切聊天回收记录**：文本节点 / 包装节点 / 头像集合在 CHAT_CHANGED 时清空，挂机换聊天不再慢慢涨内存

### 说明
- 三种打码样式（替换 *** / 黑框 / 模糊）都保留，默认仍是「替换 ***」；这次只动「什么时候扫」，没动样式
- 代价：不再按视口筛选，隐藏面板里的文本也会被改写；对观感没有影响，切回来时已经是打过码的样子

## 1.9.7 — 2026-12-07

### 修复（流式渲染）
- **长回复不再停在 30 秒处**：流式看门狗从「从开始算起 30 秒」改成「多久没有新 token」。以前思考型模型写超 30 秒，到点那刻就被判定「没在生成」，之后 token 继续来却不再扫描、结束事件又被已为 false 的 `isGenerating` 挡掉，正文永久冻在半截。现在真空档 30 秒先把已有内容铺上去，下一个 token 到达时自愈；收尾也不再被挡
- **切聊天不再把最后一楼误当「正在生成」**：`CHAT_CHANGED` 以前借 `setGenerating(false)` 复位，而它必然跑一次 `streamScan(true)`，会在新聊最后一条上凭空建一个流式视图（隐藏原生正文）。现在只做复位
- **流式卡补上源码入口**：`</>` 按钮之前只在就地渲染的卡上有，流式卡没有 → 源码不可达；现在两种卡一致，点开在卡片下方显示代码
- **同一张卡不再叠两个 iframe**：内容变化（编辑 / 滑动 / 重新生成）时旧记录同步移出 `allRecords`，切后台回来不会再给同一个 wrap 挂第二个 iframe（两张卡抢高度）

### 修复（开关关不彻底）
- **关掉「模型名称显示」后不再自己爬起来**：`kick` / `startObservers` / `processIcon` 都补了 enabled 判断；关闭时连轮询定时器一起清
- **换会话模型名不再串台**：历史按楼层号缓存（每个会话从 0 重新编号），`CHAT_CHANGED` 时清空
- **关掉「模型名称显示」不再毁掉原生图标**：还原只恢复显示状态，不清 `innerHTML`
- **关掉「主页按角色分组」立即还原原生列表**：不用再刷新页面
- **关掉「打码模式」真正停手**：观察器 + 滚动/尺寸监听全部解绑（以前是匿名函数，绑了收不回）
- **关掉「全局字体替换」真正清掉注入样式**：以前只停观察器，字体规则还留着
- **关掉「输入框文字替换」解绑 `CHAT_CHANGED`**：反复开关不再叠加处理器

### 修复（滚动条）
- **拖窗口 / 弹键盘不再整页掉帧**：resize 合并到下一帧再测量（以前每个 resize 事件都同步读布局）
- **刷新后未应用的改色不再静默生效**：取色改为跟随设置快照，与透明度同源
- **`stopOverlay` 解绑修正**：resize / visualViewport 监听以前被嵌在 `if (scrollHandler)` 里，可能漏删

### 性能（手机端）
- **删掉「字体哨兵」**：它是常驻 `body` 的 MutationObserver，每次 DOM 变动对全文档跑 6 个选择器；而它加的 `.font-sentinel-target` 规则被同模块 `body *` 的 override 完全覆盖 → 纯浪费（流式输出时最明显）。整块 70 行 + 观察器删除
- **详情折叠框回收 iframe 记录**：消息删除 / 重渲后不再留在 Map 里
- **入口按模块隔离**：单个模块初始化出错不再拖垮设置面板和其它模块（以前一个同步异常 → 面板不插入、后面全不跑，且防重入标志已置位）

### 修复（其它）
- 主页头像兜底地址：`characterImage` 之前返回的是正则字面量 `/characters/`，缩略图失败时永远没有兜底

## 1.9.6 — 2026-12-07

### 界面（苹果专研渲染器设置面板）
- 顶部状态块重做：平台徽标 + 渲染器状态合并成一份 HTML（首屏与运行中刷新共用 `statusHtml()`），非苹果 WebKit 环境多一行提示
- 设置项排版：渲染深度 / 同时存活上限改成「标签 + 输入框 + 单位」一行（层 / 个），下面配小字说明；新增「渲染参数」分组小标题
- 说明文案收短；动作按钮改成原生 `<button>`（重新扫描 / 检测并接管 / 全部卸下）
- 功能、开关与默认值完全不变，只动布局与文案

## 1.9.5 — 2026-12-07

### 修复（流式渲染）
- **生长中的卡不再被误判为已闭合**：酒馆流式时会给 `chat[mesid].mes` 自动补全代码围栏（`public/script.js:3667-3673`，奇数 fence 自动补一个），所以那份文本永远「看起来闭合」。改为使用 `STREAM_TOKEN_RECEIVED` 事件里的原始未平衡文本（该事件在补全之前发出，`:3895` 早于 `:3896`）判定闭合；拿不到时保守地把最后一个块当「还在写」
- **流式期间正文不再掉主题样式**：文字段容器补上 `mes_text` 类，主题挂在 `.mes_text` 上的字体/行距/引用样式继续生效（实测与普通消息的计算样式一致）
- **生成结束不再重建已渲染的卡**：视图保留、不销毁（销毁后就地重渲 = 每张卡重建一次）；消息被编辑/滑动/删除时才交还酒馆原生渲染
- 切段节流到 ~90ms 一次，避免 30fps 下每帧全量解析正文

## 1.9.4 — 2026-12-07

### 流式渲染：卡片回到原位（不再堆到末尾）
- 流式期间改为**接管这条消息的正文渲染**：隐藏酒馆的 `.mes_text`，按「文字段 / 已闭合的前端块」切段渲染，卡片夹在原来的位置（文字 → 卡 → 文字）
- 与酒馆助手（`Streaming.vue` / `StreamingOne.vue`）的机制一致；同样只在块闭合后才换成卡，已渲染的卡在后续片段里不重建
- 只在这条消息**真的出现前端卡之后**才接管正文；消息里没有卡时完全走酒馆原生渲染（风险最小化）
- 编辑消息时自动把正文交还酒馆（显示原生 `.mes_text` 和编辑框），我们的容器隐藏
- 生成结束时把正文交还酒馆、卡片交回归内渲染（结束瞬间每张卡会重排一次）

## 1.9.3 — 2026-12-07

### 流式渲染：块封口即渲染
- AI 边写边渲染：某个 ```html 代码块一封口，立刻渲染成界面；已渲染的卡在后续流式片段里**不再重建**（之前是等整条消息生成完才渲染）
- 实现方式：卡片渲染到 `.mes_text` 的**兄弟节点**（酒馆流式每段会重写 `.mes_text`，写在里面会被连根拔掉）；判定「封口」用原始消息里的围栏配对，不用延时猜测
- 生成结束兜底：模型被截断、没写收官围栏时，结束那一刻把剩下的前端块也渲染掉
- 流式宿主按条清理：消息被编辑/滑动/删除、切聊天时自动作废，交回原位渲染

## 1.9.2 — 2026-12-07

### 打磨（苹果专研渲染器）
- 平台与 CSS 特性检测结果缓存：不再每次高度回调都跑一遍 `CSS.supports`
- 卡片点击转发补齐 `pointerdown` / `pointerup`（之前只补 `click`，滑块、拖拽类组件在只读态按不动）
- 「滚动优先（只读态）」只在触摸设备启用：桌面/鼠标环境保留 iframe 原生交互与 hover
- iframe 增加 sandbox 白名单（`allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock`）：挡不住同源脚本，但能挡住意外把整个酒馆页面导航走
- 挂载排队：每 16ms 最多建一张卡，加载更多历史不再在一帧里连建多个 iframe
- 卡片内脚本报错回传宿主（`window.onerror` / `unhandledrejection` → 控制台警告 + 卡片 title），白屏时能定位

> 切后台释放的 8 秒宽限已在 1.9.1 完成。

## 1.9.1 — 2026-12-07

### 修复（苹果专研渲染器）
- **卡片不再吞掉聊天区滑动**：WKWebView 里 iframe 内的滚动不会冒泡到父页面，卡片一大就滑不动。现在 iframe 默认不接收指针事件（滚动交给聊天区），点一下卡片才激活并把这一下点击转发进去；触摸滚动时自动退回只读
- 卡片右上角新增「</>」按钮：切换显示原始代码（接管后源码默认藏着，之前没有任何入口）
- 生成中途中断/报错/切聊天时，最后一张卡不再永远不渲染（补了兜底复位与 30s 超时）
- 消息删除 / 切聊天 / 酒馆重渲染后回收 iframe 与观察器记录，挂机久了不再慢慢涨内存
- 长聊天只在事件指定的那一楼重新扫描（CHAT_CHANGED / 加载更多才全量），同帧多个事件合并为一次
- 内容哈希改为整段计算：中间内容变了不会再被误判为「没变」
- 卡自带完整 HTML（且 `</body>` 出现在脚本字符串里）时，量高脚本改为 load 后从父页面注入，高度不再停在占位值
- 切后台释放 iframe 加了 8 秒宽限：看一眼通知马上回来不会闪一下
- 卡里用 `vh` 时按出现过的最大比例起步，短卡不再先撑满再缩
- 与酒馆助手渲染器冲突时提示一次，不再静默让位

## 1.9.0 — 2026-12-07

### 苹果专研渲染器（新功能，默认关闭）
- 接管 AI 输出里的「前端卡」（```html 包 `<body>` 的那类），**不注入任何第三方库**（不加载 tailwind / jQuery / Vue / FontAwesome / 远端 log.js）。实测 12 张卡：主线程总耗时 3.5s，酒馆助手渲染器 7.7–9.5s
- **平台自检**：打开功能时自动判断是 iOS/iPadOS/macOS·WebKit 还是别的平台，面板上直接显示识别结果
- **接管流程**（四支）：
  - 苹果 + 已有渲染器在工作 → 提示「建议改用苹果平台专用渲染器替代」，确认后一键关掉它的前端卡渲染并开启我们的
  - 苹果 + 没有渲染器在工作 → 直接开启，不打扰
  - 非苹果 → 先提示「本功能为苹果专研渲染器」并确认，再走上面的流程
  - 取消 → 什么都不改，开关自动弹回
- **只接管渲染**：关别的渲染器时只动它的「前端卡渲染」开关，脚本 / 变量 / API / 宏等功能一概不碰；关掉我们的渲染器会自动把它们恢复成原来的状态（只恢复我们关过、且原本开着的）
- 离屏不挂载（进视口才建 iframe）、离屏释放但保留高度占位（滚动条不跳）、前端卡跳过代码高亮、流式生成期延后渲染最后一条
- **按 WebKit 官方依据补的适配**：
  - iframe 内 `-webkit-text-size-adjust:100%` 关掉 iOS 文字自动放大；每张卡一个 `contain: layout paint style` 容器
  - iframe 内的 ResizeObserver 回调合并到 rAF 再上报（WebKit 官方：回调里改尺寸会二次布局）
  - 卡里出现 `vh` 单位时用父页面可视高度起步再收窄，避免被 220px 占位锁死
  - `content-visibility` 按特性探测注入，且只用于未挂载的占位容器（Safari 18+）
  - 面板直接显示识别结果与内核特性（contain / 离屏跳过 / 滚动锚定）

## 1.8.6 — 2026-12-07

### 性能
- 壁纸取色不再用 4 秒轮询（常驻 `setInterval` 已删）：改为监听酒馆的 `force_set_background` / `chat_id_changed` 事件 + `#bg1`/`#bg_custom`/`.bg` 三个元素的 style/class 观察器；只有壁纸地址真的变化才重新采样，静置时零开销

### 修复
- 黑白/中性壁纸取色偏粉：HSL 对中性色返回 `hue=0(红)`+`s=0`，主色又强制 `max(s, 0.12)`，灰色就被染成粉色（实测纯灰 → `#c0afaf`）。现在中性色（`s<0.05`）不再抬饱和度，灰保持中性
- 重点色新增「色相桶至少占 2% 像素」门槛，避免 JPEG 色度噪声被当成重点色（黑白照片随机出粉/绿）

## 1.8.5 — 2026-12-07

### 滚动条设置面板
- 长竖列改成「顶部核心区 + 四组折叠」：外观 / 位置 / 显示范围 / 性能；组标题右侧直接显示当前值摘要（色条·宽 6、贴右·偏移 0、对话/欢迎界面、时间轴）
- 顶部：模式两格并排、颜色/透明度一行、预览框 150→110px 并移到颜色下面
- 系统模式下自动隐藏「外观/位置/性能」三组；切到自绘自动展开「外观」，切回系统展开「显示范围」
- 「应用/清除样式」吸底：条本身透明，按钮是浅色玻璃药丸 + 深色字，深色/浅色/黑字主题都读得清；「有未应用的改动」缩成小徽标
- 默认只展开「外观」；折叠组独立开合，不联动外层「聊天显示/外观/隐私」手风琴

### 修复
- 「应用」时把上一次的 `appliedSnapshot` 再套进新快照，设置文件连带图片 dataURL 层层膨胀（线上曾到 19 层 / 646KB）→ 快照永远平铺一层
- `_settingsDirty()` 用 `!==` 比较 `whitelistSel` 数组，刷新后常驻「有未应用的改动」→ 改为按值比较


## 1.8.4 — 2026-12-06

- 修复：思维链等滚动区仍能左右拖动 → 任何被跟踪的滚动容器都会加 \`.stmd-tracked\` 并锁 \`overflow-x: clip\`
- 修复：柏宝箱（CodeMirror）的 CSS 编辑框被当成滚动区，导致内容被挤压、滑块跑到左边 → 编辑器类容器不再被认领
- 验收新增 ACC-20（编辑器不被认领）、ACC-21（思维链类容器锁横向）

## 1.8.3 — 2026-12-06

- 滚动条「文字/符号」材质的内容输入框改为多行，**支持回车换行**
  - 横排材质：回车 = 折行（滑块变高）
  - 竖排材质：回车 = 折列（滑块变宽）
  - 行数、每行字数都不设限，尺寸由「大小」自己调

> 版本号规则见 [VERSIONING.md](VERSIONING.md)。
> 1.8.3 ~ 1.21.x 是开发期内部构建号，已并入下面 1.8.2 这一条，不再单独保留。

## 1.8.2 — 2026-12-05（本轮正式发布）

> 开发期间内部用过 1.8.3 ~ 1.21.x 的构建号，这里统一收敛为 1.8.2。

### 滚动条美化
- **自绘滚动条**：宽度 / 圆角 / 空心 / 最短长度、贴左（左手）/ 贴右、位置偏移（正值=向右）、命中区可拖动
- **材质四种**：色条 / 文字或任意符号（横排竖排、四方向）/ 图片 / SVG；「大小」按 px 或倍率，始终等比
- 统一颜色与透明度对色条 / 文字 / SVG 生效（图片不上色）
- 滚动时出现、停手约 0.9s 淡出
- **iOS 用滚动时间轴**（合成器驱动，JS 不参与定位）：容器内 sticky 轨道 + scroll(nearest)，
  真机上位置不再跳、不再滞后；不支持的内核自动退回固定浮层 + 自适应补间
- 时间线判定改为多档重试（250/1000/3000ms），并把「假活」的 DocumentTimeline 判为失败
- 贴边不再导致容器左右滑动（锁定横向滚动 + 命中区只往内扩 + 位置钳制）
- 预览与真实渲染共用同一套几何（贴边方向、材质盒尺寸一致）

### 面板与语义
- 改设置只影响预览，点「应用」才全局生效；**没点应用的改动刷新后不生效**，并保留「有未应用的改动」提示
- 文字材质盒子 = 文字自然尺寸（横排是短宽标签，字不再被裁）
- 删除了已经失效的「对齐」控件

### 其他模块
- **模型名称显示**：进入慢会话时按页面捕获规则重试（400/1500/4000ms）+ 事件钩子 + subtree 观察，
  不再因为消息分批渲染而漏注入

### 调试与自检
- 滚动条面板底部新增「调试与自检」折叠：调试 HUD（帧率/时间线状态）、设备自检（屏上 ✓/✗ 断言清单）
- 自检覆盖：路径、时间线、贴边、不横拖、行程、映射、材质盒、模型名称；不适用时显示 ·，不再误报 ✗


## 1.7.1 — 输入框文案与主题伪元素兼容修复

- 没有可显示的文案时不再写入内置兜底句（"输入想发送的消息…"），把输入框交回主题 / 酒馆自己显示
- 命中主题用伪元素绘制输入框标语时：
  - 规则用 `content: var(--x)` 承载文案的，改为只写这个变量，主题的字体、字距、定位、动画与轮换全部保留
  - 只有 `content` 是写死字符串时才覆写该规则
- 查找伪元素规则时递归进入 `@media` / `@supports` / `@container`，并跳过插件自己注入的样式
- 主题自定义 CSS 通常比插件更晚注入：初始化后延迟补跑几次，并监听 `<head>` 新增样式再跑一次
- 文案字符串改用合法的 CSS 字符串字面量，修复引号 / 折行导致 `content` 失效的问题
- 保留「强行显示」行为：有用户需要的主题会把占位符设成透明，这里依然显示出来


## 1.7.0 — 首个正式版

把 1.6.0 起的 25 次迭代整理为一个正式版本。

### 主页文件夹
- 最近聊天按角色聚合成文件夹，可展开、收起、置顶、删除
- 「展开更多」与滚到底分页加载，显示「已显示 / 总数」进度
- 懒渲染：收起时不创建聊天行，展开只渲染第一页
- 文件夹展开后首行提供「+ 创建新聊天」
- 删除支持两种模式：整个文件夹 / 逐条勾选（勾选区有整行高度的触摸区）
- 多选操作条吸顶跟随，删除为深红强调色，其余颜色继承主题

### 打码模式
- 正则规则，支持 `{{char}}` / `{{user}}` 宏（自动展开为角色名、人设名）
- 三种样式：替换文字 / 模糊 / 黑条；黑条只覆盖命中的片段
- 可选头像跟随规则
- 只处理可视区域；滚动、展开文件夹、切换页面后自动补跑

### 其他功能
- 全局字体：IndexedDB 存储 + 跨设备同步 + 懒加载
- 检查更新（多镜像回退）+ 更新后提示刷新
- 设置面板分组折叠、互斥选项分段按钮、未启用项淡显
- 模型名称显示、输入框替换、折叠框收起等既有功能保持

### 关键修复
- 打码：黑条透出文字阴影、展开文件夹后不生效、整体覆盖而非片段、`{{user}}` 未展开、黑条模式头像不跟随
- 文件夹：收起后内容残留、删除后列表不刷新、删空后留下空壳
- 主题适配：所有选择器收敛到 `stmd-` 前缀，隐藏规则加 `!important`，不写死颜色与像素宽度
## 1.6.25

- 删空一个文件夹后，自动移除该文件夹（不再留下空壳）
## 1.6.24

- 修复删除后列表不刷新：删除成功即从界面移除对应行（酒馆不会替我们重新拉取列表）
- 多选删除后自动退出选择模式
- 「创建新聊天」条的上下间距改为对称，居中于文件夹边缘与首行之间
## 1.6.23

- 修复文件夹多选删除不生效：改为直接调用 /api/chats/delete，不再依赖角色索引
- 修复「删除整个文件夹」同样受索引影响的问题
- 去掉操作条上多余的正文颜色覆盖，文字自动继承主题
## 1.6.22

- 多选操作条改为纯比例布局，不再写死像素宽度，适配窄屏与 iPad
- 文字颜色改用主题正文色，「删除」固定为深红（可用 --stmd-danger 覆盖）并保留白字
- 勾选触摸区与行内边距改用 rem，随字号缩放
## 1.6.21

- 多选删除：勾选触摸区扩大到整行高度（46px 宽），更容易点中
- 「创建新聊天」条与下方内容、文件夹边缘的间距微调
- 多选操作条改为吸顶浮动，列表滚动时始终可见
- 操作条按钮平分宽度，「删除」使用强调色并置于左侧
## 1.6.20

- 文件夹展开后首行新增「+ 创建新聊天」，直接为该角色新建并进入聊天
- 文件夹删除改为两种模式：删除整个文件夹 / 选择要删除的聊天（逐条勾选）
## 1.6.19

- 主页文件夹改为懒渲染：收起时不再预先创建聊天行，展开时只渲染第一页，滚到底再补
- 显著减少主页 DOM 节点数，缓解 iOS 上大面板背景模糊被 WebKit 丢弃的问题
## 1.6.18

- 修复滑动聊天记录后新露出的内容没有打码的问题（滚动事件不冒泡，改为捕获阶段监听）
## 1.6.17

- 修复收起「展开更多」后，已经展开的文件夹内容仍然留在屏幕上的问题（文件夹头与内容体现在一起隐藏）
## 1.6.16

- {{user}} 现在会展开为当前用户名与所有人设名（此前只读 name1，未选人设时会失效）
- 修复黑条/模糊模式下「头像跟随规则」不生效的问题（头像在节点插入页面前就被查找了）
## 1.6.15

- 修复黑条/模糊把整段文字盖住的问题：现在只覆盖正则命中的那一段，其余内容正常显示
## 1.6.14

- 修复展开文件夹后内部聊天没有打码的问题（展开只改 class，不产生 DOM 变动）
- 打码监听增加属性变化与显式的布局变化事件
## 1.6.13

- 修复黑条挡不住文字阴影的问题（透明文字仍会绘制 text-shadow，导致彩色光晕透出）
- 黑条同时压制描边与框阴影
## 1.6.12

- 修复黑条/模糊模式：现在会盖住原文，不再显示替换文本
- 支持 {{char}} / {{user}} 宏：自动展开为当前角色名与人设名后再匹配
- 修复「还原」只清除头像不恢复文字的问题
- 切换打码方式后立即按新方式重绘
## 1.6.11

- 修复主页设置里「初始显示的角色数量」前多出来的假复选框
- 未启用的功能行与未启用的分组标题改为淡显，便于一眼区分
## 1.6.10

- 设置分组按启用状态排序：启用中的分组排前面，未启用的沉底
- 未启用的分组超过两个时，折叠进「停用功能」抽屉，面板不会越拉越长
- 模型名称显示的「显示模式」改成一行分段按钮（常规 / 仅图标 / 仅关键词）
## 1.6.9

- 设置面板按 聊天显示 / 外观 / 隐私 / 主页 分组，手风琴式展开（开一个自动收其他），并记住上次打开的分组
- 互斥选项改为一行内的分段按钮（打码方式、头像处理），点哪个只切哪个
## 1.6.8

- 更新完成后弹出可选提示：立即刷新 / 稍后（由发布版本在 manifest 的 postUpdate 决定是否弹出）
- 同一版本只提醒一次；选择「稍后」不会强制刷新
- 说明：网页脚本无法清理浏览器缓存，但扩展脚本本身是 max-age=0，普通刷新即可拿到新文件
## 1.6.7

- 打码规则改为条目式：左侧要匹配的内容/正则，右侧替换文本，可增删条目
- 打码必须点「应用」才生效，输入过程中不会重绘页面
- 后台重跑只用「应用」时的规则快照，编辑中的草稿不会漏到界面上
- 头像处理三选一：跟随规则 / 全局模糊 / 不模糊
## 1.6.6

- 新增「打码模式」：按正则规则替换屏幕可见范围内的文字，并可模糊头像
  - 支持替换为 ***、模糊、黑条三种方式
  - 只处理当前屏幕可见内容，页面变化稳定后再执行一次
  - 关闭后原文完整还原
- 文件夹的聊天数量移到名称下一行，长名字不再挤掉数量
- 版本检查增加 jsDelivr / gcore 镜像回退
## 1.6.4

- 新增「检查更新」按钮（小美化集设置页右上角的云朵图标）
  - 自动比较本地与远程版本号，不一致时弹窗确认
  - 直接更新失败（例如目录里有本地改动）时可选择彻底重装：删除目录后重新克隆，同时清掉残留
- 主页「最近聊天」改为按角色分组
  - 每个角色一个文件夹，显示全部聊天数量
  - 展开后按默认记录样式列出该角色的聊天，滚到底自动加载更多
  - 滚动时显示 已显示/总数 进度，停下几秒后渐隐
  - 文件夹与聊天都支持置顶（聊天仅在所属文件夹内置顶）
  - 文件夹支持删除该角色的全部聊天
  - 保留原生「展开更多」按钮，用于显示更多角色文件夹
  - 群聊保留酒馆原始记录行

## 1.6.3

- 字体数据改存 IndexedDB，设置文件不再膨胀（实测 15MB → 2.9MB）
- 字体按需加载，未使用的字体不再随启动下载
- 字体支持跨设备同步（存放于服务器 user/files）
- 未置顶的图钉半透明显示

## 1.6.2

- 主页按角色分组（初版）
