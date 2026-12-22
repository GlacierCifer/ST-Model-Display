/**
 * 显示优化 · 世界书文件夹视图（纯前端）
 *
 * 和「标签分组」共用同一份分组归属（WorldInfoGroups 的 groups/map），
 * 只把当前页有成员的组画成原生样式的文件夹头；标签过滤下拉仍然照旧。
 *
 * 不新增第二套归属，也不改世界书条目；文件夹头只做展开/收起和组开关。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { clearFolderBackdrops, syncFolderBackdrops } from './FolderBackdrop.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { wiFolders: true };
const LIST_ID = 'world_popup_entries_list';
const HEAD_CLASS = 'stmd-wi-folder-head';
const HIDDEN_CLASS = 'stmd-wi-folder-hidden';
const MEMBER_CLASS = 'stmd-wi-folder-member';
const OFF_CLASS = 'stmd-wi-folder-off';

function getSettings() {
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
        debug('[显示优化] 世界书文件夹设置保存失败', error);
    }
}

function toast(message) {
    try {
        if (globalThis.toastr?.info) globalThis.toastr.info(message);
        else debug('[显示优化]', message);
    } catch {
        debug('[显示优化]', message);
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getGroupsApi() {
    return globalThis.__stmdWorldInfoGroups || null;
}

/** 条目自己的开关状态在 .world_entry 的 class 上（酒馆的 disabledWIEntry）。 */
function entryIsEnabled(row) {
    return !row.classList.contains('disabledWIEntry');
}

function countLabel(members) {
    const enabled = members.filter(entryIsEnabled).length;
    return `${enabled}/${members.length}`;
}

export const WorldInfoFolders = {
    name: 'world_info_folders',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoFolders = this;
    },

    isEnabled() {
        return Boolean(getSettings().wiFolders);
    },

    setEnabled(enabled) {
        getSettings().wiFolders = Boolean(enabled);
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
        if (this._state) {
            this.render();
            return;
        }
        const list = document.getElementById(LIST_ID);
        if (!list) {
            this.watchForList();
            return;
        }
        const state = {
            list, observer: null, rowObserver: null, timer: null, countTimer: null, suppressUntil: 0, waitObserver: null,
            // 文件夹头对应的成员行（updateCounts 用，避免每次数数都去翻 DOM 找归属）
            built: [],
            eventHandler: null,
        };
        this._state = state;
        state.observer = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            if (globalThis.__stmdWorldInfoDrag?._drag) return;
            clearTimeout(state.timer);
            state.timer = setTimeout(() => this.render(), 70);
        });
        state.observer.observe(list, { childList: true });
        // 条目开关只是给 .world_entry 自己改 class：单独盯这些行的 class，
        // 只刷新文件夹头上的数字，不重建文件夹视图（避免开关一下条目就闪一次）。
        // 注意 MutationObserver 盯 attributes 只能盯被 observe 的节点本身，所以逐行 observe。
        state.rowObserver = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            clearTimeout(state.countTimer);
            state.countTimer = setTimeout(() => this.updateCounts(), 70);
        });
        this.observeRows();
        // 生成时：把被关闭文件夹里的条目在当次加载的临时副本上标记为禁用，
        // 不改条目自己的开关，也不影响界面；相当于整组关闭参与生成。
        state.eventHandler = (payload) => this.applyGroupGate(payload);
        const entriesLoaded = script.event_types?.WORLDINFO_ENTRIES_LOADED;
        if (entriesLoaded && typeof script.eventSource?.on === 'function') {
            script.eventSource.on(entriesLoaded, state.eventHandler);
        }
        this.render();
    },

    observeRows() {
        const state = this._state;
        if (!state?.rowObserver) return;
        state.rowObserver.disconnect();
        state.list.querySelectorAll(':scope > .world_entry').forEach((row) => {
            state.rowObserver.observe(row, { attributes: true, attributeFilter: ['class'] });
        });
    },

    watchForList() {
        if (this._state?.waitObserver) return;
        const observer = new MutationObserver(() => {
            if (!document.getElementById(LIST_ID)) return;
            observer.disconnect();
            if (this._state?.waitObserver === observer) this._state = null;
            if (this.isEnabled()) this.mount();
        });
        observer.observe(document.getElementById('WorldInfo') || document.body, { childList: true, subtree: true });
        this._state = { waitObserver: observer };
    },

    unmount() {
        const state = this._state;
        if (!state) return;
        state.waitObserver?.disconnect();
        state.observer?.disconnect();
        clearTimeout(state.timer);
        state.rowObserver?.disconnect();
        clearTimeout(state.countTimer);
        if (state.eventHandler) {
            const entriesLoaded = script.event_types?.WORLDINFO_ENTRIES_LOADED;
            try {
                if (entriesLoaded && typeof script.eventSource?.off === 'function') {
                    script.eventSource.off(entriesLoaded, state.eventHandler);
                }
            } catch { /* ignore */ }
            state.eventHandler = null;
        }
        this._state = null;
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll(`.${LIST_ID} .world_entry`).forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, MEMBER_CLASS, OFF_CLASS);
        });
        document.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((row) => row.classList.remove(HIDDEN_CLASS));
        clearFolderBackdrops(document.getElementById(LIST_ID));
    },

    render() {
        const state = this._state;
        if (!state || !this.isEnabled()) return;
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        state.suppressUntil = Date.now() + 140;
        state.built = [];
        list.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        list.querySelectorAll('.world_entry').forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, MEMBER_CLASS, OFF_CLASS);
        });

        const groups = getGroupsApi()?.getGroups?.() || [];
        const map = getGroupsApi()?.getMap?.() || {};
        if (!groups.length) {
            clearFolderBackdrops(list);
            return;
        }

        const rows = [...list.querySelectorAll(':scope > .world_entry')];
        const ordered = [];
        const backdropGroups = [];
        for (const group of groups) {
            const members = rows.filter((row) => map[String(row.getAttribute('uid'))] === group.id);
            if (!members.length) continue;
            ordered.push({ group, members, first: rows.indexOf(members[0]) });
        }
        ordered.sort((a, b) => a.first - b.first);

        for (const { group, members } of ordered) {
            const head = this.buildHeader(group, members);
            members[0].before(head);
            state.built.push({ head, members });
            backdropGroups.push({ key: group.id, rows: members, head });
            for (const member of members) {
                member.classList.add(MEMBER_CLASS);
                if (group.collapsed) member.classList.add(HIDDEN_CLASS);
                if (group.enabled === false) member.classList.add(OFF_CLASS);
            }
        }
        syncFolderBackdrops(list, backdropGroups);
        this.observeRows();
    },

    buildHeader(group, members) {
        const head = document.createElement('div');
        const isOff = group.enabled === false;
        head.className = `${HEAD_CLASS}${isOff ? ' off' : ''}`;
        if (!group.collapsed) head.classList.add('stmd-folder-open');
        head.dataset.stmdGroup = group.id;
        head.dataset.stmdName = group.name;
        const enabled = members.filter(entryIsEnabled).length;
        head.title = t('worldInfoFolders.headerTitle', { name: group.name, enabled, total: members.length });
        head.innerHTML = `
            <span class="stmd-wi-folder-chevron ${group.collapsed ? 'collapsed' : ''}">▾</span>
            <span class="stmd-wi-folder-name">${escapeHtml(group.name)}</span>
            <span class="stmd-wi-folder-count">${countLabel(members)}</span>
            <span class="stmd-wi-folder-actions">
                <span class="stmd-wi-folder-power" data-wi-folder-action="power" title="${isOff ? t('worldInfoFolders.enableFolder') : t('worldInfoFolders.disableFolder')}">${isOff ? '○' : '◉'}</span>
                <span class="stmd-wi-folder-rename" data-wi-folder-action="rename" title="${t('worldInfoFolders.renameFolder')}">✎</span>
                <span class="stmd-wi-folder-del" data-wi-folder-action="delete" title="${t('worldInfoFolders.deleteFolder')}">×</span>
            </span>`;
        head.addEventListener('click', (event) => {
            const target = /** @type {Element} */ (event.target);
            const action = target.closest?.('[data-wi-folder-action]');
            if (action) {
                event.preventDefault();
                event.stopPropagation();
                switch (action.dataset.wiFolderAction) {
                    case 'power': this.togglePower(group); break;
                    case 'rename': this.renameGroup(group); break;
                    case 'delete': this.deleteGroup(group); break;
                    default: break;
                }
                return;
            }
            if (target.closest?.('.stmd-wi-folder-actions')) return;
            event.preventDefault();
            event.stopPropagation();
            this.toggleCollapse(group);
        });
        return head;
    },

    /** 只更新文件夹头上的「开启/总数」，不动 DOM 结构（条目开关切换时用）。 */
    updateCounts() {
        const state = this._state;
        if (!state?.built?.length) return;
        for (const { head, members } of state.built) {
            if (!head.isConnected) continue;
            const count = head.querySelector('.stmd-wi-folder-count');
            if (count) count.textContent = countLabel(members);
            const enabled = members.filter(entryIsEnabled).length;
            head.title = t('worldInfoFolders.headerTitle', { name: head.dataset.stmdName || '', enabled, total: members.length });
        }
    },

    toggleCollapse(group) {
        group.collapsed = !group.collapsed;
        getGroupsApi()?.saveGroups?.();
        this.render();
    },

    togglePower(group) {
        group.enabled = group.enabled === false;
        getGroupsApi()?.saveGroups?.();
        this.render();
    },

    renameGroup(group) {
        if (!group) return;
        const name = prompt(t('worldInfoFolders.renameFolder'), group.name);
        if (!name || !name.trim()) return;
        group.name = name.trim();
        const api = getGroupsApi();
        api?.saveGroups?.();
        api?.rebuildSelect?.();
        api?.refreshRows?.();
        this.render();
    },

    deleteGroup(group) {
        if (!group) return;
        getGroupsApi()?.deleteGroup?.(group.id);
    },

    applyGroupGate(payload) {
        if (!this.isEnabled()) return;
        const api = getGroupsApi();
        if (typeof api?.isEntryInDisabledGroup !== 'function') return;
        for (const key of ['globalLore', 'characterLore', 'chatLore', 'personaLore']) {
            const entries = payload?.[key];
            if (!Array.isArray(entries)) continue;
            for (const entry of entries) {
                if (entry && api.isEntryInDisabledGroup(entry.world, entry.uid)) {
                    entry.disable = true;
                }
            }
        }
    },
};
