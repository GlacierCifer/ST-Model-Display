/**
 * 后端能力发现（lookup）。
 *
 * 前提：用户在面板里勾了「这台机器装了后端扩展」。勾了之后探测就可以**积极一点**，
 * 因为不存在「没装后端却被反复打扰」的问题了；目标是「别因为一次抖动就前后接不上」。
 *
 * 做的事：
 *   - 依次尝试 `/health`（0.8.17+，最便宜）→ `/env`（0.8.12+）→ `/status`（兜底），
 *     只要有一个返回 200 + version 就算找到后端；
 *   - 网络错 / 5xx 会**重试一次**（间隔 ~600ms），避免一次抖动就判死；
 *   - 结果缓存：找到 5 分钟内不重复问；找不到 5 分钟后自动重试；网络错 1 分钟后再试；
 *   - 同一时刻只允许一个探测在飞；任何异常都不抛、不 toast、不 console.error。
 *
 * 纯前端模式（用户选「没装」）时，调用方（FeatureHost / 面板）根本不会调到这里。
 */
const KEY = 'stmd.backend.v2';
const MODE_KEY = 'stmd.backend.mode';

/** 便宜的优先：/health 不做任何子进程探测；/status 会跑 python 检查，可能慢，放最后。 */
const ENDPOINTS = [
    // /env 从 0.8.12 就有、不跑子进程；/status 会跑 python 探测（可能慢）放最后兜底。
    // 手机弱网下 2s 卡在 RTT 边缘，会把可用后端误判成「不可用」；给到 3/3/6s，
    // 仍然保留「网络错立刻停」的行为，不逐个等超时。
    { path: '/api/plugins/tavern-tools/env', timeout: 3000 },
    { path: '/api/plugins/tavern-tools/health', timeout: 3000 },
    { path: '/api/plugins/tavern-tools/status', timeout: 6000 },
];

const MIN_INTERVAL_MS = 5000;
const TTL_PRESENT_MS = 5 * 60 * 1000;
const TTL_ABSENT_MS = 5 * 60 * 1000;
const TTL_ERROR_MS = 60 * 1000;
const RETRY_DELAY_MS = 600;

function emptyState() {
    return { version: '', caps: {}, checkedAt: 0, absentUntil: 0, result: 'unknown', via: '' };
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
            via: typeof raw.via === 'string' ? raw.via : '',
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
    const current = read();
    // 之前发现过可用后端（版本还在），即使最近一次探测临时失败（result='error'）也别当成没装。
    return current.result === 'ok' || Boolean(current.version) ? 'installed' : 'none';
}

/** 设置模式；切到 none 时顺手清掉探测缓存（下次勾回来会重新发现）。 */
export function setMode(value) {
    const next = value === 'installed' ? 'installed' : 'none';
    try { localStorage.setItem(MODE_KEY, next); } catch { /* ignore */ }
    if (next === 'none') { try { localStorage.removeItem(KEY); } catch { /* ignore */ } }
    emit();
    return next;
}

function fresh(state, now = Date.now()) {
    if (!state.checkedAt) return false;
    if (now - state.checkedAt < MIN_INTERVAL_MS) return true;
    if (state.absentUntil > now) return true;
    const ttl = state.result === 'ok' ? TTL_PRESENT_MS : (state.result === 'missing' ? TTL_ABSENT_MS : TTL_ERROR_MS);
    return now - state.checkedAt < ttl;
}

/** 问一个端点；超时/网络错/5xx 都归为 error，404 归为 missing（这个版本没这条路由）。 */
async function askOne(endpoint) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), endpoint.timeout);
    try {
        const response = await fetch(endpoint.path, {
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
        return { kind: 'ok', version: body.version, caps: body.capabilities || {}, via: endpoint.path };
    } catch {
        // 网络层错误（断网 / 超时 / abort）：和「这条路由 404」不是一回事
        return { kind: 'error', network: true };
    } finally {
        clearTimeout(timer);
    }
}

/** 一轮：按便宜到贵的顺序问；全 404 才算 missing，有 5xx/网络错记 error。 */
async function askRound() {
    let sawError = false;
    for (const endpoint of ENDPOINTS) {
        const outcome = await askOne(endpoint);
        if (outcome.kind === 'ok') return outcome;
        if (outcome.kind === 'error') {
            sawError = true;
            // 网络层错误：后面的端点必然也是同一个结果，再挨个等超时只会让首屏多等十几秒
            if (outcome.network) break;
        }
    }
    return { kind: sawError ? 'error' : 'missing' };
}

let inflight = null;
let capsRefreshing = false;

/** /status 是唯一带 capabilities 明细的端点；单独拎出来给后台补数据用。 */
const STATUS_ENDPOINT = ENDPOINTS[ENDPOINTS.length - 1];

/**
 * 便宜端点（/env、/health）只回版本、没有 capabilities 明细。
 * 发现成功之后顺手问一次 /status 把能力表补进缓存：不阻塞首屏，
 * 补完 emit 一次，挂载表会按能力重新判断（FeatureHost 监听 stmd:backend）。
 */
async function refreshCapabilities() {
    if (capsRefreshing) return;
    capsRefreshing = true;
    try {
        const outcome = await askOne(STATUS_ENDPOINT);
        if (outcome.kind !== 'ok' || !outcome.caps || !Object.keys(outcome.caps).length) return;
        const current = read();
        // 期间状态可能变了（用户切回纯前端 / 被别的探测改写）：只补 caps，不复活一个已判死的后端
        if (current.result !== 'ok') return;
        write({ ...current, version: current.version || outcome.version, caps: outcome.caps });
        emit();
    } catch {
        /* 补不到能力表不影响主流程：后续按版本兜底 */
    } finally {
        capsRefreshing = false;
    }
}

/**
 * 发现后端。默认走缓存；`force: true` 强制重查。
 * @returns {Promise<{version:string, caps:object, checkedAt:number, absentUntil:number, result:string, via:string}>}
 */
export async function discover({ force = false, retries = 1 } = {}) {
    const current = read();
    if (!force && fresh(current)) return current;
    if (inflight) return inflight;

    inflight = (async () => {
        let outcome = await askRound();
        // 一次抖动不算数：网络错 / 5xx 再试一轮（404 不重试：那说明确实没这条路由）
        for (let attempt = 0; outcome.kind === 'error' && attempt < retries; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
            outcome = await askRound();
        }
        const now = Date.now();
        let next;
        if (outcome.kind === 'ok') {
            next = { version: outcome.version, caps: outcome.caps, checkedAt: now, absentUntil: 0, result: 'ok', via: outcome.via || '' };
        } else if (outcome.kind === 'missing') {
            next = { version: '', caps: {}, checkedAt: now, absentUntil: now + TTL_ABSENT_MS, result: 'missing', via: '' };
        } else {
            next = { ...current, checkedAt: now, absentUntil: now + TTL_ERROR_MS, result: 'error', via: '' };
        }
        write(next);
        emit();
        return next;
    })();

    try {
        return await inflight;
    } finally {
        inflight = null;
    }
}

/** 当前状态（不发请求）。 */
export function state() {
    return read();
}

/**
 * 按需补能力表：发现走的是 /env 或 /health（只回版本），
 * 真正需要「能力门控」的时候（面板探测、按能力挂载）再补一次 /status。
 *
 * 为什么不在 discover 里自动补：那会让每次探测都多一个请求，测试里也很难数清发了几个。
 * 这里只在「后端已知可用、但能力表还是空的」时补一次，补到就 emit，让挂载表重算。
 */
export function wantCapabilities() {
    const current = read();
    if (current.result !== 'ok') return false;
    if (current.caps && Object.keys(current.caps).length) return false;
    void refreshCapabilities();
    return true;
}

/** 后端版本（未知返回 ''）。 */
export function version() {
    return read().version;
}

/** 最近一次「找不到后端」还没过期。 */
export function knownAbsent() {
    const current = read();
    return current.result === 'missing' && current.absentUntil > Date.now();
}

/**
 * 后端可用吗？`min` 是最低版本要求；不知道 = 不可用。
 *
 * 注意：一次探测网络错/超时（result='error'）不等于后端不可用——之前已知的有效版本仍在缓存里，
 * 这时继续按版本判断，否则刚进页面/网络抖一下就会把可用后端误判成不可用（ResumeGen 会直接绕过代理）。
 * absentUntil 仍用于限制 discover 频率（fresh）和 knownAbsent 判定；
 * 只有 result==='missing'、没有版本、或版本低于 min 才返回 false。
 */
export function available(min = '0.0.0') {
    const current = read();
    if (current.result === 'missing') return false;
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

/**
 * 后端报的这条能力的原始条目；没报过返回 null。
 *
 * 和 cap() 的区别：cap() 把「没听说」当成「可用」（不误伤老后端），
 * 这里保留三态（有/没有/没听说），给「能力优先、版本兜底」的判断用。
 */
export function capability(name) {
    const value = read().caps?.[name];
    return value && typeof value === 'object' ? value : null;
}

/** 手动写入一次结果（测试 / 兼容旧代码用）。 */
export function note(versionValue = '', caps = {}) {
    const next = String(versionValue || '').trim();
    if (!next) return;
    write({ version: next, caps, checkedAt: Date.now(), absentUntil: 0, result: 'ok', via: 'manual' });
    emit();
}

/** 手动标记不存在（测试 / 兼容旧代码用）。 */
export function noteAbsent(ms = TTL_ABSENT_MS) {
    const current = read();
    const now = Date.now();
    write({ ...current, version: '', caps: {}, checkedAt: now, absentUntil: now + Math.max(60_000, Number(ms) || TTL_ABSENT_MS), result: 'missing', via: '' });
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
    discover, state, version, knownAbsent, available, cap, capability, wantCapabilities,
    note, noteAbsent, clear, reset, atLeast,
    TTL_PRESENT_MS, TTL_ABSENT_MS, TTL_ERROR_MS, MIN_INTERVAL_MS, ENDPOINTS,
};

// 调试/自测出口（和其它模块一致）：线上验收脚本靠它读能力表，不用猜 DOM
try {
    globalThis.__stmdBackend = Backend;
} catch { /* ignore */ }
