# 浏览器回归测试（需要本地酒馆沙箱）

这些不是 `npm run verify` / CI 的一部分：它们要加载真的酒馆、真 DOM、真缓存，跑在本地沙箱上。
重点覆盖「单个模块单测看不出来、但真实操作会翻车」的路径。

## 跑之前

- 本地酒馆已在 `http://127.0.0.1:8001` 运行（`D:\AI\Work\st-sandbox\SillyTavern`，`node server.js`）。
- 扩展目录已经同步了当前构建（在 `小美化集` 下 `node ..\发布工具\run.mjs verify`，把构建产物复制到沙箱的
  `data/default-user/extensions/ST-Model-Display`）。
- 沙箱里至少有一个角色（脚本用 `characters[0]`，会打开它的一个聊天）和一本世界书（用 `world_names[0]`）。
- **只对沙箱跑**：脚本会改写沙箱里的测试正则（`stmd-regression-*`）、角色描述、用户人设和第一本世界书的内容。
- 可选环境变量 `STMD_REGRESSION_URL`（默认 `http://127.0.0.1:8001/`）。
- 浏览器：复用 `test/playwright-loader.mjs` 和本机 Chrome（`D:/chrome-win/chrome.exe`，没有则用系统 Edge/Chromium）。

## 运行

```powershell
cd D:\ZhuSun\项目\ST\插件\小美化集
npm run test:regression
```

## 覆盖

`batch-save.mjs`：

1. **正则批量开关**：拨关闭 → 内存 `script.disabled` 立刻变（不是只记界面）→ 拖动排序后不回弹（1.19.86 的回归）→ 关面板才统一应用并 toast。
2. **人设批量保存**：角色编辑停 1.25 秒没有 `/api/characters/edit`；用户人设 input 不立刻改模型；`flush()` 后角色保存一次、用户人设模型生效。
3. **世界书批量保存**：停 1.3 秒后 `/api/worldinfo/edit` 被挂起、pending 里是当前书名；失焦后只补发一次并清空 pending。
4. **小优化集源码补丁 `regex-disabled-no-reload`**：沙箱已物化这个补丁时，编辑关闭的正则行不重建聊天 DOM、不发 `/api/chats/get`。**没有物化时这一段自动 skip**（锚点/物化本身由后端 `tools/test-materialize.mjs` 与 `audit-originals.mjs` 覆盖）。

说明：源码补丁这段只自动化了「编辑关闭的正则」；「拖动只动关闭条目不 reload、启用顺序变了才 reload」和「apply/不 apply 开关」仍是用后端物化测试 + 人工 WebKit 脚本验证过的，未并入这个入口。
