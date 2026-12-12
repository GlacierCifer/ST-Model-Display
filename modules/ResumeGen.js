/**
 * 后台生成恢复：把生成请求转到插件代理（服务端同时存一份文本），
 * 页面被切后台/被系统冻结、连接被拆掉后，回来时按 id 取回这段时间生成的内容。
 *
 * 参考 ChatGPT / AI SDK resumable streams 的做法：不依赖连接不断，依赖服务端存下来的数据。
 * 代理失败会自动回退到原地址，生成不受影响。
 */
const GEN_RE = /\/api\/backends\/(chat-completions|text-completions)\/generate/;
const PENDING_KEY = 'stmd.gen.pending';
const ENABLED_KEY = 'stmd.genproxy.enabled';
const PROXY = '/api/plugins/tavern-tools/gen-proxy';

let installed = false;

const uuid = () => (crypto.randomUUID?.() || `\\`);

const enabled = () => localStorage.getItem(ENABLED_KEY) !== '0';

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

function putIntoInput(text) {
    const textarea = document.querySelector('#send_textarea');
    if (!textarea) return false;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    return true;
}

export const ResumeGen = {
    init() {
        if (installed) return;
        installed = true;
        try { window.__stmdResumeGen = true; window.__stmdGenProxyEnabled = enabled(); } catch { /* ignore */ }
        // 上线探针：服务端日志能确认「页面加载了哪个版本、代理开没开」
        try {
            fetch('/api/plugins/tavern-tools/gen-ping?version=' + encodeURIComponent(window.__STMD_VERSION__ || '?')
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

        const original = window.fetch.bind(window);
        window.fetch = async (input, init = {}) => {
            const url = typeof input === 'string' ? input : input?.url;
            if (!url || !GEN_RE.test(url)) return original(input, init);
            // 诊断：让服务端知道「包装器真的看到了生成请求」以及当时的开关状态
            try { fetch('/api/plugins/tavern-tools/gen-ping?hit=gen&enabled=' + (enabled() ? '1' : '0'), { keepalive: true }).catch(() => {}); } catch { /* ignore */ }
            if (!enabled()) return original(input, init);

            const path = new URL(url, location.href).pathname;
            const id = uuid();
            const type = /chat-completions/.test(path) ? 'chat' : 'text';
            const target = `${PROXY}?target=${encodeURIComponent(path)}`;
            writePending({ id, target: path, startedAt: Date.now() });
            try {
                const ctx = SillyTavern.getContext();
            const character = ctx.characters?.[ctx.characterId];
            const headers = { ...(init.headers || {}), 'x-tt-gen-id': id, 'x-tt-capture-type': type };
            // 只带「存到哪个聊天文件」的索引；角色名等上下文 ST 的请求体里本来就有
            if (!ctx.groupId && ctx.chatId) {
                headers['x-tt-chat'] = String(ctx.chatId);
            }
                const response = await original(target, { ...init, headers });
                // 只有代理自己挂了（502）才回退原地址；4xx/5xx（含 429）原样交给酒馆
                if (response.status === 502 && !init?.signal?.aborted) {
                    writePending(null);
                    return original(input, init);
                }
                if (response.status >= 400) writePending(null);
                return response;
            } catch (error) {
                // 用户点停止 / 页面冻结导致的 AbortError：绝不能当代理失败去重发
                if (error?.name === 'AbortError' || init?.signal?.aborted) throw error;
                writePending(null);
                return original(input, init);
            }
        };

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') void this.recover();
        });
        // 上次被系统杀掉、重新打开页面的场景
        void this.recover();
    },

    /** 回来时检查：后台那次生成有没有内容。 */
    async recover() {
        let pending = readPending();
        try {
            const headers = await getHeaders();
            // pending 丢了（旧版本中止时会清掉）也能恢复：找最近 10 分钟内的一次捕获
            if (!pending?.id) {
                const list = await fetch('/api/plugins/tavern-tools/generation/list', { headers })
                    .then((r) => (r.ok ? r.json() : null)).catch(() => null);
                const recent = (list?.list || []).find((item) => Date.now() - (item.startedAt || 0) < 10 * 60 * 1000);
                if (!recent) return;
                pending = { id: recent.id };
            }
            const response = await fetch(`/api/plugins/tavern-tools/generation/get?id=${encodeURIComponent(pending.id)}`, { headers });
            if (!response.ok) return;
            const data = await response.json();
            if (!data?.ok || !data.text || data.text.length < 4) return;

            const last = document.querySelector('#chat .mes.last_mes .mes_text');
            const shown = last?.textContent || '';
            if (data.status === 'running') {
                // 回来时服务端可能还在生成：每 3 秒再看一次，最多 2 分钟
                this._retry = (this._retry || 0) + 1;
                if (this._retry <= 40) setTimeout(() => void this.recover(), 3000);
                return;
            }
            this._retry = 0;
            if (data.persisted) {
                // 服务端已经写进聊天文件：直接重载，等于「从服务端同步」
                writePending(null);
                try { await SillyTavern.getContext().reloadCurrentChat?.(); } catch { /* ignore */ }
                toast('后台生成已完成，已写入聊天记录', []);
                return;
            }
            if (['error', 'stopped'].includes(data.status)) { writePending(null); return; }
            if (data.text.length <= shown.length + 20) { writePending(null); return; }

            // 捕获已经结束但酒馆还停在「生成中」：把状态复位（切后台后常见）
            if (script.isGenerating?.()) {
                try { script.stopGeneration(); } catch { /* ignore */ }
            }
            // 最后一条是截断的前缀（或空占位）：用完整文本补全，等于“正常生成完”
            const ctx = SillyTavern.getContext();
            const chatMessages = ctx.chat || [];
            const lastMessage = chatMessages[chatMessages.length - 1];
            const canComplete = last && lastMessage && lastMessage.is_user !== true
                && (shown.trim().length < 10 || data.text.startsWith(shown.trim()));
            if (canComplete) {
                lastMessage.mes = data.text;
                last.textContent = data.text;
                try { void ctx.saveChat?.(); } catch { /* ignore */ }
                writePending(null);
                toast(`后台生成已完成，已补全最后一条消息（${data.text.length} 字）`, []);
                return;
            }
            toast(`后台生成完成（${data.text.length} 字），回来补上：`, [
                ['复制', () => void copyText(data.text)],
                ['放入输入框', () => putIntoInput(data.text)],
            ]);
            writePending(null);
        } catch { /* 取不到就下次再说 */ }
    },
};
