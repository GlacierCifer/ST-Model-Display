# 按语言 + 按模块拆的文案

```
modules/messages/zh/<namespace>.json   # 唯一手写源；平时只改这里
modules/messages/en/<namespace>.json   # 英文；新增 key 由同步脚本自动填中文占位
```

文件名 = key 的前缀（namespace），每个文件只放一个模块的界面文案（key → 字符串）。
新增模块：在 `zh/` 和 `en/` 各加一个同名 json；`build.mjs` 会合并成 `locales/<locale>.json`。
运行时只 fetch 当前 locale 的那一份，不加载其它语言包。

**平时怎么加/改文案：**

1. 只改 `modules/messages/zh/<namespace>.json`（新 key 写中文）。
2. 跑 `npm run i18n:watch`（或手动 `npm run i18n:sync`）：脚本把新增 key 同步到 `en/` 的对应位置，值先复制中文；已有英文译文不会被覆盖。
3. 功能告一段落后 `npm run i18n:check`：会列出缺 key、占位符不一致、英文文件里仍是中文的条目；也可以直接搜 `modules/messages/en/` 里的中文。
4. 新建第三种语言：`node scripts/i18n-sync.mjs --init ja`（全部先复制中文），然后翻译 `ja/`；`build.mjs` 会自动把 `ja` 打进 `locales/ja.json` 并加入可识别 locale。

同步脚本在 `scripts/i18n-sync.mjs`，只是开发工具，不参与酒馆运行。它会记录每个 key 上次确认时的中文/目标文案 hash 到 `modules/messages/.i18n-state.json`（要提交）：

- 中文改了但英文没改：`i18n:sync` 会提示「待复核」、`i18n:check` 会报错；**不会自动覆盖旧英文**。
- 你把英文改好后，下一次 `i18n:sync` 会自动刷新基线、解除过期标记。
- 如果中文只是措辞微调、旧英文仍然适用：人工确认后跑 `npm run i18n:accept`（等价于 `--accept-stale`），只刷新基线、不改英文。
- `.i18n-state.json` 是脚本生成的状态文件，不要手改；`i18n:watch` 同时监听 zh 和目标语言目录，保存英文后会自动更新状态。

`test/run.mjs` 会检查：zh/en 模块文件同名、key 集合一致、无重复 key、key 前缀 = 文件名、每条非空、占位符一致、英文无 CJK。

**复数**：调用 `t('x', { count: n })` 时，`t()` 会用 `Intl.PluralRules` 按当前 locale 找 `x.one` / `x.few` / `x.many` 等变体（没有就退回 `x` 本身）。英文单数不一样时，在 `zh/<ns>.json` 和 `en/<ns>.json` 都加 `<key>.one`（zh 同原中文，en 写单数句子）；例如 `betaRender.groupCount` + `betaRender.groupCount.one`。中文只有 `other` 类别，直接用原句。

| 文案文件 | 来源模块 |
|---|---|
| `beta.json` | `modules/Beta.js` |
| `betaConstants.json` | `modules/beta/constants.js` |
| `betaDevtools.json` | `modules/beta/Devtools.js` |
| `betaFeatures.json` | `modules/beta/features.js` |
| `betaPanels.json` | `modules/beta/panels.js` |
| `betaPatches.json` | 补丁文案的唯一来源：按补丁 id 存 `title` / `why` / `fix` 中英文（覆盖 ios / perf / logo 三组，后端 meta 只留技术字段） |
| `betaRender.json` | `modules/beta/render.js` |
| `boot.json` | `modules/Boot.js` |
| `characterDeleteWorldbook.json` | `modules/CharacterDeleteWorldbook.js` |
| `chatRecords.json` | `modules/ChatRecords.js` |
| `common.json` | `旧 common.*（各模块共用）` |
| `dayNight.json` | `modules/DayNight.js` |
| `detailsFold.json` | `modules/DetailsFold.js` |
| `globalChatSearch.json` | `modules/GlobalChatSearch.js` |
| `globalFont.json` | `modules/GlobalFont.js` |
| `modelDisplay.json` | `modules/ModelDisplay.js` |
| `perfLog.json` | `modules/PerfLog.js` |
| `personaBranch.json` | `modules/PersonaBranch.js` |
| `phoneContacts.json` | `modules/PhoneContacts.js` |
| `placeholder.json` | `modules/Placeholder.js` |
| `platform.json` | `modules/Platform.js` |
| `presetCollapse.json` | `modules/PresetCollapse.js` |
| `presetDrag.json` | `modules/PresetDrag.js` |
| `presetGroups.json` | `modules/PresetGroups.js` |
| `presetSafety.json` | `modules/PresetSafety.js` |
| `privacyMask.json` | `modules/PrivacyMask.js` |
| `promptViewer.json` | `modules/PromptViewer.js` |
| `recentFolders.json` | `modules/RecentFolders.js` |
| `regexGroups.json` | `modules/RegexGroups.js` |
| `regexBatch.json` | `modules/RegexBatch.js` |
| `editBatch.json` | `modules/EditBatch.js` |
| `worldInfoBatch.json` | `modules/WorldInfoBatch.js` |
| `renderer.json` | `modules/Renderer.js` |
| `rendererTakeover.json` | `modules/RendererTakeover.js` |
| `resumeGen.json` | `modules/ResumeGen.js` |
| `sPresetExtras.json` | `modules/SPresetExtras.js` |
| `script.json` | `script.js` |
| `scrollbarCore.json` | `modules/scrollbar/core.js` |
| `scrollbarDebug.json` | `modules/scrollbar/debug.js` |
| `scrollbarSettings.json` | `modules/scrollbar/settings.js` |
| `settingsCache.json` | `modules/SettingsCache.js` |
| `sharedPersonaBranch.json` | `modules/shared/persona-branch.js` |
| `tavernAudio.json` | `modules/TavernAudio.js` |
| `tavernHelper.json` | `modules/shared/tavern-helper.js` |
| `tavernOptimize.json` | `modules/TavernOptimize.js` |
| `themeColor.json` | `modules/ThemeColor.js` |
| `updater.json` | `modules/Updater.js` |
| `worldInfo.json` | `modules/WorldInfoFold.js` |
| `worldInfoDrag.json` | `modules/WorldInfoDrag.js` |
| `worldInfoFold.json` | `modules/WorldInfoFold.js` |
| `worldInfoFolders.json` | `modules/WorldInfoFolders.js` |
| `worldInfoGroups.json` | `modules/WorldInfoGroups.js` |
| `worldInfoToolbar.json` | `modules/WorldInfoToolbar.js` |
| `worldInfoUi.json` | `modules/WorldInfoUI.js` |
