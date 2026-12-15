/**
 * 小优化集「开发工具」：后端终端（黑框）+ 实时后端只读源码查看器。
 *
 * 这整块只在用户勾选「启用开发工具」时才由 Beta.js 动态 import；
 * 平时不加载这个 chunk、不发 /terminal/info、不加载源码列表、不创建任何终端子进程。
 * 每次页面刷新默认关闭（不写 localStorage）。
 */
export const Devtools = {
    _host: null,
    _terminalInfo: null,
    _terminalLoading: null,
    _terminalRunning: false,
    _codeFiles: null,
    _codeCurrent: null,
    _codeLoading: null,
    _codeUnavailable: false,
    _codeReq: 0,

    template() {
        return `
                            <details class="stmd-term" id="stmd_backend_terminal_box">
                                <summary class="stmd-term-summary">
                                    <span class="stmd-term-dot"></span>
                                    <span>后端终端（黑框）</span>
                                    <span class="stmd-term-platform" id="stmd_terminal_platform">检测中…</span>
                                </summary>
                                <div class="stmd-term-body">
                                    <div class="stmd-term-note">直接在这台后端机器上执行，当前目录 <span id="stmd_terminal_cwd">…</span>。仅管理员账户可用；命令权限等同运行酒馆的账号。</div>
                                    <pre class="stmd-term-output" id="stmd_terminal_output"></pre>
                                    <div class="stmd-term-row">
                                        <span class="stmd-term-prompt" id="stmd_terminal_prompt">$</span>
                                        <textarea id="stmd_terminal_input" rows="1" spellcheck="false" autocomplete="off" placeholder="输入命令，Ctrl+Enter 发送"></textarea>
                                        <button type="button" id="stmd_terminal_send">发送</button>
                                    </div>
                                    <div class="stmd-term-meta" id="stmd_terminal_meta"></div>
                                </div>
                            </details>
                            <details class="stmd-codebox" id="stmd_backend_code_box">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>实时后端</span>
                                    <span class="stmd-code-sub" id="stmd_code_version">点开读取</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">只读查看 SillyTavern 当前安装目录里的服务端源码（server.js、src/** 等，每次从磁盘读取）。仅管理员账户可用；不含 data、config、secrets、public 前端。</div>
                                    <div class="stmd-code-tools">
                                        <select id="stmd_code_file" aria-label="选择后端源码文件"></select>
                                        <button type="button" id="stmd_code_refresh">刷新</button>
                                    </div>
                                    <div class="stmd-code-meta" id="stmd_code_meta"></div>
                                    <pre class="stmd-code-view" id="stmd_code_view"></pre>
                                </div>
                            </details>`;
    },

    mount(host) {
        if (this._host) return;
        this._host = host;
        const slot = document.getElementById('stmd_devtools_slot');
        if (!slot) return;
        slot.innerHTML = this.template();
        this.bind();
        const terminalBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_terminal_box'));
        if (terminalBox) terminalBox.open = true;
        void this.ensureTerminalInfo();
    },

    bind() {
        const terminalSend = document.getElementById('stmd_terminal_send');
        if (terminalSend && terminalSend.dataset.bound !== '1') {
            terminalSend.dataset.bound = '1';
            terminalSend.addEventListener('click', () => { void this.sendTerminalCommand(); });
            document.getElementById('stmd_terminal_input')?.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    // 别让 Ctrl+Enter 冒泡到酒馆的全局快捷键（它会把最后一条消息“重新生成”）。
                    event.stopImmediatePropagation();
                    void this.sendTerminalCommand();
                }
            });
        }
        const codeRefresh = document.getElementById('stmd_code_refresh');
        if (codeRefresh && codeRefresh.dataset.bound !== '1') {
            codeRefresh.dataset.bound = '1';
            codeRefresh.addEventListener('click', () => { void this.ensureCodeList(true); });
            const codeSelect = /** @type {HTMLSelectElement | null} */ (document.getElementById('stmd_code_file'));
            codeSelect?.addEventListener('change', () => {
                this._codeCurrent = codeSelect.value;
                void this.loadCodeFile();
            });
            const codeBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_code_box'));
            codeBox?.addEventListener('toggle', () => {
                if (!codeBox.open) return;
                if (this._codeFiles) void this.loadCodeFile();
                else void this.ensureCodeList();
            });
        }
    },

    /** 读取后端终端信息（平台、shell、工作目录）。 */
    async ensureTerminalInfo() {
        if (this._terminalInfo) {
            if (this._terminalInfo.available !== false) this.renderTerminalInfo();
            return this._terminalInfo;
        }
        if (this._terminalLoading) return this._terminalLoading;
        this._terminalLoading = (async () => {
            try {
                const result = await this._host.fetchJson('/api/plugins/tavern-tools/terminal/info', { method: 'GET' });
                if (result.status === 200 && result.body?.ok) {
                    this._terminalInfo = result.body;
                    this.renderTerminalInfo();
                    return result.body;
                }
                if (result.status === 403) {
                    this._terminalInfo = { available: false, admin: false, reason: 'admin-only' };
                    const platform = document.getElementById('stmd_terminal_platform');
                    if (platform) platform.textContent = '无权限';
                } else {
                    this._terminalInfo = { available: false, reason: result.status === 404 ? 'old-backend' : 'offline' };
                    const platform = document.getElementById('stmd_terminal_platform');
                    if (platform) platform.textContent = result.status === 404 ? '旧后端' : '不可用';
                }
                return this._terminalInfo;
            } catch {
                return null;
            } finally {
                this._terminalLoading = null;
            }
        })();
        return this._terminalLoading;
    },

    renderTerminalInfo() {
        const info = this._terminalInfo;
        if (!info || info.available === false) return;
        const platform = document.getElementById('stmd_terminal_platform');
        if (platform) platform.textContent = info.label || info.platform || '';
        const cwd = document.getElementById('stmd_terminal_cwd');
        if (cwd) cwd.textContent = info.cwd || '';
        const prompt = document.getElementById('stmd_terminal_prompt');
        if (prompt) prompt.textContent = info.prompt || '$';
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('stmd_terminal_input'));
        if (input) input.placeholder = '输入命令，Ctrl+Enter 发送';
        const output = document.getElementById('stmd_terminal_output');
        if (output && !output.textContent) {
            output.textContent = `${info.label || '后端'} · ${info.cwd || ''}\n输入命令后点「发送」（Ctrl+Enter 也行）。\n`;
        }
    },

    async sendTerminalCommand() {
        if (this._terminalRunning) return;
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('stmd_terminal_input'));
        const send = document.getElementById('stmd_terminal_send');
        const output = document.getElementById('stmd_terminal_output');
        const meta = document.getElementById('stmd_terminal_meta');
        const command = String(input?.value || '').trim();
        if (!command) { input?.focus(); return; }
        this._terminalRunning = true;
        if (send) send.disabled = true;
        if (meta) meta.textContent = '运行中…';
        const prompt = this._terminalInfo?.prompt || '$';
        const append = (text) => {
            if (!output) return;
            output.textContent += text;
            output.scrollTop = output.scrollHeight;
        };
        append(`\n${prompt} ${command}\n`);
        if (input) input.value = '';
        try {
            const result = await this._host.fetchJson('/api/plugins/tavern-tools/terminal/run', {
                method: 'POST', body: JSON.stringify({ command }), timeoutMs: 125000,
            });
            const body = result.body;
            if (!result.status || result.status === 502 || result.status === 503 || result.status === 504) {
                // 重启命令会连当前酒馆进程一起杀掉；nginx 在重启窗口返回 502，fetch 也可能直接断。
                // 这些都不要当失败：等后端回来，然后自动重新获取状态。
                append(`\n[连接中断（${result.status || '无响应'}）：后端可能在重启，等它回来…]\n`);
                if (meta) meta.textContent = '等待后端重启…';
                await this.waitForTerminalBackend();
                return;
            }
            if (!body) {
                append(`\n[HTTP ${result.status}：后端没有返回可读结果]\n`);
                if (meta) meta.textContent = '失败';
                return;
            }
            if (result.status === 409) {
                append('\n[上一条命令还在运行]\n');
                if (meta) meta.textContent = '忙';
                return;
            }
            if (result.status !== 200) {
                append(`\n[HTTP ${result.status}：${body.reason || ''}]\n`);
                if (meta) meta.textContent = '失败';
                return;
            }
            if (body.stdout) append(String(body.stdout).replace(/\n?$/, '\n'));
            if (body.stderr) append(String(body.stderr).replace(/\n?$/, '\n'));
            if (!body.stdout && !body.stderr) append('(无输出)\n');
            if (body.timedOut) append(`\n[超时 ${Math.round((Number(body.durationMs) || 0) / 1000)}s，进程已终止]\n`);
            else if (body.error) append(`\n[${body.error}]\n`);
            else append(`\n[退出码 ${body.exitCode ?? '?'} · ${((Number(body.durationMs) || 0) / 1000).toFixed(1)}s]\n`);
            if (body.truncated) append('[输出过长，已截断]\n');
            if (meta) meta.textContent = body.ok ? '完成' : (body.timedOut ? '超时' : '有错误');
            if (!body.timedOut) await this.checkTerminalBackendAfterCommand(command);
        } catch (error) {
            append(`\n[终端请求出错：${error?.message || error}]\n`);
            if (meta) meta.textContent = '出错';
        } finally {
            this._terminalRunning = false;
            if (send) send.disabled = false;
            input?.focus();
        }
    },

    /** 重启类命令可能在返回后才让酒馆断线：稍等一下，确认后端还在或已回来。 */
    async checkTerminalBackendAfterCommand(command) {
        if (!/\b(restart|reboot|reload|stop|start|kill|st-ctl\.sh|supervisorctl|systemctl)\b|重启/i.test(command)) return;
        await new Promise((resolve) => setTimeout(resolve, 900));
        try {
            const response = await fetch('/api/plugins/tavern-tools/health', { cache: 'no-store' });
            if (response.ok) return;
        } catch { /* 掉线：下面等重启回来 */ }
        await this.waitForTerminalBackend();
    },

    /** 等酒馆重启回来，然后让主面板重新探测全部状态，并重新取终端信息。 */
    async waitForTerminalBackend(maxMs = 90000) {
        const output = document.getElementById('stmd_terminal_output');
        const meta = document.getElementById('stmd_terminal_meta');
        const append = (text) => {
            if (!output) return;
            output.textContent += text;
            output.scrollTop = output.scrollHeight;
        };
        const started = Date.now();
        let health = null;
        while (Date.now() - started < maxMs) {
            try {
                const response = await fetch('/api/plugins/tavern-tools/health', { cache: 'no-store' });
                if (response.ok) {
                    health = await response.json().catch(() => null);
                    break;
                }
            } catch { /* 重启中连接会断，继续等 */ }
            await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        if (!health) {
            append(`\n[等待 ${Math.round(maxMs / 1000)}s 后端没有回来；如果这是停止命令，请手动启动酒馆后刷新页面]\n`);
            if (meta) meta.textContent = '后端未回来';
            return false;
        }
        append(`\n[后端已恢复 v${health.version || '?'}，正在重新获取状态…]\n`);
        if (meta) meta.textContent = '后端已恢复，刷新状态…';
        // 后端已经换成新进程：丢掉旧缓存的能力 / 源码目录 / 终端信息，再走一次完整探测。
        this._terminalInfo = null;
        this._codeFiles = null;
        this._codeCurrent = null;
        this._codeUnavailable = false;
        this._codeReq += 1;
        const codeVersion = document.getElementById('stmd_code_version');
        if (codeVersion) codeVersion.textContent = '点开读取';
        try { await this._host.probeAll({ force: true }); } catch { /* 探测错误留给面板状态 */ }
        await this.ensureTerminalInfo();
        append(`[状态已重新获取 · v${this._host.backendVersion() || health.version || '?'}]\n`);
        if (meta) meta.textContent = '重启完成，状态已刷新';
        return true;
    },

    /** 实时后端：列出当前安装目录里实际在跑的源码文件（只读、管理员专属）。 */
    async ensureCodeList(force = false) {
        if (this._codeLoading) return this._codeLoading;
        if (this._codeFiles && !force) return this._codeFiles;
        this._codeLoading = (async () => {
            try {
                const result = await this._host.fetchJson('/api/plugins/tavern-tools/code/list', { method: 'GET' });
                if (result.status !== 200 || !result.body?.ok) {
                    if (result.status === 404) this._codeUnavailable = true;
                    return null;
                }
                this._codeFiles = Array.isArray(result.body.files) ? result.body.files : [];
                const version = document.getElementById('stmd_code_version');
                if (version) {
                    version.textContent = result.body.scope === 'sillytavern'
                        ? `SillyTavern ${result.body.stVersion || '?'} · ${this._codeFiles.length} 个文件`
                        : `v${result.body.version || '?'} · ${this._codeFiles.length} 个文件`;
                }
                this.renderCodeFileSelect();
                await this.loadCodeFile();
                return this._codeFiles;
            } catch {
                return null;
            } finally {
                this._codeLoading = null;
            }
        })();
        return this._codeLoading;
    },

    renderCodeFileSelect() {
        const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('stmd_code_file'));
        if (!select) return;
        const files = this._codeFiles || [];
        if (!this._codeCurrent || !files.some((file) => file.path === this._codeCurrent)) {
            const preferred = files.find((file) => file.path === 'server.js');
            this._codeCurrent = preferred?.path || files[0]?.path || null;
        }
        select.replaceChildren(...files.map((file) => {
            const option = document.createElement('option');
            option.value = file.path;
            option.textContent = file.path;
            return option;
        }));
        if (this._codeCurrent) select.value = this._codeCurrent;
    },

    async loadCodeFile() {
        const select = /** @type {HTMLSelectElement | null} */ (document.getElementById('stmd_code_file'));
        if (select?.value) this._codeCurrent = select.value;
        const rel = this._codeCurrent;
        if (!rel) return;
        const view = document.getElementById('stmd_code_view');
        const meta = document.getElementById('stmd_code_meta');
        if (meta) meta.textContent = '读取中…';
        const req = ++this._codeReq;
        const result = await this._host.fetchJson(`/api/plugins/tavern-tools/code/file?path=${encodeURIComponent(rel)}`, { method: 'GET' });
        if (req !== this._codeReq) return;
        if (result.status === 200 && result.body?.ok) {
            if (view) view.textContent = result.body.content;
            if (meta) meta.textContent = `${result.body.path} · ${result.body.size} bytes · ${new Date(result.body.mtimeMs).toLocaleString()}${result.body.truncated ? ' · 已截断' : ''}`;
            return;
        }
        if (result.status === 404) {
            if (view) view.textContent = '';
            if (meta) meta.textContent = '文件不存在（可能刚被升级替换），点「刷新」重试。';
        } else if (result.status === 403) {
            this._codeUnavailable = true;
            if (view) view.textContent = '';
            if (meta) meta.textContent = '只有管理员账户可用。';
        } else if (view) {
            view.textContent = '';
            if (meta) meta.textContent = `读取失败（${result.body?.reason || result.status}）`;
        }
    },
};
