/**
 * 小美化集 · 文案入口（t / currentLocale）
 *
 * 界面文案按模块拆在 `modules/messages/<namespace>.js`：一个模块一个文件，key 前缀就是文件名。
 * 要改哪个模块的文案，直接改对应文件；新增模块就加一个新文件，并在下面 import + 展开进 MESSAGES。
 *
 *   - 每条是 key → { zh, en }；原位置只写 t('模块.用途');
 *   - 带 count 的复数：t(key, { count }) 会按 Intl.PluralRules 找 key.one / key.few 等变体，没有就用 key 本身；
 *     所以英文里只给需要单数变化的句子在同一个模块文件加一条 `<key>.one`（zh 同原文，en 写单数句子）。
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
const pluralRuleCache = new Map();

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

/** 当前 locale 的复数类别（one / few / many / other…）；只在英文下需要额外变体，其它语言沿用原句。 */
function pluralCategory(count) {
    const loc = locale();
    if (!loc.startsWith('en')) return 'other';
    try {
        let rules = pluralRuleCache.get(loc);
        if (!rules) {
            rules = new Intl.PluralRules(loc);
            pluralRuleCache.set(loc, rules);
        }
        return rules.select(count);
    } catch {
        return count === 1 ? 'one' : 'other';
    }
}

/** 读当前语言下的一条文案。未知的 key 返回 key 本身，方便在界面上立刻发现（测试也会检查）。 */
export function t(key, vars = {}) {
    let lookup = key;
    const count = vars?.count;
    if (typeof count === 'number' && Number.isFinite(count)) {
        const category = pluralCategory(count);
        if (category !== 'other' && Object.prototype.hasOwnProperty.call(MESSAGES, `${key}.${category}`)) {
            lookup = `${key}.${category}`;
        }
    }
    const entry = MESSAGES[lookup];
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
