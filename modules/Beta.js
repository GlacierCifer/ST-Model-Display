/**
 * 「测试中」：依赖自建后端的功能。
 *
 * 本文件只做编排：探测、挂载、动作执行、重启等待。具体内容分在 beta/ 下：
 *   constants.js  状态文案、安装指引、超时/轮询参数
 *   classify.js   HTTP/响应体 → 界面状态（纯函数，可单测）
 *   features.js   功能清单（每条自带 interpret / effect / formatResult）
 *   panels.js     需要自定义 UI 的三个面板（去重 / 扩展清理 / iOS 修复）
 *   render.js     面板 HTML 生成（纯函数，不碰 DOM）
 *
 * 行为约定（新增后端功能照这个来）：
 *   1. 只有用户展开「测试中」时才发探测请求，一次会话最多一次（除非点「重新检测」）；
 *   2. 探测失败只写 debug 日志：不 toast、不 console.error、不自动重试；
 *   3. 没通过探测：开关 disabled、面板不渲染、不发任何业务请求；
 *   4. 通过探测也只是「可用」，功能默认关闭，用户勾选后才挂载；
 *   5. 运行中一旦后端消失（404/网络错），立刻退回「不可用」，不反复重试。
 */
import { debug } from './util.js';
import { requestHeaders } from './shared/request-headers.js';
import {
    INSTALL_COMMAND, INSTALL_COMMAND_ANDROID, INSTALL_COMMAND_WINDOWS, INSTALL_COMMAND_MANUAL, STATE_TEXT,
    RESTART_GRACE_MS, RESTART_MAX_POLLS, RESTART_POLL_MS,
} from './beta/constants.js';
import { PROBE_TIMEOUT_MS, classifyHttp, classifyProbe } from './beta/classify.js';
import { BETA_FEATURES } from './beta/features.js';
import { featureRowHtml, tabsHtml, guideHtml, panelHtml } from './beta/render.js';
import { BootModule } from './Boot.js';
import { PerfLog } from './PerfLog.js';
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';

export { versionAtLeast, classifyHttp, classifyProbe, PROBE_TIMEOUT_MS, parseVersion } from './beta/classify.js';
export { BETA_FEATURES } from './beta/features.js';
export { PATCH_STATUS, EXT_ACTIONS } from './beta/panels.js';

/** 弱网/手机上一次性打十几个探测会互相挤到超时：3 条一批。 */
const PROBE_CONCURRENCY = 3;
/** 更新检查要走 git 网络，放最后，别和首屏探测抢链路。 */
const SLOW_PROBE_IDS = new Set(['selfUpdate', 'tavernUpdate']);

async function probeInBatches(items, limit, worker) {
    const queue = [...items];
    const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (queue.length) {
            const item = queue.shift();
            await worker(item);
        }
    });
    await Promise.all(workers);
}

/**
 * 功能是否被运行环境挡住。
 * - requiresProxy：只有经过本项目的 nginx 反代才生效（比如反代里加的缓存/改写规则）；
 * - requiresDirect：只有直连才有意义（目前没有，留位置）。
 * env 为 null 表示还没检测到，先不拦（检测完会重新判定）。
 */
export function blockedByEnv(feature, env) {
    if (!feature || !env) return '';
    if (feature.requiresProxy && env.viaProxy === false) return '仅反代访问可用：当前是直连（127.0.0.1:8000），反代里加的东西不会生效';
    if (feature.requiresDirect && env.viaProxy === true) return '仅直连可用：当前经过反代';
    return '';
}

export const BetaModule = {
    name: 'stmd_beta',

    /**
     * 由 script.js 注入。酒馆把 `extension_settings` / `saveSettingsDebounced`
     * 当模块导出，**不是全局**（1.10.2 之前 Updater 就栽在这上面），
     * 所以这里不能裸用；注入后才能在真实页面里读写设置。
     */
    deps: { extensionSettings: null, saveSettings: null },

    /** 运行时状态：不落盘（每次会话重新探测），避免把「上次能连」当成现在能连。 */
    _state: {},
    _bodies: {},
    _probed: false,
    /** 运行环境：{ viaProxy }；null = 还没探测 */
    _env: null,
    _envPromise: null,
    /** 本轮探测里「同一路径只请求一次」的缓存；只在 probeAll 期间存在，避免动作刷新读到旧响应 */
    _probeRound: null,
    _terminalInfo: null,
    _terminalLoading: null,
    _terminalRunning: false,
    _codeFiles: null,
    _codeCurrent: null,
    _codeLoading: null,
    _codeUnavailable: false,
    _codeReq: 0,
    _devtoolsEnabled: false,

    getSettings() {
        const ext = this.deps.extensionSettings;
        if (!ext) return {};
        ext.misc_beautify ||= {};
        ext.misc_beautify.beta ||= {};
        for (const feature of BETA_FEATURES) {
            ext.misc_beautify.beta[feature.id] ||= { enabled: false };
        }
        return ext.misc_beautify.beta;
    },

    saveSettings() {
        try { this.deps.saveSettings?.(); } catch (e) { debug('保存测试中设置失败', e); }
    },

    stateOf(id) {
        return this._state[id] || { state: 'unknown' };
    },

    // ── 渲染 ──────────────────────────────────────────────

    renderSettingsHtml() {
        // 「后端更新」固定在顶部：它是唯一需要经常点的；其余按声明顺序分进三个页签。
        const pinnedRows = BETA_FEATURES
            .filter((feature) => feature.page === 'pinned')
            .map((feature) => featureRowHtml(feature))
            .join('');

        // 启动测速：本面板渲染完，script.js 还会同步跑完各模块 init，
        // Boot 用一个 0ms 定时器把「结束时刻」定在那之后，不需要改 script.js 的流程。
        BootModule.init();

        // 三个 page 一次性生成、常驻 DOM，之后只切 hidden/active。
        // 不能切页时重建 innerHTML：那样展开的「?」、开关状态、已挂载的面板都会丢。
        return `
                    <div class="stmd-group" data-group="beta">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span class="stmd-beta-title">
                                <span>小优化集</span>
                                <em class="stmd-beta-tag">测试中</em>
                            </span>
                            <span class="stmd-group-state" id="stmd_beta_group_state"></span>
                            <i class="fa-solid fa-flask stmd-beta-chevron" aria-hidden="true"></i>
                        </div>
                        <div class="stmd-group-body">
                            <div class="stmd-beta-intro">
                                依赖你自建的后端；<b>没装就选「未安装」——一个请求都不发，纯前端用</b>。
                                <a href="#" id="stmd_beta_recheck">重新检测</a>
                            </div>
                            <div class="stmd-banner" id="stmd_backend_pure_banner" style="display: none;">
                                <span>纯前端模式：下面所有<b>后端功能</b>已全部关闭（不挂载、不接管）。展开面板只做一次轻量检测用于提示；要启用后端功能，先勾选上面的「这台机器装了后端扩展」。</span>
                                <button type="button" class="menu_button stmd-backend-detect" id="stmd_backend_detect">检测本机后端</button>
                            </div>
                            <div class="stmd-beta-row" data-beta="backendMode">
                                <div class="stmd-beta-head">
                                    <label class="checkbox_label" title="装了后端扩展才勾选">
                                        <input type="checkbox" id="stmd_backend_mode_toggle">
                                        <span>这台机器装了「小优化集」后端扩展</span>
                                    </label>
                                    <span class="stmd-beta-chip" id="stmd_backend_mode_state" data-tone="off">纯前端</span>
                                </div>
                                <div class="stmd-beta-note" id="stmd_backend_mode_note">不勾选 = 纯前端模式：不探测、不发任何请求，后端优化全部关闭，酒馆就像没装过后端。勾选后会先探测一次，再启用你开着的后端功能。</div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_beta_env" data-tone="idle">运行环境：检测中…</div>
                            <div class="stmd-beta-warn" style="margin: 4px 0 8px;">
                                <b>兼容性提醒</b>：和「鸡尾酒（Cocktail）」「柏宝库」等同样做后端优化 / 请求改写的插件可能冲突
                                （重复接管设置或生成请求），建议只启用一套；TT酒馆等独立应用暂未做兼容。
                            </div>
                            <div class="stmd-beta-warn" id="stmd_backend_uninstall_box" style="display: none;">
                                <b>后端已安装</b>：不用了可以一键还原酒馆原版后端 —— 先还原物化补丁，再停辅助服务、摘掉头像插件改动，
                                删除 tavern-tools / tavern-avatar 和后端安装目录。<b>前端小美化集、角色卡和聊天数据不会动。</b>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_backend_uninstall">一键卸载后端</button>
                                </div>
                                <div class="stmd-beta-line" id="stmd_backend_uninstall_note"></div>
                            </div>
                            <div class="stmd-devtools-toggle" id="stmd_devtools_toggle_box" style="display: none;">
                                <label class="checkbox_label">
                                    <input type="checkbox" id="stmd_devtools_enable">
                                    <span>启用开发工具：后端终端 / 实时后端（默认关闭，刷新后需重新勾选）</span>
                                </label>
                            </div>
                            <details class="stmd-term" id="stmd_backend_terminal_box" style="display: none;">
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
                            <details class="stmd-codebox" id="stmd_backend_code_box" style="display: none;">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>实时后端</span>
                                    <span class="stmd-code-sub" id="stmd_code_version">点开读取</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">只读查看当前安装目录里的源码（每次从磁盘读取）。仅管理员账户可用；不是 git 仓库中尚未部署的文件。</div>
                                    <div class="stmd-code-tools">
                                        <select id="stmd_code_file" aria-label="选择后端源码文件"></select>
                                        <button type="button" id="stmd_code_refresh">刷新</button>
                                    </div>
                                    <div class="stmd-code-meta" id="stmd_code_meta"></div>
                                    <pre class="stmd-code-view" id="stmd_code_view"></pre>
                                </div>
                            </details>
                            <div class="stmd-beta-pinned">
${pinnedRows}
                                <!-- 没装后端的人看到安装指引（默认收起，点开才展开）；已经装好的隐藏。 -->
                                <details class="stmd-beta-guide" id="stmd_beta_guide" style="display: none;">
                                    <summary class="stmd-beta-guide-title">怎么装后端（只做一次）</summary>
                                    ${guideHtml()}
                                </details>
                            </div>
                            ${tabsHtml()}
                            ${this.pageHtml('memory')}
                            ${this.pageHtml('perf')}
                            ${this.pageHtml('display')}
                        </div>
                    </div>`;
    },

    /**
     * 一个页签的内容。memory 放后端功能；perf 是启动测速（独立模块）；
     * display 暂时只有一句占位——不写点东西会让人以为页签坏了。
     *
     * 这条留在 Beta.js 而不是 render.js：perf 页要拼 Boot / PerfLog 两个模块的 HTML，
     * 而那两个模块 import 了酒馆本体；render.js 保持「只依赖常量」才有资格进离线夹具。
     */
    pageHtml(page) {
        if (page === 'perf') {
            // 性能优化页：先看启动测速，下面是启动加速补丁（按需应用/还原）
            const perfRows = BETA_FEATURES
                .filter((feature) => feature.page === 'perf' && !feature.inFold)
                .map((feature) => featureRowHtml(feature))
                .join('');
            return `
                            <div class="stmd-tab-panel" data-page="perf" hidden>
                                ${BootModule.renderHtml()}
${PerfLog.renderHtml()}
${PerfLog.renderRecoverHtml()}
${perfRows}
                            </div>`;
        }
        if (page === 'display') {
            const displayRows = BETA_FEATURES
                .filter((feature) => feature.page === 'display' && !feature.inFold)
                .map((feature) => featureRowHtml(feature))
                .join('');
            return `
                            <div class="stmd-tab-panel" data-page="display" hidden>
                                <div class="stmd-beta-line stmd-display-intro">纯前端显示优化，不依赖后端；纯前端模式下也能用。关掉开关会恢复酒馆原样。</div>
${displayRows}
                            </div>`;
        }
        const rows = BETA_FEATURES
            .filter((feature) => feature.page === 'memory')
            .map((feature) => featureRowHtml(feature))
            .join('');
        return `
                            <div class="stmd-tab-panel" data-page="memory">
${rows}
                            </div>`;
    },

    /** 顶部「装了后端吗」这一行的状态回显。 */
    renderBackendMode() {
        const toggle = document.getElementById('stmd_backend_mode_toggle');
        const chip = document.getElementById('stmd_backend_mode_state');
        const note = document.getElementById('stmd_backend_mode_note');
        if (!toggle) return;
        const installed = Backend.mode() === 'installed';
        toggle.checked = installed;
        if (chip) {
            chip.textContent = installed ? '已安装' : '纯前端';
            chip.dataset.tone = installed ? 'ok' : 'off';
        }
        if (note) {
            const state = Backend.state();
            const detected = !installed && state.result === 'ok' && state.version;
            note.textContent = installed
                ? '已启用探测：只会启用你开着的后端功能；取消勾选会立刻摘掉全部接管（SW / fetch 包装 / 头像缩图），回到纯前端。'
                : detected
                    ? `检测到本机后端 v${state.version}。点下面的按钮启用；不启用就保持纯前端，一个请求都不发。`
                    : '不勾选 = 纯前端模式：默认不挂载后端功能；展开面板会检测一次，只用于提示是否装了后端。勾选后才会真正启用你开着的后端功能。';
        }
        const detectButton = document.getElementById('stmd_backend_detect');
        if (detectButton) {
            const state = Backend.state();
            const detected = !installed && state.result === 'ok' && state.version;
            detectButton.style.display = installed ? 'none' : '';
            detectButton.dataset.ready = detected ? '1' : '';
            detectButton.textContent = detected ? `检测到后端 v${state.version}，启用` : '检测本机后端';
        }
        const recheck = document.getElementById('stmd_beta_recheck');
        if (recheck) recheck.style.display = installed ? '' : 'none';
        const banner = document.getElementById('stmd_backend_pure_banner');
        if (banner) banner.style.display = installed ? 'none' : '';
        const env = document.getElementById('stmd_beta_env');
        if (env && !installed) {
            const state = Backend.state();
            const detected = state.result === 'ok' && state.version;
            env.textContent = detected
                ? `运行环境：检测到后端 v${state.version}（未启用）`
                : '运行环境：纯前端模式（未启用后端）';
            env.dataset.tone = 'idle';
        }
    },

    /** 后端在不在决定安装指引的显隐：没装 -> 显示教程；装好 -> 收起。 */
    updateGuide() {
        const guide = document.getElementById('stmd_beta_guide');
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        const backendUp = Backend.mode() === 'installed' && Boolean(Backend.version());
        // 只按「后端到底在不在」决定整块要不要压暗：探测还没回来时不压暗；
        // 全部探测完、一个可用的都没有，才说明没有后端 → 灰显。
        const settled = BETA_FEATURES.every((f) => this.stateOf(f.id).state !== 'checking');
        if (group) group.classList.toggle('stmd-group-offline', settled && !backendUp);
        const backendSeen = Backend.state().result === 'ok' && Boolean(Backend.version());
        const adminAllowed = this._terminalInfo?.admin !== false;
        const uninstallBox = document.getElementById('stmd_backend_uninstall_box');
        if (uninstallBox) {
            // 检测到后端（包括临时切到纯前端模式但本地还留着上次探测结果的情况）才显示卸载入口。
            uninstallBox.style.display = backendSeen && adminAllowed ? '' : 'none';
        }
        const terminalBox = document.getElementById('stmd_backend_terminal_box');
        const codeBox = document.getElementById('stmd_backend_code_box');
        const toggleBox = document.getElementById('stmd_devtools_toggle_box');
        const toggle = /** @type {HTMLInputElement | null} */ (document.getElementById('stmd_devtools_enable'));
        const terminalAvailable = backendSeen && adminAllowed && this._terminalInfo?.available === true;
        if (toggleBox) toggleBox.style.display = terminalAvailable ? '' : 'none';
        if (toggle) toggle.checked = Boolean(this._devtoolsEnabled);
        if (terminalBox) terminalBox.style.display = terminalAvailable && this._devtoolsEnabled ? '' : 'none';
        if (codeBox) codeBox.style.display = terminalAvailable && this._devtoolsEnabled && !this._codeUnavailable ? '' : 'none';
        // 只花一个很轻的 /terminal/info 用来判断是不是管理员；终端与源码列表在勾选开发工具之前都不碰。
        if (backendSeen && adminAllowed) void this.ensureTerminalInfo();
        if (!guide) return;
        // 没装后端的人看到安装指引；已经装好的收起来，别占着功能列表的位置。
        guide.style.display = backendUp ? 'none' : '';
    },

    // ── 内部页签 ──────────────────────────────────────────

    /**
     * 页签栏用事件委托只挂一次；按 DOM 节点上的标记防重复绑定
     * （热重载会重新生成整块 HTML，新节点没有标记就会重新绑）。
     */
    bindTabs() {
        const bar = document.querySelector('.stmd-group[data-group="beta"] .stmd-tabs');
        if (!bar || bar.dataset.bound === '1') return;
        bar.dataset.bound = '1';
        bar.addEventListener('click', (event) => {
            const tab = /** @type {Element} */ (event.target).closest('.stmd-tab');
            if (tab) this.setTab(tab.dataset.tab);
        });
        let saved = 'memory';
        try { saved = localStorage.getItem('stmd.beta.tab') || 'memory'; } catch { /* 隐私模式 */ }
        this.setTab(saved);
    },

    /** 只切 active/hidden，绝不重建 innerHTML；记住用户上次看的页。 */
    setTab(name) {
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (!group) return;
        const valid = ['memory', 'perf', 'display'].includes(name) ? name : 'memory';
        group.querySelectorAll('.stmd-tab').forEach((tab) => {
            const on = tab.dataset.tab === valid;
            tab.classList.toggle('active', on);
            tab.setAttribute('aria-selected', String(on));
        });
        group.querySelectorAll('.stmd-tab-panel').forEach((panel) => {
            panel.hidden = panel.dataset.page !== valid;
        });
        try { localStorage.setItem('stmd.beta.tab', valid); } catch { /* 隐私模式 */ }
        // 原有约定：只有展开「测试中」才探测。启动时页面可能还收着，别在这时发请求。
        if (valid === 'memory' && group.classList.contains('open')) this.ensureProbed();
    },

    /** 重新计算并刷新「逐项开关（x/15 已启用）」：不可用的子项不算启用。 */
    updateFoldSummary(parentId) {
        const el = document.getElementById(`stmd_patch_summary_${parentId}`);
        if (!el) return;
        const patches = this.stateOf(parentId).body?.patches || [];
        const applied = patches.filter((item) => item.status === 'applied').length;
        const children = this.foldChildren(parentId);
        const enabledChildren = children.filter((child) => {
            if (this.stateOf(child.id).state !== 'ready') return false;
            try {
                return typeof child.isEnabled === 'function'
                    ? Boolean(child.isEnabled())
                    : Boolean(this.getSettings()[child.id]?.enabled);
            } catch {
                return false;
            }
        }).length;
        el.innerHTML = '';
        el.append(`逐项开关（${applied + enabledChildren}/${patches.length + children.length} 已启用）`);
        const offNames = [
            ...patches.filter((item) => item.status !== 'applied').map((item) => item.title),
            ...children.filter((child) => !(
                this.stateOf(child.id).state === 'ready'
                && (typeof child.isEnabled === 'function' ? child.isEnabled() : Boolean(this.getSettings()[child.id]?.enabled))
            )).map((child) => child.title),
        ];
        if (offNames.length) {
            const span = document.createElement('span');
            span.className = 'stmd-beta-summary-off';
            span.textContent = ` · 未启用：${offNames.join('、')}`;
            el.append(span);
        }
    },

    /**
     * 折叠里的子项（父功能的 id → 子功能列表）。
     * @param {string} parentId
     * @returns {Array<{id:string, title:string, isEnabled?:()=>boolean, onToggle?:Function, inFold?:string}>}
     *   BETA_FEATURES 是对象字面量数组，filter 谓词会被推断成 never[]；这里按用法显式声明字段。
     */
    foldChildren(parentId) {
        return BETA_FEATURES.filter((feature) => feature.inFold === parentId);
    },

    /** 刚挂载的面板里如果有折叠子项：同步状态、绑开关和问号。 */
    syncFoldChildren(feature, panel) {
        for (const child of this.foldChildren(feature.id)) {
            this.setState(child, this.stateOf(child.id));
            this.bindFeatureToggle(child);
            const button = panel.querySelector(`.stmd-beta-helpbtn[data-help="${child.id}"]`);
            if (button && button.dataset.bound !== '1') {
                button.dataset.bound = '1';
                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    const note = panel.querySelector(`#stmd_beta_${child.id}_note`);
                    if (!note) return;
                    const open = note.style.display !== 'none';
                    note.style.display = open ? 'none' : '';
                    button.dataset.open = open ? '' : '1';
                });
            }
        }
    },

    /** 单条功能开关的绑定（幂等）：初始渲染和后来动态插入的折叠子项共用。 */
    bindFeatureToggle(feature) {
        const input = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        if (!input || input.dataset.bound === '1') return;
        input.dataset.bound = '1';
        input.addEventListener('change', async (event) => {
            const enabled = Boolean(/** @type {HTMLInputElement} */ (event.target).checked);
                    if (typeof feature.onToggle === 'function') {
                        // 只有这一个开关，不再套一层面板
                        feature.onToggle(enabled);
                        if (feature.inFold) this.updateFoldSummary(feature.inFold);
                        this.setState(feature, this.stateOf(feature.id));
                    } else {
                        const store = this.getSettings();
                        if (!store[feature.id]) return;
                        store[feature.id].enabled = enabled;
                        this.saveSettings();
                        if (enabled) this.mount(feature);
                        else this.unmount(feature);
                    }
                    // 开关直接驱动后端的功能（比如补丁总开关）：点开关就执行，执行完再按服务端实际状态回正
                    if (typeof feature.toggleAction === 'function') {
                        await this.runAction(feature, feature.toggleAction(enabled));
                        if (feature.id === 'patchMode') {
                            Backend.setMode(enabled ? 'installed' : 'none');
                            await FeatureHost.applyFeatures();
                            this.renderBackendMode();
                            if (!enabled) {
                                // 已封存：接口会断开并重启，不能再 probe
                                this.setState(feature, { state: 'missing', detail: '已还原并封存：酒馆正在重启，稍后刷新页面' });
                                this.updateGuide();
                                return;
                            }
                        }
                        // runAction 里 refresh:true 已经探过；这里不再重复打一轮
                    }
                });
    },

    bindSettingsEvents() {
        const recheck = document.getElementById('stmd_beta_recheck');
        if (recheck) {
            recheck.addEventListener('click', (event) => {
                event.preventDefault();
                this._probed = false;
                Backend.clear();
                this.probeAll({ force: true });
            });
        }

        // 复制安装指令：文本本身不可编辑，只能整段复制。
        const bindCopy = (buttonId, command, label) => {
            const button = document.getElementById(buttonId);
            if (!button) return;
            button.addEventListener('click', async () => {
                try {
                    await navigator.clipboard.writeText(command);
                    button.textContent = '已复制';
                    setTimeout(() => { button.textContent = label; }, 1500);
                } catch (error) {
                    debug('复制失败', error?.message);
                    button.textContent = '复制失败，请手动选择';
                }
            });
        };
        bindCopy('stmd_beta_copy', INSTALL_COMMAND, '复制云酒馆指令');
        bindCopy('stmd_beta_copy_android', INSTALL_COMMAND_ANDROID, '复制安卓指令');
        bindCopy('stmd_beta_copy_windows', INSTALL_COMMAND_WINDOWS, '复制 Windows 指令');
        bindCopy('stmd_beta_copy_manual', INSTALL_COMMAND_MANUAL, '复制手动模式指令');
        const uninstallButton = document.getElementById('stmd_backend_uninstall');
        if (uninstallButton && uninstallButton.dataset.bound !== '1') {
            uninstallButton.dataset.bound = '1';
            uninstallButton.addEventListener('click', () => { void this.uninstallBackend(); });
        }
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
            const terminalBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_terminal_box'));
            terminalBox?.addEventListener('toggle', () => {
                if (terminalBox.open) {
                    void this.ensureTerminalInfo();
                    document.getElementById('stmd_terminal_input')?.focus();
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
        const devtoolsToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('stmd_devtools_enable'));
        if (devtoolsToggle && devtoolsToggle.dataset.bound !== '1') {
            devtoolsToggle.dataset.bound = '1';
            devtoolsToggle.addEventListener('change', () => {
                this._devtoolsEnabled = devtoolsToggle.checked;
                this.updateGuide();
                if (this._devtoolsEnabled) {
                    const terminalBox = /** @type {HTMLDetailsElement | null} */ (document.getElementById('stmd_backend_terminal_box'));
                    if (terminalBox) terminalBox.open = true;
                }
            });
        }

        // 标题旁的「?」：展开/收起这一条自己的说明（不占独立一行）
        document.querySelectorAll('.stmd-beta-helpbtn').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.preventDefault();
                const note = document.getElementById(`stmd_beta_${button.dataset.help}_note`);
                if (!note) return;
                const open = note.style.display !== 'none';
                note.style.display = open ? 'none' : '';
                button.dataset.open = open ? '' : '1';
            });
        });

        // 总选择：装了后端才允许探测/挂载；取消勾选 = 纯前端 + 摘掉全部接管
        const modeToggle = document.getElementById('stmd_backend_mode_toggle');
        modeToggle?.addEventListener('change', async () => {
            const installed = Boolean(modeToggle.checked);
            if (installed) {
                // 可能上次是「封存」状态：先显式开机（没装后端时这个请求 404，忽略即可）
                await this.fetchJson('/api/plugins/tavern-tools/patches/unpark', { method: 'POST', body: '{}' });
            }
            Backend.setMode(installed ? 'installed' : 'none');
            if (installed) {
                Backend.clear();                 // 丢掉旧缓存：下一次发现会真的发请求
                this._probed = false;
                this._retry = 0;
                // setMode 的事件已经让挂载表开始发现；这里等它写完缓存，再让面板复用同一份结果，
                // 避免「挂载表 + 面板」各打一次 /status。
                await FeatureHost.applyFeatures();
                await this.probeAll();
            } else {
                this._probed = false;
                await FeatureHost.applyFeatures();
                for (const feature of BETA_FEATURES) {
                    this.setState(feature, feature.backend === false
                        ? { state: 'ready', detail: '前端功能（不依赖后端）' }
                        : { state: 'unknown', detail: '纯前端模式：未探测后端（勾选上方选项或点「检测本机后端」）' });
                }
            }
            this.renderBackendMode();
            this.updateGuide();
        });
        this.renderBackendMode();

        // 纯前端模式下不主动探测；点「检测本机后端」才发一次请求。
        const detectButton = document.getElementById('stmd_backend_detect');
        if (detectButton && detectButton.dataset.bound !== '1') {
            detectButton.dataset.bound = '1';
            detectButton.addEventListener('click', () => {
            if (document.getElementById('stmd_backend_detect')?.dataset.ready === '1') {
                const modeToggle = document.getElementById('stmd_backend_mode_toggle');
                if (modeToggle) {
                    modeToggle.checked = true;
                    modeToggle.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return;
            }
                void this.suggestBackend();
            });
        }

        // 展开「测试中」时才探测：不展开就不发任何请求。
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (group) {
            const head = group.querySelector('.stmd-group-head');
            head?.addEventListener('click', () => this.ensureProbed());
            if (group.classList.contains('open')) this.ensureProbed();
        }

        for (const feature of BETA_FEATURES) this.bindFeatureToggle(feature);
        this.bindTabs();
        // 启动测速（性能优化页）：测量在 Boot 内部完成，这里只挂「详情 / 清空记录」。
        BootModule.bind(document.getElementById('stmd_boot_panel'));
    },

    /** 纯前端模式下，点按钮才发一次探测；找到后端只提示，不自动改用户选择。 */
    async suggestBackend() {
        if (this._suggesting) return;
        const button = document.getElementById('stmd_backend_detect');
        if (Backend.mode() === 'installed') return;
        // 关键：把「纯前端」显式钉住。否则 discover 写入 result=ok 后，
        // Backend.mode() 会因为「没有显式选择 + 有 ok 记录」自动变成 installed。
        try {
            if (localStorage.getItem('stmd.backend.mode') !== 'none') Backend.setMode('none');
        } catch { /* 隐私模式 */ }
        this._suggesting = true;
        if (button) {
            button.disabled = true;
            button.textContent = '检测中…';
        }
        try {
            const result = await Backend.discover({ force: true });
            if (result?.result === 'ok' && result.version && Backend.mode() !== 'installed') {
                this.renderBackendMode();
            } else if (button) {
                button.dataset.ready = '';
                button.textContent = '没检测到后端，点此重试';
            }
        } finally {
            this._suggesting = false;
            if (button) button.disabled = false;
            this.renderBackendMode();
        }
    },

    /** 一次会话只探测一次；面板重新展开不会重复发请求。 */
    ensureProbed() {
        if (this._probed) return;
        this._probed = true;
        if (Backend.mode() !== 'installed') {
            // 纯前端模式不会走 probeAll；显示优化这些 backend:false 的功能要在这里标 ready，
            // 否则开关一直停在「未检测」、复选框全灰。
            for (const feature of BETA_FEATURES) {
                if (feature.backend === false) {
                    this.setState(feature, { state: 'ready', detail: '前端功能（不依赖后端）' });
                }
            }
            void this.suggestBackend();
            return;
        }
        this.probeAll();
        // 回到前台/切回来时再探一次，避免“刚打开显示连不上、点重新检测才好”
        if (!this._visBound) {
            this._visBound = true;
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                // 已经连上就保持结论：切前台不再重查后端，只有从没连上过才自愈重试。
                // （用户要的是「登录时查一次，查到就一直保持」，不是每次切回来都刷一遍状态）
                if (BETA_FEATURES.some((feature) => this.stateOf(feature.id).state === 'ready')) return;
                this._retry = 0;
                void this.probeAll({ force: true });
            });
        }
    },

    async probeAll({ force = false } = {}) {
        // 页面在后台时（iOS 会冻结网络请求）探测必然是超时：别白白花掉重试次数，
        // 等回到前台由 visibilitychange 再探。
        if (document.hidden) {
            for (const feature of BETA_FEATURES) this.setState(feature, { state: 'unknown' });
            return;
        }
        // 同一轮里多个功能共用同一个探测接口（例如 avatar / avatarOptimize 都用 /status）：
        // 只发一次，别让首开面板把同一个重接口打两遍
        this._probeRound = new Map();
        for (const feature of BETA_FEATURES) this.setState(feature, { state: 'checking' });
        // 用户声明「没装后端」：不探测、不发请求，整组按「未检测到后端」显示
        if (Backend.mode() !== 'installed') {
            for (const feature of BETA_FEATURES) {
                this.setState(feature, feature.backend === false
                    ? { state: 'ready', detail: '前端功能（不依赖后端）' }
                    : { state: 'unknown', detail: '纯前端模式：未探测后端（勾选上方选项或点「检测本机后端」）' });
            }
            this.renderBackendMode();
            this.updateGuide();
            this._probeRound = null;
            return;
        }
        // 先用最便宜的 /status 确认后端在不在：不在就停下，别让每一条功能各撞一个 404
        const backendState = await this.probeBackend(force);
        if (backendState !== 'ok') {
            for (const feature of BETA_FEATURES) {
                this.setState(feature, backendState === 'missing'
                    ? { state: 'missing', detail: '插件没有挂载（/api/plugins/tavern-tools 404）' }
                    : { state: 'offline', detail: '后端不可达（网络错误 / 超时）' });
            }
            // 不能把运行环境行留在「检测中…」：后端没连上时它也得有个结论
            this._env = null;
            this.renderEnvLine();
            this.updateGuide();
            this._probeRound = null;
            // 启动时插件可能比页面晚挂载：这里必须继续强制重试，否则「不存在」缓存会压 5 分钟
            this.scheduleProbeRetry();
            return;
        }
        // 后端在：顺手补一次能力表（/env、/health 只回版本），后面每行探测可以按能力直接判死
        Backend.wantCapabilities();
        await this.ensureEnv();
        // 先探轻的，git 网络类放最后；并发压到 3，别让弱网把整轮探测挤超时
        const ordered = [...BETA_FEATURES].sort(
            (a, b) => Number(SLOW_PROBE_IDS.has(a.id)) - Number(SLOW_PROBE_IDS.has(b.id)),
        );
        try {
            await probeInBatches(ordered, PROBE_CONCURRENCY, (feature) => this.probe(feature));
        } finally {
            this._probeRound = null;
        }
        this.updateGuide();
        this.scheduleProbeRetry();
    },

    /**
     * 首次探测可能赶在会话/CSRF 就绪之前（表现为“连不上后端”），自动补几次。
     * 重试必须 `force`：否则 Backend 会直接返回「不存在」的 5 分钟缓存，重试等于空转。
     */
    scheduleProbeRetry() {
        const anyReady = BETA_FEATURES.some((f) => this.stateOf(f.id).state === 'ready');
        this._retry = anyReady ? 0 : (this._retry || 0) + 1;
        if (anyReady || this._retry > 4) return;
        const delay = 2000 * Math.min(this._retry, 4);
        setTimeout(() => {
            if (document.hidden) {
                // 回到前台时 visibilitychange 会把 _retry 清零并重新探测
                this._retry = 0;
                return;
            }
            void this.probeAll({ force: true });
        }, delay);
    },

    /**
     * 先确认「后端在不在」：一次 GET /status。
     * - 200：记下版本（其它模块靠它决定要不要发请求），返回 true；
     * - 404：插件路由不存在 → 记「不存在」，返回 false（不标成网络错误，避免误导）；
     * - 0/5xx：网络或后端异常 → 返回 false，但**不**记「不存在」（可能只是抖了一下）。
     */
    /**
     * 确认后端在不在：统一走 Backend.discover（带缓存；force 才会真发请求）。
     * 返回 'ok' / 'missing' / 'offline'，只用于面板文案，不决定任何挂载。
     */
    async probeBackend(force = false) {
        const state = await Backend.discover({ force });
        if (state.result === 'ok' && state.version) return 'ok';
        if (state.result === 'missing') return 'missing';
        return 'offline';
    },

    /**
     * 只探一次运行环境（反代/直连），失败就按 null 处理（不拦功能）。
     * 15 个功能会并发调到这里：没有 in-flight 去重时首轮会同时打十几个 /env。
     */
    async ensureEnv() {
        if (this._env !== null) return this._env;
        if (!this._envPromise) {
            this._envPromise = (async () => {
                try {
                    const result = await this.fetchJson('/api/plugins/tavern-tools/env', { method: 'GET' });
                    if (result.status === 200 && result.body) this._env = result.body;
                } catch { /* 没后端就保持 null */ }
                this.renderEnvLine();
                return this._env;
            })().finally(() => { this._envPromise = null; });
        }
        return this._envPromise;
    },

    renderEnvLine() {
        const el = document.getElementById('stmd_beta_env');
        if (!el) return;
        if (!this._env) {
            el.textContent = '运行环境：未知（后端不可达）';
            el.dataset.tone = 'idle';
            return;
        }
        el.textContent = this._env.viaProxy
            ? '运行环境：反代（nginx，缓存/改写类优化可用）'
            : '运行环境：直连（127.0.0.1:8000，反代类优化不可用）';
        el.dataset.tone = this._env.viaProxy ? 'ok' : 'warn';
    },

    async probe(feature) {
        // 纯前端功能没有 probePath：不跳过后会请求 /undefined 拿到 404，
        // 于是「显示优化」整页显示「找不到后端」，还会把结论写进后端缓存。
        if (feature.backend === false) {
            this.setState(feature, { state: 'ready', detail: '前端功能（不依赖后端）' });
            return;
        }
        // 后端在 /status 里已经明确说「这台机器没有这项能力」：别再打这个接口，
        // 直接把原因写上（省一次请求，也不用等超时才知道）。
        if (feature.capability) {
            const reported = Backend.capability(feature.capability);
            if (reported && reported.available === false) {
                this.setState(feature, {
                    state: 'unavailable',
                    detail: String(reported.reason || '这台服务器上没有这项能力'),
                });
                return;
            }
        }
        await this.ensureEnv();
        const blocked = blockedByEnv(feature, this._env);
        if (blocked) {
            this.setState(feature, { state: 'unavailable', detail: blocked });
            return;
        }
        // 有的功能需要真跑一次才能判断能不能用（比如保存压缩：要确认服务端收不收 gzip）
        let result;
        try {
            if (typeof feature.probe === 'function') {
                result = await feature.probe(this);
            } else {
                const round = this._probeRound;
                const key = feature.probePath;
                if (round && key) {
                    if (!round.has(key)) round.set(key, this.fetchJson(key, { method: 'GET' }));
                    result = await round.get(key);
                } else {
                    result = await this.fetchJson(key, { method: 'GET' });
                }
            }
        } catch (error) {
            result = { status: 0, body: { error: error?.message || String(error) } };
        }
        // 记住「后端在不在 / 什么版本」：其它模块（SW 注册、卡顿上报、头像缩图）只在这里确认后才发请求。
        // 404 = 插件路由不存在（没装后端）；但「能力接口自己返回的 JSON 404」不算——
        // 例如没有备份目录时 /backups/status 就是 404 + {ok:false}，不能把整个后端拉黑 5 分钟。
        const capability404 = result.status === 404 && result.body && result.body.ok === false;
        // 只有「插件自己的探测路径」404 才算没装后端；自定义 probe（例如保存压缩打 /api/ping）
        // 拿到 404 不能把整个后端标成不存在。
        const pluginProbe = !feature.probe && String(feature.probePath || '').startsWith('/api/plugins/tavern-tools/');
        if (result.status === 404 && !capability404 && pluginProbe) Backend.noteAbsent();
        else if (result.status === 200 && result.body?.version) {
            // 保留已发现的能力表：以前只传版本会把 caps 清空，cap() 门控就形同虚设
            Backend.note(result.body.version, result.body.capabilities || Backend.state().caps || {});
        }
        const http = classifyHttp(result.status);
        /** @type {{state: string, status?: any, detail?: string, body?: any}} */
        let classified = result.status === 0
            ? { ...http, detail: `请求超时 / 网络不可达（${Math.round(PROBE_TIMEOUT_MS / 1000)} 秒）：后端可能慢、或被反代/CDN 拦住` }
            : http;
        if (http.state !== 'ok') {
            // 5xx 但后端说明了原因（脚本跑不起来 / 目录不存在）：这是「不可用」，
            // 不是「报错」。原因塞进 title，鼠标停留能看到，界面上不制造红色警报感。
            if (result.body && result.body.reason) {
                classified = { state: 'unavailable', detail: String(result.body.reason) };
            }
        } else if (!result.body) {
            // 200 但没有任何可用 body：按「没连上」处理，别吓用户
            classified = { state: 'offline' };
        } else {
            const interpreted = feature.interpret?.(result.body);
            classified = {
                ...(interpreted || {
                    state: 'bad',
                    detail: `HTTP 200，响应体：${JSON.stringify(result.body).slice(0, 160)}`,
                }),
                body: result.body,
            };
        }
        debug(`探测 ${feature.id}:`, classified.state);
        this.setState(feature, classified);
        // 有些开关的状态由后端说了算（补丁总开关）：刷新页面/换设备后以服务端为准，别信 localStorage
        if (feature.syncToggleFromBackend && classified.body) {
            const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
            if (toggle) toggle.checked = classified.body.mode === 'materialized';
        }
    },

    /**
     * 同源请求。任何失败都折成 { status: 0 }，不抛、不打印——
     * 后端不存在时这是最常见的情况，不该在控制台留下红字。
     */
    async fetchJson(path, options = {}) {
        const init = /** @type {any} */ (options);
        const timeoutMs = Number.isFinite(init.timeoutMs) ? init.timeoutMs : PROBE_TIMEOUT_MS;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const headers = await requestHeaders();
            const response = await fetch(path, {
                ...init,
                headers: { ...headers, ...(init.headers || {}) },
                signal: controller.signal,
                cache: 'no-store',
            });
            let body = null;
            try {
                body = await response.json();
            } catch (e) {
                // 200 但 body 读不完 / 不是 JSON（弱网被 abort、反代返回错误页）：
                // 这属于「没连上/没读到」，不是「后端响应不认识」。
                debug(`响应解析失败 ${path}`, e?.message);
                // 但非 2xx 的 HTML 页面（例如没装后端时的酒馆 404 页）要保留真实状态码，
                // 否则面板会把「没装后端」显示成「连不上后端」——这正是用户看到「请检查服务器连接」的来源。
                return { status: response.ok ? 0 : response.status, body: null };
            }
            return { status: response.ok ? 200 : response.status, body };
        } catch (error) {
            debug(`请求 ${path} 失败`, error?.message);
            return { status: 0, body: null };
        } finally {
            clearTimeout(timer);
        }
    },

    /** 更新一行：标签档位 + 开关可用性 + 已开功能的挂载状态。 */
    setState(feature, state) {
        this._state[feature.id] = state;
        if (state.body) this._bodies[feature.id] = state.body;

        // 行状态挂到 DOM：样式据此决定「可用时不灰、不可用才灰」
        const row = document.querySelector(`.stmd-beta-row[data-beta="${feature.id}"], .stmd-patch[data-beta="${feature.id}"]`);
        if (row) row.dataset.state = state.state;

        const reason = document.getElementById(`stmd_beta_${feature.id}_reason`);
        if (reason) {
            // 「用不了」的时候把原因直接写出来（不是只放在 chip 的 title 里让人猜）
            const show = ['unavailable', 'bad', 'error', 'offline'].includes(state.state);
            reason.style.display = show ? '' : 'none';
            reason.textContent = show ? String(state.detail || '') : '';
        }
        // 有真实统计就替换掉写死的收益文案（比如人设头像：几张 / 多少 MB）
        const benefitEl = document.getElementById(`stmd_beta_${feature.id}_benefit`);
        if (benefitEl && state.effect) benefitEl.textContent = state.effect;
        const chip = document.getElementById(`stmd_beta_${feature.id}_state`);
        if (chip) {
            const info = STATE_TEXT[state.state] || STATE_TEXT.error;
            chip.textContent = info.text;
            chip.dataset.tone = info.tone;
            chip.title = state.detail || '';
        }

        const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        const settings = this.getSettings()[feature.id];
        // 「直接开关型」功能（保存压缩、设置复用）的真实状态在模块自己的设置里
        const enabled = typeof feature.isEnabled === 'function' ? Boolean(feature.isEnabled()) : Boolean(settings?.enabled);
        const ready = state.state === 'ready';

        if (toggle) {
            // 纯前端模式：所有后端功能一律显示「未勾选 + 不可用」——它们就是关着的，
            // 不因为 localStorage 里还留着上次的偏好而看起来「开着」。
            const pureFrontend = feature.backend !== false && Backend.mode() !== 'installed';
            // 只有「可用」才允许勾选；其余一律置灰，界面上不给操作入口。
            toggle.disabled = pureFrontend || !ready;
            toggle.checked = !pureFrontend && ready && enabled;
            // 折叠里的子项和补丁条目一样，用「已启用 / 已关闭」而不是「开启」
            const label = toggle.closest('.stmd-patch-toggle')?.querySelector('span');
            if (label) label.textContent = toggle.checked ? '已启用' : '已关闭';
        }

        if (!ready) {
            // 后端不在了：就地收起来，别让面板停在一个不工作的状态。
            this.unmount(feature);
            return;
        }

        if (enabled && !feature.directToggle) {
            this.mount(feature);
            this.renderDetail(feature, state.detail || '');
        }
        if (feature.inFold) this.updateFoldSummary(feature.inFold);
    },

    // ── 功能面板（只在探测通过且用户开启后渲染）────────────

    mount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel || panel.dataset.mounted === '1') return;
        panel.dataset.mounted = '1';
        panel.style.display = '';
        panel.innerHTML = panelHtml(feature, this);
        this.bindPanel(feature);
        this.syncFoldChildren(feature, panel);
        this.renderDetail(feature, this.stateOf(feature.id).detail || '');
    },

    unmount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel) return;
        panel.dataset.mounted = '';
        panel.style.display = 'none';
        panel.innerHTML = '';
    },

    panelHtml(feature) {
        // 有自定义面板的功能（比如扩展体积清理）自己负责渲染
        if (typeof feature.renderPanel === 'function') return feature.renderPanel(feature, this);
        const buttons = (feature.actions || []).map((action, index) => (
            `<button type="button" data-beta-action="${index}">${action.label}</button>`
        )).join('');
        // 两行：上面是「现在什么情况」，下面是「上一次操作的结果」。
        // 以前只有一行，动作执行完把回执画上去，状态数字就被覆盖成 0 了。
        return `<div class="stmd-beta-line" id="stmd_beta_${feature.id}_detail"></div>
                            <div class="stmd-beta-line stmd-beta-effect" id="stmd_beta_${feature.id}_effect"></div>
                            <div class="stmd-beta-line stmd-beta-action-line" id="stmd_beta_${feature.id}_line"></div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">刷新页面</button>
                                ${buttons}
                            </div>`;
    },

    renderDetail(feature, text) {
        const el = document.getElementById(`stmd_beta_${feature.id}_detail`);
        if (el) el.textContent = text || '';

        // 「效果」行：告诉用户这个功能到底改善了什么（数字来自后端返回的体积累加）
        const effectEl = document.getElementById(`stmd_beta_${feature.id}_effect`);
        if (effectEl) {
            let line = '';
            if (typeof feature.effect === 'function') {
                try {
                    line = feature.effect(this.stateOf(feature.id).body || {}) || '';
                } catch {
                    line = '';
                }
            }
            effectEl.textContent = line;
            effectEl.style.display = line ? '' : 'none';
        }
    },

    renderLine(feature, text) {
        const line = document.getElementById(`stmd_beta_${feature.id}_line`);
        if (line) line.textContent = text || '';
    },

    bindPanel(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel) return;
        if (typeof feature.bindPanel === 'function') {
            feature.bindPanel(feature, this, panel);
            return;
        }
        panel.querySelectorAll('[data-beta-action]').forEach((button) => {
            button.addEventListener('click', () => {
                const action = feature.actions[Number(button.dataset.betaAction)];
                if (action) this.runAction(feature, action);
            });
        });
        panel.querySelector(`#stmd_beta_${feature.id}_reload`)?.addEventListener('click', () => location.reload());
    },

    /** 读取后端终端信息（平台、shell、工作目录）；老后端没有这个接口时自动收起终端入口。 */
    async ensureTerminalInfo() {
        if (this._terminalInfo) {
            if (this._terminalInfo.available !== false) this.renderTerminalInfo();
            return this._terminalInfo;
        }
        if (this._terminalLoading) return this._terminalLoading;
        this._terminalLoading = (async () => {
            try {
                const result = await this.fetchJson('/api/plugins/tavern-tools/terminal/info', { method: 'GET' });
                if (result.status === 200 && result.body?.ok) {
                    this._terminalInfo = result.body;
                    this.renderTerminalInfo();
                    this.updateGuide();
                    return result.body;
                }
                if (result.status === 403) {
                    // 多人模式里的普通用户：终端、实时后端、一键卸载都是管理员专属。
                    this._terminalInfo = { available: false, admin: false, reason: 'admin-only' };
                    this.updateGuide();
                    return this._terminalInfo;
                }
                // 前端先更新、后端还是旧版（没有 /terminal/info）：收起入口，别留一个点了就 404 的黑框。
                this._terminalInfo = { available: false, reason: result.status === 404 ? 'old-backend' : 'offline' };
                this.updateGuide();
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
        if (input) input.placeholder = `输入命令，Ctrl+Enter 发送（${info.label || '后端'}）`;
        const output = document.getElementById('stmd_terminal_output');
        if (output && !output.textContent) {
            output.textContent = `${info.label || '后端'} · ${info.cwd || ''}\n输入命令后点「发送」（Ctrl+Enter 也行）。\n`;
        }
    },

    async sendTerminalCommand() {
        if (this._terminalRunning || !this._devtoolsEnabled) return;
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
            const result = await this.fetchJson('/api/plugins/tavern-tools/terminal/run', {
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

    /** 等酒馆重启回来，然后自动重新探测全部状态。 */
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
        // 后端已经换成新进程：丢掉旧缓存的能力 / 源码目录 / 环境结论，再走一次完整探测。
        this._terminalInfo = null;
        this._codeFiles = null;
        this._codeCurrent = null;
        this._codeUnavailable = false;
        this._codeReq += 1;
        const codeVersion = document.getElementById('stmd_code_version');
        if (codeVersion) codeVersion.textContent = '点开读取';
        this._env = null;
        this._envPromise = null;
        this._probed = false;
        try { await this.probeAll({ force: true }); } catch { /* 探测错误留给面板状态 */ }
        append(`[状态已重新获取 · v${Backend.version() || health.version || '?'}]\n`);
        if (meta) meta.textContent = '重启完成，状态已刷新';
        return true;
    },

    /** 实时后端：列出当前安装目录里实际在跑的源码文件（只读、管理员专属）。 */
    async ensureCodeList(force = false) {
        if (!this._devtoolsEnabled) return null;
        if (this._codeLoading) return this._codeLoading;
        if (this._codeFiles && !force) return this._codeFiles;
        this._codeLoading = (async () => {
            try {
                const result = await this.fetchJson('/api/plugins/tavern-tools/code/list', { method: 'GET' });
                if (result.status !== 200 || !result.body?.ok) {
                    if (result.status === 404) {
                        this._codeUnavailable = true;
                        this.updateGuide();
                    }
                    return null;
                }
                this._codeFiles = Array.isArray(result.body.files) ? result.body.files : [];
                const version = document.getElementById('stmd_code_version');
                if (version) version.textContent = `v${result.body.version || '?'} · ${this._codeFiles.length} 个文件`;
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
            const preferred = files.find((file) => file.path === 'services/plugins/tavern-tools/index.mjs');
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
        const result = await this.fetchJson(`/api/plugins/tavern-tools/code/file?path=${encodeURIComponent(rel)}`, { method: 'GET' });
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
            this._terminalInfo = { ...(this._terminalInfo || {}), admin: false };
            this.updateGuide();
        } else if (view) {
            view.textContent = '';
            if (meta) meta.textContent = `读取失败（${result.body?.reason || result.status}）`;
        }
    },

    /**
     * 一键卸载后端：后端用现有安装器还原物化补丁、停辅助服务、摘头像/插件、清安装目录。
     * 前端小美化集在 extensions 里，不归安装器管，所以卸载后它仍然在。
     */
    async uninstallBackend() {
        const button = document.getElementById('stmd_backend_uninstall');
        const note = document.getElementById('stmd_backend_uninstall_note');
        if (button?.disabled) return;
        if (!window.confirm('确定卸载后端？\n\n会还原物化的酒馆源码、停止 maintenance / blur 辅助服务、摘掉头像插件对 index.html 和派生图的改动，并删除 tavern-tools / tavern-avatar 插件与后端安装目录。\n\n前端「小美化集」、角色卡和聊天数据不受影响。')) return;
        if (button) button.disabled = true;
        if (note) note.textContent = '正在卸载：还原源码、停辅助服务、删除插件…';
        // 还原补丁 + 跑清理脚本可能超过探测用的 12 秒超时，这里单独放宽。
        const result = await this.fetchJson('/api/plugins/tavern-tools/uninstall', {
            method: 'POST', body: JSON.stringify({ purge: true }), timeoutMs: 120000,
        });
        const http = classifyHttp(result.status);
        if (http.state !== 'ok' || !result.body?.ok) {
            if (button) button.disabled = false;
            if (note) {
                const detail = result.body?.reason || (result.status ? `HTTP ${result.status}` : '后端没有回应');
                const tail = result.body?.output ? `：${String(result.body.output).slice(-300)}` : '';
                note.textContent = `卸载失败：${detail}${tail}`;
            }
            return;
        }
        if (result.body?.restarting) {
            if (note) note.textContent = '后端已卸载，酒馆正在重启…';
            await new Promise((resolve) => setTimeout(resolve, RESTART_GRACE_MS));
            let gone = false;
            for (let i = 0; i < RESTART_MAX_POLLS; i += 1) {
                try {
                    const response = await fetch('/api/plugins/tavern-tools/health', { cache: 'no-store' });
                    if (response.status === 404) { gone = true; break; }
                } catch { /* 重启过程中连接会断，继续等 */ }
                await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
            }
            if (gone) {
                if (note) note.textContent = '已卸载，正在刷新页面…';
                try {
                    Backend.setMode('none');
                    Backend.clear();
                } catch { /* 隐私模式 */ }
                await new Promise((resolve) => setTimeout(resolve, 800));
                location.reload();
                return;
            }
            if (note) note.textContent = '卸载已完成，但没等到酒馆恢复：请手动重启后刷新页面。';
            if (button) button.disabled = false;
            return;
        }
        // Windows 手动模式没有自动重启通道：安装器已经清理完，用户重启一次酒馆即可。
        if (note) note.textContent = '后端已卸载。请手动重启酒馆，然后刷新页面。';
    },

    /**
     * 后端更新会重启酒馆：这段时间接口是断的。
     * 不要立刻 probe（那只会显示「后端报错」），而是轮询等它起来，再提示刷新。
     */
    async waitForRestart(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        const reload = panel?.querySelector(`#stmd_beta_${feature.id}_reload`);
        const started = Date.now();
        this.renderLine(feature, '酒馆正在重启…等它回来（页面会断开几秒）');

        const alive = async () => {
            const result = await this.fetchJson('/api/plugins/tavern-tools/update/check', { method: 'GET' });
            return result.status === 200;
        };

        // 等 3 秒再开始探：重启命令本身有 0.9 秒延迟，太快探到的是旧进程
        await new Promise((resolve) => setTimeout(resolve, RESTART_GRACE_MS));
        for (let i = 0; i < RESTART_MAX_POLLS; i += 1) {
            if (await alive()) {
                const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
                this.renderLine(feature, `重启完成（约 ${seconds} 秒）：点「刷新页面」加载新版本`);
                if (reload) reload.style.display = '';
                await this.probe(feature);
                return true;
            }
            await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
        }
        this.renderLine(feature, '等了约 60 秒仍连不上：请手动刷新页面；还是不行就检查酒馆进程是否在运行');
        if (reload) reload.style.display = '';
        return false;
    },

    async runAction(feature, action) {
        // 危险动作先问一句（比如「立即更新」会重跑安装脚本）
        if (action.confirm && !window.confirm(action.confirm)) return;
        this.renderLine(feature, `${action.label}…`);
        const result = await this.fetchJson(action.path, {
            method: action.method,
            body: action.method === 'GET' ? undefined : JSON.stringify(action.body || {}),
        });
        const http = classifyHttp(result.status);
        if (http.state !== 'ok') {
            // 5xx 且后端说明了原因（比如脚本跑不起来）：当成「不可用」，把原因显示出来。
            if (result.body && result.body.reason) {
                this.setState(feature, { state: 'unavailable', detail: String(result.body.reason) });
                return;
            }
            this.setState(feature, http);
            return;
        }
        // 后端要重启时不能立刻 probe：那段时间接口是断的，只会显示"后端报错"
        if (result.body?.restarting) {
            await this.waitForRestart(feature);
            return;
        }
        // 先显示这次动作的回执，再重新拉一次状态，避免「可清几份」停在旧数字。
        const custom = typeof feature.formatResult === 'function' ? feature.formatResult(result.body, action) : '';
        const message = custom || this.formatActionMessage(action, result.body);
        if (action.skipAfterAction) {
            // 比如「封存」：后端马上要重启/装死，这时候 probe 只会显示「后端报错」
            this.renderLine(feature, message);
            return;
        }
        if (action.refresh) await this.probe(feature);
        this.renderLine(feature, message);
    },

    /** 通用回执兜底：功能自己没给 formatResult 时才走这里。 */
    formatActionMessage(action, body) {
        if (!body) return action.method === 'GET' ? '状态已刷新' : '完成';
        if (body.restarting) return '已更新，正在重启酒馆（页面会断开几秒，稍后刷新即可）';
        if (body.hint) return String(body.hint);
        if (Array.isArray(body.deleted)) {
            return body.dryRun
                ? `预览：会删 ${body.wouldDelete ?? 0} 份，省 ${body.savedMB ?? 0} MB`
                : `已删 ${body.deleted.length} 份，省 ${body.savedMB ?? 0} MB`;
        }
        if (body.dryRun === true) return '预览完成（没有真的删/改）';
        return action.method === 'GET' ? '状态已刷新' : '完成';
    },
};
