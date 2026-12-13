/**
 * 后端能力发现（lookup）。
 *
 * 目标（按竺笋的要求）：**先查，查到才接管；查不到就标「后端不可用」，前端照常跑。**
 * 所以这里只做一件事：用一次 `GET /api/plugins/tavern-tools/status` 问清楚
 * 「有没有后端、什么版本、有哪些能力」，把结果记在 localStorage，**不碰任何 UI、不拦任何请求**。
 *
 * 规则：
 *   - 结果有缓存：有后端 → 24 小时内不再问；没有后端 → 1 天内不再问（避免反复撞 404）；
 *   - 只找一个便宜接口（/status 服务端自带 60s 缓存），超时 3s，失败一律当「不可用」；
 *   - 任何异常都不抛、不 toast、不 console.error：找不到后端是正常状态，不是错误；
 *   - 想强制重查（面板「重新检测」）→ `discover({ force: true })`。
 *
 * 模块侧只读这里的状态来决定「要不要挂载」，见 FeatureHost.js。
 */
const KEY = 'stmd.backend.v2';
const MODE_KEY = 'stmd.backend.mode';
const STATUS_PATH = '/api/plugins/tavern-tools/status';
const TTL_PRESENT_MS = 24 * 60 * 60 * 1000;
const TTL_ABSENT_MS = 24 * 60 * 60 * 1000;
const TTL_ERROR_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 3000;

/** 一次发现的完整结果。`result` 是给人看的：ok / missing / error。 */
function emptyState() {
    return { version: '', caps: {}, checkedAt: 0, absentUntil: 0, result: 'unknown' };
}

function read() {
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (!raw || typeof raw !== 'object') return emptyState();
        return {
            version: typeof raw.version === 'string' ? raw.version : '',
            caps: raw.caps && typeof raw.caps === 'object' ? raw.caps : {},
            checkedAt: Number(raw.checkedAt) || 0,
            absentUntil: Number(raw.absentUntil) || 0,
            result: typeof raw.result === 'string' ? raw.result : 'unknown',
        };
    } catch {
        return emptyState();
    }
}

function write(value) {
    try {
        localStorage.setItem(KEY, JSON.stringify(value));
    } catch { /* 隐私模式：这次会话内仍按返回值判断 */ }
}

function emit() {
    try {
        document.dispatchEvent(new CustomEvent('stmd:backend'));
    } catch { /* 测试环境没有 document */ }
}

/**
 * 用户的选择：「这台机器装了后端扩展吗」。
 * - 'installed'：允许探测、允许挂载后端功能（挂不挂还要看能力和开关）；
 * - 'none'：纯前端模式 —— **一个请求都不发**，已挂载的全部摘掉，酒馆像没装过后端。
 *
 * 默认值：老用户如果之前已经发现过可用后端（v2 里有 ok 记录），视为 installed；
 * 其余（新用户 / 从没连上过）默认 none —— 把选择权交出去，不主动打扰。
 */
export function mode() {
    try {
        const stored = localStorage.getItem(MODE_KEY);
        if (stored === 'installed' || stored === 'none') return stored;
    } catch { /* 隐私模式 */ }
    return read().result === 'ok' ? 'installed' : 'none';
}

/** 设置模式；切到 none 时顺手清掉探测缓存（下次勾回来会重新发现）。 */
export function setMode(value) {
    const next = value === 'installed' ? 'installed' : 'none';
    try { localStorage.setItem(MODE_KEY, next); } catch { /* ignore */ }
    if (next === 'none') write(emptyState());
    emit();
    return next;
}

/** 数字点分版本比较：a >= b。 */
export function atLeast(a, b) {
    const pa = String(a || '').split('.').map((x) => parseInt(x, 10) || 0);
    const pb = String(b || '').split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const diff = (pa[i] || 0) - (pb[i] || 0);
        if (diff !== 0) return diff > 0;
    }
    return true;
}

/** 缓存还有效吗（有效就不发请求）。 */
function fresh(state, now = Date.now()) {
    if (!state.checkedAt) return false;
    if (state.absentUntil > now) return true;
    const ttl = state.result === 'ok' ? TTL_PRESENT_MS : (state.result === 'missing' ? TTL_ABSENT_MS : TTL_ERROR_MS);
    return now - state.checkedAt < ttl;
}

async function fetchStatus(timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetch(STATUS_PATH, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            signal: controller.signal,
        });
        if (response.status === 404) return { kind: 'missing' };
        if (!response.ok) return { kind: 'error' };
        const body = await response.json().catch(() => null);
        if (!body || typeof body.version !== 'string') return { kind: 'error' };
        return { kind: 'ok', version: body.version, caps: body.capabilities || {} };
    } catch {
        return { kind: 'error' };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 发现后端。默认走缓存；`force: true` 强制重查。
 * @returns {Promise<{version:string, caps:object, checkedAt:number, absentUntil:number, result:string}>}
 */
export async function discover({ force = false, timeoutMs = TIMEOUT_MS } = {}) {
    const current = read();
    if (!force && fresh(current)) return current;

    const outcome = await fetchStatus(timeoutMs);
    const now = Date.now();
    let next;
    if (outcome.kind === 'ok') {
        next = { version: outcome.version, caps: outcome.caps, checkedAt: now, absentUntil: 0, result: 'ok' };
    } else if (outcome.kind === 'missing') {
        next = { version: '', caps: {}, checkedAt: now, absentUntil: now + TTL_ABSENT_MS, result: 'missing' };
    } else {
        next = { ...current, checkedAt: now, absentUntil: now + TTL_ERROR_MS, result: 'error' };
    }
    write(next);
    emit();
    return next;
}

/** 当前状态（不发请求）。 */
export function state() {
    return read();
}

/** 后端版本（未知返回 ''）。 */
export function version() {
    return read().version;
}

/** 最近一次「找不到后端」还没过期。 */
export function knownAbsent() {
    return read().result === 'missing' && read().absentUntil > Date.now();
}

/** 后端可用吗？`min` 是最低版本要求；不知道 = 不可用。 */
export function available(min = '0.0.0') {
    const current = read();
    if (current.absentUntil > Date.now()) return false;
    return Boolean(current.version) && atLeast(current.version, min);
}

/**
 * 某个能力可用吗？
 * 后端没报这个能力时按 `true` 处理（老版本后端没有 capabilities 细节），
 * 只有明确 `available: false` 才判死——「不知道」不能当成「不可用」，否则老后端会被误伤。
 */
export function cap(name) {
    const value = read().caps?.[name];
    if (!value || typeof value !== 'object') return true;
    return value.available !== false;
}

/** 手动写入一次结果（测试 / 兼容旧代码用）。 */
export function note(versionValue = '', caps = {}) {
    const next = String(versionValue || '').trim();
    if (!next) return;
    write({ version: next, caps, checkedAt: Date.now(), absentUntil: 0, result: 'ok' });
    emit();
}

/** 手动标记不存在（测试 / 兼容旧代码用）。 */
export function noteAbsent(ms = TTL_ABSENT_MS) {
    const current = read();
    const now = Date.now();
    write({ ...current, version: '', caps: {}, checkedAt: now, absentUntil: now + Math.max(60_000, Number(ms) || TTL_ABSENT_MS), result: 'missing' });
    emit();
}

/** 用户点「重新检测」：清掉缓存，下一次 discover 会真的发请求。 */
export function clear() {
    write(emptyState());
    emit();
}

/** 仅测试用。 */
export function reset() {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export const Backend = {
    mode, setMode,
    discover, state, version, knownAbsent, available, cap,
    note, noteAbsent, clear, reset, atLeast,
    TTL_PRESENT_MS, TTL_ABSENT_MS, TTL_ERROR_MS, STATUS_PATH, MODE_KEY,
};
