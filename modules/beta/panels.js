/** 自定义面板：角色卡去重 / 扩展体积清理 / iOS 修复。通用面板在 Beta.js，这里只放需要自己画 UI 的。 */
import { classifyHttp } from './classify.js';
import { featureRowHtml } from './render.js';
import { escapeHtml } from '../util.js';

export const PATCH_STATUS = {
    applied: { text: '已启用', tone: 'ok' },
    pending: { text: '已关闭', tone: 'off' },
    partial: { text: '部分应用', tone: 'warn' },
    conflict: { text: '冲突（酒馆版本变了）', tone: 'warn' },
    missing: { text: '目标文件不存在', tone: 'off' },
    'official-fixed': { text: '官方修复', tone: 'ok' },
    unsupported: { text: '未兼容', tone: 'warn' },
};

/**
 * 启动加速补丁面板。
 *
 * 运行时补丁（后端用 --import 挂引擎）显示为开关：只改内存、不落盘，
 * 前端补丁刷新页面生效，服务端补丁标「需重启」。
 * 旧的文件模式后端退回「应用 / 还原」按钮，保证兼容。
 */
export function renderPatchesPanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    const patches = body.patches || [];
    const runtime = body.runtime === true;
    const materialized = body.materialized === true;
    if (!patches.length) return '<div class="stmd-beta-line">后端没有找到补丁</div>';
    const rows = patches.map((item) => {
        const status = PATCH_STATUS[item.status] || { text: item.status, tone: 'idle' };
        const enabled = item.status === 'applied';
        const upstreamFixed = item.status === 'official-fixed';
        const unsupported = item.status === 'unsupported';
        const actions = upstreamFixed ? '' : runtime
            ? `
                                <div class="stmd-beta-actions">
                                    <label class="checkbox_label stmd-patch-toggle">
                                        <input type="checkbox" data-patch-toggle="${item.id}"${enabled ? ' checked' : ''}${unsupported ? ' disabled' : ''}>
                                        <span>${unsupported ? '未兼容' : (enabled ? '已启用' : '已关闭')}${item.restart ? '（需重启）' : ''}</span>
                                    </label>
                                </div>`
            : `
                                <div class="stmd-beta-actions">
                                    <button type="button" data-patch-apply="${item.id}"${enabled || item.status === 'partial' || upstreamFixed || unsupported ? ' disabled' : ''}>应用</button>
                                    <button type="button" data-patch-revert="${item.id}"${enabled || item.status === 'partial' ? '' : ' disabled'}>还原</button>
                                </div>`;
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
${actions}
                            </div>`;
    }).join('');
    const hint = runtime
        ? '运行时补丁：开关只改内存、不落盘。前端补丁刷新页面生效；服务端补丁要重启酒馆。全部关闭 = 酒馆原版。'
        : (materialized
            ? '物化模式：关掉一个补丁 = 该文件还原原版 → 按当前开关全量重放（同文件上的其它补丁不会丢）。改完刷新页面生效，改到 src/** 的要重启酒馆。'
            : '改的是酒馆前端文件：应用后刷新页面生效。');
    const applied = patches.filter((item) => item.status === 'applied').length;
    const fixedByUpstream = patches.filter((item) => item.status === 'official-fixed').length;
    const unsupportedCount = patches.filter((item) => item.status === 'unsupported').length;
    const children = typeof module.foldChildren === 'function' ? module.foldChildren(feature.id) : [];
    const totalItems = patches.length - fixedByUpstream - unsupportedCount + children.length;
    const enabledChildren = children.filter((child) => {
        try {
            // 不可用（版本不够 / 非安全上下文 / 后端不认）就等于没启用，不能算进 x/15
            if (module.stateOf(child.id).state !== 'ready') return false;
            return typeof child.isEnabled === 'function'
                ? Boolean(child.isEnabled())
                : Boolean(module.getSettings?.()[child.id]?.enabled);
        } catch {
            return false;
        }
    }).length;
    const enabledItems = applied + enabledChildren;
    const childRows = children.length
        ? children.map((child) => featureRowHtml(child)).join('')
        : '';
    const offNames = [
        ...patches.filter((item) => !['applied', 'official-fixed', 'unsupported'].includes(item.status)).map((item) => item.title),
        ...children.filter((child) => !(
            module.stateOf(child.id).state === 'ready'
            && (typeof child.isEnabled === 'function' ? child.isEnabled() : Boolean(module.getSettings?.()[child.id]?.enabled))
        )).map((child) => child.title),
    ];
    return `<div class="stmd-beta-line" id="stmd_patch_line">${hint}</div>
                            <details class="stmd-patch-details">
                                <summary id="stmd_patch_summary_${feature.id}">逐项开关（${enabledItems}/${totalItems} 已启用）${fixedByUpstream ? ` · ${fixedByUpstream} 项官方修复` : ''}${unsupportedCount ? ` · ${unsupportedCount} 项未兼容${body.stVersion ? `（酒馆 ${body.stVersion} 不在已审计区间）` : ''}` : ''}${offNames.length ? `<span class="stmd-beta-summary-off"> · 未启用：${offNames.join('、')}</span>` : ''}</summary>
                                ${rows}
                                ${childRows}
                            </details>`;
}

export function bindPatchesPanel(feature, module, panel) {
    const line = panel.querySelector('#stmd_patch_line');
    const body = module.stateOf(feature.id).body || {};
    const runtime = body.runtime === true;
    let message = '';
    const setMessage = (text, fresh = false) => {
        message = text;
        const target = fresh ? panel.querySelector('#stmd_patch_line') : line;
        if (target) target.textContent = text;
    };
    const action = async (id, direction) => {
        if (direction === 'apply') {
            const ok = confirm('应用这个补丁？\n\n会修改酒馆自己的前端文件（改动前自动备份）。应用后刷新页面生效。');
            if (!ok) return;
        }
        setMessage(direction === 'apply' ? '应用中…' : '还原中…');
        let result = await module.fetchJson(`/api/plugins/tavern-tools/patches/${direction}`, {
            method: 'POST',
            body: JSON.stringify({ id }),
        });
        if (result.status !== 200 && Array.isArray(result.body?.conflicts) && result.body.conflicts.length) {
            const targets = result.body.conflicts.map((item) => item.target).filter(Boolean);
            const ok = confirm(
                `检测到 ${targets.length} 个文件不是当前版本的官方原版，可能被其他插件或手工修改过：\n`
                + targets.slice(0, 8).map((target) => `  · ${target}`).join('\n')
                + (targets.length > 8 ? `\n  …等 ${targets.length} 个文件` : '')
                + '\n\n“确定” = 先另存冲突快照，再用我们的原版基线和补丁替换；可能影响依赖这些修改的插件。\n'
                + '“取消” = 不替换，所有冲突文件保持原样。',
            );
            if (!ok) {
                setMessage('已取消替换：冲突文件保持原样，没有写入任何源码');
                await module.probe(feature);
                setMessage(message, true);
                return;
            }
            result = await module.fetchJson(`/api/plugins/tavern-tools/patches/${direction}`, {
                method: 'POST',
                body: JSON.stringify({ id, replaceExternal: targets }),
            });
        }
        if (result.status !== 200) {
            const reasonMap = {
                conflict: '冲突：酒馆这段代码和补丁不匹配（可能升级过），未做任何修改',
                'version-gate': '酒馆版本不在已审计区间，整次拒绝（一个文件都没动）',
                'requires-disabled': '前置补丁没开，先打开它再试',
                'modified-externally': '有文件被外部改过（可能升级过酒馆），要人工确认',
                'missing-backup': '备份缺失，拒绝替换',
            };
            const key = result.body?.reason;
            const extra = key === 'requires-disabled'
                ? `（${(result.body?.blocked || []).map((item) => item.id).join('、')}）`
                : (result.body?.errors?.length ? `（${result.body.errors[0].reason || ''} ${result.body.errors[0].target || ''}）` : '');
            const reason = reasonMap[key] || `${key || ''}${extra}` || `HTTP ${result.status}`;
            setMessage(`失败：${reason}`);
            return;
        }
        if (result.body?.materialized) {
            const list = direction === 'apply' ? (result.body.changed || []) : (result.body.restored || []);
            setMessage(`已更新 ${list.length} 个文件，刷新页面生效（改了 src/** 要重启酒馆）`);
        } else {
            setMessage(direction === 'apply'
                ? `已应用（改了 ${result.body?.changedHunks ?? 0} 处），刷新页面生效`
                : `已还原（改了 ${result.body?.changedHunks ?? 0} 处），刷新页面生效`);
        }
        await module.probe(feature);
        // 改了一个补丁后，物化总开关的「已物化 / 已还原」也要跟着重探。
        if (typeof module.refreshPatchViews === 'function') await module.refreshPatchViews(feature.id);
        // probe 会按新 body 重画面板（DOM 换了），把这次操作的回执补回新的提示行。
        setMessage(message, true);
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

    if (runtime) {
        panel.querySelectorAll('[data-patch-toggle]').forEach((input) => {
            input.addEventListener('change', async () => {
                const id = input.dataset.patchToggle;
                const enabled = input.checked;
                const wrap = input.closest('.stmd-patch-toggle');
                if (line) line.textContent = enabled ? '启用中…' : '关闭中…';
                const result = await module.fetchJson('/api/plugins/tavern-tools/runtime-patches/toggle', {
                    method: 'POST',
                    body: JSON.stringify({ id, enabled }),
                });
                if (result.status !== 200) {
                    input.checked = !enabled;
                    if (line) line.textContent = `失败：${result.body?.reason || `HTTP ${result.status}`}`;
                    return;
                }
                const needsRestart = result.body?.needsRestart === true;
                if (line) {
                    line.textContent = enabled
                        ? (needsRestart ? '已启用（服务端补丁，需重启酒馆）' : '已启用，刷新页面生效')
                        : (needsRestart ? '已关闭（服务端补丁，需重启酒馆）' : '已关闭，刷新页面生效');
                }
                const chip = panel.querySelector(`.stmd-patch[data-patch="${id}"] .stmd-beta-chip`);
                if (chip) {
                    chip.textContent = enabled ? '已启用' : '已关闭';
                    chip.dataset.tone = enabled ? 'ok' : 'off';
                }
                const span = wrap?.querySelector('span');
                if (span) span.textContent = (enabled ? '已启用' : '已关闭') + (needsRestart ? '（需重启）' : '');
                await module.probe(feature);
            });
        });
        return;
    }

    panel.querySelectorAll('[data-patch-apply]').forEach((button) => {
        button.addEventListener('click', () => action(button.dataset.patchApply, 'apply'));
    });
    panel.querySelectorAll('[data-patch-revert]').forEach((button) => {
        button.addEventListener('click', () => action(button.dataset.patchRevert, 'revert'));
    });
}

/** 酒馆 Logo / 启动画面：Logo 图 + 旋转齿轮 + 初始化文字（都是启动/登录显示的静态资源）。
 * 后两项需要后端 0.8.101+ 返回 body.splash 才会挂出来；旧后端仍保持原来的 Logo 区块。 */
export function renderLogoPanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    const info = body.customLogo || {};
    const stamp = Number(info.updatedAt) || 0;
    const sizeKB = Math.max(1, Math.round((Number(info.size) || 0) / 1024));
    return `${renderPatchesPanel(feature, module)}
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>自定义图片</b></div>
                            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                                <img id="stmd_logo_preview" src="/img/stmd-logo.png?t=${stamp}" alt="当前 Logo"
                                    style="width:96px;height:96px;object-fit:contain;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);">
                                <div>
                                    <div class="stmd-beta-note" id="stmd_logo_info">当前显示：${info.custom ? `自定义 Logo（${sizeKB} KB）` : '官方 Logo（还没上传自定义图）'}</div>
                                    <div class="stmd-beta-actions">
                                        <button type="button" id="stmd_logo_upload">上传图片…</button>
                                        <button type="button" id="stmd_logo_reset">恢复默认图</button>
                                        <input type="file" id="stmd_logo_file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">
                                    </div>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_logo_line"></div>
                            <div class="stmd-beta-note">支持 PNG / JPG / WebP / GIF。PNG / JPG 会自动转成 PNG（最长边 1024 像素，保留透明）；GIF / WebP 原样上传，保留动图（不缩尺寸）。关闭上面的开关会恢复官方 Logo（上传的图会保留，下次开启不用重传）。上传或换图后刷新页面才能看到新图。</div>${renderSplashCustomPanel(body)}`;
}

/** 启动画面「旋转齿轮 / 初始化文字」两个自定义点的面板（后端 0.8.101+）。 */
function renderSplashCustomPanel(body) {
    const splash = body?.splash;
    if (!splash) return '';
    const gear = splash.gear || {};
    const gearKB = Math.max(1, Math.round((Number(gear.size) || 0) / 1024));
    const text = String(splash.text || '');
    const gearSpin = splash.gearSpin !== false;
    const previewBox = 'width:96px;height:96px;display:flex;align-items:center;justify-content:center;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);';
    const gearPreview = gear.custom
        ? `<img id="stmd_gear_preview" class="${gearSpin ? 'fa-spin' : ''}" src="${escapeHtml(gear.url || '/img/stmd-gear.png')}" alt="当前齿轮" style="width:96px;height:96px;object-fit:contain;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);">`
        : `<div id="stmd_gear_preview" aria-hidden="true" style="${previewBox}"><i class="fa-solid fa-gear fa-spin" style="font-size:2.5rem;opacity:.8;"></i></div>`;
    return `
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>旋转齿轮</b></div>
                            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                                ${gearPreview}
                                <div>
                                    <div class="stmd-beta-note" id="stmd_gear_info">当前显示：${gear.custom ? `自定义齿轮（${gearKB} KB）` : '酒馆默认齿轮'}</div>
                                    <div class="stmd-beta-actions">
                                        <button type="button" id="stmd_gear_upload">上传图片…</button>
                                        <button type="button" id="stmd_gear_reset">恢复默认齿轮</button>
                                        <input type="file" id="stmd_gear_file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">
                                    </div>
                                    <label class="checkbox_label" title="酒馆原本用 CSS 的 fa-spin 让 Font Awesome 齿轮每 2 秒转一圈；上传静态图时沿用这种旋转。">
                                        <input type="checkbox" id="stmd_gear_spin" ${gearSpin ? 'checked' : ''}>
                                        <span>跟随酒馆旋转（CSS 2 秒一圈；动图自带动画时可关）</span>
                                    </label>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_gear_line"></div>
                            <div class="stmd-beta-note">齿轮原本是 Font Awesome 的 fa-gear 字形，靠 CSS 的 fa-spin（2 秒线性转一圈，不是 GIF）旋转。上传 PNG / JPG / WebP / GIF：静态图仍用这个 CSS 旋转；GIF / 动画 WebP 会保留自己的动画，这时可以取消上面的勾选，别让两层动画叠在一起。</div>

                            <div class="stmd-beta-line" style="margin-top:10px;"><b>初始化文字</b></div>
                            <div style="display:flex;flex-direction:column;gap:6px;align-items:stretch;">
                                <textarea id="stmd_splash_text_input" class="text_pole" maxlength="120" rows="2"
                                    placeholder="输入启动文字（留空 = 默认；可换行）" style="width:100%;min-width:0;resize:vertical;">${escapeHtml(text)}</textarea>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_splash_text_save">保存文字</button>
                                    <button type="button" id="stmd_splash_text_reset">恢复默认文字</button>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_splash_text_line"></div>
                            <div class="stmd-beta-note">只改打开酒馆时启动遮罩上的那行字（酒馆自己的默认是 Initializing…，会跟随语言）。可以换行（每行居中）；最多 120 个字符（换行也占一个），纯文本，不会当作 HTML。留空保存 = 恢复默认。</div>
                            <div class="stmd-beta-note" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                想错落？点这个小方块复制一个全角空格（U+3000），粘贴到某一行行首即可：
                                <button type="button" id="stmd_copy_fullwidth_space" title="点击复制全角空格（U+3000）" aria-label="复制全角空格"
                                    style="font-family:monospace;line-height:1.25;padding:1px 8px;border-radius:4px;border:1px dashed currentColor;background:transparent;color:inherit;cursor:pointer;">&#12288;</button>
                                <span id="stmd_copy_fullwidth_space_line" aria-live="polite"></span>
                            </div>`;
}

/** 读用户选的图片文件成 data URL。 */
function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
        reader.readAsDataURL(file);
    });
}

/** PNG / JPG 缩到最长边 1024 再转 PNG；GIF / WebP 原样发，保留动图。 */
async function imageFileToDataUrl(file) {
    if (file.type === 'image/gif' || file.type === 'image/webp') return readFileAsDataUrl(file);
    let bitmap;
    try {
        bitmap = await createImageBitmap(file);
    } catch {
        const img = new Image();
        const url = URL.createObjectURL(file);
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
        }).finally(() => URL.revokeObjectURL(url));
        bitmap = img;
    }
    const maxSide = 1024;
    const scale = Math.min(1, maxSide / bitmap.width, maxSide / bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/png');
    if (dataUrl.length > 24 * 1024 * 1024) throw new Error('转换后的 PNG 太大');
    return dataUrl;
}

export function bindLogoPanel(feature, module, panel) {
    bindPatchesPanel(feature, module, panel);
    const pick = panel.querySelector('#stmd_logo_upload');
    const reset = panel.querySelector('#stmd_logo_reset');
    const input = panel.querySelector('#stmd_logo_file');
    const line = panel.querySelector('#stmd_logo_line');
    const setLine = (text) => {
        const now = panel.querySelector('#stmd_logo_line') || line;
        if (now) now.textContent = text;
    };

    pick?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
            setLine('只支持 PNG / JPG / WebP / GIF 图片');
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            setLine('图片太大了（请小于 12 MB）');
            return;
        }
        setLine('正在处理图片…');
        try {
            const dataUrl = await imageFileToDataUrl(file);
            setLine('正在上传…');
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-logo', {
                method: 'POST',
                body: JSON.stringify({ dataUrl }),
                timeoutMs: 60000,
            });
            if (result.status !== 200 || result.body?.ok !== true) {
                throw new Error(result.body?.reason || `HTTP ${result.status}`);
            }
            await module.probe(feature);
            setLine('已上传。打开上面的补丁开关后，登录页 / 欢迎页 / 启动画面会显示这张图。');
        } catch (error) {
            setLine(`上传失败：${error?.message || error}`);
        }
    });
    reset?.addEventListener('click', async () => {
        setLine('正在恢复默认图…');
        try {
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-logo', {
                method: 'POST',
                body: JSON.stringify({ action: 'reset' }),
                timeoutMs: 30000,
            });
            if (result.status !== 200 || result.body?.ok !== true) throw new Error(result.body?.reason || `HTTP ${result.status}`);
            await module.probe(feature);
            setLine('已恢复默认图（官方 Logo 的副本）。');
        } catch (error) {
            setLine(`恢复失败：${error?.message || error}`);
        }
    });
    bindSplashCustomPanel(feature, module, panel);
}

/** 「旋转齿轮 / 初始化文字」的按钮与保存逻辑。 */
function bindSplashCustomPanel(feature, module, panel) {
    const gearPick = panel.querySelector('#stmd_gear_upload');
    const gearReset = panel.querySelector('#stmd_gear_reset');
    const gearInput = panel.querySelector('#stmd_gear_file');
    const gearSpin = panel.querySelector('#stmd_gear_spin');
    const textInput = panel.querySelector('#stmd_splash_text_input');
    const copySpace = panel.querySelector('#stmd_copy_fullwidth_space');
    if (!gearPick && !gearReset && !gearSpin && !textInput) return;
    const lineOf = (id) => panel.querySelector('#' + id);
    const setGearLine = (text) => { const el = lineOf('stmd_gear_line'); if (el) el.textContent = text; };
    const setTextLine = (text) => { const el = lineOf('stmd_splash_text_line'); if (el) el.textContent = text; };

    gearPick?.addEventListener('click', () => gearInput?.click());
    gearInput?.addEventListener('change', async () => {
        const file = gearInput.files?.[0];
        gearInput.value = '';
        if (!file) return;
        if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
            setGearLine('只支持 PNG / JPG / WebP / GIF 图片');
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            setGearLine('图片太大了（请小于 12 MB）');
            return;
        }
        setGearLine('正在处理图片…');
        try {
            const dataUrl = await imageFileToDataUrl(file);
            setGearLine('正在上传…');
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-gear', {
                method: 'POST',
                body: JSON.stringify({ dataUrl }),
                timeoutMs: 60000,
            });
            if (result.status !== 200 || result.body?.ok !== true) {
                throw new Error(result.body?.reason || `HTTP ${result.status}`);
            }
            await module.probe(feature);
            setGearLine('已上传。刷新页面后打开酒馆时，启动遮罩会显示这个齿轮。');
        } catch (error) {
            setGearLine(`上传失败：${error?.message || error}`);
        }
    });
    gearReset?.addEventListener('click', async () => {
        setGearLine('正在恢复默认齿轮…');
        try {
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-gear', {
                method: 'POST',
                body: JSON.stringify({ action: 'reset' }),
                timeoutMs: 30000,
            });
            if (result.status !== 200 || result.body?.ok !== true) throw new Error(result.body?.reason || `HTTP ${result.status}`);
            await module.probe(feature);
            setGearLine('已恢复默认齿轮（Font Awesome 的 fa-gear）。');
        } catch (error) {
            setGearLine(`恢复失败：${error?.message || error}`);
        }
    });

    const saveSplashSettings = async (body, setLine, doneText) => {
        try {
            const result = await module.fetchJson('/api/plugins/tavern-tools/splash-settings', {
                method: 'POST',
                body: JSON.stringify(body),
                timeoutMs: 30000,
            });
            if (result.status !== 200 || result.body?.ok !== true) throw new Error(result.body?.reason || `HTTP ${result.status}`);
            await module.probe(feature);
            setLine(doneText);
        } catch (error) {
            setLine(`保存失败：${error?.message || error}`);
        }
    };

    gearSpin?.addEventListener('change', async () => {
        setGearLine(gearSpin.checked ? '正在开启 CSS 旋转…' : '正在关闭 CSS 旋转…');
        await saveSplashSettings({ gearSpin: gearSpin.checked }, setGearLine,
            gearSpin.checked ? '已开启 CSS 旋转（2 秒一圈）。' : '已关闭 CSS 旋转，图片按自己的帧动画播放。');
    });
    panel.querySelector('#stmd_splash_text_save')?.addEventListener('click', async () => {
        const input = lineOf('stmd_splash_text_input');
        const value = String(input?.value || '').trim();
        if (value.length > 120) { setTextLine('文字太长了（最多 120 个字符）'); return; }
        setTextLine(value ? '正在保存文字…' : '正在恢复默认文字…');
        await saveSplashSettings({ text: value }, setTextLine,
            value ? '已保存。刷新页面后打开酒馆时，启动遮罩会显示这行字。' : '已恢复酒馆默认文字。');
    });
    panel.querySelector('#stmd_splash_text_reset')?.addEventListener('click', async () => {
        setTextLine('正在恢复默认文字…');
        await saveSplashSettings({ text: '' }, setTextLine, '已恢复酒馆默认文字。');
    });
    copySpace?.addEventListener('click', async () => {
        const status = lineOf('stmd_copy_fullwidth_space_line');
        const show = (text) => { if (status) status.textContent = text; };
        try {
            await navigator.clipboard.writeText('\u3000');
            show('已复制，粘贴到行首即可');
        } catch {
            try {
                const helper = document.createElement('textarea');
                helper.value = '\u3000';
                helper.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
                document.body.appendChild(helper);
                helper.focus();
                helper.select();
                const ok = document.execCommand('copy');
                helper.remove();
                show(ok ? '已复制，粘贴到行首即可' : '复制失败，请手动输入全角空格');
            } catch {
                show('复制失败，请手动输入全角空格');
            }
        }
    });
}

/**
 * 扩展体积清理面板。
 *
 * 交互按「先看清楚，再动手」设计：一次扫描全部 → 列表里逐项看体积构成和每项预计回收量 →
 * 勾选要清的扩展 + 清理动作 → 两次确认才真删。默认勾「安全」的两项（git gc / 删垃圾文件）。
 *
 * 为什么是「先列表再逐项探测」：扩展有二十几个，逐个选下拉再点探测太慢；
 * 全部扫描用同一个 /extensions/scan 接口并发 3 个跑，边扫边出行，扫完按体积倒序。
 */
/**
 * 预估回收量。
 *
 * 后端 0.8.41 起直接给 `safeMB`；更老的后端没有这个字段时，这里按同一套定义算一遍，
 * 免得面板上「压实 git ~51 MB」和「安全可省 ~7.7 MB」自相矛盾（老的 0.8.40 是按
 * git 目录 35% 估的，比实测大好几倍）。
 */
function extEst(report) {
    const est = report.estimate || {};
    const looseMB = Number(report.git?.sizeKB ?? 0) / 1024;
    const packMB = Number(report.git?.inPackKB ?? 0) / 1024;
    const gitMB = Number(report.parts?.gitMB ?? 0);
    const junkMB = Number(est.junkMB ?? 0);
    const hasSafe = Number.isFinite(est.safeMB);
    // 松散对象按磁盘块算，可能比「.git 里 pack 以外那部分」还大；不夹上限会出现
    // 「安全可省」比「总体积」还大的鬼话（后端 0.8.42 起自己也会夹）
    const gcMB = hasSafe
        ? Number(est.gcMB ?? 0)
        : Number(Math.max(0, Math.min(looseMB, gitMB - packMB)).toFixed(2));
    return {
        gcMB,
        junkMB,
        nodeModulesMB: Number(est.nodeModulesMB ?? 0),
        // 已经是浅克隆的仓库没有历史可裁
        shallowMB: report.git?.shallow ? 0 : Number(est.shallowMB ?? 0),
        safeMB: Number((hasSafe ? Number(est.safeMB) : gcMB + junkMB).toFixed(2)),
    };
}

export const EXT_ACTIONS = [
    {
        id: 'gc', label: '压实 git 历史（安全）', short: '压实 git', risk: 'safe',
        desc: 'git gc --prune=now：保留完整历史，只把松散对象压实。',
        estimate: (report) => extEst(report).gcMB,
    },
    {
        id: 'junk', label: '删垃圾文件（安全）', short: '垃圾文件', risk: 'safe',
        desc: '只删 *.bak / *.orig / *.log / .DS_Store 这类文件，不动源码。',
        estimate: (report) => extEst(report).junkMB,
    },
    {
        id: 'nodeModules', label: '删依赖 / 缓存目录（谨慎）', short: '依赖目录', risk: 'warn',
        desc: 'node_modules、__pycache__ 等。若扩展运行时要靠它，删掉可能报错，需要重装扩展。',
        estimate: (report) => extEst(report).nodeModulesMB,
    },
    {
        id: 'shallow', label: '裁掉 git 历史（危险）', short: '裁掉历史', risk: 'danger',
        desc: 'git fetch --depth=1：体积骤降，但历史不可回滚，之后扩展「更新」可能失败，需要重装。',
        estimate: (report) => extEst(report).shallowMB,
    },
];

/**
 * 面板的跨渲染状态。扫描结果、勾选、展开都留在这里，
 * 关掉开关再打开（面板重新挂载）时不用重扫一遍。
 */
const extState = {
    list: [],
    reports: new Map(),   // name → 探测报告（含 ok:false 的失败）
    cleaned: new Map(),   // name → 上次清理结果 { savedMB, results }
    selected: new Set(),
    expanded: new Set(),
    scanning: false,
    sort: 'total',        // 'total' 总体积 | 'safe' 安全可省（不动 git 历史）
    collapsed: true,      // 默认折叠列表与清理选项，只留一行「N 个扩展」可点开
    done: 0,
    total: 0,
};

/** 总体积（MB）；没扫过或探测失败返回 null，排序时统一排到最后。 */
const extTotal = (name) => {
    const report = extState.reports.get(name);
    return report?.ok === true ? Number(report.totalMB || 0) : null;
};

/** 安全可省（MB）：不动 git 历史就能拿回来的空间。 */
const extSafe = (name) => {
    const report = extState.reports.get(name);
    return report?.ok === true ? extEst(report).safeMB : null;
};

/** 当前排序用的指标。列表右侧显示的就是它，看到的数 = 排序依据。 */
const extMetric = (name) => (extState.sort === 'safe' ? extSafe(name) : extTotal(name));

/** 单行：勾选框 + 名称/范围/体积抬头（点抬头展开详情）。 */
function extRowHtml(item) {
    const report = extState.reports.get(item.name);
    const size = extMetric(item.name);
    const total = extTotal(item.name);
    const safe = extSafe(item.name);
    const open = extState.expanded.has(item.name);
    const picked = extState.selected.has(item.name);
    const sizeText = size === null
        ? (report ? '探测失败' : (extState.scanning ? '扫描中…' : '未扫描'))
        : extMb(size);
    const title = total === null ? '' : `总体积 ${extMb(total)} · 安全可省 ${extMb(safe)}`;
    return `
                                <div class="stmd-ext-item${open ? ' is-open' : ''}" data-ext-item="${escapeHtml(item.name)}">
                                    <label class="stmd-ext-pick" title="选中这个扩展">
                                        <input type="checkbox" data-ext-pick="${escapeHtml(item.name)}"${picked ? ' checked' : ''}>
                                    </label>
                                    <button type="button" class="stmd-ext-head" data-ext-head="${escapeHtml(item.name)}" aria-expanded="${open ? 'true' : 'false'}">
                                        <span class="stmd-ext-name">${escapeHtml(item.name)}</span>
                                        <span class="stmd-ext-scope">${escapeHtml(item.scope || '')}</span>
                                        <span class="stmd-ext-size${size === null ? ' is-dim' : ''}" title="${escapeHtml(title)}">${sizeText}</span>
                                        <span class="stmd-ext-caret">${open ? '▾' : '▸'}</span>
                                    </button>
                                    <div class="stmd-ext-detail"${open ? '' : ' hidden'}>${extDetailHtml(item)}</div>
                                </div>`;
}

/** 展开后的详情：体积构成 + git 统计 + 每个动作预计能省多少 + 垃圾文件示例。 */
function extDetailHtml(item) {
    const report = extState.reports.get(item.name);
    const cleaned = extState.cleaned.get(item.name);
    if (!report) {
        return extState.scanning
            ? '<div class="stmd-ext-line">正在扫描…</div>'
            : '<div class="stmd-ext-line">还没扫描：点上方「全部扫描」看这个扩展的体积构成。</div>';
    }
    if (report.ok !== true) {
        return `<div class="stmd-ext-line stmd-ext-fail">探测失败：${escapeHtml(report.reason || '未知原因')}</div>`;
    }
    const parts = report.parts || {};
    const est = extEst(report);
    const estimates = EXT_ACTIONS.map((action) => {
        const value = Number(action.estimate(report) || 0);
        return `<div class="stmd-ext-est${value > 0 ? '' : ' is-dim'}"><span>${action.short}</span><b>${value > 0 ? `~${extMb(value)}` : '—'}</b></div>`;
    }).join('');
    const junk = (report.junkExamples || []).slice(0, 4).map(escapeHtml).join('、');
    const where = report.isRepo
        ? (report.branch ? `分支 ${escapeHtml(report.branch)}` : 'git 仓库')
        : '非 git 目录';
    const git = report.git
        ? ` · 松散对象 ${extMb((report.git.sizeKB || 0) / 1024)}（${report.git.count ?? '?'} 个）`
            + ` / 打包 ${extMb((report.git.inPackKB || 0) / 1024)}`
        : '';
    const shallowNote = report.git?.shallow ? ' · 已是浅克隆，没有历史可裁' : '';
    const lastClean = cleaned
        ? `<div class="stmd-ext-line stmd-ext-cleaned">上次清理省 ${extMb(cleaned.savedMB)}：`
            + `${(cleaned.results || []).map((row) => `${row.ok ? '✓' : '✗'} ${escapeHtml(row.action)} ${escapeHtml(row.detail || '')}`).join('；')}</div>`
        : '';
    return `
                                        <div class="stmd-ext-bars">
                                            <div><span>源码</span><b>${extMb(parts.sourceMB)}</b></div>
                                            <div><span>git 历史</span><b>${extMb(parts.gitMB)}</b></div>
                                            <div><span>依赖/缓存</span><b>${extMb(parts.nodeModulesMB)}</b></div>
                                            <div><span>垃圾文件</span><b>${extMb(parts.junkMB)}</b></div>
                                        </div>
                                        <div class="stmd-ext-line">${report.files ?? '?'} 个文件 · ${where}${git}</div>
                                        <div class="stmd-ext-line stmd-ext-safe-line">安全可省 ~${extMb(est.safeMB)}（松散对象 + 垃圾文件，不动历史）${shallowNote}</div>
                                        <div class="stmd-ext-est-grid">${estimates}</div>
                                        ${junk ? `<div class="stmd-ext-line stmd-ext-junk">垃圾示例：${junk}</div>` : ''}
                                        ${lastClean}`;
}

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
                            </label>`;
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
        if (!report) { setLine(result.body?.output || '清理完成（没有返回报告）'); return; }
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
    extState.list = Array.isArray(body.extensions) ? body.extensions : [];
    // 清掉已经不存在的扩展，别留着幽灵勾选
    const names = new Set(extState.list.map((item) => item.name));
    for (const name of [...extState.selected]) if (!names.has(name)) extState.selected.delete(name);
    for (const name of [...extState.expanded]) if (!names.has(name)) extState.expanded.delete(name);
    const actionsHtml = EXT_ACTIONS.map((action) => `
                                <label class="stmd-ext-action stmd-ext-${action.risk}">
                                    <input type="checkbox" data-ext-action="${action.id}"${action.risk === 'safe' ? ' checked' : ''}>
                                    <span>${action.label}</span>
                                    <span class="stmd-ext-desc">${action.desc}</span>
                                </label>`).join('');
    const collapsed = extState.collapsed !== false;
    return `
                            <div class="stmd-ext-toolbar">
                                <button type="button" id="stmd_ext_scan_all">全部扫描</button>
                                <button type="button" id="stmd_ext_all">全选</button>
                                <button type="button" id="stmd_ext_invert">反选</button>
                                <span class="stmd-ext-sort" role="group" aria-label="排序">
                                    <button type="button" data-ext-sort="total" aria-pressed="${extState.sort === 'total'}" class="${extState.sort === 'total' ? 'is-on' : ''}">总体积</button>
                                    <button type="button" data-ext-sort="safe" aria-pressed="${extState.sort === 'safe'}" class="${extState.sort === 'safe' ? 'is-on' : ''}">安全可省</button>
                                </span>
                                <button type="button" class="stmd-ext-toggle" id="stmd_ext_toggle" aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="stmd_ext_collapsible" title="展开 / 收起扩展列表与清理设置">
                                    <span class="stmd-ext-toggle-caret" aria-hidden="true">${collapsed ? '▸' : '▾'}</span><span class="stmd-ext-hint" id="stmd_ext_hint"></span>
                                </button>
                            </div>
                            <div class="stmd-ext-collapsible" id="stmd_ext_collapsible"${collapsed ? ' hidden' : ''}>
                                <div class="stmd-beta-line" id="stmd_ext_note"></div>
                                <div class="stmd-ext-list" id="stmd_ext_list"></div>
                                <div class="stmd-ext-actions">${actionsHtml}</div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_ext_run" disabled>清理所选…</button>
                                </div>
                            </div>`;
}

export function bindExtPanel(feature, module, panel) {
    const listEl = panel.querySelector('#stmd_ext_list');
    const noteEl = panel.querySelector('#stmd_ext_note');
    const hintEl = panel.querySelector('#stmd_ext_hint');
    const scanBtn = panel.querySelector('#stmd_ext_scan_all');
    const allBtn = panel.querySelector('#stmd_ext_all');
    const invertBtn = panel.querySelector('#stmd_ext_invert');
    const runBtn = panel.querySelector('#stmd_ext_run');
    const toggleBtn = panel.querySelector('#stmd_ext_toggle');
    const collapsible = panel.querySelector('#stmd_ext_collapsible');

    const note = (text) => { if (noteEl) noteEl.textContent = text || ''; };
    const checkedActions = () => [...panel.querySelectorAll('[data-ext-action]')]
        .filter((input) => input.checked)
        .map((input) => input.dataset.extAction);

    const updateHint = () => {
        if (!hintEl) return;
        const count = `${extState.list.length} 个扩展`;
        if (extState.collapsed) {
            hintEl.textContent = count;
            return;
        }
        const scanned = [...extState.reports.values()].filter((report) => report?.ok === true);
        const total = scanned.reduce((sum, report) => sum + Number(report.totalMB || 0), 0);
        const pickedMB = [...extState.selected].reduce((sum, name) => sum + (extMetric(name) || 0), 0);
        const parts = [count];
        if (scanned.length) parts.push(`已扫 ${scanned.length} · 合计 ${extMb(total)}`);
        if (extState.selected.size) {
            const metricLabel = extState.sort === 'safe' ? '可省' : '合计';
            parts.push(`已选 ${extState.selected.size} 个 · ${metricLabel} ${extMb(pickedMB)}`);
        }
        hintEl.textContent = parts.join(' · ');
    };

    const setCollapsed = (collapsed) => {
        extState.collapsed = collapsed;
        if (collapsible) collapsible.hidden = collapsed;
        if (toggleBtn) {
            toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            const caret = toggleBtn.querySelector('.stmd-ext-toggle-caret');
            if (caret) caret.textContent = collapsed ? '▸' : '▾';
        }
        updateHint();
    };
    /** 点工具栏里的扫描 / 选择 / 排序时先展开，不让操作落在看不见的列表上。 */
    const ensureExpanded = () => { if (extState.collapsed) setCollapsed(false); };

    const updateRun = () => {
        if (!runBtn) return;
        runBtn.disabled = extState.scanning || !extState.selected.size || !checkedActions().length;
    };

    const renderList = () => {
        if (!listEl) return;
        if (!extState.list.length) {
            listEl.innerHTML = '<div class="stmd-beta-line">后端没有列出任何扩展。</div>';
            updateHint();
            updateRun();
            return;
        }
        // 扫描中保持字母序（一行一行冒出来时按体积跳来跳去太晃眼），扫完再按当前指标倒序
        const items = [...extState.list].sort((a, b) => {
            if (extState.scanning) return a.name.localeCompare(b.name);
            const sizeA = extMetric(a.name);
            const sizeB = extMetric(b.name);
            if (sizeA === null && sizeB === null) return a.name.localeCompare(b.name);
            if (sizeA === null) return 1;
            if (sizeB === null) return -1;
            return sizeB - sizeA;
        });
        listEl.innerHTML = items.map(extRowHtml).join('');
        updateHint();
        updateRun();
    };

    const scanAll = async () => {
        if (extState.scanning || !extState.list.length) return;
        ensureExpanded();
        extState.scanning = true;
        extState.done = 0;
        extState.total = extState.list.length;
        extState.reports.clear();
        extState.cleaned.clear();
        if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = '扫描中…'; }
        note('准备扫描…');
        renderList();
        const queue = extState.list.map((item) => item.name);
        let cursor = 0;
        const worker = async () => {
            while (cursor < queue.length) {
                const name = queue[cursor];
                cursor += 1;
                let report;
                try {
                    const result = await module.fetchJson('/api/plugins/tavern-tools/extensions/scan', {
                        method: 'POST',
                        body: JSON.stringify({ name }),
                    });
                    report = result.status === 200
                        ? result.body
                        : { ok: false, reason: result.status ? `HTTP ${result.status}` : '没连上后端（超时）' };
                } catch (error) {
                    report = { ok: false, reason: String(error?.message || error) };
                }
                extState.reports.set(name, report);
                extState.done += 1;
                note(`扫描中 ${extState.done}/${extState.total}：${name}`);
                renderList();
            }
        };
        // 并发 3：串行扫二十几个太慢；全并发会把酒馆的同步目录遍历挤成一条长队
        await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
        extState.scanning = false;
        if (scanBtn) { scanBtn.disabled = false; scanBtn.textContent = '重新扫描'; }
        const reports = [...extState.reports.values()];
        const failed = reports.filter((report) => report?.ok !== true).length;
        const total = reports.reduce((sum, report) => sum + (report?.ok === true ? Number(report.totalMB || 0) : 0), 0);
        note(`扫描完成：${reports.length - failed} 个成功${failed ? `、${failed} 个失败` : ''}，合计 ${extMb(total)}。`
            + `点行首展开看构成；按${extState.sort === 'safe' ? '安全可省' : '总体积'}从大到小排在上面`);
        renderList();
    };

    const cleanSelected = async () => {
        const names = [...extState.selected];
        const actions = checkedActions();
        if (!names.length) { alert('先勾选要清理的扩展。'); return; }
        if (!actions.length) { alert('先勾选要清理的项目。'); return; }
        const picked = EXT_ACTIONS.filter((action) => actions.includes(action.id));
        const estimate = names.reduce((sum, name) => {
            const report = extState.reports.get(name);
            if (report?.ok !== true) return sum;
            return sum + picked.reduce((inner, action) => inner + Number(action.estimate(report) || 0), 0);
        }, 0);
        const lines = names.map((name) => `· ${name}（${extTotal(name) === null ? '未扫描' : extMb(extTotal(name))}）`);
        const first = confirm(
            `即将清理 ${names.length} 个扩展：\n\n${lines.join('\n')}\n\n`
            + `清理动作：\n${picked.map((action) => `· ${action.label}\n  ${action.risk === 'danger' ? '⚠ ' : ''}${action.desc}`).join('\n')}\n\n`
            + `预计可省 ~${extMb(estimate)}\n\n继续吗？`,
        );
        if (!first) return;
        if (picked.some((action) => action.risk !== 'safe')) {
            const second = confirm(
                '其中包含「不可完全回滚」的动作。\n\n'
                + 'git 历史被裁掉后无法恢复；依赖目录被删后扩展可能报错，需要重装。\n\n'
                + '确认要继续吗？（这一步是最后确认）',
            );
            if (!second) return;
        }
        updateRun();
        let saved = 0;
        const problems = [];
        for (let index = 0; index < names.length; index += 1) {
            const name = names[index];
            note(`清理中 ${index + 1}/${names.length}：${name}`);
            const result = await module.fetchJson('/api/plugins/tavern-tools/extensions/clean', {
                method: 'POST',
                body: JSON.stringify({ name, actions, dryRun: false }),
            });
            if (result.status !== 200) {
                problems.push(`${name}（${result.status ? `HTTP ${result.status}` : '没连上后端'}）`);
                continue;
            }
            const body = result.body || {};
            saved += Number(body.savedMB || 0);
            if (body.ok !== true) {
                const bad = (body.results || []).filter((row) => !row.ok).map((row) => `${row.action}：${row.detail}`);
                problems.push(`${name}（${bad.join('；') || '部分动作失败'}）`);
            }
            extState.cleaned.set(name, { savedMB: Number(body.savedMB || 0), results: body.results || [] });
            // 清完立刻重扫这一个：列表里的数字要跟着变，不然看着像没生效
            const rescan = await module.fetchJson('/api/plugins/tavern-tools/extensions/scan', {
                method: 'POST',
                body: JSON.stringify({ name }),
            });
            if (rescan.status === 200) extState.reports.set(name, rescan.body);
        }
        note(problems.length
            ? `清理结束：省 ${extMb(saved)}；${problems.length} 个有问题：${problems.join('；')}`
            : `清理完成：${names.length} 个扩展，省 ${extMb(saved)}`);
        renderList();
    };

    scanBtn?.addEventListener('click', scanAll);
    allBtn?.addEventListener('click', () => {
        ensureExpanded();
        for (const item of extState.list) extState.selected.add(item.name);
        renderList();
    });
    invertBtn?.addEventListener('click', () => {
        ensureExpanded();
        for (const item of extState.list) {
            if (extState.selected.has(item.name)) extState.selected.delete(item.name);
            else extState.selected.add(item.name);
        }
        renderList();
    });
    toggleBtn?.addEventListener('click', () => setCollapsed(!extState.collapsed));
    // 排序：列表右侧显示的就是排序指标，看到的数 = 排序依据
    panel.querySelectorAll('[data-ext-sort]').forEach((button) => {
        button.addEventListener('click', () => {
            ensureExpanded();
            const sort = button.dataset.extSort === 'safe' ? 'safe' : 'total';
            if (extState.sort === sort) return;
            extState.sort = sort;
            for (const other of panel.querySelectorAll('[data-ext-sort]')) {
                const on = other.dataset.extSort === sort;
                other.classList.toggle('is-on', on);
                other.setAttribute('aria-pressed', on ? 'true' : 'false');
            }
            note(sort === 'safe'
                ? '按「安全可省」排：只算不动 git 历史就能拿回的空间（松散对象 + 垃圾文件）'
                : '按「总体积」排：整个扩展目录占多大');
            renderList();
        });
    });
    panel.querySelectorAll('[data-ext-action]').forEach((input) => {
        input.addEventListener('change', updateRun);
    });
    // 行内交互用事件委托：列表每次扫描都会重建，逐个绑定会越来越乱
    listEl?.addEventListener('change', (event) => {
        const input = event.target.closest('[data-ext-pick]');
        if (!input) return;
        const name = input.dataset.extPick;
        if (input.checked) extState.selected.add(name);
        else extState.selected.delete(name);
        updateHint();
        updateRun();
    });
    listEl?.addEventListener('click', (event) => {
        const head = event.target.closest('[data-ext-head]');
        if (!head) return;
        const name = head.dataset.extHead;
        const open = !extState.expanded.has(name);
        if (open) extState.expanded.add(name);
        else extState.expanded.delete(name);
        const item = head.closest('[data-ext-item]');
        item?.classList.toggle('is-open', open);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        const caret = head.querySelector('.stmd-ext-caret');
        if (caret) caret.textContent = open ? '▾' : '▸';
        const detail = item?.querySelector('.stmd-ext-detail');
        if (detail) detail.hidden = !open;
    });
    runBtn?.addEventListener('click', cleanSelected);

    // 重新挂载（关掉开关再打开）时，把上次的扫描结果直接画回来
    renderList();
    if (extState.scanning) {
        if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = '扫描中…'; }
        note('上一次扫描还在进行，等它跑完…');
    } else if (extState.reports.size) {
        note('这是上次扫描的结果。需要最新数字就再点一次「重新扫描」。');
        if (scanBtn) scanBtn.textContent = '重新扫描';
    }
}


/**
 * 酒馆本体升级面板：当前版本 + 版本下拉 + 三个动作。
 *
 * 为什么要有下拉而不是只给「最新版」：这台机器是 detached tag，回退/试探特定版本是很正常的操作，
 * 而拼错版本号会让升级脚本先还原物化再失败——所以后端在还原之前就用官方 tag 列表校验过。
 */
export function renderTavernUpdatePanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    const current = body.current || {};
    const tags = Array.isArray(body.tags) ? body.tags : [];
    const where = current.detached ? `tag ${current.tag || '?'}` : `分支 ${current.branch || '?'}`;
    const latestLabel = body.tagsPending ? '查询中…'
        : (body.latest || (body.tagsError ? '查不到' : '未知')) + (body.tagsRefreshing ? '（刷新中…）' : '');
    const options = tags
        .map((tag) => `<option value="${tag}"${tag === current.version ? ' selected' : ''}>${tag}${tag === body.latest ? '（最新）' : ''}</option>`)
        .join('');
    return `<div class="stmd-beta-line">
        当前 ${current.version || '?'}（${where} · ${current.commit || '?'}）· 官方最新 ${latestLabel}
    </div>
    <div class="stmd-beta-line stmd-tavern-pick">
        <select id="stmd_tavern_tag" class="text_pole"${options ? '' : ' disabled'}>
            ${options || `<option value="">（${body.tagsPending || body.tagsRefreshing ? '官方 tag 正在后台查询，查到后自动刷新' : '没查到版本列表'}）</option>`}
        </select>
        <button type="button" data-tavern-upgrade="selected"${options ? '' : ' disabled'}>升级到所选版本</button>
    </div>
    <div class="stmd-beta-line stmd-beta-action-line" id="stmd_beta_${feature.id}_line"></div>
    <div class="stmd-beta-actions">
        <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">刷新页面</button>
        <button type="button" data-tavern-upgrade="latest">升级到最新正式版</button>
        <button type="button" data-tavern-upgrade="release">切到 release 分支跟随</button>
        <button type="button" data-tavern-refresh>重新检查</button>
    </div>`;
}

export function bindTavernUpdatePanel(feature, module, panel) {
    const upgrade = (kind, ref) => {
        const confirmText = kind === 'tag'
            ? `升级到 tag ${ref}？\n\n会先自动撤离：还原物化文件、停辅助服务 → 抓取并检出该版本 → 必要时装依赖 → 新版仍在审计区间就自动重新物化 → 重启酒馆。\n页面会断开几秒。`
            : `切到 ${ref} 分支并跟随更新？\n\n会先自动撤离：还原物化文件、停辅助服务 → 检出该分支 → 重新物化 → 重启酒馆。\n页面会断开几秒。`;
        return module.runAction(feature, {
            label: kind === 'tag' ? `升级到 ${ref}` : `切到 ${ref}`,
            path: '/api/plugins/tavern-tools/update/tavern',
            method: 'POST',
            body: { kind, ref },
            refresh: true,
            confirm: confirmText,
        });
    };
    panel.querySelectorAll('[data-tavern-upgrade]').forEach((button) => {
        button.addEventListener('click', () => {
            const what = button.dataset.tavernUpgrade;
            if (what === 'latest') return void upgrade('tag', 'latest');
            if (what === 'release') return void upgrade('branch', 'release');
            const select = panel.querySelector('#stmd_tavern_tag');
            if (select?.value) return void upgrade('tag', select.value);
        });
    });
    panel.querySelector('[data-tavern-refresh]')?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = '检查中…';
        module._tavernRecheckTries = 0;
        module.renderLine(feature, '正在查询官方最新版本…');
        await module.probe(feature);
        const after = module.stateOf(feature.id);
        // probe 结束后如果拿到了新数据，面板已经被重画（按钮、提示行都是新节点），要重新找。
        const freshButton = document.querySelector(`#stmd_beta_${feature.id}_panel [data-tavern-refresh]`);
        if (freshButton) {
            freshButton.disabled = false;
            freshButton.textContent = '重新检查';
        }
        if (after.state === 'ready') {
            const body = after.body || {};
            module.renderLine(feature, (body.tagsPending || body.tagsRefreshing)
                ? '官方 tag 还在查询中…查到后会自动刷新'
                : `检查完成：官方最新 ${body.latest || '未知'}`);
        }
    });
}
