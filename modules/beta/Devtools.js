/**
 * 小优化集「开发工具」：后端终端（持久管道会话）+ 实时后端（酒馆控制台日志）。
 *
 * 这整块只在用户勾选「启用开发工具」时才由 Beta.js 动态 import；
 * 平时不加载这个 chunk、不发 /terminal/* 或 /log 请求、不创建任何终端子进程。
 * 每次页面刷新默认关闭（不写 localStorage）。
 */
import { t } from '../shared/messages.js';

const TERMINAL_IDLE_POLL_MS = 60_000;

export const Devtools = {
    _host: null,
    _terminalInfo: null,
    _terminalLoading: null,
    _terminalSending: false,
    _sessionId: null,
    _sessionOffset: 0,
    _sessionRunning: false,
    _sessionLastActivityAt: 0,
    _sessionPolling: null,
    _sessionPollTimer: null,
    _terminalReconnect: null,
    _terminalRestarting: false,
    _logLoading: null,
    _logPollMs: 0,
    _logPollTimer: null,

    template() {
        return `
                            <details class="stmd-term" id="stmd_backend_terminal_box">
                                <summary class="stmd-term-summary">
                                    <span class="stmd-term-dot"></span>
                                    <span>${t('betaDevtools.terminal.title')}</span>
                                    <span class="stmd-term-platform" id="stmd_terminal_platform">${t('betaDevtools.terminal.detecting')}</span>
                                </summary>
                                <div class="stmd-term-body">
                                    <div class="stmd-term-note">${t('betaDevtools.terminal.noteBefore')}<span id="stmd_terminal_cwd">…</span>${t('betaDevtools.terminal.noteAfter')}</div>
                                    <pre class="stmd-term-output" id="stmd_terminal_output"></pre>
                                    <div class="stmd-term-row">
                                        <span class="stmd-term-prompt" id="stmd_terminal_prompt">$</span>
                                        <textarea id="stmd_terminal_input" rows="1" spellcheck="false" autocomplete="off" placeholder="${t('betaDevtools.terminal.inputPlaceholder')}"></textarea>
                                        <button type="button" id="stmd_terminal_send">${t('betaDevtools.terminal.send')}</button>
                                    </div>
                                    <div class="stmd-term-meta" id="stmd_terminal_meta"></div>
                                    <div class="stmd-code-tools stmd-term-actions">
                                        <button type="button" id="stmd_terminal_refresh">${t('betaDevtools.terminal.refreshSession')}</button>
                                        <button type="button" id="stmd_terminal_restart">${t('betaDevtools.terminal.restartSession')}</button>
                                    </div>
                                </div>
                            </details>
                            <details class="stmd-codebox" id="stmd_backend_log_box">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>${t('betaDevtools.log.title')}</span>
                                    <span class="stmd-code-sub" id="stmd_log_source">${t('betaDevtools.log.clickToLoad')}</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">${t('betaDevtools.log.note')}</div>
                                    <div class="stmd-code-tools">
                                        <select id="stmd_log_poll" aria-label="${t('betaDevtools.log.pollAriaLabel')}">
                                            <option value="0">${t('betaDevtools.log.manualRefresh')}</option>
                                            <option value="3000">${t('betaDevtools.log.poll3s')}</option>
                                            <option value="10000">${t('betaDevtools.log.poll10s')}</option>
                                        </select>
                                        <button type="button" id="stmd_log_refresh">${t('betaDevtools.log.refreshLatest')}</button>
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
            document.getElementById('stmd_terminal_refresh')?.addEventListener('click', () => { void this.refreshTerminalButton(); });
            document.getElementById('stmd_terminal_restart')?.addEventListener('click', () => { void this.restartTerminalSession(); });
            const terminalBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_terminal_box'));
            terminalBox?.addEventListener('toggle', () => {
                if (terminalBox.open) {
                    if (this._sessionId) {
                        this._sessionLastActivityAt = Date.now();
                        void this.refreshTerminalOutput(false);
                    }
                    this.startTerminalPollTimer();
                } else {
                    this.stopTerminalPollTimer();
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
                this.syncLogPollTimer();
            });
            const logPoll = /** @type {HTMLSelectElement | null} */ (document.getElementById('stmd_log_poll'));
            logPoll?.addEventListener('change', () => {
                this._logPollMs = Number(logPoll.value) || 0;
                this.syncLogPollTimer();
                if (this._logPollMs > 0 && logBox?.open) void this.refreshBackendLog();
            });
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible' && this._sessionId) {
                    this._sessionLastActivityAt = Date.now();
                    void this.refreshTerminalOutput(false);
                    this.startTerminalPollTimer();
                }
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
                    if (platform) platform.textContent = t('betaDevtools.terminal.noPermission');
                } else {
                    this._terminalInfo = { available: false, reason: result.status === 404 ? 'old-backend' : 'offline' };
                    const platform = document.getElementById('stmd_terminal_platform');
                    if (platform) platform.textContent = result.status === 404 ? t('betaDevtools.terminal.oldBackend') : t('betaDevtools.terminal.unavailable');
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
        if (input) input.placeholder = t('betaDevtools.terminal.inputPlaceholder');
        const output = document.getElementById('stmd_terminal_output');
        if (output && !output.textContent) {
            output.textContent = `${info.label || t('betaDevtools.terminal.backend')} · ${info.cwd || ''}\n${t('betaDevtools.terminal.firstRunHint')}\n`;
        }
        const meta = document.getElementById('stmd_terminal_meta');
        if (meta && !meta.textContent) meta.textContent = t('betaDevtools.terminal.noSession');
    },

    /** 确保有一个运行中的持久 shell；有就复用，没有就开。 */
    async ensureTerminalSession() {
        if (this._sessionId && this._sessionRunning) return true;
        const result = await this._host.fetchJson('/api/plugins/tavern-tools/terminal/session/start', {
            method: 'POST', body: '{}', timeoutMs: 30000,
        });
        if (result.status !== 200 || !result.body?.ok || !result.body.sessionId) {
            const meta = document.getElementById('stmd_terminal_meta');
            if (meta) meta.textContent = t('betaDevtools.terminal.sessionStartFailed', { reason: result.body?.reason || result.status || t('betaDevtools.terminal.noResponse') });
            return false;
        }
        this._sessionId = result.body.sessionId;
        this._sessionOffset = 0;
        this._sessionRunning = result.body.running === true;
        this._sessionLastActivityAt = Date.now();
        const meta = document.getElementById('stmd_terminal_meta');
        if (meta) meta.textContent = this._sessionRunning ? t('betaDevtools.terminal.sessionRunning') : t('betaDevtools.terminal.sessionNotRunning');
        return this._sessionRunning;
    },

    /** 发送当前输入框内容（空发送 = 一个回车，用于「按 Enter 继续」）。 */
    async sendTerminalCommand() {
        if (this._terminalSending) return;
        const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('stmd_terminal_input'));
        const send = document.getElementById('stmd_terminal_send');
        const meta = document.getElementById('stmd_terminal_meta');
        const raw = String(input?.value ?? '');
        if (!raw && !(this._sessionId && this._sessionRunning)) { input?.focus(); return; }
        this._terminalSending = true;
        if (send) send.disabled = true;
        try {
            if (this._sessionId && !this._sessionRunning) { this._sessionId = null; this._sessionOffset = 0; }
            if (!(await this.ensureTerminalSession())) return;
            this._sessionLastActivityAt = Date.now();
            const postInput = () => this._host.fetchJson('/api/plugins/tavern-tools/terminal/input', {
                method: 'POST', body: JSON.stringify({ sessionId: this._sessionId, data: raw }), timeoutMs: 30000,
            });
            let result = await postInput();
            if (result.status === 409) {
                // 会话已结束 / 被另一个页面重开了：清掉旧的，重开一个再发一次。
                this._sessionId = null;
                this._sessionRunning = false;
                this._sessionOffset = 0;
                this.stopTerminalPollTimer();
                if (!(await this.ensureTerminalSession())) return;
                result = await postInput();
            }
            if (!result.status || result.status === 502 || result.status === 503 || result.status === 504) {
                await this.handleTerminalDisconnect(result.status);
                return;
            }
            if (result.status !== 200) {
                if (meta) meta.textContent = t('betaDevtools.terminal.sendFailed', { reason: result.body?.reason || result.status });
                return;
            }
            this._sessionRunning = result.body.running === true;
            this._sessionLastActivityAt = Date.now();
            if (input) input.value = '';
            // 立即拉一次会更快看到命令回显/提示；之后由 1 秒定时器继续增量拉。
            await this.refreshTerminalOutput(false);
            this.startTerminalPollTimer();
            if (!this._sessionRunning) this.stopTerminalPollTimer();
        } catch (error) {
            await this.handleTerminalDisconnect(0);
        } finally {
            this._terminalSending = false;
            if (send) send.disabled = false;
            input?.focus();
        }
    },

    /** 会话可见时每 1 秒拉一次增量输出；不可见 / 页面隐藏 / 未运行时不请求；空闲 60 秒后暂停。 */
    startTerminalPollTimer() {
        if (this._sessionPollTimer) return;
        this._sessionPollTimer = setInterval(() => {
            if (!this._sessionRunning || !this._sessionId) return;
            if (this._terminalReconnect) return;
            if (document.visibilityState !== 'visible') return;
            const box = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_terminal_box'));
            const slot = document.getElementById('stmd_devtools_slot');
            if (!box?.open || !slot || getComputedStyle(slot).display === 'none') return;
            if (this._sessionLastActivityAt && Date.now() - this._sessionLastActivityAt > TERMINAL_IDLE_POLL_MS) {
                this.stopTerminalPollTimer();
                const meta = document.getElementById('stmd_terminal_meta');
                if (meta) meta.textContent = t('betaDevtools.terminal.idlePaused');
                return;
            }
            if (this._sessionPolling) return;
            void this.refreshTerminalOutput(false);
        }, 1000);
    },

    stopTerminalPollTimer() {
        if (!this._sessionPollTimer) return;
        clearInterval(this._sessionPollTimer);
        this._sessionPollTimer = null;
    },

    /** 拉会话输出。reset=true 时用服务端全量覆盖（手动刷新 / 缓冲被截断）。 */
    async refreshTerminalOutput(reset = false) {
        if (!this._sessionId) return false;
        if (this._sessionPolling) return this._sessionPolling;
        const output = document.getElementById('stmd_terminal_output');
        const meta = document.getElementById('stmd_terminal_meta');
        this._sessionPolling = (async () => {
            try {
                const since = reset ? 0 : this._sessionOffset;
                const result = await this._host.fetchJson(`/api/plugins/tavern-tools/terminal/session?since=${since}`, { method: 'GET', timeoutMs: 15000 });
                if (!result.status || result.status === 502 || result.status === 503 || result.status === 504) {
                    await this.handleTerminalDisconnect(result.status);
                    return false;
                }
                if (result.status !== 200 || !result.body?.ok) {
                    if (meta) meta.textContent = t('betaDevtools.terminal.readSessionFailed', { reason: result.body?.reason || result.status });
                    return false;
                }
                const body = result.body;
                if (body.exists === false || (body.sessionId && body.sessionId !== this._sessionId)) {
                    this._sessionId = null;
                    this._sessionRunning = false;
                    this._sessionOffset = 0;
                    this.stopTerminalPollTimer();
                    if (meta) meta.textContent = t('betaDevtools.terminal.sessionGone');
                    return false;
                }
                if (reset || body.reset) {
                    if (output) output.textContent = body.text || '';
                } else if (body.text && output) {
                    output.textContent += body.text;
                }
                if (body.text) this._sessionLastActivityAt = Date.now();
                this._sessionOffset = Number(body.offset) || 0;
                this._sessionRunning = body.running === true;
                if (output) output.scrollTop = output.scrollHeight;
                if (this._sessionRunning) {
                    if (meta) meta.textContent = t('betaDevtools.terminal.sessionRunning');
                } else {
                    this.stopTerminalPollTimer();
                    if (meta) meta.textContent = t('betaDevtools.terminal.sessionEnded')
                        + (body.exitCode !== null && body.exitCode !== undefined ? t('betaDevtools.terminal.exitCode', { code: body.exitCode }) : '');
                }
                return true;
            } catch (error) {
                await this.handleTerminalDisconnect(0);
                return false;
            } finally {
                this._sessionPolling = null;
            }
        })();
        return this._sessionPolling;
    },

    /** 手动刷新会话：没有会话就开一个；有就全量重新取一次（不依赖轮询）。 */
    async refreshTerminalButton() {
        this._sessionLastActivityAt = Date.now();
        if (!this._sessionId || !this._sessionRunning) {
            if (!(await this.ensureTerminalSession())) return;
        }
        await this.refreshTerminalOutput(true);
        this.startTerminalPollTimer();
    },

    /** 重开会话：结束当前 shell/前台命令，再开新的。 */
    async restartTerminalSession() {
        if (this._terminalRestarting) return;
        if (!window.confirm(t('betaDevtools.terminal.restartConfirm'))) return;
        this._terminalRestarting = true;
        try {
            await this._host.fetchJson('/api/plugins/tavern-tools/terminal/session/stop', { method: 'POST', body: '{}', timeoutMs: 15000 });
            this._sessionId = null;
            this._sessionRunning = false;
            this._sessionOffset = 0;
            this.stopTerminalPollTimer();
            if (!(await this.ensureTerminalSession())) return;
            await this.refreshTerminalOutput(false);
            this.startTerminalPollTimer();
        } catch {
            const meta = document.getElementById('stmd_terminal_meta');
            if (meta) meta.textContent = t('betaDevtools.terminal.restartFailed');
        } finally {
            this._terminalRestarting = false;
        }
    },

    /** 后端连接断了（重启 / 502）时：等 /health 回来，重新探测全部状态，旧会话标记为已断开。 */
    async handleTerminalDisconnect(status) {
        if (this._terminalReconnect) return this._terminalReconnect;
        this.stopTerminalPollTimer();
        this._sessionId = null;
        this._sessionRunning = false;
        this._sessionOffset = 0;
        const output = document.getElementById('stmd_terminal_output');
        const meta = document.getElementById('stmd_terminal_meta');
        const append = (text) => {
            if (!output) return;
            output.textContent += text;
            output.scrollTop = output.scrollHeight;
        };
        append(t('betaDevtools.disconnect.interrupted', { reason: status || t('betaDevtools.terminal.noResponse') }));
        if (meta) meta.textContent = t('betaDevtools.disconnect.waiting');
        this._terminalReconnect = (async () => {
            try {
                return await this.waitForTerminalBackend();
            } finally {
                this._terminalReconnect = null;
            }
        })();
        return this._terminalReconnect;
    },

    /** 等酒馆重启回来，然后让主面板重新探测全部状态，并重新取终端信息与日志。 */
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
            append(t('betaDevtools.disconnect.timeout', { seconds: Math.round(maxMs / 1000) }));
            if (meta) meta.textContent = t('betaDevtools.disconnect.notBack');
            return false;
        }
        append(t('betaDevtools.disconnect.recovered', { version: health.version || '?' }));
        if (meta) meta.textContent = t('betaDevtools.disconnect.refreshing');
        // 后端已经换成新进程：丢掉旧缓存的能力 / 终端信息 / 会话，再走一次完整探测。
        this._terminalInfo = null;
        const logSource = document.getElementById('stmd_log_source');
        if (logSource) logSource.textContent = t('betaDevtools.log.clickToLoad');
        try { await this._host.probeAll({ force: true }); } catch { /* 探测错误留给面板状态 */ }
        await this.ensureTerminalInfo();
        const logBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_log_box'));
        if (logBox?.open) await this.refreshBackendLog();
        append(t('betaDevtools.disconnect.statusRefetched', { version: this._host.backendVersion() || health.version || '?' }));
        append(t('betaDevtools.disconnect.sessionReset'));
        if (meta) meta.textContent = t('betaDevtools.disconnect.waitingNewCommand');
        return true;
    },

    /** 根据当前下拉值、日志面板开合状态重设轮询定时器（收起 / 手动时清掉）。 */
    syncLogPollTimer() {
        if (this._logPollTimer) {
            clearInterval(this._logPollTimer);
            this._logPollTimer = null;
        }
        const box = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_log_box'));
        if (!box?.open || !this._logPollMs) return;
        this._logPollTimer = setInterval(() => {
            if (document.visibilityState !== 'visible' || this._logLoading) return;
            const slot = document.getElementById('stmd_devtools_slot');
            if (!slot || getComputedStyle(slot).display === 'none') return;
            void this.refreshBackendLog();
        }, this._logPollMs);
    },

    /**
     * 实时后端：转播酒馆控制台（开始.bat 那个黑框）的最近输出。
     * 展开 / 手动刷新 / 按选定的 3s 或 10s 轮询时重新请求；不轮询就只点按钮。
     * 后端读日志文件末尾（Windows 用插件加载后的 stdout/stderr 捕获）。
     */
    async refreshBackendLog() {
        if (this._logLoading) return this._logLoading;
        const view = document.getElementById('stmd_log_view');
        const meta = document.getElementById('stmd_log_meta');
        const source = document.getElementById('stmd_log_source');
        const button = /** @type {HTMLButtonElement | null} */ (document.getElementById('stmd_log_refresh'));
        if (button) button.disabled = true;
        if (meta && !meta.textContent) meta.textContent = t('betaDevtools.log.loading');
        this._logLoading = (async () => {
            try {
                const result = await this._host.fetchJson('/api/plugins/tavern-tools/log?lines=300', { method: 'GET', timeoutMs: 30000 });
                if (result.status === 200 && result.body?.ok) {
                    if (view) {
                        view.textContent = result.body.text || t('betaDevtools.log.emptyOutput');
                        view.scrollTop = view.scrollHeight;
                    }
                    const labels = Array.isArray(result.body.sources) ? result.body.sources.map((item) => item.label).filter(Boolean) : [];
                    if (source) source.textContent = labels.length ? labels.join(' + ') : t('betaDevtools.log.loaded');
                    if (meta) {
                        meta.textContent = t('betaDevtools.log.updated', {
                            time: new Date(result.body.fetchedAt || Date.now()).toLocaleTimeString(),
                            lines: result.body.lineCount ?? 300,
                        })
                            + `${result.body.truncated ? t('betaDevtools.log.truncated') : ''}${result.body.note ? ` · ${result.body.note}` : ''}`
                            + `${this._logPollMs ? t('betaDevtools.log.pollSuffix', { seconds: this._logPollMs / 1000 }) : ''}`;
                    }
                    return true;
                }
                if (view) view.textContent = t('betaDevtools.log.readFailed', { reason: result.body?.reason || result.status, hint: result.body?.hint ? `\n${result.body.hint}` : '' });
                if (meta) meta.textContent = t('betaDevtools.log.readFailedShort');
                if (source) source.textContent = t('betaDevtools.log.readFailedShort');
                return false;
            } catch (error) {
                if (view) view.textContent = t('betaDevtools.log.readFailedError', { error: error?.message || error });
                if (meta) meta.textContent = t('betaDevtools.log.readFailedShort');
                if (source) source.textContent = t('betaDevtools.log.readFailedShort');
                return false;
            } finally {
                this._logLoading = null;
                if (button) button.disabled = false;
            }
        })();
        return this._logLoading;
    },
};
