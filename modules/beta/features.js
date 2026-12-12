/** 「测试中」的功能清单。新增一个后端功能：只需在这里加一条。 */
import {
    renderPatchesPanel, bindPatchesPanel,
    renderDedupePanel, bindDedupePanel,
    renderExtPanel, bindExtPanel,
} from './panels.js';

/**
 * 测试中的功能清单。新增一个后端功能就加一条：
 *   page       面板里的页签：memory / perf / display；只有后端更新是 pinned（固定顶部）
 *   probePath  同源只读接口（GET），返回 JSON 就行
 *   interpret  把 200 的响应体翻译成 { state, detail }；只关心「能不能用」和「说一句人话」
 *   actions    面板上的按钮（path/method/label），全部同源、用酒馆的 CSRF 头
 */
export const BETA_FEATURES = [
    {
        id: 'dedupe',
        page: 'memory',
        title: '角色卡去重',
        note: '酒馆会把同一份角色卡数据存两遍（chara = V2，ccv3 = V3）。'
            + '先「对比两份数据」：内容完全相同的才清，内容有差异的跳过并列出来（走插件路由，直连 8000 也能用）。'
            + 'V2 与 V3 的差别：酒馆保存时把同一份 JSON 写成两块、只差 spec 标记，所以内容通常完全一样；'
            + 'V3 规格上多了 assets（媒体资源：表情差分、语音、图集，CharX 归档用它）和更细的元数据，'
            + '代价是兼容性（老工具只读 chara）与体积（元数据翻倍）。'
            + '去重删 ccv3、留 chara；真有 V3 专属内容的卡因为两块不同，会被跳过不动。',
        probePath: '/api/plugins/tavern-tools/maintenance/status',
        minVersion: '',
        interpret: (body) => (body && typeof body.cards === 'number'
            ? {
                state: 'ready',
                detail: `${body.cards} 张 · ${Number(body.totalMB ?? 0).toFixed(1)} MB · 自动去重：${body.auto ? '开' : '关'}`,
                body,
            }
            : { state: 'bad' }),
        formatResult: (body) => {
            const report = body?.report;
            if (!report) return '';
            if (report.mode === 'classify') {
                const names = (report.differentCards || []).slice(0, 3).map((item) => item.name).join('、');
                return `可清 ${report.identical ?? 0} 张（内容完全相同）`
                    + ` · 内容不同 ${report.different ?? 0} 张${names ? `（已跳过：${names}）` : ''}`
                    + ` · 只有一份 ${report.single ?? 0} 张`;
            }
            const skipped = report.skippedDifferentCount ?? 0;
            const prefix = report.mode === 'dry-run' ? '预览：' : '';
            return `${prefix}${report.mode === 'dry-run' ? '可清' : '已清'} ${report.deduped ?? 0} 张`
                + ` · 跳过内容不同的 ${skipped} 张 · 省 ${report.savedMB ?? 0} MB`;
        },
        renderPanel: (feature, module) => renderDedupePanel(feature, module),
        bindPanel: (feature, module, panel) => bindDedupePanel(feature, module, panel),
    },
    {
        id: 'avatar',
        page: 'memory',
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
        formatResult: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info) return '';
            const total = (info.displayMB || 0) + (info.bigMB || 0);
            return `派生图 ${info.displayMB ?? 0} MB 小图 + ${info.bigMB ?? 0} MB 大图（合计 ${total.toFixed(1)} MB）——可随时删掉，插件会重建`;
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
        page: 'memory',
        title: '背景图自动压缩',
        note: '背景目录里超过 1MB 的图压到长边 2400 / JPEG q85，原件备份。想先知道能省多少，点「估算能省多少」。',
        probePath: '/api/plugins/tavern-tools/bg-shrink/status',
        interpret: (body) => (body && body.ok === true
            ? { state: 'ready', detail: `${body.overLimit ?? '?'} 张超过上限 · 共 ${body.total ?? '?'} 张 · ${body.totalMB ?? '?'} MB` }
            : { state: 'bad' }),
        formatResult: (body) => {
            if (!body || body.count === undefined) return '';
            const rows = (body.rows || []).slice(0, 3).map((row) => `${row.name} ${row.beforeMB}→${row.afterMB ?? '?'}MB`).join('；');
            return `估算：${body.count} 张超限，${body.beforeMB} MB → ${body.afterMB} MB，可省 ${body.saveMB} MB`
                + (rows ? `（${rows}）` : '');
        },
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
        page: 'memory',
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
        page: 'memory',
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
        page: 'pinned',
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
        page: 'memory',
        title: 'iOS 专属修复',
        note: '酒馆前端在 iOS / Safari 上的两个 bug：角色卡「替换 / 更新」没反应、换壁纸菜单点不动（重命名 / 删除）。补丁改的是酒馆自己的前端文件，应用后刷新页面生效；酒馆升级会覆盖，回来重新应用即可。',
        probePath: '/api/plugins/tavern-tools/patches?group=ios',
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
    {
        // 启动加速补丁：跟 iOS 那两个 bug 修复分开列，放在「性能优化」页签里。
        id: 'perfPatches',
        page: 'perf',
        title: '启动加速补丁',
        note: '这些都是改酒馆前端/服务端文件来加快启动的（复用设置响应、预设与主题按需加载、扩展并行激活、首屏初始化并行）。标「需重启」的改的是服务端文件，应用后要重启酒馆；其余刷新页面即可。酒馆升级会覆盖，回来重新应用。',
        probePath: '/api/plugins/tavern-tools/patches?group=perf',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const applied = list.filter((item) => item.status === 'applied').length;
            return { state: 'ready', detail: `${applied}/${list.length} 已启用`, body };
        },
        renderPanel: (feature, module) => renderPatchesPanel(feature, module),
        bindPanel: (feature, module, panel) => bindPatchesPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
];
