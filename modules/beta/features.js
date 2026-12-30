/** 「测试中」的功能清单。新增一个后端功能：只需在这里加一条。 */
import { AvatarOptimize } from '../AvatarOptimize.js';
import { Backend } from '../Backend.js';
import { FeatureHost } from '../FeatureHost.js';
import { bindDiagnosticsButton } from '../ResumeDiag.js';
import { stageDisplayEnabled, setStageDisplayEnabled } from '../ResumeStage.js';
import { isLocalPage } from '../shared/net.js';
import { requestHeaders } from '../shared/request-headers.js';
import { t } from '../shared/messages.js';
import { SaveGzip } from '../SaveGzip.js';
import { SettingsPersist } from '../SettingsPersist.js';
import {
    renderPatchesPanel, bindPatchesPanel,
    renderPatchRows,
    renderLogoPanel, bindLogoPanel,
    renderDedupePanel, bindDedupePanel,
    renderTavernUpdatePanel, bindTavernUpdatePanel,
    renderExtPanel, bindExtPanel,
} from './panels.js';

/** 归属于「后台生成恢复」的配套补丁：从「启动加速」总开关里拆出来，收进恢复面板下方。 */
const RECOVERY_PATCH_IDS = ['chat-append-client', 'chat-append-server'];

function resumeGenEnabled() {
    try { return localStorage.getItem('stmd.genproxy.enabled') !== '0'; } catch { return true; }
}

/** 恢复面板里始终渲染的诊断导出区（不放进默认收起的 details，补丁还没加载时也要有）。 */
function resumeGenDiagHtml() {
    return `<div class="stmd-beta-actions" style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 8px;">
                                <button type="button" id="stmd_resume_export_diag">${t('resumeGen.exportDiag')}</button>
                                <span class="stmd-beta-line" style="margin: 0;">${t('resumeGen.exportDiagNote')}</span>
                            </div>`;
}

function renderResumeGenPanel(feature, module) {
    const perf = BETA_FEATURES.find((item) => item.id === 'perfPatches');
    const body = perf ? (module.stateOf(perf.id).body || {}) : {};
    const patches = (body.patches || []).filter((item) => RECOVERY_PATCH_IDS.includes(item.id));
    const diag = resumeGenDiagHtml();
    // 子开关放在恢复面板顶部（诊断导出区上方）：只控制输入框上方阶段行是否显示，不影响恢复本身。
    const stageToggle = `<label class="checkbox_label stmd-resume-stage-toggle"><input type="checkbox" id="stmd_resume_stage_enabled"${stageDisplayEnabled() ? ' checked' : ''}><span>${t('resumeGen.stageToggle')}</span></label>`;
    if (!patches.length) return `${stageToggle}<div class="stmd-beta-line">${t('perfLog.recover.patchesLoading')}</div>${diag}`;
    return `${stageToggle}<div class="stmd-beta-line">${t('perfLog.recover.patchesNote')}</div>
                            <details class="stmd-patch-details">
                                <summary>${t('perfLog.recover.patchesTitle', { count: patches.length })}</summary>
                                ${renderPatchRows(patches, { runtime: body.runtime === true })}
                                <div class="stmd-beta-line" id="stmd_recover_patch_line"></div>
                            </details>${diag}`;
}

function bindResumeGenPanel(feature, module, panel) {
    const perf = BETA_FEATURES.find((item) => item.id === 'perfPatches');
    if (perf) bindPatchesPanel(perf, module, panel);
    const stageInput = panel?.querySelector?.('#stmd_resume_stage_enabled')
        || (typeof document !== 'undefined' ? document.getElementById?.('stmd_resume_stage_enabled') : null);
    if (stageInput && typeof stageInput.addEventListener === 'function') {
        try {
            if (stageInput.dataset?.stmdStageBound !== '1') {
                if (stageInput.dataset) stageInput.dataset.stmdStageBound = '1';
                stageInput.addEventListener('change', () => {
                    // 关闭时 setStageDisplayEnabled 会立即收起阶段行并停掉捕获确认轮询。
                    setStageDisplayEnabled(Boolean(stageInput.checked));
                });
            }
        } catch { /* ignore */ }
    }
    const diagButton = panel?.querySelector?.('#stmd_resume_export_diag')
        || (typeof document !== 'undefined' ? document.getElementById?.('stmd_resume_export_diag') : null);
    if (diagButton) bindDiagnosticsButton(diagButton);
}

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
    get label() { return t('betaFeatures.actions.onRematerialize'); },
    // unpark 会清掉封存标记并把辅助服务起回来；rematerialize 顺手把补丁重新写回源码
    path: '/api/plugins/tavern-tools/patches/unpark',
    method: 'POST',
    body: { rematerialize: true },
    refresh: true,
    get confirm() { return t('betaFeatures.actions.onConfirm'); },
};

const PATCH_MODE_OFF = {
    get label() { return t('betaFeatures.actions.offRevertMaterialize'); },
    // 只还原源码：不再封存后端、不改「这台机器装了…」的前端勾选、不停辅助服务。
    // 「封存 / 不响应」由「这台机器装了…」或升级前自动撤离负责，两套逻辑分开。
    path: '/api/plugins/tavern-tools/patches/mode',
    method: 'POST',
    body: { mode: 'off' },
    refresh: true,
    get confirm() { return t('betaFeatures.actions.offConfirm'); },
};

export const BETA_FEATURES = [
    {
        // 源码补丁（iOS 修复 / 性能补丁）的总闸，固定在顶部：升级/更新前会自动撤离。
        id: 'patchMode',
        backend: true,
        page: 'pinned',
        get title() { return t('betaFeatures.patchMode.title'); },
        get warning() { return t('betaFeatures.patchMode.warning'); },
        get note() { return t('betaFeatures.patchMode.note'); },
        probePath: '/api/plugins/tavern-tools/patches/mode',
        syncToggleFromBackend: true,
        actions: [PATCH_MODE_OFF, PATCH_MODE_ON],
        // 顶部那个勾选框本身就是总闸：勾上 = 物化全部，取消 = 全部还原
        toggleAction: (enabled) => (enabled ? PATCH_MODE_ON : PATCH_MODE_OFF),
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const summary = body.summary || {};
            if (summary.unmanaged) {
                return { state: 'bad', detail: t('betaFeatures.patchMode.unmanaged', { count: summary.unmanaged }), body };
            }
            if (summary.modified) {
                return { state: 'bad', detail: t('betaFeatures.patchMode.modified', { count: summary.modified }), body };
            }
            if (body.mode === 'materialized') {
                return {
                    state: 'ready',
                    label: t('betaFeatures.state.materialized'),
                    detail: t('betaFeatures.patchMode.materializedDetail', { count: summary.patched || 0, version: body.stVersion || '?' }),
                    body,
                };
            }
            return { state: 'ready', label: t('betaFeatures.state.restored'), tone: 'off', detail: t('betaFeatures.patchMode.restoredDetail', { version: body.stVersion || '?' }), body };
        },
        formatResult: (body) => {
            if (body && body.parked) {
                const count = (body.restored || []).length;
                return t(body.restartSupported === false ? 'betaFeatures.patchMode.parkedManual' : 'betaFeatures.patchMode.parkedAuto', { count });
            }
            if (!body) return '';
            if (body.ok === false) {
                if (body.reason === 'version-gate') return t('betaFeatures.patchMode.versionGate', { list: (body.unsupported || []).join(t('betaFeatures.sep.list')) });
                if (body.reason === 'requires-disabled') return t('betaFeatures.patchMode.requiresDisabled', { list: (body.blocked || []).map((item) => item.id).join(t('betaFeatures.sep.list')) });
                if (body.reason === 'st-version-unknown') return t('betaFeatures.patchMode.noVersion');
                if (body.reason === 'unmanaged-files') return t('betaFeatures.patchMode.unmanagedFiles', { count: (body.unmanaged || []).length });
                const first = (body.errors || [])[0];
                const reason = first?.reason || body.reason || t('betaFeatures.unknownReason');
                return first?.target
                    ? t('betaFeatures.patchMode.noChangeWithTarget', { reason, target: first.target })
                    : t('betaFeatures.patchMode.noChange', { reason });
            }
            const list = (body.mode === 'off' ? body.restored : (body.changed || body.rematerialized?.changed)) || [];
            const verb = t(body.mode === 'off' ? 'betaFeatures.state.restored' : 'betaFeatures.state.materialized');
            const names = list.slice(0, 2).join(t('betaFeatures.sep.list'));
            if (!names) return t('betaFeatures.patchMode.resultPlain', { verb, count: list.length });
            return t('betaFeatures.patchMode.resultNamed', {
                verb,
                count: list.length,
                names,
                more: list.length > 2 ? t('betaFeatures.listMore') : '',
            });
        },
        needsBackend: 'tavern-tools',
    },
    {
        id: 'dedupe',
        backend: true,
        capability: 'dedupe',
        page: 'memory',
        memoryGroup: 'storage',
        get title() { return t('betaFeatures.dedupe.title'); },
        get note() { return t('betaFeatures.dedupe.note'); },
        probePath: '/api/plugins/tavern-tools/maintenance/status',
        minVersion: '',
        interpret: (body) => (body && typeof body.cards === 'number'
            ? {
                state: 'ready',
                detail: t('betaFeatures.dedupe.stats', {
                    cards: body.cards,
                    mb: Number(body.totalMB ?? 0).toFixed(1),
                    auto: body.auto ? t('betaFeatures.on') : t('betaFeatures.off'),
                }),
                body,
            }
            : { state: 'bad' }),
        formatResult: (body) => {
            const report = body?.report;
            if (!report) return '';
            if (report.mode === 'classify') {
                const names = (report.differentCards || []).slice(0, 3).map((item) => item.name).join(t('betaFeatures.sep.list'));
                return t(names ? 'betaFeatures.dedupe.classify' : 'betaFeatures.dedupe.classifyNoSkipped', {
                    identical: report.identical ?? 0,
                    different: report.different ?? 0,
                    single: report.single ?? 0,
                    names: names || '',
                });
            }
            const skipped = report.skippedDifferentCount ?? 0;
            return t(report.mode === 'dry-run' ? 'betaFeatures.dedupe.dryRun' : 'betaFeatures.dedupe.done', {
                count: report.deduped ?? 0,
                skipped,
                saved: report.savedMB ?? 0,
            });
        },
        renderPanel: (feature, module) => renderDedupePanel(feature, module),
        bindPanel: (feature, module, panel) => bindDedupePanel(feature, module, panel),
    },
    {
        id: 'avatar',
        backend: true,
        capability: 'avatar',
        page: 'memory',
        memoryGroup: 'image',
        get title() { return t('betaFeatures.avatar.title'); },
        get note() { return t('betaFeatures.avatar.note'); },
        probePath: '/api/plugins/tavern-tools/status',
        interpret: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info) return { state: 'bad' };
            const backendVersion = Backend.version();
            if (backendVersion && !Backend.available('0.8.70')) {
                return { state: 'old', detail: t('betaFeatures.avatar.backendOld', { version: backendVersion }) };
            }
            if (!info.available) return { state: 'missing' };
            if (!info.linked) return { state: 'bad', detail: t('betaFeatures.avatar.linkMissing') };
            if (!info.displayCount) return { state: 'ready', detail: t('betaFeatures.avatar.noDerived', { cards: info.cardCount }) };
            return {
                state: 'ready',
                detail: t('betaFeatures.avatar.stats', {
                    display: info.displayCount,
                    cards: info.cardCount,
                    displayMB: info.displayMB,
                    bigMB: info.bigMB,
                }),
            };
        },
        formatResult: (body) => {
            if (typeof body?.synced === 'boolean') {
                const tail = body.output
                    ? t('betaFeatures.avatar.outputTail', { lines: String(body.output).split('\n').slice(-2).join(t('betaFeatures.sep.semicolon')) })
                    : '';
                return body.synced
                    ? t('betaFeatures.avatar.checkPassed')
                    : t('betaFeatures.avatar.checkStale', { tail });
            }
            if (body && typeof body.ok === 'boolean' && typeof body.output === 'string') {
                const tail = body.output
                    ? t('betaFeatures.avatar.outputTail', { lines: String(body.output).split('\n').slice(-2).join(t('betaFeatures.sep.semicolon')) })
                    : '';
                return body.ok
                    ? t('betaFeatures.avatar.rebuildDone', { tail })
                    : t('betaFeatures.avatar.rebuildFailed', { tail });
            }
            const info = body?.capabilities?.avatar;
            if (!info) return '';
            const total = (info.displayMB || 0) + (info.bigMB || 0);
            return t('betaFeatures.avatar.summary', {
                displayMB: info.displayMB ?? 0,
                bigMB: info.bigMB ?? 0,
                total: total.toFixed(1),
            });
        },
        effect: (body) => {
            const info = body?.capabilities?.avatar;
            if (!info?.cardCount || !info.displayCount) return '';
            const perCard = info.cardsMB / info.cardCount;
            const perDisplay = info.displayMB / info.displayCount;
            const firstScreen = Math.max(1, Math.min(24, info.displayCount));
            const saved = Math.max(0, (perCard - perDisplay) * firstScreen);
            return t('betaFeatures.avatar.effect', {
                perCard: perCard.toFixed(2),
                perDisplay: perDisplay.toFixed(2),
                first: firstScreen,
                saved: saved.toFixed(1),
            });
        },
        actions: [
            { get label() { return t('betaFeatures.action.refreshStatus'); }, path: '/api/plugins/tavern-tools/status', method: 'GET', refresh: true },
            { get label() { return t('betaFeatures.action.check'); }, path: '/api/plugins/tavern-tools/avatar/check', method: 'GET', refresh: true },
            { get label() { return t('betaFeatures.action.rebuildDerived'); }, path: '/api/plugins/tavern-tools/avatar/rebuild', method: 'POST', body: {}, refresh: true },
        ],
    },
    {
        // 用户（人设）头像优化：原来挂在性能页的卡顿面板里，和「角色卡头像优化」是一类，搬到这里。
        id: 'avatarOptimize',
        backend: true,
        capability: 'personaAvatar',
        directToggle: true,
        page: 'memory',
        memoryGroup: 'image',
        get title() { return t('betaFeatures.avatarOptimize.title'); },
        get benefit() { return t('betaFeatures.avatarOptimize.benefit'); },
        get note() { return t('betaFeatures.avatarOptimize.note'); },
        probePath: '/api/plugins/tavern-tools/status',
        interpret: (body) => {
            if (!body || body.ok === false) return { state: 'bad' };
            if (!Backend.available('0.8.11')) {
                return { state: 'unavailable', detail: t('betaFeatures.avatarOptimize.oldBackend') };
            }
            // 后端扫 avatars/ 目录给的真实数字：几张、原图多大、缩图后大约多大
            const info = body.capabilities?.personaAvatar;
            const count = Number(info?.count || 0);
            const mb = Number(info?.mb || 0);
            const estMB = count ? Math.max(0.1, (count * 32) / 1024) : 0;
            const stats = count > 0
                ? t('betaFeatures.avatarOptimize.stats', { count, mb: mb.toFixed(1), est: estMB.toFixed(1) })
                : (info?.available ? t('betaFeatures.avatarOptimize.noUploads') : '');
            return {
                state: 'ready',
                detail: stats || t('betaFeatures.avatarOptimize.fallbackDetail'),
                effect: stats ? t('betaFeatures.avatarOptimize.effect', { stats }) : '',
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
        memoryGroup: 'image',
        get title() { return t('betaFeatures.bgShrink.title'); },
        get note() { return t('betaFeatures.bgShrink.note'); },
        probePath: '/api/plugins/tavern-tools/bg-shrink/status',
        interpret: (body) => (body && body.ok === true
            ? { state: 'ready', detail: t('betaFeatures.bgShrink.stats', { over: body.overLimit ?? '?', total: body.total ?? '?', mb: body.totalMB ?? '?' }) }
            : { state: 'bad' }),
        formatResult: (body) => {
            if (!body || body.count === undefined) return '';
            const rows = (body.rows || []).slice(0, 3).map((row) => `${row.name} ${row.beforeMB}→${row.afterMB ?? '?'}MB`).join(t('betaFeatures.sep.semicolon'));
            return t(rows ? 'betaFeatures.bgShrink.estimateRows' : 'betaFeatures.bgShrink.estimate', {
                count: body.count,
                before: body.beforeMB,
                after: body.afterMB,
                save: body.saveMB,
                rows: rows || '',
            });
        },
        effect: (body) => {
            if (!body || body.ok !== true || !body.total) return '';
            const avg = (body.totalMB || 0) / body.total;
            if (body.overLimit > 0) {
                return t('betaFeatures.bgShrink.overEffect', { avg: avg.toFixed(2), over: body.overLimit });
            }
            return t('betaFeatures.bgShrink.okEffect', { total: body.total, avg: avg.toFixed(2) });
        },
        actions: [
            { get label() { return t('betaFeatures.action.refreshStatus'); }, path: '/api/plugins/tavern-tools/bg-shrink/status', method: 'GET', refresh: true },
            { get label() { return t('betaFeatures.action.estimateSavings'); }, path: '/api/plugins/tavern-tools/bg-shrink/estimate', method: 'GET', refresh: false },
            { get label() { return t('betaFeatures.action.previewCompress'); }, path: '/api/plugins/tavern-tools/bg-shrink/run', method: 'POST', body: { dryRun: true }, refresh: true },
            { get label() { return t('betaFeatures.action.compressNow'); }, path: '/api/plugins/tavern-tools/bg-shrink/run', method: 'POST', body: { dryRun: false }, refresh: true },
        ],
        needsBackend: 'tavern-tools',
    },
    {
        id: 'backupPrune',
        backend: true,
        capability: 'backupPrune',
        page: 'memory',
        memoryGroup: 'storage',
        get title() { return t('betaFeatures.backupPrune.title'); },
        get note() { return t('betaFeatures.backupPrune.note'); },
        probePath: '/api/plugins/tavern-tools/backups/status',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const total = body.totalBackups ?? 0;
            const del = body.wouldDelete ?? 0;
            const mb = body.savedMB ?? 0;
            return { state: 'ready', detail: t('betaFeatures.backupPrune.stats', { total, del, mb }) };
        },
        actions: [
            { get label() { return t('betaFeatures.action.refreshStatus'); }, path: '/api/plugins/tavern-tools/backups/status', method: 'GET', refresh: true },
            { get label() { return t('betaFeatures.action.previewDelete'); }, path: '/api/plugins/tavern-tools/backups/prune', method: 'POST', body: { dryRun: true }, refresh: true },
            { get label() { return t('betaFeatures.action.cleanNow'); }, path: '/api/plugins/tavern-tools/backups/prune', method: 'POST', body: { dryRun: false }, refresh: true },
        ],
        formatResult: (body) => {
            if (!body || body.dryRun !== true) return '';
            const count = body.wouldDelete ?? 0;
            const mb = body.savedMB ?? 0;
            const head = t('beta.previewDelete', { count, mb });
            const files = Array.isArray(body.wouldDeleteFiles) ? body.wouldDeleteFiles : [];
            if (!count || !files.length) return head;
            const nameByAvatar = new Map();
            try {
                for (const character of window.SillyTavern?.getContext?.().characters || []) {
                    const avatar = String(character?.avatar || '').replace(/\.png$/i, '');
                    if (avatar && character?.name) nameByAvatar.set(avatar, String(character.name));
                }
            } catch { /* 拿不到角色列表就退回头像名 */ }
            const max = 60;
            const lines = files.slice(0, max).map((file) => {
                const avatar = String(file.avatar || '');
                const character = nameByAvatar.get(avatar) || avatar
                    || t('betaFeatures.backupPrune.unknownCharacter');
                return t('betaFeatures.backupPrune.previewLine', {
                    character,
                    name: file.name,
                    messages: file.messages,
                    mb: (Number(file.size) / 1024 / 1024).toFixed(2),
                });
            });
            if (files.length > max) lines.push(t('betaFeatures.backupPrune.previewMore', { count: files.length - max }));
            return [head, ...lines].join('\n');
        },
        needsBackend: 'tavern-tools',
    },
    {
        id: 'extClean',
        backend: true,
        capability: 'extClean',
        page: 'memory',
        memoryGroup: 'storage',
        get title() { return t('betaFeatures.extClean.title'); },
        get note() { return t('betaFeatures.extClean.note'); },
        probePath: '/api/plugins/tavern-tools/extensions',
        interpret: (body) => (body && body.ok === true
            ? { state: 'ready', detail: t('betaFeatures.extClean.extensions', { count: (body.extensions || []).length }), body }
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
        get title() { return t('betaFeatures.selfUpdate.title'); },
        get note() { return t('betaFeatures.selfUpdate.note'); },
        probePath: '/api/plugins/tavern-tools/update/check',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            if (body.needsBootstrap) return { state: 'ready', detail: t('betaFeatures.selfUpdate.noRepo') };
            const fronts = Array.isArray(body.frontends) ? body.frontends : [];
            const parts = [];
            if (body.needsUpdate) {
                parts.push(t('betaFeatures.selfUpdate.backendVersion', {
                    from: body.local || '?',
                    to: body.remoteVersion || body.repoVersion || body.originHead || '?',
                }));
            }
            for (const front of fronts) {
                if (front?.needsUpdate) {
                    parts.push(t('betaFeatures.selfUpdate.frontendVersion', {
                        from: front.localVersion || '?',
                        to: front.remoteVersion || '?',
                    }));
                }
            }
            if (parts.length) return { state: 'ready', detail: parts.join(t('betaFeatures.sep.semicolon')) };
            return { state: 'ready', detail: t('betaFeatures.selfUpdate.upToDate', { version: body.local || '?' }) };
        },
        actions: [
            { get label() { return t('betaFeatures.action.checkUpdates'); }, path: '/api/plugins/tavern-tools/update/check', method: 'GET', refresh: true },
            {
                get label() { return t('betaFeatures.action.updateNow'); },
                path: '/api/plugins/tavern-tools/update',
                method: 'POST',
                body: { dryRun: false, restart: true },
                // 后端更新要 git pull + 运行安装脚本，旧版跨很多提交时很容易超过默认 12 秒探测超时。
                timeoutMs: 300000,
                refresh: true,
                reconcilePatchesAfterRestart: true,
                get confirm() { return t('betaFeatures.selfUpdate.confirm'); },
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
        get title() { return t('betaFeatures.tavernUpdate.title'); },
        get warning() { return t('betaFeatures.tavernUpdate.warning'); },
        get note() { return t('betaFeatures.tavernUpdate.note'); },
        probePath: '/api/plugins/tavern-tools/update/tavern',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const current = body.current || {};
            const where = current.detached
                ? t('betaFeatures.tavernUpdate.tagWhere', { tag: current.tag || '?' })
                : t('betaFeatures.tavernUpdate.branchWhere', { branch: current.branch || '?' });
            const latest = body.latest || '';
            const newer = latest && current.version && latest !== current.version;
            const last = body.lastUpgrade;
            const latestLabel = body.tagsPending
                ? t('betaFeatures.tavernUpdate.checking')
                : (latest || (body.tagsError ? t('betaFeatures.tavernUpdate.notFound') : t('betaFeatures.unknown')))
                    + (body.tagsRefreshing ? t('betaFeatures.tavernUpdate.refreshing') : '');
            return {
                state: 'ready',
                detail: t('betaFeatures.tavernUpdate.detail', {
                    version: current.version || '?',
                    where,
                    commit: current.commit || '?',
                    latest: latestLabel,
                    update: newer ? t('betaFeatures.tavernUpdate.updateAvailable') : '',
                    last: last ? t('betaFeatures.tavernUpdate.lastUpgrade', { kind: last.kind, ref: last.ref }) : '',
                }),
                body,
            };
        },
        actions: [
            { get label() { return t('betaFeatures.action.checkVersion'); }, path: '/api/plugins/tavern-tools/update/tavern', method: 'GET', refresh: true },
            {
                get label() { return t('betaFeatures.action.upgradeStable'); },
                path: '/api/plugins/tavern-tools/update/tavern',
                method: 'POST',
                body: { kind: 'tag', ref: 'latest' },
                timeoutMs: 300000,
                refresh: true,
                get confirm() { return t('betaFeatures.tavernUpdate.confirmStable'); },
            },
            {
                get label() { return t('betaFeatures.action.trackRelease'); },
                path: '/api/plugins/tavern-tools/update/tavern',
                method: 'POST',
                body: { kind: 'branch', ref: 'release' },
                timeoutMs: 300000,
                refresh: true,
                get confirm() { return t('betaFeatures.tavernUpdate.confirmRelease'); },
            },
        ],
        formatResult: (body) => {
            if (!body) return '';
            if (body.ok === false) return t('betaFeatures.tavernUpdate.notDone', { reason: body.reason || t('betaFeatures.unknownReason') });
            if (body.busy) return t('betaFeatures.tavernUpdate.busy');
            if (body.tagsPending) return t('betaFeatures.tavernUpdate.tagsPending');
            if (body.tagsError) return t('betaFeatures.tavernUpdate.tagsError', { error: body.tagsError });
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
        page: 'display',
        get title() { return t('betaFeatures.iosPatches.title'); },
        get note() { return t('betaFeatures.iosPatches.note'); },
        probePath: '/api/plugins/tavern-tools/patches?group=ios',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const fixed = list.filter((item) => item.status === 'applied' || item.status === 'official-fixed').length;
            const official = list.filter((item) => item.status === 'official-fixed').length;
            const unsupported = list.filter((item) => item.status === 'unsupported').length;
            const compatible = list.length - unsupported;
            if (list.length && unsupported === list.length) {
                return {
                    state: 'ready',
                    detail: t('betaFeatures.patches.unsupportedAll', {
                        count: unsupported,
                        version: body.stVersion ? ` ${body.stVersion}` : '',
                    }),
                    body,
                };
            }
            return {
                state: 'ready',
                detail: t('betaFeatures.iosPatches.detail', {
                    fixed,
                    compatible,
                    official: official ? t('betaFeatures.patches.officialFixed', { count: official }) : '',
                    unsupported: unsupported ? t('betaFeatures.patches.unsupportedSuffix', { count: unsupported }) : '',
                }),
                body,
            };
        },
        renderPanel: (feature, module) => renderPatchesPanel(feature, module),
        bindPanel: (feature, module, panel) => bindPatchesPanel(feature, module, panel),
        needsBackend: 'tavern-tools',
    },
    {
        // 主打功能：后台生成恢复（服务端代理 / 缓存 / 续流）+ 它的两个聊天保存增量补丁。
        // 放在性能页最上面；开关状态仍在 localStorage（ResumeGen 用同一个键）。
        id: 'resumeGen',
        backend: true,
        capability: 'generation',
        page: 'perf',
        alwaysMount: true,
        get title() { return t('perfLog.recover.title'); },
        get note() { return t('perfLog.recover.desc'); },
        probePath: '/api/plugins/tavern-tools/health',
        interpret: () => {
            if (!Backend.available('0.8.131')) {
                return {
                    state: 'unavailable',
                    detail: t('betaFeatures.resumeGen.oldBackend', { version: Backend.version() || t('betaFeatures.unknown') }),
                };
            }
            if (!Backend.cap('generation')) return { state: 'unavailable', detail: t('betaFeatures.resumeGen.noCap') };
            return {
                state: 'ready',
                detail: resumeGenEnabled() ? t('perfLog.note.recoverOn') : t('perfLog.note.recoverOff'),
            };
        },
        isEnabled: resumeGenEnabled,
        onToggle: (on) => {
            try { localStorage.setItem('stmd.genproxy.enabled', on ? '1' : '0'); } catch { /* ignore */ }
            void FeatureHost.applyFeatures();
        },
        renderPanel: (feature, module) => renderResumeGenPanel(feature, module),
        bindPanel: (feature, module, panel) => bindResumeGenPanel(feature, module, panel),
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
        excludePatches: RECOVERY_PATCH_IDS,
        get title() { return t('betaFeatures.perfPatches.title'); },
        get note() { return t('betaFeatures.perfPatches.note'); },
        probePath: '/api/plugins/tavern-tools/patches?group=perf',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = (body.patches || []).filter((item) => !RECOVERY_PATCH_IDS.includes(item.id));
            const applied = list.filter((item) => item.status === 'applied').length;
            const unsupported = list.filter((item) => item.status === 'unsupported').length;
            const compatible = list.length - unsupported;
            if (list.length && unsupported === list.length) {
                return {
                    state: 'ready',
                    detail: t('betaFeatures.patches.unsupportedAll', {
                        count: unsupported,
                        version: body.stVersion ? ` ${body.stVersion}` : '',
                    }),
                    body,
                };
            }
            return {
                state: 'ready',
                detail: t('betaFeatures.perfPatches.detail', {
                    applied,
                    compatible,
                    unsupported: unsupported ? t('betaFeatures.patches.unsupportedSuffix', { count: unsupported }) : '',
                }),
                body,
            };
        },
        // 行上的开关就是这一组的总开/总关：调到后端 /patches/group，面板里不再放第二个总开关
        toggleAction: (enabled) => ({
            label: enabled ? t('betaFeatures.perfPatches.toggleOn') : t('betaFeatures.perfPatches.toggleOff'),
            path: '/api/plugins/tavern-tools/patches/group',
            method: 'POST',
            body: { group: 'perf', enabled, exclude: RECOVERY_PATCH_IDS },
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
        get title() { return t('betaFeatures.saveGzip.title'); },
        get note() { return t('betaFeatures.saveGzip.note'); },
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
            if (body?.local) return { state: 'unavailable', detail: t('betaFeatures.saveGzip.local') };
            if (body?.noCompression) return { state: 'unavailable', detail: t('betaFeatures.saveGzip.noCompression') };
            if (body && body.ok !== false) {
                return { state: 'ready', detail: SaveGzip.enabled() ? t('betaFeatures.saveGzip.onDetail') : t('betaFeatures.saveGzip.offDetail') };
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
        get title() { return t('betaFeatures.settingsPersist.title'); },
        get note() { return t('betaFeatures.settingsPersist.note'); },
        probePath: '/api/plugins/tavern-tools/settings/hash',
        isEnabled: () => SettingsPersist.enabled(),
        onToggle: (on) => SettingsPersist.setEnabled(on),
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            if (!Backend.available('0.8.14')) {
                const current = Backend.version() || t('betaFeatures.unknown');
                return { state: 'unavailable', detail: t('betaFeatures.settingsPersist.oldBackend', { version: current }) };
            }
            if (!Backend.cap('settingsCache')) {
                return { state: 'unavailable', detail: t('betaFeatures.settingsPersist.noCap') };
            }
            if (!SettingsPersist.isSupported()) {
                // 把实际原因写出来：浏览器不支持 SW，还是这个地址不被认为是安全上下文
                const origin = globalThis.location?.origin || t('betaFeatures.unknownAddress');
                const reasons = [];
                const noSW = !globalThis.navigator?.serviceWorker;
                if (!globalThis.isSecureContext) reasons.push(t('betaFeatures.reason.notSecure', { origin }));
                if (noSW) reasons.push(t('betaFeatures.reason.browserNoSW'));
                return {
                    state: 'unavailable',
                    // 这不是后端挂了：iOS App 的 WKWebView 默认不提供 navigator.serviceWorker。
                    // 用一个不同的 chip 文案，别再和「真的后端不可用」混在一起。
                    label: noSW ? t('betaFeatures.notSupported') : t('betaFeatures.httpsRequired'),
                    detail: t('betaFeatures.settingsPersist.notBackend', {
                        reasons: reasons.join(t('betaFeatures.sep.semicolon')) || t('betaFeatures.reason.notMet'),
                    }),
                };
            }
            return { state: 'ready', detail: SettingsPersist.enabled() ? t('betaFeatures.settingsPersist.onDetail') : t('betaFeatures.settingsPersist.offDetail') };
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
        displayGroup: 'Logo',
        alwaysMount: true,
        syncToggleFromBackend: true,
        toggleFromBody: (body) => {
            const list = body?.patches || [];
            return list.length > 0 && list.every((item) => item.status === 'applied');
        },
        get title() { return t('betaFeatures.logoPatches.title'); },
        get note() { return t('betaFeatures.logoPatches.note'); },
        probePath: '/api/plugins/tavern-tools/patches?group=logo',
        interpret: (body) => {
            if (!body || body.ok !== true) return { state: 'bad' };
            const list = body.patches || [];
            const applied = list.filter((item) => item.status === 'applied').length;
            const custom = body.customLogo?.custom === true;
            if (list.length && applied === list.length) {
                return {
                    state: 'ready',
                    detail: t(custom ? 'betaFeatures.logoPatches.replacedCustom' : 'betaFeatures.logoPatches.replacedOfficial', {
                        applied,
                        total: list.length,
                    }),
                    body,
                };
            }
            return {
                state: 'ready',
                detail: t(custom ? 'betaFeatures.logoPatches.closedSaved' : 'betaFeatures.logoPatches.closedNotUploaded'),
                body,
            };
        },
        toggleAction: (enabled) => ({
            label: enabled ? t('betaFeatures.logoPatches.toggleOn') : t('betaFeatures.logoPatches.toggleOff'),
            path: '/api/plugins/tavern-tools/patches/group',
            method: 'POST',
            body: { group: 'logo', enabled },
            refresh: true,
            confirm: enabled
                ? t('betaFeatures.logoPatches.enableConfirm')
                : t('betaFeatures.logoPatches.disableConfirm'),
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
        get title() { return t('betaFeatures.wiQuickPick.title'); },
        get benefit() { return t('betaFeatures.wiQuickPick.benefit'); },
        get note() { return t('betaFeatures.wiQuickPick.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoUI?.isEnabled('wiQuickPick')),
        onToggle: (enabled) => globalThis.__stmdWorldInfoUI?.setEnabled('wiQuickPick', enabled),
    },
    {
        id: 'wiCompact',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiCompact.title'); },
        get benefit() { return t('betaFeatures.wiCompact.benefit'); },
        get note() { return t('betaFeatures.wiCompact.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoUI?.isEnabled('wiCompact')),
        onToggle: (enabled) => globalThis.__stmdWorldInfoUI?.setEnabled('wiCompact', enabled),
    },
    {
        id: 'wiDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiDrag.title'); },
        get benefit() { return t('betaFeatures.wiDrag.benefit'); },
        get note() { return t('betaFeatures.wiDrag.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoDrag?.setEnabled(enabled),
    },
    {
        id: 'wiToolbar',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiToolbar.title'); },
        get benefit() { return t('betaFeatures.wiToolbar.benefit'); },
        get note() { return t('betaFeatures.wiToolbar.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoToolbar?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoToolbar?.setEnabled(enabled),
    },
    {
        id: 'wiGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiGroups.title'); },
        get benefit() { return t('betaFeatures.wiGroups.benefit'); },
        get note() { return t('betaFeatures.wiGroups.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoGroups?.setEnabled(enabled),
    },
    {
        id: 'wiFolders',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiFolders.title'); },
        get benefit() { return t('betaFeatures.wiFolders.benefit'); },
        get note() { return t('betaFeatures.wiFolders.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoFolders?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoFolders?.setEnabled(enabled),
    },
    {
        id: 'wiFold',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiFold.title'); },
        get benefit() { return t('betaFeatures.wiFold.benefit'); },
        get note() { return t('betaFeatures.wiFold.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoFold?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoFold?.setEnabled(enabled),
    },
    {
        id: 'wiMobileFit',
        backend: false,
        directToggle: true,
        page: 'display',
        inFold: 'iosPatches',
        get title() { return t('betaFeatures.wiMobileFit.title'); },
        get note() { return t('betaFeatures.wiMobileFit.note'); },
        enabledStateLabel: (enabled) => enabled ? t('betaFeatures.enabled') : t('betaFeatures.disabled'),
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoMobileFit?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoMobileFit?.setEnabled(enabled),
    },
    {
        id: 'wiBatchSave',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.wiBatchSave.title'); },
        get benefit() { return t('betaFeatures.wiBatchSave.benefit'); },
        get note() { return t('betaFeatures.wiBatchSave.note'); },
        isEnabled: () => Boolean(globalThis.__stmdWorldInfoBatch?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdWorldInfoBatch?.setEnabled(enabled),
    },
    {
        id: 'presetGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetGroups.title'); },
        get benefit() { return t('betaFeatures.presetGroups.benefit'); },
        get note() { return t('betaFeatures.presetGroups.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetGroups?.setEnabled(enabled),
    },
    {
        id: 'presetCollapse',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetCollapse.title'); },
        get benefit() { return t('betaFeatures.presetCollapse.benefit'); },
        get note() { return t('betaFeatures.presetCollapse.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetCollapse?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetCollapse?.setEnabled(enabled),
    },
    {
        id: 'presetDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetDrag.title'); },
        get benefit() { return t('betaFeatures.presetDrag.benefit'); },
        get note() { return t('betaFeatures.presetDrag.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdPresetDrag?.setEnabled(enabled),
    },
    {
        id: 'presetSaveWithEntry',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetSaveWithEntry.title'); },
        get benefit() { return t('betaFeatures.presetSaveWithEntry.benefit'); },
        get note() { return t('betaFeatures.presetSaveWithEntry.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetSaveWithEntry')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetSaveWithEntry', enabled),
    },
    {
        id: 'presetLock',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetLock.title'); },
        get benefit() { return t('betaFeatures.presetLock.benefit'); },
        get note() { return t('betaFeatures.presetLock.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetLock')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetLock', enabled),
    },
    {
        id: 'presetRegex',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetRegex.title'); },
        get benefit() { return t('betaFeatures.presetRegex.benefit'); },
        get note() { return t('betaFeatures.presetRegex.note'); },
        isEnabled: () => Boolean(globalThis.__stmdPresetSafety?.isEnabled('presetRegex')),
        onToggle: (enabled) => globalThis.__stmdPresetSafety?.setEnabled('presetRegex', enabled),
    },
    {
        id: 'presetChatSquash',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetChatSquash.title'); },
        get benefit() { return t('betaFeatures.presetChatSquash.benefit'); },
        get note() { return t('betaFeatures.presetChatSquash.note'); },
        isEnabled: () => Boolean(globalThis.__stmdSPresetExtras?.isEnabled('chatSquash')),
        onToggle: (enabled) => globalThis.__stmdSPresetExtras?.setEnabled('chatSquash', enabled),
    },
    {
        id: 'presetMacroNest',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetMacroNest.title'); },
        get benefit() { return t('betaFeatures.presetMacroNest.benefit'); },
        get note() { return t('betaFeatures.presetMacroNest.note'); },
        isEnabled: () => Boolean(globalThis.__stmdSPresetExtras?.isEnabled('macroNest')),
        onToggle: (enabled) => globalThis.__stmdSPresetExtras?.setEnabled('macroNest', enabled),
    },
    {
        id: 'regexDrag',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.regexDrag.title'); },
        get benefit() { return t('betaFeatures.regexDrag.benefit'); },
        get note() { return t('betaFeatures.regexDrag.note'); },
        isEnabled: () => Boolean(globalThis.__stmdRegexDrag?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexDrag?.setEnabled(enabled),
    },
    {
        id: 'regexGroups',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.regexGroups.title'); },
        get benefit() { return t('betaFeatures.regexGroups.benefit'); },
        get note() { return t('betaFeatures.regexGroups.note'); },
        isEnabled: () => Boolean(globalThis.__stmdRegexGroups?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexGroups?.setEnabled(enabled),
    },
    {
        id: 'regexBatch',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.regexBatch.title'); },
        get benefit() { return t('betaFeatures.regexBatch.benefit'); },
        get note() { return t('betaFeatures.regexBatch.note'); },
        isEnabled: () => Boolean(globalThis.__stmdRegexBatch?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexBatch?.setEnabled(enabled),
    },
    {
        id: 'editBatch',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.editBatch.title'); },
        get benefit() { return t('betaFeatures.editBatch.benefit'); },
        get note() { return t('betaFeatures.editBatch.note'); },
        isEnabled: () => Boolean(globalThis.__stmdEditBatch?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdEditBatch?.setEnabled(enabled),
    },
    {
        id: 'batchNotify',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.batchNotify.title'); },
        get benefit() { return t('betaFeatures.batchNotify.benefit'); },
        get note() { return t('betaFeatures.batchNotify.note'); },
        isEnabled: () => Boolean(globalThis.__stmdRegexBatch?.isNotifyEnabled()),
        onToggle: (enabled) => globalThis.__stmdRegexBatch?.setNotifyEnabled(enabled),
    },
    {
        id: 'chatLongRender',
        backend: false,
        directToggle: true,
        page: 'display',
        get displayGroup() { return t('betaFeatures.group.render'); },
        get title() { return t('betaFeatures.chatLongRender.title'); },
        get benefit() { return t('betaFeatures.chatLongRender.benefit'); },
        get note() { return t('betaFeatures.chatLongRender.note'); },
        isEnabled: () => Boolean(globalThis.__stmdLongChat?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdLongChat?.setEnabled(enabled),
    },
    {
        id: 'chatImageUnload',
        backend: false,
        directToggle: true,
        page: 'display',
        get displayGroup() { return t('betaFeatures.group.render'); },
        get title() { return t('betaFeatures.chatImageUnload.title'); },
        get benefit() { return t('betaFeatures.chatImageUnload.benefit'); },
        get note() { return t('betaFeatures.chatImageUnload.note'); },
        isEnabled: () => Boolean(globalThis.__stmdChatImages?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdChatImages?.setEnabled(enabled),
    },
    // ── 从酒馆助手「优化」页迁来的四项：都是纯前端，放「显示优化」而不是后端的性能页 ──
    {
        id: 'chatRenderWindow',
        backend: false,
        directToggle: true,
        page: 'display',
        get displayGroup() { return t('betaFeatures.group.render'); },
        get title() { return t('betaFeatures.chatRenderWindow.title'); },
        get benefit() { return t('betaFeatures.chatRenderWindow.benefit'); },
        get note() { return t('betaFeatures.chatRenderWindow.note'); },
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('chatRenderWindow')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('chatRenderWindow', enabled),
    },
    {
        id: 'presetMaxContext',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetMaxContext.title'); },
        get benefit() { return t('betaFeatures.presetMaxContext.benefit'); },
        get note() { return t('betaFeatures.presetMaxContext.note'); },
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetMaxContext')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetMaxContext', enabled),
    },
    {
        id: 'presetLorebookRecommended',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetLorebookRecommended.title'); },
        get benefit() { return t('betaFeatures.presetLorebookRecommended.benefit'); },
        get note() { return t('betaFeatures.presetLorebookRecommended.note'); },
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetLorebookRecommended')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetLorebookRecommended', enabled),
    },
    {
        id: 'presetDisableIncompatible',
        backend: false,
        directToggle: true,
        page: 'display',
        get title() { return t('betaFeatures.presetDisableIncompatible.title'); },
        get benefit() { return t('betaFeatures.presetDisableIncompatible.benefit'); },
        get note() { return t('betaFeatures.presetDisableIncompatible.note'); },
        isEnabled: () => Boolean(globalThis.__stmdTavernOptimize?.isEnabled('presetDisableIncompatible')),
        onToggle: (enabled) => globalThis.__stmdTavernOptimize?.setEnabled('presetDisableIncompatible', enabled),
    },
    {
        id: 'deleteCharWorldbook',
        backend: false,
        directToggle: true,
        page: 'display',
        get displayGroup() { return t('betaFeatures.group.worldInfo'); },
        get title() { return t('betaFeatures.deleteCharWorldbook.title'); },
        get benefit() { return t('betaFeatures.deleteCharWorldbook.benefit'); },
        get note() { return t('betaFeatures.deleteCharWorldbook.note'); },
        isEnabled: () => Boolean(globalThis.__stmdCharacterDeleteWorldbook?.isEnabled()),
        onToggle: (enabled) => globalThis.__stmdCharacterDeleteWorldbook?.setEnabled(enabled),
    },
];
