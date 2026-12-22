/**
 * 显示优化 · 世界书分组（纯前端，只当过滤器）
 *
 * 分组元数据存在扩展设置里（按书名分），**不写进世界书条目**：
 *   display.worldGroups = {
 *     [书名]: { groups: [{ id, name, color }], map: { [uid]: groupId } }
 *   }
 *
 * 过滤用酒馆自己的 worldInfoFilter：往 filterFunctions 里加一个 stmd_group，
 * 由 setFilterData 触发 updateEditor() 重渲染——分页/搜索/排序都基于过滤后的数组，
 * 不会出现「只隐藏当前页」的假过滤。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { worldInfoFilter } from '../../../../../scripts/world-info.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { wiGroups: true };
const FILTER_KEY = 'stmd_group';
const NONE_FILTER = '__none__';
const MANAGE_FILTER = '__manage__';
const PALETTE = ['#7fb39f', '#c9a66b', '#8ea7c9', '#b58fb5', '#c98f8f', '#9aa89f', '#8fbf9f', '#c9b47f'];
const safeGroupColor = (value) => (/^#[0-9a-f]{3,8}$/i.test(String(value || '')) ? String(value) : 'transparent');

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    root.display.worldGroups ||= {};
    return root.display;
}

function getGroupStore() {
    return getDisplaySettings().worldGroups;
}

function toast(message) {
    try {
        if (globalThis.toastr?.info) globalThis.toastr.info(message);
        else debug('[显示优化]', message);
    } catch {
        debug('[显示优化]', message);
    }
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 分组设置保存失败', error);
    }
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

function selectedBookName() {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('world_editor_select'));
    return String(select?.selectedOptions?.[0]?.textContent || '').trim();
}

function uidOf(entry) {
    return String(entry?.uid ?? entry?.getAttribute?.('uid') ?? '');
}

export const WorldInfoGroups = {
    name: 'world_info_groups',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoGroups = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().wiGroups);
    },

    setEnabled(enabled) {
        const settings = getDisplaySettings();
        settings.wiGroups = Boolean(enabled);
        saveSettings();
        this.apply();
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
        if (this._state?.popup === popup) {
            this.syncBook();
            this.refreshRows();
            return;
        }

        this.unmount({ keepFilter: true });

        const state = {
            popup,
            book: '',
            filter: '',
            select: null,
            observer: null,
            refreshTimer: null,
            rowMenu: null,
            manager: null,
            onDoc: null,
            onKey: null,
            onBookChange: null,
            range: null,
            rangeBanner: null,
            rangeOnClick: null,
            rangeOnMove: null,
            rangeOnKey: null,
        };
        this._state = state;

        state.book = selectedBookName();
        this.installFilter();
        this.ensureSelect();

        state.onDoc = (event) => {
            if (this._state !== state) return;
            if (event.target.closest('.stmd-wi-group-menu') || event.target.closest('.stmd-wi-group-manager') || event.target.closest('.stmd-wi-group-dot')) return;
            this.closeRowMenu();
            this.closeManager();
        };
        state.onKey = (event) => {
            if (event.key !== 'Escape') return;
            this.closeRowMenu();
            this.closeManager();
        };
        document.addEventListener('pointerdown', state.onDoc, true);
        document.addEventListener('keydown', state.onKey);

        const editorSelect = document.getElementById('world_editor_select');
        if (editorSelect) {
            state.onBookChange = () => setTimeout(() => this.syncBook(), 0);
            editorSelect.addEventListener('change', state.onBookChange);
        }

        if (typeof MutationObserver === 'function') {
            const list = document.getElementById('world_popup_entries_list');
            if (list) {
                state.observer = new MutationObserver(() => {
                    if (this._state !== state) return;
                    clearTimeout(state.refreshTimer);
                    state.refreshTimer = setTimeout(() => {
                        const bookBefore = state.book;
                        this.syncBook();
                        this.refreshRows();
                        // 切书/打开世界书时酒馆是异步渲染条目的：文件夹观察器可能先跑，
                        // 那时分组还挂在旧书名下，组头就画不出来；书名真的变了才补一次，
                        // 避免文件夹重画又触发本观察器造成循环。
                        if (this._state === state && state.book !== bookBefore) this.refreshFolders();
                    }, 80);
                });
                state.observer.observe(list, { childList: true });
            }
        }

        this.rebuildSelect();
        this.refreshRows();
    },

    unmount({ keepFilter = false } = {}) {
        const state = this._state;
        if (!state) return;
        this.cancelRangeCreate();
        this._state = null;

        state.rowMenu?.remove();
        state.manager?.remove();
        state.observer?.disconnect();
        clearTimeout(state.refreshTimer);
        document.removeEventListener('pointerdown', state.onDoc, true);
        document.removeEventListener('keydown', state.onKey);
        const editorSelect = document.getElementById('world_editor_select');
        if (editorSelect && state.onBookChange) editorSelect.removeEventListener('change', state.onBookChange);

        state.select?.remove();
        document.querySelectorAll('.stmd-wi-group-dot').forEach((dot) => dot.remove());

        try { delete worldInfoFilter.filterFunctions[FILTER_KEY]; } catch { /* ignore */ }
        try { delete worldInfoFilter.filterData[FILTER_KEY]; } catch { /* ignore */ }
        if (!keepFilter) {
            try { worldInfoFilter.onDataChanged?.(); } catch (error) { debug('[显示优化] 刷新世界书失败', error); }
        }
    },

    installFilter() {
        if (!worldInfoFilter.filterFunctions[FILTER_KEY]) {
            worldInfoFilter.filterFunctions[FILTER_KEY] = (entries) => this.filterEntries(entries);
        }
        worldInfoFilter.filterData[FILTER_KEY] = worldInfoFilter.filterData[FILTER_KEY] || '';
    },

    filterEntries(entries) {
        const state = this._state;
        if (!state || !state.filter) return entries;
        const map = this.bookState().map;
        if (state.filter === NONE_FILTER) return entries.filter((entry) => !map[uidOf(entry)]);
        return entries.filter((entry) => map[uidOf(entry)] === state.filter);
    },

    bookState() {
        const state = this._state;
        const key = state?.book || '(未选)';
        const store = getGroupStore();
        if (!store[key] || typeof store[key] !== 'object') store[key] = { groups: [], map: {} };
        store[key].groups ||= [];
        store[key].map ||= {};
        return store[key];
    },

    groupById(gid) {
        return this.bookState().groups.find((group) => group.id === gid) || null;
    },

    getGroups() {
        return this.bookState().groups;
    },

    getMap() {
        return this.bookState().map;
    },

    /** 文件夹开关用：某本书的某个 uid 是否属于一个被关闭的组（不改条目自己的开关）。 */
    isEntryInDisabledGroup(world, uid) {
        const book = getGroupStore()[String(world ?? '')];
        if (!book) return false;
        const groupId = book.map?.[String(uid ?? '')];
        const group = (book.groups || []).find((item) => item.id === groupId);
        return group?.enabled === false;
    },

    saveGroups() {
        saveSettings();
    },

    refreshFolders() {
        globalThis.__stmdWorldInfoFolders?.render?.();
    },

    // ── 当前页起止框选建组 ─────────────────────────────────

    startRangeCreate() {
        const state = this._state;
        if (!state) return;
        const rows = [...document.querySelectorAll('#world_popup_entries_list .world_entry')];
        if (!rows.length) {
            toast(t('worldInfoGroups.noSelectable'));
            return;
        }
        this.cancelRangeCreate();
        state.range = { startUid: null, endUid: null, hoverUid: null };
        document.getElementById('world_popup')?.classList.add('stmd-wi-picking');
        this.ensureRangeBanner();

        state.rangeOnClick = (event) => {
            if (!state.range) return;
            if (event.target.closest('.stmd-wi-pick-banner')) return;
            const row = event.target.closest('#world_popup_entries_list .world_entry');
            if (!row) return;
            event.preventDefault();
            event.stopPropagation();
            this.handleRangeClick(row);
        };
        state.rangeOnMove = (event) => {
            if (!state.range?.startUid || state.range.endUid) return;
            const row = event.target.closest?.('#world_popup_entries_list .world_entry');
            if (!row) return;
            const uid = row.getAttribute('uid') || '';
            if (!uid || state.range.hoverUid === uid) return;
            state.range.hoverUid = uid;
            this.applyRangeHighlight();
            this.ensureRangeBanner();
        };
        state.rangeOnKey = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.cancelRangeCreate();
            }
        };
        document.addEventListener('click', state.rangeOnClick, true);
        document.addEventListener('pointermove', state.rangeOnMove, true);
        document.addEventListener('keydown', state.rangeOnKey, true);
    },

    handleRangeClick(row) {
        const state = this._state;
        if (!state?.range) return;
        const uid = row.getAttribute('uid') || '';
        if (!uid) return;
        if (!state.range.startUid) {
            state.range.startUid = uid;
            state.range.hoverUid = uid;
            this.applyRangeHighlight();
            this.ensureRangeBanner();
            toast(t('worldInfoGroups.pickEnd'));
            return;
        }
        if (state.range.startUid === uid && !state.range.endUid) {
            state.range.startUid = null;
            state.range.hoverUid = null;
            this.applyRangeHighlight();
            this.ensureRangeBanner();
            toast(t('worldInfoGroups.startCancelled'));
            return;
        }
        state.range.endUid = uid;
        this.applyRangeHighlight();
        this.finishRangeCreate();
    },

    finishRangeCreate() {
        const state = this._state;
        if (!state?.range?.startUid || !state.range.endUid) return;
        const rows = [...document.querySelectorAll('#world_popup_entries_list .world_entry')];
        const start = rows.findIndex((row) => row.getAttribute('uid') === state.range.startUid);
        const end = rows.findIndex((row) => row.getAttribute('uid') === state.range.endUid);
        if (start < 0 || end < 0) {
            this.cancelRangeCreate();
            return;
        }
        const from = Math.min(start, end);
        const to = Math.max(start, end);
        const uids = rows.slice(from, to + 1).map((row) => row.getAttribute('uid')).filter(Boolean);

        const name = prompt(t('worldInfoGroups.groupName'), '');
        if (name === null) {
            state.range.endUid = null;
            state.range.hoverUid = state.range.startUid;
            this.applyRangeHighlight();
            this.ensureRangeBanner();
            return;
        }
        const trimmed = name.trim();
        if (!trimmed) {
            toast(t('worldInfoGroups.nameEmpty'));
            state.range.endUid = null;
            state.range.hoverUid = state.range.startUid;
            this.applyRangeHighlight();
            this.ensureRangeBanner();
            return;
        }

        const book = this.bookState();
        const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        book.groups.push({
            id,
            name: trimmed,
            color: PALETTE[book.groups.length % PALETTE.length],
            enabled: true,
            collapsed: false,
        });
        for (const uid of uids) book.map[uid] = id;
        saveSettings();
        this.cancelRangeCreate();
        this.rebuildSelect();
        this.refreshRows();
        this.refreshFolders();
        toast(t('worldInfoGroups.created', { name: trimmed, count: uids.length }));
    },

    cancelRangeCreate() {
        const state = this._state;
        if (!state) return;
        state.range = null;
        if (state.rangeOnClick) document.removeEventListener('click', state.rangeOnClick, true);
        if (state.rangeOnMove) document.removeEventListener('pointermove', state.rangeOnMove, true);
        if (state.rangeOnKey) document.removeEventListener('keydown', state.rangeOnKey, true);
        state.rangeOnClick = null;
        state.rangeOnMove = null;
        state.rangeOnKey = null;
        state.rangeBanner?.remove();
        state.rangeBanner = null;
        document.getElementById('world_popup')?.classList.remove('stmd-wi-picking');
        document.querySelectorAll('#world_popup_entries_list .world_entry').forEach((row) => {
            row.classList.remove('stmd-wi-pickable', 'stmd-wi-range-start', 'stmd-wi-range-end', 'stmd-wi-range-inside');
        });
    },

    ensureRangeBanner() {
        const state = this._state;
        if (!state?.range) return;
        const list = document.getElementById('world_popup_entries_list');
        const parent = list?.parentElement;
        if (!list || !parent) return;
        if (!state.rangeBanner) {
            const banner = document.createElement('div');
            banner.className = 'stmd-wi-pick-banner';
            banner.innerHTML = `<span class="stmd-wi-pick-text"></span><button type="button" class="menu_button" data-range-cancel="1">${t('worldInfoGroups.cancel')}</button>`;
            banner.addEventListener('click', (event) => {
                if (/** @type {Element} */ (event.target).closest('[data-range-cancel]')) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.cancelRangeCreate();
                }
            });
            parent.insertBefore(banner, list);
            state.rangeBanner = banner;
        }
        const text = state.rangeBanner.querySelector('.stmd-wi-pick-text');
        if (text) {
            text.textContent = state.range.startUid
                ? t('worldInfoGroups.pickEndHint')
                : t('worldInfoGroups.pickStartHint');
        }
    },

    applyRangeHighlight() {
        const state = this._state;
        if (!state?.range) return;
        const rows = [...document.querySelectorAll('#world_popup_entries_list .world_entry')];
        const start = rows.findIndex((row) => row.getAttribute('uid') === state.range.startUid);
        const end = rows.findIndex((row) => row.getAttribute('uid') === (state.range.endUid || state.range.hoverUid));
        rows.forEach((row, index) => {
            row.classList.add('stmd-wi-pickable');
            row.classList.toggle('stmd-wi-range-start', index === start);
            row.classList.toggle('stmd-wi-range-end', index === end && start >= 0);
            row.classList.toggle('stmd-wi-range-inside', start >= 0 && end >= 0 && index >= Math.min(start, end) && index <= Math.max(start, end));
        });
    },

    ensureSelect() {
        const state = this._state;
        if (!state || state.select) return;
        const row = document.getElementById('world_popup_new')?.parentElement;
        if (!row) return;

        const select = document.createElement('select');
        select.className = 'text_pole stmd-wi-group-select';
        select.title = t('worldInfoGroups.filterTitle');
        select.addEventListener('change', () => {
            const value = select.value;
            if (value === MANAGE_FILTER) {
                this.rebuildSelect();
                this.openManager(select);
                return;
            }
            this.setFilter(value);
        });

        const search = document.getElementById('world_info_search');
        if (search && search.parentElement === row) row.insertBefore(select, search);
        else row.prepend(select);
        state.select = select;
    },

    rebuildSelect() {
        const state = this._state;
        const select = state?.select;
        if (!select) return;
        const book = this.bookState();
        const groups = book.groups;
        if (state.filter && state.filter !== NONE_FILTER && !groups.some((group) => group.id === state.filter)) {
            state.filter = '';
        }
        const options = [
            `<option value="">${t('worldInfoGroups.allGroups')}</option>`,
            `<option value="${NONE_FILTER}">${t('worldInfoGroups.ungrouped')}</option>`,
            ...groups.map((group) => `<option value="${this.escapeAttr(group.id)}">${this.escapeHtml(group.name)} (${this.countGroup(group.id)})</option>`),
            `<option value="${MANAGE_FILTER}">${t('worldInfoGroups.manageGroups')}</option>`,
        ];
        select.innerHTML = options.join('');
        select.value = state.filter || '';
    },

    countGroup(gid) {
        const map = this.bookState().map;
        return Object.values(map).filter((value) => value === gid).length;
    },

    countUngrouped() {
        const book = this.bookState();
        const grouped = new Set(Object.keys(book.map));
        return [...document.querySelectorAll('#world_popup_entries_list .world_entry')]
            .filter((row) => !grouped.has(uidOf(row))).length;
    },

    setFilter(value) {
        const state = this._state;
        if (!state) return;
        const next = value === NONE_FILTER || this.groupById(value) ? value : '';
        state.filter = next;
        if (state.select) state.select.value = next;
        this.applyFilter();
    },

    applyFilter() {
        const state = this._state;
        if (!state) return;
        const value = state.filter || '';
        if (worldInfoFilter.filterData[FILTER_KEY] === value) {
            try { worldInfoFilter.onDataChanged?.(); } catch (error) { debug('[显示优化] 分组过滤刷新失败', error); }
        } else {
            try { worldInfoFilter.setFilterData(FILTER_KEY, value); } catch (error) { debug('[显示优化] 分组过滤失败', error); }
        }
    },

    syncBook() {
        const state = this._state;
        if (!state) return;
        const book = selectedBookName();
        if (book === state.book) return;
        this.cancelRangeCreate();
        const hadFilter = Boolean(state.filter);
        state.book = book;
        state.filter = '';
        try { worldInfoFilter.setFilterData(FILTER_KEY, '', true); } catch { /* ignore */ }
        this.rebuildSelect();
        if (hadFilter) {
            try { worldInfoFilter.onDataChanged?.(); } catch (error) { debug('[显示优化] 切换书后刷新失败', error); }
        }
        this.refreshRows();
    },

    refreshRows() {
        const state = this._state;
        if (!state) return;
        if (state.range?.startUid && !document.querySelector(`#world_popup_entries_list .world_entry[uid="${state.range.startUid}"]`)) {
            this.cancelRangeCreate();
        }
        const map = this.bookState().map;
        const rows = document.querySelectorAll('#world_popup_entries_list .world_entry');
        rows.forEach((row) => {
            const header = row.querySelector('.inline-drawer-header');
            if (!header) return;
            let dot = header.querySelector('.stmd-wi-group-dot');
            if (!dot) {
                dot = document.createElement('button');
                dot.type = 'button';
                dot.className = 'stmd-wi-group-dot';
                dot.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    this.openRowMenu(dot, uidOf(row));
                });
                const grip = header.querySelector('.stmd-wi-grip');
                if (grip) grip.after(dot);
                else header.prepend(dot);
            }
            const uid = uidOf(row);
            const group = this.groupById(map[uid]);
            dot.dataset.uid = uid;
            dot.classList.toggle('has-group', Boolean(group));
            dot.style.setProperty('--stmd-group-color', group?.color || 'transparent');
            dot.title = group
                ? t('worldInfoGroups.entryGroupTitle', { name: group.name })
                : t('worldInfoGroups.entryUngroupedTitle');
        });
        this.rebuildSelect();
    },

    // ── 单条分组菜单 ───────────────────────────────────────

    openRowMenu(anchor, uid) {
        this.closeRowMenu();
        this.closeManager();
        const state = this._state;
        if (!state) return;

        const menu = document.createElement('div');
        menu.className = 'stmd-wi-group-menu';
        menu.classList.toggle('stmd-wi-light', isLightTheme());
        const book = this.bookState();
        const current = book.map[uid] || '';
        menu.innerHTML = `
            <div class="stmd-wi-menu-title">${t('worldInfoGroups.menuTitle')}</div>
            <button type="button" class="stmd-wi-group-option ${current ? '' : 'on'}" data-gid="">
                <span class="stmd-wi-group-dot small" style="--stmd-group-color:transparent"></span>${t('worldInfoGroups.ungrouped')}
            </button>
            ${book.groups.map((group) => `
                <button type="button" class="stmd-wi-group-option ${current === group.id ? 'on' : ''}" data-gid="${this.escapeAttr(group.id)}">
                    <span class="stmd-wi-group-dot small" style="--stmd-group-color:${safeGroupColor(group.color)}"></span>${this.escapeHtml(group.name)}
                </button>`).join('')}
            <button type="button" class="stmd-wi-group-option" data-manage="1">
                <span class="stmd-wi-group-option-plus">${t('worldInfoGroups.plus')}</span>${t('worldInfoGroups.newManageGroups')}
            </button>`;

        menu.addEventListener('click', (event) => {
            const option = /** @type {Element} */ (event.target).closest('[data-gid]');
            if (option) {
                event.preventDefault();
                this.assign(uid, option.dataset.gid);
                this.closeRowMenu();
                return;
            }
            if (/** @type {Element} */ (event.target).closest('[data-manage]')) {
                event.preventDefault();
                this.closeRowMenu();
                this.openManager(anchor);
            }
        });

        state.popup.append(menu);
        state.rowMenu = menu;
        this.positionAt(menu, anchor);
    },

    closeRowMenu() {
        const state = this._state;
        if (!state?.rowMenu) return;
        state.rowMenu.remove();
        state.rowMenu = null;
    },

    assign(uid, gid) {
        const state = this._state;
        if (!state) return;
        const book = this.bookState();
        if (gid) book.map[uid] = gid;
        else delete book.map[uid];
        saveSettings();
        this.refreshRows();
        this.refreshFolders();
        if (state.filter) this.applyFilter();
    },

    // ── 分组管理 ───────────────────────────────────────────

    openManager(anchor) {
        this.closeRowMenu();
        const state = this._state;
        if (!state) return;
        if (state.manager) {
            this.renderManager();
            this.positionAt(state.manager, anchor);
            return;
        }

        const panel = document.createElement('div');
        panel.className = 'stmd-wi-group-manager';
        panel.classList.toggle('stmd-wi-light', isLightTheme());
        state.popup.append(panel);
        state.manager = panel;
        this.renderManager();
        this.positionAt(panel, anchor);

        panel.addEventListener('click', (event) => {
            const add = /** @type {Element} */ (event.target).closest('[data-group-add]');
            if (add) {
                const input = panel.querySelector('.stmd-wi-group-new-input');
                const name = String(input?.value || '').trim();
                if (name) {
                    this.createGroup(name);
                    input.value = '';
                }
                return;
            }
            const del = /** @type {Element} */ (event.target).closest('[data-group-delete]');
            if (del) {
                event.preventDefault();
                this.deleteGroup(del.dataset.groupDelete);
                return;
            }
            const rename = /** @type {Element} */ (event.target).closest('[data-group-rename]');
            if (rename) {
                event.preventDefault();
                this.startRename(rename);
                return;
            }
            const range = /** @type {Element} */ (event.target).closest('[data-group-range]');
            if (range) {
                event.preventDefault();
                this.closeManager();
                this.startRangeCreate();
            }
        });
        panel.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            const input = /** @type {Element} */ (event.target).closest('.stmd-wi-group-new-input');
            if (!input) return;
            event.preventDefault();
            const name = String(input.value || '').trim();
            if (name) {
                this.createGroup(name);
                input.value = '';
            }
        });
    },

    renderManager() {
        const state = this._state;
        const panel = state?.manager;
        if (!panel) return;
        const book = this.bookState();
        panel.innerHTML = `
            <div class="stmd-wi-menu-title">${t('worldInfoGroups.managerTitle')}</div>
            <div class="stmd-wi-group-manager-list">
                ${book.groups.length ? book.groups.map((group) => `
                    <div class="stmd-wi-group-manager-row" data-gid="${this.escapeAttr(group.id)}">
                        <span class="stmd-wi-group-dot small" style="--stmd-group-color:${safeGroupColor(group.color)}"></span>
                        <button type="button" class="stmd-wi-group-name" data-group-rename="${this.escapeAttr(group.id)}" title="${t('worldInfoGroups.clickToRename')}">${this.escapeHtml(group.name)}</button>
                        <span class="stmd-wi-group-count">${this.countGroup(group.id)}</span>
                        <button type="button" class="stmd-wi-group-del" data-group-delete="${this.escapeAttr(group.id)}" title="${t('worldInfoGroups.deleteGroup')}">×</button>
                    </div>`).join('') : `<div class="stmd-wi-group-empty">${t('worldInfoGroups.noGroups')}</div>`}
            </div>
            <div class="stmd-wi-group-new">
                <input type="text" class="text_pole stmd-wi-group-new-input" placeholder="${t('worldInfoGroups.newGroupPlaceholder')}" maxlength="24">
                <button type="button" class="menu_button" data-group-add="1">${t('worldInfoGroups.create')}</button>
            </div>
            <div class="stmd-wi-group-range">
                <button type="button" class="menu_button" data-group-range="1">${t('worldInfoGroups.pickRange')}</button>
                <span>${t('worldInfoGroups.pickRangeHint')}</span>
            </div>
            <div class="stmd-wi-group-manager-foot">${t('worldInfoGroups.managerFoot')}</div>`;
    },

    startRename(button) {
        const gid = button.dataset.groupRename;
        const group = this.groupById(gid);
        if (!group) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text_pole stmd-wi-group-rename-input';
        input.value = group.name;
        input.maxLength = 24;
        button.replaceWith(input);
        input.focus();
        input.select();
        const finish = (save) => {
            if (!input.isConnected) return;
            if (save) {
                const name = String(input.value || '').trim();
                if (name) group.name = name;
                saveSettings();
            }
            this.renderManager();
            this.refreshRows();
            this.refreshFolders();
        };
        input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') { event.preventDefault(); finish(true); }
            else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
        });
        input.addEventListener('blur', () => finish(true));
    },

    createGroup(name) {
        const book = this.bookState();
        const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        const color = PALETTE[book.groups.length % PALETTE.length];
        book.groups.push({ id, name, color });
        saveSettings();
        this.renderManager();
        this.rebuildSelect();
        this.refreshRows();
        this.refreshFolders();
        return id;
    },

    deleteGroup(gid) {
        const group = this.groupById(gid);
        if (!group) return;
        if (!confirm(t('worldInfoGroups.deleteConfirm', { name: group.name }))) return;
        const book = this.bookState();
        book.groups = book.groups.filter((item) => item.id !== gid);
        for (const [uid, value] of Object.entries(book.map)) {
            if (value === gid) delete book.map[uid];
        }
        const state = this._state;
        if (state?.filter === gid) state.filter = '';
        saveSettings();
        this.renderManager();
        this.rebuildSelect();
        this.refreshRows();
        this.refreshFolders();
        if (state?.filter !== undefined) this.applyFilter();
    },

    closeManager() {
        const state = this._state;
        if (!state?.manager) return;
        state.manager.remove();
        state.manager = null;
    },

    positionAt(panel, anchor) {
        const rect = anchor?.getBoundingClientRect?.();
        if (!rect) return;
        const width = panel.offsetWidth || 240;
        const height = panel.offsetHeight || 0;
        let left = Math.min(rect.left, window.innerWidth - width - 8);
        if (left < 8) left = 8;
        let top = rect.bottom + 6;
        if (height && top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
        const rectNow = panel.getBoundingClientRect();
        const dx = rectNow.left - left;
        const dy = rectNow.top - top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
            panel.style.left = `${Math.round(left - dx)}px`;
            panel.style.top = `${Math.round(top - dy)}px`;
        }
    },

    escapeHtml(value) {
        return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },

    escapeAttr(value) {
        return this.escapeHtml(value);
    },
};





