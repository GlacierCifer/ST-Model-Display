/**
 * 小美化集 · 集中文案表（试点）
 *
 * 这里开始试行「key → 中文 / 英文」的写法：
 *   - 新文案在 MESSAGES 里加一条，中文、英文写在一起；
 *   - 原位置只写 t('模块.用途')，不再直接在 JS 里写中文，也不用往 i18n/en.json 里同步中文原文；
 *   - 带数字/变量的句子用 {name} 占位，调用方传变量，不再新增 PATTERN_RULES 正则。
 *
 * 旧文案仍走 modules/shared/i18n.js（酒馆词典 + DOM 观察器）。等这一批试点稳定后按模块迁过来，
 * 旧的 en.json 里被迁走的条目和对应正则再删掉；两种方式在过渡期可以共存。
 * 其它语言会回退到中文（和现在的行为一致）。
 */

export const MESSAGES = {
    'common.collapse': { zh: '收起', en: 'Collapse' },
    'common.show': { zh: '显示', en: 'Show' },

    'detailsFold.collapse': { zh: '▴ 点击收起 ▴', en: '▴ Click to collapse ▴' },
    'detailsFold.collapseAria': { zh: '收起此折叠框', en: 'Collapse this block' },

    'worldInfo.foldBar': { zh: '已折叠 {count} 项 · {action}', en: 'Collapsed {count} items · {action}' },
};

let warnedMissing = false;

function locale() {
    try {
        return String(globalThis.SillyTavern?.getContext?.()?.getCurrentLocale?.() || '').toLowerCase();
    } catch {
        return '';
    }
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
    return String(text).replace(/\{(\w+)\}/g, (whole, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
    ));
}
