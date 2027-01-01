/**
 * 启动诊断包（只读导出，给开发者排查「首页久 / 进聊天慢 / 加速项失效 / 和其它插件冲突」）。
 *
 * 收什么：
 *   - 启动时间线（Boot：遮罩解除、主页、角色/背景/最近聊天接口、长任务）
 *   - 我们各模块的初始化耗时（__stmdBoot.modules）与初始化失败（__stmdBoot.errors）
 *   - 加速项 / 补丁状态（BETA_FEATURES 当前开关、后端 /patches 的逐项状态、/patches/mode 汇总）
 *   - 本地性能事件（PerfLog 的最近长任务 / 慢请求 / 启动耗时）与慢资源（只看到路径与耗时）
 *   - 已安装/启用扩展清单（用于判断和哪些插件同时在场）
 *   - 本扩展加载后收到的 window.error / unhandledrejection / console.error（截断）
 *   - 设备、浏览器、WebView、视口、连接等环境信息
 *
 * 不收什么：
 *   - 聊天正文、聊天标题、角色名、账号、cookie、请求头、API Key；
 *   - 资源 URL 去掉查询串与用户文件目录；设置只收布尔开关（不收分组/预设等用户数据）。
 *
 * 注意：错误和长任务只能从「本扩展加载之后」开始记录；页面更早阶段的报错需要浏览器控制台。
 * 这个模块只读、只下载，不发任何写请求、不改设置。
 */
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';
import { PerfLog } from './PerfLog.js';
import { collectEnvironment } from './ResumeDiag.js';

const SCHEMA = 'stmd-startup-diagnostics';
const SCHEMA_VERSION = 1;
const MAX_ERRORS = 80;
const MAX_SLOW_RESOURCES = 20;
const MAX_PERF_EVENTS = 160;
const MAX_BOOT_ERRORS = 40;
const BOOT_TIMELINE_KEY = 'stmd.boot.timeline';
const BOOT_RUNS_KEY = 'stmd.boot.runs';
const LOCAL_FLAG_KEYS = [
    'stmd.avatar.enabled',
    'stmd.backend.mode',
    'stmd.beta.tab',
    'stmd.daynight.last',
    'stmd.gen.stage.enabled',
    'stmd.genproxy.enabled',
    'stmd.genproxy.healed',
    'stmd.perflog.enabled',
    'stmd.savegzip.enabled',
    'stmd.savesync.holdMs',
    'stmd.settingsPersist.enabled',
];

const state = {
    installed: false,
    errors: [],
};

const nowIso = () => new Date().toISOString();
const round = (value) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 10) / 10 : 0;
};

function getCtx() {
    try {
        return globalThis.SillyTavern?.getContext?.() || null;
    } catch {
        return null;
    }
}

function readStorage(key) {
    try {
        return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function parseJson(text, fallback) {
    if (!text) return fallback;
    try {
        return JSON.parse(text);
    } catch {
        return fallback;
    }
}

/**
 * 把任意错误/日志参数压成有限长度的单行文本。它是导出前的第一道隐私/体积闸门。
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function sanitizeDiagnosticText(value, max = 400) {
    let text = '';
    if (value instanceof Error) text = value.message || String(value);
    else if (typeof value === 'string') text = value;
    else if (value === null || value === undefined) text = '';
    else if (typeof value === 'object') {
        try {
            text = JSON.stringify(value);
        } catch {
            text = String(value);
        }
    } else {
        text = String(value);
    }
    return String(text).replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * 错误消息专用：先压成单行，再把 URL 缩成 pathname、把引号里的内容抹掉。
 * 酒馆和第三方插件的报错有时会把角色名/正文片段放进引号；报错排查主要靠
 * errorName + 报错位置 + 调用栈，不需要这些文本。module specifier 这类短串
 * 会被一起抹掉，但调用栈里仍有文件路径可定位。
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function redactDiagnosticText(value, max = 320) {
    let text = sanitizeDiagnosticText(value, max * 2);
    text = text.replace(/https?:\/\/[^\s"'`<>]+/g, (url) => {
        try { return new URL(url).pathname; } catch { return '[url]'; }
    });
    text = text
        .replace(/`[^`]{1,400}`/g, '`…`')
        .replace(/"[^"]{1,400}"/g, '"…"')
        .replace(/'[^']{1,400}'/g, "'…'")
        .replace(/“[^”]{1,400}”/g, '“…”')
        .replace(/「[^」]{1,400}」/g, '「…」');
    return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

function sanitizeStack(value) {
    const raw = typeof value === 'string' ? value : (value?.stack || '');
    const lines = String(raw)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    // V8 的 stack 第一行通常是 "Error: <带用户内容的原始消息>"；只保留真正的栈帧。
    // Firefox/Safari 帧是 "fn@url:line:col"；V8 是 "at fn (url:line:col)"。
    const frames = lines.filter((line) => /^at\s/.test(line) || /@.+:\d+/.test(line));
    const picked = frames.length ? frames : lines.slice(1);
    return picked
        .slice(0, 6)
        .map((line) => line.replace(/https?:\/\/[^\s)]+/g, (url) => {
            try { return new URL(url).pathname; } catch { return '[url]'; }
        }).replace(/`[^`]{1,400}`/g, '`…`')
            .replace(/"[^"]{1,400}"/g, '"…"')
            .replace(/'[^']{1,400}'/g, "'…'"))
        .join(' | ')
        .slice(0, 900);
}

/** 调用栈脱敏（导出给单测用）：只保留帧，去掉异常消息行、URL 查询串和引号内容。 */
export function sanitizeDiagnosticStack(value) {
    return sanitizeStack(value);
}

function formatConsoleArg(arg) {
    if (arg instanceof Error) return `${arg.name || 'Error'}: ${redactDiagnosticText(arg.message || arg.name || '', 260)}`;
    if (typeof arg === 'string') return redactDiagnosticText(arg, 260);
    if (arg === null) return 'null';
    if (typeof arg === 'object') return `[${arg.constructor?.name || 'object'}]`;
    return redactDiagnosticText(String(arg), 80);
}

/**
 * 资源名 → 可安全展示的标签：
 *   - 接口只保留 pathname（去掉查询串与可能的文件名）；
 *   - 扩展脚本保留完整 pathname（排查是哪个插件拖慢/报错）；
 *   - 用户文件/头像/角色/背景统一成 user-files，不暴露名字。
 * @param {string} name
 * @param {string} [base]
 * @returns {string}
 */
export function describeResourceUrl(name, base = 'http://localhost/') {
    if (!name) return '';
    let url;
    try {
        url = new URL(String(name), base);
    } catch {
        return 'invalid-url';
    }
    const pathname = url.pathname || '/';
    let readable = pathname;
    try {
        readable = decodeURIComponent(pathname);
    } catch { /* 保留原路径 */ }
    if (pathname.includes('/scripts/extensions/')) return readable;
    if (pathname.startsWith('/api/')) return pathname;
    if (/thumbnail/i.test(readable)) return 'thumbnail';
    if (/\/(?:user\/files|User Avatars|avatars?|characters|backgrounds|groups)\//i.test(readable)) return 'user-files';
    if (pathname.startsWith('/scripts/') || pathname.startsWith('/lib/') || pathname.startsWith('/css/')) return readable;
    if (pathname === '/') return '/';
    return 'other';
}

/** 只取对象里的布尔值，避免把嵌套的用户数据（世界书分组、预设分组等）带进导出。 */
export function pickBooleanFlags(source) {
    const out = {};
    if (!source || typeof source !== 'object') return out;
    for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'boolean') out[key] = value;
    }
    return out;
}

/** beta 设置可能是布尔，也可能是 { enabled: boolean }；只导出开关。 */
export function pickEnabledFlags(source) {
    const out = {};
    if (!source || typeof source !== 'object') return out;
    for (const [key, value] of Object.entries(source)) {
        if (typeof value === 'boolean') out[key] = value;
        else if (value && typeof value === 'object' && typeof value.enabled === 'boolean') out[key] = value.enabled;
    }
    return out;
}

function recordError(source, message, stack = '', errorName = '') {
    const entry = { at: nowIso(), source, message: redactDiagnosticText(message, 360) };
    if (errorName) entry.name = redactDiagnosticText(errorName, 80);
    const cleanStack = sanitizeStack(stack);
    if (cleanStack) entry.stack = cleanStack;
    state.errors.push(entry);
    while (state.errors.length > MAX_ERRORS) state.errors.shift();
}

/**
 * 尽早安装错误捕获：本扩展模块初始化失败、页面内未捕获异常、未处理的 Promise、
 * 其它插件在加载后抛的 console.error 都能进导出。不会改变原来的 console.error 行为。
 */
export function installErrorCollectors() {
    if (state.installed || typeof window === 'undefined') return;
    state.installed = true;

    window.addEventListener('error', (event) => {
        try {
            const target = /** @type {any} */ (event.target);
            if (target && target !== window && target.tagName) {
                // 资源加载失败（脚本/样式）：只记扩展或酒馆脚本，过滤头像/背景图这类噪音
                const tag = String(target.tagName);
                if (tag === 'SCRIPT' || tag === 'LINK') {
                    const url = String(target.src || target.href || '');
                    if (url.includes('/scripts/extensions/') || url.includes('/lib/') || url.includes('/scripts/')) {
                        recordError('resource-error', `${tag} ${describeResourceUrl(url, globalThis.location?.origin)}`);
                    }
                }
                return;
            }
            const error = /** @type {any} */ (event.error);
            recordError('window.error', event.message || error?.message || 'unknown', error?.stack || '', error?.name || '');
        } catch { /* 记录失败不影响页面 */ }
    }, true);

    window.addEventListener('unhandledrejection', (event) => {
        try {
            const reason = /** @type {any} */ (event.reason);
            recordError('unhandledrejection', reason?.message || (typeof reason === 'string' ? reason : formatConsoleArg(reason)), reason?.stack || '', reason?.name || '');
        } catch { /* ignore */ }
    });

    try {
        const original = console.error;
        if (typeof original === 'function' && !/** @type {any} */ (original).__stmdStartupDiagWrapped) {
            const wrapped = function (...args) {
                try {
                    const text = args.map((arg) => formatConsoleArg(arg)).filter(Boolean).join(' ');
                    const err = args.find((arg) => arg instanceof Error);
                    if (text) recordError('console.error', text, err?.stack || '', err?.name || '');
                } catch { /* ignore */ }
                return original.apply(this, args);
            };
            /** @type {any} */ (wrapped).__stmdStartupDiagWrapped = true;
            console.error = wrapped;
        }
    } catch { /* ignore */ }
}

/** 当前已捕获的错误（测试/调试用；导出的是一份拷贝）。 */
export function getCapturedErrors() {
    return state.errors.map((item) => ({ ...item }));
}

/**
 * @param {string} url
 * @param {number} [timeoutMs]
 * @returns {Promise<{ ok: boolean, status: number, body?: any, error?: string }>}
 */
async function fetchJson(url, timeoutMs = 5000) {
    const ctx = getCtx();
    let headers = {};
    try {
        if (typeof ctx?.getRequestHeaders === 'function') headers = await ctx.getRequestHeaders();
    } catch { /* 没有头也发同源请求，由服务端说明 */ }
    const controller = new AbortController();
    const timer = setTimeout(() => {
        try { controller.abort(); } catch { /* ignore */ }
    }, timeoutMs);
    try {
        const response = await fetch(url, { method: 'GET', headers, cache: 'no-store', signal: controller.signal });
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
        return { ok: response.ok, status: response.status, body };
    } finally {
        clearTimeout(timer);
    }
}

function getExtensionSettings() {
    return getCtx()?.extensionSettings?.misc_beautify || {};
}

function collectSettingsSummary() {
    const ctx = getCtx();
    const settings = getExtensionSettings();
    const chatTopBar = settings.chatTopBar && typeof settings.chatTopBar === 'object'
        ? { enabled: Boolean(settings.chatTopBar.enabled), background: String(settings.chatTopBar.background || '') }
        : null;
    const scrollbarRaw = ctx?.extensionSettings?.stmd_scrollbar;
    let scrollbar = null;
    if (scrollbarRaw && typeof scrollbarRaw === 'object') {
        scrollbar = {
            featureEnabled: scrollbarRaw.featureEnabled !== false,
            enabled: Boolean(scrollbarRaw.enabled),
            mode: String(scrollbarRaw.mode || ''),
            useTimeline: scrollbarRaw.useTimeline !== false,
            onlyChat: scrollbarRaw.onlyChat !== false,
            shape: String(scrollbarRaw.shape || ''),
        };
    }
    const localFlags = {};
    for (const key of LOCAL_FLAG_KEYS) {
        const value = readStorage(key);
        if (value !== null) localFlags[key] = value.slice(0, 80);
    }
    return {
        topLevel: pickBooleanFlags(settings),
        display: pickBooleanFlags(settings.display),
        beta: pickEnabledFlags(settings.beta),
        chatTopBar,
        scrollbar,
        localFlags,
    };
}

function collectExtensionInfo() {
    const ctx = getCtx();
    const origin = globalThis.location?.origin || 'http://localhost/';
    const paths = [];
    try {
        for (const script of Array.from(document.querySelectorAll('script[src*="/ST-Model-Display/"]'))) {
            const src = String(/** @type {any} */ (script).src || '');
            try {
                const url = new URL(src, origin);
                const path = url.pathname + url.search;
                if (!paths.includes(path)) paths.push(path);
            } catch { /* skip bad url */ }
        }
    } catch { /* ignore */ }
    let assets = [];
    try {
        assets = /** @type {any[]} */ (globalThis.performance.getEntriesByType('resource'))
            .filter((entry) => String(entry.name || '').includes('/ST-Model-Display/'))
            .map((entry) => {
                const raw = String(entry.name || '');
                let path = raw;
                try {
                    const url = new URL(raw, origin);
                    path = url.pathname + url.search;
                } catch { /* 保留原名 */ }
                return {
                    path,
                    startMs: round(entry.startTime),
                    durMs: round(entry.duration),
                    bytes: round(entry.transferSize || entry.encodedBodySize || 0),
                    transferSize: round(entry.transferSize),
                    encodedBodySize: round(entry.encodedBodySize),
                    responseStatus: Number.isFinite(entry.responseStatus) ? entry.responseStatus : null,
                };
            });
    } catch { assets = []; }
    const versionDisplay = (() => {
        try { return String(document.getElementById('version_display')?.textContent || '').trim(); } catch { return ''; }
    })();
    return {
        version: String(globalThis.window?.__STMD_VERSION__ || globalThis.__STMD_VERSION__ || ''),
        root: String(globalThis.__STMD_EXT_ROOT__ || ''),
        scriptUrls: paths,
        assets,
        stVersionDisplay: versionDisplay.slice(0, 80),
        contextVersion: String(ctx?.version || ctx?.stVersion || '') || null,
    };
}

function collectScriptInventory() {
    const origin = globalThis.location?.origin || 'http://localhost/';
    const loadedScripts = [];
    const seen = new Set();
    const add = (id, path) => {
        if (!path || seen.has(path)) return;
        seen.add(path);
        loadedScripts.push({ id, path });
    };
    try {
        for (const script of Array.from(document.querySelectorAll('script[id$="-js"][src], script[src*="/scripts/extensions/"]'))) {
            const path = describeResourceUrl(String(/** @type {any} */ (script).src || ''), origin);
            if (!path.includes('/scripts/extensions/') && !path.includes('/lib/')) continue;
            add(String(script.id || ''), path);
        }
    } catch { /* ignore */ }
    // ST 1.20 起不少扩展是通过模块/动态脚本加载的，DOM 里不一定有 script 标签；
    // 资源时序更全，补上这一份才能看出哪些扩展真的加载了。
    try {
        for (const entry of /** @type {any[]} */ (globalThis.performance?.getEntriesByType?.('resource') || [])) {
            const path = describeResourceUrl(String(entry.name || ''), origin);
            if (!path.includes('/scripts/extensions/') && !path.includes('/lib/')) continue;
            add('', path);
        }
    } catch { /* ignore */ }
    return loadedScripts.slice(0, 160);
}

function collectUiState() {
    const chat = document.getElementById('chat');
    const exists = (id) => Boolean(document.getElementById(id));
    const children = [];
    if (chat) {
        for (const el of Array.from(chat.children).slice(0, 8)) {
            let order = '';
            try { order = getComputedStyle(el).order; } catch { order = ''; }
            children.push({
                tag: String(el.tagName || '').toLowerCase(),
                id: String(el.id || ''),
                cls: String(el.className || '').slice(0, 70),
                order,
                heightPx: round(el.getBoundingClientRect().height),
            });
        }
    }
    return {
        elements: {
            chat: Boolean(chat),
            chatTopBar: exists('stmd-chat-topbar'),
            chatTopBarSpacer: exists('stmd-ctb-spacer'),
            scrollbarOverlay: exists('stmd-sb-overlay'),
            showMore: exists('show_more_messages'),
            legacyTopBar: exists('extensionTopBar'),
            legacyConnectionProfiles: exists('extensionConnectionProfiles'),
        },
        chatTopBarBackground: document.getElementById('stmd-chat-topbar')?.dataset.bg || '',
        chatFirstChildren: children,
    };
}

function collectBoot(options = {}) {
    const boot = globalThis.__stmdBoot || {};
    const provided = options?.boot || {};
    const timeline = provided.timeline || parseJson(readStorage(BOOT_TIMELINE_KEY), null);
    let runs = provided.runs;
    if (!Array.isArray(runs)) runs = parseJson(readStorage(BOOT_RUNS_KEY), []);
    if (!Array.isArray(runs)) runs = [];
    const modules = (Array.isArray(boot.modules) ? boot.modules : []).map((item) => ({
        name: String(item?.name || 'module'),
        ms: round(item?.ms),
    }));
    const slowModules = modules.slice().sort((a, b) => b.ms - a.ms).slice(0, 10);
    const moduleErrors = (Array.isArray(boot.errors) ? boot.errors : []).slice(-MAX_BOOT_ERRORS).map((item) => ({
        name: String(item?.name || 'module'),
        message: redactDiagnosticText(item?.message, 360),
        stack: sanitizeStack(item?.stack),
    }));
    const milestoneKeys = ['loadedAt', 'splashGone', 'appReady', 'homeReady', 'settings', 'characters', 'backgrounds', 'chatsRecent'];
    const missingMilestones = [];
    if (timeline && typeof timeline === 'object') {
        for (const key of milestoneKeys) {
            if (!Number(timeline[key])) missingMilestones.push(key);
        }
    }
    return {
        timeline,
        missingMilestones,
        runs: runs.slice(0, 10),
        modules,
        slowModules,
        moduleErrors,
        panel: boot.panel || null,
        longTasks: timeline ? {
            startupCount: Number(timeline.longTasks) || 0,
            startupTotalMs: round(timeline.longTaskMs),
            startupMaxMs: round(timeline.maxTaskMs),
        } : null,
        nowMs: round(globalThis.performance?.now?.() || 0),
    };
}

function collectResources() {
    let entries = [];
    try {
        entries = globalThis.performance?.getEntriesByType?.('resource') || [];
    } catch {
        entries = [];
    }
    const origin = globalThis.location?.origin || 'http://localhost/';
    const api = [];
    const extensions = [];
    const other = [];
    const keyPaths = [
        '/api/settings/get',
        '/api/characters/all',
        '/api/chats/recent',
        '/api/backgrounds/all',
        '/api/chats/get',
        '/api/characters/chats',
        '/api/groups/all',
        '/api/extensions/discover',
    ];
    const keyApis = {};
    for (const key of keyPaths) keyApis[key] = [];
    const counts = { total: entries.length, api: 0, extensions: 0, other: 0 };
    for (const entry of entries) {
        const path = describeResourceUrl(entry.name, origin);
        const duration = round(Math.max(0, (entry.responseEnd || entry.startTime || 0) - (entry.startTime || 0)));
        const item = {
            path,
            durMs: duration,
            startMs: round(entry.startTime),
            bytes: round(entry.transferSize || entry.encodedBodySize || 0),
            responseStatus: Number.isFinite(entry.responseStatus) ? entry.responseStatus : null,
            initiator: String(entry.initiatorType || ''),
        };
        if (path.startsWith('/api/')) {
            counts.api += 1;
            api.push(item);
            for (const key of keyPaths) {
                if (path === key || path.startsWith(`${key}/`)) {
                    keyApis[key].push({
                        startMs: item.startMs,
                        durMs: item.durMs,
                        bytes: item.bytes,
                        responseStatus: item.responseStatus,
                    });
                    break;
                }
            }
        } else if (path.includes('/scripts/extensions/')) {
            counts.extensions += 1;
            extensions.push(item);
        } else {
            counts.other += 1;
            if (duration >= 200) other.push(item);
        }
    }
    const byDuration = (a, b) => b.durMs - a.durMs;
    api.sort(byDuration);
    extensions.sort(byDuration);
    other.sort(byDuration);
    for (const key of keyPaths) {
        keyApis[key] = keyApis[key].sort((a, b) => a.startMs - b.startMs).slice(-8);
    }
    return {
        counts,
        slowestApi: api.slice(0, MAX_SLOW_RESOURCES),
        slowestExtensions: extensions.slice(0, MAX_SLOW_RESOURCES),
        slowOther: other.slice(0, 10),
        keyApis,
    };
}

function collectNavigation() {
    let navigation = null;
    let paints = [];
    try {
        navigation = globalThis.performance?.getEntriesByType?.('navigation')?.[0] || null;
    } catch { navigation = null; }
    try {
        paints = globalThis.performance?.getEntriesByType?.('paint') || [];
    } catch { paints = []; }
    const paint = {};
    for (const entry of paints) paint[String(entry.name || 'paint')] = round(entry.startTime);
    const nav = navigation ? {
        type: String(navigation.type || ''),
        duration: round(navigation.duration),
        domInteractive: round(navigation.domInteractive),
        domContentLoadedEnd: round(navigation.domContentLoadedEventEnd),
        loadEventEnd: round(navigation.loadEventEnd),
        responseEnd: round(navigation.responseEnd),
        ttfbMs: round(navigation.responseStart),
        transferSize: round(navigation.transferSize),
        encodedBodySize: round(navigation.encodedBodySize),
        responseStatus: Number.isFinite(navigation.responseStatus) ? navigation.responseStatus : null,
        cached: Number(navigation.transferSize) === 0 && Number(navigation.responseEnd) > 0,
    } : null;
    return {
        origin: globalThis.location?.origin || '',
        pathname: globalThis.location?.pathname || '',
        nowMs: round(globalThis.performance?.now?.() || 0),
        readyState: globalThis.document?.readyState || '',
        visibility: globalThis.document?.visibilityState || '',
        navigation: nav,
        paint,
    };
}

function collectRuntimeExtras() {
    const nav = /** @type {any} */ (globalThis.navigator || {});
    const connection = nav.connection || nav.mozConnection || nav.webkitConnection || null;
    let memory = null;
    try {
        const perfMemory = /** @type {any} */ (globalThis.performance)?.memory;
        if (perfMemory) {
            memory = {
                usedJSHeapMB: round((perfMemory.usedJSHeapSize || 0) / 1048576),
                totalJSHeapMB: round((perfMemory.totalJSHeapSize || 0) / 1048576),
                jsHeapLimitMB: round((perfMemory.jsHeapSizeLimit || 0) / 1048576),
            };
        }
    } catch { memory = null; }
    const runtimeFlags = {};
    for (const key of ['__stmdGenProxyMounted', '__stmdGenProxyEnabled', '__stmdSaveGzipActive', '__stmdTestMode']) {
        if (typeof globalThis[key] === 'boolean') runtimeFlags[key] = globalThis[key];
    }
    return {
        hardwareConcurrency: Number(nav.hardwareConcurrency) || null,
        deviceMemoryGB: Number(nav.deviceMemory) || null,
        connection: connection ? {
            effectiveType: String(connection.effectiveType || ''),
            downlinkMbps: Number.isFinite(connection.downlink) ? connection.downlink : null,
            rttMs: Number.isFinite(connection.rtt) ? connection.rtt : null,
            saveData: Boolean(connection.saveData),
        } : null,
        memory,
        runtimeFlags,
    };
}

function cleanPerfDetail(detail) {
    if (!detail) return '';
    const text = String(detail);
    if (/^(?:https?:)?\/\//.test(text) || text.startsWith('/')) {
        return describeResourceUrl(text, globalThis.location?.origin || 'http://localhost/');
    }
    return sanitizeDiagnosticText(text, 120);
}

function collectPerfSnapshot() {
    try {
        const snapshot = PerfLog?.snapshot?.();
        if (!snapshot) return null;
        const clean = (item) => ({
            t: Number(item?.t) || 0,
            type: String(item?.type || ''),
            dur: round(item?.dur),
            feature: String(item?.feature || ''),
            detail: cleanPerfDetail(item?.detail),
        });
        return {
            enabled: snapshot.enabled === true,
            pending: (snapshot.pending || []).slice(-60).map(clean),
            recent: (snapshot.recent || []).slice(-MAX_PERF_EVENTS).map(clean),
        };
    } catch (error) {
        return { error: sanitizeDiagnosticText(error, 160) };
    }
}

async function collectBackend() {
    const snapshot = /** @type {any} */ (Backend.state() || {});
    const result = {
        available: Backend.available(),
        mode: Backend.mode(),
        version: Backend.version(),
        knownAbsent: Backend.knownAbsent(),
        state: {
            result: String(snapshot.result || ''),
            version: String(snapshot.version || ''),
            via: String(snapshot.via || ''),
            checkedAt: Number(snapshot.checkedAt) || 0,
            absentUntil: Number(snapshot.absentUntil) || 0,
            capabilityKeys: Object.keys(snapshot.caps || {}),
        },
    };
    const [patches, patchMode] = await Promise.all([
        fetchJson('/api/plugins/tavern-tools/patches', 5000).catch((error) => ({ ok: false, status: 0, body: null, error: sanitizeDiagnosticText(error, 140) })),
        fetchJson('/api/plugins/tavern-tools/patches/mode', 5000).catch((error) => ({ ok: false, status: 0, body: null, error: sanitizeDiagnosticText(error, 140) })),
    ]);
    if (patches.ok && patches.body?.ok) {
        const body = patches.body;
        result.patches = {
            version: body.version || '',
            runtime: Boolean(body.runtime),
            materialized: Boolean(body.materialized),
            stVersion: body.stVersion || '',
            list: (Array.isArray(body.patches) ? body.patches : []).map((patch) => ({
                id: String(patch.id || ''),
                group: String(patch.group || ''),
                status: String(patch.status || ''),
                supported: patch.supported !== false,
                needsRestart: patch.needsRestart === true,
            })),
        };
    } else {
        result.patches = { error: patches.error || `HTTP ${patches.status}` };
    }
    if (patchMode.ok && patchMode.body?.ok) {
        const body = patchMode.body;
        result.patchMode = {
            mode: String(body.mode || ''),
            version: body.version || '',
            stVersion: body.stVersion || '',
            summary: body.summary || null,
        };
    } else {
        result.patchMode = { error: patchMode.error || `HTTP ${patchMode.status}` };
    }
    return result;
}

async function collectExtensions() {
    const ctx = getCtx();
    const disabled = Array.isArray(ctx?.extensionSettings?.disabledExtensions)
        ? ctx.extensionSettings.disabledExtensions.map(String)
        : [];
    let installed = [];
    let error = '';
    try {
        const result = await fetchJson('/api/extensions/discover', 4000);
        if (result.ok && Array.isArray(result.body)) {
            installed = result.body.map((item) => {
                const name = String(item?.name || '');
                return { name, type: String(item?.type || ''), enabled: !disabled.includes(name) };
            }).filter((item) => item.name);
        } else {
            error = `HTTP ${result.status}`;
        }
    } catch (err) {
        error = sanitizeDiagnosticText(err, 140);
    }
    return {
        disabled,
        installed: installed.sort((a, b) => a.name.localeCompare(b.name)),
        ...(error ? { error } : {}),
    };
}

function downloadJsonFile(payload, filename) {
    if (typeof document === 'undefined') return false;
    try {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        return true;
    } catch {
        return false;
    }
}

/**
 * 收集一份启动诊断数据。只读：不发写请求、不修改设置。
 * @param {{ boot?: { timeline?: any, runs?: any[] } }} [options]
 */
export async function collectStartupDiagnostics(options = {}) {
    // 先取本机快照，再发诊断自己的几个只读请求：避免把 /patches、/extensions/discover
    // 的探测耗时混进「页面里的慢资源」里，也避免它们出现在 keyApis 的末尾。
    const resources = collectResources();
    const page = collectNavigation();
    const runtime = collectRuntimeExtras();
    const settings = collectSettingsSummary();
    const extensionInfo = collectExtensionInfo();
    const ui = collectUiState();
    const boot = collectBoot(options);
    const perfSnapshot = collectPerfSnapshot();
    let featureHost = null;
    try { featureHost = FeatureHost.snapshot(); } catch { featureHost = null; }
    if (Array.isArray(featureHost)) {
        featureHost = featureHost.map((item) => ({
            ...item,
            lastError: item.lastError ? redactDiagnosticText(item.lastError, 240) : null,
        }));
    }
    let environment = null;
    try {
        environment = await collectEnvironment();
    } catch { environment = null; }
    // 注意：不要在这里 import('./beta/features.js')。那会让构建共享出多份 chunk，
    // 入口在首屏就多下载好几个脚本（实测多 6 个 chunk），反而拖慢启动；
    // 加速项开关已经由 settings.beta + 后端 /patches + featureHost 快照覆盖。
    const [backend, extensions] = await Promise.all([
        collectBackend(),
        collectExtensions(),
    ]);
    const extensionsWithScripts = { ...extensions, loadedScripts: collectScriptInventory() };
    return {
        schema: SCHEMA,
        schemaVersion: SCHEMA_VERSION,
        exportedAt: nowIso(),
        extension: extensionInfo,
        environment,
        page,
        runtime,
        settings,
        backend,
        extensions: extensionsWithScripts,
        featureHost,
        ui,
        boot,
        resources,
        performance: perfSnapshot,
        errors: getCapturedErrors(),
        notes: [
            'Errors and performance events are captured only after this extension loads; earlier browser console errors are not available.',
            'Module timings cover the synchronous init part only. Chat loading is represented by keyApis resource timings (e.g. /api/chats/get) and performance.recent long tasks (recorded only while the PerfLog switch is on).',
            'Boot startup long-task counters stop when startup settles; post-startup long tasks are in performance.recent. A milestone value of 0 means it had not been observed when the export was taken.',
            'No chat content, chat titles, account data, credentials, request headers, or API keys are deliberately collected. Error messages are truncated and quoted text is redacted; resource URLs are reduced to pathnames; user files are bucketed.',
        ],
    };
}

/** 生成并下载启动诊断包。返回 { ok, filename, error? }。 */
export async function exportStartupDiagnostics(options = {}) {
    try {
        const payload = await collectStartupDiagnostics(options);
        const filename = `stmd-startup-diag-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
        const ok = downloadJsonFile(payload, filename);
        return ok ? { ok: true, filename } : { ok: false, filename, error: 'download-failed' };
    } catch (error) {
        return { ok: false, error: sanitizeDiagnosticText(error, 200) };
    }
}

export const StartupDiag = {
    name: 'startup_diag',
    init() {
        installErrorCollectors();
        globalThis.__stmdStartupDiag = this;
    },
    collect: collectStartupDiagnostics,
    export: exportStartupDiagnostics,
    getErrors: getCapturedErrors,
};
