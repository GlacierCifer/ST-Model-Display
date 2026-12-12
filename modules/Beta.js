/**
 * 「测试中」：依赖自建后端的功能。
 *
 * 为什么单独成组、而且必须先探测：
 * 这类功能的前提是「服务器上额外跑了一个服务」，绝大多数用户没有。
 * 1.9.28 移除「角色卡头像优化」就是因为它在没有后端的机器上偶发失败请求——
 * 用户看到的是控制台红字和慢半拍的首屏，却不知道那是自己「没装后端」。
 *
 * 因此这一组的行为约定写死在这里，新增后端功能照这个来：
 *   1. 只有用户展开「测试中」时才发探测请求，一次会话最多一次（除非点「重新检测」）；
 *   2. 探测失败只写 debug 日志：不 toast、不 console.error、不自动重试；
 *   3. 没通过探测：开关 disabled、面板不渲染、不发任何业务请求；
 *   4. 通过探测也只是「可用」，功能默认关闭，用户勾选后才挂载；
 *   5. 运行中一旦后端消失（404/网络错），立刻退回「不可用」，不反复重试。
 */
import { debug } from './util.js';
import { requestHeaders } from './shared/request-headers.js';

/** 探测请求的超时：后端在内网/本机时毫秒级，3 秒够用又不至于卡住面板。 */
const PROBE_TIMEOUT_MS = 3000;

/** 每个功能的最低后端版本。后端 /status 要返回 { ok:true, version:"x.y.z" }。 */
const MIN_BACKEND_VERSION = '1.0.0';

/** 把 "1.2.3" 拆成数字数组，非数字段按 0。 */
const parseVersion = (value) => String(value ?? '')
    .split('.')
    .map((part) => parseInt(part, 10) || 0);

/** 纯函数：candidate 是否 >= 要求版本。导出给自测用。 */
export function versionAtLeast(candidate, required) {
    const a = parseVersion(candidate);
    const b = parseVersion(required);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
        const diff = (a[i] || 0) - (b[i] || 0);
        if (diff !== 0) return diff > 0;
    }
    return true;
}

/**
 * 纯函数：把一次探测的「HTTP 状态 + JSON」翻译成一个状态。
 * 单独抽出来是为了能在 node 里断言，不必真起一个后端。
 *
 * @returns {{state:'ready'|'missing'|'auth'|'offline'|'error'|'old'|'bad', version?:string, status?:number}}
 */
export function classifyProbe(status, body) {
    if (status === 0) return { state: 'offline' };
    if (status === 404) return { state: 'missing' };
    if (status === 401 || status === 403) return { state: 'auth', status };
    if (status >= 500) return { state: 'error', status };
    if (status !== 200) return { state: 'error', status };
    if (!body || body.ok !== true) return { state: 'bad', status };
    const version = String(body.version || '');
    if (!versionAtLeast(version, MIN_BACKEND_VERSION)) {
        return { state: 'old', version };
    }
    return { state: 'ready', version };
}

/** 状态 → 界面上的文字与颜色档位。 */
const STATE_TEXT = {
    unknown: { text: '未检测', tone: 'idle' },
    checking: { text: '检测中…', tone: 'idle' },
    ready: { text: '可用', tone: 'ok' },
    missing: { text: '未检测到后端', tone: 'off' },
    offline: { text: '连不上后端', tone: 'off' },
    auth: { text: '后端无权限', tone: 'off' },
    error: { text: '后端报错', tone: 'warn' },
    old: { text: '后端版本过旧', tone: 'warn' },
    bad: { text: '后端响应不认识', tone: 'warn' },
};

/**
 * 测试中的功能清单。新增一个后端功能就加一条：
 * probePath 只读（GET），返回 { ok, version, ... }；调用路径同源，免证书免依赖。
 */
export const BETA_FEATURES = [
    {
        id: 'dedupe',
        title: '角色卡去重',
        note: '角色卡里的同一份数据会被酒馆存两遍（chara 与 ccv3）。去重保留 V2，体积约减一半。需要服务器上装 stmd-dedupe 后端插件。',
        probePath: '/api/plugins/stmd-dedupe/status',
        endpoints: {
            dedupe: '/api/plugins/stmd-dedupe/dedupe',
            auto: '/api/plugins/stmd-dedupe/auto',
        },
    },
];

export const BetaModule = {
    name: 'stmd_beta',

    /** 运行时状态：不落盘（每次会话重新探测），避免把「上次能连」当成现在能连。 */
    _state: {},
    _probed: false,

    getSettings() {
        const settings = (extension_settings.misc_beautify ||= {});
        settings.beta ||= {};
        for (const feature of BETA_FEATURES) {
            settings.beta[feature.id] ||= { enabled: false };
        }
        return settings.beta;
    },

    saveSettings() {
        try { saveSettingsDebounced(); } catch (e) { debug('保存测试中设置失败', e); }
    },

    stateOf(id) {
        return this._state[id] || { state: 'unknown' };
    },

    // ── 渲染 ──────────────────────────────────────────────

    renderSettingsHtml() {
        const rows = BETA_FEATURES.map((feature) => `
                        <div class="stmd-beta-row" data-beta="${feature.id}">
                            <label class="checkbox_label" title="未检测到后端时不可用">
                                <input type="checkbox" id="stmd_beta_${feature.id}_toggle" disabled>
                                <span>${feature.title}</span>
                            </label>
                            <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">未检测</span>
                            <div class="stmd-beta-note">${feature.note}</div>
                            <div class="stmd-beta-panel" id="stmd_beta_${feature.id}_panel" style="display: none;"></div>
                        </div>`).join('');

        return `
                    <div class="stmd-group" data-group="beta">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>测试中</span>
                            <span class="stmd-group-state" id="stmd_beta_group_state"></span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">
                            <div class="stmd-beta-intro">
                                这一组依赖你自建的后端服务（不是酒馆自带）。检测不到时整块置灰，不发请求、不报错；
                                <a href="#" id="stmd_beta_recheck">重新检测</a>
                            </div>
${rows}
                        </div>
                    </div>`;
    },

    bindSettingsEvents() {
        const recheck = document.getElementById('stmd_beta_recheck');
        if (recheck) {
            recheck.addEventListener('click', (event) => {
                event.preventDefault();
                this._probed = false;
                this.probeAll();
            });
        }

        // 展开「测试中」时才探测：不展开就不发任何请求。
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (group) {
            const head = group.querySelector('.stmd-group-head');
            head?.addEventListener('click', () => this.ensureProbed());
            if (group.classList.contains('is-open') || group.querySelector('.stmd-group-body')?.style.display === 'block') {
                this.ensureProbed();
            }
        }

        for (const feature of BETA_FEATURES) {
            document.getElementById(`stmd_beta_${feature.id}_toggle`)
                ?.addEventListener('change', (event) => {
                    const enabled = Boolean(event.target.checked);
                    this.getSettings()[feature.id].enabled = enabled;
                    this.saveSettings();
                    if (enabled) this.mount(feature);
                    else this.unmount(feature);
                });
        }
    },

    /** 一次会话只探测一次；面板重新展开不会重复发请求。 */
    ensureProbed() {
        if (this._probed) return;
        this._probed = true;
        this.probeAll();
    },

    async probeAll() {
        for (const feature of BETA_FEATURES) {
            this.setState(feature, { state: 'checking' });
        }
        await Promise.all(BETA_FEATURES.map((feature) => this.probe(feature)));
    },

    async probe(feature) {
        const result = await this.fetchJson(feature.probePath, { method: 'GET' });
        const classified = classifyProbe(result.status, result.body);
        debug(`探测 ${feature.id}:`, classified);
        this.setState(feature, classified);
    },

    /**
     * 同源请求。任何失败都折成 { status: 0 }，不抛、不打印——
     * 后端不存在时这是最常见的情况，不该在控制台留下红字。
     */
    async fetchJson(path, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
        try {
            const headers = await requestHeaders();
            const response = await fetch(path, {
                ...options,
                headers: { ...headers, ...(options.headers || {}) },
                signal: controller.signal,
                cache: 'no-store',
            });
            let body = null;
            try { body = await response.json(); } catch (e) { body = null; }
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
        const previous = this.stateOf(feature.id);
        this._state[feature.id] = state;

        const chip = document.getElementById(`stmd_beta_${feature.id}_state`);
        if (chip) {
            const info = STATE_TEXT[state.state] || STATE_TEXT.error;
            chip.textContent = info.text;
            chip.dataset.tone = info.tone;
            chip.title = state.version ? `后端版本 ${state.version}` : '';
        }

        const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        const settings = this.getSettings()[feature.id];
        const ready = state.state === 'ready';

        if (toggle) {
            // 只有「可用」才允许勾选；其余一律置灰，界面上不给操作入口。
            toggle.disabled = !ready;
            toggle.checked = ready && Boolean(settings.enabled);
        }

        if (!ready) {
            // 后端不在了：如果原来开着，就地收起来，别让面板停在一个不工作的状态。
            if (previous.state === 'ready') this.unmount(feature);
            const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
            if (panel) {
                panel.style.display = 'none';
                panel.innerHTML = '';
            }
            return;
        }

        if (settings.enabled) this.mount(feature);
    },

    // ── 功能面板（只在探测通过且用户开启后渲染）────────────

    mount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel || panel.dataset.mounted === '1') return;
        panel.dataset.mounted = '1';
        panel.style.display = '';
        panel.innerHTML = this.panelHtml(feature);
        this.bindPanel(feature);
        this.refreshStatus(feature);
    },

    unmount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel) return;
        panel.dataset.mounted = '';
        panel.style.display = 'none';
        panel.innerHTML = '';
    },

    panelHtml(feature) {
        if (feature.id === 'dedupe') {
            return `
                            <div class="stmd-beta-line" id="stmd_beta_dedupe_line">读取中…</div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_beta_dedupe_refresh">刷新状态</button>
                                <button type="button" id="stmd_beta_dedupe_dry">预览可省空间</button>
                                <button type="button" id="stmd_beta_dedupe_run">立即去重</button>
                            </div>`;
        }
        return '';
    },

    bindPanel(feature) {
        if (feature.id !== 'dedupe') return;
        document.getElementById('stmd_beta_dedupe_refresh')
            ?.addEventListener('click', () => this.refreshStatus(feature));
        document.getElementById('stmd_beta_dedupe_dry')
            ?.addEventListener('click', () => this.runDedupe(feature, { dryRun: true }));
        document.getElementById('stmd_beta_dedupe_run')
            ?.addEventListener('click', () => this.runDedupe(feature, { dryRun: false }));
    },

    async refreshStatus(feature) {
        const line = document.getElementById('stmd_beta_dedupe_line');
        if (!line) return;
        const result = await this.fetchJson(feature.probePath, { method: 'GET' });
        const classified = classifyProbe(result.status, result.body);
        if (classified.state !== 'ready') {
            // 运行中后端消失：退回未检测状态，面板自己会收起。
            this.setState(feature, classified);
            return;
        }
        const status = result.body || {};
        line.textContent = `${status.cards ?? '?'} 张角色卡 · ${Number(status.totalMB ?? 0).toFixed(1)} MB`
            + ` · 含 V3 ${status.withCcv3 ?? '?'} 张`
            + (status.auto ? ' · 自动去重已开' : '');
    },

    async runDedupe(feature, { dryRun }) {
        const line = document.getElementById('stmd_beta_dedupe_line');
        if (line) line.textContent = dryRun ? '正在统计…' : '正在去重…（大卡库需要一会）';
        const result = await this.fetchJson(feature.endpoints.dedupe, {
            method: 'POST',
            body: JSON.stringify({ keep: 'chara', scope: 'all', dry: Boolean(dryRun) }),
        });
        const classified = classifyProbe(result.status, result.body);
        if (classified.state !== 'ready') {
            this.setState(feature, classified);
            if (line) line.textContent = '后端不可用了，已收起这一项。';
            return;
        }
        const body = result.body || {};
        if (line) {
            if (body.ok === false) {
                line.textContent = `失败：${body.error || '后端没说明原因'}`;
            } else if (dryRun) {
                const stats = body.stats || {};
                line.textContent = `可省 ${Number(body.savedMB ?? 0).toFixed(1)} MB`
                    + (stats.cards ? ` · ${stats.cards} 张卡` : '');
            } else {
                const stats = body.stats || {};
                line.textContent = `完成 · ${stats.cards ?? '?'} 张 · ${Number(stats.totalMB ?? 0).toFixed(1)} MB`;
            }
        }
    },
};
