/**
 * 单元测试用的「酒馆桩」。
 *
 * 扩展里的模块会 `import { ... } from '../../../../../script.js'`——那是在酒馆里运行时
 * 才存在的路径，在仓库里跑 `node test/run.mjs` 会解析成仓库外（`D:\script.js`）而报错。
 * test/loader.mjs 会把这类「指向酒馆本体」的 import 全部指到这里，导出空洞实现，
 * 让纯逻辑用例（切段 / 正则 / 版本比较 / 状态分类）可以直接跑。
 */
const noop = () => {};
const emptyStore = new Proxy({}, { get: () => undefined, set: () => true });

export const eventSource = {
    on: noop, once: noop, off: noop, removeListener: noop, emit: noop,
};
export const event_types = {
    APP_READY: 'app_ready', CHAT_CHANGED: 'chat_id_changed',
    MESSAGE_SENT: 'message_sent', MESSAGE_RECEIVED: 'message_received',
    GENERATION_STARTED: 'generation_started', GENERATION_ENDED: 'generation_ended',
};

export const power_user = emptyStore;
export const extension_settings = emptyStore;
export const characters = [];
export const chat = [];
export const chat_metadata = emptyStore;

export const saveSettingsDebounced = noop;
export const saveSettings = noop;
export const redisplayChat = noop;
export const loadWorldInfo = async () => ({});
export const saveWorldInfo = noop;
export const createWorldInfoEntry = () => ({});
export const getRequestHeaders = () => ({});
export const callPopup = async () => null;
export const getCharacters = async () => {};
export const openCharacterChat = async () => {};
export const Generate = async () => {};

export default {
    eventSource, event_types, power_user, extension_settings, characters, chat, chat_metadata,
    saveSettingsDebounced, saveSettings, redisplayChat, loadWorldInfo, saveWorldInfo,
    createWorldInfoEntry, getRequestHeaders, callPopup, getCharacters, openCharacterChat, Generate,
};
