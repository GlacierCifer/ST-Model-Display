/** 自定义面板：角色卡去重 / 扩展体积清理 / iOS 修复。通用面板在 Beta.js，这里只放需要自己画 UI 的。 */
import { classifyHttp } from './classify.js';
import { featureRowHtml } from './render.js';
import { escapeHtml } from '../util.js';
import { t } from '../shared/messages.js';
import { patchText } from './patch-text.js';
import { reloadWithCacheRefresh } from '../CacheRefresh.js';
import { EXTENSION_SCOPE_TEXT_KEYS } from '../shared/legacy-ui-ids.js';

function extensionScopeText(scope) {
    const key = EXTENSION_SCOPE_TEXT_KEYS[scope];
    return key ? t(key) : (scope || '');
}

export const PATCH_STATUS = {
    applied: { get text() { return t('betaPanels.patch.status.applied'); }, tone: 'ok' },
    pending: { get text() { return t('betaPanels.patch.status.pending'); }, tone: 'off' },
    partial: { get text() { return t('betaPanels.patch.status.partial'); }, tone: 'warn' },
    conflict: { get text() { return t('betaPanels.patch.status.conflict'); }, tone: 'warn' },
    missing: { get text() { return t('betaPanels.patch.status.missing'); }, tone: 'off' },
    'official-fixed': { get text() { return t('betaPanels.patch.status.officialFixed'); }, tone: 'ok' },
    unsupported: { get text() { return t('betaPanels.patch.status.unsupported'); }, tone: 'warn' },
};

/**
 * 启动加速补丁面板。
 *
 * 运行时补丁（后端用 --import 挂引擎）显示为开关：只改内存、不落盘，
 * 前端补丁刷新页面生效，服务端补丁标「需重启」。
 * 旧的文件模式后端退回「应用 / 还原」按钮，保证兼容。
 */
export function renderPatchRows(patches, { runtime = false } = {}) {
    return (patches || []).map((item) => {
        const status = PATCH_STATUS[item.status] || { text: item.status, tone: 'idle' };
        const enabled = item.status === 'applied';
        const upstreamFixed = item.status === 'official-fixed';
        const unsupported = item.status === 'unsupported';
        const actions = upstreamFixed ? '' : runtime
            ? `
                                <div class="stmd-beta-actions">
                                    <label class="checkbox_label stmd-patch-toggle">
                                        <input type="checkbox" data-patch-toggle="${escapeHtml(item.id)}"${enabled ? ' checked' : ''}${unsupported ? ' disabled' : ''}>
                                        <span>${unsupported ? t('betaPanels.patch.status.unsupported') : (enabled ? t('betaPanels.patch.status.applied') : t('betaPanels.patch.status.pending'))}${item.restart ? t('betaPanels.patches.restartSuffix') : ''}</span>
                                    </label>
                                </div>`
            : `
                                <div class="stmd-beta-actions">
                                    <button type="button" data-patch-apply="${escapeHtml(item.id)}"${enabled || item.status === 'partial' || upstreamFixed || unsupported ? ' disabled' : ''}>${t('betaPanels.patches.apply')}</button>
                                    <button type="button" data-patch-revert="${escapeHtml(item.id)}"${enabled || item.status === 'partial' ? '' : ' disabled'}>${t('betaPanels.patches.revert')}</button>
                                </div>`;
        return `
                            <div class="stmd-patch" data-patch="${escapeHtml(item.id)}">
                                <div class="stmd-patch-head">
                                    <span class="stmd-patch-title">${escapeHtml(patchText(item, 'title'))}</span>
                                    <button type="button" class="stmd-beta-helpbtn" data-help-patch="${escapeHtml(item.id)}"
                                        title="${t('betaPanels.patches.viewHelp')}" aria-label="${t('betaPanels.patches.viewHelp')}">?</button>
                                    <span class="stmd-beta-chip" data-tone="${escapeHtml(status.tone)}">${escapeHtml(status.text)}</span>
                                </div>
                                <div class="stmd-beta-note" id="stmd_patch_note_${escapeHtml(item.id)}" style="display: none;">
                                    <div>${escapeHtml(patchText(item, 'why'))}</div>
                                    <div>${escapeHtml(t('betaPanels.patches.fixLine', { fix: patchText(item, 'fix') }))}</div>
                                    <div class="stmd-patch-meta">${item.upstream ? t('betaPanels.patches.metaUpstream', { target: escapeHtml(item.target), upstream: escapeHtml(item.upstream) }) : escapeHtml(item.target)}</div>
                                </div>
${actions}
                            </div>`;
    }).join('');
}

export function renderPatchesPanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    const excluded = Array.isArray(feature.excludePatches) ? feature.excludePatches.map(String) : [];
    const patches = (body.patches || []).filter((item) => !excluded.includes(String(item.id)));
    const runtime = body.runtime === true;
    const materialized = body.materialized === true;
    if (!patches.length) return `<div class="stmd-beta-line">${t('betaPanels.patches.none')}</div>`;
    const rows = renderPatchRows(patches, { runtime });
    const hint = runtime
        ? t('betaPanels.patches.hint.runtime')
        : (materialized
            ? t('betaPanels.patches.hint.materialized')
            : t('betaPanels.patches.hint.frontend'));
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
        ...patches.filter((item) => !['applied', 'official-fixed', 'unsupported'].includes(item.status)).map((item) => escapeHtml(patchText(item, 'title'))),
        ...children.filter((child) => !(
            module.stateOf(child.id).state === 'ready'
            && (typeof child.isEnabled === 'function' ? child.isEnabled() : Boolean(module.getSettings?.()[child.id]?.enabled))
        )).map((child) => child.title),
    ];
    return `<div class="stmd-beta-line" id="stmd_patch_line">${hint}</div>
                            <details class="stmd-patch-details">
                                <summary id="stmd_patch_summary_${feature.id}">${t('betaPanels.patches.summary.title', { enabled: enabledItems, total: totalItems })}${fixedByUpstream ? t('betaPanels.patches.summary.fixedUpstream', { count: fixedByUpstream }) : ''}${unsupportedCount ? (body.stVersion ? t('betaPanels.patches.summary.unsupportedInRange', { count: unsupportedCount, version: body.stVersion }) : t('betaPanels.patches.summary.unsupported', { count: unsupportedCount })) : ''}${offNames.length ? `<span class="stmd-beta-summary-off">${t('betaPanels.patches.summary.off', { names: offNames.join(t('betaPanels.sep.list')) })}</span>` : ''}</summary>
                                ${rows}
                                ${childRows}
                            </details>`;
}

export function bindPatchesPanel(feature, module, panel) {
    const line = panel.querySelector('#stmd_patch_line') || panel.querySelector('#stmd_recover_patch_line');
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
            const ok = confirm(t('betaPanels.patches.confirmApply'));
            if (!ok) return;
        }
        setMessage(direction === 'apply' ? t('betaPanels.patches.applying') : t('betaPanels.patches.reverting'));
        let result = await module.fetchJson(`/api/plugins/tavern-tools/patches/${direction}`, {
            method: 'POST',
            body: JSON.stringify({ id }),
        });
        if (result.status !== 200 && Array.isArray(result.body?.conflicts) && result.body.conflicts.length) {
            const targets = result.body.conflicts.map((item) => item.target).filter(Boolean);
            const list = targets.slice(0, 8).map((target) => `  · ${target}`).join('\n');
            const more = targets.length > 8 ? t('betaPanels.patches.conflictMore', { count: targets.length }) : '';
            const ok = confirm(t('betaPanels.patches.conflictConfirm', { count: targets.length, list, more }));
            if (!ok) {
                setMessage(t('betaPanels.patches.conflictCancelled'));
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
                conflict: 'betaPanels.patches.reason.conflict',
                'version-gate': 'betaPanels.patches.reason.versionGate',
                'requires-disabled': 'betaPanels.patches.reason.requiresDisabled',
                'modified-externally': 'betaPanels.patches.reason.modifiedExternally',
                'missing-backup': 'betaPanels.patches.reason.missingBackup',
            };
            const key = result.body?.reason;
            const extra = key === 'requires-disabled'
                ? t('betaPanels.patches.parenthesized', { text: (result.body?.blocked || []).map((item) => item.id).join(t('betaPanels.sep.list')) })
                : (result.body?.errors?.length ? t('betaPanels.patches.errorDetail', { reason: result.body.errors[0].reason || '', target: result.body.errors[0].target || '' }) : '');
            const reason = reasonMap[key] ? t(reasonMap[key]) : (`${key || ''}${extra}` || `HTTP ${result.status}`);
            setMessage(t('betaPanels.patches.failed', { reason }));
            return;
        }
        if (result.body?.materialized) {
            const list = direction === 'apply' ? (result.body.changed || []) : (result.body.restored || []);
            setMessage(t('betaPanels.patches.updatedFiles', { count: list.length }));
        } else {
            setMessage(direction === 'apply'
                ? t('betaPanels.patches.appliedHunks', { count: result.body?.changedHunks ?? 0 })
                : t('betaPanels.patches.revertedHunks', { count: result.body?.changedHunks ?? 0 }));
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
                if (line) line.textContent = enabled ? t('betaPanels.patches.enabling') : t('betaPanels.patches.disabling');
                const result = await module.fetchJson('/api/plugins/tavern-tools/runtime-patches/toggle', {
                    method: 'POST',
                    body: JSON.stringify({ id, enabled }),
                });
                if (result.status !== 200) {
                    input.checked = !enabled;
                    if (line) line.textContent = t('betaPanels.patches.failed', { reason: result.body?.reason || `HTTP ${result.status}` });
                    return;
                }
                const needsRestart = result.body?.needsRestart === true;
                if (line) {
                    line.textContent = enabled
                        ? (needsRestart ? t('betaPanels.patches.enabledRestart') : t('betaPanels.patches.enabledReload'))
                        : (needsRestart ? t('betaPanels.patches.disabledRestart') : t('betaPanels.patches.disabledReload'));
                }
                const chip = panel.querySelector(`.stmd-patch[data-patch="${id}"] .stmd-beta-chip`);
                if (chip) {
                    chip.textContent = enabled ? t('betaPanels.patch.status.applied') : t('betaPanels.patch.status.pending');
                    chip.dataset.tone = enabled ? 'ok' : 'off';
                }
                const span = wrap?.querySelector('span');
                if (span) span.textContent = (enabled ? t('betaPanels.patch.status.applied') : t('betaPanels.patch.status.pending')) + (needsRestart ? t('betaPanels.patches.restartSuffix') : '');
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
    const logoSymbol = String(body?.splash?.logoSymbol || '');
    const logoPreview = logoSymbol
        ? `<div id="stmd_logo_preview" style="width:96px;height:96px;display:flex;align-items:center;justify-content:center;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);"><span style="font-size:56px;line-height:1;font-weight:700;text-align:center;white-space:pre;">${escapeHtml(logoSymbol)}</span></div>`
        : `<img id="stmd_logo_preview" src="/img/stmd-logo.png?t=${stamp}" alt="${t('betaPanels.logo.alt')}"
                                    style="width:96px;height:96px;object-fit:contain;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);">`;
    return `${renderPatchesPanel(feature, module)}
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.logo.section')}</b></div>
                            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                                ${logoPreview}
                                <div>
                                    <div class="stmd-beta-note" id="stmd_logo_info">${logoSymbol ? t('betaPanels.logo.currentSymbol', { symbol: escapeHtml(logoSymbol) }) : (info.custom ? t('betaPanels.logo.currentCustom', { size: sizeKB }) : t('betaPanels.logo.currentDefault'))}</div>
                                    <div class="stmd-beta-actions">
                                        <button type="button" id="stmd_logo_upload">${t('betaPanels.image.upload')}</button>
                                        <button type="button" id="stmd_logo_reset">${t('betaPanels.logo.reset')}</button>
                                        <input type="file" id="stmd_logo_file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">
                                    </div>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_logo_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.logo.note')}</div>
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.logo.symbolSection')}</b></div>
                            <div class="stmd-beta-actions" style="align-items:center;flex-wrap:wrap;gap:6px;">
                                <input id="stmd_logo_symbol_input" class="text_pole" maxlength="24" value="${escapeHtml(logoSymbol)}"
                                    placeholder="${t('betaPanels.logo.symbolPlaceholder')}" style="width:12em;min-width:0;">
                                <button type="button" id="stmd_logo_symbol_save">${t('betaPanels.logo.symbolSave')}</button>
                                <button type="button" id="stmd_logo_symbol_clear">${t('betaPanels.logo.symbolClear')}</button>
                            </div>
                            <div class="stmd-beta-line" id="stmd_logo_symbol_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.logo.symbolNote')}</div>${renderSplashCustomPanel(body)}`;
}

/** 启动画面「旋转齿轮 / 初始化文字」两个自定义点的面板（后端 0.8.101+）。 */
function renderSplashCustomPanel(body) {
    const splash = body?.splash;
    if (!splash) return '';
    const gear = splash.gear || {};
    const gearKB = Math.max(1, Math.round((Number(gear.size) || 0) / 1024));
    const text = String(splash.text || '');
    const gearSpin = splash.gearSpin !== false;
    const gearSymbol = String(splash.gearSymbol || '');
    const logoSymbol = String(splash.logoSymbol || '');
    const layoutOf = (key) => {
        const item = splash.layout?.[key] || {};
        return {
            x: Number(item.x) || 0,
            y: Number(item.y) || 0,
            scale: Number.isFinite(Number(item.scale)) ? Number(item.scale) : 100,
        };
    };
    const previewBox = 'width:96px;height:96px;display:flex;align-items:center;justify-content:center;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);';
    const gearPreview = gearSymbol
        ? `<div id="stmd_gear_preview" aria-hidden="true" style="${previewBox}"><span class="${gearSpin ? 'fa-spin' : ''}" style="display:inline-block;font-size:2.5rem;line-height:1;opacity:.8;">${escapeHtml(gearSymbol)}</span></div>`
        : gear.custom
        ? `<img id="stmd_gear_preview" class="${gearSpin ? 'fa-spin' : ''}" src="${escapeHtml(gear.url || '/img/stmd-gear.png')}" alt="${t('betaPanels.gear.alt')}" style="width:96px;height:96px;object-fit:contain;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);">`
        : `<div id="stmd_gear_preview" aria-hidden="true" style="${previewBox}"><i class="fa-solid fa-gear fa-spin" style="font-size:2.5rem;opacity:.8;"></i></div>`;
    const logoPreviewInner = logoSymbol
        ? `<span style="font-size:72px;line-height:1;font-weight:700;white-space:pre;">${escapeHtml(logoSymbol)}</span>`
        : `<img src="/img/stmd-logo.png?t=${Number(body?.customLogo?.updatedAt) || 0}" alt="" style="width:min(150px, 50vw);height:auto;object-fit:contain;filter:drop-shadow(0 4px 8px rgba(0,0,0,.3));">`;
    const gearPreviewInner = gearSymbol
        ? `<span style="line-height:1;">${escapeHtml(gearSymbol)}</span>`
        : (gear.custom
            ? `<img src="${escapeHtml(gear.url || '/img/stmd-gear.png')}" alt="" style="display:block;width:100%;height:100%;object-fit:contain;">`
            : `<i class="fa-solid fa-gear" style="opacity:.85;font-size:inherit;"></i>`);
    const layoutRow = (key) => {
        const l = layoutOf(key);
        return `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0;">
            <span style="min-width:5em;font-weight:600;">${t(`betaPanels.layout.${key}`)}</span>
            <label>${t('betaPanels.layout.x')} <input type="number" id="stmd_layout_${key}_x" class="text_pole" min="-500" max="500" step="1" value="${l.x}" style="width:5.5em;"></label>
            <label>${t('betaPanels.layout.y')} <input type="number" id="stmd_layout_${key}_y" class="text_pole" min="-500" max="500" step="1" value="${l.y}" style="width:5.5em;"></label>
            <label>${t('betaPanels.layout.scale')} <input type="number" id="stmd_layout_${key}_scale" class="text_pole" min="10" max="400" step="5" value="${l.scale}" style="width:5.5em;"></label>
        </div>`;
    };
    return `
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.gear.section')}</b></div>
                            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
                                ${gearPreview}
                                <div>
                                    <div class="stmd-beta-note" id="stmd_gear_info">${gearSymbol ? t('betaPanels.gear.currentSymbol', { symbol: escapeHtml(gearSymbol) }) : (gear.custom ? t('betaPanels.gear.currentCustom', { size: gearKB }) : t('betaPanels.gear.currentDefault'))}</div>
                                    <div class="stmd-beta-actions">
                                        <button type="button" id="stmd_gear_upload">${t('betaPanels.image.upload')}</button>
                                        <button type="button" id="stmd_gear_reset">${t('betaPanels.gear.reset')}</button>
                                        <input type="file" id="stmd_gear_file" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">
                                    </div>
                                    <label class="checkbox_label" title="${t('betaPanels.gear.spinTitle')}">
                                        <input type="checkbox" id="stmd_gear_spin" ${gearSpin ? 'checked' : ''}>
                                        <span>${t('betaPanels.gear.spinLabel')}</span>
                                    </label>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_gear_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.gear.note')}</div>
                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.gear.symbolSection')}</b></div>
                            <div class="stmd-beta-actions" style="align-items:center;flex-wrap:wrap;gap:6px;">
                                <input id="stmd_gear_symbol_input" class="text_pole" maxlength="24" value="${escapeHtml(gearSymbol)}"
                                    placeholder="${t('betaPanels.gear.symbolPlaceholder')}" style="width:12em;min-width:0;">
                                <button type="button" id="stmd_gear_symbol_save">${t('betaPanels.gear.symbolSave')}</button>
                                <button type="button" id="stmd_gear_symbol_clear">${t('betaPanels.gear.symbolClear')}</button>
                            </div>
                            <div class="stmd-beta-line" id="stmd_gear_symbol_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.gear.symbolNote')}</div>

                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.splash.textSection')}</b></div>
                            <div style="display:flex;flex-direction:column;gap:6px;align-items:stretch;">
                                <textarea id="stmd_splash_text_input" class="text_pole" maxlength="120" rows="2"
                                    placeholder="${t('betaPanels.splash.textPlaceholder')}" style="width:100%;min-width:0;resize:vertical;">${escapeHtml(text)}</textarea>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_splash_text_save">${t('betaPanels.splash.saveText')}</button>
                                    <button type="button" id="stmd_splash_text_reset">${t('betaPanels.splash.resetText')}</button>
                                </div>
                            </div>
                            <div class="stmd-beta-line" id="stmd_splash_text_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.splash.textNote')}</div>
                            <div class="stmd-beta-note" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                ${t('betaPanels.splash.fullwidth.prompt')}
                                <button type="button" id="stmd_copy_fullwidth_space" title="${t('betaPanels.splash.fullwidth.title')}" aria-label="${t('betaPanels.splash.fullwidth.aria')}"
                                    style="font-family:monospace;line-height:1.25;padding:1px 8px;border-radius:4px;border:1px dashed currentColor;background:transparent;color:inherit;cursor:pointer;">&#12288;</button>
                                <span id="stmd_copy_fullwidth_space_line" aria-live="polite"></span>
                            </div>

                            <div class="stmd-beta-line" style="margin-top:10px;"><b>${t('betaPanels.layout.section')}</b></div>
                            <div class="stmd-beta-note">${t('betaPanels.layout.preview')}</div>
                            <div id="stmd_splash_preview_wrap" style="width:100%;display:flex;justify-content:center;">
                                <div id="stmd_splash_preview" style="position:relative;overflow:hidden;border-radius:10px;border:1px solid rgba(128,128,128,.3);background:rgba(128,128,128,.08);">
                                    <div id="stmd_splash_stage" style="position:absolute;left:0;top:0;transform-origin:top left;width:100vw;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4rem;">
                                        <div id="stmd_preview_logo" style="display:flex;align-items:center;justify-content:center;line-height:1;">${logoPreviewInner}</div>
                                        <div id="stmd_preview_gear" class="${gearSpin ? 'fa-spin' : ''}" style="display:flex;align-items:center;justify-content:center;line-height:1;font-size:3em;width:2em;height:2em;">${gearPreviewInner}</div>
                                        <div id="stmd_preview_text" style="margin:0;text-align:center;white-space:pre-line;font-size:1.25rem;font-weight:500;opacity:.9;letter-spacing:0.02em;line-height:normal;">${escapeHtml(text || t('betaPanels.layout.previewDefaultText'))}</div>
                                    </div>
                                </div>
                            </div>
                            <div class="stmd-beta-note">${t('betaPanels.layout.previewNote')}</div>
                            ${layoutRow('logo')}
                            ${layoutRow('gear')}
                            ${layoutRow('text')}
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_layout_save">${t('betaPanels.layout.save')}</button>
                                <button type="button" id="stmd_layout_reset">${t('betaPanels.layout.reset')}</button>
                            </div>
                            <div class="stmd-beta-line" id="stmd_layout_line"></div>
                            <div class="stmd-beta-note">${t('betaPanels.layout.note')}</div>`;
}

/** 读用户选的图片文件成 data URL。 */
function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(reader.error || new Error(t('betaPanels.image.readFailed')));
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
    if (dataUrl.length > 24 * 1024 * 1024) throw new Error(t('betaPanels.image.tooLargePng'));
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
            setLine(t('betaPanels.image.unsupported'));
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            setLine(t('betaPanels.image.tooBig'));
            return;
        }
        setLine(t('betaPanels.image.processing'));
        try {
            const dataUrl = await imageFileToDataUrl(file);
            setLine(t('betaPanels.image.uploading'));
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-logo', {
                method: 'POST',
                body: JSON.stringify({ dataUrl }),
                timeoutMs: 60000,
            });
            if (result.status !== 200 || result.body?.ok !== true) {
                throw new Error(result.body?.reason || `HTTP ${result.status}`);
            }
            await module.probe(feature);
            setLine(t('betaPanels.logo.uploaded'));
        } catch (error) {
            setLine(t('betaPanels.image.uploadFailed', { message: error?.message || error }));
        }
    });
    reset?.addEventListener('click', async () => {
        setLine(t('betaPanels.logo.restoring'));
        try {
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-logo', {
                method: 'POST',
                body: JSON.stringify({ action: 'reset' }),
                timeoutMs: 30000,
            });
            if (result.status !== 200 || result.body?.ok !== true) throw new Error(result.body?.reason || `HTTP ${result.status}`);
            await module.probe(feature);
            setLine(t('betaPanels.logo.resetDone'));
        } catch (error) {
            setLine(t('betaPanels.image.restoreFailed', { message: error?.message || error }));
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
            setGearLine(t('betaPanels.image.unsupported'));
            return;
        }
        if (file.size > 12 * 1024 * 1024) {
            setGearLine(t('betaPanels.image.tooBig'));
            return;
        }
        setGearLine(t('betaPanels.image.processing'));
        try {
            const dataUrl = await imageFileToDataUrl(file);
            setGearLine(t('betaPanels.image.uploading'));
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-gear', {
                method: 'POST',
                body: JSON.stringify({ dataUrl }),
                timeoutMs: 60000,
            });
            if (result.status !== 200 || result.body?.ok !== true) {
                throw new Error(result.body?.reason || `HTTP ${result.status}`);
            }
            await module.probe(feature);
            setGearLine(t('betaPanels.gear.uploaded'));
        } catch (error) {
            setGearLine(t('betaPanels.image.uploadFailed', { message: error?.message || error }));
        }
    });
    gearReset?.addEventListener('click', async () => {
        setGearLine(t('betaPanels.gear.restoring'));
        try {
            const result = await module.fetchJson('/api/plugins/tavern-tools/custom-gear', {
                method: 'POST',
                body: JSON.stringify({ action: 'reset' }),
                timeoutMs: 30000,
            });
            if (result.status !== 200 || result.body?.ok !== true) throw new Error(result.body?.reason || `HTTP ${result.status}`);
            await module.probe(feature);
            setGearLine(t('betaPanels.gear.resetDone'));
        } catch (error) {
            setGearLine(t('betaPanels.image.restoreFailed', { message: error?.message || error }));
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
            setLine(t('betaPanels.image.saveFailed', { message: error?.message || error }));
        }
    };

    // Logo / 齿轮的符号模式：留空保存 = 回退到图片，没有图片就是默认字形。
    const bindSplashSymbol = (kind, inputId, saveId, clearId, lineId) => {
        const input = panel.querySelector('#' + inputId);
        if (!input) return;
        const status = panel.querySelector('#' + lineId);
        const setLine = (text) => { if (status) status.textContent = text; };
        const readChars = () => Array.from(String(input.value || '').replace(/[\r\n]+/g, ' ').trim());
        const save = async () => {
            if (readChars().length > 12) {
                setLine(t(`betaPanels.${kind}.symbolTooLong`));
                return;
            }
            const symbol = readChars().join('');
            input.value = symbol;
            setLine(t(`betaPanels.${kind}.symbolSaving`));
            await saveSplashSettings({ [`${kind}Symbol`]: symbol }, setLine,
                symbol ? t(`betaPanels.${kind}.symbolSaved`) : t(`betaPanels.${kind}.symbolCleared`));
        };
        panel.querySelector('#' + saveId)?.addEventListener('click', save);
        panel.querySelector('#' + clearId)?.addEventListener('click', async () => {
            input.value = '';
            setLine(t(`betaPanels.${kind}.symbolSaving`));
            await saveSplashSettings({ [`${kind}Symbol`]: '' }, setLine, t(`betaPanels.${kind}.symbolCleared`));
        });
    };
    bindSplashSymbol('logo', 'stmd_logo_symbol_input', 'stmd_logo_symbol_save', 'stmd_logo_symbol_clear', 'stmd_logo_symbol_line');
    bindSplashSymbol('gear', 'stmd_gear_symbol_input', 'stmd_gear_symbol_save', 'stmd_gear_symbol_clear', 'stmd_gear_symbol_line');

    // 启动画面三项的 X/Y 偏移（px）与缩放（%）：数字输入 + 顶部示意预览，保存前不发请求。
    const layoutInputs = {};
    const clampLayout = (el, min, max, fallback) => {
        const raw = String(el?.value ?? '').trim();
        if (raw === '') return fallback;
        const value = Number(raw);
        return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
    };
    for (const key of ['logo', 'gear', 'text']) {
        layoutInputs[key] = {
            x: panel.querySelector(`#stmd_layout_${key}_x`),
            y: panel.querySelector(`#stmd_layout_${key}_y`),
            scale: panel.querySelector(`#stmd_layout_${key}_scale`),
        };
    }
    const readLayout = () => {
        const out = {};
        for (const key of ['logo', 'gear', 'text']) {
            const inputs = layoutInputs[key];
            out[key] = {
                x: Math.round(clampLayout(inputs.x, -500, 500, 0)),
                y: Math.round(clampLayout(inputs.y, -500, 500, 0)),
                scale: Math.round(clampLayout(inputs.scale, 10, 400, 100)),
            };
        }
        return out;
    };
    const applySplashPreview = () => {
        const layout = readLayout();
        for (const key of ['logo', 'gear', 'text']) {
            const el = panel.querySelector('#stmd_preview_' + key);
            if (!el) continue;
            const item = layout[key];
            el.style.translate = `${item.x}px ${item.y}px`;
            el.style.scale = String(item.scale / 100);
        }
    };
    // 示意用当前浏览器视口的真实宽高来画，再整体等比缩到面板能放下的尺寸——不是固定 220px 的假比例。
    const previewWrap = panel.querySelector('#stmd_splash_preview_wrap');
    const previewViewport = panel.querySelector('#stmd_splash_preview');
    const previewStage = panel.querySelector('#stmd_splash_stage');
    const fitSplashPreview = () => {
        const width = previewWrap?.clientWidth || 0;
        if (!width || !previewViewport || !previewStage) return;
        const vw = Math.max(1, window.innerWidth);
        const vh = Math.max(1, window.innerHeight);
        // 实测启动遮罩时 body 字号是 15px（fa-3x = 3em → 45px，方框 90px）；加载完成后
        // 酒馆会按字体缩放把 body 调小（这台是 11.25px），预览时已读不到启动瞬时值。
        // 所以这里固定用启动瞬时基准 15px，别用加载后的 body 字号 / 面板里的 em。
        const gearPreview = panel.querySelector('#stmd_preview_gear');
        if (gearPreview) {
            const baseFont = 15;
            gearPreview.style.fontSize = `${baseFont * 3}px`;
            gearPreview.style.width = `${baseFont * 6}px`;
            gearPreview.style.height = `${baseFont * 6}px`;
        }
        const maxHeight = Math.min(480, Math.max(180, Math.round(vh * 0.55)));
        const scale = Math.min(width / vw, maxHeight / vh);
        previewViewport.style.width = `${Math.round(vw * scale)}px`;
        previewViewport.style.height = `${Math.round(vh * scale)}px`;
        previewStage.style.width = `${vw}px`;
        previewStage.style.height = `${vh}px`;
        previewStage.style.transform = `scale(${scale})`;
    };
    fitSplashPreview();
    if (typeof ResizeObserver !== 'undefined' && previewWrap) {
        const previewObserver = new ResizeObserver(() => {
            if (!previewWrap.isConnected) {
                previewObserver.disconnect();
                return;
            }
            fitSplashPreview();
        });
        previewObserver.observe(previewWrap);
    }
    const onPreviewResize = () => {
        if (!previewWrap?.isConnected) {
            window.removeEventListener('resize', onPreviewResize);
            return;
        }
        fitSplashPreview();
    };
    window.addEventListener('resize', onPreviewResize);
    for (const key of ['logo', 'gear', 'text']) {
        for (const axis of ['x', 'y', 'scale']) {
            layoutInputs[key][axis]?.addEventListener('input', applySplashPreview);
        }
    }
    applySplashPreview();
    const setLayoutLine = (text) => {
        const el = panel.querySelector('#stmd_layout_line');
        if (el) el.textContent = text;
    };
    panel.querySelector('#stmd_layout_save')?.addEventListener('click', async () => {
        const layout = readLayout();
        for (const key of ['logo', 'gear', 'text']) {
            for (const axis of ['x', 'y', 'scale']) {
                const input = layoutInputs[key][axis];
                if (input) input.value = String(layout[key][axis]);
            }
        }
        applySplashPreview();
        setLayoutLine(t('betaPanels.layout.saving'));
        await saveSplashSettings({ layout }, setLayoutLine, t('betaPanels.layout.saved'));
    });
    panel.querySelector('#stmd_layout_reset')?.addEventListener('click', async () => {
        for (const key of ['logo', 'gear', 'text']) {
            if (layoutInputs[key].x) layoutInputs[key].x.value = '0';
            if (layoutInputs[key].y) layoutInputs[key].y.value = '0';
            if (layoutInputs[key].scale) layoutInputs[key].scale.value = '100';
        }
        applySplashPreview();
        setLayoutLine(t('betaPanels.layout.saving'));
        await saveSplashSettings({ layout: readLayout() }, setLayoutLine, t('betaPanels.layout.resetDone'));
    });

    gearSpin?.addEventListener('change', async () => {
        setGearLine(gearSpin.checked ? t('betaPanels.gear.enabling') : t('betaPanels.gear.disabling'));
        await saveSplashSettings({ gearSpin: gearSpin.checked }, setGearLine,
            gearSpin.checked ? t('betaPanels.gear.enabled') : t('betaPanels.gear.disabled'));
    });
    panel.querySelector('#stmd_splash_text_save')?.addEventListener('click', async () => {
        const input = lineOf('stmd_splash_text_input');
        const value = String(input?.value || '').trim();
        if (value.length > 120) { setTextLine(t('betaPanels.splash.textTooLong')); return; }
        setTextLine(value ? t('betaPanels.splash.savingText') : t('betaPanels.splash.restoringText'));
        await saveSplashSettings({ text: value }, setTextLine,
            value ? t('betaPanels.splash.savedText') : t('betaPanels.splash.restoredDefaultText'));
    });
    panel.querySelector('#stmd_splash_text_reset')?.addEventListener('click', async () => {
        setTextLine(t('betaPanels.splash.restoringText'));
        await saveSplashSettings({ text: '' }, setTextLine, t('betaPanels.splash.restoredDefaultText'));
    });
    copySpace?.addEventListener('click', async () => {
        const status = lineOf('stmd_copy_fullwidth_space_line');
        const show = (text) => { if (status) status.textContent = text; };
        try {
            await navigator.clipboard.writeText('\u3000');
            show(t('betaPanels.splash.copiedSpace'));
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
                show(ok ? t('betaPanels.splash.copiedSpace') : t('betaPanels.splash.copySpaceFailed'));
            } catch {
                show(t('betaPanels.splash.copySpaceFailed'));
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
        id: 'gc',
        get label() { return t('betaPanels.ext.action.gc.label'); },
        get short() { return t('betaPanels.ext.action.gc.short'); },
        risk: 'safe',
        get desc() { return t('betaPanels.ext.action.gc.desc'); },
        estimate: (report) => extEst(report).gcMB,
    },
    {
        id: 'junk',
        get label() { return t('betaPanels.ext.action.junk.label'); },
        get short() { return t('betaPanels.ext.action.junk.short'); },
        risk: 'safe',
        get desc() { return t('betaPanels.ext.action.junk.desc'); },
        estimate: (report) => extEst(report).junkMB,
    },
    {
        id: 'nodeModules',
        get label() { return t('betaPanels.ext.action.nodeModules.label'); },
        get short() { return t('betaPanels.ext.action.nodeModules.short'); },
        risk: 'warn',
        get desc() { return t('betaPanels.ext.action.nodeModules.desc'); },
        estimate: (report) => extEst(report).nodeModulesMB,
    },
    {
        id: 'shallow',
        get label() { return t('betaPanels.ext.action.shallow.label'); },
        get short() { return t('betaPanels.ext.action.shallow.short'); },
        risk: 'danger',
        get desc() { return t('betaPanels.ext.action.shallow.desc'); },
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
        ? (report ? t('betaPanels.ext.sizeProbeFailed') : (extState.scanning ? t('betaPanels.ext.scanning') : t('betaPanels.ext.notScanned')))
        : extMb(size);
    const title = total === null ? '' : t('betaPanels.ext.sizeTitle', { total: extMb(total), safe: extMb(safe) });
    return `
                                <div class="stmd-ext-item${open ? ' is-open' : ''}" data-ext-item="${escapeHtml(item.name)}">
                                    <label class="stmd-ext-pick" title="${t('betaPanels.ext.selectTitle')}">
                                        <input type="checkbox" data-ext-pick="${escapeHtml(item.name)}"${picked ? ' checked' : ''}>
                                    </label>
                                    <button type="button" class="stmd-ext-head" data-ext-head="${escapeHtml(item.name)}" aria-expanded="${open ? 'true' : 'false'}">
                                        <span class="stmd-ext-name">${escapeHtml(item.name)}</span>
                                        <span class="stmd-ext-scope">${escapeHtml(extensionScopeText(item.scope))}</span>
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
            ? `<div class="stmd-ext-line">${t('betaPanels.ext.scanningDetail')}</div>`
            : `<div class="stmd-ext-line">${t('betaPanels.ext.notScannedHint')}</div>`;
    }
    if (report.ok !== true) {
        return `<div class="stmd-ext-line stmd-ext-fail">${t('betaPanels.ext.probeFailed', { reason: escapeHtml(report.reason || t('betaPanels.ext.unknownReason')) })}</div>`;
    }
    const parts = report.parts || {};
    const est = extEst(report);
    const estimates = EXT_ACTIONS.map((action) => {
        const value = Number(action.estimate(report) || 0);
        return `<div class="stmd-ext-est${value > 0 ? '' : ' is-dim'}"><span>${action.short}</span><b>${value > 0 ? `~${extMb(value)}` : '—'}</b></div>`;
    }).join('');
    const junk = (report.junkExamples || []).slice(0, 4).map(escapeHtml).join(t('betaPanels.sep.list'));
    const where = report.isRepo
        ? (report.branch ? t('betaPanels.ext.branch', { branch: escapeHtml(report.branch) }) : t('betaPanels.ext.gitRepo'))
        : t('betaPanels.ext.notGit');
    const git = report.git
        ? t('betaPanels.ext.gitDetail', {
            loose: extMb((report.git.sizeKB || 0) / 1024),
            count: report.git.count ?? '?',
            packed: extMb((report.git.inPackKB || 0) / 1024),
        })
        : '';
    const shallowNote = report.git?.shallow ? t('betaPanels.ext.shallowNote') : '';
    const lastClean = cleaned
        ? `<div class="stmd-ext-line stmd-ext-cleaned">${t('betaPanels.ext.lastClean', { size: extMb(cleaned.savedMB) })}`
            + `${(cleaned.results || []).map((row) => `${row.ok ? '✓' : '✗'} ${escapeHtml(row.action)} ${escapeHtml(row.detail || '')}`).join(t('betaPanels.sep.semicolon'))}</div>`
        : '';
    return `
                                        <div class="stmd-ext-bars">
                                            <div><span>${t('betaPanels.ext.source')}</span><b>${extMb(parts.sourceMB)}</b></div>
                                            <div><span>${t('betaPanels.ext.gitHistory')}</span><b>${extMb(parts.gitMB)}</b></div>
                                            <div><span>${t('betaPanels.ext.depsCache')}</span><b>${extMb(parts.nodeModulesMB)}</b></div>
                                            <div><span>${t('betaPanels.ext.junkFiles')}</span><b>${extMb(parts.junkMB)}</b></div>
                                        </div>
                                        <div class="stmd-ext-line">${t('betaPanels.ext.filesLine', { count: report.files ?? '?', where: `${where}${git}` })}</div>
                                        <div class="stmd-ext-line stmd-ext-safe-line">${t('betaPanels.ext.safeLine', { size: extMb(est.safeMB), shallowNote })}</div>
                                        <div class="stmd-ext-est-grid">${estimates}</div>
                                        ${junk ? `<div class="stmd-ext-line stmd-ext-junk">${t('betaPanels.ext.junkExamples', { examples: junk })}</div>` : ''}
                                        ${lastClean}`;
}

// ── 角色卡去重面板 ────────────────────────────────────────
export function renderDedupePanel(feature, module) {
    const body = module.stateOf(feature.id).body || {};
    return `
                            <div class="stmd-beta-line" id="stmd_dedupe_line">${body.cards ? t('betaPanels.dedupe.cardsLine', { count: body.cards, size: Number(body.totalMB ?? 0).toFixed(1) }) : ''}</div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_dedupe_compare">${t('betaPanels.dedupe.compare')}</button>
                                <button type="button" id="stmd_dedupe_clean">${t('betaPanels.dedupe.clean')}</button>
                            </div>
                            <label class="stmd-dedupe-auto">
                                <input type="checkbox" id="stmd_dedupe_auto"${body.auto ? ' checked' : ''}>
                                <span>${t('betaPanels.dedupe.auto')}</span>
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
        setLine(t('betaPanels.dedupe.comparing'));
        const result = await post('/api/plugins/tavern-tools/maintenance/dedupe', { compare: true });
        if (result.status !== 200) { module.setState(feature, classifyHttp(result.status)); return; }
        const report = result.body?.report;
        if (!report) { setLine(t('betaPanels.dedupe.compareFailed')); return; }
        const names = (report.differentCards || []).slice(0, 3).map((item) => item.name).join(t('betaPanels.sep.list'));
        setLine(t('betaPanels.dedupe.resultIdentical', { count: report.identical ?? 0 })
            + t('betaPanels.dedupe.resultDifferent', { count: report.different ?? 0, skipped: names ? t('betaPanels.dedupe.skippedNames', { names }) : '' })
            + t('betaPanels.dedupe.resultSingle', { count: report.single ?? 0 }));
    });

    panel.querySelector('#stmd_dedupe_clean')?.addEventListener('click', async () => {
        const ok = confirm(t('betaPanels.dedupe.confirmClean'));
        if (!ok) return;
        setLine(t('betaPanels.dedupe.cleaning'));
        const result = await post('/api/plugins/tavern-tools/maintenance/dedupe', { keep: 'chara', scope: 'all' });
        if (result.status !== 200) { module.setState(feature, classifyHttp(result.status)); return; }
        const report = result.body?.report;
        if (!report) { setLine(result.body?.output || t('betaPanels.dedupe.cleanNoReport')); return; }
        setLine(t('betaPanels.dedupe.cleanedLine', { deduped: report.deduped ?? 0, skipped: report.skippedDifferentCount ?? 0, saved: report.savedMB ?? 0 }));
        await module.probe(feature);
    });

    panel.querySelector('#stmd_dedupe_auto')?.addEventListener('change', async (event) => {
        const enabled = Boolean(event.target.checked);
        const result = await post('/api/plugins/tavern-tools/maintenance/auto', { enabled });
        if (result.status !== 200) {
            event.target.checked = !enabled;
            setLine(t('betaPanels.dedupe.toggleFailed'));
            return;
        }
        setLine(enabled
            ? t('betaPanels.dedupe.autoOn')
            : t('betaPanels.dedupe.autoOff'));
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
                                <button type="button" id="stmd_ext_scan_all">${t('betaPanels.ext.scanAll')}</button>
                                <button type="button" id="stmd_ext_all">${t('betaPanels.ext.selectAll')}</button>
                                <button type="button" id="stmd_ext_invert">${t('betaPanels.ext.invert')}</button>
                                <span class="stmd-ext-sort" role="group" aria-label="${t('betaPanels.ext.sortLabel')}">
                                    <button type="button" data-ext-sort="total" aria-pressed="${extState.sort === 'total'}" class="${extState.sort === 'total' ? 'is-on' : ''}">${t('betaPanels.ext.sortTotal')}</button>
                                    <button type="button" data-ext-sort="safe" aria-pressed="${extState.sort === 'safe'}" class="${extState.sort === 'safe' ? 'is-on' : ''}">${t('betaPanels.ext.sortSafe')}</button>
                                </span>
                                <button type="button" class="stmd-ext-toggle" id="stmd_ext_toggle" aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="stmd_ext_collapsible" title="${t('betaPanels.ext.toggleTitle')}">
                                    <span class="stmd-ext-toggle-caret" aria-hidden="true">${collapsed ? '▸' : '▾'}</span><span class="stmd-ext-hint" id="stmd_ext_hint"></span>
                                </button>
                            </div>
                            <div class="stmd-ext-collapsible" id="stmd_ext_collapsible"${collapsed ? ' hidden' : ''}>
                                <div class="stmd-beta-line" id="stmd_ext_note"></div>
                                <div class="stmd-ext-list" id="stmd_ext_list"></div>
                                <div class="stmd-ext-actions">${actionsHtml}</div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_ext_run" disabled>${t('betaPanels.ext.cleanSelected')}</button>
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
        const count = t('betaPanels.ext.count', { count: extState.list.length });
        if (extState.collapsed) {
            hintEl.textContent = count;
            return;
        }
        const scanned = [...extState.reports.values()].filter((report) => report?.ok === true);
        const total = scanned.reduce((sum, report) => sum + Number(report.totalMB || 0), 0);
        const pickedMB = [...extState.selected].reduce((sum, name) => sum + (extMetric(name) || 0), 0);
        const parts = [count];
        if (scanned.length) parts.push(t('betaPanels.ext.hintScanned', { count: scanned.length, total: extMb(total) }));
        if (extState.selected.size) {
            const metricLabel = extState.sort === 'safe' ? t('betaPanels.ext.metricSavings') : t('betaPanels.ext.metricTotal');
            parts.push(t('betaPanels.ext.hintSelected', { count: extState.selected.size, metric: metricLabel, size: extMb(pickedMB) }));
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
            listEl.innerHTML = `<div class="stmd-beta-line">${t('betaPanels.ext.noList')}</div>`;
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
        if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = t('betaPanels.ext.scanning'); }
        note(t('betaPanels.ext.preparing'));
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
                        : { ok: false, reason: result.status ? `HTTP ${result.status}` : t('betaPanels.ext.noBackendTimeout') };
                } catch (error) {
                    report = { ok: false, reason: String(error?.message || error) };
                }
                extState.reports.set(name, report);
                extState.done += 1;
                note(t('betaPanels.ext.scanProgress', { done: extState.done, total: extState.total, name }));
                renderList();
            }
        };
        // 并发 3：串行扫二十几个太慢；全并发会把酒馆的同步目录遍历挤成一条长队
        await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));
        extState.scanning = false;
        if (scanBtn) { scanBtn.disabled = false; scanBtn.textContent = t('betaPanels.ext.rescan'); }
        const reports = [...extState.reports.values()];
        const failed = reports.filter((report) => report?.ok !== true).length;
        const total = reports.reduce((sum, report) => sum + (report?.ok === true ? Number(report.totalMB || 0) : 0), 0);
        const sortLabel = extState.sort === 'safe' ? t('betaPanels.ext.sortSafe') : t('betaPanels.ext.sortTotal');
        note(failed
            ? t('betaPanels.ext.scanDone', { success: reports.length - failed, failed, total: extMb(total), sort: sortLabel })
            : t('betaPanels.ext.scanDoneNoFail', { success: reports.length, total: extMb(total), sort: sortLabel }));
        renderList();
    };

    const cleanSelected = async () => {
        const names = [...extState.selected];
        const actions = checkedActions();
        if (!names.length) { alert(t('betaPanels.ext.selectExtFirst')); return; }
        if (!actions.length) { alert(t('betaPanels.ext.selectActionFirst')); return; }
        const picked = EXT_ACTIONS.filter((action) => actions.includes(action.id));
        const estimate = names.reduce((sum, name) => {
            const report = extState.reports.get(name);
            if (report?.ok !== true) return sum;
            return sum + picked.reduce((inner, action) => inner + Number(action.estimate(report) || 0), 0);
        }, 0);
        const lines = names.map((name) => t('betaPanels.ext.cleanItem', {
            name,
            size: extTotal(name) === null ? t('betaPanels.ext.notScanned') : extMb(extTotal(name)),
        }));
        const actionsText = picked.map((action) => `· ${action.label}\n  ${action.risk === 'danger' ? '⚠ ' : ''}${action.desc}`).join('\n');
        const first = confirm(t('betaPanels.ext.confirmClean', {
            count: names.length,
            list: lines.join('\n'),
            actions: actionsText,
            estimate: extMb(estimate),
        }));
        if (!first) return;
        if (picked.some((action) => action.risk !== 'safe')) {
            const second = confirm(t('betaPanels.ext.confirmDanger'));
            if (!second) return;
        }
        updateRun();
        let saved = 0;
        const problems = [];
        for (let index = 0; index < names.length; index += 1) {
            const name = names[index];
            note(t('betaPanels.ext.cleaningProgress', { index: index + 1, total: names.length, name }));
            const result = await module.fetchJson('/api/plugins/tavern-tools/extensions/clean', {
                method: 'POST',
                body: JSON.stringify({ name, actions, dryRun: false }),
            });
            if (result.status !== 200) {
                problems.push(t('betaPanels.ext.problemItem', { name, reason: result.status ? `HTTP ${result.status}` : t('betaPanels.ext.noBackend') }));
                continue;
            }
            const body = result.body || {};
            saved += Number(body.savedMB || 0);
            if (body.ok !== true) {
                const bad = (body.results || []).filter((row) => !row.ok).map((row) => t('betaPanels.ext.actionFailed', { action: row.action, detail: row.detail }));
                problems.push(t('betaPanels.ext.problemItem', { name, reason: bad.join(t('betaPanels.sep.semicolon')) || t('betaPanels.ext.someActionsFailed') }));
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
            ? t('betaPanels.ext.cleanFinishedProblems', { saved: extMb(saved), count: problems.length, problems: problems.join(t('betaPanels.sep.semicolon')) })
            : t('betaPanels.ext.cleanFinished', { count: names.length, saved: extMb(saved) }));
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
                ? t('betaPanels.ext.sortNoteSafe')
                : t('betaPanels.ext.sortNoteTotal'));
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
        if (scanBtn) { scanBtn.disabled = true; scanBtn.textContent = t('betaPanels.ext.scanning'); }
        note(t('betaPanels.ext.previousScanRunning'));
    } else if (extState.reports.size) {
        note(t('betaPanels.ext.previousScanResult'));
        if (scanBtn) scanBtn.textContent = t('betaPanels.ext.rescan');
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
    const where = current.detached ? `tag ${escapeHtml(current.tag || '?')}` : t('betaPanels.tavern.branch', { branch: escapeHtml(current.branch || '?') });
    const latestBase = body.latest ? escapeHtml(body.latest) : t(body.tagsError ? 'betaPanels.tavern.notFound' : 'betaPanels.tavern.unknown');
    const latestLabel = body.tagsPending ? t('betaPanels.tavern.checking')
        : latestBase + (body.tagsRefreshing ? t('betaPanels.tavern.refreshingSuffix') : '');
    const options = tags
        .map((tag) => `<option value="${escapeHtml(tag)}"${tag === current.version ? ' selected' : ''}>${escapeHtml(tag)}${tag === body.latest ? t('betaPanels.tavern.latestTagSuffix') : ''}</option>`)
        .join('');
    return `<div class="stmd-beta-line">
        ${t('betaPanels.tavern.currentLine', { version: escapeHtml(current.version || '?'), where, commit: escapeHtml(current.commit || '?'), latest: latestLabel })}
    </div>
    <div class="stmd-beta-line stmd-tavern-pick">
        <select id="stmd_tavern_tag" class="text_pole"${options ? '' : ' disabled'}>
            ${options || `<option value="">${t('betaPanels.tavern.emptyOption', { text: body.tagsPending || body.tagsRefreshing ? t('betaPanels.tavern.tagsLoading') : t('betaPanels.tavern.noTags') })}</option>`}
        </select>
        <button type="button" data-tavern-upgrade="selected"${options ? '' : ' disabled'}>${t('betaPanels.tavern.upgradeSelected')}</button>
    </div>
    <div class="stmd-beta-line stmd-beta-action-line" id="stmd_beta_${feature.id}_line"></div>
    <div class="stmd-beta-actions">
        <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">${t('betaPanels.tavern.reloadPage')}</button>
        <button type="button" data-tavern-upgrade="latest">${t('betaPanels.tavern.upgradeLatest')}</button>
        <button type="button" data-tavern-upgrade="release">${t('betaPanels.tavern.trackRelease')}</button>
        <button type="button" data-tavern-refresh>${t('betaPanels.tavern.recheck')}</button>
    </div>`;
}

export function bindTavernUpdatePanel(feature, module, panel) {
    // 酒馆本体升级完成后显示的「刷新页面」也走缓存刷新
    panel.querySelector(`#stmd_beta_${feature.id}_reload`)?.addEventListener('click', () => { void reloadWithCacheRefresh(); });
    const upgrade = (kind, ref) => {
        const confirmText = kind === 'tag'
            ? t('betaPanels.tavern.confirmTag', { ref })
            : t('betaPanels.tavern.confirmBranch', { ref });
        return module.runAction(feature, {
            label: kind === 'tag' ? t('betaPanels.tavern.upgradeLabel', { ref }) : t('betaPanels.tavern.switchLabel', { ref }),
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
        button.textContent = t('betaPanels.tavern.checkingShort');
        module._tavernRecheckTries = 0;
        module.renderLine(feature, t('betaPanels.tavern.queryingLatest'));
        await module.probe(feature);
        const after = module.stateOf(feature.id);
        // probe 结束后如果拿到了新数据，面板已经被重画（按钮、提示行都是新节点），要重新找。
        const freshButton = document.querySelector(`#stmd_beta_${feature.id}_panel [data-tavern-refresh]`);
        if (freshButton) {
            freshButton.disabled = false;
            freshButton.textContent = t('betaPanels.tavern.recheck');
        }
        if (after.state === 'ready') {
            const body = after.body || {};
            module.renderLine(feature, (body.tagsPending || body.tagsRefreshing)
                ? t('betaPanels.tavern.tagsStillLoading')
                : t('betaPanels.tavern.checked', { latest: body.latest || t('betaPanels.tavern.unknown') }));
        }
    });
}
