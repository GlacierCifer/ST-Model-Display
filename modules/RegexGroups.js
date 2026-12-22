/**
 * 显示优化 · 正则脚本分组（纯前端）
 *
 * 正则面板有全局 / 预设 / 角色三个列表，这里给列表加可折叠的分组文件夹：
 *   - 文件夹头：折叠、名字、开启数/总数、组开关（供电 ◉/○）、改名、删除；
 *   - 建组：点列表头旁的「＋ 建组」，在列表里点起点、点终点，再输名字；
 *   - 分组状态存扩展设置（按脚本 id），不写进正则脚本、不写进酒馆设置。
 *
 * 组开关（供电）为什么不是直接改脚本的 disabled：
 *   预设分组能“不动每条开关”，是因为 promptManager 是个对象、可以包住 getPromptCollection。
 *   正则执行是 fixed 的模块函数，只读 script.disabled。所以这里给脚本对象的 disabled
 *   装了 getter：真实开关存在自己的 WeakMap 里，getter 返回「真实开关 || 组被关」。
 *   执行正则时酒馆读到的就是生效值；界面上的开关由本模块按「真实值」回填，看起来不变；
 *   保存设置时 toJSON 也返回真实值，不会把“被组关掉”误存成用户关了这条脚本。
 *   开关关闭 / 模块卸载时会恢复成普通数据属性。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { getScriptsByType, SCRIPT_TYPES } from '../../../../../scripts/extensions/regex/engine.js';
import { clearFolderBackdrops, syncFolderBackdrops } from './FolderBackdrop.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { regexGroups: true };
const LISTS = [
    { selector: '#saved_regex_scripts', blockSelector: '#global_scripts_block', type: SCRIPT_TYPES.GLOBAL },
    { selector: '#saved_preset_scripts', blockSelector: '#preset_scripts_block', type: SCRIPT_TYPES.PRESET },
    { selector: '#saved_scoped_scripts', blockSelector: '#scoped_scripts_block', type: SCRIPT_TYPES.SCOPED },
];
const HEAD_CLASS = 'stmd-rg-group-head';
const MEMBER_CLASS = 'stmd-rg-member';
const HIDDEN_CLASS = 'stmd-rg-hidden';
const OFF_CLASS = 'stmd-rg-group-off';
const PICK_CLASS = 'stmd-rg-picking';
const NEW_BUTTON_CLASS = 'stmd-rg-new-group';

function getSettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    if (!root.display.regexGroupsStore || typeof root.display.regexGroupsStore !== 'object') {
        root.display.regexGroupsStore = { groups: [], map: {} };
    }
    const store = root.display.regexGroupsStore;
    if (!Array.isArray(store.groups)) store.groups = [];
    if (!store.map || typeof store.map !== 'object') store.map = {};
    return root.display;
}

function getStore() {
    return getSettings().regexGroupsStore;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 正则分组设置保存失败', error);
    }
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

// ── 供电：给脚本对象的 disabled 装 getter（真实值另存） ──────────────

/** script 对象 → 真实 disabled 值（用户自己的开关状态）。 */
const realDisabled = new WeakMap();
const wrappedScripts = new WeakSet();
let active = false;

function groupOf(scriptId) {
    const store = getStore();
    const gid = store.map[String(scriptId)];
    return gid ? store.groups.find((group) => group.id === gid) || null : null;
}

function isScriptPoweredOff(scriptId) {
    if (!active) return false;
    const group = groupOf(scriptId);
    return Boolean(group && group.enabled === false);
}

function realValueOf(scriptObject) {
    return Boolean(realDisabled.get(scriptObject));
}

function wrapScript(scriptObject) {
    if (!scriptObject || typeof scriptObject !== 'object' || wrappedScripts.has(scriptObject)) return;
    wrappedScripts.add(scriptObject);
    realDisabled.set(scriptObject, Boolean(scriptObject.disabled));
    Object.defineProperty(scriptObject, 'disabled', {
        configurable: true,
        enumerable: true,
        get() {
            return realValueOf(scriptObject) || isScriptPoweredOff(scriptObject.id);
        },
        set(value) {
            realDisabled.set(scriptObject, Boolean(value));
        },
    });
    Object.defineProperty(scriptObject, 'toJSON', {
        configurable: true,
        writable: true,
        value() {
            return { ...scriptObject, disabled: realValueOf(scriptObject) };
        },
    });
}

function unwrapScript(scriptObject) {
    if (!scriptObject || !wrappedScripts.has(scriptObject)) return;
    const real = realValueOf(scriptObject);
    wrappedScripts.delete(scriptObject);
    realDisabled.delete(scriptObject);
    Object.defineProperty(scriptObject, 'disabled', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: real,
    });
    delete scriptObject.toJSON;
}

function allScriptArrays() {
    try {
        return [
            getScriptsByType(SCRIPT_TYPES.GLOBAL),
            getScriptsByType(SCRIPT_TYPES.PRESET),
            getScriptsByType(SCRIPT_TYPES.SCOPED),
        ].filter((list) => Array.isArray(list));
    } catch {
        return [];
    }
}

function wrapAllScripts() {
    for (const list of allScriptArrays()) {
        for (const scriptObject of list) wrapScript(scriptObject);
    }
}

function unwrapAllScripts() {
    for (const list of allScriptArrays()) {
        for (const scriptObject of list) unwrapScript(scriptObject);
    }
}

// ── 模块 ─────────────────────────────────────────────────────────

export const RegexGroups = {
    name: 'regex_groups',

    _state: null,
    _waitObserver: null,

    init() {
        this.apply();
        globalThis.__stmdRegexGroups = this;
    },

    isEnabled() {
        return Boolean(getSettings().regexGroups);
    },

    setEnabled(enabled) {
        getSettings().regexGroups = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        active = true;
        wrapAllScripts();
        this.mount();
    },

    mount() {
        if (this._state) {
            this.decorate();
            return;
        }
        const container = document.getElementById('regex_container');
        if (!container) {
            if (this._waitObserver) return;
            this._waitObserver = new MutationObserver(() => {
                if (!this.isEnabled()) return;
                if (!document.getElementById('regex_container')) return;
                this._waitObserver?.disconnect();
                this._waitObserver = null;
                this.apply();
            });
            this._waitObserver.observe(document.getElementById('left-nav-panel') || document.body, { childList: true, subtree: true });
            return;
        }
        const state = {
            container,
            observer: null,
            timer: null,
            suppressUntil: 0,
            selection: null,
            buttons: [],
        };
        this._state = state;
        state.observer = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            if (globalThis.__stmdRegexDrag?.isDragging?.()) {
                clearTimeout(state.timer);
                state.timer = setTimeout(() => this.decorate(), 120);
                return;
            }
            clearTimeout(state.timer);
            state.timer = setTimeout(() => this.decorate(), 60);
        });
        state.observer.observe(container, { childList: true, subtree: true });
        this.decorate();
    },

    unmount() {
        const state = this._state;
        active = false;
        if (this._waitObserver) {
            try { this._waitObserver.disconnect(); } catch { /* ignore */ }
            this._waitObserver = null;
        }
        if (state) {
            state.observer?.disconnect();
            clearTimeout(state.timer);
            this._state = null;
        }
        for (const list of LISTS) {
            document.querySelectorAll(`${list.selector} > .${HEAD_CLASS}`).forEach((head) => head.remove());
            document.querySelectorAll(`${list.selector} > .${MEMBER_CLASS}`).forEach((row) => {
                row.classList.remove(MEMBER_CLASS, HIDDEN_CLASS, OFF_CLASS);
            });
            document.querySelectorAll(`${list.selector} .${MEMBER_CLASS}`).forEach((row) => {
                row.classList.remove(MEMBER_CLASS, HIDDEN_CLASS, OFF_CLASS);
            });
            document.querySelectorAll(`${list.blockSelector} .${NEW_BUTTON_CLASS}`).forEach((button) => button.remove());
            clearFolderBackdrops(document.querySelector(list.selector));
        }
        document.querySelectorAll(`.${PICK_CLASS}`).forEach((el) => el.classList.remove(PICK_CLASS));
        unwrapAllScripts();
    },

    // ── 渲染 ────────────────────────────────────────────────

    decorate() {
        const state = this._state;
        if (!state || !this.isEnabled()) return;
        if (globalThis.__stmdRegexDrag?.isDragging?.()) {
            clearTimeout(state.timer);
            state.timer = setTimeout(() => this.decorate(), 120);
            return;
        }
        state.suppressUntil = Date.now() + 140;
        wrapAllScripts();

        const store = getStore();
        const scriptById = new Map();
        for (const list of allScriptArrays()) {
            for (const scriptObject of list) scriptById.set(String(scriptObject.id), scriptObject);
        }

        for (const def of LISTS) {
            const list = document.querySelector(def.selector);
            if (!list) continue;
            this.ensureNewButton(def, list);

            list.querySelectorAll(`:scope > .${HEAD_CLASS}`).forEach((head) => head.remove());
            const rows = [...list.children].filter((child) => (
                child.classList?.contains('regex-script-label') || child.classList?.contains('stmd-rx-row')
            ));
            // 兜底：有些版本行外面多包了一层
            const allRows = rows.length ? rows : [...list.querySelectorAll('.regex-script-label')];
            // 先清掉上一次装饰留下的三个类：只清 MEMBER 的话，从折叠再展开时
            // HIDDEN_CLASS 会一直留着，行就再也出不来了
            for (const row of allRows) row.classList.remove(MEMBER_CLASS, HIDDEN_CLASS, OFF_CLASS);

            const ordered = [];
            for (const group of store.groups) {
                const members = allRows.filter((row) => store.map[String(row.id)] === group.id);
                if (!members.length) continue;
                const first = allRows.indexOf(members[0]);
                ordered.push({ group, members, first });
            }
            ordered.sort((a, b) => a.first - b.first);

            const backdropGroups = [];
            for (const { group, members } of ordered) {
                const head = this.buildHeader(group, members, scriptById);
                members[0].before(head);
                backdropGroups.push({ key: group.id, rows: members, head });
                for (const member of members) {
                    const scriptObject = scriptById.get(String(member.id));
                    member.classList.add(MEMBER_CLASS);
                    if (group.collapsed) member.classList.add(HIDDEN_CLASS);
                    if (group.enabled === false) member.classList.add(OFF_CLASS);
                    this.syncRowSwitch(member, scriptObject);
                }
            }
            syncFolderBackdrops(list, backdropGroups);
            // 未分组的行：真实开关回填（组开关不影响它）
            for (const row of allRows) {
                if (!row.classList.contains(MEMBER_CLASS)) this.syncRowSwitch(row, scriptById.get(String(row.id)));
            }
        }
    },

    /** 界面上的开关显示用户自己的真实开关；被组关掉的脚本运行时生效禁用但界面不跟着变。 */
    syncRowSwitch(row, scriptObject) {
        if (!scriptObject) return;
        const input = row.querySelector('.disable_regex');
        if (!input) return;
        const real = realValueOf(scriptObject);
        if (input.checked !== real) input.checked = real;
    },

    buildHeader(group, members, scriptById) {
        const head = document.createElement('div');
        head.className = `${HEAD_CLASS}${group.enabled === false ? ' off' : ''}${group.collapsed ? ' collapsed' : ' stmd-folder-open'}`;
        head.dataset.rgGroup = group.id;
        const enabled = members.filter((row) => {
            const scriptObject = scriptById.get(String(row.id));
            return scriptObject ? !realValueOf(scriptObject) : !row.querySelector('.disable_regex')?.checked;
        }).length;
        head.innerHTML = `
            <span class="stmd-rg-chevron" data-rg-action="collapse">▾</span>
            <span class="stmd-rg-name" title="${escapeHtml(group.name)}">${escapeHtml(group.name)}</span>
            <span class="stmd-rg-count" title="${t('regexGroups.enabledCount', { enabled, total: members.length })}">${enabled}/${members.length}</span>
            <span class="stmd-rg-actions">
                <span class="stmd-rg-power" data-rg-action="power" title="${group.enabled === false ? t('regexGroups.enableGroup') : t('regexGroups.disableGroup')}">${group.enabled === false ? '○' : '◉'}</span>
                <span class="stmd-rg-rename" data-rg-action="rename" title="${t('regexGroups.rename')}">✎</span>
                <span class="stmd-rg-del" data-rg-action="delete" title="${t('regexGroups.deleteGroup')}">×</span>
            </span>`;
        return head;
    },

    ensureNewButton(def, list) {
        const block = document.querySelector(def.blockSelector);
        const host = block?.querySelector('strong')?.parentElement;
        if (!host) return;
        if (host.querySelector(`.${NEW_BUTTON_CLASS}`)) return;
        // 全局正则的标题行原本只是一个普通 <div>（没有 flex），按钮会掉到下一行；
        // 预设/角色两块的标题行是 flex-container，按钮本来就在右边。给前者补一个 flex 行，
        // 让三处按钮对齐。
        if (!host.classList.contains('flex-container')) host.classList.add('stmd-rg-block-head');
        const button = document.createElement('span');
        button.className = `menu_button ${NEW_BUTTON_CLASS}`;
        button.textContent = t('regexGroups.newGroup');
        button.title = t('regexGroups.newGroupTitle');
        button.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.startSelection(list);
        });
        host.append(button);
    },

    // ── 建组：起止范围选择 ────────────────────────────────────

    startSelection(list) {
        const state = this._state;
        if (!state) return;
        this.cancelSelection();
        const rows = this.listRows(list);
        if (!rows.length) {
            toast(t('regexGroups.noSelectable'));
            return;
        }
        state.selection = { list, startId: null, endId: null };
        list.classList.add(PICK_CLASS);
        document.body.classList.add(PICK_CLASS);
        toast(t('regexGroups.pickStart'));
    },

    listRows(list) {
        return [...list.children].filter((child) => child.classList?.contains('regex-script-label'));
    },

    cancelSelection() {
        const state = this._state;
        if (!state) return;
        state.selection = null;
        document.querySelectorAll(`.${PICK_CLASS}`).forEach((el) => el.classList.remove(PICK_CLASS));
        document.querySelectorAll('.stmd-rg-pick-start, .stmd-rg-pick-range').forEach((el) => {
            el.classList.remove('stmd-rg-pick-start', 'stmd-rg-pick-range');
        });
    },

    handleSelectionClick(event) {
        const state = this._state;
        const selection = state?.selection;
        if (!selection) return;
        const row = event.target.closest('.regex-script-label');
        if (!row || !selection.list.contains(row)) return;
        if (event.target.closest('input, label, .menu_button, .regex_script_buttons, .regex_script_expand, .drag-handle')) return;
        event.preventDefault();
        event.stopPropagation();

        const rows = this.listRows(selection.list);
        const rowId = String(row.id);
        if (!selection.startId) {
            selection.startId = rowId;
            row.classList.add('stmd-rg-pick-start');
            toast(t('regexGroups.pickEnd'));
            return;
        }
        const startIndex = rows.findIndex((item) => String(item.id) === selection.startId);
        const endIndex = rows.findIndex((item) => String(item.id) === rowId);
        if (startIndex < 0 || endIndex < 0) {
            this.cancelSelection();
            return;
        }
        const [from, to] = startIndex <= endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
        const memberIds = rows.slice(from, to + 1).map((item) => String(item.id));
        const name = prompt(t('regexGroups.groupNamePrompt'), '');
        if (!name || !name.trim()) {
            this.cancelSelection();
            return;
        }
        const store = getStore();
        const id = `rg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        store.groups.push({ id, name: name.trim(), collapsed: false, enabled: true });
        for (const memberId of memberIds) store.map[memberId] = id;
        saveSettings();
        this.cancelSelection();
        this.decorate();
    },

    // ── 组头操作 ───────────────────────────────────────────────

    onClick(event) {
        const state = this._state;
        if (!state) return;
        const actionEl = event.target.closest('[data-rg-action]');
        // 整条文件夹头都可以点：点空白/名字 = 折叠；点到的按钮按它自己的动作走
        const head = event.target.closest(`.${HEAD_CLASS}`);
        if (!head) return;
        event.preventDefault();
        event.stopPropagation();
        const store = getStore();
        const group = store.groups.find((item) => item.id === head.dataset.rgGroup);
        if (!group) return;
        const action = actionEl?.dataset.rgAction || 'collapse';
        if (action === 'collapse') {
            group.collapsed = !group.collapsed;
            saveSettings();
            this.decorate();
        } else if (action === 'power') {
            group.enabled = group.enabled === false;
            saveSettings();
            this.decorate();
        } else if (action === 'rename') {
            const name = prompt(t('regexGroups.renamePrompt'), group.name);
            if (!name || !name.trim()) return;
            group.name = name.trim();
            saveSettings();
            this.decorate();
        } else if (action === 'delete') {
            if (!confirm(t('regexGroups.deleteConfirm', { name: group.name }))) return;
            for (const [scriptId, groupId] of Object.entries(store.map)) {
                if (groupId === group.id) delete store.map[scriptId];
            }
            store.groups = store.groups.filter((item) => item.id !== group.id);
            saveSettings();
            this.decorate();
        }
    },
};

// 事件委托：组头按钮 + 建组时的条目点击（只挂一次）
document.addEventListener('click', (event) => {
    if (!globalThis.__stmdRegexGroups?.isEnabled?.()) return;
    if (globalThis.__stmdRegexGroups._state?.selection) {
        globalThis.__stmdRegexGroups.handleSelectionClick(event);
        return;
    }
    globalThis.__stmdRegexGroups.onClick(event);
}, true);
