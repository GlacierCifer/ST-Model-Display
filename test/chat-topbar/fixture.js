/**
 * ChatTopBar 离线夹具入口（browser 侧，由 esbuild 打包）。
 *
 * 真实导入 modules/ChatTopBar.js（以及它依赖的 shared/messages.js）；酒馆本体 import 已在
 * test/chat-topbar-harness.mjs 的 esbuild 插件里被指到 stub-tavern.js。
 *
 * 这里只做「装文案 + 暴露模块 + 装一个可控的假酒馆上下文」，不自动 init：
 * 断言全在 test/chat-topbar-harness.mjs，由它决定何时初始化、何时模拟事件。
 */
import * as ChatTopBarModule from '../../modules/ChatTopBar.js';
import { installLocaleMessages } from '../../modules/shared/messages.js';
import * as tavern from './stub-tavern.js';

const messages = globalThis.__STMD_TEST_MESSAGES__ || { zh: {}, en: {} };
installLocaleMessages('zh', messages.zh || {});
installLocaleMessages('en', messages.en || {});

// 源码模式下 extensionRoot() 用 import.meta.url；IIFE 打包后拿不到，给个占位（夹具不加载运行时语言包）。
globalThis.__STMD_EXT_ROOT__ = 'file:///stmd-chat-topbar-fixture/';
globalThis.__STMD_VERSION__ = '0.0.0-test';

globalThis.__tavern = {
    eventSource: tavern.eventSource,
    event_types: tavern.event_types,
    extension_settings: tavern.extension_settings,
    calls: [],
    emitErrors: [],
    fetchCalls: [],
    saveCount: 0,
};

globalThis.__ctbModule = ChatTopBarModule;
globalThis.__ChatTopBar = ChatTopBarModule.ChatTopBar;

// 假酒馆上下文：由夹具驱动按场景改字段。事件源/事件名与 stub 共用，模块无论从哪边拿都一致。
globalThis.__makeContext = (overrides = {}) => {
    const ctx = {
        characters: [
            { name: '阿明', avatar: 'aming.png' },
            { name: '小美', avatar: 'xiaomei.png' },
        ],
        characterId: 0,
        groupId: null,
        groups: [],
        chatId: 'chat-b',
        chat: [],
        eventSource: tavern.eventSource,
        eventTypes: tavern.event_types,
        extensionSettings: tavern.extension_settings,
        getCurrentLocale: () => 'zh-CN',
        getRequestHeaders: tavern.getRequestHeaders,
        openCharacterChat: async (...args) => {
            globalThis.__tavern.calls.push({ fn: 'ctx.openCharacterChat', args });
        },
        openGroupChat: async (...args) => {
            globalThis.__tavern.calls.push({ fn: 'ctx.openGroupChat', args });
        },
        selectCharacterById: async (...args) => {
            globalThis.__tavern.calls.push({ fn: 'ctx.selectCharacterById', args });
        },
        ...overrides,
    };
    globalThis.SillyTavern = {
        ...(globalThis.SillyTavern || {}),
        getContext: () => ctx,
    };
    return ctx;
};

// 可控 fetch：模块拉聊天列表用 POST /api/characters/chats；其余地址一律 404。
// 夹具通过 globalThis.__mockFetch 改返回数据。
globalThis.__mockFetch = {
    characterChats: [
        { file_name: 'chat-b.jsonl', last_mes: 300, chat_items: 5 },
        { file_name: 'chat-a.jsonl', last_mes: 100, chat_items: 2 },
    ],
    groups: null,
    fail: false,
};

const realFetch = globalThis.fetch?.bind(globalThis);
globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    globalThis.__tavern.fetchCalls.push({ url: href, method: init.method || 'GET', body: init.body ?? null });
    if (globalThis.__mockFetch.fail) throw new Error('fixture fetch failure');
    if (href.includes('/api/characters/chats')) {
        return new Response(JSON.stringify(globalThis.__mockFetch.characterChats), {
            status: 200, headers: { 'Content-Type': 'application/json' },
        });
    }
    if (realFetch) return realFetch(url, init);
    return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
};

globalThis.__fixtureReady = true;
