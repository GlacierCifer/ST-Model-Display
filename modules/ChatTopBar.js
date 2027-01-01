/**
 * 聊天顶栏 · 小美化集自有模块（纯前端）
 *
 * 参考第三方 Chat Top Bar 的交互，但完全独立实现，不依赖、不修改
 * `Extension-TopInfoBar` 的文件、DOM、CSS 或全局变量。
 *
 * 控件：[刷新] [当前角色聊天记录] [搜索] [上翻页] [下翻页]
 *   - 刷新：整页重载。第一次点进入确认态（“再点一次刷新”，2.5 秒），
 *     窗口内再点才真正重载；点别处或按 Esc 取消。
 *   - 聊天记录：当前角色的聊天列表（POST /api/characters/chats）；
 *     群聊用 context.groups 里的 chats。切聊天走 openCharacterChat / openGroupChat。
 *   - 搜索：300ms 防抖，高亮当前聊天 .mes_text 的命中词；只改 DOM 文本节点，
 *     用 textContent 创建 mark，不拼 HTML。清空输入只清 mark；切聊天会清空输入和 mark。
 *   - 上/下翻页：约 85% 视口高、平滑滚动；长按约 550ms 回顶/回底。
 *     点击由 click 处理，长按由 pointer 计时器处理，长按后吞掉随后的一次 click。
 *
 * 布局与主题解耦：
 *   - 条是 #sheld 里的绝对定位浮层，位置=顶栏实际底部（运行时量，不读主题变量）。
 *   - 不把 #chat 往下推，文档流仍从 0 开始；#chat 首个子节点放一个 spacer，
 *     高度 = max(0, 顶栏底 + 条高 - (chat 顶部 + chat 的 padding-top))。
 *     滚动时 spacer 随内容滚走，消息可以一直滚到屏幕顶端。
 *   - 样式全部由模块注入，选择器带 #stmd-chat-topbar / 双层 ID 特异性，避免被
 *     酒馆或主题的通用 select/input/button 规则覆盖。拖拽/长按不会触发 iOS callout。
 *   - 背景三档：transparent（默认，无背景/无模糊）、blur（整条：自己的底色 + blur(20px)）、
 *     field-blur（只有搜索框和记录下拉框有底色 + blur，栏目本身仍透明）。
 *
 * 需要后端吗？不需要。聊天列表与切换都走酒馆现有前端 API；搜索纯客户端。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { requestHeaders } from './shared/request-headers.js';
import { t } from './shared/messages.js';
import { escapeHtml } from './util.js';

const SETTINGS_KEY = 'chatTopBar';
const STYLE_ID = 'stmd-chat-topbar-style';
const BAR_ID = 'stmd-chat-topbar';
const SPACER_ID = 'stmd-ctb-spacer';
const HIT_CLASS = 'stmd-ctb-hit';
const SEARCH_DEBOUNCE_MS = 300;
const CHAT_REFRESH_DELAY_MS = 80;
const LAYOUT_INTERVAL_MS = 2000;
const LONG_PRESS_GUARD_MS = 700;

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    background: 'transparent',
});
export const LONG_PRESS_MS = 550;
export const PAGE_FACTOR = 0.85;
export const REFRESH_CONFIRM_MS = 2500;

/** @param {unknown} mode @returns {'transparent'|'blur'|'field-blur'} */
export function normalizeBackground(mode) {
    return mode === 'blur' || mode === 'field-blur' ? mode : 'transparent';
}

/**
 * 刷新按钮的纯状态机：首击 arm；窗口内再击 reload 并复位；超时后再击重新 arm。
 * @param {{ armedAt?: number|null }|null|undefined} state
 * @param {number} now
 * @returns {{ armedAt: number|null, reload: boolean }}
 */
export function tapRefresh(state, now) {
    const time = Number.isFinite(now) ? Number(now) : Date.now();
    const armedAt = Number.isFinite(state?.armedAt) ? Number(state.armedAt) : null;
    if (armedAt !== null) {
        const elapsed = time - armedAt;
        if (elapsed >= 0 && elapsed <= REFRESH_CONFIRM_MS) {
            return { armedAt: null, reload: true };
        }
    }
    return { armedAt: time, reload: false };
}

/** @param {number} clientHeight @returns {number} */
export function pageStep(clientHeight) {
    const height = Number(clientHeight);
    return Number.isFinite(height) && height > 0 ? height * PAGE_FACTOR : 0;
}

/**
 * @param {{ scrollTop?: number, scrollHeight?: number, clientHeight?: number, direction?: 'up'|'down' }} input
 * @returns {number}
 */
export function pageTarget(input) {
    const scrollTop = Number(input?.scrollTop) || 0;
    const scrollHeight = Number(input?.scrollHeight) || 0;
    const clientHeight = Number(input?.clientHeight) || 0;
    const max = Math.max(0, scrollHeight - clientHeight);
    const raw = input?.direction === 'up' ? scrollTop - pageStep(clientHeight) : scrollTop + pageStep(clientHeight);
    return Math.min(max, Math.max(0, raw));
}

/** @param {number} pressedAt @param {number} releasedAt @returns {boolean} */
export function isLongPress(pressedAt, releasedAt) {
    return Number.isFinite(pressedAt) && Number.isFinite(releasedAt) && releasedAt - pressedAt >= LONG_PRESS_MS;
}

/**
 * 把搜索词拆成非空、去重（忽略大小写）的词，保留首次出现的顺序。
 * @param {string} query
 * @returns {string[]}
 */
export function queryTerms(query) {
    const raw = String(query ?? '').trim();
    if (!raw) return [];
    const seen = new Set();
    const terms = [];
    for (const part of raw.split(/\s+/)) {
        if (!part) continue;
        const key = part.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        terms.push(part);
    }
    return terms;
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 把一段文本按搜索词切成命中/未命中片段。只返回文本片段，由调用方用
 * textContent 写入 DOM，因此 HTML 字面量不会被解释。
 * @param {string} text
 * @param {string[]} terms
 * @returns {Array<{ text: string, hit: boolean }>}
 */
export function highlightSegments(text, terms) {
    const source = String(text ?? '');
    if (!source) return [];
    const list = Array.from(new Set((Array.isArray(terms) ? terms : [])
        .map((item) => String(item || ''))
        .filter(Boolean)))
        .sort((a, b) => b.length - a.length);
    if (!list.length) return [{ text: source, hit: false }];
    const pattern = new RegExp(list.map(escapeRegExp).join('|'), 'gi');
    const out = [];
    let last = 0;
    for (const match of source.matchAll(pattern)) {
        const index = match.index ?? 0;
        if (index > last) out.push({ text: source.slice(last, index), hit: false });
        out.push({ text: match[0], hit: true });
        last = index + match[0].length;
    }
    if (last < source.length) out.push({ text: source.slice(last), hit: false });
    return out;
}

function chatNamesFrom(list) {
    if (!Array.isArray(list)) return [];
    const names = [];
    for (const item of list) {
        let raw = '';
        if (typeof item === 'string') raw = item;
        else if (item && typeof item === 'object') {
            raw = item.file_name ?? item.fileName ?? item.name ?? item.id ?? '';
        }
        raw = String(raw ?? '').trim().replace(/\.jsonl$/i, '');
        if (raw) names.push(raw);
    }
    return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

/** @param {unknown} payload @returns {string[]} */
export function normalizeCharacterChats(payload) {
    return chatNamesFrom(payload);
}

/** @param {unknown} list @returns {string[]} */
export function normalizeGroupChats(list) {
    return chatNamesFrom(list);
}

/**
 * 首屏内容需要让出的高度。chatTop 是 #chat 自身在视口里的顶部（文档流被别的
 * 东西顶下去时也能把起点对齐到条的底部）；公式结果夹到 >= 0。
 * @param {{ topbarBottom?: number, barHeight?: number, chatTop?: number, chatPaddingTop?: number }} input
 * @returns {number}
 */
export function spacerHeight(input) {
    const topbarBottom = Number(input?.topbarBottom) || 0;
    const barHeight = Number(input?.barHeight) || 0;
    const chatTop = Number(input?.chatTop) || 0;
    const chatPaddingTop = Number(input?.chatPaddingTop) || 0;
    return Math.max(0, topbarBottom + barHeight - chatTop - chatPaddingTop);
}

const STYLE_TEXT = `
html body #stmd-chat-topbar {
    --stmd-ctb-ink: var(--SmartThemeBodyColor, #e6ece8);
    --stmd-ctb-muted: color-mix(in srgb, var(--stmd-ctb-ink) 62%, transparent);
    --stmd-ctb-field-bg: rgba(18, 22, 22, .42);
    --stmd-ctb-field-glass: rgba(18, 22, 22, .34);
    --stmd-ctb-field-line: rgba(230, 240, 235, .17);
    --stmd-ctb-field-shadow: inset 0 1px 0 rgba(255, 255, 255, .06);
    --stmd-ctb-hover: rgba(127, 127, 127, .18);
    --stmd-ctb-glass: rgba(18, 22, 22, .36);
    --stmd-ctb-glass-line: rgba(255, 255, 255, .10);
    --stmd-ctb-tip-bg: rgba(18, 22, 22, .94);
    --stmd-ctb-tip-line: rgba(255, 255, 255, .14);
    --stmd-ctb-tip-ink: #eaf0ec;
    position: absolute;
    left: 0;
    right: 0;
    top: var(--stmd-ctb-top, 0px);
    z-index: 31;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 28px;
    box-sizing: border-box;
    padding: 2px 8px;
    color: var(--stmd-ctb-ink);
    font: inherit;
    pointer-events: none;
    -webkit-tap-highlight-color: transparent;
}
@media (prefers-color-scheme: light) {
    html body #stmd-chat-topbar {
        --stmd-ctb-field-bg: rgba(255, 255, 255, .40);
        --stmd-ctb-field-glass: rgba(255, 255, 255, .34);
        --stmd-ctb-field-line: rgba(52, 85, 72, .22);
        --stmd-ctb-field-shadow: inset 0 1px 0 rgba(255, 255, 255, .55);
        --stmd-ctb-hover: rgba(60, 90, 80, .10);
        --stmd-ctb-glass: rgba(250, 252, 250, .55);
        --stmd-ctb-glass-line: rgba(52, 85, 72, .14);
        --stmd-ctb-tip-bg: rgba(255, 255, 255, .94);
        --stmd-ctb-tip-line: rgba(52, 85, 72, .18);
        --stmd-ctb-tip-ink: #22342e;
    }
}
html body #stmd-chat-topbar[data-bg="blur"] {
    background-color: var(--stmd-ctb-glass);
    -webkit-backdrop-filter: blur(20px) saturate(105%);
    backdrop-filter: blur(20px) saturate(105%);
    border-bottom: 1px solid var(--stmd-ctb-glass-line);
    border-radius: 0 0 14px 14px;
    box-shadow: 0 10px 26px -20px rgba(0, 0, 0, .45);
}
/* 仅搜索框和记录下拉框模糊：栏目本身保持全透明，只有两个输入控件各带一层玻璃。 */
html body #stmd-chat-topbar[data-bg="field-blur"] #stmd-ctb-chat,
html body #stmd-chat-topbar[data-bg="field-blur"] #stmd-ctb-search {
    background-color: var(--stmd-ctb-field-glass);
    -webkit-backdrop-filter: blur(20px) saturate(110%);
    backdrop-filter: blur(20px) saturate(110%);
    border-color: var(--stmd-ctb-glass-line);
}
html body #stmd-chat-topbar .stmd-ctb-btn {
    flex: 0 0 28px;
    width: 28px;
    height: 24px;
    margin: 0;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--stmd-ctb-ink);
    font: inherit;
    line-height: 1;
    cursor: pointer;
    pointer-events: auto;
    box-shadow: none;
    text-shadow: none;
    opacity: .86;
    -webkit-tap-highlight-color: transparent;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
    touch-action: manipulation;
}
html body #stmd-chat-topbar .stmd-ctb-btn svg {
    display: block;
    width: 16px;
    height: 16px;
    pointer-events: none;
}
@media (hover: hover) {
    html body #stmd-chat-topbar .stmd-ctb-btn:hover {
        background-color: var(--stmd-ctb-hover);
        opacity: 1;
    }
}
html body #stmd-chat-topbar .stmd-ctb-btn.is-pressed {
    background-color: var(--stmd-ctb-hover);
    opacity: 1;
}
html body #stmd-chat-topbar .stmd-ctb-btn:disabled {
    opacity: .32;
    cursor: default;
    background: transparent;
}
html body #stmd-chat-topbar .stmd-ctb-refresh-wrap {
    position: relative;
    flex: 0 0 28px;
    display: flex;
    align-items: center;
    pointer-events: none;
}
html body #stmd-chat-topbar #stmd-ctb-refresh-tip {
    display: none;
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 2;
    padding: 4px 8px;
    border: 1px solid var(--stmd-ctb-tip-line);
    border-radius: 8px;
    background-color: var(--stmd-ctb-tip-bg);
    color: var(--stmd-ctb-tip-ink);
    font-size: 11px;
    line-height: 1.3;
    white-space: nowrap;
    pointer-events: none;
    box-shadow: 0 8px 24px -12px rgba(0, 0, 0, .45);
}
html body #stmd-chat-topbar .stmd-ctb-refresh-wrap.is-confirming #stmd-ctb-refresh-tip {
    display: block;
}
html body #stmd-chat-topbar .stmd-ctb-refresh-wrap.is-confirming #stmd-ctb-refresh {
    opacity: 1;
    color: var(--SmartThemeQuoteColor, #ffd982);
    background-color: var(--stmd-ctb-hover);
}
html body #stmd-chat-topbar .stmd-ctb-select-wrap {
    position: relative;
    flex: 0 1 38%;
    min-width: 0;
    display: flex;
    align-items: center;
    pointer-events: auto;
}
html body #stmd-chat-topbar #stmd-ctb-chat {
    -webkit-appearance: none;
    appearance: none;
    width: 100%;
    min-width: 0;
    height: 24px;
    margin: 0;
    padding: 0 24px 0 10px;
    box-sizing: border-box;
    border: 1px solid var(--stmd-ctb-field-line);
    border-radius: 10px;
    background-color: var(--stmd-ctb-field-bg);
    background-image: none;
    box-shadow: var(--stmd-ctb-field-shadow);
    color: var(--stmd-ctb-ink);
    font-family: inherit;
    font-size: .82em;
    font-weight: inherit;
    line-height: 1.2;
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow: hidden;
    cursor: pointer;
    pointer-events: auto;
    opacity: 1;
    outline: none;
    text-shadow: none;
}
html body #stmd-chat-topbar #stmd-ctb-chat:disabled {
    opacity: .55;
    cursor: default;
}
html body #stmd-chat-topbar .stmd-ctb-select-arrow {
    position: absolute;
    right: 8px;
    top: 50%;
    width: 10px;
    height: 10px;
    transform: translateY(-50%);
    color: var(--stmd-ctb-ink);
    opacity: .62;
    pointer-events: none;
}
html body #stmd-chat-topbar #stmd-ctb-search {
    flex: 1 1 0;
    min-width: 0;
    width: auto;
    height: 24px;
    margin: 0;
    padding: 0 10px;
    box-sizing: border-box;
    border: 1px solid var(--stmd-ctb-field-line);
    border-radius: 10px;
    background-color: var(--stmd-ctb-field-bg);
    background-image: none;
    box-shadow: var(--stmd-ctb-field-shadow);
    color: var(--stmd-ctb-ink);
    font-family: inherit;
    font-size: .82em;
    font-weight: inherit;
    line-height: 1.2;
    -webkit-appearance: none;
    appearance: none;
    outline: none;
    text-shadow: none;
    pointer-events: auto;
}
html body #stmd-chat-topbar #stmd-ctb-search::placeholder {
    color: var(--stmd-ctb-muted);
    opacity: .8;
    font-style: italic;
}
html body #stmd-chat-topbar #stmd-ctb-search:disabled {
    opacity: .5;
}
html body #stmd-chat-topbar #stmd-ctb-search::-webkit-search-cancel-button {
    -webkit-appearance: none;
    display: none;
}
html body #stmd-chat-topbar #stmd-ctb-chat:focus-visible,
html body #stmd-chat-topbar #stmd-ctb-search:focus-visible,
html body #stmd-chat-topbar .stmd-ctb-btn:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--stmd-ctb-ink) 40%, transparent);
    outline-offset: 1px;
}
html body #stmd-ctb-spacer {
    display: block;
    flex: 0 0 auto;
    align-self: stretch;
    /* 酒馆的 #show_more_messages 原生是 order:-1，会把折叠按钮排到首个子节点前面、
       顶到栏底下；spacer 要排在它前面，先占住栏的高度，首屏内容才从栏下沿开始。
       但滚动条 overlay 的轨道用 order:-9999 !important 抢 #chat 第一位（sticky 轨道靠
       它保持流内位置）；这里用 -9998，既压过 show_more/-1，又不和滚动条抢第一。 */
    order: -9998;
    width: auto;
    min-height: 0;
    pointer-events: none;
}
html body #chat mark.stmd-ctb-hit {
    background-color: color-mix(in srgb, var(--SmartThemeQuoteColor, #ffd66b) 35%, transparent);
    color: inherit;
    border-radius: 2px;
    padding: 0 1px;
    box-shadow: none;
    text-shadow: inherit;
}
`;

const ICON_REFRESH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 6.7"/><path d="M20 4v7h-7"/></svg>';
const ICON_UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
const ICON_ARROW = '<svg class="stmd-ctb-select-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';

function getContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

/** @param {unknown} value @returns {string} */
function bareChatId(value) {
    return String(value ?? '').trim().replace(/\.jsonl$/i, '');
}

/** @param {string} message @param {'info'|'success'|'warning'|'error'} [type] */
function toast(message, type = 'info') {
    try {
        const fn = globalThis.toastr?.[type] || globalThis.toastr?.info;
        if (typeof fn === 'function') fn(message);
        else console.warn('[stmd chat top bar]', message);
    } catch {
        /* toast 失败不影响主流程 */
    }
}

function ensureStyle() {
    const existing = document.getElementById(STYLE_ID);
    if (existing) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    (document.head || document.documentElement).appendChild(style);
}

function isSkippedTextNode(node) {
    const parent = node.parentElement;
    if (!parent) return true;
    if (parent.closest('script, style, textarea, select, option, button, .stmd-ctb-hit, .mes_buttons, .mes_edit_buttons')) return true;
    return false;
}

function markSearchText(node, terms) {
    const text = node.nodeValue || '';
    if (!text.trim()) return;
    const segments = highlightSegments(text, terms);
    if (!segments.some((segment) => segment.hit)) return;
    const fragment = document.createDocumentFragment();
    for (const segment of segments) {
        if (segment.hit) {
            const mark = document.createElement('mark');
            mark.className = HIT_CLASS;
            mark.textContent = segment.text;
            fragment.appendChild(mark);
        } else {
            fragment.appendChild(document.createTextNode(segment.text));
        }
    }
    node.replaceWith(fragment);
}

function unwrapHighlights(root = document) {
    const marks = root.querySelectorAll(`#chat .${HIT_CLASS}, .${HIT_CLASS}`);
    for (const mark of Array.from(marks)) {
        const parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
        if (parent instanceof Element) parent.normalize();
    }
}

function barMarkup() {
    return `
        <div class="stmd-ctb-refresh-wrap">
            <button type="button" id="stmd-ctb-refresh" class="stmd-ctb-btn" aria-label="${escapeHtml(t('chatTopBar.refresh'))}" title="${escapeHtml(t('chatTopBar.refresh'))}">${ICON_REFRESH}</button>
            <span id="stmd-ctb-refresh-tip" role="status" aria-live="polite">${escapeHtml(t('chatTopBar.refreshConfirm'))}</span>
        </div>
        <div class="stmd-ctb-select-wrap">
            <select id="stmd-ctb-chat" aria-label="${escapeHtml(t('chatTopBar.chatSelectAria'))}"></select>
            ${ICON_ARROW}
        </div>
        <input id="stmd-ctb-search" type="search" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(t('chatTopBar.searchPlaceholder'))}" aria-label="${escapeHtml(t('chatTopBar.searchAria'))}">
        <button type="button" id="stmd-ctb-page-up" class="stmd-ctb-btn" aria-label="${escapeHtml(t('chatTopBar.pageUp'))}" title="${escapeHtml(t('chatTopBar.pageUpLong'))}">${ICON_UP}</button>
        <button type="button" id="stmd-ctb-page-down" class="stmd-ctb-btn" aria-label="${escapeHtml(t('chatTopBar.pageDown'))}" title="${escapeHtml(t('chatTopBar.pageDownLong'))}">${ICON_DOWN}</button>`;
}

export const ChatTopBar = {
    name: 'chat_top_bar',

    _inited: false,
    _mounted: false,
    _settingsBound: false,
    _listSeq: 0,
    _retryCount: 0,
    _retryTimer: 0,
    _chatTimer: 0,
    _searchTimer: 0,
    _refreshTimer: 0,
    _layoutRaf: 0,
    _layoutInterval: 0,
    _refreshArmedAt: /** @type {number|null} */ (null),
    _boundEvents: false,
    /** @type {any} */
    _els: {},
    /** @type {any} */
    _cleanup: null,
    /** @type {ResizeObserver|null} */
    _resizeObserver: null,
    /** @type {MutationObserver|null} */
    _htmlObserver: null,
    /** @type {MutationObserver|null} */
    _topbarObserver: null,
    /** @type {MutationObserver|null} */
    _chatObserver: null,
    /** @type {HTMLElement|null} */
    _observedTopbar: null,
    /** @type {HTMLElement|null} */
    _observedChat: null,
    /** @type {(() => void)|null} */
    _onWindowResize: null,
    /** @type {((event: PointerEvent) => void)|null} */
    _onDocPointerDown: null,
    /** @type {((event: KeyboardEvent) => void)|null} */
    _onDocKeyDown: null,
    /** @type {Array<() => void>} */
    _holdCleanups: [],

    getSettings() {
        const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
        const current = root[SETTINGS_KEY] && typeof root[SETTINGS_KEY] === 'object' ? root[SETTINGS_KEY] : {};
        const settings = {
            ...DEFAULT_SETTINGS,
            ...current,
            enabled: current.enabled === true,
            background: normalizeBackground(current.background),
        };
        root[SETTINGS_KEY] = settings;
        return settings;
    },

    isEnabled() {
        return this.getSettings().enabled === true;
    },

    save() {
        try {
            if (typeof script.saveSettingsDebounced === 'function') script.saveSettingsDebounced();
            else globalThis.SillyTavern?.getContext?.()?.saveSettingsDebounced?.();
        } catch (error) {
            console.warn('[stmd chat top bar] save settings failed', error);
        }
    },

    setEnabled(enabled) {
        const settings = this.getSettings();
        settings.enabled = Boolean(enabled);
        this.save();
        if (!this._inited) this.init();
        this.apply();
        return settings.enabled;
    },

    setBackground(mode) {
        const settings = this.getSettings();
        settings.background = normalizeBackground(mode);
        this.save();
        this._applyBackground();
        return settings.background;
    },

    renderSettingsHtml() {
        const settings = this.getSettings();
        const option = (value, label) => `<option value="${value}"${settings.background === value ? ' selected' : ''}>${escapeHtml(label)}</option>`;
        return `
            <div class="sub-setting-description">${escapeHtml(t('chatTopBar.bgLabel'))}</div>
            <select id="misc_chat_topbar_bg" class="text_pole">
                ${option('transparent', t('chatTopBar.bgTransparent'))}
                ${option('blur', t('chatTopBar.bgBlur'))}
                ${option('field-blur', t('chatTopBar.bgFieldBlur'))}
            </select>
            <div class="sub-setting-description">${escapeHtml(t('chatTopBar.note'))}</div>
            <div class="sub-setting-description">${escapeHtml(t('chatTopBar.legacyNote'))}</div>`;
    },

    bindSettingsEvents() {
        if (this._settingsBound) return;
        this._settingsBound = true;
        document.addEventListener('change', (event) => {
            const target = /** @type {HTMLElement|null} */ (event.target instanceof HTMLElement ? event.target : null);
            if (!target || target.id !== 'misc_chat_topbar_bg') return;
            const value = /** @type {HTMLSelectElement} */ (target).value;
            this.setBackground(value);
        });
    },

    init() {
        globalThis.__stmdChatTopBar = this;
        this.bindSettingsEvents();
        if (this._inited) return;
        this._inited = true;
        this._bindAppEvents();
        this.apply();
    },

    _bindAppEvents() {
        if (this._boundEvents) return;
        const ctx = getContext();
        const source = ctx?.eventSource;
        if (!source || typeof source.on !== 'function') return;
        this._boundEvents = true;
        const events = ctx?.event_types || ctx?.eventTypes || {};
        const names = {
            appReady: events.APP_READY,
            chatChanged: events.CHAT_CHANGED,
            chatDeleted: events.CHAT_DELETED,
            groupChatDeleted: events.GROUP_CHAT_DELETED,
        };
        if (names.appReady && typeof source.once === 'function') {
            source.once(names.appReady, () => this.apply());
        }
        for (const eventName of [names.chatChanged, names.chatDeleted, names.groupChatDeleted]) {
            if (eventName) source.on(eventName, () => this._onChatChanged());
        }
    },

    _onChatChanged() {
        if (!this._mounted) return;
        this._clearSearch(true);
        if (this._chatTimer) clearTimeout(this._chatTimer);
        this._chatTimer = setTimeout(() => {
            this._chatTimer = 0;
            this._refreshChatList();
        }, CHAT_REFRESH_DELAY_MS);
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        if (this._mounted) {
            this._applyBackground();
            return;
        }
        if (!this.mount()) this._scheduleRetry();
    },

    _scheduleRetry() {
        if (this._retryTimer || this._retryCount >= 40) return;
        this._retryCount += 1;
        this._retryTimer = setTimeout(() => {
            this._retryTimer = 0;
            this.apply();
        }, 250);
    },

    mount() {
        if (this._mounted) return true;
        const sheld = document.getElementById('sheld');
        const chat = document.getElementById('chat');
        if (!sheld || !chat || !this._getTopbar()) return false;
        this._cleanupStaleDom();
        ensureStyle();

        const bar = document.createElement('div');
        bar.id = BAR_ID;
        bar.setAttribute('role', 'toolbar');
        bar.setAttribute('aria-label', t('chatTopBar.ariaLabel'));
        bar.innerHTML = barMarkup();
        sheld.insertBefore(bar, chat);

        let spacer = /** @type {HTMLElement|null} */ (document.getElementById(SPACER_ID));
        if (!spacer) {
            spacer = document.createElement('div');
            spacer.id = SPACER_ID;
            spacer.setAttribute('aria-hidden', 'true');
        }
        if (spacer.parentElement) spacer.remove();
        chat.prepend(spacer);

        this._els = {
            bar,
            chat,
            spacer,
            refresh: bar.querySelector('#stmd-ctb-refresh'),
            refreshWrap: bar.querySelector('.stmd-ctb-refresh-wrap'),
            refreshTip: bar.querySelector('#stmd-ctb-refresh-tip'),
            select: bar.querySelector('#stmd-ctb-chat'),
            search: bar.querySelector('#stmd-ctb-search'),
            pageUp: bar.querySelector('#stmd-ctb-page-up'),
            pageDown: bar.querySelector('#stmd-ctb-page-down'),
        };
        if (!this._els.refresh || !this._els.select || !this._els.search || !this._els.pageUp || !this._els.pageDown) {
            bar.remove();
            spacer.remove();
            this._els = {};
            return false;
        }

        this._mounted = true;
        this._retryCount = 0;
        this._applyBackground();
        this._bindBarEvents();
        this._bindLayout();
        this._setChatOptions([], '');
        this._setChatControls(false, false);
        this._updateLayout();
        this._refreshChatList();
        return true;
    },

    unmount() {
        if (!this._mounted) {
            this._cleanupStaleDom();
            return;
        }
        this._mounted = false;
        this._cleanupLayout();
        this._resetRefreshConfirm();
        if (this._chatTimer) {
            clearTimeout(this._chatTimer);
            this._chatTimer = 0;
        }
        this._clearSearch(true);
        this._listSeq += 1;
        this._removeBarEvents();
        for (const cleanup of this._holdCleanups) {
            try { cleanup(); } catch { /* ignore */ }
        }
        this._holdCleanups = [];
        if (this._els.bar instanceof Element) this._els.bar.remove();
        if (this._els.spacer instanceof Element) this._els.spacer.remove();
        this._els = {};
        document.getElementById(STYLE_ID)?.remove();
        document.getElementById(SPACER_ID)?.remove();
        document.getElementById(BAR_ID)?.remove();
    },

    _cleanupStaleDom() {
        document.getElementById(BAR_ID)?.remove();
        document.getElementById(SPACER_ID)?.remove();
    },

    _applyBackground() {
        const bar = this._els.bar;
        if (!bar) return;
        bar.dataset.bg = normalizeBackground(this.getSettings().background);
    },

    _bindBarEvents() {
        const { refresh, select, search, pageUp, pageDown } = this._els;
        const onRefresh = () => this._onRefreshClick();
        refresh.addEventListener('click', onRefresh);

        const onSelect = () => this._onChatSelectChange();
        select.addEventListener('change', onSelect);

        const onSearch = () => this._onSearchInput();
        search.addEventListener('input', onSearch);

        this._holdCleanups = [
            this._bindHoldButton(pageUp, () => this._page('up'), () => this._scrollToEdge('top')),
            this._bindHoldButton(pageDown, () => this._page('down'), () => this._scrollToEdge('bottom')),
        ];

        this._onDocPointerDown = (event) => {
            if (this._refreshArmedAt === null) return;
            const target = event.target instanceof Element ? event.target : null;
            if (!target?.closest?.('#stmd-ctb-refresh')) this._resetRefreshConfirm();
        };
        this._onDocKeyDown = (event) => {
            if (event.key === 'Escape') this._resetRefreshConfirm();
        };
        document.addEventListener('pointerdown', this._onDocPointerDown, true);
        document.addEventListener('keydown', this._onDocKeyDown, true);
    },

    _removeBarEvents() {
        if (this._onDocPointerDown) document.removeEventListener('pointerdown', this._onDocPointerDown, true);
        if (this._onDocKeyDown) document.removeEventListener('keydown', this._onDocKeyDown, true);
        this._onDocPointerDown = null;
        this._onDocKeyDown = null;
    },

    _bindHoldButton(button, onShort, onLong) {
        let timer = 0;
        let longFired = false;
        let guardUntil = 0;
        const clearTimer = () => {
            if (timer) { clearTimeout(timer); timer = 0; }
        };
        const onDown = (event) => {
            if (!button || button.disabled) return;
            if (event.pointerType === 'mouse' && event.button !== 0) return;
            clearTimer();
            longFired = false;
            guardUntil = 0;
            button.classList.add('is-pressed');
            timer = setTimeout(() => {
                timer = 0;
                if (button.disabled) return;
                longFired = true;
                button.classList.remove('is-pressed');
                onLong();
            }, LONG_PRESS_MS);
        };
        const onUp = () => {
            clearTimer();
            button.classList.remove('is-pressed');
            if (longFired) guardUntil = performance.now() + LONG_PRESS_GUARD_MS;
        };
        const onCancel = () => {
            clearTimer();
            button.classList.remove('is-pressed');
            if (longFired) guardUntil = performance.now() + LONG_PRESS_GUARD_MS;
            longFired = false;
        };
        const onClick = (event) => {
            if (performance.now() < guardUntil) {
                event.preventDefault();
                event.stopPropagation();
                return;
            }
            if (button.disabled) return;
            onShort();
        };
        const onContext = (event) => event.preventDefault();
        button.addEventListener('pointerdown', onDown);
        button.addEventListener('pointerup', onUp);
        button.addEventListener('pointercancel', onCancel);
        button.addEventListener('pointerleave', onCancel);
        button.addEventListener('click', onClick);
        button.addEventListener('contextmenu', onContext);
        return () => {
            clearTimer();
            button.removeEventListener('pointerdown', onDown);
            button.removeEventListener('pointerup', onUp);
            button.removeEventListener('pointercancel', onCancel);
            button.removeEventListener('pointerleave', onCancel);
            button.removeEventListener('click', onClick);
            button.removeEventListener('contextmenu', onContext);
        };
    },

    _onRefreshClick() {
        const result = tapRefresh({ armedAt: this._refreshArmedAt }, Date.now());
        if (result.reload) {
            this._refreshArmedAt = null;
            if (this._refreshTimer) {
                clearTimeout(this._refreshTimer);
                this._refreshTimer = 0;
            }
            this._setRefreshConfirm(false);
            window.location.reload();
            return;
        }
        this._refreshArmedAt = result.armedAt;
        this._setRefreshConfirm(true);
        if (this._refreshTimer) clearTimeout(this._refreshTimer);
        this._refreshTimer = setTimeout(() => {
            this._refreshTimer = 0;
            this._resetRefreshConfirm();
        }, REFRESH_CONFIRM_MS);
    },

    _setRefreshConfirm(active) {
        const wrap = this._els.refreshWrap;
        const button = this._els.refresh;
        if (wrap) wrap.classList.toggle('is-confirming', active);
        if (button) {
            const label = active ? t('chatTopBar.refreshConfirm') : t('chatTopBar.refresh');
            button.setAttribute('aria-label', label);
            button.setAttribute('title', label);
        }
    },

    _resetRefreshConfirm() {
        this._refreshArmedAt = null;
        if (this._refreshTimer) {
            clearTimeout(this._refreshTimer);
            this._refreshTimer = 0;
        }
        this._setRefreshConfirm(false);
    },

    _bindLayout() {
        this._onWindowResize = () => this._scheduleLayout();
        window.addEventListener('resize', this._onWindowResize);
        window.visualViewport?.addEventListener('resize', this._onWindowResize);

        if (typeof ResizeObserver === 'function') {
            this._resizeObserver = new ResizeObserver(() => this._scheduleLayout());
            if (this._els.bar) this._resizeObserver.observe(this._els.bar);
            if (this._els.chat) this._resizeObserver.observe(this._els.chat);
        }
        this._observeTopbar();

        if (typeof MutationObserver === 'function') {
            this._htmlObserver = new MutationObserver(() => this._scheduleLayout());
            this._htmlObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
            if (document.body) this._htmlObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
        }

        this._bindChatObserver(this._els.chat);
        this._layoutInterval = window.setInterval(() => {
            if (document.visibilityState !== 'hidden') this._updateLayout();
        }, LAYOUT_INTERVAL_MS);
    },

    _bindChatObserver(chat) {
        if (!chat || chat === this._observedChat) return;
        this._chatObserver?.disconnect();
        this._observedChat = chat;
        if (typeof MutationObserver !== 'function') return;
        this._chatObserver = new MutationObserver(() => {
            this._ensureSpacer();
            this._scheduleLayout();
        });
        this._chatObserver.observe(chat, { childList: true, attributes: true, attributeFilter: ['class', 'style'] });
    },

    _observeTopbar() {
        const topbar = this._getTopbar();
        if (!topbar || topbar === this._observedTopbar) return;
        if (this._observedTopbar) this._resizeObserver?.unobserve(this._observedTopbar);
        this._topbarObserver?.disconnect();
        this._observedTopbar = topbar;
        this._resizeObserver?.observe(topbar);
        if (typeof MutationObserver !== 'function') return;
        this._topbarObserver = new MutationObserver(() => this._scheduleLayout());
        this._topbarObserver.observe(topbar, { attributes: true, attributeFilter: ['class', 'style'] });
    },

    _cleanupLayout() {
        if (this._onWindowResize) {
            window.removeEventListener('resize', this._onWindowResize);
            window.visualViewport?.removeEventListener('resize', this._onWindowResize);
        }
        this._onWindowResize = null;
        if (this._layoutRaf) cancelAnimationFrame(this._layoutRaf);
        this._layoutRaf = 0;
        if (this._layoutInterval) clearInterval(this._layoutInterval);
        this._layoutInterval = 0;
        this._resizeObserver?.disconnect();
        this._resizeObserver = null;
        this._htmlObserver?.disconnect();
        this._htmlObserver = null;
        this._topbarObserver?.disconnect();
        this._topbarObserver = null;
        this._chatObserver?.disconnect();
        this._chatObserver = null;
        this._observedChat = null;
        this._observedTopbar = null;
    },

    _scheduleLayout() {
        if (!this._mounted || this._layoutRaf) return;
        if (typeof requestAnimationFrame !== 'function') {
            this._updateLayout();
            return;
        }
        this._layoutRaf = requestAnimationFrame(() => {
            this._layoutRaf = 0;
            this._updateLayout();
        });
    },

    _getTopbar() {
        return /** @type {HTMLElement|null} */ (document.getElementById('top-settings-holder') || document.getElementById('top-bar'));
    },

    _ensureSpacer() {
        if (!this._mounted) return;
        const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
        if (!chat) return;
        if (chat !== this._observedChat) {
            this._els.chat = chat;
            this._bindChatObserver(chat);
        }
        // 酒馆载入/切换聊天时会重写 #chat 的 innerHTML，首个子节点 spacer 也会被一起删掉。
        // 这里不能只按 ID 查：查不到就复用（或重建）自己的 spacer 再插回去。
        /** @type {HTMLElement|null} */
        let spacer = document.getElementById(SPACER_ID);
        if (!spacer) {
            spacer = this._els.spacer instanceof HTMLElement ? this._els.spacer : null;
            if (!spacer) {
                spacer = document.createElement('div');
                spacer.id = SPACER_ID;
                spacer.setAttribute('aria-hidden', 'true');
            }
        }
        if (spacer.parentElement !== chat || chat.firstElementChild !== spacer) {
            // 重写内容前若聊天正贴着底部，插回 spacer 会把内容顶高；补偿滚动位置继续贴底。
            const pinnedToBottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight <= 2;
            chat.prepend(spacer);
            if (pinnedToBottom) chat.scrollTop = Math.max(0, chat.scrollHeight - chat.clientHeight);
        }
        this._els.spacer = spacer;
    },

    _updateLayout() {
        if (!this._mounted) return;
        const bar = this._els.bar;
        const sheld = document.getElementById('sheld');
        const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
        const topbar = this._getTopbar();
        if (!bar || !sheld || !chat || !topbar) return;
        this._observeTopbar();
        this._ensureSpacer();
        const sheldRect = sheld.getBoundingClientRect();
        const topRect = topbar.getBoundingClientRect();
        const top = Math.max(0, topRect.bottom - sheldRect.top);
        bar.style.setProperty('--stmd-ctb-top', `${Math.round(top * 100) / 100}px`);
        const barRect = bar.getBoundingClientRect();
        const chatRect = chat.getBoundingClientRect();
        const chatPaddingTop = parseFloat(getComputedStyle(chat).paddingTop) || 0;
        const height = spacerHeight({
            topbarBottom: topRect.bottom,
            barHeight: barRect.height,
            chatTop: chatRect.top,
            chatPaddingTop,
        });
        const spacer = this._els.spacer;
        if (spacer) spacer.style.height = `${Math.round(height * 100) / 100}px`;
    },

    _getCurrentChatId() {
        const ctx = getContext();
        let id = '';
        try {
            id = ctx?.getCurrentChatId?.() ?? ctx?.chatId ?? script.getCurrentChatId?.() ?? '';
        } catch {
            id = ctx?.chatId ?? '';
        }
        return bareChatId(id);
    },

    async _getRequestHeaders() {
        const ctx = getContext();
        try {
            if (typeof ctx?.getRequestHeaders === 'function') return ctx.getRequestHeaders();
        } catch {
            /* fall through to the shared CSRF helper */
        }
        return requestHeaders();
    },

    async _loadChatEntries() {
        const ctx = getContext();
        if (!ctx) return [];
        if (ctx.groupId) {
            const group = Array.isArray(ctx.groups)
                ? ctx.groups.find((item) => String(item?.id) === String(ctx.groupId))
                : null;
            return normalizeGroupChats(group?.chats);
        }
        if (ctx.characterId === undefined || ctx.characterId === null) return [];
        const avatar = ctx.characters?.[ctx.characterId]?.avatar;
        if (!avatar) return [];
        const headers = await this._getRequestHeaders();
        const response = await fetch('/api/characters/chats', {
            method: 'POST',
            headers,
            body: JSON.stringify({ avatar_url: avatar, simple: true }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return normalizeCharacterChats(await response.json());
    },

    async _refreshChatList() {
        if (!this._mounted) return;
        const sequence = ++this._listSeq;
        const current = this._getCurrentChatId();
        const select = this._els.select;
        if (!select) return;
        if (!current) {
            this._setChatOptions([], '');
            this._setChatControls(false, false);
            this._clearSearch(true);
            return;
        }
        select.disabled = true;
        this._setChatControls(true, false);
        try {
            const entries = await this._loadChatEntries();
            if (!this._mounted || sequence !== this._listSeq) return;
            if (!entries.includes(current)) entries.push(current);
            entries.sort((a, b) => a.localeCompare(b));
            this._setChatOptions(entries, current);
            this._setChatControls(true, entries.length > 0);
        } catch (error) {
            if (!this._mounted || sequence !== this._listSeq) return;
            console.warn('[stmd chat top bar] load chat list failed', error);
            this._setChatOptions([current], current);
            this._setChatControls(true, false);
            toast(t('chatTopBar.loadFailed'), 'error');
        }
    },

    _setChatOptions(entries, current) {
        const select = this._els.select;
        if (!select) return;
        select.innerHTML = '';
        const currentId = bareChatId(current);
        if (!Array.isArray(entries) || !entries.length || !currentId) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = t('chatTopBar.noChat');
            option.selected = true;
            option.disabled = true;
            select.appendChild(option);
            select.disabled = true;
            return;
        }
        for (const name of entries) {
            const option = document.createElement('option');
            option.value = name;
            option.textContent = name;
            select.appendChild(option);
        }
        select.value = currentId;
        if (select.value !== currentId) select.value = entries[0];
    },

    _setChatControls(hasChat, selectEnabled) {
        const { select, search, pageUp, pageDown } = this._els;
        if (select) select.disabled = !selectEnabled;
        if (search) search.disabled = !hasChat;
        if (pageUp) pageUp.disabled = !hasChat;
        if (pageDown) pageDown.disabled = !hasChat;
    },

    async _onChatSelectChange() {
        const select = this._els.select;
        if (!select) return;
        const target = bareChatId(select.value);
        const current = this._getCurrentChatId();
        if (!target || target === current) {
            this._refreshChatList();
            return;
        }
        select.disabled = true;
        try {
            const ctx = getContext();
            if (!ctx) throw new Error(t('chatTopBar.noContext'));
            if (ctx.groupId) {
                if (typeof ctx.openGroupChat !== 'function') throw new Error(t('chatTopBar.switchUnavailable'));
                await ctx.openGroupChat(ctx.groupId, target);
            } else if (ctx.characterId !== undefined && ctx.characterId !== null) {
                if (typeof ctx.openCharacterChat !== 'function') throw new Error(t('chatTopBar.switchUnavailable'));
                await ctx.openCharacterChat(target);
            } else {
                throw new Error(t('chatTopBar.switchUnavailable'));
            }
            this._clearSearch(true);
            await this._refreshChatList();
        } catch (error) {
            console.warn('[stmd chat top bar] switch chat failed', error);
            toast(t('chatTopBar.switchFailed', { message: String(error?.message || error) }), 'error');
            await this._refreshChatList();
        }
    },

    _onSearchInput() {
        const input = this._els.search;
        if (!input) return;
        const query = input.value;
        if (this._searchTimer) {
            clearTimeout(this._searchTimer);
            this._searchTimer = 0;
        }
        if (!query.trim()) {
            this._clearHighlights();
            return;
        }
        this._searchTimer = setTimeout(() => {
            this._searchTimer = 0;
            this._applySearch(input.value);
        }, SEARCH_DEBOUNCE_MS);
    },

    _applySearch(query) {
        if (!this._mounted) return;
        this._clearHighlights();
        const terms = queryTerms(query);
        if (!terms.length) return;
        const roots = document.querySelectorAll('#chat .mes_text');
        for (const root of Array.from(roots)) {
            if (!(root instanceof HTMLElement)) continue;
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            const nodes = [];
            let node = walker.nextNode();
            while (node) {
                nodes.push(node);
                node = walker.nextNode();
            }
            for (const textNode of nodes) {
                if (isSkippedTextNode(textNode)) continue;
                markSearchText(textNode, terms);
            }
        }
    },

    _clearSearch(clearInput = false) {
        if (this._searchTimer) {
            clearTimeout(this._searchTimer);
            this._searchTimer = 0;
        }
        this._clearHighlights();
        if (clearInput && this._els.search) this._els.search.value = '';
    },

    _clearHighlights() {
        unwrapHighlights();
    },

    _page(direction) {
        if (!this._mounted) return;
        const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
        if (!chat || chat.scrollHeight <= chat.clientHeight) return;
        const target = pageTarget({
            scrollTop: chat.scrollTop,
            scrollHeight: chat.scrollHeight,
            clientHeight: chat.clientHeight,
            direction,
        });
        chat.scrollTo({ top: target, behavior: this._scrollBehavior() });
    },

    _scrollToEdge(edge) {
        if (!this._mounted) return;
        const chat = /** @type {HTMLElement|null} */ (document.getElementById('chat'));
        if (!chat) return;
        chat.scrollTo({ top: edge === 'top' ? 0 : chat.scrollHeight, behavior: this._scrollBehavior() });
    },

    _scrollBehavior() {
        try {
            return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
        } catch {
            return 'smooth';
        }
    },
};
