/**
 * 后台生成恢复 · 诊断日志（前端侧）。
 *
 * 只记录「结构化元数据」：时间、事件类型、决策、原因、版本、设备/浏览器信息、长度/耗时/状态码等。
 * **绝不记录聊天正文、聊天标题、chatId、消息对象、请求头、CSRF 令牌或任何密钥**：
 * 每个事件写入前都会再按白名单字段过滤一遍，未知字段一律丢弃。
 *
 * 两条数据流：
 *   1. 本地环形缓冲（localStorage `stmd.gen.diag.v1`，最多 120 条、保留 7 天）：刷新/切后台后仍可导出；
 *   2. 批量上报（debounce ~1s、每批最多 30 条）到插件后端 `POST /generation/event`：静默失败，不阻塞恢复。
 *
 * 导出时把本地 client 事件 + 后端 `GET /generation/diagnostics` 返回的 server 事件按
 * `at + kind + id + decision + reason` 去重合并，下载成 JSON 文件。
 */
import { Backend } from './Backend.js';
import { readPending, genRuntime } from './GenState.js';
import { requestHeaders } from './shared/request-headers.js';
import { t } from './shared/messages.js';

export const DIAG_STORAGE_KEY = 'stmd.gen.diag.v1';
export const DIAG_SCHEMA = 'stmd-gen-diagnostics';
export const DIAG_SCHEMA_VERSION = 1;

const EVENT_API = '/api/plugins/tavern-tools/generation/event';
const DIAG_API = '/api/plugins/tavern-tools/generation/diagnostics';
const MAX_EVENTS = 120;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const REPORT_BATCH = 30;
const REPORT_QUEUE_MAX = 240;
const REPORT_DEBOUNCE_MS = 1000;
const REPORT_TIMEOUT_MS = 10000;
const REQUEST_TIMEOUT_MS = 10000;

/** 与后端 gen-diagnostics 的白名单保持一致（字符串字段 → 截断上限）。 */
const STRING_LIMITS = {
    id: 64,
    kind: 40,
    type: 24,
    decision: 40,
    reason: 80,
    mode: 24,
    phase: 24,
    errorName: 48,
    browser: 40,
    browserVersion: 24,
    os: 40,
    osVersion: 24,
    deviceModel: 80,
    deviceModelSource: 16,
    platform: 40,
    platformVersion: 24,
    architecture: 24,
    bitness: 16,
    language: 24,
    timezone: 40,
    userAgent: 320,
    extensionVersion: 24,
};

const NUMBER_FIELDS = [
    'index', 'attempt', 'httpStatus', 'elapsedMs', 'textLen', 'reasoningLen', 'delivered', 'waitMs',
    'screenW', 'screenH', 'viewportW', 'viewportH', 'dpr',
];

const BOOLEAN_FIELDS = [
    'ok', 'backendCommitted', 'hasLocal', 'complete', 'generating', 'safeRetry', 'stale',
    'mobile', 'touch', 'standalone', 'saved',
];

const ENV_STRING_LIMITS = {
    extensionVersion: 24,
    userAgent: 320,
    browser: 40,
    browserVersion: 24,
    os: 40,
    osVersion: 24,
    deviceModel: 80,
    deviceModelSource: 16,
    platform: 40,
    platformVersion: 24,
    architecture: 24,
    bitness: 16,
    language: 24,
    timezone: 40,
};

/** 仅在运行期（测试）关闭上报；生产默认开启。 */
let reportingEnabled = true;
let diagInstalled = false;
let sessionPromise = null;
let reportQueue = [];
let reportTimer = 0;
let flushing = false;
const buttonTimers = new WeakMap();

function cleanString(value, limit) {
    return String(value ?? '')
        .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, limit);
}

function cleanNumber(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

function isoAt(value) {
    const raw = String(value ?? '');
    if (!raw) return '';
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

/**
 * 白名单过滤一个事件（导出合并 / 写入本地环 / 服务端事件都走这里）。
 * 缺 `kind` 或 `at` 不是合法时间的事件直接丢弃；未知字段（text/mes/chatId/headers/token…）一律不保留。
 * @param {any} input
 * @param {{ source?: string, at?: string }} [options]
 */
export function sanitizeEvent(input, { source = 'client', at } = {}) {
    if (!input || typeof input !== 'object') return null;
    const kind = cleanString(input.kind, STRING_LIMITS.kind);
    if (!kind) return null;
    const fixedSource = source === 'server' ? 'server' : 'client';
    const time = isoAt(input.at) || isoAt(at);
    if (!time) return null;
    const out = { at: time, source: fixedSource, kind };
    for (const [key, limit] of Object.entries(STRING_LIMITS)) {
        if (key === 'kind') continue;
        if (input[key] === undefined || input[key] === null) continue;
        const value = cleanString(input[key], limit);
        if (value) out[key] = value;
    }
    for (const key of NUMBER_FIELDS) {
        if (input[key] === undefined || input[key] === null) continue;
        if (typeof input[key] === 'number' && Number.isFinite(input[key])) out[key] = input[key];
    }
    for (const key of BOOLEAN_FIELDS) {
        if (input[key] === undefined || input[key] === null) continue;
        if (typeof input[key] === 'boolean') out[key] = input[key];
    }
    return out;
}

function storageGet(key) {
    try {
        return globalThis.localStorage?.getItem(key) ?? null;
    } catch {
        return null;
    }
}

function storageSet(key, value) {
    try {
        if (value === null || value === undefined) globalThis.localStorage?.removeItem(key);
        else globalThis.localStorage?.setItem(key, String(value));
    } catch { /* 隐私模式/存储被禁：只保留内存里的行为，不抛错 */ }
}

/** 读取本地环（过滤非法事件与 7 天前的旧事件，按时间正序，最多 MAX_EVENTS 条）。 */
export function readStoredEvents() {
    let raw = [];
    try {
        const parsed = JSON.parse(storageGet(DIAG_STORAGE_KEY) || '[]');
        if (Array.isArray(parsed)) raw = parsed;
    } catch { raw = []; }
    const now = Date.now();
    const out = [];
    for (const item of raw) {
        const event = sanitizeEvent(item, { source: 'client' });
        if (!event) continue;
        if (now - Date.parse(event.at) > KEEP_MS) continue;
        out.push(event);
    }
    out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (out.length > MAX_EVENTS) out.splice(0, out.length - MAX_EVENTS);
    return out;
}

function scheduleReport() {
    if (!reportingEnabled || reportTimer) return;
    if (typeof setTimeout !== 'function') return;
    reportTimer = setTimeout(() => {
        reportTimer = 0;
        void flushDiagnostics();
    }, REPORT_DEBOUNCE_MS);
}

function queueForReport(event) {
    if (!reportingEnabled) return;
    if (reportQueue.length >= REPORT_QUEUE_MAX) reportQueue.splice(0, reportQueue.length - REPORT_QUEUE_MAX + 1);
    reportQueue.push(event);
    scheduleReport();
}

/**
 * 记录一条客户端诊断事件。任何异常都吞掉：诊断绝不能影响恢复主流程。
 * @param {string} kind 事件类型（如 recover / ack / watchdog / session …）
 * @param {object} [fields] 白名单内的元数据字段；未知字段会被丢弃
 */
export function recordDiagnostic(kind, fields = {}) {
    try {
        const event = sanitizeEvent({ ...(fields || {}), kind, at: new Date().toISOString() }, { source: 'client' });
        if (!event) return null;
        const list = readStoredEvents();
        list.push(event);
        const kept = list.slice(-MAX_EVENTS);
        storageSet(DIAG_STORAGE_KEY, JSON.stringify(kept));
        queueForReport(event);
        return event;
    } catch {
        return null;
    }
}

async function getHeaders() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const headers = await ctx?.getRequestHeaders?.();
        if (headers && typeof headers === 'object') return { 'Content-Type': 'application/json', ...headers };
    } catch { /* 取不到就退回下面 */ }
    try {
        return await requestHeaders();
    } catch {
        return { 'Content-Type': 'application/json' };
    }
}

async function postEvents(batch, keepalive = false) {
    try {
        const headers = await getHeaders();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
        try {
            const response = await fetch(EVENT_API, {
                method: 'POST',
                headers,
                body: JSON.stringify({ events: batch }),
                signal: controller.signal,
                keepalive: Boolean(keepalive),
            });
            return Boolean(response?.ok);
        } finally {
            clearTimeout(timer);
        }
    } catch {
        return false;
    }
}

/**
 * 上报队列（最多 30 条/批）。401/403/404/网络错误全部静默丢弃本批（事件仍留在本地环），
 * 不重试、不 console.error、不抛错、不阻塞恢复。
 */
export async function flushDiagnostics({ keepalive = false } = {}) {
    if (flushing || !reportQueue.length) return { ok: true, sent: 0 };
    if (!Backend.available()) return { ok: false, sent: 0, skipped: 'backend-unavailable' };
    flushing = true;
    let sent = 0;
    try {
        while (reportQueue.length) {
            const batch = reportQueue.splice(0, REPORT_BATCH);
            const ok = await postEvents(batch, keepalive);
            if (!ok) {
                reportQueue = [];
                return { ok: false, sent };
            }
            sent += batch.length;
        }
        return { ok: true, sent };
    } catch {
        reportQueue = [];
        return { ok: false, sent };
    } finally {
        flushing = false;
    }
}

// ---- 设备 / 浏览器 / 系统信息采集（纯本地，不发任何外部请求） ----

const WINDOWS_NT = {
    '10.0': '10/11',
    '6.3': '8.1',
    '6.2': '8',
    '6.1': '7',
    '6.0': 'Vista',
    '5.1': 'XP',
};

function cleanVersion(value) {
    return cleanString(String(value ?? '').replace(/[^\d.]/g, ''), 24);
}

/** 从 UA 解析浏览器名称与版本（Chrome / Edge / Firefox / Safari / 微信 / Opera 等）。 */
export function parseBrowserFromUa(ua) {
    const s = String(ua || '');
    let m = s.match(/MicroMessenger\/([\d.]+)/i);
    if (m) return { browser: 'WeChat', browserVersion: cleanVersion(m[1]) };
    m = s.match(/(?:EdgiOS|EdgA|Edg)\/([\d.]+)/i);
    if (m) return { browser: 'Edge', browserVersion: cleanVersion(m[1]) };
    m = s.match(/OPR\/([\d.]+)/i);
    if (m) return { browser: 'Opera', browserVersion: cleanVersion(m[1]) };
    m = s.match(/SamsungBrowser\/([\d.]+)/i);
    if (m) return { browser: 'Samsung Internet', browserVersion: cleanVersion(m[1]) };
    m = s.match(/(?:Firefox|FxiOS)\/([\d.]+)/i);
    if (m) return { browser: 'Firefox', browserVersion: cleanVersion(m[1]) };
    m = s.match(/(?:CriOS|Chrome)\/([\d.]+)/i);
    if (m) return { browser: 'Chrome', browserVersion: cleanVersion(m[1]) };
    m = s.match(/Version\/([\d.]+).*Safari\//i);
    if (m) return { browser: 'Safari', browserVersion: cleanVersion(m[1]) };
    if (/Safari\//i.test(s)) return { browser: 'Safari', browserVersion: '' };
    return { browser: '', browserVersion: '' };
}

/** 从 UA 解析 OS 名称与版本（Android / iOS / Windows / macOS / ChromeOS / Linux）。 */
export function parseOsFromUa(ua) {
    const s = String(ua || '');
    let m = s.match(/Android\s+([\d.]+)/i);
    if (m) return { os: 'Android', osVersion: cleanVersion(m[1]) };
    if (/iPhone|iPad|iPod/i.test(s)) {
        const v = s.match(/OS\s+([\d_]+)/i);
        return { os: 'iOS', osVersion: v ? cleanVersion(v[1].replace(/_/g, '.')) : '' };
    }
    m = s.match(/Windows NT\s+([\d.]+)/i);
    if (m) return { os: 'Windows', osVersion: WINDOWS_NT[m[1]] || cleanVersion(m[1]) };
    m = s.match(/Mac OS X\s+([\d_.]+)/i);
    if (m) return { os: 'macOS', osVersion: cleanVersion(m[1].replace(/_/g, '.')) };
    m = s.match(/CrOS\s+\w+\s+([\d.]+)/i);
    if (m) return { os: 'ChromeOS', osVersion: cleanVersion(m[1]) };
    if (/Linux/i.test(s)) return { os: 'Linux', osVersion: '' };
    return { os: '', osVersion: '' };
}

/** 从 UA 尽量解析设备型号（Android 机型 / iPhone / iPad）；解析不到返回空串，来源记 'unknown'。 */
export function parseDeviceModelFromUa(ua) {
    const s = String(ua || '');
    if (/iPhone/i.test(s)) return 'iPhone';
    if (/iPad/i.test(s)) return 'iPad';
    if (/iPod/i.test(s)) return 'iPod';
    const m = s.match(/Android\s+[\d.]+;\s*([^;)]+)/i);
    if (!m) return '';
    let model = m[1].replace(/\s+Build\/.*$/i, '').trim();
    // Chrome Android 的 UA 缩减后常见占位符 `K`（WebView 还有 `wv`）；它们不是机型。
    // 真实机型优先由 UA-CH 的 model 提供，取不到时宁可留空，不能把占位符当成设备。
    if (!model || /^wv$/i.test(model) || /^linux/i.test(model) || /^k$/i.test(model)) return '';
    return model;
}

function mapUaBrand(brand) {
    const b = cleanString(brand, 64).toLowerCase();
    if (!b) return '';
    if (/not.?a.?brand/i.test(b)) return '';
    if (b.includes('microsoft edge') || b === 'edge') return 'Edge';
    if (b.includes('opera')) return 'Opera';
    if (b.includes('samsung')) return 'Samsung Internet';
    if (b.includes('google chrome') || b === 'chrome') return 'Chrome';
    if (b.includes('chromium')) return 'Chromium';
    if (b.includes('firefox')) return 'Firefox';
    if (b.includes('safari')) return 'Safari';
    return '';
}

function browserFromUaData(uad) {
    if (!uad) return null;
    const list = [
        ...(Array.isArray(uad.high?.fullVersionList) ? uad.high.fullVersionList : []),
        ...(Array.isArray(uad.brands) ? uad.brands : []),
    ];
    let best = null;
    for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const name = mapUaBrand(item.brand);
        if (!name) continue;
        const version = cleanVersion(item.version);
        if (!best) best = { browser: name, browserVersion: version };
        else if (best.browser === 'Chromium' && name !== 'Chromium') best = { browser: name, browserVersion: version };
        else if (!best.browserVersion && version) best.browserVersion = version;
    }
    return best;
}

async function readUaData() {
    try {
        const uad = /** @type {any} */ (globalThis.navigator)?.userAgentData;
        if (!uad || typeof uad !== 'object') return null;
        let high = null;
        if (typeof uad.getHighEntropyValues === 'function') {
            try {
                high = await uad.getHighEntropyValues(['model', 'platform', 'platformVersion', 'architecture', 'bitness', 'fullVersionList']);
            } catch { high = null; }
        }
        return {
            brands: Array.isArray(uad.brands) ? uad.brands : [],
            mobile: typeof uad.mobile === 'boolean' ? uad.mobile : null,
            high: high && typeof high === 'object' ? high : null,
        };
    } catch {
        return null;
    }
}

/**
 * 采集设备/浏览器/系统/视口信息。UA-CH 优先，不支持时回退 UA 解析；全程 try/catch，绝不发外部请求。
 * 返回字段与后端白名单一致，不含任何聊天数据。
 */
export async function collectEnvironment() {
    let nav = {};
    let win = {};
    let doc = {};
    try { nav = globalThis.navigator || {}; } catch { nav = {}; }
    try { win = globalThis.window || globalThis; } catch { win = {}; }
    try { doc = globalThis.document || {}; } catch { doc = {}; }
    const ua = cleanString(nav.userAgent || '', STRING_LIMITS.userAgent);
    const uad = await readUaData();

    const uaBrowser = parseBrowserFromUa(ua);
    let parsedBrowser = uaBrowser;
    // 微信 / 三星浏览器等套壳 WebView 的 UA-CH 只会报 Chrome/Chromium：UA 已明确识别时不被 UA-CH 覆盖。
    if (uaBrowser.browser !== 'WeChat' && uaBrowser.browser !== 'Samsung Internet') {
        const fromUaData = browserFromUaData(uad);
        if (fromUaData?.browser) parsedBrowser = fromUaData;
    }
    let { os, osVersion } = parseOsFromUa(ua);

    let deviceModel = parseDeviceModelFromUa(ua);
    let deviceModelSource = deviceModel ? 'ua' : 'unknown';
    const high = uad?.high || null;
    if (high) {
        const highPlatform = cleanString(high.platform, STRING_LIMITS.platform);
        if (highPlatform && !os) os = highPlatform;
        if (highPlatform && /Android/i.test(highPlatform)) {
            // Android 的 UA 版本号常被浏览器冻结在旧版本；UA-CH 的 platformVersion 才是真实系统版本。
            const highOsVersion = cleanVersion(high.platformVersion);
            if (highOsVersion) osVersion = highOsVersion;
            const model = cleanString(high.model, STRING_LIMITS.deviceModel);
            if (model) {
                deviceModel = model;
                deviceModelSource = 'ua-ch';
            }
        }
    }

    const highPlatform = high ? cleanString(high.platform, STRING_LIMITS.platform) : '';
    const platform = highPlatform || os;
    const platformVersion = (high ? cleanVersion(high.platformVersion) : '') || osVersion;
    const architecture = high ? cleanString(high.architecture, STRING_LIMITS.architecture) : '';
    const bitness = high ? cleanString(high.bitness, STRING_LIMITS.bitness) : '';

    let language = '';
    try { language = cleanString(nav.language || (Array.isArray(nav.languages) ? nav.languages[0] : ''), STRING_LIMITS.language); } catch { language = ''; }
    let timezone = '';
    try { timezone = cleanString(Intl.DateTimeFormat().resolvedOptions().timeZone || '', STRING_LIMITS.timezone); } catch { timezone = ''; }

    let screenW = 0;
    let screenH = 0;
    let viewportW = 0;
    let viewportH = 0;
    let dpr = 1;
    let touch = false;
    let standalone = false;
    try {
        const scr = win.screen || globalThis.screen || {};
        screenW = cleanNumber(scr.width || scr.availWidth);
        screenH = cleanNumber(scr.height || scr.availHeight);
        viewportW = cleanNumber(win.innerWidth || doc.documentElement?.clientWidth);
        viewportH = cleanNumber(win.innerHeight || doc.documentElement?.clientHeight);
        dpr = cleanNumber(win.devicePixelRatio, 1) || 1;
    } catch { /* 保持默认 0 */ }
    try {
        touch = (Number(nav.maxTouchPoints) || 0) > 0 || ('ontouchstart' in win);
    } catch { touch = false; }
    try {
        standalone = Boolean(win.matchMedia?.('(display-mode: standalone)')?.matches || nav.standalone === true);
    } catch { standalone = false; }
    const mobile = Boolean(/Mobi|Android|iPhone|iPad|iPod/i.test(ua)) || uad?.mobile === true;

    let extensionVersion = '';
    try {
        extensionVersion = cleanString(globalThis.window?.__STMD_VERSION__ || globalThis.__STMD_VERSION__ || '', STRING_LIMITS.extensionVersion);
    } catch { extensionVersion = ''; }

    return {
        extensionVersion,
        userAgent: ua,
        browser: cleanString(parsedBrowser.browser, STRING_LIMITS.browser),
        browserVersion: cleanString(parsedBrowser.browserVersion, STRING_LIMITS.browserVersion),
        os: cleanString(os, STRING_LIMITS.os),
        osVersion: cleanString(osVersion, STRING_LIMITS.osVersion),
        deviceModel: cleanString(deviceModel, STRING_LIMITS.deviceModel),
        deviceModelSource: cleanString(deviceModelSource, STRING_LIMITS.deviceModelSource),
        platform: cleanString(platform, STRING_LIMITS.platform),
        platformVersion: cleanString(platformVersion, STRING_LIMITS.platformVersion),
        architecture: cleanString(architecture, STRING_LIMITS.architecture),
        bitness: cleanString(bitness, STRING_LIMITS.bitness),
        language,
        timezone,
        screenW,
        screenH,
        viewportW,
        viewportH,
        dpr,
        mobile,
        touch,
        standalone,
    };
}

// ---- 会话事件 / 初始化 ----

const SESSION_ENV_KEYS = Object.keys(ENV_STRING_LIMITS);

function environmentAsEventFields(environment) {
    const fields = {};
    if (!environment || typeof environment !== 'object') return fields;
    for (const key of SESSION_ENV_KEYS) {
        if (environment[key] !== undefined) fields[key] = environment[key];
    }
    for (const key of ['screenW', 'screenH', 'viewportW', 'viewportH', 'dpr']) {
        if (environment[key] !== undefined) fields[key] = environment[key];
    }
    for (const key of ['mobile', 'touch', 'standalone']) {
        if (environment[key] !== undefined) fields[key] = environment[key];
    }
    return fields;
}

/** 记录一次 `kind:'session'` 事件（每次页面加载只记录一次；失败不影响功能）。 */
export function ensureSession(environment) {
    if (!sessionPromise) {
        sessionPromise = (async () => {
            let env = environment && typeof environment === 'object' ? environment : null;
            if (!env || !env.userAgent) {
                try { env = await collectEnvironment(); } catch { env = {}; }
            }
            try {
                return recordDiagnostic('session', { phase: 'init', ok: true, ...environmentAsEventFields(env) });
            } catch {
                return null;
            }
        })();
    }
    return sessionPromise;
}

function onVisibilityChange() {
    try {
        if (globalThis.document?.visibilityState === 'hidden') void flushDiagnostics({ keepalive: true });
    } catch { /* ignore */ }
}

function onPageHide() {
    void flushDiagnostics({ keepalive: true });
}

/** 接入诊断（由 ResumeGen.init 调用）：记录 session、监听切后台/离页把队列尽量发出去。幂等。 */
export function initDiagnostics() {
    if (diagInstalled) return false;
    diagInstalled = true;
    try { globalThis.document?.addEventListener?.('visibilitychange', onVisibilityChange); } catch { /* ignore */ }
    try { globalThis.window?.addEventListener?.('pagehide', onPageHide); } catch { /* ignore */ }
    void ensureSession();
    return true;
}

// ---- 导出 ----

function sanitizeEnvironment(environment) {
    const src = environment && typeof environment === 'object' ? environment : {};
    const out = {};
    for (const [key, limit] of Object.entries(ENV_STRING_LIMITS)) out[key] = cleanString(src[key], limit);
    for (const key of ['screenW', 'screenH', 'viewportW', 'viewportH', 'dpr']) out[key] = cleanNumber(src[key]);
    out.dpr = out.dpr || 1;
    for (const key of ['mobile', 'touch', 'standalone']) out[key] = src[key] === true;
    return out;
}

function sanitizeState(state) {
    const src = state && typeof state === 'object' ? state : {};
    return {
        enabled: src.enabled !== false,
        backendVersion: cleanString(src.backendVersion, 24),
        backendKnownAbsent: src.backendKnownAbsent === true,
        pendingId: cleanString(src.pendingId, 64),
        pendingType: cleanString(src.pendingType, 24),
        pendingStartedAt: cleanNumber(src.pendingStartedAt),
        recovering: src.recovering === true,
        watchBusy: src.watchBusy === true,
        generating: src.generating === true,
        online: src.online !== false,
        visibility: cleanString(src.visibility, 16),
    };
}

/** 服务端 capture 摘要只保留约定的脱敏字段（不含 text/reasoning/meta/chat/name/头像）。 */
export function sanitizeCaptureSummary(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = cleanString(raw.id, 64);
    if (!id) return null;
    return {
        id,
        status: cleanString(raw.status, 24),
        type: cleanString(raw.type, 24),
        startedAt: cleanNumber(raw.startedAt),
        finishedAt: cleanNumber(raw.finishedAt),
        backendCommitted: raw.backendCommitted === true,
        committedAt: cleanNumber(raw.committedAt),
        committedIndex: cleanNumber(raw.committedIndex, -1),
        persisted: raw.persisted === true,
        textLength: cleanNumber(raw.textLength),
        reasoningLength: cleanNumber(raw.reasoningLength),
        metaType: cleanString(raw.metaType, 24),
        index: cleanNumber(raw.index, -1),
    };
}

/** 合并本地 client 事件与服务端事件：按 at+kind+id+decision+reason 去重，再按时间正序排序。 */
export function mergeDiagnosticEvents(localEvents = [], serverEvents = []) {
    const merged = new Map();
    const add = (raw, source) => {
        const event = sanitizeEvent(raw, { source });
        if (!event) return;
        const key = [event.at, event.kind, event.id || '', event.decision || '', event.reason || ''].join('|');
        if (!merged.has(key)) merged.set(key, event);
    };
    for (const raw of Array.isArray(localEvents) ? localEvents : []) add(raw, 'client');
    for (const raw of Array.isArray(serverEvents) ? serverEvents : []) add(raw, 'server');
    return [...merged.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** 组装导出 payload（纯函数，方便单测；绝不包含 chatId/聊天正文/请求头/令牌）。 */
export function buildDiagnosticsPayload({
    environment = {},
    server = { ok: false, error: 'unavailable', events: [], captures: [] },
    localEvents = [],
    state = {},
    extensionVersion = '',
    now = new Date(),
} = {}) {
    const env = sanitizeEnvironment(environment);
    const serverEvents = Array.isArray(server?.events) ? server.events : [];
    const rawCaptures = Array.isArray(server?.captures) ? server.captures : [];
    return {
        schema: DIAG_SCHEMA,
        schemaVersion: DIAG_SCHEMA_VERSION,
        exportedAt: new Date(now).toISOString(),
        extension: { version: cleanString(extensionVersion || env.extensionVersion, 24) },
        environment: env,
        state: sanitizeState(state),
        captures: rawCaptures.map(sanitizeCaptureSummary).filter(Boolean),
        events: mergeDiagnosticEvents(localEvents, serverEvents),
        server: server?.ok === true ? { ok: true } : { ok: false, error: cleanString(server?.error || 'unavailable', 40) },
    };
}

/** 导出文件名：stmd-gen-diagnostics-YYYY-MM-DD-HHMMSS.json（本地时间）。 */
export function diagnosticsFilename(date = new Date()) {
    const d = date instanceof Date ? date : new Date(date);
    const pad = (n) => String(n).padStart(2, '0');
    return `stmd-gen-diagnostics-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`;
}

function downloadJsonFile(payload, filename) {
    try {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
        return true;
    } catch {
        return false;
    }
}

function buildStateSnapshot() {
    const pending = readPending();
    let working = false;
    try { working = Boolean(globalThis.document?.body?.dataset?.generating); } catch { working = false; }
    let online = true;
    try { online = globalThis.navigator?.onLine !== false; } catch { online = true; }
    let visibility = '';
    try { visibility = String(globalThis.document?.visibilityState || ''); } catch { visibility = ''; }
    let enabled = true;
    try { enabled = globalThis.localStorage?.getItem('stmd.genproxy.enabled') !== '0'; } catch { enabled = true; }
    return {
        enabled,
        backendVersion: Backend.version() || '',
        backendKnownAbsent: Backend.knownAbsent(),
        pendingId: pending?.id || '',
        pendingType: pending?.type || '',
        pendingStartedAt: Number(pending?.startedAt) || 0,
        recovering: Boolean(genRuntime.recovering),
        watchBusy: Boolean(genRuntime.watchBusy),
        generating: working,
        online,
        visibility,
    };
}

/**
 * 取服务端诊断（仅在后端可用时请求）。失败/404/403 一律折成 { ok:false, error }，不抛错。
 * @param {string} chatId 只用于让后端返回该聊天的脱敏捕获摘要；不会进入导出文件
 */
export async function getServerDiagnostics(chatId = '') {
    if (!Backend.available()) return { ok: false, error: 'backend-unavailable', events: [], captures: [] };
    try {
        const headers = await getHeaders();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        let response;
        try {
            const url = `${DIAG_API}?limit=300&chat=${encodeURIComponent(String(chatId || ''))}`;
            response = await fetch(url, { headers, cache: 'no-store', signal: controller.signal });
        } finally {
            clearTimeout(timer);
        }
        if (!response?.ok) return { ok: false, error: `http-${response?.status || 0}`, events: [], captures: [] };
        const data = await response.json().catch(() => null);
        if (!data || data.ok !== true || !Array.isArray(data.events)) {
            return { ok: false, error: 'invalid-response', events: [], captures: [] };
        }
        return { ok: true, events: data.events, captures: Array.isArray(data.captures) ? data.captures : [] };
    } catch (error) {
        return { ok: false, error: error?.name === 'AbortError' ? 'timeout' : 'network', events: [], captures: [] };
    }
}

/**
 * 导出诊断：采集环境 + 合并本地/服务端事件 + 服务端 capture 摘要，下载 JSON。
 * 无后端 / 接口 404 / 403 / 网络失败时仍导出本地日志（server.ok=false, server.error 说明原因）。
 * 不抛错；返回 { ok, payload, filename, serverOk, error? }。
 */
export async function exportDiagnostics(options = {}) {
    const now = options.now instanceof Date ? options.now : new Date();
    let environment = {};
    try {
        environment = options.environment && typeof options.environment === 'object'
            ? sanitizeEnvironment(options.environment)
            : await collectEnvironment();
    } catch { environment = sanitizeEnvironment({}); }
    try { await ensureSession(environment); } catch { /* session 失败不影响导出 */ }

    let chatId = '';
    try { chatId = String(globalThis.SillyTavern?.getContext?.()?.chatId || ''); } catch { chatId = ''; }
    let server;
    try {
        server = await getServerDiagnostics(chatId);
    } catch {
        server = { ok: false, error: 'request-failed', events: [], captures: [] };
    }

    let localEvents = [];
    try { localEvents = readStoredEvents(); } catch { localEvents = []; }
    let state = {};
    try { state = buildStateSnapshot(); } catch { state = {}; }

    let payload;
    try {
        payload = buildDiagnosticsPayload({
            environment,
            server,
            localEvents,
            state,
            extensionVersion: environment.extensionVersion || cleanString(globalThis.window?.__STMD_VERSION__ || '', 24),
            now,
        });
    } catch {
        return { ok: false, payload: null, filename: '', serverOk: false, error: 'payload-failed' };
    }
    const filename = diagnosticsFilename(now);
    let ok = true;
    let error = '';
    if (options.download !== false) {
        ok = downloadJsonFile(payload, filename);
        if (!ok) error = 'download-failed';
    }
    return { ok, payload, filename, serverOk: server?.ok === true, ...(error ? { error } : {}) };
}

// ---- 诊断按钮（恢复面板 + PerfLog 面板共用） ----

/** 给一个按钮绑定「导出诊断日志」：点击后文字短暂显示导出中/已导出/导出失败。 */
export function bindDiagnosticsButton(button) {
    if (!button || typeof button.addEventListener !== 'function') return false;
    try {
        if (button.dataset?.stmdDiagBound === '1') return true;
        if (button.dataset) button.dataset.stmdDiagBound = '1';
    } catch { /* ignore */ }
    button.addEventListener('click', () => {
        void (async () => {
            let original = '';
            try { original = button.dataset?.stmdDiagOld || button.textContent || ''; } catch { original = button.textContent || ''; }
            try { if (button.dataset) button.dataset.stmdDiagOld = original; } catch { /* ignore */ }
            const prev = buttonTimers.get(button);
            if (prev) { try { clearTimeout(prev); } catch { /* ignore */ } }
            try { button.disabled = true; } catch { /* ignore */ }
            try { button.textContent = t('resumeGen.exportDiagBusy'); } catch { /* ignore */ }
            let result;
            try {
                result = await exportDiagnostics();
            } catch {
                result = { ok: false };
            }
            try { button.disabled = false; } catch { /* ignore */ }
            try { button.textContent = result?.ok ? t('resumeGen.exportDiagDone') : t('resumeGen.exportDiagFailed'); } catch { /* ignore */ }
            const timer = setTimeout(() => {
                buttonTimers.delete(button);
                try { button.textContent = original; } catch { /* ignore */ }
            }, 1800);
            buttonTimers.set(button, timer);
        })();
    });
    return true;
}

/** 仅测试用：关闭/开启批量上报（关闭时仍记录本地环，不排定时器、不发请求）。 */
export function setDiagnosticsReportingForTests(enabled) {
    reportingEnabled = enabled !== false;
    if (!reportingEnabled) {
        reportQueue = [];
        if (reportTimer) { try { clearTimeout(reportTimer); } catch { /* ignore */ } reportTimer = 0; }
    }
}

/** 仅测试用：清空内存里的队列/定时器/会话标记，避免用例之间互相影响。 */
export function resetDiagnosticsForTests() {
    reportQueue = [];
    if (reportTimer) { try { clearTimeout(reportTimer); } catch { /* ignore */ } reportTimer = 0; }
    flushing = false;
    sessionPromise = null;
    diagInstalled = false;
}

export const ResumeDiag = {
    record: recordDiagnostic,
    init: initDiagnostics,
    flush: flushDiagnostics,
    collectEnvironment,
    exportDiagnostics,
    bindButton: bindDiagnosticsButton,
    getServerDiagnostics,
    readStoredEvents,
};
