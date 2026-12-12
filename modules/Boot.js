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

const RUNS_KEY = 'stmd.boot.runs';
const MAX_RUNS = 10;
const MAX_WAIT_MS = 180000;

/** PerformanceObserver 收下来的资源时序，不受原生缓冲 250 条的限制。 */
const collected = [];

try {
    performance.setResourceTimingBufferSize(3000);
} catch { /* 老浏览器没有这个 API：退回原生缓冲，只是可能少几条 */ }

try {
    new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            collected.push(entry);
            touch(entry.responseEnd || 0);
        }
    }).observe({ type: 'resource', buffered: true });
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
    new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            lastLongTaskAt = Math.max(lastLongTaskAt, entry.startTime + entry.duration);
            touch(lastLongTaskAt);
        }
    }).observe({ entryTypes: ['longtask'] });
} catch { /* 没有 longtask 观测：只用资源和脚本计数判断 */ }

const num = (value) => (Number.isFinite(value) ? value : 0);
const fmtSec = (ms) => {
    const seconds = num(ms) / 1000;
    if (!seconds) return '—';
    return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)} 秒`;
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
        return;
    }
    if (marks.settled || now > MAX_WAIT_MS) return;
    setTimeout(() => poll(onMark), 400);
}

export const BootModule = {
    name: 'stmd_boot',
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
        } catch { /* 存储不可用：本来也没有可清的 */ }
        this.fillHistory();
    },

    // ── 界面 ──────────────────────────────────────────────

    renderHtml() {
        return `
                            <div class="stmd-boot" id="stmd_boot_panel">
                                <div class="stmd-boot-top">
                                    <div class="stmd-boot-total" id="stmd_boot_total">本次启动：测量中…</div>
                                    <div class="stmd-boot-actions">
                                        <button type="button" data-boot-action="clear">清空记录</button>
                                    </div>
                                </div>
                                <div class="stmd-boot-sub" id="stmd_boot_sub"></div>
                                <div class="stmd-boot-history" id="stmd_boot_history"></div>
                                <p class="stmd-boot-note">「欢迎页稳定」= 聊天区已经有内容、且半秒内没有卡顿；「完全稳定」= 所有扩展脚本都到齐、1.2 秒内没有新请求和长任务。都从导航开始算。</p>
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
        });
        if (this.report) this.fill();
    },

    fill() {
        if (typeof document === 'undefined') return;
        const report = this.report;
        const total = document.getElementById('stmd_boot_total');
        const sub = document.getElementById('stmd_boot_sub');
        if (!report) {
            if (total) total.textContent = '本次启动：测量失败';
            if (sub) sub.textContent = '浏览器没有提供启动时序，这次只列出历史记录。';
            this.fillHistory();
            return;
        }
        const settled = report.settledMs || marks.settled;
        const welcome = report.welcomeMs || marks.welcome;
        if (total) {
            total.textContent = settled
                ? `完全稳定：${fmtSec(settled)}`
                : `完全稳定：等它安静下来…（已经 ${fmtSec(performance.now())}）`;
        }
        if (sub) {
            const bits = [];
            bits.push(welcome ? `欢迎页稳定 ${fmtSec(welcome)}` : '欢迎页稳定 等待中');
            bits.push(`扩展就绪 ${fmtSec(report.totalMs)}`);
            sub.textContent = bits.join(' · ');
        }
        this.fillHistory();
    },

    fillHistory() {
        if (typeof document === 'undefined') return;
        const el = document.getElementById('stmd_boot_history');
        if (!el) return;
        const runs = this.readRuns()
            .filter((run) => run.at !== this.report?.at)
            .slice(0, 5);
        const title = '<div class="stmd-boot-history-title">历史</div>';
        el.innerHTML = runs.length
            ? title + runs.map((run) => {
                const settled = run.settledMs ? fmtSec(run.settledMs) : '—';
                const welcome = run.welcomeMs ? fmtSec(run.welcomeMs) : '—';
                return `<div class="stmd-boot-history-row">${fmtWhen(run.at)} · 完全稳定 ${settled} · 欢迎页 ${welcome}</div>`;
            }).join('')
            : `${title}<div class="stmd-boot-empty">还没有其它记录。</div>`;
    },
};
