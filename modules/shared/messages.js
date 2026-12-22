/**
 * 小美化集 · 文案入口（t / currentLocale）
 *
 * 界面文案按模块拆在 `modules/messages/<namespace>.js`：一个模块一个文件，key 前缀就是文件名。
 * 要改哪个模块的文案，直接改对应文件；新增模块就加一个新文件，并在下面 import + 展开进 MESSAGES。
 *
 *   - 每条是 key → { zh, en }；原位置只写 t('模块.用途');
 *   - 带数字/变量的句子用 {name} 占位，调用方传变量；`{{内容}}` 这种双花括号是字面示例，不算占位符；
 *   - 英文 locale（startsWith('en')）取 en，其它 locale 取 zh；
 *   - 不转义 HTML：纯文本用 textContent，HTML 模板里只放可信的固定文案，用户数据先 escapeHtml；
 *   - 不要在模块顶层调用 t() 缓存结果（locale 可能切换），在渲染时取值或用 getter。
 * test/run.mjs 会检查每条中英文齐全、占位符一致、fragment 无重复 key 且全部并入 MESSAGES，
 * 并扫描源码里是否还有散落的中文界面文案。
 */

import beta from '../messages/beta.js';
import betaConstants from '../messages/betaConstants.js';
import betaDevtools from '../messages/betaDevtools.js';
import betaFeatures from '../messages/betaFeatures.js';
import betaPanels from '../messages/betaPanels.js';
import betaPatches from '../messages/betaPatches.js';
import betaRender from '../messages/betaRender.js';
import boot from '../messages/boot.js';
import characterDeleteWorldbook from '../messages/characterDeleteWorldbook.js';
import chatRecords from '../messages/chatRecords.js';
import common from '../messages/common.js';
import dayNight from '../messages/dayNight.js';
import detailsFold from '../messages/detailsFold.js';
import globalChatSearch from '../messages/globalChatSearch.js';
import globalFont from '../messages/globalFont.js';
import modelDisplay from '../messages/modelDisplay.js';
import perfLog from '../messages/perfLog.js';
import personaBranch from '../messages/personaBranch.js';
import phoneContacts from '../messages/phoneContacts.js';
import placeholder from '../messages/placeholder.js';
import platform from '../messages/platform.js';
import presetCollapse from '../messages/presetCollapse.js';
import presetDrag from '../messages/presetDrag.js';
import presetGroups from '../messages/presetGroups.js';
import presetSafety from '../messages/presetSafety.js';
import privacyMask from '../messages/privacyMask.js';
import promptViewer from '../messages/promptViewer.js';
import recentFolders from '../messages/recentFolders.js';
import regexGroups from '../messages/regexGroups.js';
import renderer from '../messages/renderer.js';
import rendererTakeover from '../messages/rendererTakeover.js';
import resumeGen from '../messages/resumeGen.js';
import sPresetExtras from '../messages/sPresetExtras.js';
import script from '../messages/script.js';
import scrollbarCore from '../messages/scrollbarCore.js';
import scrollbarDebug from '../messages/scrollbarDebug.js';
import scrollbarSettings from '../messages/scrollbarSettings.js';
import settingsCache from '../messages/settingsCache.js';
import sharedPersonaBranch from '../messages/sharedPersonaBranch.js';
import tavernAudio from '../messages/tavernAudio.js';
import tavernHelper from '../messages/tavernHelper.js';
import tavernOptimize from '../messages/tavernOptimize.js';
import themeColor from '../messages/themeColor.js';
import updater from '../messages/updater.js';
import worldInfo from '../messages/worldInfo.js';
import worldInfoDrag from '../messages/worldInfoDrag.js';
import worldInfoFold from '../messages/worldInfoFold.js';
import worldInfoFolders from '../messages/worldInfoFolders.js';
import worldInfoGroups from '../messages/worldInfoGroups.js';
import worldInfoToolbar from '../messages/worldInfoToolbar.js';
import worldInfoUi from '../messages/worldInfoUi.js';

export const MESSAGES = {
    ...beta,
    ...betaConstants,
    ...betaDevtools,
    ...betaFeatures,
    ...betaPanels,
    ...betaPatches,
    ...betaRender,
    ...boot,
    ...characterDeleteWorldbook,
    ...chatRecords,
    ...common,
    ...dayNight,
    ...detailsFold,
    ...globalChatSearch,
    ...globalFont,
    ...modelDisplay,
    ...perfLog,
    ...personaBranch,
    ...phoneContacts,
    ...placeholder,
    ...platform,
    ...presetCollapse,
    ...presetDrag,
    ...presetGroups,
    ...presetSafety,
    ...privacyMask,
    ...promptViewer,
    ...recentFolders,
    ...regexGroups,
    ...renderer,
    ...rendererTakeover,
    ...resumeGen,
    ...sPresetExtras,
    ...script,
    ...scrollbarCore,
    ...scrollbarDebug,
    ...scrollbarSettings,
    ...settingsCache,
    ...sharedPersonaBranch,
    ...tavernAudio,
    ...tavernHelper,
    ...tavernOptimize,
    ...themeColor,
    ...updater,
    ...worldInfo,
    ...worldInfoDrag,
    ...worldInfoFold,
    ...worldInfoFolders,
    ...worldInfoGroups,
    ...worldInfoToolbar,
    ...worldInfoUi,
};

let warnedMissing = false;

function locale() {
    try {
        return String(globalThis.SillyTavern?.getContext?.()?.getCurrentLocale?.() || '').toLowerCase();
    } catch {
        return '';
    }
}

/** 当前酒馆 locale（小写）；消息系统与日期/数字格式共用，未设置时返回空串。 */
export function currentLocale() {
    return locale();
}

/** 读当前语言下的一条文案。未知的 key 返回 key 本身，方便在界面上立刻发现（测试也会检查）。 */
export function t(key, vars = {}) {
    const entry = MESSAGES[key];
    if (!entry) {
        if (!warnedMissing && typeof console !== 'undefined') {
            warnedMissing = true;
            console.warn('[stmd messages] missing message key:', key);
        }
        return String(key);
    }
    const text = locale().startsWith('en') ? entry.en : entry.zh;
    // 单花括号才是我们的占位符；`{{内容}}` 这种双花括号是文案里的字面示例。
    return String(text).replace(/(?<!\{)\{(\w+)\}(?!\})/g, (whole, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
    ));
}
