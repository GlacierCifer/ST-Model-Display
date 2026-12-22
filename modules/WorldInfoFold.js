/**
 * 显示优化 · 世界书条目折叠（纯前端）
 *
 * 条目展开后，很多配置字段平时不用却全铺在正文后面。这里按用户勾选，
 * 把不常用块用 display:none 收起，条末给一个「已折叠 N 项 · 显示」临时展开。
 *
 * 入口：世界书条目「工具 ▾」→「折叠显示…」二级面板。
 * 配置存扩展设置，不写世界书条目；关掉开关全部恢复。
 *
 * 字段定位参考 Cocktail 的 worldinfo-panel-slim 思路：用 input/select name
 * 和稳定容器 class 找块，不依赖中文文案。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { wiFold: true };
const HIDDEN_CLASS = 'stmd-wi-folded';
const ENTRY_FLAG = 'stmdFoldReveal';
const PANEL_CLASS = 'stmd-wi-fold-panel';
const ROW_CLASS = 'stmd-wi-fold-row';

const GROUPS = ['worldInfoFold.group.search', 'worldInfoFold.group.recursion', 'worldInfoFold.group.grouping', 'worldInfoFold.group.controls'];

function formControl(el) {
    return el?.closest?.('.world_entry_form_control') || null;
}

function controlBlocks(entry, selector) {
    const out = new Set();
    for (const el of entry.querySelectorAll(selector)) {
        const block = formControl(el);
        if (block) out.add(block);
    }
    return [...out];
}

function findAdditionalSources(entry) {
    const out = [];
    for (const drawer of entry.querySelectorAll('.inline-drawer.wide100p.flexFlowColumn')) {
        if (drawer.querySelector('input[name="matchCharacterDescription"],input[name="matchCharacterPersonality"],input[name="matchScenario"],input[name="matchPersonaDescription"],input[name="matchCharacterDepthPrompt"],input[name="matchCreatorNotes"]')) {
            out.push(drawer);
        }
    }
    return out;
}

function findSelectFlex(entry, name, selector = '.flex4') {
    const out = new Set();
    for (const el of entry.querySelectorAll(`select[name="${name}"]`)) {
        const block = el.closest(selector) || el.closest('.world_entry_form_control');
        if (block) out.add(block);
    }
    return [...out];
}

function findInputFlex(entry, names, selector = '.flex2') {
    const out = new Set();
    for (const name of names) {
        for (const el of entry.querySelectorAll(`input[name="${name}"]`)) {
            const block = el.closest(selector) || el.closest('.world_entry_form_control');
            if (block) out.add(block);
        }
    }
    return [...out];
}

function findCheckboxLabels(entry, names) {
    const out = new Set();
    for (const name of names) {
        for (const el of entry.querySelectorAll(`input[name="${name}"]`)) {
            const label = el.closest('label.checkbox');
            if (label) out.add(label);
        }
    }
    return [...out];
}

const ITEMS = [
    { id: 'additionalSources', group: GROUPS[0], label: 'worldInfoFold.item.additionalSources', recommended: true, find: findAdditionalSources },
    { id: 'primaryKeywords', group: GROUPS[0], label: 'worldInfoFold.item.primaryKeywords', recommended: false, find: (entry) => controlBlocks(entry, 'textarea[name="key"],select[name="key"],.world_entry_form_control.keyprimary') },
    { id: 'entryLogic', group: GROUPS[0], label: 'worldInfoFold.item.entryLogic', recommended: true, find: (entry) => controlBlocks(entry, 'select[name="entryLogicType"]') },
    { id: 'optionalFilter', group: GROUPS[0], label: 'worldInfoFold.item.optionalFilter', recommended: true, find: (entry) => controlBlocks(entry, 'textarea[name="keysecondary"],select[name="keysecondary"],.world_entry_form_control.keysecondary') },
    { id: 'scanDepth', group: GROUPS[0], label: 'worldInfoFold.item.scanDepth', recommended: true, find: (entry) => findInputFlex(entry, ['scanDepth'], '.world_entry_form_control') },
    { id: 'caseSensitive', group: GROUPS[0], label: 'worldInfoFold.item.caseSensitive', recommended: true, find: (entry) => findSelectFlex(entry, 'caseSensitive', '.world_entry_form_control') },
    { id: 'matchWholeWords', group: GROUPS[0], label: 'worldInfoFold.item.matchWholeWords', recommended: true, find: (entry) => findSelectFlex(entry, 'matchWholeWords', '.world_entry_form_control') },
    { id: 'useGroupScoring', group: GROUPS[0], label: 'worldInfoFold.item.useGroupScoring', recommended: true, find: (entry) => findSelectFlex(entry, 'useGroupScoring', '.world_entry_form_control') },
    { id: 'automationId', group: GROUPS[0], label: 'worldInfoFold.item.automationId', recommended: true, find: (entry) => findInputFlex(entry, ['automationId'], '.world_entry_form_control') },
    { id: 'characterFilter', group: GROUPS[0], label: 'worldInfoFold.item.characterFilter', recommended: true, find: (entry) => findSelectFlex(entry, 'characterFilter') },
    { id: 'generationTriggers', group: GROUPS[0], label: 'worldInfoFold.item.generationTriggers', recommended: true, find: (entry) => findSelectFlex(entry, 'triggers') },

    { id: 'recursionLevel', group: GROUPS[1], label: 'worldInfoFold.item.recursionLevel', recommended: true, find: (entry) => findInputFlex(entry, ['delayUntilRecursionLevel'], '.world_entry_form_control') },
    { id: 'excludeRecursion', group: GROUPS[1], label: 'worldInfoFold.item.excludeRecursion', recommended: false, find: (entry) => findCheckboxLabels(entry, ['excludeRecursion']) },
    { id: 'preventRecursion', group: GROUPS[1], label: 'worldInfoFold.item.preventRecursion', recommended: false, find: (entry) => findCheckboxLabels(entry, ['preventRecursion']) },
    { id: 'delayUntilRecursion', group: GROUPS[1], label: 'worldInfoFold.item.delayUntilRecursion', recommended: true, find: (entry) => findCheckboxLabels(entry, ['delay_until_recursion']) },
    { id: 'ignoreBudget', group: GROUPS[1], label: 'worldInfoFold.item.ignoreBudget', recommended: true, find: (entry) => findCheckboxLabels(entry, ['ignoreBudget']) },

    { id: 'inclusionGroup', group: GROUPS[2], label: 'worldInfoFold.item.inclusionGroup', recommended: true, find: (entry) => findInputFlex(entry, ['group', 'groupOverride'], '.flex4') },
    { id: 'groupWeight', group: GROUPS[2], label: 'worldInfoFold.item.groupWeight', recommended: true, find: (entry) => findInputFlex(entry, ['groupWeight'], '.flex2') },
    { id: 'sticky', group: GROUPS[2], label: 'worldInfoFold.item.sticky', recommended: true, find: (entry) => findInputFlex(entry, ['sticky'], '.flex2') },
    { id: 'cooldown', group: GROUPS[2], label: 'worldInfoFold.item.cooldown', recommended: true, find: (entry) => findInputFlex(entry, ['cooldown'], '.flex2') },
    { id: 'delay', group: GROUPS[2], label: 'worldInfoFold.item.delay', recommended: true, find: (entry) => findInputFlex(entry, ['delay'], '.flex2') },

    { id: 'headerPosition', group: GROUPS[3], label: 'worldInfoFold.item.headerPosition', find: (entry) => [entry.querySelector('.WIEnteryHeaderControls')].filter(Boolean) },
    { id: 'headerActions', group: GROUPS[3], label: 'worldInfoFold.item.headerActions', find: (entry) => [...entry.querySelectorAll('.move_entry_button,.duplicate_entry_button,.delete_entry_button')] },
    { id: 'bottomLegacy', group: GROUPS[3], label: 'worldInfoFold.item.bottomLegacy', recommended: true, find: (entry) => [entry.querySelector('[name="WIEntryBottomControls"]')].filter(Boolean) },
];

const RECOMMENDED = Object.fromEntries(ITEMS.map((item) => [item.id, Boolean(item.recommended)]));

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    if (!root.display.wiFoldBlocks || typeof root.display.wiFoldBlocks !== 'object') {
        root.display.wiFoldBlocks = { ...RECOMMENDED };
    }
    for (const item of ITEMS) {
        if (root.display.wiFoldBlocks[item.id] === undefined) root.display.wiFoldBlocks[item.id] = Boolean(RECOMMENDED[item.id]);
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 世界书折叠设置保存失败', error);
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

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const WorldInfoFold = {
    name: 'world_info_fold',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoFold = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().wiFold);
    },

    setEnabled(enabled) {
        getDisplaySettings().wiFold = Boolean(enabled);
        saveSettings();
        this.apply();
        this.refreshSummary();
    },

    toolbarAvailable() {
        return Boolean(globalThis.__stmdWorldInfoToolbar?.isEnabled?.());
    },

    apply() {
        // 折叠入口挂在「工具 ▾」里；工具收纳关掉时不能把内容藏了却没入口
        if (!this.isEnabled() || !this.toolbarAvailable()) {
            this.unmount();
            this.refreshSummary();
            return;
        }
        this.mount();
        this.refreshSummary();
    },

    mount() {
        if (this._state) return;
        const list = document.getElementById('world_popup_entries_list');
        if (!list) {
            this.watchForList();
            return;
        }
        const state = {
            list,
            observer: null,
            waitObserver: null,
            timer: null,
            suppressUntil: 0,
            panel: null,
            onDoc: null,
            onKey: null,
            onDrawerToggle: null,
            $list: null,
        };
        this._state = state;
        state.observer = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            if (Date.now() < state.suppressUntil) return;
            clearTimeout(state.timer);
            state.timer = setTimeout(() => this.applyAll(), 70);
        });
        state.observer.observe(list, { childList: true, subtree: true });
        // 条目第一次展开时，酒馆才把编辑内容注入进来（addEditorDrawerContent），
        // 紧接着 script.js 才 slideToggle 算高度。这里必须**同步**折好：
        // 等 MutationObserver 的 70ms 去折，动画已经按未折叠的内容算完目标高度，会先撑开再缩回去（抖一下）。
        // 酒馆自己的监听绑在 .inline-drawer 上，先于冒泡到这里的监听执行，所以此时内容已经在 DOM 里了。
        state.onDrawerToggle = (event) => {
            if (!this.isEnabled()) return;
            const entry = event.target?.closest?.('.world_entry');
            if (!entry) return;
            state.suppressUntil = Date.now() + 160;
            this.applyEntry(entry);
        };
        // 注意：酒馆是用 jQuery 的 .trigger('inline-drawer-toggle') 派发的，
        // 不会触达原生 addEventListener —— 这里必须走 jQuery 的 on（没有 jQuery 才退回原生）。
        const $ = globalThis.jQuery;
        if ($) {
            state.$list = $(list).on('inline-drawer-toggle', state.onDrawerToggle);
        } else {
            list.addEventListener('inline-drawer-toggle', state.onDrawerToggle);
        }
        this.applyAll();
    },

    watchForList() {
        if (this._state?.waitObserver) return;
        const target = document.getElementById('WorldInfo') || document.body;
        const observer = new MutationObserver(() => {
            if (!document.getElementById('world_popup_entries_list')) return;
            observer.disconnect();
            if (this._state?.waitObserver === observer) this._state = null;
            if (this.isEnabled()) this.mount();
        });
        observer.observe(target, { childList: true, subtree: true });
        this._state = { waitObserver: observer };
    },

    unmount() {
        const state = this._state;
        if (!state) return;
        this.closePanel();
        this._state = null;
        state.waitObserver?.disconnect();
        state.observer?.disconnect();
        state.$list?.off?.('inline-drawer-toggle', state.onDrawerToggle);
        if (state.onDrawerToggle) {
            state.list?.removeEventListener?.('inline-drawer-toggle', state.onDrawerToggle);
        }
        clearTimeout(state.timer);
        this.closePanel();
        document.querySelectorAll('.stmd-wi-fold-reveal').forEach((el) => el.remove());
        const list = document.getElementById('world_popup_entries_list');
        list?.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((el) => el.classList.remove(HIDDEN_CLASS));
        list?.querySelectorAll('.world_entry').forEach((entry) => {
            delete entry.dataset[ENTRY_FLAG];
        });
        document.querySelectorAll(`.${PANEL_CLASS}`).forEach((panel) => panel.remove());
    },

    refreshSummary() {
        const enabled = this.isEnabled();
        document.querySelectorAll(`.${ROW_CLASS}`).forEach((row) => {
            row.hidden = !enabled;
            const count = this.selectedCount();
            const slot = row.querySelector('.stmd-wi-fold-count');
            if (slot) slot.textContent = count ? t('worldInfoFold.selected', { count }) : '';
        });
        if (!enabled) this.closePanel();
    },

    selectedCount() {
        return ITEMS.filter((item) => Boolean(getDisplaySettings().wiFoldBlocks[item.id])).length;
    },

    applyAll() {
        const state = this._state;
        if (!state || !this.isEnabled()) return;
        const list = document.getElementById('world_popup_entries_list');
        if (!list) return;
        state.suppressUntil = Date.now() + 160;
        list.querySelectorAll('.world_entry').forEach((entry) => this.applyEntry(entry));
    },

    applyEntry(entry) {
        if (!(entry instanceof HTMLElement)) return;
        const settings = getDisplaySettings().wiFoldBlocks;
        entry.querySelectorAll(`.${HIDDEN_CLASS}`).forEach((el) => el.classList.remove(HIDDEN_CLASS));
        const blocks = [];
        for (const item of ITEMS) {
            if (!settings[item.id]) continue;
            for (const el of item.find(entry)) {
                if (el instanceof HTMLElement && !blocks.includes(el)) blocks.push(el);
            }
        }

        const content = entry.querySelector('.inline-drawer-content');
        let bar = entry.querySelector('.stmd-wi-fold-reveal');
        if (!content || !blocks.length) {
            bar?.remove();
            return;
        }

        const revealed = entry.dataset[ENTRY_FLAG] === '1';
        for (const block of blocks) {
            if (!revealed) block.classList.add(HIDDEN_CLASS);
        }

        if (!bar) {
            bar = document.createElement('div');
            bar.className = 'stmd-wi-fold-reveal';
            content.append(bar);
        }
        bar.dataset.count = String(blocks.length);
        const foldLabel = (next) => t('worldInfo.foldBar', {
            count: blocks.length,
            action: t(next ? 'common.collapse' : 'common.show'),
        });
        bar.innerHTML = `<span class="stmd-wi-fold-reveal-icon">${revealed ? '▾' : '▸'}</span><span>${foldLabel(revealed)}</span>`;
        if (!bar.dataset.bound) {
            bar.dataset.bound = '1';
            bar.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                const next = entry.dataset[ENTRY_FLAG] !== '1';
                entry.dataset[ENTRY_FLAG] = next ? '1' : '0';
                const state = this._state;
                if (state) state.suppressUntil = Date.now() + 160;
                for (const block of blocks) block.classList.toggle(HIDDEN_CLASS, !next);
                bar.innerHTML = `<span class="stmd-wi-fold-reveal-icon">${next ? '▾' : '▸'}</span><span>${foldLabel(next)}</span>`;
            });
        }
    },

    // ── 工具菜单里的「折叠显示…」面板 ─────────────────────

    openPanel(anchor, anchorRect = null) {
        if (!this.isEnabled()) return;
        if (!this._state) this.mount();
        if (!this._state) return;
        this.closePanel();
        const popup = document.getElementById('world_popup');
        if (!popup) return;
        const host = document.getElementById('WorldInfo') || popup;

        const panel = document.createElement('div');
        panel.className = PANEL_CLASS;
        panel.classList.toggle('stmd-wi-light', isLightTheme());
        panel.innerHTML = `
            <div class="stmd-wi-fold-panel-head">
                <span>${t('worldInfoFold.panelTitle')}</span>
                <span class="stmd-wi-fold-panel-close" data-fold-close="1">×</span>
            </div>
            <div class="stmd-wi-fold-panel-note">${t('worldInfoFold.panelNote')}</div>
            <div class="stmd-wi-fold-panel-list">
                ${GROUPS.map((group) => `
                    <div class="stmd-wi-fold-group">
                        <div class="stmd-wi-fold-group-title">${t(group)}</div>
                        ${ITEMS.filter((item) => item.group === group).map((item) => `
                            <label class="stmd-wi-fold-check">
                                <input type="checkbox" data-fold-id="${item.id}" ${getDisplaySettings().wiFoldBlocks[item.id] ? 'checked' : ''}>
                                <span>${escapeHtml(t(item.label))}</span>
                            </label>`).join('')}
                    </div>`).join('')}
            </div>
            <div class="stmd-wi-fold-panel-foot">
                <button type="button" class="menu_button" data-fold-action="recommended">${t('worldInfoFold.recommended')}</button>
                <button type="button" class="menu_button" data-fold-action="none">${t('worldInfoFold.clearAll')}</button>
                <button type="button" class="menu_button" data-fold-action="close">${t('common.close')}</button>
            </div>`;
        host.append(panel);
        this._state.panel = panel;
        this.positionAt(panel, anchor, anchorRect);

        panel.addEventListener('change', (event) => {
            const input = /** @type {Element} */ (event.target).closest('[data-fold-id]');
            if (!input) return;
            getDisplaySettings().wiFoldBlocks[input.dataset.foldId] = Boolean(input.checked);
            saveSettings();
            this.refreshSummary();
            this.applyAll();
        });

        panel.addEventListener('click', (event) => {
            if (/** @type {Element} */ (event.target).closest('[data-fold-close]') || /** @type {Element} */ (event.target).closest('[data-fold-action="close"]')) {
                this.closePanel();
                return;
            }
            const action = /** @type {Element} */ (event.target).closest('[data-fold-action]')?.dataset.foldAction;
            if (!action) return;
            if (action === 'recommended') {
                Object.assign(getDisplaySettings().wiFoldBlocks, RECOMMENDED);
            } else if (action === 'none') {
                for (const item of ITEMS) getDisplaySettings().wiFoldBlocks[item.id] = false;
            }
            saveSettings();
            panel.querySelectorAll('[data-fold-id]').forEach((input) => {
                input.checked = Boolean(getDisplaySettings().wiFoldBlocks[input.dataset.foldId]);
            });
            this.refreshSummary();
            this.applyAll();
        });

        const state = this._state;
        state.onDoc = (event) => {
            if (!this._state?.panel) return;
            if (event.target.closest(`.${PANEL_CLASS}`) || event.target.closest(`.${ROW_CLASS}`)) return;
            this.closePanel();
        };
        state.onKey = (event) => {
            if (event.key === 'Escape') this.closePanel();
        };
        document.addEventListener('pointerdown', state.onDoc, true);
        document.addEventListener('keydown', state.onKey);
        this.positionAt(panel, anchor, anchorRect);
    },

    closePanel() {
        const state = this._state;
        if (!state?.panel) {
            document.querySelectorAll(`.${PANEL_CLASS}`).forEach((panel) => panel.remove());
            return;
        }
        state.panel.remove();
        state.panel = null;
        document.removeEventListener('pointerdown', state.onDoc, true);
        document.removeEventListener('keydown', state.onKey);
    },

    positionAt(panel, anchor, anchorRect = null) {
        const rect = anchorRect || anchor?.getBoundingClientRect?.();
        if (!rect) return;
        const width = panel.offsetWidth || 340;
        const height = panel.offsetHeight || 0;
        let left = Math.min(rect.right - width, window.innerWidth - width - 8);
        if (left < 8) left = 8;
        let top = rect.bottom + 6;
        if (height && top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8);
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
};


