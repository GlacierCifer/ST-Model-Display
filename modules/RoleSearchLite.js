/**
 * 显示优化 · 虚拟角色 / 用户角色搜索轻量结果视图（roleSearchLite）
 *
 * 问题：酒馆原生搜索每次输入都会重新走一遍 printCharacters() / getUserAvatars()，
 *   清空并重建整个分页列表（分页插件重新初始化 + 50/1000 张卡 DOM 重建）。角色/人设很多时，
 *   输入（尤其是拼音输入法组字）会反复触发重建 → 画面整块闪、重排/重算样式、掉帧。
 *
 * 做法（1.19.116）：
 *   1. 捕获阶段拦住这两个搜索框的原生 input（合成事件 `trigger('input')` 不拦）；
 *   2. 搜索结果仍用酒馆自己的筛选/模糊搜索（entitiesFilter + getEntitiesList / personasFilter），
 *      所以匹配规则、过滤状态和原来一致；
 *   3. 不重建原列表：在**原容器里**（#rm_print_characters_block / #user_avatar_block）
 *      加 `data-stmd-role-searching` 并把原有子项用 CSS 藏起来，再用酒馆原生模板/原生
 *      block builder 克隆出结果卡（#character_template、group-chats 的 getGroupBlock、
 *      tags 的 getTagBlock、#user_avatar_template）塞进同一个容器，
 *      这样所有按 `#rm_print_characters_block ...` / `#user_avatar_block .avatar-container`
 *      写的主题/自定义 CSS 都能原样命中（用户 CSS 亲测）；
 *   4. 点结果仍走原生选择逻辑（.character_select / .group_select / .bogus_folder_select 的
 *      原生委托事件，人设则是 #user_avatar_block .avatar-container 的原生委托 → setUserAvatar），
 *      选完自动清空搜索、恢复原列表；
 *   5. 清空搜索时只是去掉搜寻态属性 + 移除我们追加的节点，原列表 DOM 没动过；
 *   6. 关掉开关：移除监听、生成的结果节点与样式，并把所有状态恢复原样，等于没装过。
 *
 * 注意：不写 entitiesFilter / personasFilter 的 filterData.SEARCH·PERSONA_SEARCH 常驻值
 * （只在调用筛选的同步区间临时赋值/临时覆盖，随后还原），这样搜索期间其它代码触发的
 * printCharacters() / getUserAvatars() 仍按「没有搜索词」的普通列表走；万一真被触发把
 * 容器重建了，MutationObserver 会按当前搜索词补画一次。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { FILTER_TYPES } from '../../../../../scripts/filters.js';
import { power_user } from '../../../../../scripts/power-user.js';
import * as personaModule from '../../../../../scripts/personas.js';
import * as groupModule from '../../../../../scripts/group-chats.js';
import * as tagsModule from '../../../../../scripts/tags.js';
import { getPermanentAssistantAvatar } from '../../../../../scripts/welcome-screen.js';
import { AvatarOptimize } from './AvatarOptimize.js';
import { t } from './shared/messages.js';
import { debug } from './util.js';

const DEFAULTS = { roleSearchLite: true, personaSearchNameOnly: true };
const STYLE_ID = 'stmd-role-search-lite-style';
const SEARCHING_ATTR = 'data-stmd-role-searching';
const OWNED_ATTR = 'data-stmd-role-owned';
const OWNED_ROW = 'row';
const OWNED_UI = 'ui';
const HEAD_CLASS = 'stmd-role-result-head';
const PAGE_ROWS = 80;
const DEBOUNCE_MS = 300;
const PERSONA_CACHE_MS = 4000;

const STYLE_TEXT = `
/* 搜索中：原容器的子项（原有列表）用 CSS 藏起来 —— 节点不动，CSS 作用域（#rm_print_characters_block /
   #user_avatar_block）也还在；结果卡是同一个容器里的子元素，主题规则照样命中。 */
#rm_print_characters_block[${SEARCHING_ATTR}] > :not([${OWNED_ATTR}]),
#user_avatar_block[${SEARCHING_ATTR}] > :not([${OWNED_ATTR}]) {
    display: none !important;
}
#rm_print_characters_block .${HEAD_CLASS},
#user_avatar_block .${HEAD_CLASS} {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
    /* #rm_print_characters_block 是纵向 flex，这里不能写 flex-basis:100%（会变成 100% 高度）；
       #user_avatar_block 是横向 wrap，用 flex-basis:100% 让它独占一行。 */
    flex: 0 0 auto;
    width: 100%;
    box-sizing: border-box;
    padding: 2px 4px;
    font-size: 12px;
    line-height: 1.5;
    opacity: .85;
}
#user_avatar_block .${HEAD_CLASS} {
    flex-basis: 100%;
}
#rm_print_characters_block .${HEAD_CLASS} .stmd-role-result-clear,
#user_avatar_block .${HEAD_CLASS} .stmd-role-result-clear {
    margin-left: auto;
    padding: 1px 8px;
    border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, currentColor) 70%, transparent);
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
}
#rm_print_characters_block .stmd-role-result-more,
#user_avatar_block .stmd-role-result-more {
    align-self: center;
    margin: 2px auto 6px;
    padding: 4px 14px;
    border: 1px solid color-mix(in srgb, var(--SmartThemeBorderColor, currentColor) 70%, transparent);
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 12px;
    cursor: pointer;
}
#rm_print_characters_block .stmd-role-result-more[hidden],
#user_avatar_block .stmd-role-result-more[hidden],
#rm_print_characters_pagination[hidden],
#persona_pagination_container[hidden] {
    display: none !important;
}
#rm_print_characters_block .stmd-role-result-fallback,
#user_avatar_block .stmd-role-result-fallback {
    padding: 6px 8px;
    cursor: pointer;
}
`;

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[角色搜索] 设置保存失败', error);
    }
}

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    document.head.appendChild(style);
}

function removeStyle() {
    document.getElementById(STYLE_ID)?.remove();
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

export const RoleSearch = {
    name: 'role_search_lite',

    _installed: false,
    _composingEl: null,
    _personaCache: { list: null, at: 0 },
    _charObserver: null,
    _personaObserver: null,

    _char: {
        active: false,
        query: '',
        timer: 0,
        seq: 0,
        all: [],
        shown: 0,
        headEl: null,
        headTextEl: null,
        moreEl: null,
    },

    _persona: {
        active: false,
        query: '',
        timer: 0,
        seq: 0,
        all: [],
        shown: 0,
        headEl: null,
        headTextEl: null,
        moreEl: null,
    },

    isEnabled() {
        return getDisplaySettings().roleSearchLite !== false;
    },

    getSettings() {
        return { enabled: this.isEnabled() };
    },

    /** 人设搜索是否只按「人设名」匹配（关 = 酒馆原生模糊搜索：名字 + 描述、阈值较宽）。 */
    isNameOnlyEnabled() {
        return getDisplaySettings().personaSearchNameOnly !== false;
    },

    setNameOnlyEnabled(enabled) {
        getDisplaySettings().personaSearchNameOnly = Boolean(enabled);
        saveSettings();
        if (this._persona.active && this._persona.query) {
            void this._runPersonas(this._persona.query);
        }
    },

    setEnabled(enabled) {
        const next = Boolean(enabled);
        getDisplaySettings().roleSearchLite = next;
        saveSettings();
        if (!next) {
            this._exitCharacters({ clearInput: false });
            this._exitPersonas({ clearInput: false });
        }
        this.applyState();
    },

    init() {
        globalThis.__stmdRoleSearch = this;
        this.applyState();
    },

    applyState() {
        if (this.isEnabled()) this._install();
        else this._uninstall();
    },

    /** 当前是否处于（由本模块接管的）搜索展示状态，供调试/自测。 */
    isSearchActive(kind) {
        if (kind === 'characters') return this._char.active;
        if (kind === 'personas') return this._persona.active;
        return this._char.active || this._persona.active;
    },

    // ───────────────────────── 事件 / 安装 ─────────────────────────

    _install() {
        if (this._installed) return;
        this._installed = true;
        ensureStyle();

        this._onInputCapture = (event) => this._handleInputCapture(event);
        this._onCompositionStart = (event) => {
            if (this._isOurInput(event.target)) this._composingEl = event.target;
        };
        this._onCompositionEnd = (event) => {
            if (!this._isOurInput(event.target)) return;
            this._composingEl = null;
            const input = event.target;
            setTimeout(() => this._handleValue(input), 0);
        };
        this._onEscape = (event) => {
            if (event.key !== 'Escape') return;
            if (event.target?.id === 'character_search_bar' && this._char.active) {
                this._clearCharacters();
            } else if (event.target?.id === 'persona_search_bar' && this._persona.active) {
                this._clearPersonas();
            }
        };
        this._onTagFilterClick = (event) => {
            if (!this._char.active) return;
            if (!event.target?.closest?.('#rm_characters_block .rm_tag_filter')) return;
            // 原生点击处理在冒泡阶段才会改过滤状态，稍后再按最新状态重算。
            setTimeout(() => {
                if (this._char.active) this._runCharacters(this._char.query);
            }, 30);
        };
        // 点结果卡：先把搜索态收起来（清输入 + 去掉 searching 属性），但结果节点要留到
        // 本次 click 传播完 —— 否则原生委托处理器（document 冒泡）就找不到被点的节点了。
        this._onResultClickCapture = (event) => {
            const target = /** @type {Element} */ (event.target);
            const row = target?.closest?.(`[${OWNED_ATTR}="${OWNED_ROW}"]`);
            if (!row) return;
            if (row.closest('#rm_print_characters_block') && this._char.active) {
                this._exitCharacters({ clearInput: true, keepOwned: true });
                setTimeout(() => {
                    if (!this._char.active) this._purgeCharactersOwned();
                }, 0);
            } else if (row.closest('#user_avatar_block') && this._persona.active) {
                this._exitPersonas({ clearInput: true, keepOwned: true });
                setTimeout(() => {
                    if (!this._persona.active) this._purgePersonasOwned();
                }, 0);
            }
        };

        document.addEventListener('input', this._onInputCapture, true);
        document.addEventListener('compositionstart', this._onCompositionStart, true);
        document.addEventListener('compositionend', this._onCompositionEnd, true);
        document.addEventListener('keydown', this._onEscape, true);
        document.addEventListener('click', this._onTagFilterClick, true);
        document.addEventListener('click', this._onResultClickCapture, true);

        // 程序化（jQuery trigger）改动搜索框时，原生捕获不到；用它来恢复/跟进视图。
        this._onJqInput = (event) => {
            const input = event.target;
            if (!this._isOurInput(input)) return;
            if (this._composingEl === input) return;
            this._handleValue(input);
        };
        this._jq = globalThis.jQuery;
        this._jq?.(document).on('input.stmdRoleSearchLite', '#character_search_bar, #persona_search_bar', this._onJqInput);
    },

    _disconnectObservers() {
        this._charObserver?.disconnect();
        this._charObserver = null;
        this._personaObserver?.disconnect();
        this._personaObserver = null;
    },

    _uninstall() {
        if (!this._installed) {
            // 开关关闭时也可能残留上次异常中断的状态，清干净。
            this._exitCharacters({ clearInput: false });
            this._exitPersonas({ clearInput: false });
            this._disconnectObservers();
            removeStyle();
            return;
        }
        this._installed = false;
        document.removeEventListener('input', this._onInputCapture, true);
        document.removeEventListener('compositionstart', this._onCompositionStart, true);
        document.removeEventListener('compositionend', this._onCompositionEnd, true);
        document.removeEventListener('keydown', this._onEscape, true);
        document.removeEventListener('click', this._onTagFilterClick, true);
        document.removeEventListener('click', this._onResultClickCapture, true);
        this._jq?.(document).off('.stmdRoleSearchLite', '#character_search_bar, #persona_search_bar', this._onJqInput);

        this._exitCharacters({ clearInput: false });
        this._exitPersonas({ clearInput: false });
        this._disconnectObservers();
        removeStyle();
    },

    _isOurInput(target) {
        return Boolean(target && (target.id === 'character_search_bar' || target.id === 'persona_search_bar'));
    },

    _handleInputCapture(event) {
        if (!this.isEnabled()) return;
        if (!this._isOurInput(event.target)) return;
        const input = event.target;
        // 输入法组字期间不要触发搜索；等 compositionend（或紧随其后的 input）。
        if (event.isComposing || this._composingEl === input) {
            event.stopImmediatePropagation();
            event.stopPropagation();
            return;
        }
        const query = String(input.value ?? '');
        if (!query.trim()) {
            // 空搜索：交给原生处理（filterData 本来就是空，不会触发重建），这里只恢复视图。
            if (input.id === 'character_search_bar') {
                if (this._char.active) this._exitCharacters({ clearInput: false });
            } else if (this._persona.active) {
                this._exitPersonas({ clearInput: false });
            }
            return;
        }
        // 在 document 捕获阶段挡掉原生 handler（它会把整张列表重建）；
        // 之后只在原容器里画我们自己的结果卡。逐字输入时 300ms 防抖会合并中间状态，
        // 避免「先出前一版结果、停一下又换最终结果」的闪动（与酒馆原生搜索的防抖接近）。
        event.stopImmediatePropagation();
        event.stopPropagation();
        this._scheduleFor(input, query);
    },

    /**
     * 程序化改动搜索框（jQuery trigger / compositionend）后的补处理：
     * 这些事件不经过原生捕获，原生 handler 可能已同步跑过，这里跟上去展示结果 / 恢复视图。
     * @param {HTMLInputElement} input
     */
    _handleValue(input) {
        if (!this.isEnabled()) return;
        const query = String(input.value ?? '');
        if (!query.trim()) {
            if (input.id === 'character_search_bar') {
                if (this._char.active) this._exitCharacters({ clearInput: false });
            } else if (this._persona.active) {
                this._exitPersonas({ clearInput: false });
            }
            return;
        }
        this._scheduleFor(input, query);
    },

    _scheduleFor(input, query) {
        if (input.id === 'character_search_bar') this._scheduleCharacters(query);
        else this._schedulePersonas(query);
    },

    // ───────────────────────── 虚拟角色 ─────────────────────────

    _scheduleCharacters(query) {
        const st = this._char;
        st.query = query;
        clearTimeout(st.timer);
        st.timer = setTimeout(() => {
            st.timer = 0;
            this._runCharacters(query);
        }, DEBOUNCE_MS);
    },

    _ensureCharObserver() {
        if (this._charObserver) return;
        const container = document.getElementById('rm_print_characters_block');
        if (!container) return;
        this._charObserver = new MutationObserver(() => {
            if (!this._char.active) return;
            if (this._char.headEl?.isConnected) return;
            const query = this._char.query || '';
            if (!query.trim()) return;
            // 原生列表被别的逻辑重建了：按当前搜索词补画一次（隐藏态/结果都会回来）。
            clearTimeout(this._char.timer);
            this._char.timer = setTimeout(() => {
                this._char.timer = 0;
                this._runCharacters(query);
            }, DEBOUNCE_MS);
        });
        this._charObserver.observe(container, { childList: true });
    },

    _runCharacters(query) {
        const st = this._char;
        const seq = ++st.seq;
        let entities = [];
        const helper = script.entitiesFilter;
        try {
            const prev = helper.filterData[FILTER_TYPES.SEARCH];
            helper.filterData[FILTER_TYPES.SEARCH] = query;
            try {
                entities = script.getEntitiesList({ doFilter: true });
            } finally {
                helper.filterData[FILTER_TYPES.SEARCH] = prev;
            }
        } catch (error) {
            debug('[角色搜索] 计算虚拟角色结果失败，回退原生搜索', error);
            this._exitCharacters({ clearInput: false });
            return;
        }
        if (seq !== st.seq) return;

        // 原生搜索会把排序切成「搜索相关度」：文件夹在最前，其余按分数升序。照着做。
        try {
            const scoreOf = (entity) => {
                const value = helper.getScore(FILTER_TYPES.SEARCH, `${entity.type}.${entity.id}`);
                return typeof value === 'number' ? value : Number.POSITIVE_INFINITY;
            };
            entities.sort((a, b) => {
                if (a.type === 'tag' || b.type === 'tag') {
                    return (a.type === 'tag' ? -1 : 1) - (b.type === 'tag' ? -1 : 1);
                }
                return scoreOf(a) - scoreOf(b);
            });
        } catch (error) {
            debug('[角色搜索] 结果排序失败（忽略，用原顺序）', error);
        }
        try { helper.clearScoreCache?.(); } catch { /* 清缓存失败不影响展示 */ }

        st.all = entities;
        st.query = query;
        st.active = true;
        this._enterCharacters();
        this._paintCharacters(true);
    },

    _enterCharacters() {
        const container = document.getElementById('rm_print_characters_block');
        if (container) container.setAttribute(SEARCHING_ATTR, '1');
        const pagination = document.getElementById('rm_print_characters_pagination');
        if (pagination) pagination.hidden = true;
        this._ensureCharObserver();
    },

    _purgeCharactersOwned() {
        const container = document.getElementById('rm_print_characters_block');
        if (container) {
            container.querySelectorAll(`:scope > [${OWNED_ATTR}]`).forEach((node) => node.remove());
        }
        const st = this._char;
        st.headEl = null;
        st.headTextEl = null;
        st.moreEl = null;
    },

    _paintCharacters(reset) {
        const st = this._char;
        const container = document.getElementById('rm_print_characters_block');
        if (!container) return;
        if (reset) {
            this._purgeCharactersOwned();
            st.shown = 0;
            const head = el('div', HEAD_CLASS);
            head.setAttribute(OWNED_ATTR, OWNED_UI);
            st.headTextEl = el('span', 'stmd-role-result-count');
            head.appendChild(st.headTextEl);
            const clear = el('button', 'stmd-role-result-clear', t('roleSearch.clear'));
            clear.type = 'button';
            clear.addEventListener('click', () => this._clearCharacters());
            head.appendChild(clear);
            container.appendChild(head);
            st.headEl = head;

            st.moreEl = el('button', 'stmd-role-result-more');
            st.moreEl.type = 'button';
            st.moreEl.setAttribute(OWNED_ATTR, OWNED_UI);
            st.moreEl.addEventListener('click', () => this._paintCharacters(false));
            container.appendChild(st.moreEl);
        }
        if (!st.moreEl) return;

        const total = st.all.length;
        const end = Math.min(total, st.shown + PAGE_ROWS);
        const fragment = document.createDocumentFragment();
        for (let i = st.shown; i < end; i++) fragment.appendChild(this._createCharacterResult(st.all[i]));
        container.insertBefore(fragment, st.moreEl);
        st.shown = end;

        if (total === 0) {
            st.headTextEl.textContent = t('roleSearch.empty');
        } else {
            st.headTextEl.textContent = t('roleSearch.head', { query: st.query, count: total })
                + (st.shown < total ? ` ${t('roleSearch.shown', { shown: st.shown, total })}` : '');
        }
        if (st.moreEl) {
            st.moreEl.hidden = st.shown >= total;
            st.moreEl.textContent = st.shown < total
                ? t('roleSearch.showMore', { count: Math.min(PAGE_ROWS, total - st.shown) })
                : '';
        }
    },

    /** 画一条结果：优先用酒馆自己的 block builder / 模板，失败才用极简兜底。 */
    _createCharacterResult(entity) {
        let node = null;
        try {
            if (entity.type === 'character') node = this._nativeCharacterBlock(entity);
            else if (entity.type === 'group') node = this._nativeGroupBlock(entity);
            else if (entity.type === 'tag') node = this._nativeFolderBlock(entity);
        } catch (error) {
            debug('[角色搜索] 原生样式结果卡构建失败，使用兜底行', error);
        }
        if (!node) node = this._fallbackCharacterResult(entity);
        node.setAttribute(OWNED_ATTR, OWNED_ROW);
        return node;
    },

    /** 复刻酒馆 script.js 的 getCharacterBlock（原生模板 + 原生字段处理），拿到的就是原生词条样式。 */
    _nativeCharacterBlock(entity) {
        const $ = globalThis.jQuery;
        if (!$) return null;
        const item = entity.item || {};
        let this_avatar = script.default_avatar;
        if (item.avatar != 'none') {
            this_avatar = script.getThumbnailUrl('avatar', item.avatar);
        }
        // Populate the template（与酒馆 getCharacterBlock 一致，但 id 用不冲突的 stmd_ 前缀）
        const template = $('#character_template .character_select').clone();
        template.attr({ 'data-chid': entity.id, 'id': `stmd_role_CharID${entity.id}` });
        template.find('img').attr('src', this_avatar).attr('alt', item.name)
            .attr('loading', 'lazy').attr('decoding', 'async');
        template.find('.avatar').attr('title', `[Character] ${item.name}\nFile: ${item.avatar}`);
        template.find('.ch_name').text(item.name).attr('title', `[Character] ${item.name}`);
        if (power_user.show_card_avatar_urls) {
            template.find('.ch_avatar_url').text(item.avatar);
        }
        template.find('.ch_fav_icon').css('display', 'none');
        template.toggleClass('is_fav', item.fav || item.fav == 'true');
        template.find('.ch_fav').val(item.fav);

        const isAssistant = item.avatar === getPermanentAssistantAvatar();
        if (!isAssistant) {
            template.find('.ch_assistant').remove();
        }

        const description = item.data?.creator_notes || '';
        if (description) {
            template.find('.ch_description').text(description);
        } else {
            template.find('.ch_description').hide();
        }

        const auxFieldName = power_user.aux_field || 'character_version';
        const auxFieldValue = (item.data && item.data[auxFieldName]) || '';
        if (auxFieldValue) {
            template.find('.character_version').text(auxFieldValue);
        } else {
            template.find('.character_version').hide();
        }

        // Display inline tags
        const tagsElement = template.find('.tags');
        tagsModule.printTagList(tagsElement, { forEntityOrKey: entity.id, tagOptions: { isCharacterList: true } });
        return template[0] || null;
    },

    _nativeGroupBlock(entity) {
        if (!globalThis.jQuery || typeof groupModule.getGroupBlock !== 'function') return null;
        const block = groupModule.getGroupBlock(entity.item);
        return block?.[0] || null;
    },

    _nativeFolderBlock(entity) {
        if (!globalThis.jQuery || typeof tagsModule.getTagBlock !== 'function') return null;
        const block = tagsModule.getTagBlock(entity.item, entity.entities || [], entity.hidden || 0, Boolean(entity.isUseless));
        const node = block?.[0] || null;
        // 原列表里也有同名 id（BogusFolder…），结果卡里去掉 id 避免重复 id 干扰主题/脚本。
        node?.removeAttribute('id');
        return node;
    },

    _fallbackCharacterResult(entity) {
        const item = entity.item || {};
        const row = document.createElement('div');
        row.className = 'stmd-role-result-fallback';
        if (entity.type === 'character') {
            row.classList.add('character_select');
            row.dataset.chid = String(entity.id);
        } else if (entity.type === 'group') {
            row.classList.add('group_select');
            row.dataset.chid = String(item.id ?? entity.id);
        } else {
            row.classList.add('bogus_folder_select');
            row.setAttribute('tagid', String(item.id ?? entity.id));
        }
        row.textContent = item.name || '';
        return row;
    },

    _exitCharacters({ clearInput = false, keepOwned = false } = {}) {
        const st = this._char;
        clearTimeout(st.timer);
        st.timer = 0;
        st.seq++;
        st.active = false;
        st.all = [];
        st.shown = 0;
        const container = document.getElementById('rm_print_characters_block');
        if (container) container.removeAttribute(SEARCHING_ATTR);
        const pagination = document.getElementById('rm_print_characters_pagination');
        if (pagination) pagination.hidden = false;
        st.headEl = null;
        st.headTextEl = null;
        st.moreEl = null;
        if (!keepOwned) this._purgeCharactersOwned();
        if (clearInput) {
            const input = document.getElementById('character_search_bar');
            if (input) input.value = '';
        }
        // 程序化 trigger 的非常规路径下原生 filterData 可能被设了值，退出时收干净。
        try {
            const helper = script.entitiesFilter;
            if (helper?.filterData?.[FILTER_TYPES.SEARCH]) {
                helper.filterData[FILTER_TYPES.SEARCH] = '';
                helper.clearScoreCache?.();
                helper.clearFuzzySearchCaches?.();
            }
        } catch { /* ignore */ }
    },

    _clearCharacters() {
        const input = document.getElementById('character_search_bar');
        if (input) input.value = '';
        this._exitCharacters({ clearInput: false });
    },

    // ───────────────────────── 用户角色（人设） ─────────────────────────

    _schedulePersonas(query) {
        const st = this._persona;
        st.query = query;
        clearTimeout(st.timer);
        st.timer = setTimeout(() => {
            st.timer = 0;
            void this._runPersonas(query);
        }, DEBOUNCE_MS);
    },

    _ensurePersonaObserver() {
        if (this._personaObserver) return;
        const container = document.getElementById('user_avatar_block');
        if (!container) return;
        this._personaObserver = new MutationObserver(() => {
            if (!this._persona.active) return;
            if (this._persona.headEl?.isConnected) return;
            const query = this._persona.query || '';
            if (!query.trim()) return;
            clearTimeout(this._persona.timer);
            this._persona.timer = setTimeout(() => {
                this._persona.timer = 0;
                void this._runPersonas(query);
            }, DEBOUNCE_MS);
        });
        this._personaObserver.observe(container, { childList: true });
    },

    /**
     * 可搜的人设头像文件名列表。
     * 优先用 power_user.personas 的键（页面启动时原生 getUserAvatars 已经拉过并在
     * addMissingPersonas 里补全），这样搜索不需要再发一次网络请求 —— 跨境链路一次
     * /api/avatars/get 可能就要好几秒。只有 personas 里一条都没有时才回退去问服务器。
     * @returns {string[]|Promise<string[]>}
     */
    _loadPersonaAvatarIds() {
        const cache = this._personaCache;
        if (Array.isArray(cache.list) && Date.now() - cache.at < PERSONA_CACHE_MS) return cache.list;
        const known = Object.keys(power_user.personas || {});
        if (known.length) {
            cache.list = known;
            cache.at = Date.now();
            return known;
        }
        return this._fetchPersonaAvatarIds();
    },

    async _fetchPersonaAvatarIds() {
        const cache = this._personaCache;
        const response = await fetch('/api/avatars/get', {
            method: 'POST',
            headers: script.getRequestHeaders({ omitContentType: true }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const list = await response.json();
        if (!Array.isArray(list)) throw new Error('bad avatar list');
        cache.list = list;
        cache.at = Date.now();
        return list;
    },

    async _runPersonas(query) {
        const st = this._persona;
        const seq = ++st.seq;
        let avatars;
        try {
            avatars = await this._loadPersonaAvatarIds();
        } catch (error) {
            debug('[角色搜索] 读取人设列表失败，回退原生搜索', error);
            if (seq === st.seq) this._exitPersonas({ clearInput: false });
            return;
        }
        if (seq !== st.seq) return;

        let list = avatars;
        try {
            // 和原生 personaSearchFilter 一样：用 personasFilter 的筛选/模糊搜索（临时覆盖搜索词，不改常驻状态）。
            list = personaModule.personasFilter.applyFilters(avatars, {
                tempOverrides: { [FILTER_TYPES.PERSONA_SEARCH]: query },
            });
        } catch (error) {
            debug('[角色搜索] 计算人设结果失败，回退原生搜索', error);
            if (seq === st.seq) this._exitPersonas({ clearInput: false });
            return;
        }
        if (seq !== st.seq) return;

        try {
            const scoreOf = (key) => {
                const value = personaModule.personasFilter.getScore(FILTER_TYPES.PERSONA_SEARCH, key);
                return typeof value === 'number' ? value : Number.POSITIVE_INFINITY;
            };
            list = [...list].sort((a, b) => scoreOf(a) - scoreOf(b));
        } catch (error) {
            debug('[角色搜索] 人设结果排序失败（忽略，用原顺序）', error);
        }
        // 酒馆原生的人设模糊搜索把描述里沾边的也算上（搜「爱」会出 12/14 条）。
        // 默认再做一道「人设名包含关键词」的过滤；关掉这个开关就回到原生模糊搜索的结果。
        if (this.isNameOnlyEnabled()) {
            try {
                const needle = query.trim().toLowerCase();
                list = list.filter((id) => String(power_user.personas?.[id] || '').toLowerCase().includes(needle));
            } catch (error) {
                debug('[角色搜索] 人设名过滤失败（保留原结果）', error);
            }
        }
        try { personaModule.personasFilter.clearScoreCache?.(); } catch { /* ignore */ }

        st.all = list;
        st.query = query;
        st.active = true;
        this._enterPersonas();
        this._paintPersonas(true);
    },

    _enterPersonas() {
        const container = document.getElementById('user_avatar_block');
        if (container) container.setAttribute(SEARCHING_ATTR, '1');
        const pagination = document.getElementById('persona_pagination_container');
        if (pagination) pagination.hidden = true;
        this._ensurePersonaObserver();
    },

    _purgePersonasOwned() {
        const container = document.getElementById('user_avatar_block');
        if (container) {
            container.querySelectorAll(`:scope > [${OWNED_ATTR}]`).forEach((node) => node.remove());
        }
        const st = this._persona;
        st.headEl = null;
        st.headTextEl = null;
        st.moreEl = null;
    },

    _paintPersonas(reset) {
        const st = this._persona;
        const container = document.getElementById('user_avatar_block');
        if (!container) return;
        if (reset) {
            this._purgePersonasOwned();
            st.shown = 0;
            const head = el('div', HEAD_CLASS);
            head.setAttribute(OWNED_ATTR, OWNED_UI);
            st.headTextEl = el('span', 'stmd-role-result-count');
            head.appendChild(st.headTextEl);
            const clear = el('button', 'stmd-role-result-clear', t('roleSearch.clear'));
            clear.type = 'button';
            clear.addEventListener('click', () => this._clearPersonas());
            head.appendChild(clear);
            container.appendChild(head);
            st.headEl = head;

            st.moreEl = el('button', 'stmd-role-result-more');
            st.moreEl.type = 'button';
            st.moreEl.setAttribute(OWNED_ATTR, OWNED_UI);
            st.moreEl.addEventListener('click', () => this._paintPersonas(false));
            container.appendChild(st.moreEl);
        }
        if (!st.moreEl) return;

        const total = st.all.length;
        const end = Math.min(total, st.shown + PAGE_ROWS);
        const fragment = document.createDocumentFragment();
        for (let i = st.shown; i < end; i++) fragment.appendChild(this._createPersonaResult(st.all[i]));
        container.insertBefore(fragment, st.moreEl);
        st.shown = end;

        if (total === 0) {
            st.headTextEl.textContent = t('roleSearch.empty');
        } else {
            st.headTextEl.textContent = t('roleSearch.head', { query: st.query, count: total })
                + (st.shown < total ? ` ${t('roleSearch.shown', { shown: st.shown, total })}` : '');
        }
        if (st.moreEl) {
            st.moreEl.hidden = st.shown >= total;
            st.moreEl.textContent = st.shown < total
                ? t('roleSearch.showMore', { count: Math.min(PAGE_ROWS, total - st.shown) })
                : '';
        }
    },

    /** 复刻酒馆 personas.js 的 getUserAvatarBlock（#user_avatar_template），原样人设词条样式。 */
    _createPersonaResult(id) {
        let node = null;
        try {
            node = this._nativePersonaBlock(id);
        } catch (error) {
            debug('[角色搜索] 原生样式人设卡构建失败，使用兜底行', error);
        }
        if (!node) {
            node = document.createElement('div');
            node.className = 'stmd-role-result-fallback';
            node.textContent = String(power_user.personas?.[id] || id);
        }
        node.setAttribute(OWNED_ATTR, OWNED_ROW);
        return node;
    },

    _nativePersonaBlock(id) {
        const $ = globalThis.jQuery;
        if (!$) return null;
        const template = $('#user_avatar_template .avatar-container').clone();
        const personaName = power_user.personas?.[id];
        const desc = power_user.persona_descriptions?.[id];
        const personaDescription = desc?.description;
        const personaTitle = desc?.title;

        template.find('.ch_name').text(personaName || '[Unnamed Persona]');
        template.find('.ch_description')
            .text(personaDescription || $('#user_avatar_block').attr('no_desc_text'))
            .toggleClass('text_muted', !personaDescription);
        template.find('.ch_additional_info').text(personaTitle || '');
        template.attr('data-avatar-id', id);
        template.find('.avatar').attr('data-avatar-id', id).attr('title', id);
        template.toggleClass('default_persona', id === power_user.default_persona);
        template.toggleClass('selected', id === personaModule.user_avatar);
        const avatarUrl = script.getThumbnailUrl('persona', id);
        const avatarImg = template.find('img');
        avatarImg.attr('src', avatarUrl).attr('loading', 'lazy').attr('decoding', 'async');
        // 立刻套上小美化集的头像缩图：否则插入后 120ms AvatarOptimize.scan 会把 src
        // 从原图换成 /avatar-thumb 缩图，浏览器重载图片 → 头像空白一拍（云上录屏复现的闪烁）。
        AvatarOptimize.applyTo(avatarImg[0]);

        // 与原生 getUserAvatarBlock 一样，描述不够三行时补空白，保持卡片高度一致。
        const currentText = template.find('.ch_description').text();
        if (currentText.split('\n').length < 3) {
            template.find('.ch_description').text(currentText + '\n\xa0\n\xa0');
        }
        return template[0] || null;
    },

    _exitPersonas({ clearInput = false, keepOwned = false } = {}) {
        const st = this._persona;
        clearTimeout(st.timer);
        st.timer = 0;
        st.seq++;
        st.active = false;
        st.all = [];
        st.shown = 0;
        const container = document.getElementById('user_avatar_block');
        if (container) container.removeAttribute(SEARCHING_ATTR);
        const pagination = document.getElementById('persona_pagination_container');
        if (pagination) pagination.hidden = false;
        st.headEl = null;
        st.headTextEl = null;
        st.moreEl = null;
        if (!keepOwned) this._purgePersonasOwned();
        if (clearInput) {
            const input = document.getElementById('persona_search_bar');
            if (input) input.value = '';
        }
        try {
            const filter = personaModule.personasFilter;
            if (filter?.filterData?.[FILTER_TYPES.PERSONA_SEARCH]) {
                filter.filterData[FILTER_TYPES.PERSONA_SEARCH] = '';
                filter.clearScoreCache?.();
                filter.clearFuzzySearchCaches?.();
            }
        } catch { /* ignore */ }
    },

    _clearPersonas() {
        const input = document.getElementById('persona_search_bar');
        if (input) input.value = '';
        this._exitPersonas({ clearInput: false });
    },
};
