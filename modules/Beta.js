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
 * 纯函数：只看 HTTP 层。把「后端根本不在」和「后端坏了」分开——
 * 前者是绝大多数用户的情况，界面上不该出现任何红色/报错感。
 */
export function classifyHttp(status) {
    if (status === 0) return { state: 'offline' };
    if (status === 404) return { state: 'missing' };
    if (status === 401 || status === 403) return { state: 'auth', status };
    if (status >= 500) return { state: 'error', status };
    if (status !== 200) return { state: 'error', status };
    return { state: 'ok', status };
}

/**
 * 兼容旧自测：酒馆插件约定 200 + { ok:true, version } 的探测体。
 * 只对声明了 minVersion 的功能生效；没有 version 的功能由各自的 interpret 判断。
 */
export function classifyProbe(status, body, minVersion = '1.0.0') {
    const http = classifyHttp(status);
    if (http.state !== 'ok') return http;
    if (!body || body.ok !== true) return { state: 'bad', status };
    if (minVersion) {
        const version = String(body.version || '');
        if (!versionAtLeast(version, minVersion)) return { state: 'old', version };
        return { state: 'ready', version };
    }
    return { state: 'ready' };
}

/** 安装指令当前阶段是否遮盖。调好后把这里改成 false 就开放。 */
const INSTALL_COMMAND_MASKED = true;

/** 安装指令（不可编辑，只能整段复制）。 */
const INSTALL_COMMAND = [
    'git clone https://github.com/GlacierCifer/stmd-server.git',
    'cd stmd-server',
    'sudo bash install.sh',
].join('\n');

const INSTALL_GUIDE = [
    {
        title: '① 电脑（跑酒馆的那台机器）',
        lines: [
            'Windows 用 PowerShell，macOS / Linux 用 Terminal，直接在本机执行：',
        ],
    },
    {
        title: '② 安卓手机',
        lines: [
            '装 Termux（F-Droid 版），打开后先连到你的服务器：',
            'pkg install openssh',
            'ssh root@你的服务器地址',
            '连上后再执行下面的命令。手机本身不建议直接跑后端（要 systemd 常驻服务）。',
        ],
    },
    {
        title: '③ 云酒馆',
        lines: [
            '在云服务商控制台打开「网页终端 / VNC / SSH」，登录到跑酒馆的实例，再执行下面的命令。',
        ],
    },
];

/** 状态 → 界面上的文字与颜色档位。 */
const STATE_TEXT = {
    unknown: { text: '未检测', tone: 'idle' },
    checking: { text: '检测中…', tone: 'idle' },
    ready: { text: '可用', tone: 'ok' },
    missing: { text: '未检测到后端', tone: 'off' },
    offline: { text: '连不上后端', tone: 'off' },
    auth: { text: '后端无权限', tone: 'off' },
    error: { text: '后端报错', tone: 'warn' },
    unavailable: { text: '后端不可用', tone: 'off' },
    old: { text: '后端版本过旧', tone: 'warn' },
    bad: { text: '后端响应不认识', tone: 'warn' },
};

/**
 * 测试中的功能清单。新增一个后端功能就加一条：
 *   probePath  同源只读接口（GET），返回 JSON 就行
 *   interpret  把 200 的响应体翻译成 { state, detail }；只关心「能不能用」和「说一句人话」
 *   actions    面板上的按钮（path/method/label），全部同源、用酒馆的 CSRF 头
 */
export const BETA_FEATURES = [
    {
        id: 'dedupe',
        title: '角色卡去重',
        note: '酒馆会把同一份角色卡数据存两遍（chara = V2，ccv3 = V3）。先「对比两份数据」：内容完全相同的才清；内容有差异的跳过并列出来。',
        probePath: '/tt-maintenance/status',
        minVersion: '',
        interpret: (body) => (body && typeof body.cards === 'number'
            ? {
                state: 'ready',
                detail: `${body.cards} 张 · ${Number(body.totalMB ?? 0).toFixed(1)} MB · 自动去重：${body.auto ? '开' : '关'}`,
                body,
            }
            : { state: 'bad' }),
        renderPanel: (feature, module) => renderDedupePanel(feature, module),
        bindPanel: (feature, module, panel) => bindDedupePanel(feature, module, panel),
    },
    {
        id: 'avatar',
        title: '角色卡头像优化',
        note: '把角色卡里的展示图剥离成派生小图，页面只加载派生图。需要服务器上的 tavern-avatar 插件（它会自己往页面注入显示逻辑，这里只管状态与重建）。',
        probePath: '/api/plugins/tavern-tools/status',
        interpret: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info) return { state: 'bad' };
            if (!info.available) return { state: 'missing' };
            if (!info.linked) return { state: 'bad', detail: '符号链接没建好，页面取不到派生图' };
            if (!info.displayCount) return { state: 'ready', detail: `${info.cardCount} 张卡，但还没有派生图，点「重建」生成一次` };
            return {
                state: 'ready',
                detail: `${info.displayCount} 张派生图 · 卡 ${info.cardCount} 张 · 派生 ${info.displayMB} MB（大图 ${info.bigMB} MB）`,
            };
        },
        effect: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info?.cardCount || !info.displayCount) return '';
            const perCard = info.cardsMB / info.cardCount;
            const perDisplay = info.displayMB / info.displayCount;
            const firstScreen = Math.max(1, Math.min(24, info.displayCount));
            const saved = Math.max(0, (perCard - perDisplay) * firstScreen);
            return `效果：打开角色列表 / 进入角色 / 群聊头像这些位置，头像从卡内原图（均 ${perCard.toFixed(2)} MB）换成派生图（均 ${perDisplay.toFixed(2)} MB）；`
                + `首屏 ${firstScreen} 张大约少加载 ${saved.toFixed(1)} MB，滚动时也更跟手。`;
        },
        actions: [
            { label: '刷新状态', path: '/api/plugins/tavern-tools/status', method: 'GET', refresh: true },
            { label: '检查', path: '/api/plugins/tavern-avatar/check', method: 'GET', refresh: true },
            { label: '重建派生图', path: '/api/plugins/tavern-avatar/rebuild', method: 'POST', body: {}, refresh: true },
        ],
    },
    {
        id: 'bgShrink',
        title: '背景图自动压缩',
        note: '背景目录里超过 1MB 的图压到长边 2400 / JPEG q85，原件备份。想先知道能省多少，点「估算能省多少」。',
        probePath: '/api/plugins/tavern-tools/bg-shrink/status',
        interpret: (body) => (body && body.ok === true
            ? { state: 'ready', detail: `${body.overLimit ?? '?'} 张超过上限 · 共 ${body.total ?? '?'} 张 · ${body.totalMB ?? '?'} MB` }
            : { state: 'bad' }),
        effect: (body) => {
            if (!body || body.ok !== true || !body.total) return '';
            const avg = (body.totalMB || 0) / body.total;
            if (body.overLimit > 0) {
                return `效果：换背景时每张平均 ${avg.toFixed(2)} MB，其中 ${body.overLimit} 张超过 1 MB——`
                    + '压缩后大约剩 1/10，换背景的等待主要花在下载这几张大图上。';
            }
            return `效果：${body.total} 张全部 ≤ 1 MB（均 ${avg.toFixed(2)} MB），换背景已经是最快的状态，压缩帮不上忙。`;
        },
        actions: [
            { label: '刷新状态', path: '/api/plugins/tavern-tools/bg-shrink/status', method: 'GET', refresh: true },
            { label: '估算能省多少', path: '/api/plugins/tavern-tools/bg-shrink/estimate', method: 'GET', refresh: false },
            { label: '预览会压哪些', path: '/api/plugins/tavern-tools/bg-shrink/run', method: 'POST', body: { dryRun: true }, refresh: true },
            { label: '立即压缩一轮', path: '/api/plugins/tavern-tools/bg-shrink/run', method: 'POST', body: { dryRun: false }, refresh: true },
        ],
        needsBackend: 'tavern-tools',
    },
    {
        id: 'backupPrune',
        title: '聊天备份清理',
        note: '酒馆每个聊天留 20 份备份，同长度的重复份会挤掉历史。这里只保留最新 5 个不同长度，其余删掉。需要 tavern-tools 插件。',
        probePath: '/api/plugins/tavern-tools/backups/status',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const total = body.totalBackups ?? 0;
            const del = body.wouldDelete ?? 0;
            const mb = body.savedMB ?? 0;
            return { state: 'ready', detail: `${total} 份备份 · 可清 ${del} 份 · 省 ${mb} MB` };
        },
        actions: [
            { label: '刷新状态', path: '/api/plugins/tavern-tools/backups/status', method: 'GET', refresh: true },
            { label: '预览会删哪些', path: '/api/plugins/tavern-tools/backups/prune', method: 'POST', body: { dryRun: true }, refresh: true },
            { label: '立即清理', path: '/api/plugins/tavern-tools/backups/prune', method: 'POST', body: { dryRun: false }, refresh: true },
        ],
        needsBackend: 'tavern-tools',
    },
    {
        id: 'extClean',
        title: '扩展体积清理',
        note: '第三方扩展是 git clone 进来的，历史、依赖、备份文件会越攒越大。这里能按扩展看清体积构成，再决定清哪些。需要 tavern-tools 插件。',
        probePath: '/api/plugins/tavern-tools/extensions',
        interpret: (body) => (body && body.ok === true
            ? { state: 'ready', detail: `${(body.extensions || []).length} 个扩展`, body }
            : { state: 'bad' }),
        renderPanel: (feature, module) => renderExtPanel(feature, module),
        bindPanel: (feature, module, panel) => bindExtPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    {
        id: 'selfUpdate',
        title: '后端更新',
        note: '把 stmd-server 拉到最新并重跑安装脚本（只更新程序与服务，不动 nginx 与酒馆配置）。更新完需要重启一次酒馆才会加载新插件。',
        probePath: '/api/plugins/tavern-tools/update/check',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            if (body.needsBootstrap) return { state: 'ready', detail: '还没有 git 仓库，点「立即更新」会自动克隆' };
            if (body.needsUpdate) {
                return {
                    state: 'ready',
                    detail: `本地 ${body.local || '?'} → 仓库 ${body.repoVersion || body.originHead || '?'}（落后 ${body.behindCommits} 个提交）`,
                };
            }
            return { state: 'ready', detail: `已是最新（${body.local || '?'}）` };
        },
        actions: [
            { label: '检查更新', path: '/api/plugins/tavern-tools/update/check', method: 'GET', refresh: true },
            {
                label: '立即更新',
                path: '/api/plugins/tavern-tools/update',
                method: 'POST',
                body: { dryRun: false, restart: true },
                refresh: true,
                confirm: '确定要更新后端吗？\n\n会 git pull 并重跑安装脚本（不动 nginx 与酒馆配置），然后自动重启酒馆。\n页面会断开几秒，回来刷新一下即可。',
            },
        ],
        needsBackend: 'tavern-tools',
    },
    {
        id: 'iosPatches',
        title: 'iOS 专属修复',
        note: '酒馆前端在 iOS / Safari 上的两个 bug：角色卡「替换 / 更新」没反应、换壁纸菜单点不动（重命名 / 删除）。补丁改的是酒馆自己的前端文件，应用后刷新页面生效；酒馆升级会覆盖，回来重新应用即可。',
        probePath: '/api/plugins/tavern-tools/patches',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const applied = list.filter((item) => item.status === 'applied').length;
            return { state: 'ready', detail: `${applied}/${list.length} 已修复`, body };
        },
        renderPanel: (feature, module) => renderPatchesPanel(feature, module),
        bindPanel: (feature, module, panel) => bindPatchesPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
];

const PATCH_STATUS = {
    applied: { text: '已修复', tone: 'ok' },
    pending: { text: '未应用', tone: 'off' },
    partial: { text: '部分应用', tone: 'warn' },
    conflict: { text: '冲突（酒馆版本变了）', tone: 'warn' },
    missing: { text: '目标文件不存在', tone: 'off' },
};

/** iOS 修复面板：一条 bug 一行，带状态与「应用 / 还原」。 */
function renderPatchesPanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    const patches = body.patches || [];
    if (!patches.length) return '<div class="stmd-beta-line">后端没有找到补丁</div>';
    const rows = patches.map((item) => {
        const status = PATCH_STATUS[item.status] || { text: item.status, tone: 'idle' };
        const canApply = item.status === 'pending' || item.status === 'partial';
        const canRevert = item.status === 'applied' || item.status === 'partial';
        return `
                            <div class="stmd-patch" data-patch="${item.id}">
                                <div class="stmd-patch-head">
                                    <span class="stmd-patch-title">${item.title}</span>
                                    <span class="stmd-beta-chip" data-tone="${status.tone}">${status.text}</span>
                                </div>
                                <details class="stmd-beta-help">
                                    <summary>查看说明</summary>
                                    <div class="stmd-beta-help-body">
                                        <div>${item.why}</div>
                                        <div>修复：${item.fix}</div>
                                        <div class="stmd-patch-meta">${item.target}${item.upstream ? ' · 上游 ' + item.upstream : ''}</div>
                                    </div>
                                </details>
                                <div class="stmd-beta-actions">
                                    <button type="button" data-patch-apply="${item.id}"${canApply ? '' : ' disabled'}>应用</button>
                                    <button type="button" data-patch-revert="${item.id}"${canRevert ? '' : ' disabled'}>还原</button>
                                </div>
                            </div>`;
    }).join('');
    return `<div class="stmd-beta-line" id="stmd_patch_line">改的是酒馆前端文件：应用后刷新页面生效。</div>${rows}`;
}

function bindPatchesPanel(feature, module, panel) {
    const line = panel.querySelector('#stmd_patch_line');
    const action = async (id, direction) => {
        if (direction === 'apply') {
            const ok = confirm('应用这个补丁？\n\n会修改酒馆自己的前端文件（改动前自动备份）。应用后刷新页面生效。');
            if (!ok) return;
        }
        if (line) line.textContent = direction === 'apply' ? '应用中…' : '还原中…';
        const result = await module.fetchJson(`/api/plugins/tavern-tools/patches/${direction}`, {
            method: 'POST',
            body: JSON.stringify({ id }),
        });
        if (result.status !== 200) {
            const reason = result.body?.reason === 'conflict'
                ? '冲突：酒馆这段代码和补丁不匹配（可能升级过），未做任何修改'
                : (result.body?.reason || `HTTP ${result.status}`);
            if (line) line.textContent = `失败：${reason}`;
            return;
        }
        if (line) {
            line.textContent = direction === 'apply'
                ? `已应用（改了 ${result.body?.changedHunks ?? 0} 处），刷新页面生效`
                : `已还原（改了 ${result.body?.changedHunks ?? 0} 处），刷新页面生效`;
        }
        await module.probe(feature);
    };

    panel.querySelectorAll('[data-patch-apply]').forEach((button) => {
        button.addEventListener('click', () => action(button.dataset.patchApply, 'apply'));
    });
    panel.querySelectorAll('[data-patch-revert]').forEach((button) => {
        button.addEventListener('click', () => action(button.dataset.patchRevert, 'revert'));
    });
}

/**
 * 扩展体积清理面板。
 *
 * 交互按「先看清楚，再动手」设计：选扩展 → 探测 → 看到体积构成和每项预计回收量 →
 * 勾选动作 → 两次确认才真删。默认勾「安全」的两项（git gc / 删垃圾文件）。
 */
const EXT_ACTIONS = [
    {
        id: 'gc', label: '压实 git 历史（安全）', risk: 'safe',
        desc: 'git gc --prune=now：保留完整历史，只把松散对象压实。',
        estimate: (report) => report.estimate?.gcMB || 0,
    },
    {
        id: 'junk', label: '删垃圾文件（安全）', risk: 'safe',
        desc: '只删 *.bak / *.orig / *.log / .DS_Store 这类文件，不动源码。',
        estimate: (report) => report.estimate?.junkMB || 0,
    },
    {
        id: 'nodeModules', label: '删依赖 / 缓存目录（谨慎）', risk: 'warn',
        desc: 'node_modules、__pycache__ 等。若扩展运行时要靠它，删掉可能报错，需要重装扩展。',
        estimate: (report) => report.estimate?.nodeModulesMB || 0,
    },
    {
        id: 'shallow', label: '裁掉 git 历史（危险）', risk: 'danger',
        desc: 'git fetch --depth=1：体积骤降，但历史不可回滚，之后扩展「更新」可能失败，需要重装。',
        estimate: (report) => report.estimate?.shallowMB || 0,
    },
];

const extState = { list: [], current: '', report: null };

// ── 角色卡去重面板 ────────────────────────────────────────
function renderDedupePanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    return `
                            <div class="stmd-beta-line" id="stmd_dedupe_line">${body.cards ? `${body.cards} 张卡 · ${Number(body.totalMB ?? 0).toFixed(1)} MB` : ''}</div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_dedupe_compare">对比两份数据</button>
                                <button type="button" id="stmd_dedupe_clean">清理完全相同的</button>
                            </div>
                            <label class="stmd-dedupe-auto">
                                <input type="checkbox" id="stmd_dedupe_auto"${body.auto ? ' checked' : ''}>
                                <span>保存角色卡后自动去重（默认关，需要才勾）</span>
                            </label>
                            <div class="stmd-dedupe-doc">
                                <b>V2（chara）与 V3（ccv3）差在哪</b>
                                <div>· 酒馆保存时会把<b>同一份 JSON</b> 写成两块，只差 <code>spec</code> 标记——所以内容通常完全一样。</div>
                                <div>· V3 规格上多了 <code>assets</code>（媒体资源：表情差分、语音、图集，CharX 归档用它）和更细的元数据。</div>
                                <div>· 代价：<b>兼容性</b>——老工具和部分平台只读 <code>chara</code>，V3 的 assets 读不到；<b>体积</b>——两块同时存，元数据翻倍。</div>
                                <div>· 去重删 <code>ccv3</code>、留 <code>chara</code>：兼容性最好。真有 V3 专属内容（带 assets）的卡，因为两块内容不同，会被<b>跳过不动</b>。</div>
                            </div>`;
}

function bindDedupePanel(feature, module, panel) {
    const line = panel.querySelector('#stmd_dedupe_line');
    const setLine = (text) => { if (line) line.textContent = text; };

    const post = (path, body) => module.fetchJson(path, {
        method: 'POST',
        body: JSON.stringify(body || {}),
    });

    panel.querySelector('#stmd_dedupe_compare')?.addEventListener('click', async () => {
        setLine('对比中…（107 张卡大约几秒）');
        const result = await post('/tt-maintenance/dedupe', { compare: true });
        if (result.status !== 200) { module.setState(feature, classifyHttp(result.status)); return; }
        const report = result.body?.report;
        if (!report) { setLine('对比失败：后端没有返回报告'); return; }
        const names = (report.differentCards || []).slice(0, 3).map((item) => item.name).join('、');
        setLine(`可清 ${report.identical ?? 0} 张（内容完全相同）`
            + ` · 内容不同 ${report.different ?? 0} 张${names ? `（已跳过：${names}）` : ''}`
            + ` · 只有一份 ${report.single ?? 0} 张`);
    });

    panel.querySelector('#stmd_dedupe_clean')?.addEventListener('click', async () => {
        const ok = confirm('只清理「chara 与 ccv3 内容完全相同」的角色卡，保留 V2（chara）那份。\n内容不同的会跳过，不会动。\n\n继续吗？');
        if (!ok) return;
        setLine('清理中…');
        const result = await post('/tt-maintenance/dedupe', { keep: 'chara', scope: 'all' });
        if (result.status !== 200) { module.setState(feature, classifyHttp(result.status)); return; }
        const report = result.body?.report;
        if (!report) { setLine(body?.output || '清理完成（没有返回报告）'); return; }
        setLine(`已清 ${report.deduped ?? 0} 张 · 跳过内容不同的 ${report.skippedDifferentCount ?? 0} 张 · 省 ${report.savedMB ?? 0} MB`);
        await module.probe(feature);
    });

    panel.querySelector('#stmd_dedupe_auto')?.addEventListener('change', async (event) => {
        const enabled = Boolean(event.target.checked);
        const result = await post('/tt-maintenance/auto', { enabled });
        if (result.status !== 200) {
            event.target.checked = !enabled;
            setLine('切换失败：后端没响应');
            return;
        }
        setLine(enabled
            ? '已开启：每次保存角色卡后自动清理完全相同的两份（内容不同的仍会跳过）'
            : '已关闭：不再自动清理，需要时点上面的按钮');
        await module.probe(feature);
    });
}

function extMb(value) {
    const num = Number(value || 0);
    return num >= 1024 ? `${(num / 1024).toFixed(2)} GB` : `${num.toFixed(2)} MB`;
}

function renderExtPanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    extState.list = body.extensions || [];
    const options = extState.list
        .map((item) => `<option value="${item.name}">${item.name}${item.isRepo ? '' : '（非 git）'}</option>`)
        .join('');
    const actionsHtml = EXT_ACTIONS.map((action) => `
                                <label class="stmd-ext-action stmd-ext-${action.risk}">
                                    <input type="checkbox" data-ext-action="${action.id}"${action.risk === 'safe' ? ' checked' : ''}>
                                    <span>${action.label}</span>
                                    <span class="stmd-ext-est" data-ext-est="${action.id}"></span>
                                    <span class="stmd-ext-desc">${action.desc}</span>
                                </label>`).join('');
    return `
                            <div class="stmd-ext-row">
                                <select id="stmd_ext_select">${options}</select>
                                <button type="button" id="stmd_ext_scan">探测</button>
                            </div>
                            <div class="stmd-ext-report" id="stmd_ext_report"></div>
                            <div class="stmd-ext-actions">${actionsHtml}</div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_ext_run" disabled>清理所选…</button>
                            </div>`;
}

function bindExtPanel(feature, module, panel) {
    const select = panel.querySelector('#stmd_ext_select');
    const scanBtn = panel.querySelector('#stmd_ext_scan');
    const runBtn = panel.querySelector('#stmd_ext_run');
    const reportEl = panel.querySelector('#stmd_ext_report');

    const renderReport = (report) => {
        if (!report || report.ok !== true) {
            reportEl.innerHTML = `<div class="stmd-beta-line">探测失败：${report?.reason || '未知原因'}</div>`;
            runBtn.disabled = true;
            return;
        }
        extState.report = report;
        reportEl.innerHTML = `
                                <div class="stmd-ext-total">总体积 ${extMb(report.totalMB)} · ${report.files} 个文件${report.branch ? ` · 分支 ${report.branch}` : ''}</div>
                                <div class="stmd-ext-bars">
                                    <div><span>源码</span><b>${extMb(report.parts.sourceMB)}</b></div>
                                    <div><span>git 历史</span><b>${extMb(report.parts.gitMB)}</b></div>
                                    <div><span>依赖/缓存</span><b>${extMb(report.parts.nodeModulesMB)}</b></div>
                                    <div><span>垃圾文件</span><b>${extMb(report.parts.junkMB)}</b></div>
                                </div>
                                ${report.git ? `<div class="stmd-beta-line">git：${report.git.count ?? '?'} 个松散对象 · 打包 ${extMb((report.git.sizeKB || 0) / 1024)}</div>` : ''}`;
        for (const action of EXT_ACTIONS) {
            const el = panel.querySelector(`[data-ext-est="${action.id}"]`);
            if (el) el.textContent = action.estimate(report) > 0 ? `预计省 ~${extMb(action.estimate(report))}` : '';
        }
        runBtn.disabled = false;
    };

    scanBtn?.addEventListener('click', async () => {
        const name = select?.value;
        if (!name) return;
        scanBtn.disabled = true;
        reportEl.innerHTML = '<div class="stmd-beta-line">探测中…（大扩展可能要几秒）</div>';
        const result = await module.fetchJson('/api/plugins/tavern-tools/extensions/scan', {
            method: 'POST',
            body: JSON.stringify({ name }),
        });
        scanBtn.disabled = false;
        if (result.status !== 200) {
            module.setState(feature, classifyHttp(result.status));
            return;
        }
        extState.current = name;
        renderReport(result.body);
    });

    runBtn?.addEventListener('click', async () => {
        const name = select?.value || extState.current;
        const actions = [...panel.querySelectorAll('[data-ext-action]')]
            .filter((input) => input.checked)
            .map((input) => input.dataset.extAction);
        if (!name) return;
        if (!actions.length) {
            alert('先勾选要清理的项目。');
            return;
        }
        const report = extState.report || {};
        const lines = EXT_ACTIONS
            .filter((action) => actions.includes(action.id))
            .map((action) => `· ${action.label}\n  ${action.risk === 'danger' ? '⚠ ' : ''}${action.desc}`);
        const first = confirm(
            `即将清理扩展「${name}」：\n\n${lines.join('\n')}\n\n` +
            `清理前体积：${extMb(report.totalMB)}\n\n继续吗？`,
        );
        if (!first) return;
        const danger = EXT_ACTIONS.some((action) => actions.includes(action.id) && action.risk !== 'safe');
        if (danger) {
            const second = confirm(
                `其中包含「不可完全回滚」的动作。\n\n` +
                `git 历史被裁掉后无法恢复；依赖目录被删后扩展可能报错，需要重装。\n\n` +
                `确认要继续吗？（这一步是最后确认）`,
            );
            if (!second) return;
        }
        runBtn.disabled = true;
        const result = await module.fetchJson('/api/plugins/tavern-tools/extensions/clean', {
            method: 'POST',
            body: JSON.stringify({ name, actions, dryRun: false }),
        });
        runBtn.disabled = false;
        if (result.status !== 200) {
            module.setState(feature, classifyHttp(result.status));
            return;
        }
        const body = result.body || {};
        const detail = (body.results || []).map((item) => `${item.ok ? '✓' : '✗'} ${item.action}：${item.detail}`).join('\n');
        reportEl.innerHTML = `<div class="stmd-ext-total">清理完成：${extMb(body.beforeMB)} → ${extMb(body.afterMB)}，省 ${extMb(body.savedMB)}</div>
                                <pre class="stmd-ext-detail">${detail}</pre>`;
        runBtn.disabled = true;
    });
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
        const rows = BETA_FEATURES.map((feature) => `
                        <div class="stmd-beta-row" data-beta="${feature.id}">
                            <label class="checkbox_label" title="未检测到后端时不可用">
                                <input type="checkbox" id="stmd_beta_${feature.id}_toggle" disabled>
                                <span>${feature.title}</span>
                            </label>
                            <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">未检测</span>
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
                                依赖你自建的后端，没有就整块置灰、不发请求；
                                <a href="#" id="stmd_beta_recheck">重新检测</a>
                            </div>
                            <!-- 只在「已经装了后端」时才显示：没有后端的人看不到安装指引，
                                 免得还没调好就被手快的用户照着装。 -->
                            <div class="stmd-beta-guide" id="stmd_beta_guide" style="display: none;">
                                ${this.guideHtml()}
                            </div>
${rows}
                        </div>
                    </div>`;
    },

    guideHtml() {
        const sections = INSTALL_GUIDE.map((section) => `
                                <div class="stmd-beta-guide-block">
                                    <b>${section.title}</b>
                                    ${section.lines.map((line) => `<div class="stmd-beta-guide-line">${line}</div>`).join('')}
                                </div>`).join('');
        const masked = INSTALL_COMMAND_MASKED;
        return `
                                <div class="stmd-beta-guide-title">怎么装后端（只做一次）</div>
                                ${sections}
                                <div class="stmd-beta-guide-line">在终端里粘贴执行：</div>
                                <div class="stmd-beta-cmd-wrap${masked ? ' is-masked' : ''}">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd">${INSTALL_COMMAND}</pre>
                                    ${masked ? '<div class="stmd-beta-mask">调试中，暂未开放</div>' : ''}
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy"${masked ? ' disabled title="调试中，暂未开放"' : ''}>复制指令</button>
                                </div>
                                <div class="stmd-beta-guide-line">装完重启一次酒馆，回来点上面的「重新检测」。</div>`;
    },

    /** 有任意一条能力可用 = 这台机器已经装过后端 → 才显示安装指引。 */
    updateGuide() {
        const guide = document.getElementById('stmd_beta_guide');
        if (!guide) return;
        const anyReady = BETA_FEATURES.some((f) => this.stateOf(f.id).state === 'ready');
        guide.style.display = anyReady ? '' : 'none';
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

        // 复制安装指令：文本本身不可编辑，只能整段复制。
        document.getElementById('stmd_beta_copy')?.addEventListener('click', async (event) => {
            const button = event.currentTarget;
            try {
                await navigator.clipboard.writeText(INSTALL_COMMAND);
                button.textContent = '已复制';
                setTimeout(() => { button.textContent = '复制指令'; }, 1500);
            } catch (error) {
                debug('复制失败', error?.message);
                button.textContent = '复制失败，请手动选择';
            }
        });

        // 展开「测试中」时才探测：不展开就不发任何请求。
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (group) {
            const head = group.querySelector('.stmd-group-head');
            head?.addEventListener('click', () => this.ensureProbed());
            if (group.classList.contains('open')) this.ensureProbed();
        }

        for (const feature of BETA_FEATURES) {
            document.getElementById(`stmd_beta_${feature.id}_toggle`)
                ?.addEventListener('change', (event) => {
                    const enabled = Boolean(event.target.checked);
                    const store = this.getSettings();
                    if (!store[feature.id]) return;
                    store[feature.id].enabled = enabled;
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
        for (const feature of BETA_FEATURES) this.setState(feature, { state: 'checking' });
        await Promise.all(BETA_FEATURES.map((feature) => this.probe(feature)));
        this.updateGuide();
    },

    async probe(feature) {
        const result = await this.fetchJson(feature.probePath, { method: 'GET' });
        const http = classifyHttp(result.status);
        let classified = http;
        if (http.state !== 'ok') {
            // 5xx 但后端说明了原因（脚本跑不起来 / 目录不存在）：这是「不可用」，
            // 不是「报错」。原因塞进 title，鼠标停留能看到，界面上不制造红色警报感。
            if (result.body && result.body.reason) {
                classified = { state: 'unavailable', detail: String(result.body.reason) };
            }
        } else {
            classified = { ...(feature.interpret?.(result.body) || { state: 'bad' }), body: result.body };
        }
        debug(`探测 ${feature.id}:`, classified.state);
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
        if (state.body) this._bodies[feature.id] = state.body;

        const chip = document.getElementById(`stmd_beta_${feature.id}_state`);
        if (chip) {
            const info = STATE_TEXT[state.state] || STATE_TEXT.error;
            chip.textContent = info.text;
            chip.dataset.tone = info.tone;
            chip.title = state.detail || '';
        }

        const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        const settings = this.getSettings()[feature.id];
        const enabled = Boolean(settings?.enabled);
        const ready = state.state === 'ready';

        if (toggle) {
            // 只有「可用」才允许勾选；其余一律置灰，界面上不给操作入口。
            toggle.disabled = !ready;
            toggle.checked = ready && enabled;
        }

        if (!ready) {
            // 后端不在了：如果原来开着，就地收起来，别让面板停在一个不工作的状态。
            if (previous.state === 'ready') this.unmount(feature);
            this.unmount(feature);
            return;
        }

        if (enabled) {
            this.mount(feature);
            this.renderDetail(feature, state.detail || '');
        }
    },

    // ── 功能面板（只在探测通过且用户开启后渲染）────────────

    mount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel || panel.dataset.mounted === '1') return;
        panel.dataset.mounted = '1';
        panel.style.display = '';
        panel.innerHTML = this.panelHtml(feature);
        this.bindPanel(feature);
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
                            <details class="stmd-beta-help">
                                <summary>查看说明</summary>
                                <div class="stmd-beta-help-body">${feature.note || ""}</div>
                            </details>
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
        await new Promise((resolve) => setTimeout(resolve, 3000));
        for (let i = 0; i < 40; i += 1) {
            if (await alive()) {
                const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
                this.renderLine(feature, `重启完成（约 ${seconds} 秒）：点「刷新页面」加载新版本`);
                if (reload) reload.style.display = '';
                await this.probe(feature);
                return true;
            }
            await new Promise((resolve) => setTimeout(resolve, 1500));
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
        const message = this.formatActionMessage(action, result.body);
        if (action.refresh) await this.probe(feature);
        this.renderLine(feature, message);
    },

    /** 动作回执 → 一句人话。各接口字段不同，这里按「后端给了什么」挑最有用的一句。 */
    formatActionMessage(action, body) {
        if (!body) return action.method === 'GET' ? '状态已刷新' : '完成';
        if (body.restarting) return '已更新，正在重启酒馆（页面会断开几秒，稍后刷新即可）';
        if (body.hint) return String(body.hint);
        // 背景压缩的估算结果：真实压一遍后的体积
        if (body.count !== undefined && body.saveMB !== undefined) {
            const rows = (body.rows || []).slice(0, 3).map((row) => `${row.name} ${row.beforeMB}→${row.afterMB ?? '?'}MB`).join('；');
            return `估算：${body.count} 张超限，${body.beforeMB} MB → ${body.afterMB} MB，可省 ${body.saveMB} MB`
                + (rows ? `（${rows}）` : '');
        }
        // 头像：派生图目录占用
        const avatar = body.capabilities?.avatar;
        if (avatar) {
            return `派生图 ${avatar.displayMB ?? 0} MB（其中 big ${avatar.bigMB ?? 0} MB）——可随时删掉，插件会重建`;
        }
        // 去重 / 备份这类接口把结果放在 report 里
        const report = body.report;
        if (report && report.mode === 'classify') {
            const names = (report.differentCards || []).slice(0, 3).map((item) => item.name).join('、');
            return `可清 ${report.identical ?? 0} 张（内容完全相同）`
                + ` · 内容不同 ${report.different ?? 0} 张（已跳过${names ? '：' + names : ''}）`
                + ` · 单份 ${report.single ?? 0} 张`;
        }
        if (report && (report.mode === 'applied' || report.mode === 'dry-run')) {
            const prefix = report.mode === 'dry-run' ? '预览：' : '';
            const skipped = report.skippedDifferentCount ?? 0;
            return `${prefix}${report.mode === 'dry-run' ? '可清' : '已清'} ${report.deduped ?? 0} 张`
                + ` · 跳过内容不同的 ${skipped} 张`
                + ` · 省 ${report.savedMB ?? 0} MB`;
        }
        if (Array.isArray(body.deleted)) {
            return body.dryRun
                ? `预览：会删 ${body.wouldDelete ?? 0} 份，省 ${body.savedMB ?? 0} MB`
                : `已删 ${body.deleted.length} 份，省 ${body.savedMB ?? 0} MB`;
        }
        if (body.savedMB !== undefined && body.dryRun !== true && body.after !== undefined) {
            return `已更新：${body.before ?? '?'} → ${body.after ?? '?'}`;
        }
        if (body.dryRun === true) return '预览完成（没有真的删/改）';
        return action.method === 'GET' ? '状态已刷新' : '完成';
    },
};
