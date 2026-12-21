/** 「测试中」的功能清单。新增一个后端功能：只需在这里加一条。 */
import { AvatarOptimize } from '../AvatarOptimize.js';
import { Backend } from '../Backend.js';
import { isLocalPage } from '../shared/net.js';
import { requestHeaders } from '../shared/request-headers.js';
import { SaveGzip } from '../SaveGzip.js';
import { SettingsPersist } from '../SettingsPersist.js';
import {
    renderPatchesPanel, bindPatchesPanel,
    renderLogoPanel, bindLogoPanel,
    renderDedupePanel, bindDedupePanel,
    renderTavernUpdatePanel, bindTavernUpdatePanel,
    renderExtPanel, bindExtPanel,
} from './panels.js';

/**
 * 测试中的功能清单。新增一个后端功能就加一条：
 *   page       面板里的页签：memory / perf / display；只有后端更新是 pinned（固定顶部）
 *   probePath  同源只读接口（GET），返回 JSON 就行
 *   interpret  把 200 的响应体翻译成 { state, detail }；只关心「能不能用」和「说一句人话」
 *   actions    面板上的按钮（path/method/label），全部同源、用酒馆的 CSRF 头
 */
/**
 * 总开关的两个动作：面板顶部那个开关，和面板里的两个按钮，用的是同一份定义。
 * 放这里是因为「开」和「关」的文案/确认语要一模一样，避免两处走样。
 */
const PATCH_MODE_ON = {
    label: '开启（重新物化）',
    // unpark 会清掉封存标记并把辅助服务起回来；rematerialize 顺手把补丁重新写回源码
    path: '/api/plugins/tavern-tools/patches/unpark',
    method: 'POST',
    body: { rematerialize: true },
    refresh: true,
    confirm: '开启 = 把当前启用的补丁重新写进酒馆源码（并恢复被停掉的辅助服务）。\n\n'
        + '前端部分刷新页面生效；改到 src/** 的需要重启酒馆。\n确定现在开启吗？',
};

const PATCH_MODE_OFF = {
    label: '关闭（还原物化）',
    // 只还原源码：不再封存后端、不改「这台机器装了…」的前端勾选、不停辅助服务。
    // 「封存 / 不响应」由「这台机器装了…」或升级前自动撤离负责，两套逻辑分开。
    path: '/api/plugins/tavern-tools/patches/mode',
    method: 'POST',
    body: { mode: 'off' },
    refresh: true,
    confirm: '关闭 = 用备份把已经物化的酒馆源码全部还原成原版并校验。\n'
        + '不会停用后端插件，人设头像优化等不改酒馆源码的功能仍照常可用。\n\n'
        + '刷新页面生效；改到 src/** 的需要重启酒馆（手动安装不会自动重启）。\n确定现在还原物化吗？',
};

export const BETA_FEATURES = [
    {
        // 源码补丁（iOS 修复 / 性能补丁）的总闸，固定在顶部：升级/更新前会自动撤离。
        id: 'patchMode',
        backend: true,
        page: 'pinned',
        title: '补丁总开关（源码物化）',
        warning: '<b>点更新会自动先还原源码</b>：点「酒馆本体升级」或「更新后端与前端」都会先把已物化的补丁还原成原版、并停掉辅助服务（撤离），更新完再按新版兼容性决定要不要重新物化。<br>'
            + '只有你自己 git pull 时，才需要先手动关掉这里，否则会冲突。<br>'
            + '酒馆升级到最新版之后，会有一段时间用不了这些优化——要在新版上重新适配。'
            + '多久？看竺笋有没有在偷懒。',
        note: '只管会改酒馆源码的补丁（iOS 修复 / 性能补丁）。开着 = 启用中的补丁已经写进酒馆源码：前端部分刷新页面生效，服务端部分要重启酒馆。'
            + '关掉 / 升级前自动撤离 = 用备份把源码还原成原版并校验。这里不管人设头像优化、角色卡去重、背景压缩等'
            + '后端功能——它们不改酒馆源码、各有自己的开关，仍会显示「可用」。每个补丁的单独开关在「内存优化 / 性能优化」页签里。',
        probePath: '/api/plugins/tavern-tools/patches/mode',
        syncToggleFromBackend: true,
        actions: [PATCH_MODE_OFF, PATCH_MODE_ON],
        // 顶部那个勾选框本身就是总闸：勾上 = 物化全部，取消 = 全部还原
        toggleAction: (enabled) => (enabled ? PATCH_MODE_ON : PATCH_MODE_OFF),
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const summary = body.summary || {};
            if (summary.unmanaged) {
                return { state: 'bad', detail: `${summary.unmanaged} 个文件被改过但找不到备份：先手工还原再动开关`, body };
            }
            if (summary.modified) {
                return { state: 'bad', detail: `${summary.modified} 个文件被外部改过（可能升级过酒馆）：要人工确认`, body };
            }
            if (body.mode === 'materialized') {
                return {
                    state: 'ready',
                    label: '已物化',
                    detail: `已开启：${summary.patched || 0} 个文件已物化（酒馆 ${body.stVersion || '?'}）`,
                    body,
                };
            }
            return { state: 'ready', label: '已还原', tone: 'off', detail: `已关闭：全部原版（酒馆 ${body.stVersion || '?'}）`, body };
        },
        formatResult: (body) => {
            if (body && body.parked) {
                const count = (body.restored || []).length;
                const tail = body.restartSupported === false
                    ? '酒馆不会自动重启：请手动重启后再刷新页面。'
                    : '酒馆重启后刷新页面即可。';
                return "已还原 " + count + " 个源码文件并封存后端：不再响应、不再写文件；本扩展已切换为纯前端。" + tail;
            }
            if (!body) return '';
            if (body.ok === false) {
                if (body.reason === 'version-gate') return `没动：酒馆版本不在已审计区间（${(body.unsupported || []).join('、')}）`;
                if (body.reason === 'requires-disabled') return `没动：前置补丁没开（${(body.blocked || []).map((item) => item.id).join('、')}）`;
                if (body.reason === 'st-version-unknown') return '没动：读不到酒馆版本，检查后端路径';
                if (body.reason === 'unmanaged-files') return `有 ${(body.unmanaged || []).length} 个文件找不到备份，需要手工还原`;
                const first = (body.errors || [])[0];
                return `没动：${first?.reason || body.reason || '未知原因'}${first?.target ? `（${first.target}）` : ''}`;
            }
            const list = (body.mode === 'off' ? body.restored : (body.changed || body.rematerialized?.changed)) || [];
            const verb = body.mode === 'off' ? '已还原' : '已物化';
            const names = list.slice(0, 2).join('、');
            return `${verb} ${list.length} 个文件${names ? `（${names}${list.length > 2 ? ' 等' : ''}）` : ''} · 刷新页面生效，改到 src/** 要重启酒馆`;
        },
        needsBackend: 'tavern-tools',
    },
    {
        id: 'dedupe',
        backend: true,
        capability: 'dedupe',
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
        backend: true,
        capability: 'avatar',
        page: 'memory',
        title: '角色卡头像优化',
        note: '把角色卡里的展示图剥离成派生小图，页面只加载派生图。自后端 0.8.70 起已内置在 tavern-tools 主插件（不再需要独立的 tavern-avatar 插件）；它会自己往页面注入显示逻辑，这里负责状态、检查与重建。',
        probePath: '/api/plugins/tavern-tools/status',
        interpret: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info) return { state: 'bad' };
            const backendVersion = Backend.version();
            if (backendVersion && !Backend.available('0.8.70')) {
                return { state: 'old', detail: `后端版本 ${backendVersion}，低于 0.8.70：头像优化已并入 tavern-tools 主插件，请先把后端更新到 0.8.70 或更新（更新按钮或一键脚本）` };
            }
            if (!info.available) return { state: 'missing' };
            if (!info.linked) return { state: 'bad', detail: '符号链接没建好，页面取不到派生图' };
            if (!info.displayCount) return { state: 'ready', detail: `${info.cardCount} 张卡，但还没有派生图，点「重建」生成一次` };
            return {
                state: 'ready',
                detail: `${info.displayCount} 张派生图 · 卡 ${info.cardCount} 张 · 派生 ${info.displayMB} MB（大图 ${info.bigMB} MB）`,
            };
        },
        formatResult: (body) => {
            if (typeof body?.synced === 'boolean') {
                const tail = body.output ? `：${String(body.output).split('\n').slice(-2).join('；')}` : '';
                return body.synced
                    ? '检查通过：头像派生图已同步。'
                    : `检查发现派生图没有同步，点「重建派生图」生成一次${tail}`;
            }
            if (body && typeof body.ok === 'boolean' && typeof body.output === 'string') {
                const tail = body.output ? `：${String(body.output).split('\n').slice(-2).join('；')}` : '';
                return body.ok ? `头像重建完成，正在刷新状态${tail}` : `头像重建失败${tail}`;
            }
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
            { label: '检查', path: '/api/plugins/tavern-tools/avatar/check', method: 'GET', refresh: true },
            { label: '重建派生图', path: '/api/plugins/tavern-tools/avatar/rebuild', method: 'POST', body: {}, refresh: true },
        ],
    },
    {
        // 用户（人设）头像优化：原来挂在性能页的卡顿面板里，和「角色卡头像优化」是一类，搬到这里。
        id: 'avatarOptimize',
        backend: true,
        capability: 'personaAvatar',
        directToggle: true,
        page: 'memory',
        title: '人设头像优化',
        benefit: '首屏省约 9 MB（16 张 512px 原图不下载）；打开人设列表后单张约 10–80 KB（768 长边 WebP q86，和角色卡展示图同档）',
        note: '人设列表里的头像是 512×768 的原图 PNG（实测 16 张共 9 MB），而这个列表在设置面板里、首屏根本看不到。'
            + '开启后：列表头像懒加载 + 换成 768 长边 WebP q86（保留透明，和角色卡头像展示图同档）。原图、导出、聊天里的大头像都不受影响。'
            + '手机默认开、电脑默认关（电脑上带宽不紧张，原图更清楚）。',
        probePath: '/api/plugins/tavern-tools/status',
        interpret: (body) => {
            if (!body || body.ok === false) return { state: 'bad' };
            if (!Backend.available('0.8.11')) {
                return { state: 'unavailable', detail: '后端低于 0.8.11，缺少人设头像能力' };
            }
            // 后端扫 avatars/ 目录给的真实数字：几张、原图多大、缩图后大约多大
            const info = body.capabilities?.personaAvatar;
            const count = Number(info?.count || 0);
            const mb = Number(info?.mb || 0);
            const estMB = count ? Math.max(0.1, (count * 32) / 1024) : 0;
            const stats = count > 0
                ? `${count} 张 · 原图 ${mb.toFixed(1)} MB → 缩图后约 ${estMB.toFixed(1)} MB（长边 768 WebP q86）`
                : (info?.available ? '还没上传人设头像' : '');
            return {
                state: 'ready',
                detail: stats || '按长边 768 WebP q86 缩图 + 懒加载',
                effect: stats ? `效果：${stats}；首屏不加载看不到的头像` : '',
            };
        },
        isEnabled: () => AvatarOptimize.enabled(),
        onToggle: (on) => {
            // 只有一个开关：直接驱动模块（不再在里面套一个重复的勾选框）
            AvatarOptimize.setEnabled(on);
            if (on) {
                AvatarOptimize.init();
                AvatarOptimize.refresh();
            } else {
                AvatarOptimize.cleanup();
            }
        },
        needsBackend: 'tavern-tools',
    },
    {
        id: 'bgShrink',
        backend: true,
        capability: 'bgShrink',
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
        backend: true,
        capability: 'backupPrune',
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
        backend: true,
        capability: 'extClean',
        page: 'memory',
        title: '扩展体积清理',
        note: '第三方扩展是 git clone 进来的，历史、依赖、备份文件会越攒越大。点「全部扫描」一次看清每个扩展的体积构成，'
            + '可按「总体积」或「安全可省」（只算不动 git 历史就能拿回的空间）排序，再勾选要清的。需要 tavern-tools 插件。',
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
        backend: true,
        capability: 'selfUpdate',
        page: 'pinned',
        title: '更新后端与前端',
        note: '把 stmd-server 和 git 安装的小美化集前端快进到最新提交，再跑最新安装/更新脚本（不动酒馆配置、聊天和备份）。0.8.70 起安装器会自动备份并迁移旧独立头像插件。完成后自动重启酒馆，并对账已启用的源码补丁；有冲突会逐文件询问 1 是 / 2 否 / 3 跳过并继续。',
        probePath: '/api/plugins/tavern-tools/update/check',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            if (body.needsBootstrap) return { state: 'ready', detail: '还没有 git 仓库，点「更新」会自动克隆' };
            const fronts = Array.isArray(body.frontends) ? body.frontends : [];
            const parts = [];
            if (body.needsUpdate) {
                parts.push(`后端 ${body.local || '?'} → ${body.remoteVersion || body.repoVersion || body.originHead || '?'}`);
            }
            for (const front of fronts) {
                if (front?.needsUpdate) parts.push(`前端 ${front.localVersion || '?'} → ${front.remoteVersion || '?'}`);
            }
            if (parts.length) return { state: 'ready', detail: parts.join('；') };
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
                reconcilePatchesAfterRestart: true,
                confirm: '确定要更新后端和前端吗？\n\n会先自动撤离：还原已物化的源码、停下辅助服务 → 快进到最新代码 → 跑最新更新脚本并自动重启酒馆（不动酒馆配置、聊天和备份）。\n重启后会恢复辅助服务并重新对账已启用的源码补丁；有冲突会逐个询问：\n1 是＝备份后替换；2 否＝停止补丁应用（更新本身保留）；3＝跳过这个文件并继续。\n\n页面会断开几秒。',
            },
        ],
        needsBackend: 'tavern-tools',
    },
    {
        // 酒馆本体升级：这台机器多是「按 tag 下载的 detached HEAD」，`git pull` 没有上游，
        // 只能显式抓 tag / 分支再检出，所以单独给一个入口（后端跑 install.sh --upgrade-tavern）。
        id: 'tavernUpdate',
        backend: true,
        capability: 'tavernUpdate',
        page: 'pinned',
        title: '酒馆本体升级',
        warning: '升级会重启酒馆（页面断几秒）。物化文件会自动先还原；升级完若新版在审计区间会自动重新物化，'
            + '不在就保持原版等适配。',
        note: '这里不是 `git pull`：按 tag 装的酒馆没有上游可拉，后端会用「抓取目标 tag / 分支 → 检出 → '
            + '必要时重装依赖 → 重新物化 → 重启」的方式升级。默认跟官方最新正式版；也可以切到 release 分支跟随。',
        probePath: '/api/plugins/tavern-tools/update/tavern',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const current = body.current || {};
            const where = current.detached ? `tag ${current.tag || '?'}` : `分支 ${current.branch || '?'}`;
            const latest = body.latest || '';
            const newer = latest && current.version && latest !== current.version;
            const last = body.lastUpgrade;
            const latestLabel = body.tagsPending ? '查询中…'
                : (latest || (body.tagsError ? '查不到' : '未知')) + (body.tagsRefreshing ? '（刷新中…）' : '');
            return {
                state: 'ready',
                detail: `当前 ${current.version || '?'}（${where} · ${current.commit || '?'}）· 官方最新 ${latestLabel}`
                    + (newer ? ' · 有新版本' : '')
                    + (last ? ` · 上次升级 ${last.kind} ${last.ref}` : ''),
                body,
            };
        },
        actions: [
            { label: '检查版本', path: '/api/plugins/tavern-tools/update/tavern', method: 'GET', refresh: true },
            {
                label: '升级到最新正式版',
                path: '/api/plugins/tavern-tools/update/tavern',
                method: 'POST',
                body: { kind: 'tag', ref: 'latest' },
                refresh: true,
                confirm: '升级到官方最新正式版？\n\n会先自动撤离：还原物化文件、停辅助服务 → 抓取并检出最新 tag → 必要时装依赖 → '
                    + '新版仍在审计区间就自动重新物化 → 重启酒馆。\n页面会断开几秒，回来刷新即可。',
            },
            {
                label: '切到 release 分支跟随',
                path: '/api/plugins/tavern-tools/update/tavern',
                method: 'POST',
                body: { kind: 'branch', ref: 'release' },
                refresh: true,
                confirm: '切到 release 分支（官方稳定线）并跟随更新？\n\n会先自动撤离：还原物化文件、停辅助服务 → 检出 release 分支 → '
                    + '重新物化 → 重启酒馆。以后 release 有新提交，再点一次即可。',
            },
        ],
        formatResult: (body) => {
            if (!body) return '';
            if (body.ok === false) return `没做：${body.reason || '未知原因'}`;
            if (body.busy) return '上一次升级还在跑，等它结束';
            if (body.tagsPending) return '官方 tag 正在后台查询，稍后点「重新检查」';
            if (body.tagsError) return `查官方 tag 失败：${body.tagsError}`;
            return '';
        },
        renderPanel: (feature, module) => renderTavernUpdatePanel(feature, module),
        bindPanel: (feature, module, panel) => bindTavernUpdatePanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    {
        id: 'iosPatches',
        backend: true,
        capability: 'iosPatches',
        page: 'memory',
        title: 'iOS 专属修复',
        note: '酒馆前端在 iOS / Safari 上的 bug：角色卡「替换 / 更新」没反应（1.20.0 起官方已修）、换壁纸手机端菜单点不动、点 ⋮ 后菜单看不见。后两个各有一个补丁。'
            + '补丁改的是酒馆自己的前端文件，应用后刷新页面生效；酒馆升级会覆盖，回来重新应用即可。'
            + '另有前端注入的「世界书：移动端防横向溢出」，也收在下面的逐项开关里。',
        probePath: '/api/plugins/tavern-tools/patches?group=ios',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const fixed = list.filter((item) => item.status === 'applied' || item.status === 'official-fixed').length;
            const official = list.filter((item) => item.status === 'official-fixed').length;
            const unsupported = list.filter((item) => item.status === 'unsupported').length;
            const compatible = list.length - unsupported;
            if (list.length && unsupported === list.length) {
                return { state: 'ready', detail: `${unsupported} 项未兼容当前酒馆版本${body.stVersion ? ` ${body.stVersion}` : ''}`, body };
            }
            return { state: 'ready', detail: `${fixed}/${compatible} 已修复${official ? `（${official} 项官方修复）` : ''}${unsupported ? ` · ${unsupported} 项未兼容` : ''}`, body };
        },
        renderPanel: (feature, module) => renderPatchesPanel(feature, module),
        bindPanel: (feature, module, panel) => bindPatchesPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    {
        // 酒馆本体性能补丁：跟 iOS 那两个 bug 修复分开列，放在「性能优化」页签里。
        // 每一项都是改酒馆自己源码的补丁；按「应用 / 还原」单独开关，关掉 = 从源码里去掉这段改动。
        id: 'perfPatches',
        backend: true,
        capability: 'perfPatches',
        group: 'perf',
        page: 'perf',
        title: '本体性能补丁',
        note: '这些都是改酒馆自己前端/服务端文件的源码补丁，不只启动：还有设置响应复用、预设与主题按需加载、扩展并行激活、世界书预算逐条计 token 等。每项都有单独的「应用 / 还原」：还原会从源码里拿掉这段改动并按当前开关重新物化（同文件别的补丁保留），关掉就等于没打过。改了 src/** 的服务端补丁应用后要重启酒馆；其余刷新页面即可。酒馆升级会覆盖，回来重新应用。',
        probePath: '/api/plugins/tavern-tools/patches?group=perf',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const applied = list.filter((item) => item.status === 'applied').length;
            const unsupported = list.filter((item) => item.status === 'unsupported').length;
            const compatible = list.length - unsupported;
            if (list.length && unsupported === list.length) {
                return { state: 'ready', detail: `${unsupported} 项未兼容当前酒馆版本${body.stVersion ? ` ${body.stVersion}` : ''}`, body };
            }
            return { state: 'ready', detail: `${applied}/${compatible} 已启用${unsupported ? ` · ${unsupported} 项未兼容` : ''}`, body };
        },
        // 行上的开关就是这一组的总开/总关：调到后端 /patches/group，面板里不再放第二个总开关
        toggleAction: (enabled) => ({
            label: enabled ? '全部启用补丁' : '全部关闭补丁',
            path: '/api/plugins/tavern-tools/patches/group',
            method: 'POST',
            body: { group: 'perf', enabled },
            refresh: true,
        }),
        renderPanel: (feature, module) => renderPatchesPanel(feature, module),
        bindPanel: (feature, module, panel) => bindPatchesPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    {
        // 保存设置压缩：只保留这一个开关（不再在里面套一个重复的勾选框）。
        id: 'saveGzip',
        backend: true,
        directToggle: true,
        inFold: 'perfPatches',
        page: 'perf',
        title: '保存设置压缩',
        note: '保存设置是整包上传。开启后先 gzip 再传（约 1 MB），失败自动退回明文；本机/内网地址不压缩。'
            + '酒馆 1.19.1 自己也会压缩保存请求，这个开关主要是给老版本用的。'
            + '<br><br>它和上面的源码补丁不同：不改酒馆任何文件、不需要重启，只是把浏览器发出去的保存请求压缩一下；'
            + '服务端不收 gzip 时会自动关闭自己。',
        probe: async (module) => {
            // 本机/内网：SaveGzip 设计上就跳过，开着也只是假开——直接判不可用
            if (isLocalPage()) return { status: 200, body: { local: true } };
            if (typeof CompressionStream === 'undefined') return { status: 200, body: { noCompression: true } };
            // 公网：真发一个 gzip 小请求，服务端能解才算可用。
            // 注意不能用 fetchJson：酒馆 ping 成功返回 204 空响应，按 JSON 解析会失败并被当成超时。
            const stream = new Blob(['{"ping":1}']).stream().pipeThrough(new CompressionStream('gzip'));
            const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 6000);
            try {
                const response = await fetch('/api/ping', {
                    method: 'POST',
                    headers: { ...(await requestHeaders()), 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' },
                    body: bytes,
                    cache: 'no-store',
                    signal: controller.signal,
                });
                return { status: response.ok ? 200 : response.status, body: { ok: response.ok, httpStatus: response.status } };
            } catch {
                return { status: 0, body: {} };
            } finally {
                clearTimeout(timer);
            }
        },
        interpret: (body) => {
            if (body?.local) return { state: 'unavailable', detail: '本机/内网地址不压缩：原生保存已经够快，扩展会跳过' };
            if (body?.noCompression) return { state: 'unavailable', detail: '浏览器不支持压缩流（CompressionStream）' };
            if (body && body.ok !== false) {
                return { state: 'ready', detail: SaveGzip.enabled() ? '已开启：先压缩再上传' : '已关闭：整包明文上传' };
            }
            return { state: 'bad' };
        },
        probePath: '/api/plugins/tavern-tools/status',
        isEnabled: () => SaveGzip.enabled(),
        onToggle: (on) => SaveGzip.setEnabled(on),
        needsBackend: 'tavern-tools',
    },
    {
        // 设置跨会话复用：同样只保留这一个开关（原来是页面上单独一张卡片，已收进逐项开关）。
        id: 'settingsPersist',
        backend: true,
        capability: 'settingsCache',
        directToggle: true,
        inFold: 'perfPatches',
        page: 'perf',
        title: '设置跨会话复用',
        note: '酒馆每次冷启动都整包拉一次设置（线上 gzip 后约 0.92 MB）。开启后由 Service Worker 先核对内容指纹，'
            + '没变就直接用上次缓存，变了才重新下载。需要后端 0.8.14 起、https 或 localhost。'
            + '<br><br>它和上面的源码补丁不同：不改酒馆任何文件、不需要重启，缓存只存在当前浏览器里；'
            + '指纹不一致或后端不可达时会自动退回正常下载。'
            + '<br><br>⚠️ iOS App 的 WKWebView 默认不支持 Service Worker（会显示「此环境不支持」，那不是后端坏了）；用 Safari 或桌面浏览器打开同一地址才能用。',
        probePath: '/api/plugins/tavern-tools/settings/hash',
        isEnabled: () => SettingsPersist.enabled(),
        onToggle: (on) => SettingsPersist.setEnabled(on),
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            if (!Backend.available('0.8.14')) {
                const current = Backend.version() || '未知';
                return { state: 'unavailable', detail: '后端版本 ' + current + '，低于 0.8.14：没有设置指纹 / SW 接口' };
            }
            if (!Backend.cap('settingsCache')) {
                return { state: 'unavailable', detail: '后端没有 settingsCache 能力（部署不完整？重跑 install.sh --update）' };
            }
            if (!SettingsPersist.isSupported()) {
                // 把实际原因写出来：浏览器不支持 SW，还是这个地址不被认为是安全上下文
                const origin = globalThis.location?.origin || '未知地址';
                const reasons = [];
                const noSW = !globalThis.navigator?.serviceWorker;
                if (!globalThis.isSecureContext) reasons.push('页面不是安全上下文（当前地址 ' + origin + '）');
                if (noSW) reasons.push('浏览器没有 Service Worker（或已被禁用）');
                return {
                    state: 'unavailable',
                    // 这不是后端挂了：iOS App 的 WKWebView 默认不提供 navigator.serviceWorker。
                    // 用一个不同的 chip 文案，别再和「真的后端不可用」混在一起。
                    label: noSW ? '此环境不支持' : '需 HTTPS',
                    detail: '不是后端问题：' + (reasons.join('；') || '浏览器条件不满足')
                        + '。Service Worker 需要 https 或 localhost；iOS App 的 WebView 不支持（请用 Safari 打开同一地址）',
                };
            }
            return { state: 'ready', detail: SettingsPersist.enabled() ? '已开启：冷启动复用设置响应' : '已关闭：每次冷启动都重新下载' };
        },
        needsBackend: 'tavern-tools',
    },
    // ── 酒馆 Logo 替换：上传图 + 三个文本补丁（默认关，开启后物化）──
    {
        id: 'logoPatches',
        backend: true,
        capability: 'logoPatches',
        group: 'logo',
        page: 'display',
        alwaysMount: true,
        syncToggleFromBackend: true,
        toggleFromBody: (body) => {
            const list = body?.patches || [];
            return list.length > 0 && list.every((item) => item.status === 'applied');
        },
        title: '酒馆 Logo 替换',
        note: '一张图替换酒馆的 Logo：登录页、欢迎页、启动画面会统一指到 /img/stmd-logo.png。'
            + '先在上传区域选图（会转 PNG、最长边 1024），再打开上面的开关（物化 3 个文本补丁）。'
            + '关掉开关只还原源码里的引用，不改官方 logo.png；你上传的图还会留着。',
        probePath: '/api/plugins/tavern-tools/patches?group=logo',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const applied = list.filter((item) => item.status === 'applied').length;
            const custom = body.customLogo?.custom === true;
            if (list.length && applied === list.length) {
                return {
                    state: 'ready',
                    detail: `已替换 ${applied}/${list.length} 处` + (custom ? '（自定义图）' : '（还没上传自定义图，暂显官方图）'),
                    body,
                };
            }
            return { state: 'ready', detail: `已关闭：官方 Logo（自定义图${custom ? '已保存' : '未上传'}）`, body };
        },
        toggleAction: (enabled) => ({
            label: enabled ? '开启 Logo 替换' : '关闭 Logo 替换',
            path: '/api/plugins/tavern-tools/patches/group',
            method: 'POST',
            body: { group: 'logo', enabled },
            refresh: true,
            confirm: enabled
                ? '开启 = 把登录页 / 欢迎页 / 启动画面的 Logo 地址改成自定义图片（物化 3 个文件）。\n\n还没上传自定义图的话会先显示官方图的副本。确定开启吗？'
                : '关闭 = 把这 3 处 Logo 地址还原成官方的 /img/logo.png。\n上传的图片会保留，下次开启不用重传。\n\n确定关闭吗？',
        }),
        renderPanel: (feature, module) => renderLogoPanel(feature, module),
        bindPanel: (feature, module, panel) => bindLogoPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    // ── 显示优化（纯前端，不依赖后端；backend:false 让纯前端模式也能用）──
    {
        id: 'wiQuickPick',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：激活世界快捷选择',
        benefit: '把原生多选框换成 chips + 搜索，书多时一搜就到；取消激活只要点 ×',
        note: '只改世界书抽屉顶部的「Active World(s)」显示方式，选中项仍写回酒馆原生多选框，生成逻辑不变。'
            + '关掉开关会恢复酒馆原生 Select2。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoUI?.isEnabled('wiQuickPick')),
        onToggle: (enabled) => globalThis.__stmdWorldInfoUI?.setEnabled('wiQuickPick', enabled),
    },
    {
        id: 'wiCompact',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：紧凑条目',
        benefit: '折叠时只留标题 / 关键词 / 开关，位置、深度、顺序、概率收进展开区；一屏能多看几条',
        note: '只隐藏折叠状态下的头部控件，不改字段、不改数据；展开后恢复完整显示。'
            + '关掉开关会恢复默认行高。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoUI?.isEnabled('wiCompact')),
        onToggle: (enabled) => globalThis.__stmdWorldInfoUI?.setEnabled('wiCompact', enabled),
    },
    {
        id: 'wiDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：指针拖拽',
        benefit: '手柄常显、按下即拖（移动端不用长按 750ms）；只移动幽灵和落点虚线，松手后由酒馆自己保存顺序',
        note: '替换酒馆的 jQuery UI sortable。拖动前要先把排序切到「自定义」（否则顺序没有意义）；'
            + '只支持当前页内拖动，跨页拖动仍然不支持（分页结构的限制）。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoDrag?.setEnabled(enabled),
    },
    {
        id: 'wiToolbar',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：工具栏收纳',
        benefit: '书级 / 条目级只留最常用的入口，导入导出、改名复制删除、展开收起等收进「⋯」',
        note: '挪的是原按钮节点，事件绑定不动；关掉开关会把按钮按原位置放回去。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoToolbar?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoToolbar?.setEnabled(enabled),
    },
    {
        id: 'wiGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：分组过滤',
        benefit: '工具栏按分组筛选条目，行首小圆点给条目分组；分组只用于过滤，不写进世界书',
        note: '分组数据存在扩展设置里（按书名分），不写条目、不改 enabled；换设备/备份靠扩展设置同步。'
            + '过滤走酒馆自己的 worldInfoFilter，分页/搜索/排序都基于过滤后的结果。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoGroups?.setEnabled(enabled),
    },
    {
        id: 'wiFolders',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：文件夹视图',
        benefit: '和标签分组共用归属，把当前页的组显示成原生样式的可折叠文件夹；标签过滤照旧',
        note: '文件夹头只做展开/收起和组开关，不新增第二套归属；只对当前页有成员的组显示。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoFolders?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoFolders?.setEnabled(enabled),
    },
    {
        id: 'wiFold',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '世界书：条目折叠',
        benefit: '工具 ▾ → 折叠显示…；勾选不常用字段，展开条目时收起，条末可临时显示',
        note: '默认勾「推荐折叠」一套（递归/分组/延迟/角色过滤/触发器/底部旧控件）；'
            + '配置存扩展设置，不写条目，关掉开关全部恢复。',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoFold?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoFold?.setEnabled(enabled),
    },
    {
        id: 'wiMobileFit',
        backend: false,
        directToggle: true,
        page: 'memory',
        inFold: 'iosPatches',
        title: '世界书：移动端防横向溢出',
        note: '效果：iOS 窄屏下世界书面板不再超出视口，页面不会左右划。'
            + '参考云酒馆 iOS 玻璃主题的修法：窄屏把 #world_popup 固定为 92vw + border-box；桌面不生效。',
        enabledStateLabel: (enabled) => enabled ? '已启用' : '已关闭',
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoMobileFit?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoMobileFit?.setEnabled(enabled),
    },
    {
        id: 'presetGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：分组开关',
        benefit: '提示词列表可折叠分组；组开关只让这一组不参与生成，不动每条自己的开关',
        note: '在提示词列表里拖条目到组头下面归组；分组存在扩展设置（按预设名分），不写进预设文件。'
            + '组开关只过滤生成，不改 prompt_order。',
        isEnabled: () => Boolean(globalThis.__stmdPresetGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetGroups?.setEnabled(enabled),
    },
    {
        id: 'presetCollapse',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：界面折叠',
        benefit: '采样 / 上下文 / Logit 收进「预设设置」，提示词列表保持展开',
        note: '只搬设置块、不删事件；关掉开关按原位放回。',
        isEnabled: () => Boolean(globalThis.__stmdPresetCollapse?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetCollapse?.setEnabled(enabled),
    },
    {
        id: 'presetDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：指针拖拽',
        benefit: '提示词列表按住手柄即拖，不再长按；顺序仍由酒馆自己的 update 回调保存',
        note: '共享 PointerSort 内核；松手后调用酒馆 update 写 prompt_order，再按落点更新分组归属。',
        isEnabled: () => Boolean(globalThis.__stmdPresetDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetDrag?.setEnabled(enabled),
    },
    {
        id: 'presetSaveWithEntry',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：保存条目时同步保存预设',
        benefit: '提示词条目弹窗里点保存，顺手把整个预设写回磁盘；切预设不再丢刚才改的条目',
        note: '监听提示词条目弹窗的「保存」按钮（completion_prompt_manager_popup_entry_form_save）；'
            + '保存完提示词后触发酒馆原生的「更新当前预设」，和酒馆助手「保存提示词时保存预设」同款但不用它的脚本。'
            + '只改保存时机，不改条目内容 / 顺序；关掉后恢复酒馆原生行为（只保存到当前页面内存，不写预设文件）。',
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetSaveWithEntry')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetSaveWithEntry', enabled),
    },
    {
        id: 'presetLock',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：防误触锁定',
        benefit: '温度 / 上下文 / 采样等预设输入全部锁住，只留流式传输、展示思考、提示词条目和提示词弹窗可改',
        note: '点预设面板「导入预设」旁的锁头切换；锁着时别点旁边参数，手滑不会改预设。'
            + '只禁用界面输入、不改数值和预设文件；锁状态会保存。'
            + '参考酒馆助手「预设防误触」，但修正了它在「预设界面折叠」开启后只锁到一半、解锁又会把原生禁用字段强行打开的问题。',
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetLock')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetLock', enabled),
    },
    {
        id: 'presetRegex',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：内置正则随预设生效',
        benefit: '切到带预设正则的预设就自动放行并先于全局正则执行；换掉预设，正则跟着换',
        note: '用酒馆 1.20.1 原生「预设脚本」数据（extensions.regex_scripts）和原生「允许使用预设正则」开关，'
            + '不另存、不复制。新增 / 编辑仍用酒馆原生 +Preset 按钮；本项只负责切换预设时自动放行，'
            + '并保留酒馆助手「预设内置正则」的 预设→全局→角色 执行顺序（不劫持 Object.values，只重排类型枚举）。'
            + '关掉后恢复酒馆默认顺序；已放行的预设不会撤销。',
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetRegex')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetRegex', enabled),
    },
    {
        id: 'presetChatSquash',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：聊天记录合并与后处理',
        benefit: '按预设里的 ChatSquash 配置合并连续聊天记录、跑后处理脚本（小猫之神 3.75 在用）',
        note: '对应酒馆助手「预设内置正则 v2」的 ChatSquash。读当前预设的 extensions.SPreset.ChatSquash；'
            + '只有预设自己 enabled=true 才生效，本项关掉 = 完全绕过、等同没打这段代码。只改本次生成发出的消息，'
            + '不改聊天记录 / 预设 / 提示词；不照抄 v2 的 eventSource.on 劫持，ST1.20.1 不需要 Final Message Structure hack。',
        isEnabled: () => Boolean(globalThis.__stmdSPresetExtras?.isEnabled('chatSquash')),
        onToggle: (enabled) => globalThis.__stmdSPresetExtras?.setEnabled('chatSquash', enabled),
    },
    {
        id: 'presetMacroNest',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：宏嵌套解析',
        benefit: '让 {{getvar::{{char}}}} 这类宏里套宏先解析内层再解析外层（小猫之神 3.75 在用）',
        note: '对应 v2 的 MacroNest。读当前预设的 extensions.SPreset.MacroNest；只在预设开启且本项开启时临时包一层 '
            + 'promptManager.preparePrompt；关掉立即恢复原函数。保留结构化 content 的文本/图片部分，递归有步数上限。',
        isEnabled: () => Boolean(globalThis.__stmdSPresetExtras?.isEnabled('macroNest')),
        onToggle: (enabled) => globalThis.__stmdSPresetExtras?.setEnabled('macroNest', enabled),
    },
    {
        id: 'regexDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '正则：指针拖拽',
        benefit: '全局 / 角色 / 预设三个正则列表都按住手柄即拖，保存仍走各列表原来的 stop 回调',
        note: '共享 PointerSort 内核；拖完照旧按 DOM 顺序保存 scripts 并 reload。',
        isEnabled: () => Boolean(globalThis.__stmdRegexDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexDrag?.setEnabled(enabled),
    },
    {
        id: 'regexGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '正则：分组文件夹',
        benefit: '全局 / 预设 / 角色三个正则列表都能建文件夹，显示开启数/总数，组开关不动每条开关',
        note: '列表头点「＋ 建组」→ 点起点、点终点；组开关关闭时只让这一组不参与运行，'
            + '每条脚本自己的开关保持不变（分组存扩展设置，不写进正则脚本）。',
        isEnabled: () => Boolean(globalThis.__stmdRegexGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexGroups?.setEnabled(enabled),
    },
    {
        id: 'chatLongRender',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '聊天：长对话离屏跳过',
        benefit: '楼层很多时，屏幕外的旧消息跳过绘制，打开和滚动更轻',
        note: '只在聊天稳定后应用一次 content-visibility（不加 contain），最近 8 楼保持正常；'
            + '不改消息内容/顺序。检测到柏宝箱同类优化时自动让位，关掉立即恢复。',
        isEnabled: () => Boolean(globalThis.__stmdLongChat?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdLongChat?.setEnabled(enabled),
    },
    {
        id: 'chatImageUnload',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '聊天：窗口外的图片不加载',
        benefit: '只留屏幕内的聊天图片，滚出屏幕就卸掉；减少 iPhone Safari 用来解码大图的内存',
        note: '只处理当前聊天的消息图片（正文、思考区、媒体附件），不碰头像、背景和图标。'
            + '滚回来会重新加载；开启的瞬间会卸掉窗口外已加载的图。只改当前页面的加载状态，'
            + '不改聊天记录、图片文件或顺序。关闭立即恢复所有图片。',
        isEnabled: () => Boolean(globalThis.__stmdChatImages?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdChatImages?.setEnabled(enabled),
    },
    // ── 从酒馆助手「优化」页迁来的四项：都是纯前端，放「显示优化」而不是后端的性能页 ──
    {
        id: 'chatRenderWindow',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '聊天：只渲染最近 N 条消息',
        benefit: '「要加载 # 条消息」变成「最多渲染 # 条消息」：新回复后旧楼层自动从 DOM 移除，删楼自动补回',
        note: '对应酒馆助手的 better_message_to_load。数字仍用酒馆原生的「聊天截断」设置（设置里现在是 10）；'
            + '本项把它的步长改成 1，任何非负数都能填。只减少页面渲染，不删聊天记录；'
            + '关掉后恢复酒馆原生只限制初始加载的行为（已移出的旧楼层刷新后回来）。',
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('chatRenderWindow')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('chatRenderWindow', enabled),
    },
    {
        id: 'presetMaxContext',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：最大化上下文长度',
        benefit: '启动和切换预设时把上下文上限拉到 2,000,000 并解锁；酒馆助手这个优化项的替代',
        note: '对应 maximize_preset_context_length。它只把上下文滑条 / 预设值改为 2,000,000，不会凭空发送这么多 token；'
            + '实际能发多少仍由模型和预设决定。注意这是酒馆助手一直打开的行为；关掉本项不会再覆盖当前值。',
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetMaxContext')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetMaxContext', enabled),
    },
    {
        id: 'presetLorebookRecommended',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：世界书推荐全局设置',
        benefit: '世界书扫描深度 2 / 预算 100% / 角色优先 / 递归开，对应酒馆助手的推荐值',
        note: '对应 force_recommended_worldbook_global_settings。会把世界书全局设置写成：深度 2、预算 100%、'
            + 'min_activations 0、深度上限 0、递归步数 0、character_first、include_names / case_sensitive / '
            + 'match_whole_words / use_group_scoring / overflow_alert 关、recursive 开。'
            + '不选书、不动条目。关掉只停止以后覆盖，不会回滚已经写入的值。',
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetLorebookRecommended')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetLorebookRecommended', enabled),
    },
    {
        id: 'presetDisableIncompatible',
        backend: false,
        directToggle: true,
        page: 'display',
        title: '预设：禁用不兼容选项',
        benefit: '关掉酒馆助手的预设功能不兼容的自动修复 / 裁剪等选项；酒馆助手一直开着这几项',
        note: '对应 disable_incompatible_option：auto_fix_generated_markdown、trim_sentences、forbid_external_media、'
            + 'encode_tags 设为关，allow_name1_display、allow_name2_display 设为开。'
            + '只改这 6 个用户设置，不碰 API / 提示词。关掉只停止以后覆盖，不会回滚。',
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetDisableIncompatible')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetDisableIncompatible', enabled),
    },
];
