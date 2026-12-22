/**
 * 小美化集 · 文案入口（t / 当前 locale / 按语言懒加载）
 *
 * 源文案按语言、按模块拆在 `modules/messages/<locale>/<namespace>.json`（一个模块一个文件）：
 *   - `zh/` 是手写源文案；`en/` 用 `npm run i18n:sync` 跟进新增 key（新增的英文条目先自动填中文，等人工翻）；
 *   - key 前缀就是文件名（namespace）；带 `count` 的复数在英文里可加 `<key>.one` 等变体；
 *   - 运行时只 fetch 当前 locale 的合并包 `locales/<locale>.json`，不会下载其它语言；
 *   - locale 解析用 BCP 47 风格的标签：精确匹配已打包语言 → 基础语言（en-US → en）→ 默认 zh。
 *
 * 注意：
 *   - `t()` 是同步的，启动时要先 `await loadLocaleMessages()` 再渲染任何界面；
 *   - 不要在模块顶层调用 `t()` 缓存结果（语言/语言包可能切换），在渲染时取用；
 *   - 不转义 HTML：纯文本用 textContent，HTML 模板里只放可信固定文案，用户数据先 escapeHtml。
 */
import { extensionRoot, extensionVersion } from './extension-root.js';

const DEFAULT_LOCALE = 'zh';
const localeMaps = new Map();
let loadedLocale = '';
let warnedMissing = false;
const pluralRuleCache = new Map();

/** 当前已经装载的语言字典合并出来的 `key → { zh, en }` 视图（测试/兼容用；运行时只装一个 locale）。 */
export const MESSAGES = {};

function rawLocale() {
    try {
        return String(globalThis.SillyTavern?.getContext?.()?.getCurrentLocale?.() || '').toLowerCase();
    } catch {
        return '';
    }
}

/** 当前酒馆 locale（小写）；消息系统与日期/数字格式共用，未设置时返回空串。 */
export function currentLocale() {
    return rawLocale();
}

function supportedLocales() {
    const injected = globalThis.__STMD_LOCALES__;
    if (Array.isArray(injected) && injected.length) return injected.map((x) => String(x).toLowerCase());
    return ['zh', 'en'];
}

/** 把酒馆 locale 映射到我们已有的语言包：精确 → 基础语言 → 默认 zh。 */
export function resolveLocale(raw = rawLocale()) {
    const normalized = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
    const available = supportedLocales();
    if (available.includes(normalized)) return normalized;
    const base = normalized.split('-')[0];
    if (available.includes(base)) return base;
    return DEFAULT_LOCALE;
}

function rebuildPairs() {
    for (const key of Object.keys(MESSAGES)) delete MESSAGES[key];
    const keys = new Set();
    for (const dict of localeMaps.values()) for (const key of Object.keys(dict)) keys.add(key);
    for (const key of keys) {
        const pair = {};
        for (const [locale, dict] of localeMaps) {
            if (Object.prototype.hasOwnProperty.call(dict, key)) pair[locale] = dict[key];
        }
        MESSAGES[key] = pair;
    }
}

/** 装一份语言字典（测试、或将来从别的来源预置时用）。正常运行时走 loadLocaleMessages 的 fetch。 */
export function installLocaleMessages(locale, dict) {
    const normalized = String(locale).toLowerCase();
    localeMaps.set(normalized, { ...(dict || {}) });
    rebuildPairs();
}

async function fetchLocale(locale) {
    const url = new URL(`locales/${locale}.json`, extensionRoot());
    const version = extensionVersion();
    if (version) url.searchParams.set('v', version);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const dict = await response.json();
    installLocaleMessages(locale, dict);
}

/** 启动时调用一次：按当前酒馆 locale 只加载对应语言包；失败时可退回默认语言。 */
export async function loadLocaleMessages(raw = rawLocale()) {
    const locale = resolveLocale(raw);
    try {
        if (!localeMaps.has(locale)) await fetchLocale(locale);
        loadedLocale = locale;
    } catch (error) {
        if (locale === DEFAULT_LOCALE) throw error;
        console.warn(`[stmd messages] failed to load locale "${locale}", trying "${DEFAULT_LOCALE}":`, error);
        if (!localeMaps.has(DEFAULT_LOCALE)) await fetchLocale(DEFAULT_LOCALE);
        loadedLocale = DEFAULT_LOCALE;
    }
    return loadedLocale;
}

function pluralCategory(count, locale) {
    try {
        let rules = pluralRuleCache.get(locale);
        if (!rules) {
            rules = new Intl.PluralRules(locale);
            pluralRuleCache.set(locale, rules);
        }
        return rules.select(count);
    } catch {
        return count === 1 ? 'one' : 'other';
    }
}

/** 读当前语言下的一条文案。未知的 key 返回 key 本身，方便在界面上立刻发现（测试也会检查）。 */
export function t(key, vars = {}) {
    let locale = resolveLocale();
    if (!localeMaps.has(locale)) locale = loadedLocale || DEFAULT_LOCALE;
    const dict = localeMaps.get(locale);
    let lookup = key;
    const count = vars?.count;
    if (dict && typeof count === 'number' && Number.isFinite(count)) {
        const category = pluralCategory(count, locale);
        if (category !== 'other' && Object.prototype.hasOwnProperty.call(dict, `${key}.${category}`)) {
            lookup = `${key}.${category}`;
        }
    }
    const text = dict ? dict[lookup] : undefined;
    if (text === undefined) {
        if (!warnedMissing && typeof console !== 'undefined') {
            warnedMissing = true;
            console.warn('[stmd messages] missing message key:', key);
        }
        return String(key);
    }
    // 单花括号才是我们的占位符；`{{内容}}` 这种双花括号是文案里的字面示例。
    return String(text).replace(/(?<!\{)\{(\w+)\}(?!\})/g, (whole, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
    ));
}
