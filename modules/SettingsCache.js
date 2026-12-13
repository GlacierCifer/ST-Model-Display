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
const GET_RE = /\/api\/settings\/get(\?|$)/;
const SAVE_RE = /\/api\/settings\/save(\?|$)/;
const TTL_MS = 20 * 1000;

let installed = false;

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

/** 把一层缓存套在 fetch 上。返回新的 fetch —— 测试可以直接拿假 original 调它。 */
export function reuseFetch(original) {
    let cache = null; // { key, status, statusText, headers, text, at }
    let shared = null; // { key, promise }：同 key 的并发调用等这一个
    let lastSavedBody = null;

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

            if (SAVE_RE.test(url)) {
                const body = typeof init?.body === 'string' ? init.body : null;
                if (body !== null && body === lastSavedBody) return dedupedSave();
                const response = await original(input, init);
                if (response.ok && body !== null) {
                    lastSavedBody = body;
                    cache = null; // 设置变了：拉取缓存立刻失效
                }
                return response;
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
        globalThis.fetch = reuseFetch(original);
    },
};
