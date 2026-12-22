/**
 * 显示优化 · 预设安全（纯前端）
 *
 * 参考酒馆助手的三个预设脚本，但只保留行为本身：
 *   1. 保存提示词条目时，把整个预设也写回磁盘（酒馆原生弹窗保存只改了内存 / 提示词列表，
 *      切预设会丢；上游 issue #1616 说的就是这个坑）；
 *   2. 预设防误触锁定：锁住预设参数 / 上下文 / 其它输入，只放过流式传输、展示思考、提示词条目；
 *   3. 预设内置正则：沿用酒馆 1.20.1 原生的预设脚本存储和允许名单，切到带正则的预设时自动放行。
 *
 * 不学酒馆助手 v2 的地方：
 *   - 不靠远程 CDN 的 290KB 注入脚本；
 *   - 不劫持 Object.values；需要「预设先于全局」时只重排 SCRIPT_TYPES 的键顺序；
 *   - 不解锁时把所有字段强制恢复成可用（会破坏原生 disabled 状态），而是只恢复自己锁过的。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import {
    allowPresetScripts,
    getCurrentPresetAPI,
    getCurrentPresetName,
    isPresetScriptsAllowed,
    SCRIPT_TYPES,
} from '../../../../../scripts/extensions/regex/engine.js';
import { debug } from './util.js';
import { confirmTavernHelperConflict } from './shared/tavern-helper.js';
import { t } from './shared/messages.js';

const FEATURE_IDS = ['presetSaveWithEntry', 'presetLock', 'presetRegex'];
const FEATURE_TITLES = {
    get presetSaveWithEntry() { return t('presetSafety.featureSaveWithEntry'); },
    get presetLock() { return t('presetSafety.featureLock'); },
    get presetRegex() { return t('presetSafety.featureRegex'); },
};
const DEFAULTS = Object.fromEntries(FEATURE_IDS.map((id) => [id, false]));
const SAVE_BUTTON = 'completion_prompt_manager_popup_entry_form_save';
const LOCK_BUTTON_ID = 'stmd_preset_lock_btn';
const LOCK_SELECTOR = '#openai_settings input, #openai_settings select, #openai_settings textarea';
const NEVER_LOCK_IDS = new Set(['stream_toggle', 'openai_show_thoughts']);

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
        debug('[显示优化] 预设安全设置保存失败', error);
    }
}

export const PresetSafety = {
    name: 'preset_safety',

    _originalRegexOrder: null,
    _lockMap: new Map(),
    _lockObserver: null,
    _lockButton: null,
    _lockButtonClick: null,
    _saveClick: null,
    _presetChanged: null,

    init() {
        getDisplaySettings();
        globalThis.__stmdPresetSafety = this;
        if (!this._originalRegexOrder) this._originalRegexOrder = Object.keys(SCRIPT_TYPES);
        if (!this._saveClick) {
            this._saveClick = (event) => this.handleDocumentClick(event);
            document.addEventListener('click', this._saveClick);
        }
        if (!this._presetChanged) {
            const eventSource = script.eventSource;
            const eventName = script.event_types?.OAI_PRESET_CHANGED_AFTER || 'oai_preset_changed_after';
            if (eventSource?.on) {
                this._presetChanged = () => {
                    this.applyRegex();
                    // 切预设后界面会重画，等这一轮 DOM 更新完再套锁；MutationObserver 也会兜底。
                    setTimeout(() => this.applyLock(), 0);
                };
                eventSource.on(eventName, this._presetChanged);
            }
        }
        this.applyRegex();
        this.applyLock();
    },

    isEnabled(key) {
        return Boolean(getDisplaySettings()[key]);
    },

    setEnabled(key, enabled) {
        if (!FEATURE_IDS.includes(key)) return;
        if (enabled && !confirmTavernHelperConflict(FEATURE_TITLES[key])) return;
        getDisplaySettings()[key] = Boolean(enabled);
        saveSettings();
        if (key === 'presetLock') this.applyLock();
        if (key === 'presetRegex') this.applyRegex();
    },

    async refreshFeatureBadge(id) {
        // 「测试中」是一个懒加载 chunk；点预设锁按钮时可能还没加载过。加载后更新对应状态即可。
        try {
            const { BetaModule, BETA_FEATURES } = await import('./Beta.js');
            const feature = BETA_FEATURES.find((item) => item.id === id);
            if (!feature) return;
            const current = BetaModule.stateOf(id);
            BetaModule.setState(feature, current.state === 'ready'
                ? current
                : { state: 'ready', detail: t('presetSafety.frontendOnly') });
        } catch (error) {
            debug('[显示优化] 更新测试中状态失败', error);
        }
    },

    // ── 1. 保存提示词条目时，把整个预设也写回磁盘 ─────────────────────────

    handleDocumentClick(event) {
        if (!this.isEnabled('presetSaveWithEntry')) return;
        const target = event.target instanceof Element ? event.target.closest(`#${SAVE_BUTTON}`) : null;
        if (!target) return;
        // PromptManager 的保存监听器挂在按钮本身上，事件冒到这里时提示词已经更新、弹窗已关。
        // 再用 setTimeout 让其它同时绑的监听器（例如酒馆自带的保存逻辑）先收尾，再触发原生
        // 「更新当前预设」：它会调用 saveOpenAIPreset，把刚刚的修改一起写回预设文件。
        setTimeout(() => {
            if (!this.isEnabled('presetSaveWithEntry')) return;
            const button = document.getElementById('update_oai_preset');
            if (!button) {
                debug('[显示优化] 找不到「更新当前预设」按钮，无法同步保存预设');
                return;
            }
            button.click();
        }, 0);
    },

    // ── 2. 预设防误触锁定 ────────────────────────────────────────────────

    shouldLock(el) {
        if (!el || NEVER_LOCK_IDS.has(el.id)) return false;
        if (el.closest('#completion_prompt_manager, #completion_prompt_manager_popup')) return false;
        if (el.closest(`#${LOCK_BUTTON_ID}`)) return false;
        return true;
    },

    applyLock() {
        this.ensureLockButton();
        const on = this.isEnabled('presetLock');
        if (!on) {
            this._lockObserver?.disconnect();
            this._lockObserver = null;
            this.unlockFields();
            this.syncLockButton();
            return;
        }
        const container = document.getElementById('openai_settings');
        if (!container) return;
        if (!this._lockObserver) {
            this._lockObserver = new MutationObserver(() => {
                if (this.isEnabled('presetLock')) this.lockFields();
            });
            this._lockObserver.observe(container, { childList: true, subtree: true });
        }
        this.lockFields();
        this.syncLockButton();
    },

    lockFields() {
        for (const el of document.querySelectorAll(LOCK_SELECTOR)) {
            if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) continue;
            if (!this.shouldLock(el) || this._lockMap.has(el)) continue;
            // 只记录「本来可用」的：不要解锁时把酒馆自己禁用的字段强行打开。
            if (!el.disabled) {
                this._lockMap.set(el, true);
                el.disabled = true;
            }
        }
    },

    unlockFields() {
        for (const el of this._lockMap.keys()) {
            if (el.isConnected) el.disabled = false;
        }
        this._lockMap.clear();
    },

    ensureLockButton() {
        const host = document.getElementById('import_oai_preset')?.parentElement;
        if (!host) return;
        let button = document.getElementById(LOCK_BUTTON_ID);
        if (!button) {
            button = document.createElement('div');
            button.id = LOCK_BUTTON_ID;
            button.className = 'margin0 menu_button menu_button_icon interactable';
            button.tabIndex = 0;
            button.setAttribute('role', 'button');
            this._lockButtonClick = () => {
                const next = !this.isEnabled('presetLock');
                this.setEnabled('presetLock', next);
                this.refreshFeatureBadge('presetLock');
            };
            button.addEventListener('click', this._lockButtonClick);
            button.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                this._lockButtonClick();
            });
        }
        if (button.parentElement !== host) host.prepend(button);
        this._lockButton = button;
        this.syncLockButton();
    },

    syncLockButton() {
        const button = this._lockButton;
        if (!button) return;
        const on = this.isEnabled('presetLock');
        button.innerHTML = on
            ? '<i class="fa-fw fa-solid fa-lock"></i>'
            : '<i class="fa-fw fa-solid fa-unlock"></i>';
        button.title = on ? t('presetSafety.lockButtonOn') : t('presetSafety.lockButtonOff');
        button.setAttribute('aria-pressed', String(on));
        button.style.color = on ? 'var(--active)' : '';
    },

    // ── 3. 预设内置正则（酒馆 1.20.1 原生支持）────────────────────────────

    setRegexOrder(order) {
        const current = Object.keys(SCRIPT_TYPES);
        if (current.join('|') === order.join('|')) return;
        const values = Object.fromEntries(current.map((key) => [key, SCRIPT_TYPES[key]]));
        for (const key of current) delete SCRIPT_TYPES[key];
        for (const key of order) {
            if (key in values) SCRIPT_TYPES[key] = values[key];
        }
    },

    applyRegex() {
        const original = this._originalRegexOrder || ['GLOBAL', 'PRESET', 'SCOPED'];
        if (!this.isEnabled('presetRegex')) {
            this.setRegexOrder(original);
            return;
        }
        // 酒馆助手「预设内置正则」默认让预设正则先于全局执行；保留这个既有结果，
        // 但不采用它劫持 Object.values 的做法，只调 SCRIPT_TYPES 的属性顺序。
        this.setRegexOrder(['PRESET', ...original.filter((key) => key !== 'PRESET')]);

        try {
            const ctx = globalThis.SillyTavern?.getContext?.();
            const regexes = ctx?.chatCompletionSettings?.extensions?.regex_scripts;
            if (!Array.isArray(regexes) || regexes.length === 0) return;
            const api = typeof getCurrentPresetAPI === 'function' ? getCurrentPresetAPI() : 'openai';
            const name = ctx?.chatCompletionSettings?.preset_settings_openai
                || (typeof getCurrentPresetName === 'function' ? getCurrentPresetName() : '');
            if (!api || !name) return;
            if (typeof isPresetScriptsAllowed === 'function' && isPresetScriptsAllowed(api, name)) return;
            if (typeof allowPresetScripts === 'function') allowPresetScripts(api, name);
            // 和原生「允许使用预设正则」开关一样：放行后重画当前聊天，让预设正则立即生效。
            ctx?.reloadCurrentChat?.();
        } catch (error) {
            debug('[显示优化] 预设正则自动放行失败', error);
        }
    },

    // ── 调试 / 测试出口 ──────────────────────────────────────────────────

    /** 只读快照：不用于业务，方便自测和排查。 */
    debugInfo() {
        return {
            settings: { ...getDisplaySettings() },
            regexOrder: Object.keys(SCRIPT_TYPES),
            lockedCount: this._lockMap.size,
            lockButton: Boolean(document.getElementById(LOCK_BUTTON_ID)),
        };
    },
};
