/**
 * 显示优化 · 预设分组（纯前端）
 *
 * 在酒馆原来的「提示词」扁平列表里插入分组头（不换框架、不接管列表）：
 *   - 分组头：折叠、改名、删除、组开关（关掉 = 这一组不参与生成，但不动每条自己的开关）
 *   - 拖条目到分组头下面 = 归入该组（沿用酒馆自己的 sortable）
 *   - 分组状态存在扩展设置里，按预设名分；不写进预设文件
 *
 * 组开关的实现：包 promptManager.getPromptCollection 和
 * isPromptDisabledForActiveCharacter，只在生成/判断时过滤，不改 prompt_order。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { oai_settings, promptManager } from '../../../../../scripts/openai.js';
import { debug } from './util.js';

const DEFAULTS = { presetGroups: true };
const LIST_ID = 'completion_prompt_manager_list';
const CONTAINER_ID = 'completion_prompt_manager';
const HEAD_CLASS = 'stmd-pm-group-head';
const HIDDEN_CLASS = 'stmd-pm-hidden';
const DISABLED_CLASS = 'stmd-pm-group-disabled';
const PALETTE = ['#7fb39f', '#c9a66b', '#8ea7c9', '#b58fb5', '#c98f8f', '#9aa89f', '#8fbf9f', '#c9b47f'];
const GATE_KEY = '__stmdPresetGroupGate';

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    root.display.presetGroupsStore ||= {};
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 预设分组设置保存失败', error);
    }
}

function currentPresetName() {
    return String(oai_settings?.preset_settings_openai || 'default');
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const PresetGroups = {
    name: 'preset_groups',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdPresetGroups = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().presetGroups);
    },

    setEnabled(enabled) {
        const settings = getDisplaySettings();
        settings.presetGroups = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        this.ensureMounted();
    },

    ensureMounted() {
        if (this._state?.container?.isConnected) {
            this.attach();
            return;
        }
        const container = document.getElementById(CONTAINER_ID);
        if (container) {
            this.mount(container);
            return;
        }
        // 面板可能还没切到 Chat Completion：等它出现
        if (this._waitObserver) return;
        const panel = document.getElementById('left-nav-panel') || document.body;
        this._waitObserver = new MutationObserver(() => {
            const found = document.getElementById(CONTAINER_ID);
            if (!found) return;
            this._waitObserver.disconnect();
            this._waitObserver = null;
            if (this.isEnabled()) this.mount(found);
        });
        this._waitObserver.observe(panel, { childList: true, subtree: true });
    },

    mount(container) {
        this.unmount({ keepGate: true });
        const state = {
            container,
            presetName: '',
            groups: [],
            map: {},
            list: null,
            containerObserver: null,
            listObserver: null,
            decorateTimer: null,
            suppressUntil: 0,
            button: null,
            rowMenu: null,
            onDoc: null,
            sortBound: false,
            onSortUpdate: null,
        };
        this._state = state;

        state.onSortUpdate = () => this.syncMembershipFromDom();
        state.onDoc = (event) => {
            if (!state.rowMenu) return;
            if (event.target.closest('.stmd-pm-group-menu') || event.target.closest('.stmd-pm-row-group')) return;
            this.closeRowMenu();
        };
        document.addEventListener('pointerdown', state.onDoc, true);
        this.installGate();
        this.attach();
    },

    attach() {
        const state = this._state;
        if (!state) return;
        const container = state.container;
        if (!container?.isConnected) return;

        state.containerObserver?.disconnect();
        state.containerObserver = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            this.ensureButton();
            this.observeList();
            this.scheduleDecorate();
        });
        state.containerObserver.observe(container, { childList: true });

        this.ensureButton();
        this.observeList();
        this.loadPresetState();
        this.decorate();
    },

    observeList() {
        const state = this._state;
        if (!state) return;
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        if (state.list === list && state.listObserver) return;

        state.listObserver?.disconnect();
        state.list = list;
        state.listObserver = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            // PointerSort 拖拽中会插/移落点虚线，别在这时候重建组头
            if (globalThis.__stmdPresetDrag?._sort?.dragging) return;
            this.scheduleDecorate();
        });
        state.listObserver.observe(list, { childList: true });

        if (globalThis.jQuery) {
            const $ = globalThis.jQuery;
            $(list).off('sortstop.stmdPresetGroups');
            $(list).on('sortstop.stmdPresetGroups', (event, ui) => {
                if (!this.isEnabled()) return;
                const item = ui?.item?.[0] || ui?.item;
                if (item) this.assignDroppedItem(item);
            });
            state.sortBound = true;
        }
    },

    scheduleDecorate() {
        const state = this._state;
        if (!state) return;
        clearTimeout(state.decorateTimer);
        state.decorateTimer = setTimeout(() => this.decorate(), 60);
    },

    ensureButton() {
        const state = this._state;
        if (!state) return;
        const header = state.container?.querySelector('.completion_prompt_manager_header');
        if (!header) return;
        if (state.button?.isConnected) return;
        const button = document.createElement('span');
        button.className = 'menu_button stmd-pm-new-group';
        button.textContent = '＋ 分组';
        button.title = '新建预设分组';
        button.setAttribute('role', 'button');
        button.tabIndex = 0;
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.createGroup();
        });
        header.append(button);
        state.button = button;
    },

    loadPresetState() {
        const state = this._state;
        if (!state) return;
        const presetName = currentPresetName();
        if (state.presetName === presetName) return;
        state.presetName = presetName;
        const store = getDisplaySettings().presetGroupsStore;
        const value = store[presetName];
        state.groups = Array.isArray(value?.groups) ? value.groups : [];
        state.map = value?.map && typeof value.map === 'object' ? value.map : {};
        state.groups.forEach((group, index) => {
            group.id ||= `g${index}`;
            group.color ||= PALETTE[index % PALETTE.length];
            group.enabled = group.enabled !== false;
            group.collapsed = Boolean(group.collapsed);
        });
    },

    persist() {
        const state = this._state;
        if (!state || !state.presetName) return;
        const store = getDisplaySettings().presetGroupsStore;
        store[state.presetName] = { groups: state.groups, map: state.map };
        saveSettings();
    },

    groupById(groupId) {
        return this._state?.groups.find((group) => group.id === groupId) || null;
    },

    membersOf(groupId) {
        const state = this._state;
        if (!state) return [];
        return Object.entries(state.map).filter(([, value]) => value === groupId).map(([id]) => id);
    },

    decorate() {
        const state = this._state;
        if (!state) return;
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        state.list = list;
        this.loadPresetState();
        this.installGate();
        this.ensureButton();

        state.suppressUntil = Date.now() + 120;
        list.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        list.querySelectorAll('.completion_prompt_manager_prompt').forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, DISABLED_CLASS, 'stmd-pm-member');
            row.style.removeProperty('--stmd-pm-group-color');
        });

        const items = [...list.querySelectorAll(':scope > li.completion_prompt_manager_prompt')];
        this.ensureRowGroups(items);
        for (const group of state.groups) {
            const members = items.filter((item) => state.map[item.dataset.pmIdentifier] === group.id);
            const head = this.buildHeader(group, members);
            if (members.length) members[0].before(head);
            else list.append(head);

            const disabled = group.enabled === false;
            for (const member of members) {
                member.classList.add('stmd-pm-member');
                member.style.setProperty('--stmd-pm-group-color', group.color);
                if (group.collapsed) member.classList.add(HIDDEN_CLASS);
                if (disabled) member.classList.add(DISABLED_CLASS);
            }
        }
    },

    ensureRowGroups(items) {
        const state = this._state;
        if (!state) return;
        for (const item of items) {
            const name = item.querySelector('.completion_prompt_manager_prompt_name');
            if (!name) continue;
            let dot = name.querySelector(':scope > .stmd-pm-row-group');
            if (!dot) {
                dot = document.createElement('span');
                dot.className = 'stmd-pm-row-group';
                dot.title = '设置分组';
                name.prepend(dot);
                dot.addEventListener('click', (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    this.openRowMenu(dot, item.dataset.pmIdentifier);
                });
            }
            const group = this.groupById(state.map[item.dataset.pmIdentifier]);
            dot.classList.toggle('has', Boolean(group));
            dot.style.setProperty('--stmd-pm-group-color', group?.color || 'transparent');
            dot.title = group ? `分组：${group.name}` : '设置分组';
        }
    },

    openRowMenu(anchor, promptId) {
        const state = this._state;
        if (!state) return;
        this.closeRowMenu();
        const menu = document.createElement('div');
        menu.className = 'stmd-pm-group-menu';
        menu.classList.toggle('stmd-wi-light', (() => {
            try {
                const parts = getComputedStyle(document.body).color.match(/\d+(?:\.\d+)?/g);
                if (!parts || parts.length < 3) return false;
                const [r, g, b] = parts.slice(0, 3).map(Number);
                return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 140;
            } catch { return false; }
        })());
        const current = state.map[promptId] || '';
        menu.innerHTML = `
            <div class="stmd-wi-menu-title">这条放进哪个分组</div>
            <button type="button" class="stmd-pm-group-option ${current ? '' : 'on'}" data-gid="">
                <span class="stmd-pm-group-dot" style="background:transparent"></span>未分组
            </button>
            ${state.groups.map((group) => `
                <button type="button" class="stmd-pm-group-option ${current === group.id ? 'on' : ''}" data-gid="${group.id}">
                    <span class="stmd-pm-group-dot" style="background:${group.color}"></span>${escapeHtml(group.name)}
                </button>`).join('')}
            <button type="button" class="stmd-pm-group-option" data-new-group="1">
                <span class="stmd-pm-group-new-plus">＋</span>新建分组…
            </button>`;
        menu.addEventListener('click', (event) => {
            const option = event.target.closest('[data-gid]');
            if (option) {
                event.preventDefault();
                this.assignPrompt(promptId, option.dataset.gid);
                this.closeRowMenu();
                return;
            }
            if (event.target.closest('[data-new-group]')) {
                event.preventDefault();
                this.closeRowMenu();
                const name = prompt('分组名', `分组 ${state.groups.length + 1}`);
                if (!name || !name.trim()) return;
                const id = this.createGroupWithName(name.trim());
                if (id) this.assignPrompt(promptId, id);
            }
        });
        state.container.append(menu);
        state.rowMenu = menu;
        this.positionAt(menu, anchor);
    },

    closeRowMenu() {
        const state = this._state;
        if (!state?.rowMenu) return;
        state.rowMenu.remove();
        state.rowMenu = null;
    },

    assignPrompt(promptId, groupId) {
        const state = this._state;
        if (!state) return;
        if (groupId) state.map[promptId] = groupId;
        else delete state.map[promptId];
        this.persist();
        this.decorate();
    },

    positionAt(panel, anchor) {
        const rect = anchor?.getBoundingClientRect?.();
        if (!rect) return;
        const width = panel.offsetWidth || 220;
        const height = panel.offsetHeight || 0;
        let left = Math.min(rect.left, window.innerWidth - width - 8);
        if (left < 8) left = 8;
        let top = rect.bottom + 6;
        if (height && top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
        const now = panel.getBoundingClientRect();
        const dx = now.left - left;
        const dy = now.top - top;
        if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
            panel.style.left = `${Math.round(left - dx)}px`;
            panel.style.top = `${Math.round(top - dy)}px`;
        }
    },

    createGroupWithName(name) {
        const state = this._state;
        if (!state) return null;
        const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
        state.groups.push({
            id,
            name,
            color: PALETTE[state.groups.length % PALETTE.length],
            enabled: true,
            collapsed: false,
        });
        this.persist();
        this.decorate();
        return id;
    },

    buildHeader(group, members) {
        const li = document.createElement('li');
        li.className = `${HEAD_CLASS} ${group.collapsed ? 'collapsed' : ''} ${group.enabled === false ? 'off' : ''}`;
        li.dataset.stmdGroup = group.id;
        const counts = promptManager?.tokenHandler?.getCounts?.() || {};
        const tokens = members.reduce((sum, member) => sum + Number(counts[member.dataset.pmIdentifier] || 0), 0);
        li.innerHTML = `
            <span class="stmd-pm-group-chevron" data-pm-group-action="collapse" title="折叠分组">▾</span>
            <span class="stmd-pm-group-dot" style="background:${group.color}"></span>
            <span class="stmd-pm-group-name" data-pm-group-action="rename" title="点击改名">${escapeHtml(group.name)}</span>
            <span class="stmd-pm-group-count">${members.length} 条</span>
            <span class="stmd-pm-group-tokens">${tokens ? Math.round(tokens / 1000 * 10) / 10 + 'k' : ''}</span>
            <span class="stmd-pm-group-actions">
                <span class="stmd-pm-group-power" data-pm-group-action="power" title="${group.enabled === false ? '开启组（参与生成）' : '关闭组（不参与生成，不动每条开关）'}">${group.enabled === false ? '○' : '◉'}</span>
                <span class="stmd-pm-group-del" data-pm-group-action="delete" title="删除分组">×</span>
            </span>`;
        return li;
    },

    /**
     * 只处理被拖的那一条：看它落点前面最近的组头，归入该组；找不到就移出分组。
     * 不按「header 之后的所有行」重算，避免把没动过的条目吸进组里。
     */
    assignDroppedItem(item) {
        const state = this._state;
        if (!state) return;
        const id = item?.dataset?.pmIdentifier;
        if (!id) return;

        let groupId = null;
        for (let node = item.previousElementSibling; node; node = node.previousElementSibling) {
            if (node.classList?.contains(HEAD_CLASS)) {
                groupId = node.dataset.stmdGroup || null;
                break;
            }
            if (node.classList?.contains('completion_prompt_manager_list_head')) break;
        }

        if (groupId) state.map[id] = groupId;
        else delete state.map[id];
        this.persist();
        this.scheduleDecorate();
    },

    createGroup() {
        const state = this._state;
        if (!state) return;
        const name = prompt('分组名', `分组 ${state.groups.length + 1}`);
        if (!name || !name.trim()) return;
        const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
        state.groups.push({
            id,
            name: name.trim(),
            color: PALETTE[state.groups.length % PALETTE.length],
            enabled: true,
            collapsed: false,
        });
        this.persist();
        this.decorate();
        const head = document.querySelector(`.${HEAD_CLASS}[data-stmd-group="${id}"]`);
        head?.scrollIntoView({ block: 'nearest' });
    },

    deleteGroup(group) {
        const state = this._state;
        if (!state || !group) return;
        if (!confirm(`删除分组「${group.name}」？组内条目会回到未分组，不会删除提示词。`)) return;
        state.groups = state.groups.filter((item) => item.id !== group.id);
        for (const [id, value] of Object.entries(state.map)) {
            if (value === group.id) delete state.map[id];
        }
        this.persist();
        this.decorate();
    },

    togglePower(group) {
        if (!group) return;
        group.enabled = group.enabled === false;
        this.persist();
        this.decorate();
    },

    toggleCollapse(group) {
        if (!group) return;
        group.collapsed = !group.collapsed;
        this.persist();
        this.decorate();
    },

    renameGroup(group) {
        if (!group) return;
        const name = prompt('分组名', group.name);
        if (!name || !name.trim()) return;
        group.name = name.trim();
        this.persist();
        this.decorate();
    },

    onClick(event) {
        const action = event.target.closest('[data-pm-group-action]');
        const head = event.target.closest(`.${HEAD_CLASS}`);
        if (!head) return;
        const group = this.groupById(head.dataset.stmdGroup);
        if (!group) return;

        if (!action) {
            // 点组名以外的空白：折叠
            if (event.target.closest('.stmd-pm-group-actions')) return;
            this.toggleCollapse(group);
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        switch (action.dataset.pmGroupAction) {
            case 'collapse': this.toggleCollapse(group); break;
            case 'power': this.togglePower(group); break;
            case 'rename': this.renameGroup(group); break;
            case 'delete': this.deleteGroup(group); break;
            default: break;
        }
    },

    // ── 组开关：只过滤生成，不改 prompt_order ───────────────

    disabledPromptIds() {
        const state = this._state;
        if (!state) return new Set();
        const disabledGroups = new Set(state.groups.filter((group) => group.enabled === false).map((group) => group.id));
        if (!disabledGroups.size) return new Set();
        return new Set(
            Object.entries(state.map)
                .filter(([, groupId]) => disabledGroups.has(groupId))
                .map(([id]) => id),
        );
    },

    installGate() {
        const manager = promptManager;
        if (!manager || typeof manager.getPromptCollection !== 'function') return;
        if (manager[GATE_KEY]?.manager === manager) return;

        const originalGet = manager.getPromptCollection;
        const originalDisabled = manager.isPromptDisabledForActiveCharacter;
        const self = this;

        const patchedGet = function (...args) {
            const collection = originalGet.apply(this, args);
            const disabled = self.disabledPromptIds();
            if (disabled.size && Array.isArray(collection?.collection)) {
                collection.collection = collection.collection.filter((prompt) => !disabled.has(prompt.identifier));
            }
            return collection;
        };
        patchedGet.__stmdOriginal = originalGet;

        const patchedDisabled = typeof originalDisabled === 'function'
            ? function (promptOrId) {
                if (originalDisabled.call(this, promptOrId)) return true;
                const id = typeof promptOrId === 'string' ? promptOrId : promptOrId?.identifier;
                return Boolean(id && self.disabledPromptIds().has(id));
            }
            : originalDisabled;

        manager.getPromptCollection = patchedGet;
        if (patchedDisabled) manager.isPromptDisabledForActiveCharacter = patchedDisabled;
        manager[GATE_KEY] = { manager, originalGet, originalDisabled, patchedGet, patchedDisabled };
    },

    removeGate() {
        const manager = promptManager;
        const gate = manager?.[GATE_KEY];
        if (!gate) return;
        if (manager.getPromptCollection === gate.patchedGet) manager.getPromptCollection = gate.originalGet;
        if (gate.patchedDisabled && manager.isPromptDisabledForActiveCharacter === gate.patchedDisabled) {
            manager.isPromptDisabledForActiveCharacter = gate.originalDisabled;
        }
        delete manager[GATE_KEY];
    },

    unmount({ keepGate = false } = {}) {
        const state = this._state;
        this._state = null;
        if (this._waitObserver) {
            try { this._waitObserver.disconnect(); } catch { /* ignore */ }
            this._waitObserver = null;
        }
        if (!state) return;

        state.rowMenu?.remove();
        document.removeEventListener('pointerdown', state.onDoc, true);
        state.containerObserver?.disconnect();
        state.listObserver?.disconnect();
        clearTimeout(state.decorateTimer);
        if (globalThis.jQuery && state.list) {
            try { globalThis.jQuery(state.list).off('sortupdate.stmdPresetGroups'); } catch { /* ignore */ }
        }
        state.button?.remove();
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll('.completion_prompt_manager_prompt').forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, DISABLED_CLASS);
        });
        if (!keepGate) this.removeGate();

        try { promptManager?.render?.(); } catch (error) { debug('[显示优化] 刷新提示词列表失败', error); }
    },
};

// 事件委托：列表是动态重建的，绑在 document 上最稳
document.addEventListener('click', (event) => {
    if (!globalThis.__stmdPresetGroups?.isEnabled()) return;
    if (!event.target.closest(`.${HEAD_CLASS}`)) return;
    globalThis.__stmdPresetGroups.onClick(event);
});





