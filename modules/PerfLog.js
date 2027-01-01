/**
 * 卡顿日志（长线性能数据）。
 *
 * 只记录「慢」：longtask ≥120ms、慢请求 ≥1.5s、启动到就绪；
 * 批量上报（20 秒一次 / 页面隐藏时），开启时也几乎不占 CPU。
 * 每条都带「当时在干什么」：点击时记录最近的操作区域（角色列表 / 设置 / 聊天…），
 * 没有上下文就记「其他」。面板可看排行榜，也可一键关闭。
 */
import { eventSource, event_types } from '../../../../../script.js';
import { Backend } from './Backend.js';
import { bindDiagnosticsButton } from './ResumeDiag.js';
import { t, MESSAGES } from './shared/messages.js';
import { PERF_LOG_LEGACY_IDS } from './shared/legacy-ui-ids.js';
import { escapeHtml } from './util.js';

const ENABLED_KEY = 'stmd.perflog.enabled';

const API = '/api/plugins/tavern-tools/telemetry/event';
const MAX_QUEUE = 300;
const MAX_RECENT = 200;
const FLUSH_MS = 20000;

const FEATURE_SELECTORS = [
    ['#rm_print_characters_block', 'perfLog.feature.characters'],
    ['#user_avatar_block', 'perfLog.feature.personas'],
    ['#WorldInfo', 'perfLog.feature.worldInfo'],
    ['#extensions_settings', 'perfLog.feature.extensions'],
    ['#character_popup', 'perfLog.feature.characterEdit'],
    ['#chat', 'perfLog.feature.chat'],
    ['#send_textarea', 'perfLog.feature.input'],
    ['#top-settings-holder', 'perfLog.feature.topMenu'],
    ['#backgrounds', 'perfLog.feature.backgrounds'],
    ['#right-nav-panel', 'perfLog.feature.rightPanel'],
    ['#persona-management-button', 'perfLog.feature.personaManagement'],
];

const state = {
    enabled: true,
    started: false,
    collectorsOn: false,   // 采集器（Observer / 定时器）是否已装：和「用户开着」分开，才能在会话内重新开启
    queue: [],
    recent: [],            // 最近事件环形缓冲：上传后会清空 queue，但本地仍留一份供启动诊断导出
    context: '',
    contextAt: 0,
    timer: null,
    observers: [],
    pointerHandler: null,
    pagehideHandler: null,
};

const now = () => Date.now();
const fmtSec = (ms) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);

function featureOf(element) {
    if (!element || !element.closest) return '';
    for (const [selector, name] of FEATURE_SELECTORS) {
        if (element.closest(selector)) return name;
    }
    return '';
}

function contextLabel() {
    return now() - state.contextAt < 8000 && state.context ? state.context : 'perfLog.feature.other';
}

function bucketFor(url) {
    const path = String(url).split('?')[0];
    if (path.includes('/api/settings/get')) return 'perfLog.bucket.settings';
    if (path.includes('/api/characters/all') || path.includes('/api/characters/')) return 'perfLog.feature.characters';
    if (path.includes('/api/chats/recent')) return 'perfLog.bucket.recentChats';
    if (path.includes('/thumbnail') || path.includes('User%20Avatars') || path.includes('User Avatars')) return 'perfLog.bucket.thumbnails';
    if (path.includes('/api/plugins/tavern-tools')) return 'perfLog.bucket.pluginBackend';
    if (path.includes('/api/backends') || path.includes('/api/openai')) return 'perfLog.bucket.modelApi';
    if (path.includes('/api/worldinfo')) return 'perfLog.feature.worldInfo';
    if (path.includes('/api/backgrounds')) return 'perfLog.bucket.backgrounds';
    return 'perfLog.bucket.otherRequests';
}

function record(type, dur, feature, detail = '') {
    if (!state.enabled || !Number.isFinite(dur) || dur <= 0) return;
    if (state.queue.length >= MAX_QUEUE) state.queue.shift();
    state.queue.push({
        t: now(),
        type,
        dur: Math.round(dur),
        feature: storedText(feature || contextLabel()),
        detail: storedText(String(detail)).slice(0, 160),
    });
    state.recent.push(state.queue[state.queue.length - 1]);
    while (state.recent.length > MAX_RECENT) state.recent.shift();
}

async function flush(keepalive = false) {
    if (!state.enabled || !state.queue.length) return;
    // 没确认过后端就一个请求都不发：否则每 20 秒在控制台刷一个 404。
    // 队列留在内存里，等面板探测到后端之后照常上报。
    if (!Backend.available()) return;
    const events = state.queue.splice(0, state.queue.length);
    try {
        const headers = await SillyTavern.getContext().getRequestHeaders();
        await fetch(API, {
            method: 'POST',
            headers,
            keepalive,
            body: JSON.stringify({ events }),
        });
    } catch {
        // 发送失败就丢掉这一批，不重试、不打扰用户
    }
}

function observe(entryTypes, callback, options = {}) {
    try {
        if (!('PerformanceObserver' in window)) return;
        const supported = PerformanceObserver.supportedEntryTypes || [];
        if (!entryTypes.every((type) => supported.includes(type))) return;
        const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) callback(entry);
        });
        observer.observe({ entryTypes, ...options });
        state.observers.push(observer);
    } catch {
        /* 浏览器不支持就算了 */
    }
}

/** 慢请求详情只留 pathname：旧遥测把整条 URL（含 query）写进服务端，历史数据里出现过 chat=...；新事件不再带。 */
function requestPath(url) {
    try {
        return new URL(String(url), globalThis.location?.href || 'http://localhost/').pathname;
    } catch {
        return String(url || '').split('?')[0].slice(0, 160);
    }
}

async function getJson(url) {
    const headers = await SillyTavern.getContext().getRequestHeaders();
    const response = await fetch(url, { headers });
    return response.json();
}

/** 上报 / 本地队列里的 feature、detail 仍用原来那套中文标识（和后端历史数据口径一致）；展示时再按当前语言翻译。 */
const LEGACY_TEXT_KEYS = new Map(
    Object.entries(PERF_LOG_LEGACY_IDS).map(([key, zh]) => [zh, key]),
);

function storedText(value) {
    return Object.prototype.hasOwnProperty.call(PERF_LOG_LEGACY_IDS, value) ? PERF_LOG_LEGACY_IDS[value] : value;
}

function featureText(raw) {
    if (!raw) return raw;
    if (Object.prototype.hasOwnProperty.call(MESSAGES, raw)) return t(raw);
    const key = LEGACY_TEXT_KEYS.get(raw);
    return key ? t(key) : raw;
}

function fmtTime(ms) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

/** 排行 → 纯文本，方便直接贴到聊天里报告。 */
function rankToText(data) {
    const list = data?.list || [];
    if (!list.length) return t('perfLog.empty');
    const lines = [t('perfLog.rankTitle', { days: data.days })];
    list.forEach((item, index) => {
        lines.push(t('perfLog.rankLine', {
            index: index + 1,
            feature: featureText(item.feature),
            type: item.type,
            count: item.count,
            total: (item.totalMs / 1000).toFixed(1),
            median: Math.round(item.medianMs),
            max: Math.round(item.maxMs),
        }));
    });
    return lines.join('\n');
}

/** 原始事件 → 纯文本：时间 + 功能 + 类型 + 耗时 + 细节。 */
function rawToText(list) {
    if (!list.length) return t('perfLog.rawEmpty');
    return [t('perfLog.rawTitle'), ...list.slice(0, 200).map((item) =>
        `${fmtTime(item.t)} | ${featureText(item.feature)} | ${item.type} | ${Math.round(item.dur)}ms | ${featureText(item.detail || '')}`)].join('\n');
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        try {
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.style.position = 'fixed';
            textarea.style.opacity = '0';
            document.body.appendChild(textarea);
            textarea.select();
            const ok = document.execCommand('copy');
            textarea.remove();
            return ok;
        } catch {
            return false;
        }
    }
}

function downloadJson(payload, filename) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function flash(button, text) {
    if (!button.dataset.oldText) button.dataset.oldText = button.textContent;
    button.textContent = text;
    setTimeout(() => { button.textContent = button.dataset.oldText; }, 1500);
}

/**
 * 装采集器（Observer / 定时器 / 全局监听）。和 init 分开：
 * 上一会话把记录关掉时 init 会早退，本会话再打开必须靠这里补装，否则要刷新一次才生效。
 */
function installCollectors() {
    if (state.collectorsOn) return;
    state.collectorsOn = true;

    // 启动到就绪：只在 APP_READY 记一次
    try {
        eventSource.once(event_types.APP_READY, () => {
            record('startup', Math.round(performance.now()), 'perfLog.feature.startup', 'perfLog.detail.appReady');
        });
    } catch { /* ignore */ }

    // 长任务（主线程卡顿）
    observe(['longtask'], (entry) => {
        if (entry.duration >= 120) record('longtask', entry.duration, contextLabel(), entry.name || '');
    });

    // 交互慢（Event Timing API）
    observe(['event'], (entry) => {
        if (entry.duration >= 200) record('event', entry.duration, contextLabel(), entry.name || '');
    }, { durationThreshold: 104 });

    // 慢请求
    observe(['resource'], (entry) => {
        if (!/\/api\//.test(entry.name)) return;
        if (entry.duration < 1500) return;
        record('request', entry.duration, bucketFor(entry.name), requestPath(entry.name));
    });

    // 记录「最近在点哪」当上下文
    state.pointerHandler = (event) => {
        const feature = featureOf(event.target);
        if (!feature) return;
        state.context = feature;
        state.contextAt = now();
    };
    document.addEventListener('pointerdown', state.pointerHandler, { capture: true, passive: true });

    state.timer = setInterval(() => flush(false), FLUSH_MS);
    state.pagehideHandler = () => { if (state.enabled) void flush(true); };
    window.addEventListener('pagehide', state.pagehideHandler);
}

/** 真的关掉：断开观察器、停定时器、移除监听。否则“关闭卡顿日志”只是不写队列，观察器仍会一直回调。 */
function uninstallCollectors() {
    if (!state.collectorsOn) return;
    state.collectorsOn = false;
    for (const observer of state.observers) {
        try { observer.disconnect(); } catch { /* ignore */ }
    }
    state.observers = [];
    if (state.pointerHandler) {
        try { document.removeEventListener('pointerdown', state.pointerHandler, true); } catch { /* ignore */ }
        state.pointerHandler = null;
    }
    if (state.pagehideHandler) {
        try { window.removeEventListener('pagehide', state.pagehideHandler); } catch { /* ignore */ }
        state.pagehideHandler = null;
    }
    if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
    }
    // 关掉时不再补传旧队列；recent 只留最近事件供已点击的导出查看，不再增长。
    state.queue.length = 0;
}

export const PerfLog = {
    get enabled() {
        return state.enabled;
    },

    /** 启动采集；幂等。开着才装采集器。 */
    init() {
        if (state.started) return;
        state.started = true;
        state.enabled = localStorage.getItem(ENABLED_KEY) !== '0';
        if (state.enabled) installCollectors();
    },

    disable() {
        state.enabled = false;
        localStorage.setItem(ENABLED_KEY, '0');
        uninstallCollectors();
    },

    enable() {
        state.enabled = true;
        localStorage.setItem(ENABLED_KEY, '1');
        if (!state.started) this.init();
        else installCollectors();
    },

    /** 导出启动诊断用：本地尚未上传的队列 + 最近事件（不读取后端，不含其它用户数据）。 */
    snapshot() {
        return {
            enabled: state.enabled,
            started: state.started,
            pending: state.queue.map((item) => ({ ...item })),
            recent: state.recent.map((item) => ({ ...item })),
        };
    },

    /**
     * 卡顿排行：默认只露一个「记录卡顿日志」开关，详情（时间范围、排行表、导出）折叠起来。
     * 这一块排在「启动速度」下面。
     */
    renderHtml() {
        return `
                            <div class="stmd-patch" id="stmd_perflog" style="margin-top: 10px;">
                                <div class="stmd-patch-head">
                                    <span class="stmd-patch-title">${t('perfLog.title')}</span>
                                    <span class="stmd-beta-chip" data-tone="idle" id="stmd_perflog_state">—</span>
                                </div>
                                <label class="checkbox_label">
                                    <input type="checkbox" id="stmd_perflog_toggle" checked>
                                    <span>${t('perfLog.toggle')}</span>
                                </label>
                                <div class="stmd-beta-actions" id="stmd_perflog_recovery_diag_fallback" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px;">
                                    <button type="button" id="stmd_perflog_gen_diag">${t('resumeGen.exportDiag')}</button>
                                    <span class="stmd-beta-line" style="margin: 0;">${t('resumeGen.exportDiagNote')}</span>
                                </div>
                                <details class="stmd-perflog-details" id="stmd_perflog_details">
                                    <summary>${t('perfLog.details')}</summary>
                                    <div class="stmd-beta-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px;">
                                        <select id="stmd_perflog_days" class="text_pole" style="width: auto;">
                                            <option value="7">${t('perfLog.days7')}</option>
                                            <option value="14">${t('perfLog.days14')}</option>
                                            <option value="30" selected>${t('perfLog.days30')}</option>
                                        </select>
                                        <button type="button" id="stmd_perflog_refresh">${t('perfLog.refresh')}</button>
                                    </div>
                                    <div class="stmd-beta-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px;">
                                        <button type="button" id="stmd_perflog_copy_rank">${t('perfLog.copyRank')}</button>
                                        <button type="button" id="stmd_perflog_copy_raw">${t('perfLog.copyRaw')}</button>
                                        <button type="button" id="stmd_perflog_export">${t('perfLog.export')}</button>
                                    </div>
                                    <div id="stmd_perflog_table" class="stmd-beta-line">${t('perfLog.loadingDetails')}</div>
                                </details>
                            </div>`;
    },

    /** 面板建好后绑定交互；幂等。 */
    bind() {
        const root = document.getElementById('stmd_perflog');
        if (!root || root.dataset.bound === '1') return;
        root.dataset.bound = '1';

        const toggle = root.querySelector('#stmd_perflog_toggle');
        const chip = root.querySelector('#stmd_perflog_state');
        const syncChip = () => {
            if (!chip) return;
            chip.textContent = state.enabled ? t('perfLog.state.recording') : t('perfLog.state.off');
            chip.dataset.tone = state.enabled ? 'ok' : 'off';
        };
        if (toggle) {
            toggle.checked = state.enabled;
            syncChip();
            toggle.addEventListener('change', () => {
                if (toggle.checked) this.enable(); else this.disable();
                syncChip();
            });
        }

        const refresh = root.querySelector('#stmd_perflog_refresh');
        const days = root.querySelector('#stmd_perflog_days');
        if (refresh) refresh.addEventListener('click', () => this.loadRank(days?.value));
        if (days) days.addEventListener('change', () => this.loadRank(days.value));

        const copyRank = root.querySelector('#stmd_perflog_copy_rank');
        const copyRaw = root.querySelector('#stmd_perflog_copy_raw');
        const exportBtn = root.querySelector('#stmd_perflog_export');
        const genDiagBtn = root.querySelector('#stmd_perflog_gen_diag');
        if (genDiagBtn) bindDiagnosticsButton(genDiagBtn);
        this.syncRecoveryFallback();
        if (copyRank) copyRank.addEventListener('click', async () => {
            const data = await getJson(`/api/plugins/tavern-tools/telemetry/rank?days=${encodeURIComponent(days?.value || 30)}&limit=50`);
            const ok = await copyText(rankToText(data));
            flash(copyRank, ok ? t('perfLog.copied') : t('perfLog.copyFailed'));
        });
        if (copyRaw) copyRaw.addEventListener('click', async () => {
            const data = await getJson(`/api/plugins/tavern-tools/telemetry/raw?days=${encodeURIComponent(days?.value || 30)}&limit=300`);
            const ok = await copyText(rawToText(data?.list || []));
            flash(copyRaw, ok ? t('perfLog.copied') : t('perfLog.copyFailed'));
        });
        if (exportBtn) exportBtn.addEventListener('click', async () => {
            const d = encodeURIComponent(days?.value || 30);
            const [rank, raw] = await Promise.all([
                getJson(`/api/plugins/tavern-tools/telemetry/rank?days=${d}&limit=200`),
                getJson(`/api/plugins/tavern-tools/telemetry/raw?days=${d}&limit=1000`),
            ]);
            const payload = {
                exportedAt: new Date().toISOString(),
                // 别写死版本号：导出文件是拿来对版本的，写死会误导排查
                extension: 'ST-Model-Display ' + (window.__STMD_VERSION__ || '?'),
                days: Number(days?.value || 30),
                rank: rank?.list || [],
                raw: raw?.list || [],
            };
            downloadJson(payload, `stmd-perflog-${new Date().toISOString().slice(0, 10)}.json`);
            flash(exportBtn, t('perfLog.exported'));
        });

        this.loadRank(days?.value);
    },

    /**
     * 「导出恢复诊断」只在恢复面板不可用时作为备用入口显示：
     * - 恢复面板已挂载（#stmd_resume_export_diag 存在）→ 隐藏卡顿排行下的同一入口，避免两个同名按钮；
     * - 后端不可用/恢复功能关闭/纯前端 → 恢复面板没挂载，这里保留入口。
     * Beta.mount/unmount 在恢复面板出现或收起后都会调用一次。
     */
    syncRecoveryFallback() {
        try {
            if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
            const fallback = document.getElementById('stmd_perflog_recovery_diag_fallback');
            if (!fallback) return;
            const recoveryButton = document.getElementById('stmd_resume_export_diag');
            fallback.style.display = recoveryButton ? 'none' : 'flex';
        } catch { /* ignore */ }
    },

    async loadRank(days = '30') {
        const box = document.getElementById('stmd_perflog_table');
        if (!box) return;
        if (!Backend.available()) {
            box.textContent = t('perfLog.needBackend');
            return;
        }
        box.textContent = t('perfLog.loading');
        try {
            const headers = await SillyTavern.getContext().getRequestHeaders();
            const response = await fetch(`/api/plugins/tavern-tools/telemetry/rank?days=${encodeURIComponent(days)}&limit=30`, { headers });
            const data = await response.json();
            const list = data?.list || [];
            if (!list.length) {
                box.innerHTML = `<div class="stmd-beta-line">${t('perfLog.noData')}</div>`;
                return;
            }
            const rows = list.map((item, index) => `
                                <tr>
                                    <td>${index + 1}</td>
                                    <td>${escapeHtml(featureText(item.feature))}</td>
                                    <td>${Number(item.count) || 0}</td>
                                    <td>${((Number(item.totalMs) || 0) / 1000).toFixed(1)} s</td>
                                    <td>${fmtSec(Number(item.medianMs) || 0)}</td>
                                    <td>${fmtSec(Number(item.maxMs) || 0)}</td>
                                </tr>`).join('');
            box.innerHTML = `
                                <table class="stmd-beta-table" style="width: 100%; border-collapse: collapse;">
                                    <thead><tr><th>#</th><th>${t('perfLog.col.feature')}</th><th>${t('perfLog.col.count')}</th><th>${t('perfLog.col.total')}</th><th>${t('perfLog.col.median')}</th><th>${t('perfLog.col.slowest')}</th></tr></thead>
                                    <tbody>${rows}</tbody>
                                </table>
                                <div class="stmd-beta-line">${t('perfLog.footer', { total: Number(data.total) || 0, days: Number(data.days) || 0 })}</div>`;
        } catch (error) {
            box.textContent = t('perfLog.loadFailed', { error: error?.message || error });
        }
    },
};
