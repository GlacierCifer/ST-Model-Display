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
import { debug } from './util.js';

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
            list, observer: null, timer: null, suppressUntil: 0, waitObserver: null,
            // 文件夹头对应的成员行（updateCounts 用，避免每次数数都去翻 DOM 找归属）
            built: [],
        };
        this._state = state;
        state.observer = new MutationObserver((records) => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            if (globalThis.__stmdWorldInfoDrag?._drag) return;
            clearTimeout(state.timer);
            // 条目开关只是给直属 .world_entry 改 class：只刷新数字，不重建整个文件夹视图。
            // 换书 / 增删条目 / 翻页是结构变化，才需要 render()。
            const onlyRowClass = records.length > 0 && records.every((record) => (
                record.type === 'attributes'
                && record.target instanceof HTMLElement
                && record.target.classList.contains('world_entry')
            ));
            state.timer = setTimeout(() => (onlyRowClass ? this.updateCounts() : this.render()), 70);
        });
        state.observer.observe(list, { childList: true, attributes: true, attributeFilter: ['class'] });
         this.render();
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
        this._state = null;
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll(`.${LIST_ID} .world_entry`).forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, MEMBER_CLASS, OFF_CLASS);
        });
        document.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((row) => row.classList.remove(HIDDEN_CLASS));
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
        if (!groups.length) return;

        const rows = [...list.querySelectorAll(':scope > .world_entry')];
        const ordered = [];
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
            for (const member of members) {
                member.classList.add(MEMBER_CLASS);
                if (group.collapsed) member.classList.add(HIDDEN_CLASS);
                if (group.enabled === false) member.classList.add(OFF_CLASS);
            }
        }
    },

    buildHeader(group, members) {
        const head = document.createElement('div');
        head.className = HEAD_CLASS;
        head.dataset.stmdGroup = group.id;
        head.dataset.stmdName = group.name;
        const enabled = members.filter(entryIsEnabled).length;
        head.title = `${group.name}（已启用 ${enabled} / 共 ${members.length}）`;
        head.innerHTML = `
            <span class="stmd-wi-folder-chevron ${group.collapsed ? 'collapsed' : ''}">▾</span>
            <span class="stmd-wi-folder-name">${escapeHtml(group.name)}</span>
            <span class="stmd-wi-folder-count">${countLabel(members)}</span>`;
        head.addEventListener('click', (event) => {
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
            head.title = `${head.dataset.stmdName || ''}（已启用 ${enabled} / 共 ${members.length}）`;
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
};
