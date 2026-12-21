/**
 * 查看提示词：在魔法棒菜单里打开，发一条 ST 的 dry-run 虚拟请求，
 * 只组装提示词、不请求模型；把最终会发送的 messages 显示出来。
 *
 * 不依赖酒馆助手；捕获的是 ST 1.20.1 的 GENERATE_AFTER_DATA：
 *   - 包含提示词管理与各扩展在 prompt 上做的最终修改（含 ChatSquash）；
 *   - dryRun=true 时 Generate 在发请求前 return，不会调用模型。
 */

const OVERLAY_ID = 'stmd-prompt-viewer';
const STYLE_ID = 'stmd-prompt-viewer-style';
const MENU_ID = 'stmd_prompt_viewer_open';

const STYLE_TEXT = `
#${OVERLAY_ID} {
    --stmd-pv-surface: rgb(from var(--SmartThemeChatTintColor) r g b / 1);
    --stmd-pv-raised: color-mix(in srgb, var(--SmartThemeBodyColor) 7%, var(--stmd-pv-surface));
    --stmd-pv-raised-hover: color-mix(in srgb, var(--SmartThemeBodyColor) 16%, var(--stmd-pv-surface));
    --stmd-pv-line: color-mix(in srgb, var(--SmartThemeBodyColor) 24%, transparent);

    position: fixed;
    inset: 0;
    z-index: 10060;
    display: flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    padding: 16px;
    background: transparent;
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
}
#${OVERLAY_ID} .stmd-pv-dialog {
    width: min(920px, 100%);
    max-height: 100%;
    display: flex;
    flex-direction: column;
    gap: 8px;
    box-sizing: border-box;
    padding: 14px;
    border-radius: 12px;
    border: 1px solid var(--SmartThemeBorderColor);
    background: var(--stmd-pv-surface);
    color: var(--SmartThemeBodyColor);
    box-shadow: 0 18px 60px color-mix(in srgb, var(--SmartThemeBodyColor) 30%, transparent);
}
#${OVERLAY_ID} .stmd-pv-head,
#${OVERLAY_ID} .stmd-pv-toolbar,
#${OVERLAY_ID} .stmd-pv-actions {
    display: flex;
    align-items: center;
    gap: 8px;
}
#${OVERLAY_ID} .stmd-pv-head b { font-size: 1.08em; }
#${OVERLAY_ID} .stmd-pv-head small { opacity: .65; flex: 1; }
#${OVERLAY_ID} .stmd-pv-close {
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 1.3em;
    line-height: 1;
    padding: 2px 6px;
}
#${OVERLAY_ID} .stmd-pv-toolbar { flex-wrap: wrap; }
#${OVERLAY_ID} .stmd-pv-summary { flex: 1; min-width: 140px; font-size: .92em; opacity: .85; }
#${OVERLAY_ID} .stmd-pv-actions { flex: 0 0 auto; flex-wrap: wrap; justify-content: flex-end; }
#${OVERLAY_ID} .stmd-pv-actions .menu_button {
    /* ST 的 .menu_button 是 width:min-content；中文每个字之间都能换行，
       默认被压成 1 个字宽就竖排了。按钮恢复内容宽并禁止字间换行。 */
    flex: none;
    width: auto;
    white-space: nowrap;
    margin: 0;
    background: var(--stmd-pv-raised);
    color: var(--SmartThemeBodyColor);
    border-color: var(--stmd-pv-line);
}
#${OVERLAY_ID} .stmd-pv-actions .menu_button:hover:not(:disabled) {
    background: var(--stmd-pv-raised-hover);
}
#${OVERLAY_ID} .stmd-pv-actions .menu_button:disabled { opacity: .5; cursor: default; }
#${OVERLAY_ID} .stmd-pv-status { min-height: 1.3em; font-size: .92em; opacity: .85; }
#${OVERLAY_ID} .stmd-pv-list {
    overflow-y: auto;
    min-height: 60px;
    display: flex;
    flex-direction: column;
    gap: 6px;
}
#${OVERLAY_ID} .stmd-pv-row {
    flex: 0 0 auto;
    border: 1px solid var(--stmd-pv-line);
    border-radius: 8px;
    background: var(--stmd-pv-raised);
    overflow: hidden;
}
#${OVERLAY_ID} .stmd-pv-row-head {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
}
#${OVERLAY_ID} .stmd-pv-row-head:hover,
#${OVERLAY_ID} .stmd-pv-row-head:focus-visible {
    background: var(--stmd-pv-raised-hover);
    outline: none;
}
#${OVERLAY_ID} .stmd-pv-role {
    flex: none;
    color: var(--SmartThemeQuoteColor);
    font-weight: 600;
}
#${OVERLAY_ID} .stmd-pv-preview {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    opacity: .7;
    font-size: .9em;
}
#${OVERLAY_ID} .stmd-pv-meta { flex: none; font-size: .82em; opacity: .65; white-space: nowrap; }
#${OVERLAY_ID} .stmd-pv-caret { flex: none; transition: transform .15s ease; }
#${OVERLAY_ID} .stmd-pv-row.open .stmd-pv-caret { transform: rotate(90deg); }
#${OVERLAY_ID} .stmd-pv-content {
    margin: 0;
    padding: 10px 12px;
    border-top: 1px dashed var(--stmd-pv-line);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    word-break: break-word;
    font: inherit;
    line-height: 1.45;
}
#${OVERLAY_ID} .stmd-pv-content[hidden] { display: none; }
#${OVERLAY_ID} .stmd-pv-empty { padding: 10px 2px; opacity: .7; }
#${OVERLAY_ID} .stmd-pv-foot { font-size: .82em; opacity: .62; }
`;

function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_TEXT;
    (document.head || document.documentElement).appendChild(style);
}

function context() {
    return globalThis.SillyTavern?.getContext?.();
}

/** message.content 可能是字符串或 [{type:'text', text}, {type:'image_url', ...}]。 */
function contentToText(content) {
    if (typeof content === 'string') return content;
    if (content === null || content === undefined) return '';
    if (Array.isArray(content)) {
        const parts = [];
        for (const part of content) {
            if (typeof part === 'string') {
                parts.push(part);
            } else if (part && typeof part === 'object') {
                if (typeof part.text === 'string') parts.push(part.text);
                else if (part.type === 'image_url') parts.push('[图片]');
                else if (part.type === 'video_url') parts.push('[视频]');
                else parts.push(JSON.stringify(part, null, 2));
            }
        }
        return parts.join('\n\n');
    }
    try {
        return JSON.stringify(content, null, 2);
    } catch {
        return String(content);
    }
}

function messageToText(message) {
    const parts = [contentToText(message?.content)];
    if (message?.tool_calls?.length) {
        parts.push(`[工具调用]\n${JSON.stringify(message.tool_calls, null, 2)}`);
    }
    if (message?.tool_call_id) parts.push(`[tool_call_id] ${message.tool_call_id}`);
    return parts.filter(Boolean).join('\n\n');
}

function previewOf(text) {
    const oneLine = String(text || '').replace(/\s+/g, ' ').trim();
    if (!oneLine) return '（空内容）';
    return oneLine.length > 100 ? `${oneLine.slice(0, 100)}…` : oneLine;
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        } catch {
            return false;
        }
    }
}

function toast(message, type = 'success') {
    try {
        globalThis.toastr?.[type]?.(message);
    } catch { /* ignore */ }
}

export const PromptViewer = {
    name: 'prompt_viewer',
    _bound: false,
    _overlay: null,
    _dialog: null,
    _list: null,
    _summary: null,
    _status: null,
    _refreshBtn: null,
    _toggleAllBtn: null,
    _copyAllBtn: null,
    _rows: [],
    _seq: 0,
    _loading: false,
    _menuTimer: 0,
    _menuAttempts: 0,
    _viewportHandler: null,

    init() {
        globalThis.__stmdPromptViewer = this;
        ensureStyle();
        if (this._bound) return;
        this._bound = true;
        this._installMenu();
        document.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target?.closest?.(`#${MENU_ID}`)) return;
            event.preventDefault();
            this.open();
        });
        document.addEventListener('keydown', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            if (!target?.closest?.(`#${MENU_ID}`)) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            this.open();
        });
    },

    _installMenu() {
        if (this.ensureMenuEntry()) return;
        if (this._menuTimer) return;
        this._menuTimer = globalThis.setInterval?.(() => {
            this._menuAttempts += 1;
            if (this.ensureMenuEntry() || this._menuAttempts >= 60) {
                globalThis.clearInterval?.(this._menuTimer);
                this._menuTimer = 0;
            }
        }, 500);
        // 清掉 setInterval 返回的 0？浏览器里不会为 0，下面这个分支只是给测试环境留的。
        if (!this._menuTimer) this._menuTimer = 1;
    },

    ensureMenuEntry() {
        const menu = document.getElementById('extensionsMenu');
        if (!menu) return false;
        if (document.getElementById(MENU_ID)) return true;
        const wrap = document.createElement('div');
        wrap.className = 'extension_container';
        const item = document.createElement('div');
        item.id = MENU_ID;
        item.className = 'list-group-item flex-container flexGap5 interactable';
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        item.title = '查看当前发送的提示词（虚拟请求，不会发给 AI）';
        const icon = document.createElement('div');
        icon.className = 'fa-fw fa-solid fa-file-invoice extensionsMenuExtensionButton';
        const label = document.createElement('span');
        label.textContent = '查看提示词';
        item.append(icon, label);
        wrap.append(item);
        menu.append(wrap);
        return true;
    },

    open() {
        if (this._overlay) {
            this._dialog?.focus?.();
            return;
        }
        ensureStyle();
        const overlay = document.createElement('div');
        overlay.id = OVERLAY_ID;
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-label', '查看提示词');
        overlay.innerHTML = `
            <div class="stmd-pv-dialog" tabindex="-1">
                <div class="stmd-pv-head">
                    <i class="fa-solid fa-file-invoice"></i>
                    <b>查看提示词</b>
                    <small>虚拟请求 · 不会发给 AI</small>
                    <button type="button" class="stmd-pv-close" title="关闭 (Esc)" aria-label="关闭">×</button>
                </div>
                <div class="stmd-pv-toolbar">
                    <div class="stmd-pv-summary">正在组装提示词…</div>
                    <div class="stmd-pv-actions">
                        <button type="button" class="menu_button" data-pv-action="refresh">刷新</button>
                        <button type="button" class="menu_button" data-pv-action="toggle-all">展开全部</button>
                        <button type="button" class="menu_button" data-pv-action="copy-all">复制全部</button>
                    </div>
                </div>
                <div class="stmd-pv-status" aria-live="polite"></div>
                <div class="stmd-pv-list"></div>
                <div class="stmd-pv-foot">dry-run：只组装当前提示词，不会调用模型，也不会写入聊天。</div>
            </div>`;
        document.body.appendChild(overlay);
        this._overlay = overlay;
        this._dialog = overlay.querySelector('.stmd-pv-dialog');
        this._list = overlay.querySelector('.stmd-pv-list');
        this._summary = overlay.querySelector('.stmd-pv-summary');
        this._status = overlay.querySelector('.stmd-pv-status');
        this._refreshBtn = overlay.querySelector('[data-pv-action="refresh"]');
        this._toggleAllBtn = overlay.querySelector('[data-pv-action="toggle-all"]');
        this._copyAllBtn = overlay.querySelector('[data-pv-action="copy-all"]');
        this._rows = [];
        this._loading = false;
        this._seq += 1;

        overlay.addEventListener('click', (event) => {
            if (event.target === overlay) this.close();
        });
        overlay.querySelector('.stmd-pv-close')?.addEventListener('click', () => this.close());
        this._refreshBtn?.addEventListener('click', () => void this.refresh());
        this._toggleAllBtn?.addEventListener('click', () => this.toggleAll());
        this._copyAllBtn?.addEventListener('click', () => void this.copyAll());
        this._list?.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            const head = target?.closest?.('.stmd-pv-row-head');
            if (!head) return;
            this.toggleRow(head.closest('.stmd-pv-row'), !head.closest('.stmd-pv-row')?.classList.contains('open'));
        });
        overlay.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                this.close();
            }
        });
        this._syncToVisualViewport();
        this._viewportHandler = () => this._syncToVisualViewport();
        globalThis.visualViewport?.addEventListener('resize', this._viewportHandler);
        globalThis.visualViewport?.addEventListener('scroll', this._viewportHandler);
        globalThis.addEventListener?.('resize', this._viewportHandler);
        this._dialog.focus();
        void this.refresh();
    },

    /** 手机键盘 / 动态地址栏会缩 visualViewport；整个固定遮罩跟着可见区域走。 */
    _syncToVisualViewport() {
        const overlay = this._overlay;
        const vv = globalThis.visualViewport;
        if (!overlay || !vv) return;
        overlay.style.top = `${vv.offsetTop}px`;
        overlay.style.left = `${vv.offsetLeft}px`;
        overlay.style.width = `${vv.width}px`;
        overlay.style.height = `${vv.height}px`;
        overlay.style.right = 'auto';
        overlay.style.bottom = 'auto';
    },

    close() {
        this._seq += 1;
        if (this._viewportHandler) {
            globalThis.visualViewport?.removeEventListener('resize', this._viewportHandler);
            globalThis.visualViewport?.removeEventListener('scroll', this._viewportHandler);
            globalThis.removeEventListener?.('resize', this._viewportHandler);
            this._viewportHandler = null;
        }
        this._overlay?.remove();
        this._overlay = null;
        this._dialog = null;
        this._list = null;
        this._summary = null;
        this._status = null;
        this._refreshBtn = null;
        this._toggleAllBtn = null;
        this._copyAllBtn = null;
        this._rows = [];
        this._loading = false;
    },

    _setBusy(busy, text = '') {
        this._loading = busy;
        if (this._refreshBtn) {
            this._refreshBtn.disabled = busy;
            this._refreshBtn.textContent = busy ? '正在模拟…' : '刷新';
        }
        if (this._summary) this._summary.textContent = text || (busy ? '正在组装提示词…' : '');
        if (this._status) this._status.textContent = busy ? '正在发送虚拟请求，捕获提示词…（不会调用模型）' : '';
        if (this._overlay) this._overlay.setAttribute('aria-busy', busy ? 'true' : 'false');
    },

    _renderRows(rows, totalTokens) {
        this._rows = rows;
        if (!this._list) return;
        this._list.replaceChildren();
        if (this._summary) {
            this._summary.textContent = totalTokens === null
                ? `${rows.length} 条消息`
                : `${rows.length} 条消息 · 约 ${totalTokens} tokens`;
        }
        if (this._toggleAllBtn) this._toggleAllBtn.textContent = '展开全部';
        if (!rows.length) {
            const empty = document.createElement('div');
            empty.className = 'stmd-pv-empty';
            empty.textContent = '没有捕获到提示词。请先打开一个角色聊天后再试。';
            this._list.append(empty);
            return;
        }
        rows.forEach((row, index) => {
            const item = document.createElement('div');
            item.className = 'stmd-pv-row';
            const head = document.createElement('button');
            head.type = 'button';
            head.className = 'stmd-pv-row-head';
            head.dataset.pvIndex = String(index);
            head.setAttribute('aria-expanded', 'false');
            const role = document.createElement('span');
            role.className = 'stmd-pv-role';
            role.textContent = row.role;
            const preview = document.createElement('span');
            preview.className = 'stmd-pv-preview';
            preview.textContent = previewOf(row.content);
            const meta = document.createElement('span');
            meta.className = 'stmd-pv-meta';
            meta.textContent = row.tokens === null ? '' : `${row.tokens} tokens`;
            const caret = document.createElement('i');
            caret.className = 'fa-solid fa-chevron-right stmd-pv-caret';
            head.append(role, preview, meta, caret);
            const content = document.createElement('pre');
            content.className = 'stmd-pv-content';
            content.hidden = true;
            content.textContent = row.content || '（空内容）';
            item.append(head, content);
            this._list.append(item);
        });
    },

    async refresh() {
        if (!this._overlay || this._loading) return;
        const ctx = context();
        if (!ctx?.generate || !ctx.eventSource || !ctx.eventTypes?.GENERATE_AFTER_DATA) {
            this._status && (this._status.textContent = '拿不到酒馆上下文，无法查看提示词。');
            return;
        }
        if (typeof ctx.isGenerating === 'function' && ctx.isGenerating()) {
            this._summary && (this._summary.textContent = '当前正在生成回复');
            this._status && (this._status.textContent = '请等这次生成结束后，再点「刷新」。');
            return;
        }
        const seq = ++this._seq;
        this._setBusy(true);
        const eventName = ctx.eventTypes.GENERATE_AFTER_DATA;
        let captured = null;
        const capture = (data, dryRun) => {
            if (dryRun) captured = data;
        };
        ctx.eventSource.on(eventName, capture);
        try {
            await ctx.generate('normal', {}, true);
        } catch (error) {
            if (seq !== this._seq || !this._overlay) return;
            this._setBusy(false, '捕获失败');
            this._status && (this._status.textContent = String(error?.message || error));
            return;
        } finally {
            try { ctx.eventSource.removeListener(eventName, capture); } catch { /* ignore */ }
        }
        if (seq !== this._seq || !this._overlay) return;
        const prompt = captured?.prompt;
        const source = Array.isArray(prompt) ? prompt : (typeof prompt === 'string' ? [{ role: 'prompt', content: prompt }] : []);
        if (!source.length) {
            this._setBusy(false, '没有可查看的提示词');
            this._status && (this._status.textContent = '请先打开一个角色聊天；dry-run 需要当前角色与提示词上下文。');
            this._renderRows([], null);
            return;
        }
        const rows = source.map((message) => ({
            role: String(message?.role || 'unknown'),
            content: messageToText(message),
            tokens: null,
        }));
        let total = null;
        if (typeof ctx.getTokenCountAsync === 'function') {
            try {
                const counts = await Promise.all(rows.map((row) => ctx.getTokenCountAsync(row.content)));
                if (counts.every((count) => Number.isFinite(Number(count)))) {
                    rows.forEach((row, index) => { row.tokens = Number(counts[index]); });
                    total = rows.reduce((sum, row) => sum + (row.tokens || 0), 0);
                }
            } catch { /* 统计失败不影响查看内容 */ }
        }
        if (seq !== this._seq || !this._overlay) return;
        this._setBusy(false, '');
        this._renderRows(rows, total);
        if (this._status) this._status.textContent = '已捕获当前提示词（没有调用模型）。';
    },

    toggleRow(row, open) {
        if (!row) return;
        row.classList.toggle('open', open);
        const head = row.querySelector('.stmd-pv-row-head');
        const content = row.querySelector('.stmd-pv-content');
        head?.setAttribute('aria-expanded', String(open));
        if (content) content.hidden = !open;
    },

    toggleAll() {
        if (!this._list) return;
        const rows = [...this._list.querySelectorAll('.stmd-pv-row')];
        const expand = rows.some((row) => !row.classList.contains('open'));
        rows.forEach((row) => this.toggleRow(row, expand));
        if (this._toggleAllBtn) this._toggleAllBtn.textContent = expand ? '收起全部' : '展开全部';
    },

    async copyAll() {
        if (!this._rows.length) {
            toast('目前没有可复制的提示词', 'warning');
            return;
        }
        const text = this._rows.map((row, index) => `===== ${index + 1}. ${row.role} =====\n${row.content}`).join('\n\n');
        const ok = await copyText(text);
        toast(ok ? '已复制全部提示词' : '复制失败，请手动选中内容复制', ok ? 'success' : 'error');
    },
};
