import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';
import { normalizeMode, resolveActions, needsSystemWatch, sameAsRecord, resolveWallpaperName, normalizePageBg, resolvePageBgColor, PAGE_BG_DEFAULT_COLOR } from './shared/day-night.js';

/** 「本机上次切到哪一档」的记录键（localStorage，每台设备各一份） */
const RECORD_KEY = 'stmd.daynight.last';

/** 这些原因属于自动路径：与上次记录一致时不再重复执行（避免刷新就把主题拉回去） */
const AUTO_REASONS = new Set(['init', 'system', 'visible']);

/**
 * apply() 的结果：plan 的字段 + 这次实际执行的结果（状态条和自测都读它）。
 * @typedef {object} ApplyDetail
 * @property {string} mode            follow / day / night
 * @property {'day'|'night'} effective
 * @property {string|null} theme      这次要切的主题名（null = 不动）
 * @property {string|null} wallpaper  这次要换的壁纸名（null = 不动）
 * @property {string} reason
 * @property {boolean} skipped
 * @property {boolean} [disabled]
 * @property {string} [themeResult]
 * @property {string} [wallpaperResult]
 * @property {string} [wallpaperActual]
 * @property {boolean} [lockedBackground]
 * @property {string} [pageBg]       这次刷到 html 上的页面底色（没开/没色时不带）
 */

/**
 * 昼夜模式（外观组里的二级菜单）
 *
 * 三个功能：
 *   1. 模式：跟随设备 / 固定日间 / 固定夜间。
 *      跟随 = 读设备的 prefers-color-scheme；设备日夜变化时再按预设切一次。
 *   2. 昼夜壁纸：日间/夜间各记一张酒馆壁纸，切模式时换。
 *   3. 按昼夜换主题：日间/夜间各记一个酒馆主题（UI Theme），切模式时换。
 *
 * 边界（很重要）：
 *   - 这里**不改变酒馆自身的配色认知**：不写主题 CSS、不碰 color-scheme、
 *     不假装设备是亮/暗。CSS 的 prefers-color-scheme 由浏览器按系统求值，
 *     页面脚本改不了（CSSWG #10249 的结论），所以「让页面以为」这条走不通；
 *     真要换外观，只能换壁纸/换主题——也就是本模块的两个动作。
 *   - 换主题走酒馆自己的 /theme 命令，换壁纸走 /bg 命令：
 *     两者都会走酒馆原本的保存流程，不另造一套状态。
 *   - 状态存在 extension_settings（账号级，跟插件其它设置一致）。
 *     所以「固定日间/夜间」是全账号一份；只有「跟随设备」才是每台设备按自己的系统走。
 */
export const DayNightModule = {
    name: 'stmd_day_night',

    defaultSettings: () => ({
        enabled: false,     // 总开关：跟「全局字体替换」「壁纸取色」同一种交互
        mode: 'follow',
        wallpaper: { enabled: false, day: '', night: '' },
        theme: { enabled: false, day: '', night: '' },
        // 页面底色：有些插件把页面元素撑高后，露出来的 html 画布是浏览器默认的纯黑/纯白。
        // 给 html 补一个跟页面协调的底色（页面主色或自定义颜色）。
        pageBg: { enabled: false, mode: 'main', color: PAGE_BG_DEFAULT_COLOR },
    }),

    _bound: false,
    _mq: null,
    _onSystemChange: null,
    _onVisibility: null,
    _lastEffective: '',

    _listObserver: null,        // 盯酒馆的壁纸墙 / 主题下拉
    _visibilityObserver: null,  // 盯本面板从隐藏变可见
    _listRefreshTimer: null,
    _listsDirty: true,
    _refreshing: null,

    // ── 设置 ────────────────────────────────────────────────

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = this.defaultSettings();
        }
        const settings = extension_settings[this.name];
        const defaults = this.defaultSettings();

        settings.mode = normalizeMode(settings.mode);
        settings.enabled = Boolean(settings.enabled);
        for (const key of ['wallpaper', 'theme']) {
            if (!settings[key] || typeof settings[key] !== 'object') settings[key] = { ...defaults[key] };
            for (const field of Object.keys(defaults[key])) {
                if (settings[key][field] === undefined) settings[key][field] = defaults[key][field];
            }
            settings[key].enabled = Boolean(settings[key].enabled);
            settings[key].day = String(settings[key].day || '');
            settings[key].night = String(settings[key].night || '');
        }
        settings.pageBg = normalizePageBg(settings.pageBg);
        return settings;
    },

    saveSettings() {
        script.saveSettingsDebounced();
    },

    // ── 面板 HTML ───────────────────────────────────────────

    renderSettingsHtml() {
        const s = this.getSettings();
        const seg = (field, options, current) => `<div class="stmd-seg" data-field="${field}">` + options
            .map(([value, label]) => `<button type="button" class="stmd-seg-btn ${value === current ? 'active' : ''}" data-dn-field="${field}" data-value="${value}">${label}</button>`)
            .join('') + '</div>';

        const feature = (key, title, note, dayLabel, nightLabel, dayField, nightField) => `
            <label class="checkbox_label" title="${note}">
                <input type="checkbox" id="stmd_dn_${key}_enabled" ${s[key].enabled ? 'checked' : ''}>
                <span>${title}</span>
            </label>
            <div class="stmd-dn-pair" id="stmd_dn_${key}_panel" style="${s[key].enabled ? '' : 'display: none;'}">
                <label class="stmd-dn-field"><span>${dayLabel}</span>
                    <select id="${dayField}" class="text_pole" data-dn-key="${key}" data-dn-slot="day"></select>
                </label>
                <label class="stmd-dn-field"><span>${nightLabel}</span>
                    <select id="${nightField}" class="text_pole" data-dn-key="${key}" data-dn-slot="night"></select>
                </label>
            </div>`;

        return `
            <div class="sub-setting-description" style="margin-bottom: 8px;">
                ${t('dayNight.introNote')}
            </div>

            ${seg('mode', [['follow', t('dayNight.modeFollow')], ['day', t('dayNight.day')], ['night', t('dayNight.night')]], s.mode)}
            <div class="sub-setting-description" style="margin-bottom: 10px;">
                ${t('dayNight.followNote')}
            </div>

            ${feature('wallpaper', t('dayNight.wallpaperTitle'),
                t('dayNight.wallpaperNote'),
                t('dayNight.day'), t('dayNight.night'), 'stmd_dn_wallpaper_day', 'stmd_dn_wallpaper_night')}

            ${feature('theme', t('dayNight.themeTitle'),
                t('dayNight.themeNote'),
                t('dayNight.day'), t('dayNight.night'), 'stmd_dn_theme_day', 'stmd_dn_theme_night')}

            <label class="checkbox_label" title="${t('dayNight.pageBgTitle')}">
                <input type="checkbox" id="stmd_dn_pagebg_enabled" ${s.pageBg.enabled ? 'checked' : ''}>
                <span>${t('dayNight.pageBgLabel')}</span>
            </label>
            <div class="stmd-dn-pair" id="stmd_dn_pagebg_panel" style="${s.pageBg.enabled ? '' : 'display: none;'}">
                <label class="stmd-dn-field"><span>${t('dayNight.colorSource')}</span>
                    <select id="stmd_dn_pagebg_mode" class="text_pole">
                        <option value="main" ${s.pageBg.mode === 'main' ? 'selected' : ''}>${t('dayNight.usePageMain')}</option>
                        <option value="custom" ${s.pageBg.mode === 'custom' ? 'selected' : ''}>${t('dayNight.customColor')}</option>
                    </select>
                </label>
                <label class="stmd-dn-field"><span>${t('dayNight.custom')}</span>
                    <input type="color" id="stmd_dn_pagebg_color" value="${s.pageBg.color}"
                        style="width:52px;height:26px;padding:0;border:0;background:transparent;"
                        ${s.pageBg.mode === 'custom' ? '' : 'disabled'}>
                </label>
                <div class="stmd-dn-status" id="stmd_dn_pagebg_preview"></div>
                <div class="sub-setting-description" style="margin: 0; font-size: 0.85em;">
                    ${t('dayNight.pageBgNote1')}
                    ${t('dayNight.pageBgNote2')}
                </div>
            </div>

            <div class="stmd-dn-status" id="stmd_dn_status"></div>
            <div class="stmd-dn-actions">
                <button type="button" class="menu_button" id="stmd_dn_reapply" title="${t('dayNight.reapplyTitle')}">${t('dayNight.reapply')}</button>
            </div>`;
    },

    bindSettingsEvents() {
        if (this._bound) return;
        this._bound = true;

        const $doc = $(document);

        // 总开关：跟「全局字体替换」「壁纸取色」一样，关掉就整块停手
        $doc.on('change.stmdDayNight', '#misc_day_night_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = this.getSettings();
        settings.enabled = enabled;
        this.saveSettings();
            if (enabled) {
                this.clearRecord();       // 重新开启时允许按当前模式再执行一次
                this.watchLists();
                void this.refreshLists();
                void this.apply('enable');
            } else {
                this.unwatch();
                this.unwatchLists();
                this.removePageBg();
                this.setStatus(t('dayNight.disabledStatus'));
            }
        });

        // 三态按钮
        $doc.on('click.stmdDayNight', '.stmd-seg-btn[data-dn-field="mode"]', (event) => {
            const button = event.currentTarget;
            const mode = normalizeMode(button.dataset.value);
            this.getSettings().mode = mode;
            button.closest('.stmd-seg')?.querySelectorAll('.stmd-seg-btn')
                .forEach((item) => item.classList.toggle('active', item === button));
            this.saveSettings();
            void this.apply('mode');
        });

        // 壁纸 / 主题两个开关
        for (const key of ['wallpaper', 'theme']) {
            $doc.on(`change.stmdDayNight`, `#stmd_dn_${key}_enabled`, (event) => {
                const enabled = $(event.currentTarget).is(':checked');
                this.getSettings()[key].enabled = enabled;
                $(`#stmd_dn_${key}_panel`).toggle(enabled);
                this.saveSettings();
                void this.apply(`${key}-toggle`);
            });
        }

        // 四个下拉（壁纸 日/夜、主题 日/夜）
        $doc.on('change.stmdDayNight', '#stmd_dn_wallpaper_day, #stmd_dn_wallpaper_night, #stmd_dn_theme_day, #stmd_dn_theme_night', (event) => {
            const select = event.currentTarget;
            const key = select.dataset.dnKey;
            const slot = select.dataset.dnSlot;
            if (!key || !slot || !this.getSettings()[key]) return;
            this.getSettings()[key][slot] = String(select.value || '');
            this.saveSettings();
            // 改的就是当前这一档 → 立刻生效，给个即时反馈
            void this.apply(`${key}-${slot}`);
        });

        // 页面底色：开/关、来源（页面主色 / 自定义）、自定义颜色
        $doc.on('change.stmdDayNight', '#stmd_dn_pagebg_enabled', (event) => {
            const enabled = $(event.currentTarget).is(':checked');
            this.getSettings().pageBg.enabled = enabled;
            $('#stmd_dn_pagebg_panel').toggle(enabled);
            this.saveSettings();
            this.applyPageBg();
        });
        $doc.on('change.stmdDayNight', '#stmd_dn_pagebg_mode', (event) => {
            const pageBg = this.getSettings().pageBg;
            pageBg.mode = event.currentTarget.value === 'custom' ? 'custom' : 'main';
            const colorInput = document.getElementById('stmd_dn_pagebg_color');
            if (colorInput) colorInput.disabled = pageBg.mode !== 'custom';
            this.saveSettings();
            this.applyPageBg();
        });
        $doc.on('input.stmdDayNight change.stmdDayNight', '#stmd_dn_pagebg_color', (event) => {
            const value = String(event.currentTarget.value || '');
            if (!/^#[0-9a-f]{6}$/i.test(value)) return;
            this.getSettings().pageBg.color = value;
            this.saveSettings();
            this.applyPageBg();
        });

        // 壁纸取色重新算完之后（换壁纸了）：主色模式跟着刷新底下的 html 底色
        if (!this._themeColorBound) {
            this._themeColorBound = true;
            document.addEventListener('stmd:theme-color', () => {
                const pageBg = this.getSettings().pageBg;
                if (this.getSettings().enabled && pageBg.enabled && pageBg.mode === 'main') this.applyPageBg();
            });
        }

        // 展开「详细设置」时刷新列表：用户可能刚导入过主题/壁纸
        $doc.on('click.stmdDayNight', '#day_night_settings_panel .sub-setting-toggle', () => {
            void this.refreshLists();
        });

        // 手动重新应用：无视「上次已经切过」的记录（比如你手动换过主题，想让它按预设再钉一次）
        $doc.on('click.stmdDayNight', '#stmd_dn_reapply', () => {
            this.clearRecord();
            void this.apply('manual-force', { force: true });
        });
    },

    // ── 初始化 ─────────────────────────────────────────────

    init() {
        this.bindSettingsEvents();
        this.refreshUi();
        this.watchLists();
        if (!this.getSettings().enabled) {
            this.unwatch();
            this.removePageBg();
            debug('[模块-昼夜模式] 总开关关着，不执行。');
            return;
        }
        void this.apply('init');
        debug('[模块-昼夜模式] 初始化完成。');
    },

    // ── 列表同步（壁纸 / 主题）──────────────────────────────
    //
    // 问题：酒馆里新加一张壁纸、新导入一个主题之后，面板里的下拉不会自己更新。
    //
    // 做法（不轮询、不加定时器、不常驻请求）：
    //   1. 盯酒馆自己的两个 DOM 容器——#bg_menu_content（壁纸墙）和 #themes（主题下拉）。
    //      它每次增删壁纸/主题都会重建这两个节点，MutationObserver 收到变化只置一个「脏」标记；
    //   2. 真正拉列表要等面板真的显示出来：面板从隐藏变可见时（IntersectionObserver）拉一次，
    //      展开「详细设置」时也拉一次；面板没开就只记脏，不花任何请求。
    //   这样一次「加壁纸」的代价只是一次 mute 回调 + 面板可见时的一次小 POST。

    watchLists() {
        if (!this._listObserver) {
            const targets = [document.getElementById('bg_menu_content'), document.getElementById('themes')].filter(Boolean);
            if (targets.length) {
                this._listsDirty = true;
                this._listObserver = new MutationObserver(() => {
                    this._listsDirty = true;
                    clearTimeout(this._listRefreshTimer);
                    // 合并连续变动（一次删除会重画很多节点），半秒后再决定要不要拉
                    this._listRefreshTimer = setTimeout(() => this.refreshIfVisible(), 500);
                });
                for (const el of targets) this._listObserver.observe(el, { childList: true });
            }
        }
        // 面板可能在 init 之后才被构建（懒建），所以每次调用都尝试挂一次可见性观察
        this.watchPanel();
    },

    /** 手机上开关抽屉不会触发点击：面板从隐藏变可见时补一次列表（面板不存在就等下次） */
    watchPanel() {
        if (this._visibilityObserver) return;
        const panel = document.getElementById('day_night_settings_panel');
        if (!panel || !('IntersectionObserver' in window)) return;
        this._visibilityObserver = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting) && this._listsDirty) void this.refreshLists();
        });
        this._visibilityObserver.observe(panel);
    },

    unwatchLists() {
        this._listObserver?.disconnect();
        this._visibilityObserver?.disconnect();
        clearTimeout(this._listRefreshTimer);
        this._listObserver = null;
        this._visibilityObserver = null;
        this._listRefreshTimer = null;
    },

    /** 面板可见才拉列表（隐藏时只留脏标记，等下次可见） */
    refreshIfVisible() {
        const panel = document.getElementById('day_night_settings_panel');
        if (!panel || panel.offsetParent === null) return;
        if (!this._listsDirty) return;
        void this.refreshLists();
    },

    /** 把设置写回面板（面板重建后要靠它恢复 UI 状态） */
    refreshUi() {
        const s = this.getSettings();
        const master = document.getElementById('misc_day_night_toggle');
        if (master) master.checked = s.enabled;
        document.querySelectorAll('.stmd-seg-btn[data-dn-field="mode"]').forEach((button) => {
            button.classList.toggle('active', button.dataset.value === s.mode);
        });
        for (const key of ['wallpaper', 'theme']) {
            const checkbox = document.getElementById(`stmd_dn_${key}_enabled`);
            if (checkbox) checkbox.checked = s[key].enabled;
            $(`#stmd_dn_${key}_panel`).toggle(s[key].enabled);
            for (const slot of ['day', 'night']) {
                const select = document.getElementById(`stmd_dn_${key}_${slot}`);
                if (select) select.value = s[key][slot] || '';
            }
        }
        const pb = s.pageBg;
        const pbEnabled = document.getElementById('stmd_dn_pagebg_enabled');
        if (pbEnabled) pbEnabled.checked = pb.enabled;
        $('#stmd_dn_pagebg_panel').toggle(pb.enabled);
        const pbMode = document.getElementById('stmd_dn_pagebg_mode');
        if (pbMode) pbMode.value = pb.mode;
        const pbColor = document.getElementById('stmd_dn_pagebg_color');
        if (pbColor) {
            pbColor.value = pb.color;
            pbColor.disabled = pb.mode !== 'custom';
        }
        this.renderPageBgPreview();
        this.renderStatus();
    },

    /** 填四个下拉：壁纸来自酒馆背景列表，主题来自 #themes（酒馆主题下拉本来就有全部名字）。
     *  同名并发只跑一次；跑完清掉「脏」标记。 */
    async refreshLists() {
        if (this._refreshing) return this._refreshing;
        this._refreshing = this._fillLists().finally(() => {
            this._refreshing = null;
        });
        return this._refreshing;
    },

    async _fillLists() {
        const settings = this.getSettings();

        const themes = this.listThemes();
        for (const select of document.querySelectorAll('#stmd_dn_theme_day, #stmd_dn_theme_night')) {
            const current = settings.theme[select.dataset.dnSlot] || '';
            select.innerHTML = `<option value="">${t('dayNight.noSwitchOption')}</option>` + themes
                .map((name) => `<option value="${this.escapeHtml(name)}">${this.escapeHtml(name)}</option>`)
                .join('');
            // 预设的名字可能已经被删掉：仍然留在列表里并标记，避免静默失效
            const known = Boolean(current) && themes.includes(current);
            if (current && !known) {
                select.insertAdjacentHTML('beforeend', `<option value="${this.escapeHtml(current)}">${t('dayNight.themeMissingOption', { name: this.escapeHtml(current) })}</option>`);
            }
            // 名字已经不存在的，下拉定位到「未选择」，让用户自己重选；
            // 不替他清掉设置里的旧值（万一文件只是临时不在/名字改回来了还能救）
            select.value = known ? current : '';
        }

        const backgrounds = await this.listBackgrounds();
        for (const select of document.querySelectorAll('#stmd_dn_wallpaper_day, #stmd_dn_wallpaper_night')) {
            const current = settings.wallpaper[select.dataset.dnSlot] || '';
            select.innerHTML = `<option value="">${t('dayNight.noWallpaperOption')}</option>` + backgrounds
                .map((name) => `<option value="${this.escapeHtml(name)}">${this.escapeHtml(name)}</option>`)
                .join('');
            const exact = Boolean(current) && backgrounds.includes(current);
            // 可能只是被压成了别的后缀：能按主名对上就不用吓人，把真实文件名标出来
            const matched = exact || !current ? current : resolveWallpaperName(current, backgrounds);
            if (current && !exact) {
                const label = matched
                    ? t('dayNight.wallpaperMatchedOption', { current, matched })
                    : t('dayNight.wallpaperNotFoundOption', { current });
                select.insertAdjacentHTML('beforeend', `<option value="${this.escapeHtml(current)}">${this.escapeHtml(label)}</option>`);
            }
            // 完全对不上（连同名不同后缀都没有）→ 定位到「未选择」；能按主名对上的保持选中
            select.value = matched ? current : '';
        }

        this._listsDirty = false;
        if (!themes.length || !backgrounds.length) {
            this.setStatus(t('dayNight.listsUnavailable'), true);
        }
    },

    listThemes() {
        const names = [];
        document.querySelectorAll('#themes option').forEach((option) => {
            const value = option.value;
            if (value && !names.includes(value)) names.push(value);
        });
        return names;
    },

    async listBackgrounds() {
        const ctx = this.context();
        if (!ctx?.getRequestHeaders) return [];
        try {
            const response = await fetch('/api/backgrounds/all', {
                method: 'POST',
                headers: ctx.getRequestHeaders(),
                body: JSON.stringify({}),
            });
            if (!response.ok) return [];
            const data = await response.json();
            return (data?.images || []).map((image) => image.filename).filter(Boolean);
        } catch (error) {
            debug('[模块-昼夜模式] 背景列表读取失败:', error);
            return [];
        }
    },

    // ── 执行 ───────────────────────────────────────────────

    context() {
        return window.SillyTavern?.getContext?.() ?? null;
    },

    systemIsDark() {
        return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
    },

    /** 当前该用的页面底色（读 CSS 变量 / 壁纸取色的缓存值，不额外计算） */
    currentPageBgColor() {
        const pageBg = this.getSettings().pageBg;
        if (!pageBg.enabled) return '';
        const root = getComputedStyle(document.documentElement);
        const readVar = (name) => String(root.getPropertyValue(name) || '').trim();
        const theme = window.STModelDisplay?.theme || {};
        return resolvePageBgColor(pageBg, {
            dominant: theme.dominant || readVar('--stmd-wall-dominant'),
            accent: theme.accent || readVar('--stmd-accent'),
            tint: readVar('--SmartThemeBlurTintColor'),
        });
    },

    /**
     * 把页面底色刷到 html 上（不是 body：body 的底色是酒馆主题的毛玻璃 tint，不能动）。
     * 用独立 <style> + CSS 变量，关闭时整块移除，恢复原样。
     */
    applyPageBg() {
        const settings = this.getSettings();
        const STYLE_ID = 'stmd-page-bg-style';
        if (!settings.enabled || !settings.pageBg.enabled) {
            this.removePageBg();
            return '';
        }
        const color = this.currentPageBgColor();
        if (!color) {
            this.removePageBg();
            this.renderPageBgPreview();
            return '';
        }
        let style = document.getElementById(STYLE_ID);
        if (!style) {
            style = document.createElement('style');
            style.id = STYLE_ID;
            (document.head || document.documentElement).appendChild(style);
        }
        style.textContent = 'html { background-color: var(--stmd-page-bg) !important; }';
        document.documentElement.style.setProperty('--stmd-page-bg', color);
        this.renderPageBgPreview(color);
        return color;
    },

    removePageBg() {
        document.getElementById('stmd-page-bg-style')?.remove();
        document.documentElement.style.removeProperty('--stmd-page-bg');
        this.renderPageBgPreview();
    },

    renderPageBgPreview(color = '') {
        const el = document.getElementById('stmd_dn_pagebg_preview');
        if (!el) return;
        const pageBg = this.getSettings().pageBg;
        if (!pageBg.enabled) { el.textContent = ''; return; }
        const effective = color || this.currentPageBgColor();
        if (!effective) { el.textContent = t('dayNight.noColorAvailable'); return; }
        el.textContent = pageBg.mode === 'custom'
            ? t('dayNight.pageBgActiveCustom', { color: effective })
            : t('dayNight.pageBgActiveMain', { color: effective });
    },

    async apply(reason = 'manual', options = {}) {
        const settings = this.getSettings();
        if (!settings.enabled) {
            this.unwatch();
            this.removePageBg();
            return { reason, disabled: true, skipped: true };
        }
        const plan = resolveActions({
            mode: settings.mode,
            systemIsDark: this.systemIsDark(),
            wallpaper: settings.wallpaper,
            theme: settings.theme,
        });
        this._lastEffective = plan.effective;

        const wanted = {
            effective: plan.effective,
            theme: plan.theme || '',
            wallpaper: plan.wallpaper || '',
        };
        /** @type {ApplyDetail} */
        const detail = { ...plan, reason, skipped: false };
        // 页面底色跟「上一档记录」无关：每次都按当前设置刷一遍（成本就是一次 style 赋值）
        const pageBg = this.applyPageBg();
        if (pageBg) detail.pageBg = pageBg;

        // 「上次已经切到这一档、并且生效过」就不再跑一遍。
        // 只对自动路径生效（页面载入 / 设备昼夜变化 / 回到前台），
        // 用户点模式按钮或改预设时不走这条，免得点了没反应。
        // 记录存 localStorage：每台设备各记各的（主题是账号级的，但"这台设备上次做过什么"是本机的）。
        const record = this.readRecord();
        const sameAsLast = sameAsRecord(record, wanted);
        if (AUTO_REASONS.has(reason) && !options.force && sameAsLast) {
            detail.skipped = true;
            this.watch();
            this.setStatus(t('dayNight.skippedStatus', {
                when: detail.mode === 'follow'
                    ? (plan.effective === 'day' ? t('dayNight.deviceIsDay') : t('dayNight.deviceIsNight'))
                    : (plan.effective === 'day' ? t('dayNight.fixedDay') : t('dayNight.fixedNight')),
            }));
            debug('[模块-昼夜模式] 跳过（与上次记录一致）:', detail);
            return detail;
        }

        // 先换主题：换主题会让酒馆重写整套 custom_css，壁纸不受影响；
        // 反过来的话，换主题时不会碰壁纸，但顺序上放前面更稳。
        detail.themeResult = plan.theme ? await this.applyTheme(plan.theme) : 'skip';
        detail.wallpaperResult = plan.wallpaper ? await this.applyWallpaper(plan.wallpaper) : 'skip';
        // 实际落到画面上的文件名：可能是同名不同后缀的那张（见 resolveWallpaper）
        detail.wallpaperActual = detail.wallpaperResult === 'skip' ? '' : (this._lastWallpaperActual || plan.wallpaper || '');
        // 酒馆允许给单个聊天锁背景（chat_metadata.custom_background），锁住时全局壁纸不落到画面上：
        // 我们照常换全局那张（别的聊天能用），但要告诉用户这个聊天看不到变化。
        detail.lockedBackground = Boolean(detail.wallpaper && this.context()?.chatMetadata?.custom_background);

        // 只有真的落地了才记：名字找不到这类失败不记，下次还会再试
        if (this.isDone(detail.themeResult) && this.isDone(detail.wallpaperResult)) {
            this.writeRecord({ ...wanted, at: Date.now() });
        }

        this.watch();
        this.setStatus(this.describe(detail), this.isProblem(detail));
        debug('[模块-昼夜模式] apply:', detail);
        try {
            document.dispatchEvent(new CustomEvent('stmd:day-night', { detail }));
        } catch { /* ignore */ }
        return detail;
    },

    /** 这一步算不算「不用再做」：切换成功、本来就已经是它、或者根本没配 */
    isDone(result) {
        return result === 'ok' || result === 'matched' || result === 'unchanged' || result === 'skip';
    },

    // ── 「本机上次做过什么」记录（localStorage，每台设备各一份） ──

    readRecord() {
        try {
            const raw = localStorage.getItem(RECORD_KEY);
            const value = raw ? JSON.parse(raw) : null;
            return value && typeof value === 'object' ? value : null;
        } catch {
            return null;
        }
    },

    writeRecord(record) {
        try {
            localStorage.setItem(RECORD_KEY, JSON.stringify(record));
        } catch { /* 隐私模式写不进去：退化成每次都执行，不影响功能 */ }
    },

    clearRecord() {
        try {
            localStorage.removeItem(RECORD_KEY);
        } catch { /* ignore */ }
    },

    describe(detail) {
        const modeLabel = { follow: t('dayNight.modeFollow'), day: t('dayNight.modeFixedDay'), night: t('dayNight.modeFixedNight') }[detail.mode] || detail.mode;
        const whenLabel = detail.effective === 'day' ? t('dayNight.slotDay') : t('dayNight.slotNight');
        const parts = [];

        if (detail.mode === 'follow') {
            parts.push(detail.effective === 'day' ? t('dayNight.deviceIsDay') : t('dayNight.deviceIsNight'));
        } else {
            parts.push(detail.effective === 'day' ? t('dayNight.fixedDay') : t('dayNight.fixedNight'));
        }

        if (detail.theme) {
            parts.push(detail.themeResult === 'unchanged' ? t('dayNight.themeAlready', { theme: detail.theme })
                : detail.themeResult === 'missing' ? t('dayNight.themeNotFound', { theme: detail.theme })
                    : t('dayNight.themeSwitched', { theme: detail.theme }));
        } else if (this.getSettings().theme.enabled) {
            parts.push(t('dayNight.themeNotChosen', { when: whenLabel }));
        }

        if (detail.wallpaper) {
            parts.push(detail.wallpaperResult === 'unchanged' ? t('dayNight.wallpaperAlready', { wallpaper: detail.wallpaper })
                : detail.wallpaperResult === 'matched' ? t('dayNight.wallpaperMatched', { actual: detail.wallpaperActual || detail.wallpaper, original: detail.wallpaper })
                : detail.wallpaperResult === 'missing' ? t('dayNight.wallpaperNotFound', { wallpaper: detail.wallpaper })
                    : t('dayNight.wallpaperSwitched', { wallpaper: detail.wallpaper }));
            if (detail.lockedBackground && detail.wallpaperResult !== 'unchanged') {
                parts.push(t('dayNight.chatBackgroundLocked'));
            }
        } else if (this.getSettings().wallpaper.enabled) {
            parts.push(t('dayNight.wallpaperNotChosen', { when: whenLabel }));
        }

        if (detail.pageBg) parts.push(t('dayNight.pageBgApplied', { color: detail.pageBg }));

        if (!this.getSettings().theme.enabled && !this.getSettings().wallpaper.enabled && !this.getSettings().pageBg.enabled) {
            parts.push(t('dayNight.nothingEnabled'));
        }

        return `${modeLabel} · ${parts.join(' · ')}`;
    },

    isProblem(detail) {
        return detail.themeResult === 'missing' || detail.wallpaperResult === 'missing';
    },

    setStatus(text, warn = false) {
        // 面板是懒建的：状态先记下来，等面板建好/刷新界面时再画
        this._status = { text: String(text || ''), warn: Boolean(warn) };
        this.renderStatus();
    },

    renderStatus() {
        const el = document.getElementById('stmd_dn_status');
        if (!el) return;
        const { text, warn } = this._status || { text: '', warn: false };
        el.textContent = text;
        el.classList.toggle('stmd-dn-warn', warn);
    },

    async applyTheme(name) {
        const ctx = this.context();
        if (!ctx?.executeSlashCommandsWithOptions) return 'missing';
        if (ctx.powerUserSettings?.theme === name) return 'unchanged';
        // 主题名字来自酒馆自己的下拉。冷启动时本模块的 apply('init') 可能跑在
        // 酒馆建好 #themes 之前，那时列表是空的 —— 不能据此判「找不到」，
        // 否则会误报一次。列表非空时才预判，空列表交给酒馆自己执行、看结果。
        const known = this.listThemes();
        if (known.length && !known.includes(name)) return 'missing';

        await ctx.executeSlashCommandsWithOptions(`/theme ${this.quote(name)}`);
        return ctx.powerUserSettings?.theme === name ? 'ok' : 'missing';
    },

    /**
     * 酒馆的 /bg 命令不是直接查后台接口：它用当前 DOM 里的 .bg_example 做 Fuse 搜索。
     * 页面刚启动时背景墙可能还没渲染完，这时即使背景文件存在也会弹
     * 「No background found with name …」并返回空。等匹配的那一项出现再发命令。
     */
    waitForBackgroundDom(name, timeoutMs = 6000) {
        const has = () => [...document.querySelectorAll('.bg_example')]
            .some((el) => el.getAttribute('bgfile') === name);
        if (has()) return Promise.resolve(true);
        return new Promise((resolve) => {
            let timer;
            const finish = (ok) => {
                clearTimeout(timer);
                observer.disconnect();
                resolve(ok);
            };
            const observer = new MutationObserver(() => { if (has()) finish(true); });
            observer.observe(document.documentElement || document.body, { childList: true, subtree: true });
            timer = setTimeout(() => finish(has()), timeoutMs);
        });
    },

    async applyWallpaper(file) {
        const ctx = this.context();
        if (!ctx?.executeSlashCommandsWithOptions) return 'missing';
        this._lastWallpaperActual = file;

        /** 按名字换一次；只有真的换上了才返回 ok。 */
        const attempt = async (name) => {
            try {
                if ((await this.currentWallpaper()) === name) return 'unchanged';
                const result = await ctx.executeSlashCommandsWithOptions(`/bg ${this.quote(name)}`);
                if (result?.isError) return 'missing';
                return (await this.currentWallpaper()) === name ? 'ok' : 'missing';
            } catch {
                return 'missing';
            }
        };

        if ((await this.currentWallpaper()) === file) return 'unchanged';

        // 先读实际背景列表（同一张图可能被压成别的后缀），再等它的 DOM 项出现。
        // 否则启动瞬间的空背景墙会让 /bg 误报「未找到背景」，而且旧逻辑不会再重试。
        const backgrounds = await this.listBackgrounds();
        const resolved = resolveWallpaperName(file, backgrounds);
        if (backgrounds.length && !resolved) return 'missing';
        const actual = resolved || file;
        if (!(await this.waitForBackgroundDom(actual))) return 'missing';

        const result = await attempt(actual);
        if (result === 'ok') return actual === file ? 'ok' : 'matched';
        if (result === 'unchanged') return actual === file ? 'unchanged' : 'matched';
        return result;
    },

    /** /bg 不带参数会返回当前壁纸名（在 pipe 里） */
    async currentWallpaper() {
        const ctx = this.context();
        if (!ctx?.executeSlashCommandsWithOptions) return '';
        try {
            const result = await ctx.executeSlashCommandsWithOptions('/bg');
            return typeof result?.pipe === 'string' ? result.pipe : '';
        } catch {
            return '';
        }
    },

    // ── 设备昼夜监听 ───────────────────────────────────────

    watch() {
        const shouldWatch = this.getSettings().enabled && needsSystemWatch(this.getSettings());
        if (shouldWatch) {
            if (this._mq) return;
            this._mq = window.matchMedia('(prefers-color-scheme: dark)');
            this._onSystemChange = () => {
                debug('[模块-昼夜模式] 设备昼夜变化 →', this.systemIsDark() ? 'night' : 'day');
                void this.apply('system');
            };
            this._mq.addEventListener?.('change', this._onSystemChange);
            // iOS 切后台时事件可能丢：回到前台比一次「当前设备昼夜」和上次执行的是否一致，
            // 只有真的变了才动（避免覆盖用户手动换的主题/壁纸）
            this._onVisibility = () => {
                if (document.visibilityState !== 'visible') return;
                const planned = resolveActions({
                    mode: this.getSettings().mode,
                    systemIsDark: this.systemIsDark(),
                    wallpaper: this.getSettings().wallpaper,
                    theme: this.getSettings().theme,
                }).effective;
                if (planned !== this._lastEffective) void this.apply('visible');
            };
            document.addEventListener('visibilitychange', this._onVisibility);
            debug('[模块-昼夜模式] 已监听设备昼夜。');
            return;
        }
        this.unwatch();
    },

    unwatch() {
        if (this._mq && this._onSystemChange) this._mq.removeEventListener?.('change', this._onSystemChange);
        if (this._onVisibility) document.removeEventListener('visibilitychange', this._onVisibility);
        this._mq = null;
        this._onSystemChange = null;
        this._onVisibility = null;
    },

    // ── 小工具 ─────────────────────────────────────────────

    /** 斜杠命令参数：带空格/中文的名字要整体加引号 */
    quote(value) {
        return `"${String(value).replace(/(["\\])/g, '\\$1')}"`;
    },

    escapeHtml(value) {
        return String(value ?? '')
            .replaceAll('&', '&amp;')
            .replaceAll('<', '&lt;')
            .replaceAll('>', '&gt;')
            .replaceAll('"', '&quot;')
            .replaceAll("'", '&#39;');
    },
};
