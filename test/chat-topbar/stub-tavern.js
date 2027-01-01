/**
 * ChatTopBar 离线夹具用的「酒馆桩」。
 *
 * modules/ChatTopBar.js 会像其它模块一样，从酒馆本体 import（`../../../../../script.js`、
 * `../../../../extensions.js` 等）。这些路径只在装进酒馆后存在；esbuild 打包夹具时会把
 * 它们指到这里。只提供 ChatTopBar 真正会用到的面：事件源、设置对象、上下文转发、保存计数。
 *
 * 夹具入口会把这里的 eventSource / extension_settings 挂到 globalThis.__tavern，
 * 断言在 test/chat-topbar-harness.mjs 里做。
 */

const listeners = new Map();

function addListener(type, fn, once) {
    if (typeof fn !== 'function') return;
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push({ fn, once: Boolean(once) });
}

function removeListener(type, fn) {
    const list = listeners.get(type);
    if (!list) return;
    listeners.set(type, fn ? list.filter((item) => item.fn !== fn) : []);
}

export const eventSource = {
    on(type, fn) { addListener(type, fn, false); },
    once(type, fn) { addListener(type, fn, true); },
    off(type, fn) { removeListener(type, fn); },
    removeListener(type, fn) { removeListener(type, fn); },
    addListener(type, fn) { addListener(type, fn, false); },
    emit(type, ...args) {
        const list = [...(listeners.get(type) || [])];
        for (const item of list) {
            if (item.once) removeListener(type, item.fn);
            try { item.fn(...args); } catch (error) { globalThis.__tavern.emitErrors.push(String(error?.message || error)); }
        }
        return list.length;
    },
    listenerCount(type) { return (listeners.get(type) || []).length; },
};

// 真实事件名对模块内部只是一致的键；用 Proxy 让任何 event_types.XXX 都返回稳定的字符串键，
// 夹具同样通过 event_types.XXX 取值再 emit，所以键名本身不影响语义。
export const event_types = new Proxy({}, {
    get: (target, prop) => (typeof prop === 'string' ? prop : undefined),
});

export const extension_settings = { misc_beautify: {} };

export const power_user = {};
export const characters = [];
export const chat = [];
export const chat_metadata = {};

export function getContext() {
    return globalThis.SillyTavern?.getContext?.();
}

export function getCurrentChatId() {
    return globalThis.SillyTavern?.getContext?.()?.chatId ?? null;
}
export function saveSettingsDebounced() { globalThis.__tavern.saveCount += 1; }
export function saveSettings() { globalThis.__tavern.saveCount += 1; }
export function getRequestHeaders() { return { 'Content-Type': 'application/json', 'X-CSRF-Token': 'stub-csrf' }; }
export function callPopup() { return Promise.resolve(null); }
export function getCharacters() { return Promise.resolve(); }
export function redisplayChat() {}
export function loadWorldInfo() { return Promise.resolve({}); }
export function saveWorldInfo() {}
export function createWorldInfoEntry() { return {}; }
export function Generate() { return Promise.resolve(); }

export function openCharacterChat(...args) {
    globalThis.__tavern.calls.push({ fn: 'openCharacterChat', args });
    return globalThis.SillyTavern?.getContext?.()?.openCharacterChat?.(...args);
}
export function openGroupChat(...args) {
    globalThis.__tavern.calls.push({ fn: 'openGroupChat', args });
    return globalThis.SillyTavern?.getContext?.()?.openGroupChat?.(...args);
}
export function selectCharacterById(...args) {
    globalThis.__tavern.calls.push({ fn: 'selectCharacterById', args });
    return globalThis.SillyTavern?.getContext?.()?.selectCharacterById?.(...args);
}

export const toastr = {
    info() {}, warning() {}, error() {}, success() {},
};

export default {
    eventSource, event_types, extension_settings, power_user, characters, chat, chat_metadata,
    getContext, saveSettingsDebounced, saveSettings, getRequestHeaders, callPopup, getCharacters,
    openCharacterChat, openGroupChat, selectCharacterById, toastr,
};
