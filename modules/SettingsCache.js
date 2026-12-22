/**
 * 设置请求复用（L1：不改酒馆源码，只在 fetch 这一层做）。
 *
 * 酒馆启动时会把整份设置拉三遍：getSettings() 一次，world-info 的 updateWorldInfoList() 一次，
 * quick-reply 的 loadSets() 一次——而 world-info 只要 world_names、quick-reply 只要
 * quickReplyPresets。保存设置又是整包（实测约 4.5 MB）上传，UI 同步会连发几次一样的内容。
 *
 * 这两件事原本由 4 个后端补丁改酒馆源码完成（settings-payload-cache / settings-save-dedupe /
 * world-info-reuse / quick-reply-reuse）。现在改成扩展自己兜：
 *
 * - 拉取：同一 URL + 同一 body 的 POST /api/settings/get，20 秒内只出网一次；
 *   同时发起的第二、三个调用等第一次的结果。返回的是**完整原始响应**，不裁剪任何字段
 *   （历史教训：曾经拦这一个请求返回只含一个字段的假响应，所有调用方都中招）。
 * - 保存：body 与上次成功保存逐字节相同就跳过网络，直接当成功（酒馆只判 result.ok）；
 *   保存成功后，拉取缓存立即失效。
 *
 * 为什么不照抄补丁「把解析后的对象挂到 globalThis」：扩展要那样做，就得 clone 响应再自己
 * JSON.parse 一遍（实测解压后 34 MB），启动反而更慢。这里缓存响应文本，第二个调用方照常
 * 拿到完整数据，既不重复下载也不重复解析。
 *
 * 兜底：缓存没命中、响应非 2xx、任何异常 → 一律走原始请求。
 */
import { isLocalPage } from './shared/net.js';
import { Backend } from './Backend.js';
import { t } from './shared/messages.js';

const GET_RE = /\/api\/settings\/get(\?|$)/;
const SAVE_RE = /\/api\/settings\/save(\?|$)/;
/** 改 world_names 的接口：它们的成功响应也会让 settings/get 的缓存过期。 */
const WORLDBOOK_WRITE_RE = /\/api\/worldinfo\/(?:edit|delete|import)(\?|$)/;
const TTL_MS = 20 * 1000;

let installed = false;

/** 默认计时器：测试可以换成可控的假计时器。 */
const realTimer = {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id),
};

/** 请求体的稳定字符串标识：没有 body 当 {}，非字符串退回 String()。 */
function bodyOf(init) {
    const body = init?.body;
    if (body == null) return '{}';
    if (typeof body === 'string') return body;
    try {
        return String(body);
    } catch {
        return String(Math.random());
    }
}

/**
 * 两个请求体是不是同一份内容。
 * 酒馆 1.19.1 的 compressRequest 会把设置体 gzip 成 Uint8Array（requestCompression 开着时），
 * 这时只比字符串（typeof body === 'string'）永远不相等 —— 保存去重会整个失效。
 */
function sameBody(a, b) {
    if (a === b) return true;
    if (typeof a === 'string' && typeof b === 'string') return a === b;
    if (a instanceof Uint8Array && b instanceof Uint8Array) {
        if (a.byteLength !== b.byteLength) return false;
        for (let i = 0; i < a.byteLength; i += 1) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }
    return false;
}

/**
 * 把一层缓存套在 fetch 上。返回新的 fetch —— 测试可以直接拿假 original 调它。
 *
 * @param {Function} original 原始 fetch
 * @param {{startupHoldMs?:number, now?:()=>number,
 *          timer?:{set:(fn:()=>void, ms:number)=>any, clear:(id:any)=>void},
 *          canDefer?:()=>boolean}} options
 *   startupHoldMs：页面加载后这段时间内的保存先「压住」，到点只发最后一份（冷启动实测会连发 5 份
 *   内容完全相同的 3.5 MB 快照，等于白传 4 份；压住后只发 1 份）。测试默认 0 = 不压。
 */
export function reuseFetch(original, {
    startupHoldMs = 0,
    now = () => performance.now(),
    timer = realTimer,
    canDefer = () => true,
} = {}) {
    let cache = null; // { key, status, statusText, headers, text, at }
    let shared = null; // { key, promise }：同 key 的并发调用等这一个
    let lastSavedBody = null;
    let holdUntil = startupHoldMs > 0 ? now() + startupHoldMs : 0;
    let pendingSave = null; // { body, init }
    let flushTimer = null;
    let activeSave = null; // 正在 await 的直发保存（不是延迟队列的那份）
    const stats = { seen: 0, deduped: 0, deferred: 0, flushed: 0, sent: 0, coalesced: 0 };
    // 本机/内网：保存请求一律原样透传（本地带宽不值钱；减少对「保存」这件事的介入）
    const localHost = isLocalPage();
    try { globalThis.__stmdSaveStats = stats; } catch { /* 仅诊断用 */ }

    const deferredSave = () => new Response('{"ok":true,"deferred":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });

    /** 真正发一份延迟保存；非 2xx 也当失败（避免把没存上的内容记成已保存）。 */
    const sendDeferred = async (pending) => {
        const response = await original(pending.url, { ...pending.init, body: pending.body });
        if (!response?.ok) throw new Error(`HTTP ${response?.status || 0}`);
        lastSavedBody = pending.body;
    };

    let flushPromise = null;
    let coalesceTimer = null;
    /**
     * 把压住的那一份真正发出去；返回 promise 只是给 pagehide / 测试 best-effort 等待用。
     * 顺序由「新快照直接淘汰旧快照」保证（见下面 SAVE 分支），这里不等也安全。
     * force=true：弱网下在飞的那份 8 秒还没落地时不再等它（再等就是无限等）。
     */
    const flushSave = (force = false) => {
        if (coalesceTimer !== null) { clearTimeout(coalesceTimer); coalesceTimer = null; }
        if (activeSave && force !== true) {
            // 一份直发保存还在飞：等它落地再发这份最新的，别并发两份整包
            return activeSave.then(() => flushSave(), () => flushSave());
        }
        if (flushTimer !== null) { timer.clear(flushTimer); flushTimer = null; }
        const pending = pendingSave;
        pendingSave = null;
        holdUntil = 0;
        if (!pending) return flushPromise || Promise.resolve();
        // 在飞的那份成功之后可能已经把同样的内容存过了：只比了内容就跳过
        if (sameBody(pending.body, lastSavedBody)) {
            stats.deduped += 1;
            return flushPromise || Promise.resolve();
        }
        cache = null;
        stats.flushed += 1;
        const job = (async () => {
            try {
                await sendDeferred(pending);
            } catch (first) {
                // 失败重试一次（弱网 / 后端刚启动最常见）；仍失败就明确告诉用户，
                // 不能只留一条 console.warn——界面上早就回了 {"ok":true,"deferred":true}。
                try {
                    await new Promise((resolve) => setTimeout(resolve, 1500));
                    await sendDeferred(pending);
                } catch (second) {
                    lastSavedBody = null;
                    try { globalThis.toastr?.error?.(t('settingsCache.deferredSaveFailed')); } catch { /* ignore */ }
                    console.warn('[stmd-settings] 延迟保存失败', second?.message || second);
                }
            } finally {
                if (flushPromise === job) flushPromise = null;
                // 在飞期间又来了新保存（已压成 pendingSave）：接着发最新那份
                if (pendingSave) void flushSave();
            }
        })();
        flushPromise = job;
        return job;
    };

    const scheduleFlush = () => {
        if (flushTimer !== null) return;
        flushTimer = timer.set(flushSave, Math.max(0, holdUntil - now()));
    };

    const w = globalThis;
    if (typeof w.addEventListener === 'function') {
        // 页面被关/切走：尽量把压住的保存发出去。不能用 keepalive —— 3.5 MB 的 body 远超它的 64 KB 上限，
        // 浏览器会直接拒掉；宁可发一个可能没走完的普通请求，也不能把它变成「一定不发」。
        w.addEventListener('pagehide', () => flushSave());
        w.addEventListener('visibilitychange', () => { if (w.document?.visibilityState === 'hidden') flushSave(); });
    }

    const fromCache = (hit) => new Response(hit.text, {
        status: hit.status || 200,
        statusText: hit.statusText || '',
        headers: hit.headers,
    });

    const dedupedSave = () => new Response('{"ok":true,"deduped":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
    });

    /** 真发一次，顺手把文本留下来。非 2xx 原样交给调用方，不缓存。 */
    const remember = async (input, init, key) => {
        const response = await original(input, init);
        if (!response.ok) return { raw: response };
        const text = await response.text();
        const headers = [...response.headers.entries()]
            .filter(([name]) => !/^content-(length|encoding)$/i.test(name));
        return {
            hit: { key, status: response.status, statusText: response.statusText, headers, text, at: Date.now() },
        };
    };

    return async (input, init = {}) => {
        try {
            const url = typeof input === 'string' ? input : input?.url;
            const method = String(init?.method || input?.method || 'GET').toUpperCase();
            if (!url || method !== 'POST') return original(input, init);

            if (WORLDBOOK_WRITE_RE.test(url)) {
                const response = await original(input, init);
                if (response?.ok) {
                    // 新建 / 删除 / 导入世界书后 world_names 变了：旧的 settings/get 缓存不能再用。
                    // 顺手丢掉 settings-payload-cache 留在 globalThis 的那份（它只有 5 秒有效期，但足以让
                    // deleteWorldInfo() 末尾的 updateWorldInfoList() 读到删除前的名单）。
                    cache = null;
                    try { delete globalThis.__stSettingsPayload; } catch { /* ignore */ }
                }
                return response;
            }

            if (SAVE_RE.test(url)) {
                if (localHost) return original(input, init);
                // 没有后端时不要 defer：页面上已经回了 {"ok":true,"deferred":true}，
                // 一旦延迟队列没发出去（用户马上关页/刷新），就只剩「设置没保存」的体感。
                // 纯前端用户保存必须直连 ST 的保存接口。
                if (!canDefer()) return original(input, init);
                stats.seen += 1;
                // 酒馆 1.19.1 自己会先把 body gzip 成 Blob（compressRequest），所以这里不能只看字符串：
                // 冷启动那几十秒里各扩展激活会挨个整包保存，每次都只是「当前设置的快照」，
                // 前几份必然被后一份覆盖 —— 压到窗口结束只发最后一份。
                const rawBody = init?.body;
                const hasBody = rawBody !== undefined && rawBody !== null;
                if (hasBody && typeof rawBody !== 'string') stats.nonString = (stats.nonString || 0) + 1;
                if (hasBody && holdUntil && now() < holdUntil) {
                    pendingSave = { url, init, body: rawBody };
                    stats.deferred += 1;
                    scheduleFlush();
                    return deferredSave();
                }
                // 已经有一份保存还在飞（直发 / 延迟队列）：不要再并发传一份整包。
                // 保存是全量快照、后一份必然覆盖前一份 —— 只留最新这份，等前一份落地再接着发。
                // 以前这里是 await 等它落定（最多 8 秒），等于每次连点都还是各发一份。
                if (hasBody && (flushPromise || activeSave)) {
                    pendingSave = { url, init, body: rawBody };
                    stats.coalesced += 1;
                    // 弱网下在飞的那份可能很久不落地：8 秒后还在排就别再等了，直接发最新这份
                    if (coalesceTimer === null) {
                        coalesceTimer = setTimeout(() => {
                            coalesceTimer = null;
                            if (pendingSave) flushSave(true);
                        }, 8000);
                    }
                    return deferredSave();
                }
                // 窗口刚过、旧 timer 还没烧（后台标签页会把定时器节流到分钟级）：
                // 那份是更旧的全量快照，直接淘汰，发这一份最新的，避免旧的后到覆盖新设置。
                if (pendingSave) {
                    pendingSave = null;
                    if (flushTimer !== null) { timer.clear(flushTimer); flushTimer = null; }
                    holdUntil = 0;
                    stats.superseded = (stats.superseded || 0) + 1;
                }
                // 同样的内容（包括 gzip 后的 Uint8Array）已经存过了：不再传第二遍
                if (sameBody(rawBody, lastSavedBody)) {
                    stats.deduped += 1;
                    return dedupedSave();
                }
                const job = (async () => {
                    const response = await original(input, init);
                    if (response.ok) {
                        lastSavedBody = rawBody;
                        cache = null; // 设置变了：拉取缓存立刻失效
                        stats.sent += 1;
                    }
                    return response;
                })();
                activeSave = job;
                try {
                    return await job;
                } finally {
                    if (activeSave === job) activeSave = null;
                    // 在飞期间来的新保存（被压成 pendingSave）：接着发最新那份
                    if (pendingSave && !flushPromise) void flushSave();
                }
            }

            if (!GET_RE.test(url)) return original(input, init);

            const key = url + '|' + bodyOf(init);
            if (cache && cache.key === key && Date.now() - cache.at < TTL_MS) return fromCache(cache);
            if (shared && shared.key === key) {
                const outcome = await shared.promise.catch(() => null);
                // 第一次就失败（非 2xx / 网络错）：这次只能自己再发一次，不把它当缓存
                if (outcome?.hit) return fromCache(outcome.hit);
                return original(input, init);
            }

            const promise = remember(input, init, key);
            shared = { key, promise };
            try {
                const outcome = await promise;
                if (outcome.raw) return outcome.raw;
                cache = outcome.hit;
                return fromCache(outcome.hit);
            } finally {
                if (shared?.promise === promise) shared = null;
            }
        } catch {
            return original(input, init);
        }
    };
}

export const SettingsCache = {
    init() {
        if (installed) return;
        installed = true;
        const original = globalThis.fetch.bind(globalThis);
        // 冷启动 25 秒内的保存先压住：实测一次冷启动会连发 5 份 3.5 MB 的设置快照（后一份覆盖前一份）
        const holdMs = Number(globalThis.localStorage?.getItem('stmd.savesync.holdMs') ?? 25000);
        globalThis.fetch = reuseFetch(original, {
            startupHoldMs: Number.isFinite(holdMs) ? holdMs : 25000,
            canDefer: () => Backend.mode() === 'installed' && Backend.available(),
        });
    },
};


