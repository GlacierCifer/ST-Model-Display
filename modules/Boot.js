/**
 * 启动测速：这次启动到底用了多久。
 *
 * 只报两个数（竺笋的口径）：
 *   欢迎页稳定 = 聊天区已经有内容、并且 0.5 秒内没有长任务/新资源 —— 「能看到东西了」。
 *   完全稳定   = 所有扩展脚本都到齐、1.2 秒内没有长任务和新资源 —— 「可以正常用了」。
 *
 * 为什么不再报「扩展排行」：排行只能看个量级（相邻脚本间隔里混着浏览器调度噪声），
 * 而真正想知道的是「我等了多久」，所以只留两个时间点 + 最近几次历史。
 *
 * 计时从模块加载时就开始（此时页面还在启动），不等到面板渲染。
 */

import { t as msg } from './shared/messages.js';
import { escapeHtml } from './util.js';

const RUNS_KEY = 'stmd.boot.runs';
const TIMELINE_KEY = 'stmd.boot.timeline';
const MAX_RUNS = 10;
const MAX_WAIT_MS = 180000;

/**
 * 启动时间线：从导航开始算，记录到「遮罩解除 / 主页渲染」为止。
 * 手机上没法开控制台，这个面板就是排查用的日志；点「复制日志」把 JSON 发出来即可。
 * 所有时间是 performance.now() 口径（= 从导航开始算的毫秒）。
 */
const timeline = {
    at: new Date().toISOString(),
    loadedAt: 0,      // 扩展脚本开始执行
    splashGone: 0,    // 遮罩层解除
    appReady: 0,      // 输入框可用
    homeReady: 0,     // 主页内容出现（角色卡或最近聊天）
    settings: 0,      // /api/settings/get 完成
    characters: 0,    // /api/characters/all 完成
    backgrounds: 0,   // /api/backgrounds/all 完成
    chatsRecent: 0,   // /api/chats/recent 完成
    scripts: 0,       // 已加载的扩展脚本数
    longTasks: 0,
    longTaskMs: 0,
    maxTaskMs: 0,
};

/**
 * 启动测速的观察器只服务启动阶段；测速结算后必须断开，不能在整页生命周期里
 * 继续接收每一条资源/长任务。否则用户会同时背着 Boot、PerfLog、StartupDiag 几套
 * 观察器（重复回调），而且 Boot 的 #chat 监听还会在每次消息变动时被触发。
 */
/** @type {PerformanceObserver|null} */
let resourceObserver = null;
/** @type {PerformanceObserver|null} */
let longTaskObserver = null;
let perfObserversStopped = false;
function stopPerfObservers() {
    if (perfObserversStopped) return;
    perfObserversStopped = true;
    try { resourceObserver?.disconnect(); } catch { /* ignore */ }
    try { longTaskObserver?.disconnect(); } catch { /* ignore */ }
    resourceObserver = null;
    longTaskObserver = null;
}

/**
 * 启动测速收资源时序。**不自己存一份**：以前这里 push 到一个 collected 数组，
 * 但全仓库没人读它 —— 等于整页生命周期里每条资源（图片、头像缩略图…）都永久占着内存。
 * 原生 resource buffer 已经调大到 3000 条，`resourceEnd()` 直接查它就行。
 */
try {
    performance.setResourceTimingBufferSize(3000);
} catch { /* 老浏览器没有这个 API：退回原生缓冲，只是可能少几条 */ }

try {
    resourceObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            // getEntries() 的声明类型是基类 PerformanceEntry；resource 条目实际是 PerformanceResourceTiming
            touch(/** @type {PerformanceResourceTiming} */ (entry).responseEnd || 0);
            applyResourceEntry(entry);
        }
    });
    resourceObserver.observe({ type: 'resource', buffered: true });
} catch { /* Node / 老 Safari 没有 resource 观测类型：静默跳过 */ }

/** 最近一次「有活动」的时刻（毫秒，performance 时钟）。 */
let lastActivityAt = 0;
let lastLongTaskAt = 0;
let scriptCount = -1;
let scriptChangedAt = 0;
/** 两个里程碑（0 = 还没到）。 */
const marks = { welcome: 0, settled: 0 };

function touch(at) {
    const value = Number.isFinite(at) ? at : performance.now();
    if (value > lastActivityAt) lastActivityAt = value;
}

try {
    longTaskObserver = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            lastLongTaskAt = Math.max(lastLongTaskAt, entry.startTime + entry.duration);
            touch(lastLongTaskAt);
            timeline.longTasks += 1;
            timeline.longTaskMs = Math.round(timeline.longTaskMs + entry.duration);
            timeline.maxTaskMs = Math.max(timeline.maxTaskMs, Math.round(entry.duration));
        }
    });
    longTaskObserver.observe({ entryTypes: ['longtask'] });
} catch { /* 没有 longtask 观测：只用资源和脚本计数判断 */ }

const num = (value) => (Number.isFinite(value) ? value : 0);
const fmtSec = (ms) => {
    const seconds = num(ms) / 1000;
    if (!seconds) return '—';
    return msg('boot.seconds', { value: seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2) });
};
const fmtWhen = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '--';
    const pad = (value) => String(value).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 从资源 URL 里认出所属扩展目录名（保留导出：测试与旧面板在用）。 */
export function extensionDir(value) {
    if (!value) return '';
    let pathname = '';
    try {
        pathname = new URL(value, 'http://stmd.invalid/').pathname;
    } catch {
        return '';
    }
    if (!/\.js$/i.test(pathname)) return '';
    const marker = '/scripts/extensions/';
    const at = pathname.indexOf(marker);
    if (at === -1) return '';
    const parts = pathname.slice(at + marker.length).split('/').filter(Boolean);
    const base = parts[0] === 'third-party' ? 1 : 0;
    if (parts.length < base + 2) return '';
    try {
        return decodeURIComponent(parts[base]);
    } catch {
        return parts[base];
    }
}

let homeCheckTimer = 0;
/** @type {MutationObserver|null} */
let homeObserver = null;
/** 主页已经出现后，不再需要监听 #chat 的每次 DOM 变动。 */
function stopHomeWatch() {
    if (homeObserver) {
        try { homeObserver.disconnect(); } catch { /* ignore */ }
        homeObserver = null;
    }
    if (homeCheckTimer) {
        clearTimeout(homeCheckTimer);
        homeCheckTimer = 0;
    }
}
function markHomeReady(value) {
    if (timeline.homeReady) return;
    timeline.homeReady = value;
    stopHomeWatch();
}

/** 轮询两个里程碑；到齐或超时就停。 */
function poll(onMark) {
    const now = performance.now();
    // 脚本数量变化：扩展还在陆续插入
    const count = typeof document === 'undefined' ? 0 : document.querySelectorAll('script[id$="-js"]').length;
    if (count !== scriptCount) {
        scriptCount = count;
        scriptChangedAt = now;
    }
    const quietMs = now - Math.max(lastActivityAt, lastLongTaskAt, scriptChangedAt);
    const chat = typeof document === 'undefined' ? null : document.querySelector('#chat');
    if (!marks.welcome && chat && chat.childElementCount > 0 && quietMs > 500) {
        marks.welcome = now;
        onMark?.();
    }
    if (marks.welcome && !marks.settled && quietMs > 1200 && now - scriptChangedAt > 1500) {
        marks.settled = now;
        onMark?.();
        stopPerfObservers();
        stopHomeWatch();
        return;
    }
    if (marks.settled || now > MAX_WAIT_MS) {
        stopPerfObservers();
        stopHomeWatch();
        return;
    }
    setTimeout(() => poll(onMark), 400);
}

/** 资源完成是事件：PerformanceObserver 一收到就记，比 250ms 轮询准。 */
function applyResourceEntry(entry) {
    const name = entry?.name || '';
    const end = Math.round(entry?.responseEnd || 0);
    if (!timeline.settings && name.includes('/api/settings/get')) timeline.settings = end;
    if (!timeline.characters && name.includes('/api/characters/all')) timeline.characters = end;
    if (!timeline.backgrounds && name.includes('/api/backgrounds/all')) timeline.backgrounds = end;
    if (!timeline.chatsRecent && name.includes('/api/chats/recent')) timeline.chatsRecent = end;
}

/** 主页内容是否已经渲染出来（角色卡或最近聊天）。 */
function homeReadyNow() {
    if (typeof document === 'undefined') return false;
    const cards = document.querySelectorAll('#rm_print_characters_block .character_select').length;
    const recent = document.querySelector('.welcomePanel .recentChatList');
    return cards > 0 || Boolean(recent && recent.childElementCount > 0);
}

/** 元素是否不可见（遮罩层用 display/opacity/visibility 三种方式隐藏都可能）。 */
function isHidden(el) {
    if (!el) return true;
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0;
}

/** 找到某个接口最近一次请求的完成时刻（相对导航开始）。list 由调用方一次取好，避免每 tick 扫四遍。 */
function resourceEnd(needle, list = performance.getEntriesByType('resource')) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i].name.includes(needle)) return Math.round(/** @type {PerformanceResourceTiming} */ (list[i]).responseEnd);
    }
    return 0;
}

function saveTimeline() {
    try {
        localStorage.setItem(TIMELINE_KEY, JSON.stringify(timeline));
    } catch { /* 隐私模式：这次不落盘 */ }
}

function readTimeline() {
    try {
        return JSON.parse(localStorage.getItem(TIMELINE_KEY) || 'null');
    } catch {
        return null;
    }
}

let timelineSavedAt = 0;
let sawSplash = false;

/** 每 250ms 采一次，记下每个里程碑第一次出现的时刻。 */
function sampleTimeline() {
    if (typeof document === 'undefined') return;
    const now = Math.round(performance.now());

    if (!timeline.splashGone) {
        const pre = document.getElementById('preloader');
        if (!isHidden(pre)) {
            sawSplash = true;   // 扩展加载时遮罩还在，之后消失的那一刻才是真实解除时间
        } else {
            timeline.splashGone = sawSplash ? now : (timeline.loadedAt || now);
        }
    }
    if (!timeline.appReady) {
        const textarea = document.getElementById('send_textarea');
        if (textarea && textarea.offsetParent !== null) timeline.appReady = now;
    }
    if (!timeline.homeReady && homeReadyNow()) markHomeReady(now);
    if (!timeline.settings || !timeline.characters || !timeline.backgrounds || !timeline.chatsRecent) {
        const resources = performance.getEntriesByType('resource');
        if (!timeline.settings) timeline.settings = resourceEnd('/api/settings/get', resources);
        if (!timeline.characters) timeline.characters = resourceEnd('/api/characters/all', resources);
        if (!timeline.backgrounds) timeline.backgrounds = resourceEnd('/api/backgrounds/all', resources);
        if (!timeline.chatsRecent) timeline.chatsRecent = resourceEnd('/api/chats/recent', resources);
    }
    timeline.scripts = Math.max(timeline.scripts, document.querySelectorAll('script[id$="-js"]').length);

    if (now - timelineSavedAt > 5000) {
        timelineSavedAt = now;
        saveTimeline();
    }
    const done = timeline.splashGone && timeline.appReady && timeline.homeReady && timeline.settings
        && timeline.characters && timeline.backgrounds && timeline.chatsRecent;
    if (done || now > MAX_WAIT_MS) {
        if (now > MAX_WAIT_MS) stopHomeWatch();
        saveTimeline();
        return;
    }
    setTimeout(sampleTimeline, 250);
}

/** 优先用事件（资源完成 / 遮罩属性变化 / 主页 DOM 变化 / APP_READY），轮询只兜底。 */
function watchEvents() {
    if (typeof document === 'undefined') return;

    // 1) 遮罩消失：属性变化或节点被移除都是明确事件
    const pre = document.getElementById('preloader');
    if (pre) {
        if (isHidden(pre)) {
            timeline.splashGone = timeline.loadedAt;   // 扩展加载时遮罩已经解除
        } else {
            sawSplash = true;
            const observer = new MutationObserver(() => {
                if (timeline.splashGone) return;
                if (isHidden(pre) || !pre.isConnected) {
                    timeline.splashGone = Math.round(performance.now());
                    observer.disconnect();
                    saveTimeline();
                }
            });
            observer.observe(pre, { attributes: true, attributeFilter: ['style', 'class'] });
            observer.observe(document.body, { childList: true });
        }
    }

    // 2) 主页内容：DOM 变化时检查（节流 100ms，启动期别抢 CPU）
    const scheduleHome = () => {
        if (timeline.homeReady || homeCheckTimer) return;
        homeCheckTimer = setTimeout(() => {
            homeCheckTimer = 0;
            if (!timeline.homeReady && homeReadyNow()) {
                markHomeReady(Math.round(performance.now()));
                saveTimeline();
            }
        }, 100);
    };
    if (homeReadyNow()) {
        markHomeReady(Math.round(performance.now()));
    } else {
        const chat = document.getElementById('chat') || document.body;
        homeObserver = new MutationObserver(scheduleHome);
        homeObserver.observe(chat, { childList: true, subtree: true });
    }

    // 3) APP_READY：用酒馆自己的事件，比「输入框可见」更准
    const attachReady = () => {
        try {
            const ctx = window.SillyTavern?.getContext?.();
            if (!ctx?.eventSource?.once) return false;
            ctx.eventSource.once(ctx.eventTypes?.APP_READY || 'app_ready', () => {
                if (!timeline.appReady) timeline.appReady = Math.round(performance.now());
            });
            return true;
        } catch {
            return false;
        }
    };
    if (!attachReady()) {
        let tries = 0;
        const retry = () => {
            if (attachReady() || tries >= 20) return;
            tries += 1;
            setTimeout(retry, 250);
        };
        setTimeout(retry, 250);
    }
}

if (typeof document !== 'undefined') {
    timeline.loadedAt = Math.round(performance.now());
    watchEvents();
    setTimeout(sampleTimeline, 250);
}

/** 面板里的时间线（手机上没法开控制台，这里是唯一能看到的启动日志）。 */
function timelineHtml() {
    const t = timeline.loadedAt ? timeline : readTimeline();
    if (!t) return `<div class="stmd-boot-empty">${msg('boot.noTimeline')}</div>`;
    const rows = [
        [msg('boot.timeline.label.splash'), t.splashGone && t.splashGone === t.loadedAt ? msg('boot.timeline.splashAlreadyGone', { time: fmtSec(t.splashGone) }) : fmtSec(t.splashGone)],
        [msg('boot.timeline.label.appReady'), fmtSec(t.appReady)],
        [msg('boot.timeline.label.homeReady'), fmtSec(t.homeReady)],
        [msg('boot.timeline.label.settings'), fmtSec(t.settings)],
        [msg('boot.timeline.label.characters'), fmtSec(t.characters)],
        [msg('boot.timeline.label.chatsRecent'), fmtSec(t.chatsRecent)],
        [msg('boot.timeline.label.backgrounds'), fmtSec(t.backgrounds)],
        [msg('boot.timeline.label.scripts'), msg('boot.timeline.scriptCount', { count: t.scripts })],
        [msg('boot.timeline.label.longTasks'), msg('boot.timeline.longTasks', { count: t.longTasks, total: fmtSec(t.longTaskMs), max: fmtSec(t.maxTaskMs) })],
        [msg('boot.timeline.label.recordedAt'), escapeHtml(t.at || '—')],
    ];
    return `<div class="stmd-boot-history-title">${msg('boot.detailsTitle')}</div>` +
        rows.map(([k, v]) => `<div class="stmd-boot-history-row">${k} · ${v}</div>`).join('');
}

export const BootModule = {
    name: 'stmd_boot',
    timeline,
    endedAt: 0,
    report: null,

    /** 由 Beta.renderSettingsHtml() 调用：扩展初始化完成，先落一条记录，之后里程碑到了再更新。 */
    init() {
        if (this._scheduled) return;
        this._scheduled = true;
        setTimeout(() => {
            try {
                this.finish();
            } catch { /* 测速失败不能拖垮设置面板 */ }
        }, 0);
    },

    finish() {
        if (this._done) return;
        this._done = true;
        this.endedAt = performance.now();
        try {
            this.report = {
                at: new Date().toISOString(),
                totalMs: this.endedAt,
                welcomeMs: marks.welcome,
                settledMs: marks.settled,
            };
            this.save(this.report);
        } catch {
            this.report = null;
        }
        this.fill();
        poll(() => this.updateMarks());
    },

    /** 里程碑到了：更新报告、落盘、重画。 */
    updateMarks() {
        if (!this.report) return;
        this.report.welcomeMs = marks.welcome;
        this.report.settledMs = marks.settled;
        try {
            const runs = this.readRuns();
            const index = runs.findIndex((run) => run.at === this.report.at);
            if (index !== -1) {
                runs[index] = { ...runs[index], welcomeMs: marks.welcome, settledMs: marks.settled };
                localStorage.setItem(RUNS_KEY, JSON.stringify(runs.slice(0, MAX_RUNS)));
            }
        } catch { /* 存储不可用：界面照样更新 */ }
        this.fill();
    },

    save(report) {
        const runs = this.readRuns();
        runs.unshift(report);
        try {
            localStorage.setItem(RUNS_KEY, JSON.stringify(runs.slice(0, MAX_RUNS)));
        } catch { /* 隐私模式/存储被禁：这次就不记历史 */ }
    },

    readRuns() {
        try {
            const parsed = JSON.parse(localStorage.getItem(RUNS_KEY) || '[]');
            return Array.isArray(parsed) ? parsed.filter((run) => run && typeof run.at === 'string') : [];
        } catch {
            return [];
        }
    },

    clearRuns() {
        try {
            localStorage.removeItem(RUNS_KEY);
            localStorage.removeItem(TIMELINE_KEY);
        } catch { /* 存储不可用：本来也没有可清的 */ }
        this.fillHistory();
        this.fillTimeline();
    },

    // ── 界面 ──────────────────────────────────────────────

    renderHtml(extraHtml = '') {
        return `
                            <div class="stmd-boot" id="stmd_boot_panel">
                                <details class="stmd-boot-fold" id="stmd_boot_fold">
                                    <summary class="stmd-boot-summary">
                                        <span class="stmd-boot-total" id="stmd_boot_total">${msg('boot.measuring')}</span>
                                        <span class="stmd-boot-more" aria-hidden="true">
                                            <svg class="stmd-boot-more-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13.5" r="7.5"/><path d="M12 13.5V9.5"/><path d="M9.5 2.5h5"/><path d="M12 2.5v3"/><path d="M18.6 6.2l1.3-1.3"/></svg>
                                            <span class="stmd-boot-more-text stmd-more-closed">${msg('boot.more')}</span>
                                            <span class="stmd-boot-more-text stmd-more-open">${msg('boot.less')}</span>
                                        </span>
                                    </summary>
                                    <div class="stmd-boot-actions">
                                        <button type="button" data-boot-action="copy">${msg('boot.copyLog')}</button>
                                        <button type="button" data-boot-action="clear">${msg('boot.clearRecords')}</button>
                                    </div>
                                    <div class="stmd-boot-sub" id="stmd_boot_sub"></div>
                                    <div class="stmd-boot-timeline" id="stmd_boot_timeline"></div>
                                    <div class="stmd-boot-history" id="stmd_boot_history"></div>
                                    <p class="stmd-boot-note">${msg('boot.note')}</p>
                                    ${extraHtml}
                                </details>
                                <div class="stmd-boot-quick">
                                    <button type="button" data-boot-action="diag">${msg('boot.exportDiag')}</button>
                                    <span class="stmd-boot-quick-note">${msg('boot.exportDiagNote')}</span>
                                </div>
                            </div>`;
    },

    bind(panel) {
        const root = panel || (typeof document !== 'undefined' ? document.getElementById('stmd_boot_panel') : null);
        if (!root || root.dataset.bound === '1') {
            if (root && this.report) this.fill();
            return;
        }
        root.dataset.bound = '1';
        root.addEventListener('click', (event) => {
            const button = event.target.closest?.('[data-boot-action]');
            if (button?.dataset.bootAction === 'clear') this.clearRuns();
            if (button?.dataset.bootAction === 'copy') this.copyTimeline();
            if (button?.dataset.bootAction === 'diag') void this.exportDiagnostics(button);
        });
        if (this.report) this.fill();
    },

    /** 把时间线 JSON 交出去（手机上没控制台，复制出来发给我）。 */
    copyTimeline() {
        const data = JSON.stringify(readTimeline() || timeline, null, 2);
        try {
            if (navigator.clipboard?.writeText) {
                navigator.clipboard.writeText(data).then(
                    () => { try { window.toastr?.success?.(msg('boot.logCopied')); } catch { /* ignore */ } },
                    () => { window.prompt(msg('boot.copyFailedPrompt'), data); },
                );
                return;
            }
        } catch { /* 落到 prompt */ }
        window.prompt(msg('boot.logPrompt'), data);
    },

    /**
     * 导出启动诊断包（给开发者排查首页久 / 进聊天慢 / 加速项失效 / 插件冲突）。
     * 用动态 import：不把诊断模块塞进启动关键路径；时间线用当前内存里的那份，避免还没落盘。
     */
    async exportDiagnostics(button) {
        if (!button || button.dataset.busy === '1') return;
        const original = button.textContent;
        button.dataset.busy = '1';
        button.disabled = true;
        button.textContent = msg('boot.exportDiagBusy');
        let result = { ok: false };
        try {
            // StartupDiag 在 script.js 的 runIncidentInits 里先初始化并挂到 globalThis；
            // 这里不 import，避免入口与 Beta 懒加载块共享动态入口导致首屏多拆出几个 chunk。
            const api = globalThis.__stmdStartupDiag;
            if (!api || typeof api.export !== 'function') throw new Error('startup diagnostics unavailable');
            result = await api.export({ boot: { timeline: { ...timeline }, runs: this.readRuns() } });
        } catch (error) {
            result = { ok: false, error: String(error?.message || error) };
        }
        button.disabled = false;
        delete button.dataset.busy;
        button.textContent = result.ok ? msg('boot.exportDiagDone') : msg('boot.exportDiagFailed');
        if (!result.ok) {
            try { window.toastr?.error?.(msg('boot.exportDiagFailed')); } catch { /* ignore */ }
        }
        setTimeout(() => {
            if (button.isConnected) button.textContent = original;
        }, 2000);
    },

    fill() {
        if (typeof document === 'undefined') return;
        const report = this.report;
        const total = document.getElementById('stmd_boot_total');
        const sub = document.getElementById('stmd_boot_sub');
        this.fillTimeline();
        if (!report) {
            if (total) total.textContent = msg('boot.measureFailed');
            if (sub) sub.textContent = msg('boot.noTimings');
            this.fillHistory();
            return;
        }
        const settled = report.settledMs || marks.settled;
        const welcome = report.welcomeMs || marks.welcome;
        if (total) {
            total.textContent = settled
                ? msg('boot.total.settled', { time: fmtSec(settled) })
                : msg('boot.total.waiting', { time: fmtSec(performance.now()) });
        }
        if (sub) {
            const bits = [];
            bits.push(welcome ? msg('boot.sub.welcomeStable', { time: fmtSec(welcome) }) : msg('boot.sub.welcomeWaiting'));
            bits.push(msg('boot.sub.extensionsReady', { time: fmtSec(report.totalMs) }));
            sub.textContent = bits.join(' · ');
        }
        this.fillHistory();
    },

    fillTimeline() {
        if (typeof document === 'undefined') return;
        const el = document.getElementById('stmd_boot_timeline');
        if (!el) return;
        el.innerHTML = timelineHtml();
    },

    fillHistory() {
        if (typeof document === 'undefined') return;
        const el = document.getElementById('stmd_boot_history');
        if (!el) return;
        const runs = this.readRuns()
            .filter((run) => run.at !== this.report?.at)
            .slice(0, 5);
        const title = `<div class="stmd-boot-history-title">${msg('boot.historyTitle')}</div>`;
        el.innerHTML = runs.length
            ? title + runs.map((run) => {
                const settled = run.settledMs ? fmtSec(run.settledMs) : '—';
                const welcome = run.welcomeMs ? fmtSec(run.welcomeMs) : '—';
                return `<div class="stmd-boot-history-row">${msg('boot.historyRow', { when: fmtWhen(run.at), settled, welcome })}</div>`;
            }).join('')
            : `${title}<div class="stmd-boot-empty">${msg('boot.noHistory')}</div>`;
    },
};
