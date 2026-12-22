# 按模块拆的文案表

每个 `*.js` 文件只放一个模块的界面文案（key → `{ zh, en }`），文件名 = key 的前缀（namespace）。
改哪个模块的文案，就改对应文件；新增模块时在这里加一个文件，再到 `modules/shared/messages.js` 里 import 并展开进 `MESSAGES`。
`test/run.mjs` 会检查：没有重复 key、没有漏 import、key 前缀和文件名一致、每条中英文非空且占位符一致。

**复数**：调用 `t('x', { count: n })` 时，`t()` 会用 `Intl.PluralRules` 按当前英文 locale 找 `x.one` / `x.few` / `x.many` 等变体（没有就退回 `x` 本身）。所以英文单数不一样时，在同文件加一条 `<key>.one`（`zh` 仍写原中文，`en` 写单数句子），例如 `betaRender.groupCount` + `betaRender.groupCount.one`。中文只有 `other` 类别，直接用原句。

| 文案文件 | 来源模块 |
|---|---|
| `beta.js` | `modules/Beta.js` |
| `betaConstants.js` | `modules/beta/constants.js` |
| `betaDevtools.js` | `modules/beta/Devtools.js` |
| `betaFeatures.js` | `modules/beta/features.js` |
| `betaPanels.js` | `modules/beta/panels.js` |
| `betaPatches.js` | 补丁文案的唯一来源：按补丁 id 存 `title` / `why` / `fix` 中英文（覆盖 ios / perf / logo 三组，后端 meta 只留技术字段） |
| `betaRender.js` | `modules/beta/render.js` |
| `boot.js` | `modules/Boot.js` |
| `characterDeleteWorldbook.js` | `modules/CharacterDeleteWorldbook.js` |
| `chatRecords.js` | `modules/ChatRecords.js` |
| `common.js` | `旧 common.*（各模块共用）` |
| `dayNight.js` | `modules/DayNight.js` |
| `detailsFold.js` | `modules/DetailsFold.js` |
| `globalChatSearch.js` | `modules/GlobalChatSearch.js` |
| `globalFont.js` | `modules/GlobalFont.js` |
| `modelDisplay.js` | `modules/ModelDisplay.js` |
| `perfLog.js` | `modules/PerfLog.js` |
| `personaBranch.js` | `modules/PersonaBranch.js` |
| `phoneContacts.js` | `modules/PhoneContacts.js` |
| `placeholder.js` | `modules/Placeholder.js` |
| `platform.js` | `modules/Platform.js` |
| `presetCollapse.js` | `modules/PresetCollapse.js` |
| `presetDrag.js` | `modules/PresetDrag.js` |
| `presetGroups.js` | `modules/PresetGroups.js` |
| `presetSafety.js` | `modules/PresetSafety.js` |
| `privacyMask.js` | `modules/PrivacyMask.js` |
| `promptViewer.js` | `modules/PromptViewer.js` |
| `recentFolders.js` | `modules/RecentFolders.js` |
| `regexGroups.js` | `modules/RegexGroups.js` |
| `renderer.js` | `modules/Renderer.js` |
| `rendererTakeover.js` | `modules/RendererTakeover.js` |
| `resumeGen.js` | `modules/ResumeGen.js` |
| `sPresetExtras.js` | `modules/SPresetExtras.js` |
| `script.js` | `script.js` |
| `scrollbarCore.js` | `modules/scrollbar/core.js` |
| `scrollbarDebug.js` | `modules/scrollbar/debug.js` |
| `scrollbarSettings.js` | `modules/scrollbar/settings.js` |
| `settingsCache.js` | `modules/SettingsCache.js` |
| `sharedPersonaBranch.js` | `modules/shared/persona-branch.js` |
| `tavernAudio.js` | `modules/TavernAudio.js` |
| `tavernHelper.js` | `modules/shared/tavern-helper.js` |
| `tavernOptimize.js` | `modules/TavernOptimize.js` |
| `themeColor.js` | `modules/ThemeColor.js` |
| `updater.js` | `modules/Updater.js` |
| `worldInfo.js` | `modules/WorldInfoFold.js` |
| `worldInfoDrag.js` | `modules/WorldInfoDrag.js` |
| `worldInfoFold.js` | `modules/WorldInfoFold.js` |
| `worldInfoFolders.js` | `modules/WorldInfoFolders.js` |
| `worldInfoGroups.js` | `modules/WorldInfoGroups.js` |
| `worldInfoToolbar.js` | `modules/WorldInfoToolbar.js` |
| `worldInfoUi.js` | `modules/WorldInfoUI.js` |
