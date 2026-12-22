/**
 * 显示优化 · 正则开关批量生效（纯前端）
 *
 * 酒馆的 saveRegexScript 每拨一次开关都会 await loadRegexScripts() + reloadCurrentChat()：
 * 重建整份正则列表、重新格式化整楼。连续拨 5 个开关 = 整楼重渲染 5 遍，长聊天很卡。
 *
 * 这里在捕获阶段拦下 .disable_regex 的 input（以及旁边的开关图标点击）：
 *   - 先把 script.disabled 立刻写进内存（不落盘、不 reload），这样拖动/编辑等任何会
 *     loadRegexScripts() 重画列表的操作都读到新状态，不会把刚才关掉的条目画回开启；
 *   - 等正则面板 / 扩展设置面板关掉后，统一按类型 saveScriptsByType，并只 reloadCurrentChat() 一次。
 * 开关是 [misc_beautify.display] regexBatch（默认开）；成功后是否 toast 由 batchNotify 控。
 * 不碰酒馆源码，不碰正则数据格式。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import {
    allowPresetScripts,
    allowScopedScripts,
    getCurrentPresetAPI,
    getCurrentPresetName,
    getScriptsByType,
    saveScriptsByType,
    SCRIPT_TYPES,
} from '../../../../../scripts/extensions/regex/engine.js';
import { t } from './shared/messages.js';
import { debug } from './util.js';

const DEFAULTS = { regexBatch: true, batchNotify: true };
const LISTS = [
    { selector: '#saved_regex_scripts', type: SCRIPT_TYPES.GLOBAL },
    { selector: '#saved_preset_scripts', type: SCRIPT_TYPES.PRESET },
    { selector: '#saved_scoped_scripts', type: SCRIPT_TYPES.SCOPED },
];

/** key = `${type}:${id}` -> { type, id, disabled }：用户最后停留的状态。 */
const pending = new Map();
let installed = false;
let applying = false;
let checkTimer = 0;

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
        debug('[显示优化] 正则批量生效设置保存失败', error);
    }
}

function isPanelOpen() {
    // dropdown.html 是 .regex_settings > .inline-drawer > .inline-drawer-content。
    // 只看正则自己的折叠状态还不够：外层「扩展程序」抽屉关了，内容其实也看不见。
    const content = document.querySelector('#regex_container .regex_settings .inline-drawer-content');
    if (!content || content.getClientRects().length === 0) return false;
    const outer = document.querySelector('#extensions_settings');
    if (outer && outer.getClientRects().length === 0) return false;
    return true;
}

function findScript(type, id) {
    try {
        return getScriptsByType(type).find((item) => item && String(item.id) === String(id)) || null;
    } catch {
        return null;
    }
}

function inputTarget(target) {
    if (!(target instanceof Element)) return null;
    const input = target.closest('input.disable_regex');
    if (!input) return null;
    const row = input.closest('.regex-script-label');
    const list = input.closest('#saved_regex_scripts, #saved_preset_scripts, #saved_scoped_scripts');
    if (!row || !list) return null;
    const def = LISTS.find((item) => list.matches(item.selector));
    if (!def) return null;
    return { input, id: row.id, type: def.type };
}

function record(input, type, id, disabled) {
    // 立刻写进内存里的脚本对象：拖动/编辑/新增/删除等任何会 loadRegexScripts() 的操作，
    // 都会按 script.disabled 重画开关。若等关面板才写回，这些重画会把刚关掉的条目画回开启。
    // 落盘（saveScriptsByType）和 reloadCurrentChat 仍然推迟到关面板时统一做。
    const object = findScript(type, id);
    if (object) object.disabled = Boolean(disabled);
    pending.set(`${type}:${id}`, { type, id, disabled: Boolean(disabled) });
    scheduleCheck();
}

function scheduleCheck() {
    if (checkTimer) return;
    checkTimer = setTimeout(() => {
        checkTimer = 0;
        if (!pending.size) return;
        // 面板还开着就继续等；等它（或外层扩展抽屉）关掉再统一应用。
        if (isPanelOpen() || document.hidden) {
            scheduleCheck();
            return;
        }
        void applyPending();
    }, 300);
}

/**
 * 捕获阶段：用户点复选框 → 默认的 checked 已经变了 → input 事件。
 * 拦截后酒馆绑在元素上的 input 处理不会跑（不会逐条 loadRegexScripts + reloadCurrentChat）。
 */
function onInput(event) {
    if (!installed || getSettings().regexBatch === false) return;
    const info = inputTarget(event.target);
    if (!info) return;
    event.stopImmediatePropagation();
    record(info.input, info.type, info.id, info.input.checked);
}

/** 点的是 .regex-toggle-on / .regex-toggle-off 图标：酒馆原来会设 checked 再 trigger('input')。 */
function onClick(event) {
    if (!installed || getSettings().regexBatch === false) return;
    const toggle = event.target instanceof Element ? event.target.closest('.regex-toggle-on, .regex-toggle-off') : null;
    if (!toggle) return;
    const label = toggle.closest('label');
    const input = label?.querySelector('input.disable_regex');
    const info = input ? inputTarget(input) : null;
    if (!input || !info) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const wantDisabled = toggle.classList.contains('regex-toggle-on');
    if (input.checked !== wantDisabled) input.checked = wantDisabled;
    record(input, info.type, info.id, wantDisabled);
}

async function applyPending() {
    if (applying || !pending.size) return;
    applying = true;
    const items = [...pending.values()];
    pending.clear();
    const touched = new Set();
    let changed = 0;
    try {
        for (const item of items) {
            const object = findScript(item.type, item.id);
            if (!object) continue;
            // RegexGroups 给 disabled 装了 getter/setter：直接写字段就会写进它的「真实开关」，
            // 不会被组开关的只读结果骗到（不能先读 disabled 判断有没有变化）。
            object.disabled = item.disabled;
            touched.add(item.type);
            changed += 1;
        }
        if (!changed) return;

        for (const type of touched) {
            await saveScriptsByType(getScriptsByType(type), type);
        }
        if (touched.has(SCRIPT_TYPES.SCOPED)) {
            const ctx = window.SillyTavern?.getContext?.();
            allowScopedScripts(ctx?.characters?.[ctx?.characterId]);
        }
        if (touched.has(SCRIPT_TYPES.PRESET)) {
            allowPresetScripts(getCurrentPresetAPI(), getCurrentPresetName());
        }
        saveSettings();

        const currentChatId = script.getCurrentChatId?.() || window.SillyTavern?.getContext?.()?.getCurrentChatId?.();
        if (currentChatId) {
            await script.reloadCurrentChat?.();
        }
        if (getSettings().batchNotify !== false) {
            try {
                window.toastr?.success(t('regexBatch.applied', { count: changed }));
            } catch { /* toastr 不在就安静 */ }
        }
    } catch (error) {
        debug('[显示优化] 正则批量生效失败', error);
    } finally {
        applying = false;
        if (pending.size) scheduleCheck();
    }
}

export const RegexBatch = {
    name: 'regex_batch',

    init() {
        if (installed) return;
        installed = true;
        try { getSettings(); } catch { /* ignore */ }
        globalThis.__stmdRegexBatch = this;
        document.addEventListener('input', onInput, true);
        document.addEventListener('click', onClick, true);
    },

    isEnabled() {
        return getSettings().regexBatch !== false;
    },

    setEnabled(enabled) {
        const on = Boolean(enabled);
        getSettings().regexBatch = on;
        saveSettings();
        if (!on && pending.size) void applyPending();
    },

    isNotifyEnabled() {
        return getSettings().batchNotify !== false;
    },

    setNotifyEnabled(enabled) {
        getSettings().batchNotify = Boolean(enabled);
        saveSettings();
    },

    /** 仅供调试/验收：立即把挂起改动应用掉（不等面板关闭）。 */
    flush() {
        return applyPending();
    },

    debugState() {
        return { installed, pending: pending.size, applying, panelOpen: isPanelOpen() };
    },
};

export default RegexBatch;
