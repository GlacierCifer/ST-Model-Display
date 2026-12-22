/**
 * 显示优化 · 世界书面板（纯前端）
 *
 * 挂到「小美化集 → 测试中 → 显示优化」页签，两条独立开关：
 *   1. wiQuickPick：把「Active World(s)」的原生多选框 / Select2 换成 chips + 可搜索下拉；
 *   2. wiCompact：折叠时只留标题/关键词/开关，位置/深度/顺序/概率收进展开区。
 *
 * 不依赖后端，也不改酒馆源码；关掉开关会把 DOM 和样式恢复原样。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const SETTINGS_KEY = 'display';
const DEFAULTS = {
    wiQuickPick: true,
    wiCompact: true,
};

const SELECT_ID = 'world_info';
const COMPACT_CLASS = 'stmd-wi-compact';
const OPEN_CLASS = 'stmd-wi-open';
const MOVED_HOMES = new WeakMap();
const HEADER_NODES = new Map();

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root[SETTINGS_KEY] ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root[SETTINGS_KEY][key] === undefined) root[SETTINGS_KEY][key] = value;
    }
    return root[SETTINGS_KEY];
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 保存设置失败', error);
    }
}

function getSelect() {
    return document.getElementById(SELECT_ID);
}

function optionsOf(select) {
    return Array.from(select?.options || []).filter((option) => option.value !== '');
}

function selectedOptions(select) {
    return optionsOf(select).filter((option) => option.selected);
}

function triggerChange(select) {
    try {
        if (globalThis.jQuery) globalThis.jQuery(select).trigger('change');
        else select.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (error) {
        debug('[显示优化] 触发世界书选择失败', error);
    }
}

function setOptionSelected(select, value, selected) {
    const option = optionsOf(select).find((item) => item.value === value);
    if (!option) return false;
    if (option.selected === selected) return false;
    option.selected = selected;
    triggerChange(select);
    return true;
}

/**
 * 主题可能把 BlurTintColor 设成完全透明（云酒馆主题就是），下拉必须自己给实底。
 * 用 body 文字色的亮度判断明/暗，给 picker 加一个 light 类。
 */
function applyPickerTheme(root) {
    try {
        const color = getComputedStyle(document.body).color;
        const parts = color.match(/\d+(?:\.\d+)?/g);
        if (!parts || parts.length < 3) return;
        const [r, g, b] = parts.slice(0, 3).map(Number);
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        root.classList.toggle('stmd-wi-light', luminance < 140);
    } catch {
        // 取不到就按暗色处理
    }
}

export const WorldInfoUI = {
    name: 'world_info_ui',

    _picker: null,
    _compact: null,

    init() {
        this.apply();
        // 酒馆会把「测试中」面板晚一点建好；世界书 DOM 是静态的，这里不需要等面板。
        globalThis.__stmdWorldInfoUI = this;
    },

    isEnabled(key) {
        return Boolean(getDisplaySettings()[key]);
    },

    setEnabled(key, enabled) {
        const settings = getDisplaySettings();
        settings[key] = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        try {
            this.applyQuickPick();
        } catch (error) {
            debug('[显示优化] 激活世界快捷选择挂载失败', error);
        }
        try {
            this.applyCompact();
        } catch (error) {
            debug('[显示优化] 紧凑条目挂载失败', error);
        }
    },

    // ── 激活世界：chips + 搜索下拉 ─────────────────────────

    applyQuickPick() {
        if (!this.isEnabled('wiQuickPick')) {
            this.unmountQuickPick();
            return;
        }

        const select = getSelect();
        if (!select) return;

        if (this._picker?.select === select && this._picker.root?.isConnected) {
            this.refreshQuickPick();
            return;
        }

        this.unmountQuickPick();
        this.mountQuickPick(select);
    },

    mountQuickPick(select) {
        const host = select.closest('.range-block-range') || select.parentElement;
        if (!host) return;

        const root = document.createElement('div');
        root.className = 'stmd-wi-picker';
        applyPickerTheme(root);
        root.innerHTML = `
            <div class="stmd-wi-chips" data-role="chips"></div>
            <div class="stmd-wi-dropdown" data-role="dropdown" hidden>
                <div class="stmd-wi-search">
                    <span class="stmd-wi-search-ico">⌕</span>
                    <input type="search" data-role="search" placeholder="${t('worldInfoUi.searchPlaceholder')}" autocomplete="off">
                </div>
                <div class="stmd-wi-list" data-role="list"></div>
                <div class="stmd-wi-foot">
                    <span data-role="count"></span>
                    <button type="button" data-role="done">${t('worldInfoUi.done')}</button>
                </div>
            </div>`;

        // 原生 select 和它旁边的 Select2 容器都藏起来；保留 DOM 给酒馆读写。
        const hidden = [];
        const hideNode = (node) => {
            if (!(node instanceof HTMLElement) || node === root) return;
            hidden.push({ node, display: node.style.display });
            node.style.display = 'none';
        };
        hideNode(select);
        host.querySelectorAll(':scope > .select2-container').forEach(hideNode);

        host.append(root);

        const state = {
            select,
            host,
            root,
            hidden,
            chips: root.querySelector('[data-role="chips"]'),
            dropdown: root.querySelector('[data-role="dropdown"]'),
            list: root.querySelector('[data-role="list"]'),
            search: root.querySelector('[data-role="search"]'),
            count: root.querySelector('[data-role="count"]'),
            open: false,
            observer: null,
            onChange: null,
            onDocumentPointerDown: null,
            onKeyDown: null,
        };
        this._picker = state;

        state.chips.addEventListener('click', (event) => this.handlePickerClick(event));
        state.dropdown.addEventListener('click', (event) => this.handlePickerClick(event));
        state.search.addEventListener('input', () => this.renderPickerList());

        state.onChange = () => this.refreshQuickPick();
        select.addEventListener('change', state.onChange);

        // 酒馆重新列世界书时会换掉 option；Select2 也可能重新插一个容器，跟着藏。
        // 只盯 select 与 host 的直接子节点，别盯 root 内部：重画 chips 会触发自己。
        state.observer = new MutationObserver(() => {
            if (!this._picker || this._picker !== state) return;
            this.hideNativeNodes();
            this.refreshQuickPick();
        });
        state.observer.observe(select, { childList: true });
        state.observer.observe(host, { childList: true });

        state.onDocumentPointerDown = (event) => {
            if (!state.open) return;
            if (state.root.contains(event.target)) return;
            this.closePicker();
        };
        document.addEventListener('pointerdown', state.onDocumentPointerDown, true);

        state.onKeyDown = (event) => {
            if (event.key !== 'Escape' || !state.open) return;
            this.closePicker();
        };
        document.addEventListener('keydown', state.onKeyDown);

        this.refreshQuickPick();
    },

    unmountQuickPick() {
        const state = this._picker;
        if (!state) return;
        this._picker = null;

        try { state.observer?.disconnect(); } catch { /* ignore */ }
        try { state.select.removeEventListener('change', state.onChange); } catch { /* ignore */ }
        if (state.onDocumentPointerDown) document.removeEventListener('pointerdown', state.onDocumentPointerDown, true);
        if (state.onKeyDown) document.removeEventListener('keydown', state.onKeyDown);

        for (const { node, display } of state.hidden) {
            try { node.style.display = display; } catch { /* ignore */ }
        }
        state.root.remove();
    },

    hideNativeNodes() {
        const state = this._picker;
        if (!state) return;
        for (const item of state.hidden) {
            if (item.node instanceof HTMLElement && item.node.style.display !== 'none') item.node.style.display = 'none';
        }
        state.host.querySelectorAll(':scope > .select2-container').forEach((node) => {
            if (node === state.root) return;
            if (!state.hidden.some((item) => item.node === node)) {
                state.hidden.push({ node, display: node.style.display });
            }
            node.style.display = 'none';
        });
    },

    refreshQuickPick() {
        const state = this._picker;
        if (!state) return;
        this.hideNativeNodes();
        this.renderPickerChips();
        if (state.open) this.renderPickerList();
    },

    renderPickerChips() {
        const state = this._picker;
        if (!state) return;
        const selected = selectedOptions(state.select);
        const chips = selected.map((option) => `
            <span class="stmd-wi-chip" title="${escapeHtml(option.textContent)}">
                <button type="button" class="stmd-wi-chip-open" data-open="${escapeHtml(option.value)}" title="${t('worldInfoUi.editBook')}">${escapeHtml(option.textContent)}</button>
                <button type="button" class="stmd-wi-chip-x" data-remove="${escapeHtml(option.value)}" title="${t('worldInfoUi.deactivate')}">×</button>
            </span>`).join('');

        state.chips.innerHTML = `${selected.length ? chips : `<span class="stmd-wi-empty">${t('worldInfoUi.noneActive')}</span>`}
            <button type="button" class="stmd-wi-add" data-role="add" title="${t('worldInfoUi.activateMore')}">＋</button>`;
    },

    renderPickerList() {
        const state = this._picker;
        if (!state) return;
        const keyword = state.search.value.trim().toLowerCase();
        const options = optionsOf(state.select).filter((option) => {
            return !keyword || option.textContent.toLowerCase().includes(keyword);
        });

        state.list.innerHTML = options.length
            ? options.map((option) => `
                <button type="button" class="stmd-wi-item ${option.selected ? 'on' : ''}" data-value="${escapeHtml(option.value)}">
                    <span class="stmd-wi-check">${option.selected ? '✓' : ''}</span>
                    <span class="stmd-wi-name">${escapeHtml(option.textContent)}</span>
                </button>`).join('')
            : `<div class="stmd-wi-noresult">${t('worldInfoUi.noMatch')}</div>`;

        const total = selectedOptions(state.select).length;
        state.count.textContent = t('worldInfoUi.activeCount', { count: total });
    },

    handlePickerClick(event) {
        const state = this._picker;
        if (!state) return;

        // 点 chip 文字 = 原生「点选中的世界 → 打开编辑」；× 仍然是取消激活。
        const openBook = event.target.closest('[data-open]');
        if (openBook) {
            event.preventDefault();
            event.stopPropagation();
            const editorSelect = document.getElementById('world_editor_select');
            if (editorSelect) {
                editorSelect.value = openBook.dataset.open;
                triggerChange(editorSelect);
            }
            return;
        }

        const remove = event.target.closest('[data-remove]');
        if (remove) {
            event.preventDefault();
            event.stopPropagation();
            setOptionSelected(state.select, remove.dataset.remove, false);
            this.refreshQuickPick();
            return;
        }

        if (event.target.closest('[data-role="add"]')) {
            event.preventDefault();
            event.stopPropagation();
            this.openPicker();
            return;
        }

        const item = event.target.closest('[data-value]');
        if (item) {
            event.preventDefault();
            event.stopPropagation();
            const option = optionsOf(state.select).find((entry) => entry.value === item.dataset.value);
            if (option) {
                setOptionSelected(state.select, option.value, !option.selected);
                this.refreshQuickPick();
                // 保持搜索框可用：重画列表不碰输入框本身
                state.search.focus();
            }
            return;
        }

        if (event.target.closest('[data-role="done"]')) {
            event.preventDefault();
            this.closePicker();
        }
    },

    openPicker() {
        const state = this._picker;
        if (!state) return;
        applyPickerTheme(state.root);
        state.open = true;
        state.dropdown.hidden = false;
        state.root.classList.add('open');
        state.search.value = '';
        this.renderPickerList();
        state.search.focus();
    },

    closePicker() {
        const state = this._picker;
        if (!state) return;
        state.open = false;
        state.dropdown.hidden = true;
        state.root.classList.remove('open');
    },

    // ── 紧凑条目 ───────────────────────────────────────────

    applyCompact() {
        const wi = document.getElementById('WorldInfo');
        if (!wi) return;

        if (!this.isEnabled('wiCompact')) {
            wi.classList.remove(COMPACT_CLASS);
            this.teardownCompact();
            return;
        }

        wi.classList.add(COMPACT_CLASS);

        if (this._compact?.wi === wi) {
            this.syncAllEntries();
            return;
        }

        this.teardownCompact();

        const state = {
            wi,
            onClick: null,
            onDrawerToggle: null,
            clickTimer: null,
            $toggleTarget: null,
            toggleTargetEl: null,
            observers: [],
            timers: [],
        };
        this._compact = state;

        // 展开/收起真正发生的那一刻（酒馆先注入内容、切图标，再派发这个事件，之后才 slideToggle）：
        // 同步把头部控件搬好，动画算高度时布局已经就位，不会先按旧布局展开再跳一下。
        state.onDrawerToggle = (event) => {
            const entry = event.target?.closest?.('.world_entry');
            if (!entry) return;
            const drawer = event.target?.closest?.('.inline-drawer');
            const icon = drawer?.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
            // script.js 的点击处理器先 toggle 图标（up = 展开）再派发事件，这里读到的就是新状态
            const open = icon ? icon.classList.contains('up') : undefined;
            this.syncEntry(entry, open);
        };
        // 酒馆用 jQuery .trigger 派发这个事件，原生 addEventListener 收不到；优先走 jQuery
        const $ = globalThis.jQuery;
        const toggleTarget = document.getElementById('world_popup_entries_list') || wi;
        state.toggleTargetEl = toggleTarget;
        if ($) {
            state.$toggleTarget = $(toggleTarget).on('inline-drawer-toggle', state.onDrawerToggle);
        } else {
            toggleTarget.addEventListener('inline-drawer-toggle', state.onDrawerToggle);
        }

        // 动画之后再兜一次底（事件万一没来 / 酒馆以后改了触发方式），这次只按最终 display 状态同步
        state.onClick = (event) => {
            if (!event.target.closest('.inline-drawer-toggle')) return;
            clearTimeout(state.clickTimer);
            state.clickTimer = setTimeout(() => this.syncAllEntries(), 600);
        };
        wi.addEventListener('click', state.onClick);

        const openAll = document.getElementById('OpenAllWIEntries');
        const closeAll = document.getElementById('CloseAllWIEntries');
        const syncAllSoon = () => {
            for (const delay of [0, 260, 600]) {
                const timer = setTimeout(() => this.syncAllEntries(), delay);
                state.timers.push(timer);
            }
        };
        openAll?.addEventListener('click', syncAllSoon);
        closeAll?.addEventListener('click', syncAllSoon);

        const list = document.getElementById('world_popup_entries_list');
        if (list && typeof MutationObserver === 'function') {
            const observer = new MutationObserver(() => {
                clearTimeout(state.reflowTimer);
                state.reflowTimer = setTimeout(() => this.syncAllEntries(), 120);
            });
            // 只盯列表直接子节点变化（翻页/换书/重建列表）。
            // 不监听整棵子树的 class/style：主题动画、hover、token 计数都会改这些，
            // 会把「展开同步」变成持续全量扫描。展开/收起由点击 + OpenAll 定时器负责。
            observer.observe(list, { childList: true });
            state.observers.push(observer);
        }

        this.syncAllEntries();
        // 首次加载/切书时正文可能还没渲染完，补两次即可；不做持续观察。
        for (const delay of [300, 1000]) {
            const timer = setTimeout(() => this.syncAllEntries(), delay);
            state.timers.push(timer);
        }
    },

    teardownCompact() {
        const state = this._compact;
        if (!state) return;
        document.querySelectorAll('#world_popup_entries_list .world_entry').forEach((entry) => this.restoreHeaderLayout(entry));
        this._compact = null;
        HEADER_NODES.clear();
        try { state.wi.removeEventListener('click', state.onClick); } catch { /* ignore */ }
        try { state.$toggleTarget?.off?.('inline-drawer-toggle', state.onDrawerToggle); } catch { /* ignore */ }
        try { state.toggleTargetEl?.removeEventListener?.('inline-drawer-toggle', state.onDrawerToggle); } catch { /* ignore */ }
        for (const observer of state.observers) {
            try { observer.disconnect(); } catch { /* ignore */ }
        }
        for (const timer of state.timers) clearTimeout(timer);
        if (state.clickTimer) clearTimeout(state.clickTimer);
        if (state.reflowTimer) clearTimeout(state.reflowTimer);
        document.querySelectorAll(`.world_entry.${OPEN_CLASS}`).forEach((entry) => entry.classList.remove(OPEN_CLASS));
    },

    syncAllEntries() {
        const list = document.getElementById('world_popup_entries_list');
        if (!list) return;
        list.querySelectorAll('.world_entry').forEach((entry) => this.syncEntry(entry));
    },

    syncEntry(entry, knownOpen) {
        if (!(entry instanceof HTMLElement)) return;
        const content = entry.querySelector('.inline-drawer-content');
        const open = typeof knownOpen === 'boolean'
            ? knownOpen
            : Boolean(content) && getComputedStyle(content).display !== 'none';
        entry.classList.toggle(OPEN_CLASS, open);
        this.syncHeaderLayout(entry, content, open);
    },

    /**
     * 展开时酒馆会把「位置/深度/顺序/触发%」和移动/复制/删除塞回头部，
     * 导致标题变短、整行重排。这里把它们挪到展开内容顶部：
     * 头部始终只保留 拖拽/组/开关/标题/展开，展开只往下长。
     */
    syncHeaderLayout(entry, content, open = false) {
        if (!content) return;
        const header = entry.querySelector('.inline-drawer-header');
        if (!header) return;
        if (!open) {
            // 收起时把控件还给头部，避免每次翻页/换书都为所有条目搬 DOM。
            this.restoreHeaderLayout(entry);
            return;
        }
        const bookName = /** @type {HTMLSelectElement} */ (document.getElementById('world_editor_select'))?.selectedOptions?.[0]?.textContent?.trim() || '';
        const key = `${bookName}::${entry.getAttribute('uid') || ''}`;

        // 移动/复制/删除不常用，不放在标题行；挪到展开内容顶部，收起时自然隐藏。
        let actions = [...header.querySelectorAll(':scope > .move_entry_button, :scope > .duplicate_entry_button, :scope > .delete_entry_button')];
        let controls = header.querySelector('.WIEnteryHeaderControls');
        const cached = HEADER_NODES.get(key);

        // 酒馆在关闭/重开时可能重建 inline-drawer-content，被挪进正文的节点会跟着消失。
        // 用缓存保住原节点，重开时重新挂回，避免第一个条目被开关一次后永久丢失操作行。
        if (actions.length || controls) {
            HEADER_NODES.set(key, {
                controls: controls || cached?.controls || null,
                actions: actions.length ? actions : (cached?.actions || []),
            });
            if (!controls) controls = cached?.controls || null;
            if (!actions.length) actions = cached?.actions || [];
        } else if (cached) {
            controls = controls || cached.controls || null;
            actions = actions.length ? actions : (cached.actions || []);
        }
        let actionsWrap = content.querySelector(':scope > .stmd-wi-header-actions-body');
        if (actions.length) {
            if (!actionsWrap) {
                actionsWrap = document.createElement('div');
                actionsWrap.className = 'stmd-wi-header-actions-body';
                content.prepend(actionsWrap);
            }
            for (const action of actions) {
                if (action.parentElement === actionsWrap) continue;
                MOVED_HOMES.set(action, { parent: action.parentElement, next: action.nextSibling });
                actionsWrap.append(action);
            }
        }

        if (controls) {
            if (controls.parentElement !== content) {
                MOVED_HOMES.set(controls, { parent: controls.parentElement, next: controls.nextSibling });
                controls.classList.add('stmd-wi-header-controls-body');
                if (actionsWrap?.parentElement === content) content.insertBefore(controls, actionsWrap.nextSibling);
                else content.prepend(controls);
            } else {
                controls.classList.add('stmd-wi-header-controls-body');
            }
        }
    },

    restoreNode(node, fallbackParent = null) {
        const home = MOVED_HOMES.get(node);
        if (home?.parent?.isConnected) {
            const next = home.next && home.next.parentElement === home.parent ? home.next : null;
            home.parent.insertBefore(node, next);
        } else if (fallbackParent?.isConnected) {
            fallbackParent.append(node);
        }
        node.classList.remove('stmd-wi-header-controls-body');
        MOVED_HOMES.delete(node);
    },

    restoreHeaderLayout(entry) {
        const content = entry.querySelector('.inline-drawer-content');
        if (!content) return;
        const header = entry.querySelector('.inline-drawer-header');
        content.querySelectorAll(':scope > .stmd-wi-header-actions-body').forEach((wrap) => {
            [...wrap.children].forEach((node) => this.restoreNode(node, header));
            wrap.remove();
        });
        content.querySelectorAll('.WIEnteryHeaderControls.stmd-wi-header-controls-body').forEach((node) => this.restoreNode(node, header));
    },
};

