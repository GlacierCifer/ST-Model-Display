# 批量延迟保存 · 硬规则

这份文档来自 1.19.84–1.19.87 的几次真 bug 复盘。以后再给「输入很重、想延后保存/渲染」的功能做批量，
先读这一页。

## 一句话

**先改数据，再延迟副作用。**

可以延迟的只有「落盘 / reloadCurrentChat / 重建列表」这类贵操作；**不能把“将来才写数据”当成延迟**。
内存里的规范数据必须立刻跟上用户最后一次输入。

## 为什么

1.19.84 的正则批量开关一开始只记 `pending`，等关面板才写 `script.disabled`。
结果用户关掉一个正则、又拖动排序——拖动自己的 `loadRegexScripts()` 按**旧的** `disabled` 重画列表：
刚关闭的条目看起来又被开启了；好在我们仍记得 pending，关面板后会写回，但界面已经和数据不同步。
（1.19.86 修复。）

根因不是拖动，是**规范数据落后于界面**：只要有任何别的入口提前把列表/对象读一遍，pending 就过期了。

## 当前各模块的做法（对照）

| 模块 | 规范数据 | 输入时做什么 | 延迟什么 | flush 时机 |
|---|---|---|---|---|
| `RegexBatch.js` | `script.disabled`（ScriptsByType 里面的对象） | 捕获 `.disable_regex` input / 开关图标点击后**立刻写 `script.disabled`** | `saveScriptsByType` + `reloadCurrentChat` | 关闭正则面板 / 扩展抽屉时统一做；toast 一次 |
| `WorldInfoBatch.js` | `worldInfoCache`（酒馆 input handler 自己写） | 不拦 input；只把防抖后的 `/api/worldinfo/edit` 请求挂起 | 整本世界书落盘 | 离开条目区 / 切书（先补旧书）/ 收面板 / 页面隐藏 |
| `EditBatch.js`（角色） | `#form_create` 的 DOM 表单字段 | 不拦 input；只拦 `saveCharacterDebounced` 发起的 jQuery trigger | 整张角色卡 POST + getOneCharacter | 离开 `#form_create` / 页面隐藏；用户自己点 Save 不拦 |
| `EditBatch.js`（用户人设） | `#persona_description` 的 DOM 输入框；模型 `power_user.persona_description` | input 先记 pending（**不回写半份模型**） | 让酒馆的 `onPersonaDescriptionInput` 到失焦才跑一次 | 失焦时 dispatch 一次 input，模型、token 数、PERSONA_UPDATED 一起正常走 |

最后一行是例外：表单型编辑的规范来源是 DOM，不能在打字中途写一份“半成品”到 `power_user`（会触发整份设置保存和 token 计数）。
这类要么全不读，要么离开时走一次原 handler。

## 复查清单（新做批量前逐条问）

- [ ] **规范数据是谁？** 内存对象 / cache / DOM 表单？输入后它是否已经是最新？
- [ ] 如果另有操作会读规范数据重画（`loadRegexScripts`、render、缓存读取、切条目……），它能不能读到旧值？能就不合格。
- [ ] 延迟的只有贵操作吗？是否把「写数据」也延迟了？
- [ ] 有没有「只存 pending、不写数据」的分支？通常这就是 bug 温床。
- [ ] pending 的 flush 时机齐不齐：失焦 / 切换对象 / 收起面板 / `visibilitychange` / `pagehide` / 关闭功能开关。
- [ ] 其他操作触发重画前，pending 会怎样？要么 flush，要么保证规范数据已经最新。
- [ ] 「立即保存」的路径还通吗？（例如重命名/导入/我们自己的旧代码）是否被挂起的 fetch 或 trigger 卡住。
- [ ] 用开关关掉这项功能时，是否等价于没打过这段代码？
- [ ] 错了会怎样：**界面错 / 数据被提前保存成旧值 / 真正丢用户改动**，哪一种？回滚和安全出口在哪？
- [ ] 加一条回归：至少测「输入 → 别的操作触发重画 → 再看状态」和「离开后只保存/重载一次」。

## 相关回归

- `npm run test:regression`（本地沙箱，`test/regression/`）：覆盖 1.19.84 的正则批量、1.19.86 的翻转 bug、1.19.85 的人设/世界书、1.19.87 的源码补丁。
- `npm run verify`：单测 / typecheck / UI 夹具 / i18n / build（不连酒馆，不含回归浏览器）。
- `verify:backend`：源补丁锚点审计 + 物化/还原（`tools/test-materialize.mjs`）。
