/**
 * 显示优化 · 世界书编辑批量保存（纯前端）
 *
 * 酒馆的 saveWorldInfo() 立即更新 worldInfoCache（所以生成/UI 读到的是最新的），
 * 但磁盘保存是 saveWorldDebounced：停手 1 秒后把 **整本世界书** POST 到 /api/worldinfo/edit，
 * 再 emit WORLDINFO_UPDATED。世界书很大或上了酒馆助手时会卡。
 *
 * 做法：不拦酒馆改数据的 input 处理（内存缓存照常更新），只在它停 1 秒后走到 fetch 时，
 * 把 /api/worldinfo/edit 的请求先挂起（仍然只保留每本书的最新请求），等离开条目编辑区
 * （或切换世界书、收起面板、页面隐藏）时再发出去一次。
 * 立即保存（saveWorldInfo(..., true)，重命名/导入/我们自己的模块）不拦：fetch 调用栈里
 * 有 saveWorldInfo 就直接放行，避免把 await 它的操作卡住。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, world_names } from '../../../../../scripts/world-info.js';
import { t } from './shared/messages.js';
import { debug } from './util.js';

const DEFAULTS = { wiBatchSave: true };
const ENTRY_LIST_SELECTOR = '#world_popup_entries_list';
const entriesList = () => document.querySelector(ENTRY_LIST_SELECTOR);
let installed = false;
let originalFetch = null;
/** name -> { input, init, resolve, reject }：被挂起的那一次 /api/worldinfo/edit。 */
const pending = new Map();
let armed = false;
let dirtyName = null;
let checkTimer = 0;
let flushing = null;
let switchingBook = false;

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
        debug('[显示优化] 世界书批量保存设置失败', error);
    }
}

function isEnabled() {
    return getSettings().wiBatchSave !== false;
}

function currentEditorName() {
    try {
        const select = document.getElementById('world_editor_select');
        const index = Number(select?.value);
        if (Number.isInteger(index) && index >= 0) return world_names?.[index] ?? null;
    } catch { /* ignore */ }
    return null;
}

function isWorldInfoEdit(input) {
    try {
        const url = typeof input === 'string' ? input : input?.url;
        if (!url) return false;
        return new URL(url, location.href).pathname === '/api/worldinfo/edit';
    } catch {
        return false;
    }
}

function scheduleCheck() {
    if (checkTimer) return;
    checkTimer = setTimeout(() => {
        checkTimer = 0;
        if (!armed && !pending.size) return;
        const active = document.activeElement;
        const list = entriesList();
        const editor = document.getElementById('WorldInfo');
        // 还在条目编辑区里打字就继续等；焦点离开条目区、面板收起，就统一补存。
        const editorHidden = editor && editor.getClientRects().length === 0;
        const focusLeftList = !list || !active?.closest?.(ENTRY_LIST_SELECTOR);
        if (editorHidden || focusLeftList) {
            void flushNow();
            return;
        }
        scheduleCheck();
    }, 300);
}

/** 只认用户真实输入；酒馆渲染条目时 .trigger('input', {noSave:true}) 不算。 */
function onEditEvent(event) {
    if (!installed || !isEnabled() || !event.isTrusted) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest(ENTRY_LIST_SELECTOR)) return;
    armed = true;
    const name = currentEditorName();
    if (name) dirtyName = name;
    scheduleCheck();
}

/**
 * 换世界书时先把手头这本补存掉，再让酒馆去 displayWorldEntries(新书)。
 * 否则新书第一次 input 会把同一个 saveWorldDebounced 计时器重置到新书，旧书就丢了。
 */
function onChangeCapture(event) {
    if (!installed || !isEnabled()) return;
    const target = event.target;
    if (target?.id === 'world_editor_select' && armed && !switchingBook) {
        event.preventDefault();
        event.stopImmediatePropagation();
        switchingBook = true;
        void (async () => {
            try {
                await flushNow();
            } finally {
                switchingBook = false;
                target.dispatchEvent(new Event('change', { bubbles: true }));
            }
        })();
        return;
    }
    onEditEvent(event);
}

/**
 * 被挂起的请求不立即发。原先那个 _save 的 await 会一直等着；我们返回的 promise
 * 在 flush 时用真正的 fetch 结果 resolve，它才会继续 emit WORLDINFO_UPDATED。
 */
function deferWorldInfoEdit(input, init) {
    let name = '';
    try {
        name = JSON.parse(init?.body || '{}')?.name || '';
    } catch { /* ignore */ }
    if (!name) return originalFetch.call(window, input, init);
    return new Promise((resolve, reject) => {
        // 同一本书上一笔还没发出就被新的一笔替代：旧的 promise 直接丢掉。
        // 后续的 saveWorldInfo 已经把最新的 data 写进 worldInfoCache，flush 时读最新那份。
        pending.set(name, { input, init, resolve, reject });
        scheduleCheck();
    });
}

function wrappedFetch(input, init) {
    if (installed && armed && isEnabled() && isWorldInfoEdit(input)) {
        // 立即保存（saveWorldInfo(..., true)）的同步调用栈里能看见 saveWorldInfo；
        // 防抖保存是在定时器里稍后调用 _save，没有这一帧。调用栈认不准就放行，不能卡死。
        let stack = '';
        try { stack = new Error().stack || ''; } catch { /* ignore */ }
        if (!stack.includes('saveWorldInfo')) {
            return deferWorldInfoEdit(input, init);
        }
    }
    return originalFetch.apply(this, arguments);
}

/**
 * 把挂起的请求发出去；若用户还在防抖期内（fetch 还没被调用），
 * 就用 saveWorldInfo(name, data, true) 立刻保存最新缓存并清掉旧计时器。
 */
async function flushNow() {
    if (flushing) return flushing;
    flushing = (async () => {
        const wasArmed = armed;
        const name = dirtyName;
        armed = false;
        dirtyName = null;
        if (checkTimer) {
            clearTimeout(checkTimer);
            checkTimer = 0;
        }
        const queued = [...pending.entries()];
        pending.clear();
        let didSomething = false;
        let ok = true;

        for (const [, item] of queued) {
            didSomething = true;
            const responsePromise = originalFetch.call(window, item.input, item.init);
            responsePromise.then(item.resolve, item.reject);
            try {
                const response = await responsePromise;
                if (response && response.ok === false) ok = false;
            } catch {
                ok = false;
            }
        }

        // 有改动还在 saveWorldDebounced 的 1s 计时器里（还没走到 fetch）→ 主动提前保存一次。
        if (wasArmed && name && !queued.some(([queuedName]) => queuedName === name)) {
            try {
                const data = await loadWorldInfo(name);
                if (data) {
                    didSomething = true;
                    await saveWorldInfo(name, data, true);
                }
            } catch (error) {
                ok = false;
                debug('[显示优化] 世界书批量保存失败', error);
            }
        }

        if (didSomething && ok && getSettings().batchNotify !== false) {
            try { window.toastr?.success(t('worldInfoBatch.applied')); } catch { /* ignore */ }
        }
        return ok;
    })();
    try {
        return await flushing;
    } finally {
        flushing = null;
        if (armed || pending.size) scheduleCheck();
    }
}

export const WorldInfoBatch = {
    name: 'world_info_batch',

    init() {
        if (installed) return;
        installed = true;
        try { getSettings(); } catch { /* ignore */ }
        originalFetch = window.fetch.bind(window);
        window.fetch = wrappedFetch;
        document.addEventListener('input', onEditEvent, true);
        document.addEventListener('change', onChangeCapture, true);
        document.addEventListener('visibilitychange', () => { if (document.hidden) void flushNow(); });
        window.addEventListener('pagehide', () => { void flushNow(); });
        globalThis.__stmdWorldInfoBatch = this;
    },

    isEnabled,

    setEnabled(enabled) {
        const on = Boolean(enabled);
        getSettings().wiBatchSave = on;
        saveSettings();
        if (!on && (armed || pending.size)) void flushNow();
    },

    /** 仅供调试/验收：立刻把未发出的保存发出去。 */
    flush() {
        return flushNow();
    },

    debugState() {
        return { installed, armed, dirtyName, pending: [...pending.keys()], flushing: Boolean(flushing) };
    },
};

export default WorldInfoBatch;
