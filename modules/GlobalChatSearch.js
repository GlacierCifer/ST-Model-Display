/**
 * 全局查找 · 搜酒馆 1.20.1 的所有聊天记录（纯前端）。
 *
 * 用官方 POST /api/chats/search { query, all: true, max: 100 }：
 *   - 后端一次搜索所有角色聊天、群聊和根目录聊天，并附带 match_message 摘录；
 *   - 官方没有给 UI（只有接口），这里做一个简洁的模态框；
 *   - 点结果会打开对应聊天，再在 ctx.chat 里找到命中楼层、补齐旧消息并滚过去高亮。
 *
 * 接口只查聊天文本，不查世界书 / 角色卡 / 预设；这里也明确只写“聊天记录”。
 */

import * as script from '../../../../../script.js';
import { t, currentLocale } from './shared/messages.js';

const STYLE_ID = 'stmd-global-chat-search-style';
const OVERLAY_ID = 'stmd-global-chat-search';
const HIT_CLASS = 'stmd-global-search-hit';
const SEARCH_LIMIT = 100;
const GROUP_CHATS_MODULE_URL = '/scripts/group-chats.js';

const STYLE_TEXT = `
#${OVERLAY_ID} {
    /*
     * 颜色全从主题变量派生，不写死：
     *   --SmartThemeChatTintColor 在白天是浅色、夜间是深色，但主题常把 alpha 调成 0；
     *   用 rgb(from ... / 1) 只取它的 RGB、强制不透明，就能得到随昼夜切换的实色底板。
     */
    --stmd-gs-surface: rgb(from var(--SmartThemeChatTintColor) r g b / 1);
    --stmd-gs-raised: color-mix(in srgb, var(--SmartThemeBodyColor) 7%, var(--stmd-gs-surface));
    --stmd-gs-raised-hover: color-mix(in srgb, var(--SmartThemeBodyColor) 16%, var(--stmd-gs-surface));
    --stmd-gs-line: color-mix(in srgb, var(--SmartThemeBodyColor) 24%, transparent);

    position: fixed;
    inset: 0;
    z-index: 10050;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    padding: 16px;
    background: transparent;
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    filter: none;
}
#${OVERLAY_ID} .stmd-gs-dialog {
    width: min(760px, 100%);
    /* 遮罩会被 JS 缩到 visualViewport 的大小（手机键盘会占掉一截），
       所以这里用 100% 而不是 vh。 */
    max-height: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--SmartThemeBorderColor);
    background: var(--stmd-gs-surface);
    color: var(--SmartThemeBodyColor);
    box-shadow: 0 18px 60px color-mix(in srgb, var(--SmartThemeBodyColor) 30%, transparent);
}
#${OVERLAY_ID} .stmd-gs-head,
#${OVERLAY_ID} .stmd-gs-searchrow {
    display: flex;
    align-items: center;
    gap: 8px;
}
#${OVERLAY_ID} .stmd-gs-head b { font-size: 1.08em; }
#${OVERLAY_ID} .stmd-gs-head small { opacity: .65; flex: 1; }
#${OVERLAY_ID} .stmd-gs-close {
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 1.3em;
    line-height: 1;
    padding: 2px 6px;
}
#${OVERLAY_ID} #stmd-global-search-input {
    flex: 1;
    min-width: 0;
    box-sizing: border-box;
    background-color: var(--stmd-gs-raised) !important;
    color: var(--SmartThemeBodyColor) !important;
    border-color: var(--stmd-gs-line) !important;
}
#${OVERLAY_ID} #stmd-global-search-input::placeholder {
    color: var(--SmartThemeBodyColor);
    opacity: .56;
}
#${OVERLAY_ID} #stmd-global-search-go {
    flex: none;
    width: auto;
    white-space: nowrap;
    background-color: var(--stmd-gs-raised);
    color: var(--SmartThemeBodyColor);
    border-color: var(--stmd-gs-line);
}
#${OVERLAY_ID} .stmd-gs-status { min-height: 1.3em; font-size: .92em; opacity: .8; }
#${OVERLAY_ID} .stmd-gs-results {
    overflow-y: auto;
    min-height: 40px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
#${OVERLAY_ID} .stmd-gs-result {
    display: block;
    width: 100%;
    text-align: left;
    color: inherit;
    cursor: pointer;
    border: 1px solid var(--stmd-gs-line);
    border-radius: 8px;
    background: var(--stmd-gs-raised);
    padding: 8px 10px;
}
#${OVERLAY_ID} .stmd-gs-result:hover,
#${OVERLAY_ID} .stmd-gs-result:focus-visible {
    background: var(--stmd-gs-raised-hover);
    outline: none;
}
#${OVERLAY_ID} .stmd-gs-title { font-weight: 600; display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; }
#${OVERLAY_ID} .stmd-gs-title small { font-weight: 400; opacity: .65; }
#${OVERLAY_ID} .stmd-gs-snippet {
    margin-top: 4px;
    font-size: .9em;
    line-height: 1.35;
    opacity: .84;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
}
#${OVERLAY_ID} .stmd-gs-empty { padding: 10px 2px; opacity: .7; }
#${OVERLAY_ID} .stmd-gs-foot { font-size: .82em; opacity: .6; }
.mes.${HIT_CLASS} {
    animation: stmd-global-search-flash 2.8s ease-out 1;
    scroll-margin-top: 16px;
}
@keyframes stmd-global-search-flash {
    0% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--SmartThemeQuoteColor) 95%, transparent); }
    100% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--SmartThemeQuoteColor) 0%, transparent); }
}
`;

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    (document.head || document.documentElement).appendChild(style);
}

function context() {
    return globalThis.SillyTavern?.getContext?.();
}

function toast(message, kind = 'info') {
    try {
        const fn = globalThis.toastr?.[kind] || globalThis.toastr?.info;
        if (fn) fn(message, t('globalChatSearch.title'));
    } catch { /* ignore */ }
}

function termsOf(query) {
    return String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** 在已经打开的聊天里找服务端命中的那条消息（多个词允许跨消息，和服务端一致）。 */
export function findMatchingMessageIndex(chat, query) {
    if (!Array.isArray(chat) || !chat.length) return -1;
    const terms = termsOf(query);
    if (!terms.length) return -1;
    const textOf = (message) => [
        String(message?.mes ?? ''),
        String(message?.name ?? ''),
    ].join('\n').toLowerCase();

    // 先找所有词都在同一条里的（最常见）
    for (let i = 0; i < chat.length; i++) {
        const text = textOf(chat[i]);
        if (terms.every((term) => text.includes(term))) return i;
    }
    // 再和服务端一样允许关键词分散在几条消息里
    let missing = [...terms];
    for (let i = 0; i < chat.length; i++) {
        const text = textOf(chat[i]);
        missing = missing.filter((term) => !text.includes(term));
        if (!missing.length) return i;
    }
    // 至少有词命中的第一条（防止服务端按别的字段命中时完全无提示）
    for (let i = 0; i < chat.length; i++) {
        const text = textOf(chat[i]);
        if (terms.some((term) => text.includes(term))) return i;
    }
    return -1;
}

function formatDate(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(currentLocale() || 'zh-CN', { hour12: false });
}

export const GlobalChatSearch = {
    name: 'global_chat_search',

    _bound: false,
    _overlay: null,
    _input: null,
    _status: null,
    _resultsEl: null,
    _controller: null,
    _timer: 0,
    _query: '',
    _results: [],
    _searching: false,
    _keyHandler: null,
    _viewportHandler: null,

    init() {
        globalThis.__stmdGlobalChatSearch = this;
        ensureStyle();
        if (this._bound) return;
        this._bound = true;
        document.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target?.closest?.('#stmd_global_search_open')) return;
            event.preventDefault();
            this.open();
        });
        this._keyHandler = (event) => {
            if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
            if (String(event.key).toLowerCase() !== 'f') return;
            event.preventDefault();
            if (this._overlay) this.close();
            else this.open();
        };
        document.addEventListener('keydown', this._keyHandler);
    },

    open() {
        if (this._overlay) {
            this._input?.focus();
            return;
        }
        ensureStyle();
        const overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', t('globalChatSearch.ariaLabel'));
        overlay.innerHTML = `
            <div class="stmd-gs-dialog">
                <div class="stmd-gs-head">
                    <i class="fa-solid fa-magnifying-glass"></i>
                    <b>${t('globalChatSearch.title')}</b>
                    <small>${t('globalChatSearch.subtitle')}</small>
                    <button type="button" class="stmd-gs-close" title="${t('globalChatSearch.closeTitle')}" aria-label="${t('common.close')}">×</button>
                </div>
                <div class="stmd-gs-searchrow">
                    <input id="stmd-global-search-input" class="text_pole" type="search" autocomplete="off"
                        placeholder="${t('globalChatSearch.placeholder')}">
                    <button type="button" class="menu_button" id="stmd-global-search-go">${t('globalChatSearch.search')}</button>
                </div>
                <div class="stmd-gs-status" id="stmd-global-search-status">${t('globalChatSearch.initialHint', { limit: SEARCH_LIMIT })}</div>
                <div class="stmd-gs-results" id="stmd-global-search-results"></div>
                <div class="stmd-gs-foot">${t('globalChatSearch.footer')}</div>
            </div>`;
        document.body.appendChild(overlay);
        this._overlay = overlay;
        this._input = overlay.querySelector('#stmd-global-search-input');
        this._status = overlay.querySelector('#stmd-global-search-status');
        this._resultsEl = overlay.querySelector('#stmd-global-search-results');

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) this.close();
        });
        overlay.querySelector('.stmd-gs-close')?.addEventListener('click', () => this.close());
        overlay.querySelector('#stmd-global-search-go')?.addEventListener('click', () => {
            clearTimeout(this._timer);
            void this.search(this._input?.value || '');
        });
        this._input?.addEventListener('input', () => {
            clearTimeout(this._timer);
            this._timer = setTimeout(() => void this.search(this._input?.value || ''), 320);
        });
        this._input?.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.close();
            } else if (event.key === 'Enter') {
                event.preventDefault();
                clearTimeout(this._timer);
                void this.search(this._input?.value || '');
            }
        });
        overlay.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.close();
            }
        });
        this._resultsEl.addEventListener('click', (event) => {
            const button = event.target instanceof Element ? event.target.closest('[data-gs-index]') : null;
            if (!button) return;
            const result = this._results[Number(button.dataset.gsIndex)];
            if (result) void this.openResult(result);
        });
        this._syncToVisualViewport();
        this._viewportHandler = () => this._syncToVisualViewport();
        globalThis.visualViewport?.addEventListener('resize', this._viewportHandler);
        globalThis.visualViewport?.addEventListener('scroll', this._viewportHandler);
        globalThis.addEventListener?.('resize', this._viewportHandler);
        this._input?.focus();
    },

    /**
     * 手机键盘弹出时 iOS 的布局视口不会缩，只是 visualViewport 变小。
     * 把 fixed 遮罩限制到「真正看得见的区域」，align-items:center 才会在
     * 键盘上方的可见区域里居中，而不是留在整屏中心看起来贴到顶部。
     */
    _syncToVisualViewport() {
        const overlay = this._overlay;
        const vv = globalThis.visualViewport;
        if (!overlay || !vv) return;
        overlay.style.top = `${vv.offsetTop}px`;
        overlay.style.left = `${vv.offsetLeft}px`;
        overlay.style.width = `${vv.width}px`;
        overlay.style.height = `${vv.height}px`;
        overlay.style.right = 'auto';
        overlay.style.bottom = 'auto';
    },

    close() {
        clearTimeout(this._timer);
        this._timer = 0;
        try { this._controller?.abort(); } catch { /* ignore */ }
        this._controller = null;
        this._searching = false;
        if (this._viewportHandler) {
            globalThis.visualViewport?.removeEventListener('resize', this._viewportHandler);
            globalThis.visualViewport?.removeEventListener('scroll', this._viewportHandler);
            globalThis.removeEventListener?.('resize', this._viewportHandler);
            this._viewportHandler = null;
        }
        this._overlay?.remove();
        this._overlay = null;
        this._input = null;
        this._status = null;
        this._resultsEl = null;
    },

    async search(query) {
        const normalized = String(query || '').trim();
        if (!normalized) {
            this._controller?.abort();
            this._searching = false;
            this._query = '';
            this._results = [];
            if (this._status) this._status.textContent = t('globalChatSearch.initialHint', { limit: SEARCH_LIMIT });
            if (this._resultsEl) this._resultsEl.replaceChildren();
            return;
        }
        if (!this._overlay) return;
        if (this._searching && normalized === this._query) return;
        this._query = normalized;
        try { this._controller?.abort(); } catch { /* ignore */ }
        this._controller = new AbortController();
        this._searching = true;
        if (this._status) this._status.textContent = t('globalChatSearch.searching');
        if (this._resultsEl) this._resultsEl.replaceChildren();
        try {
            const ctx = context();
            if (!ctx?.getRequestHeaders) throw new Error(t('globalChatSearch.noContext'));
            const response = await fetch('/api/chats/search', {
                method: 'POST',
                headers: ctx.getRequestHeaders(),
                body: JSON.stringify({ query: normalized, all: true, max: SEARCH_LIMIT }),
                signal: this._controller.signal,
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (!this._overlay || this._query !== normalized) return;
            this._results = Array.isArray(data) ? data : [];
            this._renderResults(this._results, normalized);
        } catch (error) {
            if (error?.name === 'AbortError') return;
            if (this._status && this._overlay) this._status.textContent = t('globalChatSearch.searchFailed', { message: error?.message || error });
        } finally {
            this._searching = false;
        }
    },

    _renderResults(results, query) {
        if (!this._overlay) return;
        if (this._resultsEl) this._resultsEl.replaceChildren();
        if (!results.length) {
            if (this._status) this._status.textContent = t('globalChatSearch.noResults');
            const empty = document.createElement('div');
            empty.className = 'stmd-gs-empty';
            empty.textContent = t('globalChatSearch.retryHint');
            this._resultsEl?.appendChild(empty);
            return;
        }
        if (this._status) {
            this._status.textContent = results.length >= SEARCH_LIMIT
                ? t('globalChatSearch.limitedResults', { limit: SEARCH_LIMIT })
                : t('globalChatSearch.foundResults', { count: results.length });
        }
        const ctx = context();
        const chars = ctx?.characters || [];
        const groups = ctx?.groups || [];
        for (let i = 0; i < results.length; i++) {
            const r = results[i];
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'stmd-gs-result';
            button.dataset.gsIndex = String(i);

            const title = document.createElement('div');
            title.className = 'stmd-gs-title';
            let owner = t('globalChatSearch.unassigned');
            if (r.group) {
                owner = groups.find((g) => g.id === r.group)?.name || t('globalChatSearch.groupChat');
            } else if (r.avatar) {
                owner = chars.find((c) => c.avatar === r.avatar)?.name || String(r.avatar).replace(/\.[^.]+$/, '');
            }
            const titleText = document.createElement('span');
            titleText.textContent = owner;
            const filename = document.createElement('small');
            filename.textContent = r.file_name || '';
            title.append(titleText, filename);

            const snippet = document.createElement('div');
            snippet.className = 'stmd-gs-snippet';
            snippet.textContent = String(r.match_message || r.preview_message || '').replace(/\s+/g, ' ').trim().slice(0, 1200);

            const meta = document.createElement('small');
            meta.style.opacity = '.6';
            const bits = [];
            if (r.message_count != null) bits.push(t('globalChatSearch.messageCount', { count: r.message_count }));
            if (r.last_mes) bits.push(formatDate(r.last_mes));
            meta.textContent = bits.join(' · ');

            button.append(title, snippet, meta);
            this._resultsEl?.appendChild(button);
        }
    },

    async openResult(result) {
        const query = this._query;
        this.close();
        const ctx = context();
        if (!ctx) {
            toast(t('globalChatSearch.cannotOpenNoContext'), 'error');
            return;
        }
        toast(t('globalChatSearch.opening'), 'info');
        try {
            if (result.group) {
                const groupChats = await import(GROUP_CHATS_MODULE_URL);
                await groupChats.openGroupById(result.group);
                await groupChats.openGroupChat(result.group, result.file_name);
            } else if (result.avatar) {
                const characterId = ctx.characters.findIndex((character) => character.avatar === result.avatar);
                if (characterId < 0) throw new Error(t('globalChatSearch.avatarNotFound', { avatar: result.avatar }));
                await ctx.selectCharacterById(characterId);
                await ctx.openCharacterChat(result.file_name);
            } else {
                throw new Error(t('globalChatSearch.resultNoOwner'));
            }
            await new Promise((resolve) => setTimeout(resolve, 80));
            await this.revealMatch(query);
        } catch (error) {
            toast(t('globalChatSearch.openFailed', { message: error?.message || error }), 'error');
        }
    },

    async revealMatch(query) {
        const ctx = context();
        const chat = ctx?.chat;
        let index = findMatchingMessageIndex(chat, query);
        if (index < 0) {
            toast(t('globalChatSearch.openedNoFloor'), 'info');
            return;
        }
        await this.ensureMessageRendered(index);
        const el = document.querySelector(`#chat > .mes[mesid="${index}"]`);
        if (!el) {
            toast(t('globalChatSearch.openedButHidden'), 'warning');
            return;
        }
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add(HIT_CLASS);
        setTimeout(() => el.classList.remove(HIT_CLASS), 3200);
    },

    async ensureMessageRendered(index) {
        let el = document.querySelector(`#chat > .mes[mesid="${index}"]`);
        if (el) return true;
        const firstEl = document.querySelector('#chat > .mes');
        const firstId = Number(firstEl?.getAttribute('mesid'));
        if (!firstEl || !Number.isFinite(firstId)) return false;
        if (index < firstId && typeof script.showMoreMessages === 'function') {
            // 一次加载区间 [index, firstId) 而不是循环点很多次
            await script.showMoreMessages(firstId - index);
        }
        for (let i = 0; i < 200 && !el; i++) {
            if (typeof script.showMoreMessages !== 'function') break;
            await script.showMoreMessages();
            el = document.querySelector(`#chat > .mes[mesid="${index}"]`);
        }
        return Boolean(el);
    },

    debugInfo() {
        return { open: Boolean(this._overlay), query: this._query, results: this._results.length };
    },
};
