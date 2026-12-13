/**
 * 「这台机器有没有装后端」的本地记忆。
 *
 * 为什么需要：扩展里有一批功能只在装了后端时才有意义（设置跨会话复用、卡顿上报、生成代理、头像缩图）。
 * 它们以前默认开启、直接用 `/api/plugins/tavern-tools/...` 去请求；没装后端的人每次冷启动都会在
 * 控制台看到一串 404（`Failed to load resource`），面板还会显示「未就绪 / 连不上后端」——
 * 明明是纯前端扩展，看起来却像服务器坏了。
 *
 * 现在只信「探测到的事实」：
 *   - 面板探测成功、并且响应里带 `version` → `note(version)`：之后才允许发这些请求；
 *   - 探测拿到 404 / 代理拿到 404 → `noteAbsent()`：一段时间内不再尝试，避免反复刷 404；
 *   - **不知道 → 一律不发请求**（扩展现有的功能照常工作）。
 *
 * 存在 localStorage：同一个浏览器记住一次，之后每个冷启动都能直接用，不用重复探测。
 */
const KEY = 'stmd.backend.v1';
const DEFAULT_ABSENT_MS = 6 * 60 * 60 * 1000;

function now() {
    return Date.now();
}

function read() {
    try {
        const parsed = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (!parsed || typeof parsed !== 'object') return { version: '', absentUntil: 0, at: 0 };
        return {
            version: typeof parsed.version === 'string' ? parsed.version : '',
            absentUntil: Number(parsed.absentUntil) || 0,
            at: Number(parsed.at) || 0,
        };
    } catch {
        return { version: '', absentUntil: 0, at: 0 };
    }
}

function write(value) {
    try {
        localStorage.setItem(KEY, JSON.stringify(value));
    } catch { /* 隐私模式：这次会话内仍然生效（靠 cached） */ }
}

function emit() {
    try {
        document.dispatchEvent(new CustomEvent('stmd:backend'));
    } catch { /* 没有 document 的环境（测试）忽略 */ }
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

/** 后端版本（未知返回 ''）。 */
export function version() {
    return read().version;
}

/** 最近一次「后端不存在」的标记还没过期：这段时间内不要再试。 */
export function knownAbsent() {
    return read().absentUntil > now();
}

/**
 * 后端可用吗？`min` 是最低版本要求。
 * 不知道 / 版本太低 / 最近探测不到 → false。
 */
export function available(min = '0.0.0') {
    const state = read();
    if (state.absentUntil > now()) return false;
    return Boolean(state.version) && atLeast(state.version, min);
}

/** 探测到后端（带版本）：记下来，允许后端相关请求。 */
export function note(value) {
    const next = String(value || '').trim();
    if (!next) return;
    const state = read();
    write({ version: next, absentUntil: 0, at: now() });
    if (state.version !== next) emit();
}

/** 明确探测到「没有后端」：一段时间内不再尝试（默认 6 小时，探测成功会立刻清掉）。 */
export function noteAbsent(ms = DEFAULT_ABSENT_MS) {
    const state = read();
    const absentUntil = now() + Math.max(60_000, Number(ms) || DEFAULT_ABSENT_MS);
    if (state.absentUntil && Math.abs(state.absentUntil - absentUntil) < 60_000) return;
    write({ ...state, absentUntil });
    emit();
}

/** 用户点「重新检测」：清掉「不存在」标记，允许再试一次（版本记忆保留）。 */
export function clearAbsent() {
    const state = read();
    if (!state.absentUntil) return;
    write({ ...state, absentUntil: 0 });
    emit();
}

/** 仅测试用：清掉记忆。 */
export function reset() {
    try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

export const Backend = { version, available, knownAbsent, note, noteAbsent, clearAbsent, atLeast, reset };
