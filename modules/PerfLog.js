/**
 * 卡顿日志（长线性能数据）。
 *
 * 只记录「慢」：longtask ≥120ms、慢请求 ≥1.5s、启动到就绪；
 * 批量上报（20 秒一次 / 页面隐藏时），开启时也几乎不占 CPU。
 * 每条都带「当时在干什么」：点击时记录最近的操作区域（角色列表 / 设置 / 聊天…），
 * 没有上下文就记「其他」。面板可看排行榜，也可一键关闭。
 */
import { eventSource, event_types } from '../../../../../script.js';
import { SaveGzip } from './SaveGzip.js';
import { AvatarOptimize } from './AvatarOptimize.js';

const ENABLED_KEY = 'stmd.perflog.enabled';
const API = '/api/plugins/tavern-tools/telemetry/event';
const MAX_QUEUE = 300;
const FLUSH_MS = 20000;

const FEATURE_SELECTORS = [
    ['#rm_print_characters_block', '角色列表'],
    ['#user_avatar_block', '人设列表'],
    ['#WorldInfo', '世界书'],
    ['#extensions_settings', '扩展设置'],
    ['#character_popup', '角色编辑'],
    ['#chat', '聊天'],
    ['#send_textarea', '输入框'],
    ['#top-settings-holder', '顶部菜单'],
    ['#backgrounds', '背景设置'],
    ['#right-nav-panel', '右侧面板'],
    ['#persona-management-button', '人设管理'],
];

const state = {
    enabled: true,
    started: false,
    queue: [],
    context: '',
    contextAt: 0,
    timer: null,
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
    return now() - state.contextAt < 8000 && state.context ? state.context : '其他';
}

function bucketFor(url) {
    const path = String(url).split('?')[0];
    if (path.includes('/api/settings/get')) return '设置加载';
    if (path.includes('/api/characters/all') || path.includes('/api/characters/')) return '角色列表';
    if (path.includes('/api/chats/recent')) return '最近聊天';
    if (path.includes('/thumbnail') || path.includes('User%20Avatars') || path.includes('User Avatars')) return '头像/缩略图';
    if (path.includes('/api/plugins/tavern-tools')) return '插件后端';
    if (path.includes('/api/backends') || path.includes('/api/openai')) return '模型接口';
    if (path.includes('/api/worldinfo')) return '世界书';
    if (path.includes('/api/backgrounds')) return '背景列表';
    return '其他请求';
}

function record(type, dur, feature, detail = '') {
    if (!state.enabled || !Number.isFinite(dur) || dur <= 0) return;
    if (state.queue.length >= MAX_QUEUE) state.queue.shift();
    state.queue.push({
        t: now(),
        type,
        dur: Math.round(dur),
        feature: feature || contextLabel(),
        detail: String(detail).slice(0, 160),
    });
}

async function flush(keepalive = false) {
    if (!state.enabled || !state.queue.length) return;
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
    } catch {
        /* 浏览器不支持就算了 */
    }
}

async function getJson(url) {
    const headers = await SillyTavern.getContext().getRequestHeaders();
    const response = await fetch(url, { headers });
    return response.json();
}

function fmtTime(ms) {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
}

/** 排行 → 纯文本，方便直接贴到聊天里报告。 */
function rankToText(data) {
    const list = data?.list || [];
    if (!list.length) return '还没有卡顿数据。';
    const lines = [`卡顿排行（最近 ${data.days} 天，按总耗时）`];
    list.forEach((item, index) => {
        lines.push(`${index + 1}. ${item.feature} | ${item.type} | 次数 ${item.count} | 总 ${(item.totalMs / 1000).toFixed(1)}s | 中位 ${Math.round(item.medianMs)}ms | 最慢 ${Math.round(item.maxMs)}ms`);
    });
    return lines.join('\n');
}

/** 原始事件 → 纯文本：时间 + 功能 + 类型 + 耗时 + 细节。 */
function rawToText(list) {
    if (!list.length) return '最近没有卡顿事件。';
    return ['最近卡顿事件（时间 | 功能 | 类型 | 耗时 | 细节）', ...list.slice(0, 200).map((item) =>
        `${fmtTime(item.t)} | ${item.feature} | ${item.type} | ${Math.round(item.dur)}ms | ${item.detail || ''}`)].join('\n');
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

export const PerfLog = {
    get enabled() {
        return state.enabled;
    },

    /** 启动采集；幂等。 */
    init() {
        if (state.started) return;
        state.started = true;
        state.enabled = localStorage.getItem(ENABLED_KEY) !== '0';
        if (!state.enabled) return;

        // 启动到就绪：只在 APP_READY 记一次
        try {
            eventSource.once(event_types.APP_READY, () => {
                record('startup', Math.round(performance.now()), '启动', '到 APP_READY');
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
            record('request', entry.duration, bucketFor(entry.name), entry.name);
        });

        // 记录「最近在点哪」当上下文
        document.addEventListener('pointerdown', (event) => {
            const feature = featureOf(event.target);
            if (!feature) return;
            state.context = feature;
            state.contextAt = now();
        }, { capture: true, passive: true });

        state.timer = setInterval(() => flush(false), FLUSH_MS);
        window.addEventListener('pagehide', () => flush(true));
    },

    disable() {
        state.enabled = false;
        localStorage.setItem(ENABLED_KEY, '0');
    },

    enable() {
        state.enabled = true;
        localStorage.setItem(ENABLED_KEY, '1');
        if (!state.started) this.init();
    },

    renderHtml() {
        const recoverBlock = `
                            <div class="stmd-patch" id="stmd_genproxy" style="margin-top: 10px;">
                                <div class="stmd-patch-head"><span class="stmd-patch-title">后台生成恢复</span></div>
                                <div class="stmd-beta-line">切后台时由服务端接住生成内容；回来补全或从聊天记录重载。关闭后生成完全不走代理。</div>
                                <label class="checkbox_label"><input type="checkbox" id="stmd_genproxy_toggle"><span>开启（生成请求经插件代理）</span></label>
                                <div class="stmd-beta-line" id="stmd_genproxy_note"></div>
                            </div>`;
        const saveGzipBlock = `
                            <div class="stmd-patch" id="stmd_savegzip" style="margin-top: 10px;">
                                <div class="stmd-patch-head"><span class="stmd-patch-title">保存设置压缩</span></div>
                                <div class="stmd-beta-line">保存设置原本是 ~4.5 MB 整包上传（实测一次 4~30 秒），gzip 后约 400 KB。失败会自动退回明文重发。</div>
                                <label class="checkbox_label"><input type="checkbox" id="stmd_savegzip_toggle"><span>开启（gzip 上传）</span></label>
                                <div class="stmd-beta-line" id="stmd_savegzip_note"></div>
                            </div>`;
        const avatarBlock = `
                            <div class="stmd-patch" id="stmd_avataropt" style="margin-top: 10px;">
                                <div class="stmd-patch-head"><span class="stmd-patch-title">用户头像优化</span></div>
                                <div class="stmd-beta-line">人设列表里的头像是 512px 原图（16 张约 9 MB），首屏看不到却每次都会下。开启后：列表头像懒加载 + 换成 256px WebP（单张约 25 KB）。原图与导出流程不受影响。</div>
                                <label class="checkbox_label"><input type="checkbox" id="stmd_avataropt_toggle"><span>开启（手机默认开，电脑默认关）</span></label>
                                <div class="stmd-beta-line" id="stmd_avataropt_note"></div>
                            </div>`;
        return `${recoverBlock}${saveGzipBlock}${avatarBlock}
                            <div class="stmd-patch" id="stmd_perflog" style="margin-top: 10px;">
                                <div class="stmd-patch-head">
                                    <span class="stmd-patch-title">卡顿排行（长线记录）</span>
                                    <span class="stmd-beta-chip" data-tone="idle" id="stmd_perflog_state">—</span>
                                </div>
                                <div class="stmd-beta-line">
                                    只记录慢事件（卡顿 ≥120ms、慢请求 ≥1.5s、启动耗时），20 秒批量上报，平时不占 CPU。
                                    按「总耗时」排名，越慢越靠前；每行带出现的功能。
                                </div>
                                <div class="stmd-beta-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap;">
                                    <label class="checkbox_label">
                                        <input type="checkbox" id="stmd_perflog_toggle" checked>
                                        <span>记录卡顿日志</span>
                                    </label>
                                    <select id="stmd_perflog_days" class="text_pole" style="width: auto;">
                                        <option value="7">最近 7 天</option>
                                        <option value="14">最近 14 天</option>
                                        <option value="30" selected>最近 30 天</option>
                                    </select>
                                    <button type="button" id="stmd_perflog_refresh">刷新排行</button>
                                </div>
                                <div class="stmd-beta-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px;">
                                    <button type="button" id="stmd_perflog_copy_rank">复制排行</button>
                                    <button type="button" id="stmd_perflog_copy_raw">复制最近事件</button>
                                    <button type="button" id="stmd_perflog_export">导出 JSON</button>
                                </div>
                                <div id="stmd_perflog_table" class="stmd-beta-line">打开面板时加载…</div>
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
            chip.textContent = state.enabled ? '记录中' : '已关闭';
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

        const genToggle = document.getElementById('stmd_genproxy_toggle');
        const note = document.getElementById('stmd_genproxy_note');
        const syncNote = () => {
            if (!note) return;
            note.textContent = genToggle?.checked
                ? '生成请求会经过插件代理（切后台回来可恢复）'
                : '代理已关闭：切后台会丢失生成内容，建议打开';
        };
        if (genToggle) {
            genToggle.checked = localStorage.getItem('stmd.genproxy.enabled') !== '0';
            genToggle.addEventListener('change', () => {
                localStorage.setItem('stmd.genproxy.enabled', genToggle.checked ? '1' : '0');
                syncNote();
            });
        }
        syncNote();

        const gzipToggle = document.getElementById('stmd_savegzip_toggle');
        const gzipNote = document.getElementById('stmd_savegzip_note');
        const syncGzipNote = () => {
            if (!gzipNote) return;
            gzipNote.textContent = gzipToggle?.checked
                ? '开启中：保存设置先压缩再上传（失败自动回退明文）'
                : '已关闭：每次保存都是 4.5 MB 明文上传';
        };
        if (gzipToggle) {
            gzipToggle.checked = SaveGzip.enabled();
            gzipToggle.addEventListener('change', () => {
                SaveGzip.setEnabled(gzipToggle.checked);
                syncGzipNote();

        const avatarToggle = document.getElementById('stmd_avataropt_toggle');
        const avatarNote = document.getElementById('stmd_avataropt_note');
        const syncAvatarNote = () => {
            if (!avatarNote) return;
            const follow = AvatarOptimize.hasChoice() ? '' : '（当前跟随设备默认）';
            avatarNote.textContent = (avatarToggle?.checked
                ? '开启中：列表头像懒加载 + 256px 缩图'
                : '已关闭：头像用原图（更清晰、更费流量）') + follow;
        };
        if (avatarToggle) {
            avatarToggle.checked = AvatarOptimize.enabled();
            avatarToggle.addEventListener('change', () => {
                AvatarOptimize.setEnabled(avatarToggle.checked);
                AvatarOptimize.refresh();
                syncAvatarNote();
            });
        }
        syncAvatarNote();
            });
        }
        syncGzipNote();

        const avatarToggle = document.getElementById('stmd_avataropt_toggle');
        const avatarNote = document.getElementById('stmd_avataropt_note');
        const syncAvatarNote = () => {
            if (!avatarNote) return;
            const follow = AvatarOptimize.hasChoice() ? '' : '（当前跟随设备默认）';
            avatarNote.textContent = (avatarToggle?.checked
                ? '开启中：列表头像懒加载 + 256px 缩图'
                : '已关闭：头像用原图（更清晰、更费流量）') + follow;
        };
        if (avatarToggle) {
            avatarToggle.checked = AvatarOptimize.enabled();
            avatarToggle.addEventListener('change', () => {
                AvatarOptimize.setEnabled(avatarToggle.checked);
                AvatarOptimize.refresh();
                syncAvatarNote();
            });
        }
        syncAvatarNote();

        const copyRank = root.querySelector('#stmd_perflog_copy_rank');
        const copyRaw = root.querySelector('#stmd_perflog_copy_raw');
        const exportBtn = root.querySelector('#stmd_perflog_export');
        if (copyRank) copyRank.addEventListener('click', async () => {
            const data = await getJson(`/api/plugins/tavern-tools/telemetry/rank?days=${encodeURIComponent(days?.value || 30)}&limit=50`);
            const ok = await copyText(rankToText(data));
            flash(copyRank, ok ? '已复制' : '复制失败');
        });
        if (copyRaw) copyRaw.addEventListener('click', async () => {
            const data = await getJson(`/api/plugins/tavern-tools/telemetry/raw?days=${encodeURIComponent(days?.value || 30)}&limit=300`);
            const ok = await copyText(rawToText(data?.list || []));
            flash(copyRaw, ok ? '已复制' : '复制失败');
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
            flash(exportBtn, '已导出');
        });

        this.loadRank(days?.value);
    },

    async loadRank(days = '30') {
        const box = document.getElementById('stmd_perflog_table');
        if (!box) return;
        box.textContent = '加载中…';
        try {
            const headers = await SillyTavern.getContext().getRequestHeaders();
            const response = await fetch(`/api/plugins/tavern-tools/telemetry/rank?days=${encodeURIComponent(days)}&limit=30`, { headers });
            const data = await response.json();
            const list = data?.list || [];
            if (!list.length) {
                box.innerHTML = '<div class="stmd-beta-line">还没有数据。用几天再来看，或者刷新页面产生一次启动记录。</div>';
                return;
            }
            const rows = list.map((item, index) => `
                                <tr>
                                    <td>${index + 1}</td>
                                    <td>${item.feature}</td>
                                    <td>${item.count}</td>
                                    <td>${(item.totalMs / 1000).toFixed(1)} s</td>
                                    <td>${fmtSec(item.medianMs)}</td>
                                    <td>${fmtSec(item.maxMs)}</td>
                                </tr>`).join('');
            box.innerHTML = `
                                <table class="stmd-beta-table" style="width: 100%; border-collapse: collapse;">
                                    <thead><tr><th>#</th><th>功能</th><th>次数</th><th>总耗时</th><th>中位</th><th>最慢</th></tr></thead>
                                    <tbody>${rows}</tbody>
                                </table>
                                <div class="stmd-beta-line">共 ${data.total} 项；按总耗时排序（最近 ${data.days} 天）。</div>`;
        } catch (error) {
            box.textContent = `加载失败：${error?.message || error}`;
        }
    },
};



