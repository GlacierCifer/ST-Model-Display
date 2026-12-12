/**
 * 启动测速：本次启动用了多久，时间花在哪些扩展 / 本扩展哪些模块上。
 *
 * 口径（界面底部也写着，别让人误以为精确到毫秒）：
 *   总用时   = 导航开始 → 本扩展初始化完成。
 *              本扩展 loading_order: 999，是酒馆最后激活的扩展，所以这基本等于「启动完成」。
 *   扩展用时 = 脚本下载（同扩展的多个分包取并集）+ 初始化（下一个「别的扩展」的脚本开始前的间隔）。
 *              酒馆的 activateExtensions() 是串行 await，所以相邻脚本之间的空档≈初始化；
 *              它包含浏览器调度、模块执行等噪声，只能看量级。
 *   功能用时 = script.js 里 runModule() 记下的同步耗时。
 *
 * 浏览器原生 resource 缓冲默认只有 250 条，本站在 780 条量级，不自己收会丢，
 * 所以模块一加载就放大缓冲，并用 PerformanceObserver 另收一份。
 */
import { escapeHtml } from './util.js';

const RUNS_KEY = 'stmd.boot.runs';
const MAX_RUNS = 10;
const VISIBLE_ROWS = 12;
const STORE_ROWS = 20;
const MAX_COLLECTED = 4000;

/** PerformanceObserver 收下来的资源时序，不受原生缓冲 250 条的限制。 */
const collected = [];

try {
    performance.setResourceTimingBufferSize(3000);
} catch { /* 老浏览器没有这个 API：退回原生缓冲，只是可能少几条 */ }

try {
    const observer = new PerformanceObserver((list) => {
        if (collected.length >= MAX_COLLECTED) return;   // 页面开很久也不无限涨
        for (const entry of list.getEntries()) collected.push(entry);
    });
    observer.observe({ type: 'resource', buffered: true });
} catch { /* Node / 老 Safari 没有 resource 观测类型：静默跳过 */ }

const num = (value) => (Number.isFinite(value) ? value : 0);

const fmtSec = (ms) => {
    const seconds = num(ms) / 1000;
    return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)}s`;
};

const fmtMB = (bytes) => {
    const mb = num(bytes) / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(1)}MB`;
    return `${Math.max(1, Math.round(num(bytes) / 1024))}KB`;
};

/** ISO 时间 → `12-12 14:18`（本地时区；历史列表只用来区分「哪一次」）。 */
const fmtWhen = (iso) => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '--';
    const pad = (value) => String(value).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * 从资源 URL 里认出所属扩展目录名：
 *   /scripts/extensions/third-party/ST-Model-Display/modules/Boot.js → ST-Model-Display
 *   /scripts/extensions/regex/index.js                              → regex
 * 只认 .js；不匹配就返回空串（普通资源不参与扩展排行）。
 */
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
    if (parts.length < base + 2) return '';       // 目录名 + 至少一个文件
    const dir = parts[base];
    if (!dir) return '';
    try {
        return decodeURIComponent(dir);
    } catch {
        return dir;
    }
}

/** 本扩展自己的目录名：交叉验证「哪些扩展真的被激活」时，绝不能把自己标成浪费。 */
const SELF_DIR = (() => {
    try {
        return extensionDir(new URL('../script.js', import.meta.url).href);
    } catch {
        return '';
    }
})();

export const BootModule = {
    name: 'stmd_boot',
    endedAt: 0,
    report: null,

    /**
     * 由 Beta.renderSettingsHtml() 调用。
     * 本扩展的初始化（script.js 里那一串 runModule）是同一个任务里的同步代码，
     * 所以用 0ms 定时器就能把「结束时刻」定在它跑完之后，不需要改 script.js 的流程。
     */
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
            this.report = this.measure();
            this.save(this.report);
        } catch {
            this.report = null;
        }
        try {
            this.fill();
        } catch { /* 面板还没插进 DOM 就等 bind() 再画 */ }
    },

    // ── 测量 ──────────────────────────────────────────────

    measure() {
        const resources = this.resources();
        const nav = (performance.getEntriesByType('navigation') || [])[0] || {};
        const { rows, unused } = this.rank(resources);
        const transfer = resources.reduce((sum, entry) => sum + num(entry.transferSize || entry.encodedBodySize), 0);
        return {
            at: new Date().toISOString(),
            totalMs: this.endedAt,
            parts: {
                response: num(nav.responseStart),
                interactive: num(nav.domInteractive),
                domReady: num(nav.domContentLoadedEventEnd),
                load: num(nav.loadEventEnd),
            },
            requests: resources.length,
            transferMB: transfer / (1024 * 1024),
            unused,
            rows: rows.slice(0, STORE_ROWS),
        };
    },

    /** 原生缓冲 + 自己收的合并去重（同一资源可能两边都有）。 */
    resources() {
        const all = [];
        const seen = new Set();
        const add = (entry) => {
            if (!entry || !entry.name) return;
            const key = `${entry.name}|${Math.round(num(entry.startTime))}`;
            if (seen.has(key)) return;
            seen.add(key);
            all.push(entry);
        };
        try {
            for (const entry of performance.getEntriesByType('resource') || []) add(entry);
        } catch { /* 没有 resource timing 就只用 observer 那份 */ }
        for (const entry of collected) add(entry);
        return all;
    },

    /**
     * 排行数据：
     *   扩展 → 按目录聚合；下载 = [最早开始, 最晚结束]；初始化 = 下一个扩展的最早开始 - 本组最晚结束。
     *          最后一个扩展的「下一个」用本扩展初始化完成时刻代替，标 ≈。
     *   功能 → 直接取 script.js 记在 window.__stmdBoot.modules 里的耗时。
     */
    rank(entries) {
        const groups = new Map();
        for (const entry of entries) {
            const start = num(entry.startTime);
            if (start > this.endedAt) continue;             // 启动之后才懒加载的，不算启动成本
            const dir = extensionDir(entry.name);
            if (!dir) continue;
            let group = groups.get(dir);
            if (!group) {
                group = { kind: 'ext', name: dir, start, end: num(entry.responseEnd), size: 0 };
                groups.set(dir, group);
            }
            group.start = Math.min(group.start, start);
            group.end = Math.max(group.end, num(entry.responseEnd));
            group.size += num(entry.transferSize || entry.encodedBodySize);
        }

        const ordered = [...groups.values()].sort((a, b) => a.start - b.start);
        ordered.forEach((group, index) => {
            const next = ordered[index + 1];
            group.download = Math.max(0, group.end - group.start);
            if (next) {
                group.init = Math.max(0, next.start - group.end);
            } else {
                group.init = Math.max(0, this.endedAt - group.end);
                group.approx = true;                        // 最后一个是「本扩展初始化完成」倒推的
            }
            group.total = group.download + group.init;
        });

        const modules = (globalThis.__stmdBoot?.modules || [])
            .map((item) => ({
                kind: 'module',
                name: String(item.name || ''),
                download: 0,
                init: num(item.ms),
                total: num(item.ms),
                size: 0,
            }))
            .filter((item) => item.name && item.total >= 1);

        const { dirs, crossCheckable } = this.activatedDirs();
        // 只有真的读到 script 标签时才敢说「下载了但没激活」，否则整页都会误报
        const unused = crossCheckable
            ? ordered.filter((group) => !dirs.has(group.name)).map((group) => group.name)
            : [];

        return {
            rows: [...ordered, ...modules].sort((a, b) => b.total - a.total),
            unused,
        };
    },

    /** 酒馆给每个激活的扩展插一个 id 形如 `<folder>-js` 的 script；用 src 反查目录名。 */
    activatedDirs() {
        const dirs = new Set();
        let crossCheckable = false;
        try {
            document.querySelectorAll('script[id$="-js"]').forEach((script) => {
                const dir = extensionDir(script.src);
                if (!dir) return;
                crossCheckable = true;
                dirs.add(dir);
            });
        } catch { /* 没有 document 时当作不可交叉验证 */ }
        if (SELF_DIR) dirs.add(SELF_DIR);
        return { dirs, crossCheckable };
    },

    // ── 存储 ──────────────────────────────────────────────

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
                                        <button type="button" data-boot-action="toggle">详情</button>
                                        <button type="button" data-boot-action="clear">清空记录</button>
                                    </div>
                                </div>
                                <div class="stmd-boot-sub" id="stmd_boot_sub"></div>
                                <div class="stmd-boot-detail" id="stmd_boot_detail" hidden></div>
                                <div class="stmd-boot-rows" id="stmd_boot_rows"></div>
                                <div class="stmd-boot-history" id="stmd_boot_history"></div>
                                <p class="stmd-boot-note">总用时 = 导航开始 → 本扩展初始化完成（本扩展是最后加载的扩展）；单个扩展的"初始化"是相邻脚本之间的间隔，含浏览器调度噪声。</p>
                            </div>`;
    },

    /** 事件委托到面板根节点；按 dataset 防重复绑定（热重载会重新生成节点）。 */
    bind(panel) {
        const root = panel || (typeof document !== 'undefined' ? document.getElementById('stmd_boot_panel') : null);
        if (!root || root.dataset.bound === '1') {
            if (root && this.report) this.fill();
            return;
        }
        root.dataset.bound = '1';
        root.addEventListener('click', (event) => {
            const button = event.target.closest?.('[data-boot-action]');
            if (!button) return;
            if (button.dataset.bootAction === 'toggle') this.toggleDetail(button);
            else if (button.dataset.bootAction === 'clear') this.clearRuns();
        });
        if (this.report) this.fill();
    },

    toggleDetail(button) {
        const root = document.getElementById('stmd_boot_panel');
        if (!root) return;
        const open = root.dataset.detail !== '1';
        root.dataset.detail = open ? '1' : '';
        const detail = document.getElementById('stmd_boot_detail');
        if (detail) detail.hidden = !open;
        root.querySelectorAll('.stmd-boot-row-extra').forEach((row) => {
            row.hidden = !open;
        });
        if (button) button.textContent = open ? '收起' : '详情';
    },

    fill() {
        if (typeof document === 'undefined') return;
        const report = this.report;
        const total = document.getElementById('stmd_boot_total');
        const sub = document.getElementById('stmd_boot_sub');
        const detail = document.getElementById('stmd_boot_detail');
        const rows = document.getElementById('stmd_boot_rows');
        if (!report) {
            // 测量本身失败（浏览器不给时序）也要有话说，不能永远停在「测量中…」
            if (total) total.textContent = '本次启动：测量失败';
            if (sub) sub.textContent = '浏览器没有提供资源时序，这次只列出了历史记录。';
            if (rows) rows.innerHTML = '<div class="stmd-boot-empty">没拿到启动时序数据（浏览器可能不支持 PerformanceObserver）。</div>';
            this.fillHistory();
            return;
        }
        if (total) total.textContent = `本次启动：${(num(report.totalMs) / 1000).toFixed(1)} 秒`;
        if (sub) sub.textContent = this.subtitle(report);
        if (detail) detail.innerHTML = this.partsHtml(report);
        if (rows) rows.innerHTML = this.rowsHtml(report.rows) + this.unusedHtml(report.unused);
        this.fillHistory();
    },

    subtitle(report) {
        const parts = report.parts || {};
        const firstScreen = num(parts.interactive) || num(parts.domReady);
        const bits = [];
        if (firstScreen) bits.push(`首屏可用 ${(firstScreen / 1000).toFixed(1)} 秒`);
        if (report.requests) bits.push(`请求 ${report.requests} 个`);
        if (report.transferMB) bits.push(`传输 ${report.transferMB.toFixed(1)} MB`);
        return bits.join(' · ') || '分项数据不可用';
    },

    /** 详情里展开：导航时序四个分项，可能全为 0（旧浏览器 / 跨域导航），给兜底文案。 */
    partsHtml(report) {
        const parts = report.parts || {};
        const line = [
            ['响应开始', parts.response],
            ['可交互', parts.interactive],
            ['DOM 就绪', parts.domReady],
            ['load', parts.load],
        ].filter(([, ms]) => num(ms) > 0)
            .map(([label, ms]) => `${label} ${fmtSec(ms)}`)
            .join(' · ');
        return `<div class="stmd-boot-parts">${line || '分项时序不可用（浏览器没提供 navigation timing）'}</div>`;
    },

    rowsHtml(rows) {
        const head = `<div class="stmd-boot-row stmd-boot-row-head">
                                    <span>名称</span><span>下载</span><span>初始化</span><span>合计</span><span>大小</span>
                                </div>`;
        if (!rows || !rows.length) {
            return `${head}<div class="stmd-boot-empty">没有可排行的时序数据。</div>`;
        }
        return head + rows.map((row, index) => {
            const extra = index >= VISIBLE_ROWS;
            const kind = row.kind === 'ext' ? '扩展' : '功能';
            const name = escapeHtml(row.name);
            const approx = row.approx ? '≈' : '';
            const download = row.kind === 'ext' ? fmtSec(row.download) : '—';
            const size = row.size ? fmtMB(row.size) : '—';
            return `<div class="stmd-boot-row${extra ? ' stmd-boot-row-extra' : ''}"${extra ? ' hidden' : ''}>
                                    <span class="stmd-boot-name" title="${name}"><i class="stmd-boot-kind">${kind}</i><span class="stmd-boot-label">${name}</span></span>
                                    <span>${download}</span><span>${approx}${fmtSec(row.init)}</span><span>${approx}${fmtSec(row.total)}</span><span>${size}</span>
                                </div>`;
        }).join('');
    },

    unusedHtml(unused) {
        if (!unused || !unused.length) return '';
        return `<div class="stmd-boot-unused">下载但未启用（浪费）：${unused.map(escapeHtml).join('、')}</div>`;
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
            ? title + runs.map((run) => `<div class="stmd-boot-history-row">${fmtWhen(run.at)} · ${(num(run.totalMs) / 1000).toFixed(1)} 秒</div>`).join('')
            : `${title}<div class="stmd-boot-empty">还没有其它记录。</div>`;
    },
};
