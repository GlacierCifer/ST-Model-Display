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
    _logLoading: null,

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
                            <details class="stmd-codebox" id="stmd_backend_log_box">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>实时后端</span>
                                    <span class="stmd-code-sub" id="stmd_log_source">点开读取</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">酒馆控制台（点 开始.bat 出来的那个黑框）的最近输出，只读。点击「刷新最新」重新读取；仅管理员账户可用。</div>
                                    <div class="stmd-code-tools">
                                        <button type="button" id="stmd_log_refresh">刷新最新</button>
                                    </div>
                                    <div class="stmd-code-meta" id="stmd_log_meta"></div>
                                    <pre class="stmd-code-view" id="stmd_log_view"></pre>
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
        const logRefresh = document.getElementById('stmd_log_refresh');
        if (logRefresh && logRefresh.dataset.bound !== '1') {
            logRefresh.dataset.bound = '1';
            logRefresh.addEventListener('click', () => { void this.refreshBackendLog(); });
            const logBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_log_box'));
            logBox?.addEventListener('toggle', () => {
                if (logBox.open) void this.refreshBackendLog();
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

    /** 等酒馆重启回来，然后让主面板重新探测全部状态，并重新取终端信息和日志。 */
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
        // 后端已经换成新进程：丢掉旧缓存的能力 / 终端信息，再走一次完整探测。
        this._terminalInfo = null;
        const logSource = document.getElementById('stmd_log_source');
        if (logSource) logSource.textContent = '点开读取';
        try { await this._host.probeAll({ force: true }); } catch { /* 探测错误留给面板状态 */ }
        await this.ensureTerminalInfo();
        const logBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_log_box'));
        if (logBox?.open) await this.refreshBackendLog();
        append(`[状态已重新获取 · v${this._host.backendVersion() || health.version || '?'}]\n`);
        if (meta) meta.textContent = '重启完成，状态已刷新';
        return true;
    },

    /**
     * 实时后端：转播酒馆控制台（开始.bat 那个黑框）的最近输出。
     * 展开或点「刷新最新」时重新请求，不轮询；后端读日志文件末尾（Windows 用插件加载后的 stdout/stderr 捕获）。
     */
    async refreshBackendLog() {
        if (this._logLoading) return this._logLoading;
        const view = document.getElementById('stmd_log_view');
        const meta = document.getElementById('stmd_log_meta');
        const source = document.getElementById('stmd_log_source');
        const button = /** @type {HTMLButtonElement | null} */ (document.getElementById('stmd_log_refresh'));
        if (button) button.disabled = true;
        if (meta) meta.textContent = '读取中…';
        this._logLoading = (async () => {
            try {
                const result = await this._host.fetchJson('/api/plugins/tavern-tools/log?lines=300', { method: 'GET', timeoutMs: 30000 });
                if (result.status === 200 && result.body?.ok) {
                    if (view) {
                        view.textContent = result.body.text || '(控制台暂时没有输出)';
                        view.scrollTop = view.scrollHeight;
                    }
                    const labels = Array.isArray(result.body.sources) ? result.body.sources.map((item) => item.label).filter(Boolean) : [];
                    if (source) source.textContent = labels.length ? labels.join(' + ') : '已读取';
                    if (meta) {
                        meta.textContent = `${new Date(result.body.fetchedAt || Date.now()).toLocaleTimeString()} 刷新 · 最近 ${result.body.lineCount ?? 300} 行`
                            + `${result.body.truncated ? ' · 已截断' : ''}${result.body.note ? ` · ${result.body.note}` : ''}`;
                    }
                    return true;
                }
                if (view) view.textContent = `读取失败（${result.body?.reason || result.status}）${result.body?.hint ? `\n${result.body.hint}` : ''}`;
                if (meta) meta.textContent = '读取失败';
                if (source) source.textContent = '读取失败';
                return false;
            } catch (error) {
                if (view) view.textContent = `读取失败：${error?.message || error}`;
                if (meta) meta.textContent = '读取失败';
                if (source) source.textContent = '读取失败';
                return false;
            } finally {
                this._logLoading = null;
                if (button) button.disabled = false;
            }
        })();
        return this._logLoading;
    },
};
