/**
 * 显示优化 · 世界书工具栏收纳（纯前端）
 *
 * 酒馆世界书抽屉里，书级 5 个图标 + 条目级 5 个图标全平铺，分页还会被挤到第三行。
 * 这里把「次要操作」挪进两个「⋯」菜单，保留最常用的入口：
 *   书级：创建 / 编辑下拉 / ⋯（导入、导出、重命名、复制、删除）
 *   条目级：新建条目 / 搜索 / 排序 / ⋯（展开全部、收起全部、回填备注、写回排序、刷新）
 *
 * 挪的是原按钮节点本身（不是克隆），事件绑定全部保留；关掉开关会按占位点原样放回去。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { wiToolbar: true };
const ROOT_CLASS = 'stmd-wi-toolbar';
const MENU_CLASS = 'stmd-wi-menu';
const MORE_CLASS = 'stmd-wi-more';
const FOLD_ROW_CLASS = 'stmd-wi-fold-row';

const BOOK_ITEMS = [
    ['world_import_button', 'worldInfoToolbar.importBook'],
    ['world_popup_export', 'worldInfoToolbar.export'],
    ['world_popup_name_button', 'worldInfoToolbar.rename'],
    ['world_duplicate', 'worldInfoToolbar.duplicateBook'],
    ['world_popup_delete', 'worldInfoToolbar.deleteBook'],
];

const ENTRY_ITEMS = [
    ['OpenAllWIEntries', 'common.expandAll'],
    ['CloseAllWIEntries', 'common.collapseAll'],
    ['world_backfill_memos', 'worldInfoToolbar.backfill'],
    ['world_apply_current_sorting', 'worldInfoToolbar.applySorting'],
    ['world_refresh', 'worldInfoToolbar.refreshList'],
];

function getSettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function isLightTheme() {
    try {
        const parts = getComputedStyle(document.body).color.match(/\d+(?:\.\d+)?/g);
        if (!parts || parts.length < 3) return false;
        const [r, g, b] = parts.slice(0, 3).map(Number);
        return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 140;
    } catch {
        return false;
    }
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 工具栏设置保存失败', error);
    }
}

export const WorldInfoToolbar = {
    name: 'world_info_toolbar',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoToolbar = this;
    },

    isEnabled() {
        return Boolean(getSettings().wiToolbar);
    },

    setEnabled(enabled) {
        const settings = getSettings();
        settings.wiToolbar = Boolean(enabled);
        saveSettings();
        this.apply();
        globalThis.__stmdWorldInfoFold?.apply?.();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        this.mount();
    },

    mount() {
        const popup = document.getElementById('world_popup');
        if (!popup) return;
        if (this._state?.popup === popup) return;

        this.unmount();

        const state = {
            popup,
            menus: [],
            records: [],
            buttons: [],
            onPointerDown: null,
            onKeyDown: null,
            onScroll: null,
        };
        this._state = state;

        this.buildGroup(state, 'book', '#world_create_button', BOOK_ITEMS, 'worldInfoToolbar.bookActions');
        this.buildGroup(state, 'entry', '#world_popup_new', ENTRY_ITEMS, 'worldInfoToolbar.entryActions');

        state.onPointerDown = (event) => {
            if (!state.menus.some((menu) => !menu.hidden)) return;
            if (event.target.closest(`.${MENU_CLASS}`) || event.target.closest(`.${MORE_CLASS}`)) return;
            this.closeMenus();
        };
        state.onKeyDown = (event) => {
            if (event.key === 'Escape') this.closeMenus();
        };
        state.onScroll = () => this.closeMenus();
        document.addEventListener('pointerdown', state.onPointerDown, true);
        document.addEventListener('keydown', state.onKeyDown);
        window.addEventListener('scroll', state.onScroll, true);
        window.addEventListener('resize', state.onScroll);

        popup.classList.add(ROOT_CLASS);
        this.bindReposition();
        globalThis.__stmdWorldInfoFold?.refreshSummary?.();
    },

    buildGroup(state, id, anchorSelector, items, title) {
        const anchor = document.querySelector(anchorSelector);
        const row = anchor?.parentElement;
        if (!row) return;

        const menu = document.createElement('div');
        menu.className = MENU_CLASS;
        menu.classList.toggle('stmd-wi-light', isLightTheme());
        menu.dataset.stmdMenu = id;
        menu.hidden = true;
        menu.innerHTML = `<div class="stmd-wi-menu-title">${t(title)}</div>`;

        for (const [nodeId, label] of items) {
            const node = document.getElementById(nodeId);
            if (!node || !row.contains(node)) continue;

            const rowEl = document.createElement('div');
            rowEl.className = 'stmd-wi-menu-row';
            rowEl.dataset.for = nodeId;
            rowEl.innerHTML = `<span class="stmd-wi-menu-label">${t(label)}</span><span class="stmd-wi-menu-slot"></span>`;
            const slot = rowEl.querySelector('.stmd-wi-menu-slot');

            const placeholder = document.createComment(`stmd-wi-toolbar-${nodeId}`);
            node.before(placeholder);
            slot.append(node);
            state.records.push({ node, placeholder });

            rowEl.addEventListener('click', (event) => {
                if (slot.contains(/** @type {Node} */ (event.target))) return;
                try { node.click(); } catch (error) { debug('[显示优化] 菜单按钮点击失败', error); }
                this.closeMenus();
            });
            menu.append(rowEl);
        }

        if (id === 'entry') {
            const foldRow = document.createElement('div');
            foldRow.className = `stmd-wi-menu-row ${FOLD_ROW_CLASS}`;
            foldRow.innerHTML = `<span class="stmd-wi-menu-label">${t('worldInfoToolbar.foldDisplay')}</span><span class="stmd-wi-fold-count"></span>`;
            foldRow.title = t('worldInfoToolbar.foldTitle');
            foldRow.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                // 菜单一关，foldRow 的 rect 就变 0；先记下来再关
                const anchorRect = foldRow.getBoundingClientRect();
                this.closeMenus();
                globalThis.__stmdWorldInfoFold?.openPanel(foldRow, anchorRect);
            });
            menu.append(foldRow);
            state.foldRow = foldRow;
        }

        state.popup.append(menu);
        state.menus.push(menu);

        const button = document.createElement('div');
        button.className = `menu_button ${MORE_CLASS}`;
        button.dataset.stmdMore = id;
        button.title = t(id === 'book' ? 'worldInfoToolbar.moreBook' : 'worldInfoToolbar.entryTools');
        button.setAttribute('role', 'button');
        button.tabIndex = 0;
        button.textContent = t('worldInfoToolbar.tools');
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.toggleMenu(menu, button);
        });
        button.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            this.toggleMenu(menu, button);
        });
        row.append(button);
        state.buttons.push(button);
    },

    toggleMenu(menu, button) {
        const open = menu.hidden;
        this.closeMenus();
        if (!open) return;
        menu.hidden = false;
        menu.dataset.anchor = button.dataset.stmdMore;
        this.positionMenu(menu, button);
    },

    positionMenu(menu, button) {
        const rect = button.getBoundingClientRect();
        const width = menu.offsetWidth || 220;
        const height = menu.offsetHeight || 0;
        let left = rect.right - width;
        if (left < 8) left = 8;
        if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
        let top = rect.bottom + 6;
        if (height && top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
        this.positionFixed(menu, left, top);
    },

    /**
     * 抽屉里有 backdrop-filter 祖先，position:fixed 会相对它定位；先按视口坐标摆一次，
     * 量出偏移再减掉，一次校准即可。这样按钮和面板还能留在 #WorldInfo 里面，
     * 点菜单时酒馆的「点外面关抽屉」不会把世界书关掉。
     */
    positionFixed(element, left, top) {
        element.style.left = `${Math.round(left)}px`;
        element.style.top = `${Math.round(top)}px`;
        const rect = element.getBoundingClientRect();
        const dx = rect.left - left;
        const dy = rect.top - top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
            element.style.left = `${Math.round(left - dx)}px`;
            element.style.top = `${Math.round(top - dy)}px`;
        }
    },

    bindReposition() {
        const state = this._state;
        if (!state) return;
        state.reposition = () => {
            for (const menu of state.menus) {
                if (menu.hidden) continue;
                const button = state.buttons.find((item) => item.dataset.stmdMore === menu.dataset.stmdMenu);
                if (button) this.positionMenu(menu, button);
            }
        };
        window.addEventListener('resize', state.reposition);
    },

    closeMenus() {
        const state = this._state;
        if (!state) return;
        for (const menu of state.menus) menu.hidden = true;
    },

    unmount() {
        const state = this._state;
        if (!state) return;
        this._state = null;

        document.removeEventListener('pointerdown', state.onPointerDown, true);
        document.removeEventListener('keydown', state.onKeyDown);
        window.removeEventListener('scroll', state.onScroll, true);
        window.removeEventListener('resize', state.onScroll);
        if (state.reposition) window.removeEventListener('resize', state.reposition);

        for (const { node, placeholder } of state.records) {
            try {
                if (placeholder?.parentNode) placeholder.replaceWith(node);
                else if (state.popup?.isConnected) state.popup.append(node);
            } catch (error) {
                debug('[显示优化] 恢复工具栏按钮失败', error);
            }
        }

        globalThis.__stmdWorldInfoFold?.closePanel?.();
        for (const menu of state.menus) menu.remove();
        for (const button of state.buttons) button.remove();
        state.popup?.classList.remove(ROOT_CLASS);
    },
};







