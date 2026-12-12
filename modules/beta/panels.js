/** 自定义面板：角色卡去重 / 扩展体积清理 / iOS 修复。通用面板在 Beta.js，这里只放需要自己画 UI 的。 */
import { classifyHttp } from './classify.js';

export const PATCH_STATUS = {
    applied: { text: '已修复', tone: 'ok' },
    pending: { text: '未应用', tone: 'off' },
    partial: { text: '部分应用', tone: 'warn' },
    conflict: { text: '冲突（酒馆版本变了）', tone: 'warn' },
    missing: { text: '目标文件不存在', tone: 'off' },
};

/** iOS 修复面板：一条 bug 一行，带状态与「应用 / 还原」。 */
export function renderPatchesPanel(feature, module) {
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
                                    <button type="button" class="stmd-beta-helpbtn" data-help-patch="${item.id}"
                                        title="查看说明" aria-label="查看说明">?</button>
                                    <span class="stmd-beta-chip" data-tone="${status.tone}">${status.text}</span>
                                </div>
                                <div class="stmd-beta-note" id="stmd_patch_note_${item.id}" style="display: none;">
                                    <div>${item.why}</div>
                                    <div>修复：${item.fix}</div>
                                    <div class="stmd-patch-meta">${item.target}${item.upstream ? ' · 上游 ' + item.upstream : ''}</div>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" data-patch-apply="${item.id}"${canApply ? '' : ' disabled'}>应用</button>
                                    <button type="button" data-patch-revert="${item.id}"${canRevert ? '' : ' disabled'}>还原</button>
                                </div>
                            </div>`;
    }).join('');
    return `<div class="stmd-beta-line" id="stmd_patch_line">改的是酒馆前端文件：应用后刷新页面生效。</div>${rows}`;
}

export function bindPatchesPanel(feature, module, panel) {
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

    panel.querySelectorAll('[data-help-patch]').forEach((button) => {
        button.addEventListener('click', (event) => {
            event.preventDefault();
            const note = document.getElementById(`stmd_patch_note_${button.dataset.helpPatch}`);
            if (!note) return;
            const open = note.style.display !== 'none';
            note.style.display = open ? 'none' : '';
            button.dataset.open = open ? '' : '1';
        });
    });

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
export const EXT_ACTIONS = [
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
export function renderDedupePanel(feature, module) {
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

export function bindDedupePanel(feature, module, panel) {
    const line = panel.querySelector('#stmd_dedupe_line');
    const setLine = (text) => { if (line) line.textContent = text; };

    const post = (path, body) => module.fetchJson(path, {
        method: 'POST',
        body: JSON.stringify(body || {}),
    });

    panel.querySelector('#stmd_dedupe_compare')?.addEventListener('click', async () => {
        setLine('对比中…（107 张卡大约几秒）');
        const result = await post('/api/plugins/tavern-tools/maintenance/dedupe', { compare: true });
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
        const result = await post('/api/plugins/tavern-tools/maintenance/dedupe', { keep: 'chara', scope: 'all' });
        if (result.status !== 200) { module.setState(feature, classifyHttp(result.status)); return; }
        const report = result.body?.report;
        if (!report) { setLine(body?.output || '清理完成（没有返回报告）'); return; }
        setLine(`已清 ${report.deduped ?? 0} 张 · 跳过内容不同的 ${report.skippedDifferentCount ?? 0} 张 · 省 ${report.savedMB ?? 0} MB`);
        await module.probe(feature);
    });

    panel.querySelector('#stmd_dedupe_auto')?.addEventListener('change', async (event) => {
        const enabled = Boolean(event.target.checked);
        const result = await post('/api/plugins/tavern-tools/maintenance/auto', { enabled });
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

export function renderExtPanel(feature, module) {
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

export function bindExtPanel(feature, module, panel) {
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
