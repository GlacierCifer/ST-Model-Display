/**
 * 后台生成恢复：把生成请求转到插件代理（服务端同时存一份文本），
 * 页面被切后台/被系统冻结、连接被拆掉后，回来时按 id 取回这段时间生成的内容。
 *
 * 参考 ChatGPT / AI SDK resumable streams 的做法：不依赖连接不断，依赖服务端存下来的数据。
 * 代理失败会自动回退到原地址，生成不受影响。
 */
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';

const GEN_RE = /\/api\/backends\/(chat-completions|text-completions)\/generate/;
const PENDING_KEY = 'stmd.gen.pending';
const ENABLED_KEY = 'stmd.genproxy.enabled';
const RECOVERED_KEY = 'stmd.gen.recovered';
// 捕获保留 24 小时（服务端同期限）：服务端不再替我们写聊天文件，
// 回来晚了也得能取回；超过这个窗口就当旧内容丢弃，避免重放上一轮的回复。
const RECOVER_WINDOW_MS = 24 * 60 * 60 * 1000;
const PLUGIN_BASE = '/api/plugins/tavern-tools';
const PROXY = `${PLUGIN_BASE}/gen-proxy`;

let installed = false;

/**
 * 生成 id：必须真的唯一。`crypto.randomUUID` 只在安全上下文（https / localhost）有，
 * 以前兜底成常量 `\\` —— 那样所有生成共用一个 id，服务端捕获互相覆盖，
 * 而且 markRecovered 一次之后后台恢复就永久失效。
 */
const uuid = () => {
    try {
        if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch { /* 非安全上下文 */ }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const enabled = () => {
    try {
        return localStorage.getItem(ENABLED_KEY) !== '0';
    } catch {
        // 隐私模式/存储被禁：默认按「开」处理，和以前的可观测行为一致，但不让异常冒出去
        return true;
    }
};

function readPending() {
    try {
        return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    } catch {
        return null;
    }
}

function writePending(value) {
    try {
        if (value) localStorage.setItem(PENDING_KEY, JSON.stringify(value));
        else localStorage.removeItem(PENDING_KEY);
    } catch { /* ignore */ }
}

/**
 * 只消费「还是同一条」的 pending（传 null = 无条件清）。
 * 慢半拍的旧请求收尾，不能把新一次生成刚写进来的 pending 一起清掉。
 */
function consumePending(id) {
    const current = readPending();
    if (current && (!id || current.id === id)) writePending(null);
}

/** 同一条捕获只处理一次：否则每次切回页面都会重放旧内容。 */
function markRecovered(id) {
    try {
        if (id) localStorage.setItem(RECOVERED_KEY, String(id));
    } catch { /* ignore */ }
}

function alreadyRecovered(id) {
    try {
        return Boolean(id) && localStorage.getItem(RECOVERED_KEY) === String(id);
    } catch {
        return false;
    }
}

async function getHeaders() {
    return SillyTavern.getContext().getRequestHeaders();
}

function toast(text, actions = []) {
    document.getElementById('stmd_resume_toast')?.remove();
    const box = document.createElement('div');
    box.id = 'stmd_resume_toast';
    box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:5000;padding:10px 12px;border-radius:10px;background:rgba(20,20,20,.92);color:#fff;font-size:13px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
    const label = document.createElement('span');
    label.textContent = text;
    label.style.flex = '1 1 140px';
    box.appendChild(label);
    for (const [text, handler] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.style.cssText = 'padding:4px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;cursor:pointer;';
        button.addEventListener('click', () => { handler(); box.remove(); });
        box.appendChild(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    close.style.cssText = 'padding:4px 10px;border-radius:8px;border:0;background:rgba(255,255,255,.15);color:#fff;cursor:pointer;';
    close.addEventListener('click', () => box.remove());
    box.appendChild(close);
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 120000);
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        try {
            const area = document.createElement('textarea');
            area.value = text;
            area.style.cssText = 'position:fixed;opacity:0;';
            document.body.appendChild(area);
            area.select();
            const ok = document.execCommand('copy');
            area.remove();
            return ok;
        } catch {
            return false;
        }
    }
}

/** 酒馆正在生成时「停止」按钮是可见的；用真实布局判断，不靠类名（没开聊天时两个按钮都不可见）。 */
function isGenerating() {
    const stop = document.getElementById('mes_stop');
    if (!stop) return false;
    const style = getComputedStyle(stop);
    return style.display !== 'none' && style.visibility !== 'hidden' && stop.getClientRects().length > 0;
}

function putIntoInput(text) {
    const textarea = document.querySelector('#send_textarea');
    if (!textarea) return false;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    return true;
}

let originalFetch = null;
/** 酒馆正在进行的生成类型（GENERATION_STARTED 的 type）；quiet 不是聊天回复，不走捕获。 */
let currentGenerationType = '';

/**
 * 酒馆正常把这次响应读完 → pending 使命完成：标记已恢复过 + 清掉。
 *
 * 这是主 bug 的闸门：以前正常结束后 pending 永远留着，下一次用户发消息、
 * 新请求还没把新 id 写进 pending 的那段时间里，recover()/watchdog() 会拿这条旧捕获
 * 当成本次后台结果再补一遍（还会停掉正在生成的新回复）。
 * clone 的副本只用来等流结束，不影响酒馆自己读 response。
 * 读流断了（停止 / 切后台）不算正常收尾 —— 那正是后台恢复要处理的场景。
 */
function watchGenerationEnd(response, id) {
    try {
        if (!response?.body) return;
        const reader = response.clone().body.getReader();
        void (async () => {
            try {
                while (!(await reader.read()).done) { /* drain */ }
                markRecovered(id);
                consumePending(id);
            } catch { /* 断流：交给 recover / watchdog */ } finally {
                try { reader.releaseLock(); } catch { /* ignore */ }
            }
        })();
    } catch { /* 没有 clone 能力：退回旧路径 */ }
}

/**
 * 把生成请求转到插件代理的 fetch 包装。
 * **只有 FeatureHost 在「有后端 + 用户开启」时才会调用**；没装后端的人永远不会被接管。
 */
export function installFetchWrapper() {
    if (originalFetch) return;
    try { window.__stmdGenProxyMounted = true; } catch { /* ignore */ }
    const original = window.fetch.bind(window);
    originalFetch = original;
    window.fetch = async (input, init = {}) => {
            const url = typeof input === 'string' ? input : /** @type {Request} */ (input)?.url;
            if (!url || !GEN_RE.test(url)) return original(input, init);
            // 已经确认过没有后端：直接走原地址，不再每次都撞一个 404
            if (Backend.knownAbsent()) return original(input, init);
            // 诊断：让服务端知道「包装器真的看到了生成请求」以及当时的开关状态
            try { if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?hit=gen&enabled=' + (enabled() ? '1' : '0'), { keepalive: true }).catch(() => {}); } catch { /* ignore */ }
            if (!enabled()) return original(input, init);

            const path = new URL(url, location.href).pathname;
            const id = uuid();
            // chat-completions 与 text-completions 的流都是 SSE（choices[0].delta.content / choices[0].text）。
            // 以前 text-completions 标成 text，捕获器会把 "data: {...}" 原文当正文。
            const type = 'chat';
            const target = `${PROXY}?target=${encodeURIComponent(path)}`;
            // 酒馆的 quiet 生成（摘要 / 扩展的内部调用）也走同一个 URL，但它不是聊天回复：
            // 不走代理、不写 pending、不捕获，免得冲掉主生成的 pending 或被当成回复补回聊天。
            if (currentGenerationType === 'quiet') return original(input, init);
            try {
                const ctx = SillyTavern.getContext();
                const headers = { ...(init.headers || {}), 'x-tt-gen-id': id, 'x-tt-capture-type': type };
                // 只带「存到哪个聊天文件」的索引；角色名等上下文 ST 的请求体里本来就有
                // 必须 encodeURIComponent：HTTP 头只能是 ISO-8859-1，中文 chatId 直接塞进去
                // 会让 fetch 抛 "String contains non ISO-8859-1 code point"，整个代理静默失效
                if (!ctx.groupId && ctx.chatId) {
                    headers['x-tt-chat'] = encodeURIComponent(String(ctx.chatId));
                }
                // pending 记下所属聊天：恢复时发现不是当前聊天，就绝不自动合并（防跨聊补内容）
                writePending({ id, chatId: String(ctx.chatId || ''), target: path, startedAt: Date.now() });
                const response = await original(target, { ...init, headers });
                // 没装后端时插件路由是 404（酒馆的 HTML 404 页）：退回原地址。
                // 注意不能把所有 404 都当「没后端」——上游也可能返回 JSON 的 404（比如模型名不对），那种要原样交给酒馆。
                if (response.status === 404) {
                    try {
                        const text = await response.clone().text();
                        if (/^\s*<!doctype html/i.test(text) || /<html[\s>]/i.test(text.slice(0, 200))) {
                            Backend.noteAbsent();
                            consumePending(id);
                            return original(input, init);
                        }
                    } catch { /* 读不到就按上游 404 处理 */ }
                }
                // 只有代理自己造的错误（后端带 x-tt-proxy-error 头）才回退原地址。
                // 上游模型/酒馆回的状态码（包括 502）原样交给酒馆：之前按 502 就重发，可能重复生成、重复扣费。
                const proxyError = response.headers?.get?.('x-tt-proxy-error') === '1';
                if (proxyError && !init?.signal?.aborted) {
                    consumePending(id);
                    return original(input, init);
                }
                if (response.status >= 400) consumePending(id);
                else watchGenerationEnd(response, id);
                return response;
            } catch (error) {
                // 用户点停止 / 页面冻结导致的 AbortError：绝不能当代理失败去重发
                if (error?.name === 'AbortError' || init?.signal?.aborted) throw error;
                // 代理没走通：记一笔（服务端日志能看到原因），然后退回直连，生成不受影响
                try {
                    if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?fallback=1&err=' + encodeURIComponent(String(error?.message || error)), { keepalive: true }).catch(() => {});
                } catch { /* ignore */ }
                consumePending(id);
                return original(input, init);
            }
    };
}

/** 摘掉包装，恢复原生 fetch（关功能 / 后端消失时调用）。 */
export function unmountFetchWrapper() {
    if (!originalFetch) return;
    try { window.__stmdGenProxyMounted = false; } catch { /* ignore */ }
    try { window.fetch = originalFetch; } catch { /* ignore */ }
    originalFetch = null;
}

export const ResumeGen = {
    init() {
        if (installed) return;
        installed = true;
        try { window.__stmdResumeGen = true; window.__stmdGenProxyEnabled = enabled(); } catch { /* ignore */ }
        // 上线探针：服务端日志能确认「页面加载了哪个版本、代理开没开」
        try {
            if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?version=' + encodeURIComponent(window.__STMD_VERSION__ || '?')
                + '&enabled=' + (enabled() ? '1' : '0'), { keepalive: true }).catch(() => {});
        } catch { /* ignore */ }

        // 自愈：旧版本绑定丢失导致开关被卡在关闭，这里只修一次
        try {
            if (localStorage.getItem(ENABLED_KEY) === '0' && !localStorage.getItem('stmd.genproxy.healed')) {
                localStorage.setItem(ENABLED_KEY, '1');
                localStorage.setItem('stmd.genproxy.healed', '1');
            }
        } catch { /* ignore */ }

        // 开关被关掉时明确提示一次：否则切后台会静默丢内容
        if (!enabled()) {
            try {
                if (!sessionStorage.getItem('stmd.genproxy.notice')) {
                    sessionStorage.setItem('stmd.genproxy.notice', '1');
                    toast('后台生成恢复已关闭：切后台会丢失生成内容', [['开启', () => { localStorage.setItem(ENABLED_KEY, '1'); location.reload(); }]]);
                }
            } catch { /* ignore */ }
        }

        // 真正的 fetch 接管交给 FeatureHost：确认有后端、并且用户开着「后台生成恢复」时才挂上。
        // 没装后端时这里什么都不做 —— 前端照常，生成请求走原生 fetch。

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                void this.recover();
                void this.watchdog();
            }
        });
        document.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target.closest('#mes_stop') : null;
            if (!target) return;
            // 先告诉插件「用户主动停了」：代理那边的上游请求要销毁，否则模型会一直生成到结束
            void this.stopServer();
            // 点停止没反应时（abortController 已经不在了），1 秒后自己再判断一次
            setTimeout(() => void this.watchdog(true), 1000);
        }, false);
        // 生成中每 5 秒对比一次服务端状态：前端可能早就断了，但 UI 还停在「生成中」
        setInterval(() => {
            if (document.body.dataset.generating) void this.watchdog();
        }, 5000);
        // 新的一次「聊天生成」开始 → 上一轮留在 pending 里的旧捕获立即作废。
        // 从 GENERATION_STARTED 到新请求把新 id 写进 pending 还有一段时间（拼提示词 / 数 token），
        // 这段时间里旧 pending 会被 recover()/watchdog() 当成「这次的后台结果」。
        try {
            const ctx = SillyTavern.getContext();
            const started = ctx.eventTypes?.GENERATION_STARTED || 'generation_started';
            ctx.eventSource?.on?.(started, (type, _options, dryRun) => {
                if (dryRun) return;
                currentGenerationType = type || '';
                if (type === 'quiet') return; // 辅助生成不产生聊天消息，不碰主生成的 pending
                this._stuck = 0;
                this._retry = 0;
                consumePending(null);
            });
        } catch { /* ignore */ }
        // 页面重开时 init 里那次 recover 往往还没打开聊天（拿不到 chatId），等聊天加载后再查一遍
        try {
            const ctx = SillyTavern.getContext();
            const onChatReady = () => setTimeout(() => void this.recover(), 1500);
            ctx.eventSource?.on?.(ctx.eventTypes?.CHAT_CHANGED || 'chat_id_changed', onChatReady);
        } catch { /* ignore */ }
        // 上次被系统杀掉、重新打开页面的场景
        void this.recover();
    },

    /**
     * 点「停止」时通知插件停掉服务端那条生成。
     *
     * 生成请求走了代理后，酒馆的停止只断开浏览器这一端；插件还在替我们收流，
     * 模型会一直跑到结束（界面看起来「停不下来」，还白花一份额度）。
     * 只按当前 pending 的 id 发一次，失败一律忽略：拿不到 id / 插件没装时，
     * 行为与没有这个通知时完全一样。
     *
     * 注意：这里**不**清 pending。清掉了看门狗就没有服务端状态可查，
     * 前端卡在「生成中」时再点停止会谁也救不回来。捕获结束时 recover() 会自己清理。
     */
    async stopServer() {
        if (!enabled()) return;
        if (!Backend.available('0.8.2')) return;
        const pending = readPending();
        if (!pending?.id) return;
        try {
            const headers = await getHeaders();
            await fetch(`${PLUGIN_BASE}/generation/stop?id=${encodeURIComponent(pending.id)}`, { method: 'POST', headers });
        } catch { /* 插件没装 / 网络断了：不影响前端停止 */ }
    },

    /**
     * 生成看门狗：前端可能卡在「生成中」——切后台时 iOS 会冻结 fetch，那个请求永远不 settle，
     * 酒馆的 Generate() 走不到 finally，于是 body.dataset.generating 一直为 true，
     * 发送按钮不回来；此时点停止也没用（stopGeneration 只在 abortController 还在时才动 UI）。
     *
     * 判据只用服务端事实：这条生成在服务端是否还在 running。
     * 连续两次都不是 running 才动手，避免误伤真实生成。
     */
    async watchdog(force = false) {
        if (!enabled()) return;
        if (!Backend.available('0.8.2')) return;
        try {
            if (!document.body.dataset.generating) return;
            const pending = readPending();
            if (!pending?.id) return;
            // 别的聊天的 pending 不能拿来判断「当前这次」是否卡住
            if (pending.chatId && pending.chatId !== String(SillyTavern.getContext().chatId || '')) return;
            if (Date.now() - Number(pending.startedAt || 0) < 10000) return;
            if (this._watchBusy) return;
            this._watchBusy = true;

            let data = null;
            try {
                const headers = await getHeaders();
                const response = await fetch(`/api/plugins/tavern-tools/generation/get?id=${encodeURIComponent(pending.id)}`, { headers });
                if (response.ok) data = await response.json();
            } catch { /* 取不到就下次再说 */ } finally {
                this._watchBusy = false;
            }
            if (data?.status === 'running') {
                this._stuck = 0;
                return;
            }
            // 只有拿到明确的服务端结论才累加：插件的 404/500、反代 502、响应不是 JSON 时
            // data 都是 null —— 那不是「没在生成」，把真实生成误杀掉的代价远大于晚复位几秒。
            const settled = Boolean(data && data.ok === true && ['ok', 'error', 'stopped'].includes(data.status));
            if (!settled) return;
            this._stuck = (this._stuck || 0) + 1;
            if (!(this._stuck >= 2 || (force && this._stuck >= 1))) return;

            console.warn('[stmd-resume] 前端卡在生成中，按服务端状态强制恢复');
            this._stuck = 0;
            const ctx = SillyTavern.getContext();
            try { ctx.stopGeneration?.(); } catch { /* ignore */ }
            // activateSendButtons 是酒馆里唯一会把「生成中」整套状态复位的地方
            try { ctx.activateSendButtons?.(); } catch { /* ignore */ }
            this._retry = 0;
            void this.recover();
        } catch { /* 看门狗自己不能抛 */ }
    },

    /** 回来时检查：后台那次生成有没有内容。 */
    async recover() {
        // 用户关掉这个功能后就不该再往聊天里补内容：卸载 fetch 包装只停止代理，
        // 恢复入口在 init 里是常驻监听，必须自己判开关（否则切后台回来仍会 push）。
        if (!enabled()) return;
        // 没确认有后端就不查：这些接口都不存在，只会白打 404
        if (!Backend.available('0.8.2')) return;
        // 并发锁：recover 有 5 个入口（init / 切回前台 / 换聊天 / 看门狗 / 自己的 3s 重试），
        // 同一瞬间进来两次会各自读到「还没恢复过」，于是同一条回复被 push 两遍、saveChat 两次。
        if (this._recovering) return;
        this._recovering = true;
        try {
            const headers = await getHeaders();
            const ctx = SillyTavern.getContext();
            const chatId = String(ctx.chatId || '');
            // 还没打开任何聊天（欢迎页 / 角色列表）时什么都不做。
            // 酒馆在「没有当前角色」时执行 reloadCurrentChat() 会走 resetChatState()，
            // 聊天区被换成「你删除了一个角色或聊天，出于安全原因返回了这里」的安全提示。
            if (!chatId || !ctx.chat?.length) return;
            let data = null;

            const pending = readPending();
            // 旧格式（没有 chatId）或别的聊天的 pending 不拿来用：宁可走「最新捕获」兜底或让用户手动补，
            // 也不能把别的聊天的旧回复自动合并进当前聊天。
            let pendingHere = pending?.id && pending.chatId === chatId ? pending : null;
            if (pendingHere) {
                // 防呆：最后一条已经是更新的 user 消息（发送时间晚于 pending.startedAt）
                // → 这是上一次生成留下的旧 pending（新请求还没写新 id），不能当成这次的。
                const tail = ctx.chat[ctx.chat.length - 1];
                const sentAt = tail?.is_user ? Date.parse(String(tail.send_date || '')) : 0;
                if (sentAt && !(Number(pendingHere.startedAt) >= sentAt)) pendingHere = null;
            }
            if (pendingHere?.id) {
                const response = await fetch(`/api/plugins/tavern-tools/generation/get?id=${encodeURIComponent(pendingHere.id)}`, { headers });
                if (response.ok) data = await response.json();
            }
            // pending 丢了也能恢复：取当前聊天最新一条捕获（服务端每聊天只留最新）
            if (!data && chatId) {
                const response = await fetch(`/api/plugins/tavern-tools/generation/latest?chat=${encodeURIComponent(chatId)}`, { headers });
                if (response.ok) data = await response.json();
            }
            // 服务端被动捕获是按角色名索引的：chatId 查不到再按角色名查一次
            if (!data && chatId) {
                const name2 = String(SillyTavern.getContext().name2 || '');
                if (name2) {
                    const response = await fetch(`/api/plugins/tavern-tools/generation/latest?chat=${encodeURIComponent(name2)}`, { headers });
                    if (response.ok) data = await response.json();
                }
            }
            if (!data?.ok) return;

            if (data.status === 'running') {
                this._retry = (this._retry || 0) + 1;
                if (this._retry <= 40) setTimeout(() => void this.recover(), 3000);
                return;
            }
            this._retry = 0;
            // running 还没吐字时也要继续轮询，所以长度判断放在 running 分支之后
            if (!data.text || data.text.length < 4) return;
            // 同一条捕获只处理一次；太旧的不再处理——否则每次切回页面都会重放上一轮的旧内容
            if (alreadyRecovered(data.id)) return;
            if (data.finishedAt && Date.now() - data.finishedAt > RECOVER_WINDOW_MS) {
                markRecovered(data.id);
                return;
            }
            if (['error', 'stopped'].includes(data.status)) {
                markRecovered(data.id);
                consumePending(data.id);
                return;
            }
            if (data.persisted) {
                // 老版本后端会替我们把回复写进聊天文件；现在的后端只存捕获（单一写入者），
                // 这个分支只是给还没升级的后端留的兼容路径。
                consumePending(data.id);
                const chat = ctx.chat || [];
                const last = chat[chat.length - 1];
                console.debug('[stmd-resume] persisted', {
                    id: data.id, len: data.text.length, lastLen: String(last?.mes || '').length, gen: isGenerating(), chatId,
                });
                // 服务端已经写进聊天文件：内存里已经有这条就不用再动
                if (last && String(last.mes || '') === data.text) {
                    markRecovered(data.id);
                    return;
                }
                // 正在生成时不打断，也不标记：下次切回来还能再试
                if (isGenerating()) return;
                // reloadCurrentChat 会丢掉输入框里还没发的字：先存后放
                const draft = String(document.querySelector('#send_textarea')?.value || '');
                try { await ctx.reloadCurrentChat?.(); } catch { /* ignore */ }
                if (draft) putIntoInput(draft);
                markRecovered(data.id);
                toast('后台生成已完成，已从聊天记录同步', []);
                return;
            }

            // 聊天文件只有浏览器写（酒馆保存时整份重写）：这里把捕获合并进内存，再统一保存一次。
            const chat = ctx.chat || [];
            const last = chat[chat.length - 1];
            const shown = String(last?.mes || '');
            // 内存里已经是同一段内容（比如页面重开后读到的就是服务端追加的那条）：无事可做
            if (last && shown === data.text) {
                consumePending(data.id);
                markRecovered(data.id);
                return;
            }
            if (isGenerating()) {
                try { ctx.stopGeneration?.(); } catch { /* ignore */ }
            }
            // 只在「这条捕获就是本浏览器发起的那一条」时自动合并；换设备 / pending 被覆盖时
            // 交给用户点按钮，免得把几小时前的旧回复插进已经聊远了的话题。
            const ours = Boolean(pendingHere?.id) && pendingHere.id === data.id;
            if (!ours) {
                toast(`后台生成完成（${data.text.length} 字），回来补上：`, [
                    ['复制', () => void copyText(data.text)],
                    ['放入输入框', () => putIntoInput(data.text)],
                ]);
                consumePending(data.id);
                markRecovered(data.id);
                return;
            }
            // 流式生成一开始会放一条正文是 "..." 的占位消息。以前这里不把 "..." 当成空，
            // 「还没收到第一个字就切后台」回来就永远自动补不上，只弹一个 toast。
            const placeholderOnly = shown === '...';
            if (last && last.is_user !== true && (shown.length === 0 || placeholderOnly || data.text.startsWith(shown))) {
                last.mes = data.text;
                // 占位时 swipes 里还存着 "..." 或半截文本：一起更新，之后点滑动 / 重生成才不会退回占位内容。
                try {
                    if (Array.isArray(last.swipes)) {
                        const at = Number.isInteger(last.swipe_id) ? last.swipe_id : 0;
                        last.swipes[at] = data.text;
                    }
                } catch { /* swipes 结构不认识就只改正文 */ }
                const lastEl = document.querySelector('#chat .mes.last_mes .mes_text');
                if (lastEl) {
                    // 不能直接 textContent：那会把 Markdown / 代码围栏 / 前端卡的 HTML 全拍成纯文本，
                    // 表现就是最新一条「以前好好的、后台回来变成一堆 <div>」。按酒馆自己的
                    // messageFormatting 重渲染，渲染器才能继续把代码块变成卡。
                    let formatted = '';
                    try {
                        if (typeof ctx.messageFormatting === 'function') {
                            formatted = ctx.messageFormatting(
                                data.text, last.name, last.is_system, last.is_user, chat.length - 1,
                            );
                        }
                    } catch { /* 回退纯文本 */ }
                    if (formatted) lastEl.innerHTML = formatted;
                    else lastEl.textContent = data.text;
                }
                // 让渲染器重新扫这条（MESSAGE_UPDATED 会作废旧的流式视图并重算）
                try {
                    const updated = ctx.eventTypes?.MESSAGE_UPDATED || 'message_updated';
                    void ctx.eventSource?.emit?.(updated, chat.length - 1);
                } catch { /* ignore */ }
                try { await ctx.saveChat?.(); } catch { /* ignore */ }
                consumePending(data.id);
                markRecovered(data.id);
                toast(`后台生成已完成，已补全（${data.text.length} 字）`, []);
                return;
            }
            if (last && last.is_user === true) {
                try {
                    // 注意：酒馆的 addOneMessage() 只负责渲染，**不会**把消息塞进 chat 数组
                    // （源码原话：Callers push the new message to chat before calling addOneMessage）。
                    // 之前这里漏了这一步，结果 toast 说「已追加一条」、文件却一个字没变。
                    const message = {
                        name: ctx.name2 || 'assistant',
                        is_user: false,
                        is_system: false,
                        send_date: new Date().toISOString(),
                        mes: data.text,
                        extra: {},
                    };
                    chat.push(message);
                    try { ctx.addOneMessage(message); } catch { /* 渲染失败也要保存 */ }
                    // 合并完由浏览器统一保存这一次（聊天文件的唯一写入者）
                    await ctx.saveChat?.();
                    consumePending(data.id);
                    markRecovered(data.id);
                    toast(`后台生成已完成，已追加一条（${data.text.length} 字）`, []);
                    return;
                } catch { /* fallthrough */ }
            }
            toast(`后台生成完成（${data.text.length} 字），回来补上：`, [
                ['复制', () => void copyText(data.text)],
                ['放入输入框', () => putIntoInput(data.text)],
            ]);
            consumePending(data.id);
            markRecovered(data.id);
        } catch { /* 取不到就下次再说 */ } finally {
            this._recovering = false;
        }
    },
};

// 设为可挂载模块：有后端（>=0.8.2）且用户开启「后台生成恢复」时，才挂 fetch 包装。
FeatureHost.registerFeature({
    id: 'resumeGen',
    needs: { minVersion: '0.8.2', cap: 'generation' },
    isEnabled: () => enabled(),
    mount: installFetchWrapper,
    unmount: unmountFetchWrapper,
});
