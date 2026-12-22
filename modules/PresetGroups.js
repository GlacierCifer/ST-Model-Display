/**
 * 显示优化 · 预设分组（起止范围式）
 *
 * 参考柏宝箱的建组方式：
 *   点「＋ 建组」→ 点起点 → 悬停预览 → 点终点 → 输入组名
 * 分组成员用显式 map 记录，组头插在第一个成员前面。
 *
 * 组开关只过滤生成，不改 prompt_order；分组状态存扩展设置，按预设名分。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { oai_settings, promptManager } from '../../../../../scripts/openai.js';
import { clearFolderBackdrops, syncFolderBackdrops } from './FolderBackdrop.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { presetGroups: true };
const LIST_ID = 'completion_prompt_manager_list';
const CONTAINER_ID = 'completion_prompt_manager';
const HEAD_CLASS = 'stmd-pm-group-head';
const HIDDEN_CLASS = 'stmd-pm-hidden';
const DISABLED_CLASS = 'stmd-pm-group-disabled';
/** 酒馆自己的「这条 prompt 被关掉」的 class（前缀 completion_ 来自 completion_prompt_manager）。 */
const PROMPT_DISABLED_CLASS = 'completion_prompt_manager_prompt_disabled';
const PICK_CLASS = 'stmd-pm-picking';
const PICK_BANNER_CLASS = 'stmd-pm-pick-banner';
const RANGE_START = 'stmd-pm-range-start';
const RANGE_END = 'stmd-pm-range-end';
const RANGE_INSIDE = 'stmd-pm-range-inside';
const RANGE_SELECTABLE = 'stmd-pm-range-selectable';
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

function toast(message) {
    try {
        if (globalThis.toastr?.info) globalThis.toastr.info(message);
        else debug('[显示优化]', message);
    } catch {
        debug('[显示优化]', message);
    }
}

function directPromptItems(list) {
    return list ? [...list.querySelectorAll(':scope > li.completion_prompt_manager_prompt')] : [];
}

function promptIdsBetween(items, startId, endId) {
    const start = items.findIndex((item) => item.dataset.pmIdentifier === startId);
    const end = items.findIndex((item) => item.dataset.pmIdentifier === endId);
    if (start < 0 || end < 0) return [];
    const from = Math.min(start, end);
    const to = Math.max(start, end);
    return items.slice(from, to + 1).map((item) => item.dataset.pmIdentifier);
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
        getDisplaySettings().presetGroups = Boolean(enabled);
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
        if (this._waitObserver) return;
        this._waitObserver = new MutationObserver(() => {
            const found = document.getElementById(CONTAINER_ID);
            if (!found) return;
            this._waitObserver.disconnect();
            this._waitObserver = null;
            if (this.isEnabled()) this.mount(found);
        });
        this._waitObserver.observe(document.getElementById('left-nav-panel') || document.body, { childList: true, subtree: true });
    },

    mount(container) {
        this.unmount({ keepGate: true });
        const state = {
            container,
            presetName: '',
            groups: [],
            map: {},
            legacyStartIds: {},
            migrated: false,
            dirty: false,
            list: null,
            containerObserver: null,
            listObserver: null,
            decorateTimer: null,
            suppressUntil: 0,
            button: null,
            selection: null,
            pickBanner: null,
            onPickClick: null,
            onPickMove: null,
            onPickKey: null,
        };
        this._state = state;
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
            this.ensurePickBanner();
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
            if (globalThis.__stmdPresetDrag?._sort?.dragging) return;
            this.scheduleDecorate();
        });
        state.listObserver.observe(list, { childList: true });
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
        button.textContent = t('presetGroups.newGroup');
        button.title = t('presetGroups.newGroupTitle');
        button.setAttribute('role', 'button');
        button.tabIndex = 0;
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.startSelection();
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
        const value = getDisplaySettings().presetGroupsStore[presetName];
        state.groups = Array.isArray(value?.groups) ? value.groups : [];
        state.map = value?.map && typeof value.map === 'object' ? value.map : {};
        state.legacyStartIds = {};
        state.migrated = false;
        state.groups.forEach((group, index) => {
            group.id ||= `g${index}`;
            group.color ||= PALETTE[index % PALETTE.length];
            group.enabled = group.enabled !== false;
            group.collapsed = Boolean(group.collapsed);
            if (group.startId) state.legacyStartIds[group.id] = group.startId;
            delete group.startId;
        });
    },

    migrateLegacy() {
        const state = this._state;
        if (!state || state.migrated) return;
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        state.migrated = true;
        const items = directPromptItems(list);
        const hasMap = Object.keys(state.map).length > 0;
        let changed = false;

        // 上一版是「组头起点」：把起点到下一个起点/末尾转成成员 map
        if (!hasMap && Object.keys(state.legacyStartIds).length) {
            const starts = Object.entries(state.legacyStartIds)
                .map(([groupId, startId]) => ({ groupId, index: items.findIndex((item) => item.dataset.pmIdentifier === startId) }))
                .filter((entry) => entry.index >= 0)
                .sort((a, b) => a.index - b.index);
            for (let i = 0; i < starts.length; i += 1) {
                const from = starts[i].index;
                const to = i + 1 < starts.length ? starts[i + 1].index - 1 : items.length - 1;
                for (const item of items.slice(from, to + 1)) {
                    const id = item.dataset.pmIdentifier;
                    if (id) state.map[id] = starts[i].groupId;
                }
            }
            changed = true;
        }

        const before = state.groups.length;
        state.groups = state.groups.filter((group) => Object.values(state.map).includes(group.id));
        if (state.groups.length !== before) changed = true;
        state.legacyStartIds = {};
        if (changed) {
            state.dirty = true;
            this.persist();
        }
    },

    persist() {
        const state = this._state;
        if (!state || !state.presetName) return;
        getDisplaySettings().presetGroupsStore[state.presetName] = { groups: state.groups, map: state.map };
        saveSettings();
        state.dirty = false;
    },

    groupById(groupId) {
        return this._state?.groups.find((group) => group.id === groupId) || null;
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
        this.migrateLegacy();

        state.suppressUntil = Date.now() + 140;
        list.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll('.stmd-pm-row-group').forEach((dot) => dot.remove());
        list.querySelectorAll('.completion_prompt_manager_prompt').forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, DISABLED_CLASS, 'stmd-pm-member');
            row.style.removeProperty('--stmd-pm-group-color');
        });

        const items = directPromptItems(list);
        // 切预设 / 页面刚开 / Prompt Manager 懒渲染时，prompt 列表可能还是空的。
        // 空列表不能当成「所有 prompt 都删了」去修剪 groups/map，否则下一次 persist
        // 会把整本预设分组数据写空（2026-12-21 用户数据被清空的根因）。等列表渲染后
        // MutationObserver 会再调 decorate。
        if (!items.length) return;
        const ordered = state.groups
            .map((group) => ({
                group,
                members: items.filter((item) => state.map[item.dataset.pmIdentifier] === group.id),
            }))
            .filter(({ members }) => members.length > 0)
            .map((entry) => ({ ...entry, firstIndex: items.indexOf(entry.members[0]) }))
            .sort((a, b) => a.firstIndex - b.firstIndex);

        const nextGroups = ordered.map((entry) => entry.group);
        const idsBefore = state.groups.map((group) => group.id).join('|');
        const idsAfter = nextGroups.map((group) => group.id).join('|');
        if (idsBefore !== idsAfter) {
            state.groups = nextGroups;
            state.dirty = true;
        }

        const backdropGroups = [];
        for (const { group, members } of ordered) {
            const head = this.buildHeader(group);
            members[0].before(head);
            this.updateHeader(head, group, members);
            for (const member of members) {
                member.classList.add('stmd-pm-member');
                member.style.setProperty('--stmd-pm-group-color', group.color);
                if (group.collapsed) member.classList.add(HIDDEN_CLASS);
                if (group.enabled === false) member.classList.add(DISABLED_CLASS);
            }
            backdropGroups.push({ key: group.id, rows: members, head });
        }
        syncFolderBackdrops(list, backdropGroups);

        for (const [promptId, groupId] of Object.entries(state.map)) {
            if (!nextGroups.some((group) => group.id === groupId)) delete state.map[promptId];
        }

        this.applyRangeClasses();
        this.ensurePickBanner();
        if (state.dirty) this.persist();
    },

    buildHeader(group) {
        const li = document.createElement('li');
        li.className = `${HEAD_CLASS} ${group.collapsed ? 'collapsed' : 'stmd-folder-open'} ${group.enabled === false ? 'off' : ''}`;
        li.dataset.stmdGroup = group.id;
        li.innerHTML = `
            <span class="stmd-pm-group-chevron" data-pm-group-action="collapse" title="${t('presetGroups.collapseGroup')}">▾</span>
            <span class="stmd-pm-group-name" title="${escapeHtml(group.name)}">${escapeHtml(group.name)}</span>
            <span class="stmd-pm-group-count">0/0</span>
            <span class="stmd-pm-group-actions">
                <span class="stmd-pm-group-power" data-pm-group-action="power" title="${t('presetGroups.groupSwitch')}">◉</span>
                <span class="stmd-pm-group-rename" data-pm-group-action="rename" title="${t('presetGroups.rename')}">✎</span>
                <span class="stmd-pm-group-del" data-pm-group-action="delete" title="${t('presetGroups.deleteGroup')}">×</span>
            </span>`;
        return li;
    },

    updateHeader(head, group, members) {
        head.classList.toggle('collapsed', group.collapsed);
        head.classList.toggle('stmd-folder-open', !group.collapsed);
        head.classList.toggle('off', group.enabled === false);
        const count = head.querySelector('.stmd-pm-group-count');
        // 开着的条目数：酒馆自己给被禁用的 prompt 行加 completion_prompt_manager_prompt_disabled
        const enabled = members.filter((item) => !item.classList.contains(PROMPT_DISABLED_CLASS)).length;
        if (count) {
            count.textContent = `${enabled}/${members.length}`;
            count.title = t('presetGroups.enabledCount', { enabled, total: members.length });
        }
        const power = head.querySelector('.stmd-pm-group-power');
        if (power) {
            power.textContent = group.enabled === false ? '○' : '◉';
            power.title = group.enabled === false ? t('presetGroups.enableGroup') : t('presetGroups.disableGroup');
        }
        const name = head.querySelector('.stmd-pm-group-name');
        if (name) name.textContent = group.name;
    },

    // ── 起止范围选择 ────────────────────────────────────────

    startSelection() {
        const state = this._state;
        if (!state) return;
        const list = document.getElementById(LIST_ID);
        if (!list || !directPromptItems(list).length) {
            toast(t('presetGroups.noPrompts'));
            return;
        }
        this.cancelSelection();
        state.selection = { active: true, startId: null, endId: null, hoverId: null };
        state.container.classList.add(PICK_CLASS);
        this.ensurePickBanner();

        state.onPickClick = (event) => {
            if (!state.selection?.active) return;
            if (event.target.closest(`.${PICK_BANNER_CLASS}`)) return;
            const item = event.target.closest('li.completion_prompt_manager_prompt');
            if (!item) return;
            event.preventDefault();
            event.stopPropagation();
            this.handleSelectionClick(item);
        };
        state.onPickMove = (event) => {
            if (!state.selection?.active || !state.selection.startId || state.selection.endId) return;
            const item = event.target.closest?.('li.completion_prompt_manager_prompt');
            if (!item) return;
            const id = item.dataset.pmIdentifier;
            if (state.selection.hoverId === id) return;
            state.selection.hoverId = id;
            this.applyRangeClasses();
            this.ensurePickBanner();
        };
        state.onPickKey = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.cancelSelection();
            }
        };
        document.addEventListener('click', state.onPickClick, true);
        document.addEventListener('pointermove', state.onPickMove, true);
        document.addEventListener('keydown', state.onPickKey, true);
    },

    handleSelectionClick(item) {
        const state = this._state;
        if (!state?.selection) return;
        const id = item.dataset.pmIdentifier;
        if (!id) return;
        const selection = state.selection;

        if (!selection.startId) {
            selection.startId = id;
            selection.hoverId = id;
            this.applyRangeClasses();
            this.ensurePickBanner();
            toast(t('presetGroups.pickEnd'));
            return;
        }

        if (selection.startId === id && !selection.endId) {
            selection.startId = null;
            selection.hoverId = null;
            this.applyRangeClasses();
            this.ensurePickBanner();
            toast(t('presetGroups.startCancelled'));
            return;
        }

        selection.endId = id;
        this.applyRangeClasses();
        this.finishRange();
    },

    finishRange() {
        const state = this._state;
        if (!state?.selection?.startId || !state.selection.endId) return;
        const list = document.getElementById(LIST_ID);
        const items = directPromptItems(list);
        const rangeIds = promptIdsBetween(items, state.selection.startId, state.selection.endId);
        if (!rangeIds.length) {
            toast(t('presetGroups.noRange'));
            this.cancelSelection();
            return;
        }

        const name = prompt(t('presetGroups.groupName'), '');
        if (name === null) {
            state.selection.endId = null;
            state.selection.hoverId = state.selection.startId;
            this.applyRangeClasses();
            this.ensurePickBanner();
            return;
        }
        const trimmed = name.trim();
        if (!trimmed) {
            toast(t('presetGroups.nameEmpty'));
            state.selection.endId = null;
            state.selection.hoverId = state.selection.startId;
            this.applyRangeClasses();
            this.ensurePickBanner();
            return;
        }

        const id = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
        state.groups.push({
            id,
            name: trimmed,
            color: PALETTE[state.groups.length % PALETTE.length],
            enabled: true,
            collapsed: true,
        });
        for (const promptId of rangeIds) state.map[promptId] = id;

        this.cancelSelection();
        this.persist();
        this.decorate();
        const head = list.querySelector(`.${HEAD_CLASS}[data-stmd-group="${id}"]`);
        head?.scrollIntoView({ block: 'nearest' });
        toast(t('presetGroups.created', { name: trimmed, count: rangeIds.length }));
    },

    cancelSelection() {
        const state = this._state;
        if (!state) return;
        if (state.onPickClick) document.removeEventListener('click', state.onPickClick, true);
        if (state.onPickMove) document.removeEventListener('pointermove', state.onPickMove, true);
        if (state.onPickKey) document.removeEventListener('keydown', state.onPickKey, true);
        state.onPickClick = null;
        state.onPickMove = null;
        state.onPickKey = null;
        state.selection = null;
        state.container?.classList.remove(PICK_CLASS);
        document.querySelectorAll(`.${PICK_BANNER_CLASS}`).forEach((banner) => banner.remove());
        this.clearRangeClasses();
    },

    ensurePickBanner() {
        const state = this._state;
        if (!state) return;
        if (!state.selection?.active) {
            document.querySelectorAll(`.${PICK_BANNER_CLASS}`).forEach((banner) => banner.remove());
            return;
        }
        const list = document.getElementById(LIST_ID);
        const parent = list?.parentElement;
        if (!parent || !list) return;

        let banner = parent.querySelector(`:scope > .${PICK_BANNER_CLASS}`);
        if (!banner) {
            banner = document.createElement('div');
            banner.className = PICK_BANNER_CLASS;
            banner.innerHTML = `<span class="stmd-pm-pick-text"></span><button type="button" class="menu_button" data-pick-cancel="1">${t('presetGroups.cancel')}</button>`;
            banner.addEventListener('click', (event) => {
                if (/** @type {Element} */ (event.target).closest('[data-pick-cancel]')) {
                    event.preventDefault();
                    event.stopPropagation();
                    this.cancelSelection();
                }
            });
            parent.insertBefore(banner, list);
        }

        const text = banner.querySelector('.stmd-pm-pick-text');
        const selection = state.selection;
        if (text) {
            if (!selection.startId) text.textContent = t('presetGroups.pickStart');
            else {
                const listItems = directPromptItems(list);
                const startItem = listItems.find((item) => item.dataset.pmIdentifier === selection.startId);
                const rawName = startItem?.querySelector('.completion_prompt_manager_prompt_name')?.innerText || '';
                const name = rawName.replace(/^[^\p{L}\p{N}]+/u, '').trim() || t('presetGroups.startFallback');
                text.textContent = t('presetGroups.startBanner', { name });
            }
        }
        state.pickBanner = banner;
    },

    applyRangeClasses() {
        const state = this._state;
        this.clearRangeClasses();
        if (!state?.selection?.active) return;
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        const items = directPromptItems(list);
        const selection = state.selection;
        const rangeEnd = selection.endId || selection.hoverId;
        const rangeIds = selection.startId && rangeEnd
            ? new Set(promptIdsBetween(items, selection.startId, rangeEnd))
            : new Set();

        for (const item of items) {
            item.classList.add(RANGE_SELECTABLE);
            const id = item.dataset.pmIdentifier;
            if (id === selection.startId) item.classList.add(RANGE_START);
            if (id === rangeEnd && selection.startId) item.classList.add(RANGE_END);
            if (rangeIds.has(id)) item.classList.add(RANGE_INSIDE);
        }
    },

    clearRangeClasses() {
        document.querySelectorAll('.completion_prompt_manager_prompt').forEach((item) => {
            item.classList.remove(RANGE_START, RANGE_END, RANGE_INSIDE, RANGE_SELECTABLE);
        });
    },

    // ── 组头操作 ──────────────────────────────────────────

    deleteGroup(group) {
        const state = this._state;
        if (!state || !group) return;
        if (!confirm(t('presetGroups.deleteConfirm', { name: group.name }))) return;
        state.groups = state.groups.filter((item) => item.id !== group.id);
        for (const [promptId, groupId] of Object.entries(state.map)) {
            if (groupId === group.id) delete state.map[promptId];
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
        const name = prompt(t('presetGroups.renamePrompt'), group.name);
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

    /** 拖拽落点：只处理被拖的那一条，看它前面最近的组头 */
    assignDroppedItem(item) {
        const state = this._state;
        if (!state || !item) return;
        const id = item.dataset?.pmIdentifier;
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

    // ── 组开关：只过滤生成，不改 prompt_order ───────────────

    disabledPromptIds() {
        const state = this._state;
        if (!state) return new Set();
        const disabledGroups = new Set(state.groups.filter((group) => group.enabled === false).map((group) => group.id));
        if (!disabledGroups.size) return new Set();
        return new Set(
            Object.entries(state.map)
                .filter(([, groupId]) => disabledGroups.has(groupId))
                .map(([promptId]) => promptId),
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
        clearFolderBackdrops(document.getElementById(LIST_ID));
        if (!state) {
            document.querySelectorAll(`.${PICK_BANNER_CLASS}`).forEach((banner) => banner.remove());
            return;
        }
        this.cancelSelection();
        this._state = null;
        if (this._waitObserver) {
            try { this._waitObserver.disconnect(); } catch { /* ignore */ }
            this._waitObserver = null;
        }

        state.containerObserver?.disconnect();
        state.listObserver?.disconnect();
        clearTimeout(state.decorateTimer);
        state.button?.remove();
        document.querySelectorAll(`.${HEAD_CLASS}`).forEach((head) => head.remove());
        document.querySelectorAll('.stmd-pm-row-group').forEach((dot) => dot.remove());
        document.querySelectorAll('.completion_prompt_manager_prompt').forEach((row) => {
            row.classList.remove(HIDDEN_CLASS, DISABLED_CLASS, 'stmd-pm-member');
            row.style.removeProperty('--stmd-pm-group-color');
        });
        if (!keepGate) this.removeGate();

        try { promptManager?.render?.(); } catch (error) { debug('[显示优化] 刷新提示词列表失败', error); }
    },
};

// 组头事件委托
document.addEventListener('click', (event) => {
    if (!globalThis.__stmdPresetGroups?.isEnabled()) return;
    if (!/** @type {Element} */ (event.target).closest(`.${HEAD_CLASS}`)) return;
    globalThis.__stmdPresetGroups.onClick(event);
});
