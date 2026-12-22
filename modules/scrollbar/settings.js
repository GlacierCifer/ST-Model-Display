import { showToast, escapeHtml } from './deps.js';
import { t } from '../shared/messages.js';

const SHAPE_LABEL_KEYS = {
    bar: 'scrollbarSettings.shape.bar',
    text: 'scrollbarSettings.shape.textShort',
    image: 'scrollbarSettings.shape.image',
    svg: 'scrollbarSettings.shape.svg',
};
function shapeLabel(shape) {
    return t(SHAPE_LABEL_KEYS[shape] || SHAPE_LABEL_KEYS.bar);
}

/** 从 Scrollbar.js 拆出：settings。成员在门面里合并成同一个对象，this 指向不变。 */
export const settingsMethods = {
    /** 预览：真实可滚动的输入框 + 自绘条，滚动时实时更新并按模式淡出 */
    renderPreview(forceVisible = false) {
        const box = document.querySelector('.stmd-preview-box');
        const text = document.getElementById('stmd_sb_preview_text');
        const bar = document.getElementById('stmd_sb_preview_bar');
        const thumb = document.getElementById('stmd_sb_preview_thumb');
        if (!box || !text || !bar || !thumb) return;

        const s = this.getSettings();
        const { r, g, b } = this.getColorRgb();
        const a = Math.min(Math.max(Number(s.mode === 'fade' ? s.fadeAlpha : s.alpha) || 0, 0.02), 1);
        const rgba = `rgba(${r}, ${g}, ${b}, ${a})`;
        const barW = Math.min(Math.max(Number(s.width) || 6, 2), 20);
        const contentW = Math.min(Math.max(Number(s.contentW) || 0, 0), 400);
        const contentH = Math.min(Math.max(Number(s.contentH) || 0, 0), 4000);
        const sizeUnit = s.sizeUnit === 'px' ? 'px' : 'x';
        const rawSize = Number(s.size);
        const size = sizeUnit === 'px'
            ? Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 12, 4), 400)
            : Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 1, 0.1), 40);
        const w = contentW > 0 ? contentW : barW;
        const radius = Math.min(Math.max(Number.isFinite(Number(s.radius)) ? Number(s.radius) : 999, 0), 999);
        const offset = Math.min(Math.max(Number(s.thumbOffset) || 0, -200), 200);
        const side = s.side === 'left' ? 'left' : 'right';
        const shape = ['bar', 'text', 'image', 'svg'].includes(s.shape) ? s.shape : 'bar';
        const isMaterial = shape !== 'bar';
        const hollow = !!s.hollow && shape === 'bar';

        const boxH = box.clientHeight;

        // 预览必须跟着「当前选中的模式」走：
        //   系统 → 预览框里就是它自己的原生条（按当前颜色上色），不画自绘条
        //   自绘 → 藏掉原生条，画自绘条
        if (s.mode === 'fade') {
            text.style.setProperty('scrollbar-width', 'thin', 'important');
            text.style.setProperty('scrollbar-color', `${rgba} transparent`, 'important');
            bar.style.display = 'none';
            return;
        }
        text.style.setProperty('scrollbar-width', 'none', 'important');
        text.style.setProperty('scrollbar-color', 'auto', 'important');
        bar.style.display = '';

        const scrollable = text.scrollHeight - text.clientHeight;
        const ratio = scrollable > 0 ? Math.min(Math.max(text.scrollTop / scrollable, 0), 1) : 0;
        // 与 _measure 保持一致：最短长度 = max(设置值, 滑块自身宽度)
        const minLen = Math.min(Math.max(Number(s.minLen) || 24, 4), Math.max(boxH, 4));
        const baseH = contentH > 0 ? contentH : Math.max(24, Math.round(boxH * (text.clientHeight / Math.max(text.scrollHeight, 1))));
        const baseW = contentW > 0 ? contentW : w;
        // 字号 = 素材宽度（px 单位直接用像素，倍率按 12px 基准）
        const fontPx = sizeUnit === 'px' ? Math.min(Math.max(size, 4), 200) : Math.min(Math.max(size * 12, 4), 200);
        let matW = baseW;
        let rawThumbH = baseH;
        if (shape === 'text') {
            // 材质形状：盒子 = 素材本身（宽度由字号决定，不再被条宽/最短长度约束）
            matW = Math.ceil(fontPx) + 2;
            rawThumbH = baseH;
        } else if (isMaterial) {
            if (sizeUnit === 'px') {
                matW = Math.min(Math.max(size, 4), 400);
                const aspect = this._materialAspect(s) || (baseW > 0 && baseH > 0 ? baseW / baseH : 1);
                rawThumbH = matW / aspect;
            } else {
                rawThumbH = baseH * size;
                matW = Math.max(1, baseW * size);
            }
        }
        const thumbH = isMaterial
            ? Math.min(Math.max(rawThumbH, 8), boxH)
            : Math.min(Math.max(rawThumbH, minLen, Math.round(matW)), boxH);
        const barPixelW = Math.max(barW, Math.round(matW));

        bar.style.width = barPixelW + 'px';
        // 同步真实渲染的「贴左/贴右」：以前只写 right，选贴左预览仍在右边
        if (side === 'left') {
            bar.style.left = offset + 'px';
            bar.style.right = 'auto';
        } else {
            bar.style.right = (-offset) + 'px';
            bar.style.left = 'auto';
        }
        bar.style.top = Math.round(Math.max(0, boxH - thumbH) * ratio) + 'px';
        bar.style.height = thumbH + 'px';

        thumb.style.cssText = '';
        thumb.style.fontStyle = 'normal';
        thumb.style.width = '100%';
        thumb.style.height = '100%';
        thumb.style.boxSizing = 'border-box';
        // 材质（文字/图片/SVG）：无底色、无描边、无圆角 —— 和 _shadowCss 一致
        thumb.style.borderRadius = isMaterial ? '0' : radius + 'px';
        thumb.style.fontSize = fontPx + 'px';
        thumb.style.background = hollow ? 'transparent' : rgba;
        thumb.style.border = hollow ? `1px solid ${rgba}` : '0';
        thumb.textContent = '';
        thumb.innerHTML = '';

        if (shape === 'text') {
            thumb.style.background = 'transparent';
            thumb.style.border = '0';
            thumb.style.display = 'flex';
            thumb.style.alignItems = 'center';
            thumb.style.justifyContent = s.textAlign === 'left' ? 'flex-start' : s.textAlign === 'right' ? 'flex-end' : 'center';
            thumb.style.overflow = 'hidden';
            thumb.style.lineHeight = '1';
            thumb.style.whiteSpace = 'pre';
            const fit = document.createElement('span');
            fit.className = 'stmd-fit';
            fit.style.flex = '0 0 auto';      // 别被 flex 容器压缩：量自然尺寸时必须是真实字宽
            fit.style.whiteSpace = 'pre';
            fit.textContent = s.thumbText || '❘';
            thumb.appendChild(fit);
            thumb.style.color = rgba;         // 统一颜色：文字直接用
            this.fitTextToBox(thumb, s);
            if (s.textDir === 'down' || s.textDir === 'up') {
                thumb.style.writingMode = 'horizontal-tb';
                thumb.style.textOrientation = '';
                thumb.style.transform = s.textDir === 'up' ? 'rotate(180deg)' : '';
            } else {
                thumb.style.writingMode = 'vertical-rl';
                thumb.style.textOrientation = 'sideways';
                thumb.style.transform = s.textDir === 'right' ? 'rotate(180deg)' : '';
            }
            // 预览尺寸 = 文字自然盒（与真实渲染同一套规则：横排是「宽 × 行高」）
            const fr = fit.getBoundingClientRect();
            if (fr.width > 1 && fr.height > 1) {
                const w = Math.max(4, Math.ceil(fr.width));
                const h = Math.min(Math.max(8, Math.ceil(fr.height)), boxH);
                bar.style.width = Math.max(barW, w) + 'px';
                thumb.style.width = w + 'px';
                thumb.style.height = h + 'px';
                bar.style.top = Math.round(Math.max(0, boxH - h) * ratio) + 'px';
            }
        } else if (shape === 'image') {
            thumb.style.background = s.imageUrl ? `url("${String(s.imageUrl).replace(/"/g, '%22')}") 100% 100% / 100% 100% no-repeat` : 'transparent';
            thumb.style.border = '0';
            thumb.style.borderRadius = '0';
        } else if (shape === 'svg') {
            thumb.style.background = 'transparent';
            thumb.style.border = '0';
            thumb.style.borderRadius = '0';
            thumb.style.overflow = 'visible';
            thumb.style.opacity = String(a);   // 统一透明度
            thumb.style.color = rgba;
            thumb.innerHTML = s.svgCode || '';
            const svg = thumb.querySelector('svg');
            if (svg) {
                svg.style.width = '100%';
                svg.style.height = '100%';
                svg.style.display = 'block';
                // 纯几何图按统一色上色；自带颜色的不动
                const own = /fill\s*[:=]|stroke\s*[:=]|<(image|linearGradient|radialGradient)/i.test(s.svgCode || '');
                if (!own) svg.querySelectorAll('*').forEach((el) => { el.setAttribute('fill', 'currentColor'); el.setAttribute('stroke', 'currentColor'); });
            }
        }

        const fadeModes = s.mode === 'fade' || s.mode === 'overlay';
        if (!fadeModes) {
            bar.classList.add('stmd-visible');
        } else if (forceVisible) {
            bar.classList.add('stmd-visible');
            if (this._previewTimer) clearTimeout(this._previewTimer);
            const idle = Math.min(Math.max(Number(s.fadeIdle) || 900, 200), 5000);
            this._previewTimer = setTimeout(() => {
                document.getElementById('stmd_sb_preview_bar')?.classList.remove('stmd-visible');
            }, idle);
        }
    },

    refreshUi() {
        const s = this.getSettings();
        const val = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
        const chk = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.checked = v; };

        if (document.querySelector('input[name="stmd_sb_mode"]')) {
            document.querySelectorAll('input[name="stmd_sb_mode"]').forEach((el) => { el.checked = el.value === s.mode; });
        }
        if (document.querySelector('input[name="stmd_sb_color_source"]')) {
            document.querySelectorAll('input[name="stmd_sb_color_source"]').forEach((el) => { el.checked = el.value === s.colorSource; });
        }
        val('stmd_sb_color', s.color);
        val('stmd_sb_alpha', s.mode === 'fade' ? s.fadeAlpha : s.alpha);
        val('stmd_sb_width', s.width);
        val('stmd_sb_radius', s.radius);
        val('stmd_sb_minlen', s.minLen);
        chk('stmd_sb_hollow', !!s.hollow);

        document.querySelectorAll('input[name="stmd_sb_side"]').forEach((el) => { el.checked = el.value === (s.side === 'left' ? 'left' : 'right'); });
        val('stmd_sb_offset', s.thumbOffset);
        val('stmd_sb_hitpad', s.hitPad);
        document.querySelectorAll('input[name="stmd_sb_shape"]').forEach((el) => { el.checked = el.value === s.shape; });
        val('stmd_sb_thumb_text', s.thumbText);
        val('stmd_sb_text_dir', s.textDir);
        val('stmd_sb_image_url', s.imageUrl);
        val('stmd_sb_svg', s.svgCode);
        val('stmd_sb_size', s.size);
        chk('stmd_sb_usetimeline', s.useTimeline !== false);
        chk('stmd_sb_autosmooth', s.autoSmooth !== false);
        const smoothRow = document.getElementById('stmd_sb_autosmooth_row');
        if (smoothRow) smoothRow.style.display = this._timelineOk ? 'none' : '';
        const sizeUnitEl = document.getElementById('stmd_sb_size_unit');
        if (sizeUnitEl && document.activeElement !== sizeUnitEl) sizeUnitEl.value = s.sizeUnit === 'px' ? 'px' : 'x';
        document.querySelectorAll('.stmd-shape-panel').forEach((panel) => {
            panel.style.display = panel.dataset.shapePanel === s.shape ? '' : 'none';
        });
        // 宽度/圆角/最短/空心：只属于「色条」，选了色条才出现
        document.querySelectorAll('[data-bar-row]').forEach((el) => {
            el.style.display = s.shape === 'bar' ? '' : 'none';
        });
        const sizeRow = document.getElementById('stmd_sb_material_size');
        if (sizeRow) sizeRow.style.display = s.shape === 'bar' ? 'none' : '';

        // 只显示当前模式的设置面板；选中项加个边框（纯容器样式，不涉及控件外观）
        document.querySelectorAll('.stmd-mode-item').forEach((item) => {
            const checked = item.querySelector('input[name="stmd_sb_mode"]')?.checked;
            item.classList.toggle('stmd-on', !!checked);
        });

        // 外观/位置/性能只属于自绘模式：系统模式直接收起整组，避免看到无效设置
        document.querySelectorAll('.stmd-sb [data-overlay-only]').forEach((el) => {
            el.style.display = s.mode === 'overlay' ? '' : 'none';
        });

        // 分组标题右侧的当前值摘要：不展开也知道里面是什么
        const sum = (id, text) => {
            const el = document.getElementById(id);
            if (el && el.textContent !== text) el.textContent = text;
        };
        const shapeName = shapeLabel(s.shape);
        sum('stmd_sect_look_sum', s.shape === 'bar'
            ? t('scrollbarSettings.summaryBar', { shape: shapeName, width: s.width })
            : `${shapeName} · ${s.sizeUnit === 'px' ? `${s.size}px` : `${s.size}×`}`);
        sum('stmd_sect_place_sum', t('scrollbarSettings.summaryPlace', { side: t(s.side === 'left' ? 'scrollbarSettings.side.left' : 'scrollbarSettings.side.right'), offset: s.thumbOffset }));
        const wlLabel = (sel) => (this.WHITELIST_OPTIONS.find((o) => o.sel === sel)?.label || sel);
        const wlPick = Array.isArray(s.whitelistSel) && s.whitelistSel.length ? s.whitelistSel : ['#chat'];
        sum('stmd_sect_scope_sum', s.onlyChat === false
            ? t('scrollbarSettings.scopeAll')
            : (wlPick.length === 1 ? wlLabel(wlPick[0]) : t('scrollbarSettings.summaryScopeMore', { label: wlLabel(wlPick[0]), count: wlPick.length })));
        sum('stmd_sect_perf_sum', s.useTimeline !== false ? t('scrollbarSettings.perf.timeline') : t('scrollbarSettings.perf.eventDriven'));

        this.renderPreview();

        const alphaLabel = document.getElementById('stmd_sb_alpha_val');
        const alphaNow = Number(s.mode === 'fade' ? s.fadeAlpha : s.alpha) || 0;
        if (alphaLabel) alphaLabel.textContent = alphaNow.toFixed(2);
        // 两条提示只在状态真的变化时写一次：面板很大，反复改 display 会把布局标脏
        const alphaWarn = document.getElementById('stmd_sb_alpha_warn');
        const warnOn = alphaNow < 0.25;
        if (alphaWarn && alphaWarn.dataset.on !== String(warnOn)) {
            alphaWarn.style.display = warnOn ? '' : 'none';
            alphaWarn.dataset.on = String(warnOn);
        }
        chk('stmd_sb_onlychat', s.onlyChat !== false);
        const wlRow = document.getElementById('stmd_sb_wl_row');
        if (wlRow) wlRow.style.display = s.onlyChat === false ? 'none' : '';
        const wlHint = document.getElementById('stmd_sb_wl_hint');
        if (wlHint) wlHint.style.display = s.onlyChat === false ? 'none' : '';
        document.querySelectorAll('.stmd-wl-opt').forEach((el) => { el.checked = Array.isArray(s.whitelistSel) && s.whitelistSel.includes(el.dataset.sel); });
        chk('stmd_sb_debug', s.debugHud !== false);
        this._hud(!!s.debugHud);
        chk('stmd_sb_selftest', !!s.selfTest);
        this._selfTest(!!s.selfTest);
        const dirtyHint = document.getElementById('stmd_sb_dirty');
        const dirtyOn = this._settingsDirty();
        if (dirtyHint && dirtyHint.dataset.on !== String(dirtyOn)) {
            dirtyHint.style.display = dirtyOn ? '' : 'none';
            dirtyHint.dataset.on = String(dirtyOn);
        }
        const swatch = document.getElementById('stmd_sb_swatch');
        if (swatch) {
            const { r, g, b } = this.getColorRgb();
            swatch.style.background = `rgba(${r}, ${g}, ${b}, ${Number(s.alpha)})`;
        }
    },

    renderSettingsHtml() {
        const s = this.getSettings();

        // 卡片只是"框"：灯泡/单选按钮完全交给酒馆与主题，插件不定义任何控件外观
        const modeItem = (value, title, desc) => `
            <div class="stmd-mode-item${s.mode === value ? ' stmd-on' : ''}">
                <label class="checkbox_label">
                    <input type="radio" name="stmd_sb_mode" value="${value}"
                           ${s.mode === value ? 'checked' : ''}>
                    <span><b>${title}</b></span>
                </label>
                <div class="stmd-mode-desc">${desc}</div>
            </div>`;

        const colorRow = `
            <div class="stmd-row">
                <label class="checkbox_label"><input type="radio" name="stmd_sb_color_source" value="theme" ${s.colorSource === 'theme' ? 'checked' : ''}> <span>${t('scrollbarSettings.colorSource.theme')}</span></label>
                <label class="checkbox_label"><input type="radio" name="stmd_sb_color_source" value="custom" ${s.colorSource === 'custom' ? 'checked' : ''}> <span>${t('scrollbarSettings.colorSource.custom')}</span></label>
                <input type="color" id="stmd_sb_color" value="${s.color}">
            </div>
            <div class="stmd-row stmd-alpha">
                <span class="stmd-hint">${t('scrollbarSettings.alpha')}</span>
                <input type="range" id="stmd_sb_alpha" min="0.02" max="1" step="0.01" value="${s.alpha}">
                <code id="stmd_sb_alpha_val">${Number(s.alpha).toFixed(2)}</code>
                <i id="stmd_sb_swatch" class="stmd-swatch-dot" title="${t('scrollbarSettings.currentColorPreview')}"></i>
            </div>
            <div class="stmd-row" id="stmd_sb_alpha_warn" style="display:none">
                <span class="stmd-hint" style="color:#e0b060">
                    ${t('scrollbarSettings.alphaWarning')}
                </span>
            </div>`;

        // 只属于「色条」的一组：选了色条才显示，也只作用于色条
        const shapeRow = `
            <div class="stmd-row stmd-three-up" data-bar-row="1">
                <label class="stmd-cell">
                    <span class="stmd-hint">${t('scrollbarSettings.width')}</span>
                    <input type="number" id="stmd_sb_width" min="2" max="20" step="1" value="${s.width}" class="text_pole stmd-num">
                </label>
                <label class="stmd-cell">
                    <span class="stmd-hint">${t('scrollbarSettings.radius')}</span>
                    <input type="number" id="stmd_sb_radius" min="0" max="999" step="1" value="${s.radius}" class="text_pole stmd-num">
                </label>
                <label class="stmd-cell">
                    <span class="stmd-hint">${t('scrollbarSettings.minLen')}</span>
                    <input type="number" id="stmd_sb_minlen" min="4" max="200" step="1" value="${s.minLen}" class="text_pole stmd-num">
                </label>
            </div>
            <div class="stmd-row" data-bar-row="1">
                <label class="checkbox_label"><input type="checkbox" id="stmd_sb_hollow" ${s.hollow ? 'checked' : ''}> <span>${t('scrollbarSettings.hollow')}</span></label>
            </div>`;

        // 文字/图片/SVG 共用「大小」：倍率或像素，始终等比
        const sizeRow = `
            <div class="stmd-row" id="stmd_sb_material_size">
                <span class="stmd-hint">${t('scrollbarSettings.size')}</span>
                <input type="number" id="stmd_sb_size" min="0.1" max="400" step="0.1" value="${s.size}" class="text_pole stmd-num">
                <select id="stmd_sb_size_unit" class="text_pole">
                    <option value="x" ${s.sizeUnit !== 'px' ? 'selected' : ''}>${t('scrollbarSettings.unitScale')}</option>
                    <option value="px" ${s.sizeUnit === 'px' ? 'selected' : ''}>px</option>
                </select>
                <span class="stmd-hint">${t('scrollbarSettings.sizeHint')}</span>
            </div>`;

        const wlLabel = (sel) => (this.WHITELIST_OPTIONS.find((o) => o.sel === sel)?.label || sel);
        const wlPick = Array.isArray(s.whitelistSel) && s.whitelistSel.length ? s.whitelistSel : ['#chat'];
        const wlSum = s.onlyChat === false
            ? t('scrollbarSettings.scopeAll')
            : (wlPick.length === 1 ? wlLabel(wlPick[0]) : t('scrollbarSettings.summaryScopeMore', { label: wlLabel(wlPick[0]), count: wlPick.length }));
        const shapeName = shapeLabel(s.shape);
        const lookSum = s.shape === 'bar'
            ? t('scrollbarSettings.summaryBar', { shape: shapeName, width: s.width })
            : `${shapeName} · ${s.sizeUnit === 'px' ? `${s.size}px` : `${s.size}×`}`;

        const sect = (key, title, sumId, sumText, body) => `
            <div class="stmd-sect" data-sect="${key}"${key === 'look' || key === 'place' || key === 'perf' ? ' data-overlay-only="1"' : ''}>
                <div class="stmd-sect-head" role="button" tabindex="0" aria-expanded="false">
                    <span class="stmd-sect-title">${title}</span>
                    <span class="stmd-sect-sum" id="${sumId}">${sumText}</span>
                    <i class="fa-solid fa-chevron-down stmd-sect-chevron"></i>
                </div>
                <div class="stmd-sect-body">${body}</div>
            </div>`;

        const lookBody = `
            <div class="stmd-field stmd-field-stack">
                <span class="stmd-field-label">${t('scrollbarSettings.material')}</span>
                <div class="stmd-opts stmd-opts-2x2">
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="bar" ${s.shape === 'bar' ? 'checked' : ''}> <span>${t('scrollbarSettings.shape.bar')}</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="text" ${s.shape === 'text' ? 'checked' : ''}> <span>${t('scrollbarSettings.shape.text')}</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="image" ${s.shape === 'image' ? 'checked' : ''}> <span>${t('scrollbarSettings.shape.image')}</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="svg" ${s.shape === 'svg' ? 'checked' : ''}> <span>SVG</span></label>
                </div>
            </div>
            ${shapeRow}
            ${sizeRow}
            <div class="stmd-shape-panel" data-shape-panel="text">
                <div class="stmd-row">
                    <span class="stmd-hint">${t('scrollbarSettings.content')}</span>
                    <textarea id="stmd_sb_thumb_text" class="text_pole stmd-grow" rows="2" placeholder="${t('scrollbarSettings.contentPlaceholder')}">${this.escapeHtml(s.thumbText)}</textarea>
                </div>
                <div class="stmd-row">
                    <span class="stmd-hint">${t('scrollbarSettings.direction')}</span>
                    <select id="stmd_sb_text_dir" class="text_pole">
                        <option value="down" ${s.textDir === 'down' ? 'selected' : ''}>${t('scrollbarSettings.directionDown')}</option>
                        <option value="up" ${s.textDir === 'up' ? 'selected' : ''}>${t('scrollbarSettings.directionUp')}</option>
                        <option value="left" ${s.textDir === 'left' ? 'selected' : ''}>${t('scrollbarSettings.directionLeft')}</option>
                        <option value="right" ${s.textDir === 'right' ? 'selected' : ''}>${t('scrollbarSettings.directionRight')}</option>
                    </select>
                </div>
            </div>
            <div class="stmd-shape-panel" data-shape-panel="image">
                <div class="stmd-row">
                    <span class="stmd-hint">${t('scrollbarSettings.imageUrl')}</span>
                    <input type="text" id="stmd_sb_image_url" class="text_pole stmd-grow" value="${this.escapeHtml(s.imageUrl)}" placeholder="${t('scrollbarSettings.imageUrlPlaceholder')}">
                </div>
                <div class="stmd-row">
                    <button id="stmd_sb_image_pick" class="menu_button menu_button_icon"><i class="fa-solid fa-upload"></i><span>${t('scrollbarSettings.pickImage')}</span></button>
                    <input type="file" id="stmd_sb_image_file" accept="image/*" style="display:none">
                    <span id="stmd_sb_image_info" class="stmd-hint">${t('scrollbarSettings.imageHint')}</span>
                </div>
            </div>
            <div class="stmd-shape-panel" data-shape-panel="svg">
                <textarea id="stmd_sb_svg" rows="4" class="text_pole stmd-grow" placeholder="<svg viewBox=&quot;0 0 20 200&quot;>…</svg>">${this.escapeHtml(s.svgCode)}</textarea>
            </div>`;

        const placeBody = `
            <div class="stmd-field">
                <span class="stmd-field-label">${t('scrollbarSettings.position')}</span>
                <div class="stmd-opts">
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_side" value="right" ${s.side !== 'left' ? 'checked' : ''}> <span>${t('scrollbarSettings.side.right')}</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_side" value="left" ${s.side === 'left' ? 'checked' : ''}> <span>${t('scrollbarSettings.side.left')}</span></label>
                </div>
            </div>
            <div class="stmd-field">
                <span class="stmd-field-label">${t('scrollbarSettings.offset')}</span>
                <span class="stmd-field-ctl">
                    <input type="number" id="stmd_sb_offset" min="-200" max="200" step="1" value="${s.thumbOffset}" class="text_pole stmd-num">
                    <span class="stmd-unit">px</span>
                </span>
            </div>
            <div class="stmd-field">
                <span class="stmd-field-label">${t('scrollbarSettings.hitArea')}</span>
                <span class="stmd-field-ctl">
                    <input type="number" id="stmd_sb_hitpad" min="0" max="24" step="1" value="${s.hitPad}" class="text_pole stmd-num">
                    <span class="stmd-unit">px</span>
                </span>
            </div>
            <div class="stmd-hint">${t('scrollbarSettings.offsetHint')}</div>`;

        const scopeBody = `
            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_onlychat" ${s.onlyChat !== false ? 'checked' : ''}> <span>${t('scrollbarSettings.onlyInChecked')}</span></label>
            <div class="stmd-hint" id="stmd_sb_wl_hint" style="${s.onlyChat === false ? 'display:none' : ''}">${t('scrollbarSettings.otherPanelsHint')}</div>
            <div class="stmd-wl-grid" id="stmd_sb_wl_row" style="${s.onlyChat === false ? 'display:none' : ''}">
                ${this.WHITELIST_OPTIONS.map((opt, i) => `<label class="checkbox_label"><input type="checkbox" class="stmd-wl-opt" id="stmd_wl_${i}" data-sel="${opt.sel}" ${Array.isArray(s.whitelistSel) && s.whitelistSel.includes(opt.sel) ? 'checked' : ''}> <span>${opt.label}</span></label>`).join('')}
            </div>`;

        const perfBody = `
            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_usetimeline" ${s.useTimeline !== false ? 'checked' : ''}> <span>${t('scrollbarSettings.useTimeline')}</span></label>
            <div class="stmd-hint">${t('scrollbarSettings.eventDrivenHint')}</div>
            <div id="stmd_sb_autosmooth_row">
                <label class="checkbox_label"><input type="checkbox" id="stmd_sb_autosmooth" ${s.autoSmooth !== false ? 'checked' : ''}> <span>${t('scrollbarSettings.autoSmooth')}</span></label>
                <div class="stmd-hint">${t('scrollbarSettings.autoSmoothHint')}</div>
            </div>
            <div class="stmd-warn">
                <i class="fa-solid fa-triangle-exclamation"></i>
                <span>${t('scrollbarSettings.customLoadHint')}</span>
            </div>`;

        return `
            <div class="stmd-sb">
                <div class="stmd-sb-core">
                    <div class="stmd-modes">
                        ${modeItem('fade', t('scrollbarSettings.mode.system'), t('scrollbarSettings.mode.systemDesc'))}
                        ${modeItem('overlay', t('scrollbarSettings.mode.custom'), t('scrollbarSettings.mode.customDesc'))}
                    </div>

                    <div class="stmd-shared">${colorRow}</div>

                    <div class="stmd-preview">
                        <div class="stmd-preview-box stmd-preview-compact">
                            <textarea id="stmd_sb_preview_text" class="stmd-preview-text" spellcheck="false">${this.escapeHtml(this.previewText || t('scrollbarSettings.previewText'))}</textarea>
                            <div class="stmd-preview-bar" id="stmd_sb_preview_bar"><i id="stmd_sb_preview_thumb"></i></div>
                        </div>
                        <div class="stmd-hint">${t('scrollbarSettings.previewHint')}</div>
                    </div>
                </div>

                ${sect('look', t('scrollbarSettings.section.look'), 'stmd_sect_look_sum', lookSum, lookBody)}
                ${sect('place', t('scrollbarSettings.position'), 'stmd_sect_place_sum', t('scrollbarSettings.summaryPlace', { side: t(s.side === 'left' ? 'scrollbarSettings.side.left' : 'scrollbarSettings.side.right'), offset: s.thumbOffset }), placeBody)}
                ${sect('scope', t('scrollbarSettings.section.scope'), 'stmd_sect_scope_sum', wlSum, scopeBody)}
                ${sect('perf', t('scrollbarSettings.section.perf'), 'stmd_sect_perf_sum', s.useTimeline !== false ? t('scrollbarSettings.perf.timeline') : t('scrollbarSettings.perf.eventDriven'), perfBody)}

                <div class="stmd-adv" id="stmd_sb_adv">
                    <button type="button" class="stmd-adv-toggle" id="stmd_sb_adv_toggle">
                        <i class="fa-solid fa-bug"></i><span>${t('scrollbarSettings.debugTitle')}</span>
                        <i class="fa-solid fa-chevron-down stmd-adv-arrow"></i>
                    </button>
                    <div class="stmd-adv-body" id="stmd_sb_adv_body" style="display: none;">
                        <div class="stmd-row">
                            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_debug" ${s.debugHud ? 'checked' : ''}> <span>${t('scrollbarSettings.debugHud')}</span></label>
                            <span class="stmd-hint">${t('scrollbarSettings.debugHudHint')}</span>
                        </div>
                        <div class="stmd-row">
                            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_selftest" ${s.selfTest ? 'checked' : ''}> <span>${t('scrollbarSettings.selfTest')}</span></label>
                            <span class="stmd-hint">${t('scrollbarSettings.selfTestHint')}</span>
                        </div>
                        <div class="stmd-hint">${t('scrollbarSettings.selfTestReportHint')}</div>
                    </div>
                </div>

                <div class="stmd-sb-actions">
                    <span class="stmd-dirty" id="stmd_sb_dirty" style="display:none"><i class="fa-solid fa-circle-exclamation"></i> ${t('scrollbarSettings.unapplied')}</span>
                    <div class="stmd-sb-actions-btns">
                        <button id="stmd_sb_apply" class="stmd-sb-btn"><i class="fa-solid fa-paintbrush"></i><span>${t('scrollbarSettings.apply')}</span></button>
                        <button id="stmd_sb_clear" class="stmd-sb-btn"><i class="fa-solid fa-eraser"></i><span>${t('scrollbarSettings.clear')}</span></button>
                    </div>
                </div>
            </div>
        `;
    },

    bindSettingsEvents() {
        if (this._settingsBound) return;
        this._settingsBound = true;
        // 「调试与自检」折叠：默认收起，普通设置里不出现排查项
        const advToggle = document.getElementById('stmd_sb_adv_toggle');
        if (advToggle && !advToggle.dataset.bound) {
            advToggle.dataset.bound = '1';
            advToggle.addEventListener('click', () => {
                const body = document.getElementById('stmd_sb_adv_body');
                if (!body) return;
                const open = body.style.display !== 'none';
                body.style.display = open ? 'none' : '';
                advToggle.classList.toggle('stmd-open', !open);
            });
        }
        // 分组折叠：各组独立开合（不跟外层「聊天显示/外观…」的单开手风琴联动）
        const setSectOpen = (sect, open) => {
            if (!sect) return;
            sect.classList.toggle('open', !!open);
            sect.querySelector('.stmd-sect-head')?.setAttribute('aria-expanded', String(!!open));
        };
        $(document).on('click.miscBeautify', '.stmd-sect-head', function () {
            const sect = this.closest('.stmd-sect');
            if (!sect) return;
            setSectOpen(sect, !sect.classList.contains('open'));
        });
        $(document).on('keydown.miscBeautify', '.stmd-sect-head', function (e) {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.click(); }
        });
        // 首次进入：自绘展开「外观」，系统模式展开「显示范围」，其余保持收起
        if (!this._sectDefaulted) {
            this._sectDefaulted = true;
            const key = this.getSettings().mode === 'overlay' ? 'look' : 'scope';
            setSectOpen(document.querySelector(`.stmd-sect[data-sect="${key}"]`), true);
        }

        const saveFromUi = (event) => {

            const s = this.getSettings();
            const prevMode = s.mode;
            const mode = document.querySelector('input[name="stmd_sb_mode"]:checked');
            const src = document.querySelector('input[name="stmd_sb_color_source"]:checked');
            if (mode) s.mode = mode.value;
            if (src) s.colorSource = src.value;
            // 色源切到「用壁纸重点色」：这一项免点应用（颜色本来就是外部给的）
            if (event?.target?.name === 'stmd_sb_color_source' && src?.value === 'theme') {
                this.commitThemeColorSource();
            }
            const color = document.getElementById('stmd_sb_color')?.value;
            const alpha = document.getElementById('stmd_sb_alpha')?.value;
            const width = document.getElementById('stmd_sb_width')?.value;
            const radius = document.getElementById('stmd_sb_radius')?.value;
            const hollow = document.getElementById('stmd_sb_hollow')?.checked;
            const minLen = document.getElementById('stmd_sb_minlen')?.value;
            if (color) s.color = color;
            // 只有「真的动了透明度滑杆」才写对应模式的值；
            // 切换模式时滑杆显示的是另一套值，不能顺手写进新模式
            if (alpha && event?.target?.id === 'stmd_sb_alpha') {
                if (mode && mode.value === 'fade') s.fadeAlpha = Number(alpha);
                else s.alpha = Number(alpha);
                // 「用壁纸重点色」模式下透明度也免点应用（合并到下一拍再重写样式）
                if (this._applied?.colorSource === 'theme') this._syncThemeAlphaSoon();
            }
            if (width) s.width = Number(width);
            if (radius) s.radius = Number(radius);
            if (hollow !== undefined) s.hollow = !!hollow;
            if (minLen !== undefined && minLen !== '') s.minLen = Number(minLen);

            const shape = document.querySelector('input[name="stmd_sb_shape"]:checked');
            if (shape) s.shape = shape.value;
            const onlyChatEl = document.getElementById('stmd_sb_onlychat');
            if (onlyChatEl) s.onlyChat = !!onlyChatEl.checked;
            // 白名单可多选：这几个界面在布局上互斥（一级/二级菜单、抽屉侧栏），不会同屏，
            // 所以一个浮层跟着「当前正在滚的那个」切换就够；没勾的界面走原生条染色。
            const wlOpts = Array.from(document.querySelectorAll('.stmd-wl-opt'));
            if (wlOpts.length) {
                const picked = wlOpts.filter((el) => el.checked).map((el) => el.dataset.sel);
                s.whitelistSel = picked.length ? picked : ['#chat'];   // 至少保留对话界面
            }
            const dbgEl = document.getElementById('stmd_sb_debug');
            if (dbgEl) s.debugHud = !!dbgEl.checked;
            const selfEl = document.getElementById('stmd_sb_selftest');
            if (selfEl) s.selfTest = !!selfEl.checked;
            const utEl = document.getElementById('stmd_sb_usetimeline');
            if (utEl) {
                if (utEl.checked && s.useTimeline === false) { this._railDisabled = false; this._railFailures = 0; }
                s.useTimeline = !!utEl.checked;
            }
            const asEl = document.getElementById('stmd_sb_autosmooth');
            if (asEl) s.autoSmooth = !!asEl.checked;
            const sideEl = document.querySelector('input[name="stmd_sb_side"]:checked');
            if (sideEl) s.side = sideEl.value === 'left' ? 'left' : 'right';
            const offset = document.getElementById('stmd_sb_offset')?.value;
            if (offset !== undefined && offset !== '') s.thumbOffset = Number(offset);
            const hitPad = document.getElementById('stmd_sb_hitpad')?.value;
            if (hitPad !== undefined && hitPad !== '') s.hitPad = Number(hitPad);
            const thumbText = document.getElementById('stmd_sb_thumb_text')?.value;
            if (thumbText !== undefined) s.thumbText = thumbText;
            const textDir = document.getElementById('stmd_sb_text_dir')?.value;
            if (textDir) s.textDir = textDir;
            const imageUrl = document.getElementById('stmd_sb_image_url')?.value;
            if (imageUrl !== undefined) s.imageUrl = imageUrl;
            const svgCode = document.getElementById('stmd_sb_svg')?.value;
            if (svgCode !== undefined) s.svgCode = svgCode;

            // 素材大小：倍率或像素，始终等比（没有锁定选项了）
            const sizeEl = document.getElementById('stmd_sb_size');
            const unitEl = document.getElementById('stmd_sb_size_unit');
            if (sizeEl) {
                const n = Number(sizeEl.value);
                s.size = Number.isFinite(n) && n > 0 ? n : 1;
            }
            if (unitEl) s.sizeUnit = unitEl.value === 'px' ? 'px' : 'x';

            this.saveSettings();

            // 自绘模式的负载提醒：选中时显示
            // 只存设置 + 刷新预览；真正生效必须点「应用」
            this.refreshUi();
            // 切换模式时：进入自绘顺手展开「外观」，进入系统顺手展开「显示范围」。
            // 只在模式真的变了的时候做，避免用户手动收起后被反复打开。
            const nowMode = this.getSettings().mode;
            if (nowMode !== prevMode) {
                if (nowMode === 'overlay') {
                    setSectOpen(document.querySelector('.stmd-sect[data-sect="look"]'), true);
                } else if (nowMode === 'fade') {
                    setSectOpen(document.querySelector('.stmd-sect[data-sect="scope"]'), true);
                }
            }
            this._invalidateOverlay();
        };

        // 数字框单独处理：输入过程中绝不回填，失焦/回车才校验；不合法就还原成输入前的值
        const NUMERIC_FIELDS = [
            { id: 'stmd_sb_offset', key: 'thumbOffset', min: -200, max: 200 },
            { id: 'stmd_sb_hitpad', key: 'hitPad', min: 0, max: 24 },
            { id: 'stmd_sb_width', key: 'width', min: 2, max: 20 },
            { id: 'stmd_sb_radius', key: 'radius', min: 0, max: 999 },
            { id: 'stmd_sb_minlen', key: 'minLen', min: 4, max: 200 },
            { id: 'stmd_sb_size', key: 'size', min: 0.1, max: 400 },
        ];
        const numberSelector = NUMERIC_FIELDS.map((f) => '#' + f.id).join(', ');

        $(document).on('focusin.miscBeautify', numberSelector, (event) => {
            event.currentTarget.dataset.prevValue = event.currentTarget.value;
        });

        // 输入中：合法就即时更新预览，但不写回输入框（允许 "-"、空这类中间状态）
        $(document).on('input.miscBeautify', numberSelector, (event) => {
            const el = event.currentTarget;
            const rule = NUMERIC_FIELDS.find((f) => f.id === el.id);
            const raw = String(el.value).trim();
            if (raw === '' || raw === '-' || !Number.isFinite(Number(raw))) return;
            const s = this.getSettings();
            s[rule.key] = Math.min(Math.max(Number(raw), rule.min), rule.max);
            this.renderPreview();
            this._invalidateOverlay();
        });

        // 失焦 / 回车：严格校验，不合规还原到聚焦前的值
        $(document).on('change.miscBeautify', numberSelector, (event) => {
            const el = event.currentTarget;
            const rule = NUMERIC_FIELDS.find((f) => f.id === el.id);
            const raw = String(el.value).trim();
            const num = Number(raw);
            const valid = raw !== '' && Number.isFinite(num) && num >= rule.min && num <= rule.max;
            if (!valid) {
                el.value = el.dataset.prevValue ?? String(this.getSettings()[rule.key] ?? rule.min);
                showToast(t('scrollbarSettings.invalidNumber'), 'error');
                return;
            }
            el.value = String(num);
            saveFromUi();
        });

        $(document).on('change.miscBeautify input.miscBeautify', '#stmd_sb_color, #stmd_sb_alpha, #stmd_sb_hollow, input[name="stmd_sb_mode"], input[name="stmd_sb_color_source"], input[name="stmd_sb_shape"], #stmd_sb_thumb_text, #stmd_sb_text_dir, #stmd_sb_image_url, #stmd_sb_svg, #stmd_sb_size_unit, input[name="stmd_sb_side"], #stmd_sb_debug, #stmd_sb_autosmooth, #stmd_sb_usetimeline, #stmd_sb_selftest, #stmd_sb_onlychat, .stmd-wl-opt', saveFromUi);
        // 预览框：滚动 / 改字都实时重画（scroll 不冒泡，必须直接绑在元素上）
        const previewText = document.getElementById('stmd_sb_preview_text');
        if (previewText && !previewText.dataset.stmdBound) {
            previewText.dataset.stmdBound = '1';
            previewText.addEventListener('scroll', () => this.renderPreview(true), { passive: true });
            previewText.addEventListener('input', () => {
                this.previewText = previewText.value;
                this.renderPreview(true);
            });
        }

        // 本机图片：压缩后转 dataURL 存进设置（不需要图床）
        $(document).on('click.miscBeautify', '#stmd_sb_image_pick', () => {
            document.getElementById('stmd_sb_image_file')?.click();
        });
        $(document).on('change.miscBeautify', '#stmd_sb_image_file', async (event) => {
            const input = event.currentTarget;
            const file = input?.files?.[0];
            input.value = '';
            if (!file) return;
            const info = document.getElementById('stmd_sb_image_info');
            try {
                const bitmap = await createImageBitmap(file);
                const maxH = 512, maxW = 160;
                const scale = Math.min(1, maxH / bitmap.height, maxW / bitmap.width);
                const w = Math.max(1, Math.round(bitmap.width * scale));
                const h = Math.max(1, Math.round(bitmap.height * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
                let dataUrl = canvas.toDataURL('image/webp', 0.9);
                if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/png');
                const s = this.getSettings();
                s.imageUrl = dataUrl;
                s.shape = 'image';
                this.saveSettings();
                const urlEl = document.getElementById('stmd_sb_image_url');
                if (urlEl) urlEl.value = dataUrl;
                if (info) info.textContent = t('scrollbarSettings.embedded', { size: Math.round(dataUrl.length / 1024), width: w, height: h });
                this.refreshUi();
                showToast(t('scrollbarSettings.imageLoaded'));
            } catch (e) {
                if (info) info.textContent = t('scrollbarSettings.imageReadFailed', { message: e?.message || e });
                showToast(t('scrollbarSettings.imageReadError'), 'error');
            }
        });

        // 应用：pointerdown 立即可用（移动端第一次点常被用来收起键盘），随后配对的 click 忽略；
        // 键盘回车 / 程序化 click 没有前面的 pointerdown，照常生效。
        let lastPointerdownAt = 0;
        const fireApply = (fromPointer = false) => {
            if (!fromPointer && Date.now() - lastPointerdownAt < 700) return;   // 同一次点击的 click 尾巴
            if (fromPointer) lastPointerdownAt = Date.now();
            // 数字框还开着时先失焦，让 change 事件把值写进设置，再应用
            const active = document.activeElement;
            if (active && active !== document.body && typeof active.blur === 'function') active.blur();
            const btn = document.getElementById('stmd_sb_apply');
            const label = btn?.querySelector('span');
            try {
                this.apply();
                if (label) {
                    label.textContent = t('scrollbarSettings.applied');
                    setTimeout(() => { label.textContent = t('scrollbarSettings.apply'); }, 1200);
                }
            } catch (e) {
                console.error('[模块-滚动条] 应用失败', e);
                showToast(t('scrollbarSettings.applyFailed', { message: e?.message || e }), 'error');
            }
        };
        $(document).on('pointerdown.miscBeautify', '#stmd_sb_apply', () => fireApply(true));
        $(document).on('click.miscBeautify', '#stmd_sb_apply', () => fireApply(false));
        $(document).on('click.miscBeautify', '#stmd_sb_clear', () => this.clear());

        // 主题色变化：预览照旧刷新；「用壁纸重点色」模式下已注入的样式也一起跟着换，
        // 不需要再点一次「应用」（自定义颜色仍然要确认后才生效）
        document.addEventListener('stmd:theme-color', () => {
            this.refreshUi();
            this.syncThemeColor();
        });

        this.refreshUi();
    },
};
