import { script, extension_settings, ThemeColorModule, showToast, escapeHtml, debug } from './deps.js';
import { t } from '../shared/messages.js';

/** 从 Scrollbar.js 拆出：core（字段 + 方法）。成员在门面里合并成同一个对象，this 指向不变。 */
export const coreFields = {
    name: 'stmd_scrollbar',
    STYLE_ID: 'stmd-scrollbar-style',
    defaultSettings: Object.freeze({
        enabled: false,        // 当前是否已注入样式
        featureEnabled: true,  // 功能总开关：关掉后不注入、面板收起
        mode: 'fade',          // fade（系统原生条） | overlay（藏掉原生、自己画）
        colorSource: 'theme',  // theme | custom
        color: '#7fb3a3',
        alpha: 0.5,            // 自绘：素材透明度
        fadeAlpha: 0.5,        // 系统：原生条颜色的透明度（与自绘互不影响）
        width: 6,
        radius: 999,
        hollow: false,
        minLen: 24,            // 滑块最短长度（防止短内容小到看不见，参照 OverlayScrollbars 默认 33px）
        fadeIdle: 900,         // overlay 模式：松手后多久淡出（ms）

        // —— 自绘模式专用 ——
        thumbOffset: 0,        // 位置偏移 px：负数往左、正数往右
        side: 'right',         // 自绘条贴哪一侧：right | left（照顾左撇子）
        hitPad: 10,            // 命中区左右外扩 px（只扩命中，不改视觉宽度）
        shape: 'bar',          // bar | text | image | svg
        get thumbText() { return t('scrollbarCore.defaultThumbText'); }, // 文字形态的内容（符号或任意文字都行）
        textAlign: 'center',   // left | center | right（沿条宽方向）
        textDir: 'down',       // down | up | left | right（字的朝向）
        imageUrl: '',          // 图片形态的地址
        svgCode: '',           // SVG 形态的源码
        contentW: 0,           // 旧版材质宽（现作为「大小」的基准宽，0 = 跟随条宽）
        contentH: 0,           // 旧版材质高（现作为「大小」的基准高，0 = 跟随滑块长度）
        size: 12,              // 素材大小：宽度像素（默认 12px），或按倍率整体缩放，始终等比
        sizeUnit: 'px',        // px（宽度像素，默认） | x（倍率）
        debugHud: false,       // 调试 HUD：屏幕上显示帧率/时间线状态，排查卡顿时用
        selfTest: false,       // 设备自检：在屏幕上跑一组断言，真机上靠截图读取结果
        onlyChat: true,        // 白名单总开关：其他滚动区不响应，避免卡顿与兼容问题
        whitelistSel: ['#chat'],   // 白名单界面（CSS 选择器）：默认只有对话/欢迎界面
        autoSmooth: true,      // iOS：按实测事件间隔自适应补间（60–220ms 线性过渡，交给合成器）
        useTimeline: true,     // 是否尝试滚动时间轴（更跟手）；关掉 = 固定浮层 + 事件驱动（保底）
        appliedSnapshot: null, // 上一次点「应用」时的完整设置快照（刷新后按它渲染，未应用的改动不生效）
    }),

    OVERLAY_ID: 'stmd-sb-overlay',
    // 白名单可选项（面板里多选；默认只勾对话/欢迎界面）
    WHITELIST_OPTIONS: [
        { sel: '#chat', get label() { return t('scrollbarCore.wl.chat'); } },
        { sel: '#right-nav-panel', get label() { return t('scrollbarCore.wl.characters'); } },
        { sel: '#extensions_settings', get label() { return t('scrollbarCore.wl.extensions'); } },
        { sel: '.drawer-content', get label() { return t('scrollbarCore.wl.drawer'); } },
    ],
    // 设置类面板容器：这里的滚动区不算聊天区（不按输入框裁剪、不被 document 抢）
    PANEL_SELECTORS: '#extensions_settings, #extensions_settings2, #right-nav-panel, .drawer-content, #character_popup',
    _applied: null,           // 「已应用」的设置快照：浮层只认它，面板改动不进全局
    DIRTY_KEYS: Object.freeze([
        'mode', 'colorSource', 'color', 'alpha', 'fadeAlpha', 'width', 'radius', 'hollow', 'minLen', 'fadeIdle',
        'thumbOffset', 'hitPad', 'side', 'shape', 'thumbText', 'textAlign', 'textDir', 'onlyChat', 'whitelistSel', 'imageUrl', 'svgCode',
        'contentW', 'contentH', 'size', 'sizeUnit', 'autoSmooth', 'useTimeline',
    ]),
    OVERLAY_GEOM_MAX_AGE: 300,  // 几何缓存寿命(ms)：滚动中最多每 300ms 重算一次（每次都要读 layout，iOS 上尤其贵）
    OVERLAY_GEOM_MAX_AGE_IOS: 600,
    _overlayEl: null,
    _shadowRoot: null,          // 滑块所在 shadow root（逐帧写入隔离在主文档之外）
    _overlayThumb: null,
    _overlayTimer: null,
    _overlayRaf: null,
    _resizeRaf: 0,              // resize 合并到下一帧（事件里直接测量会每帧强制重排）
    _scrollHandler: null,
    _geom: null,        // 缓存几何：容器矩形/可视高/滑块长/可滚距离/可走行程
    _geomTs: 0,
    _lastActive: 0,     // 最近一次有效滚动的时间戳（淡出判定用）
    _lastScrollAt: 0,   // 最近一次滚动事件时间（决定是否继续逐帧跟随）
    _lastFrameAt: 0,    // 上一帧更新时间（iOS 同步更新用节流）
    _iosDevice: null,   // 缓存 iOS 判定（热路径里不重复跑 UA 判断）
    _tops: null,        // 每个滚动容器上次的 scrollTop（判断谁真的在滚）
    _timelineOk: false, // 支持 CSS 滚动驱动动画（Safari 26+ / Chrome 115+）
    _timelineBroken: false,
    _timelineChecked: false,
    _geomTimer: null,   // 滚动停止后补算几何的延时器
    _dbg: { frames: 0, measures: 0, writes: 0 },
    _hudEl: null,
    _hudTimer: null,
    _thumbRotate: '',   // 文字材质的旋转后缀（合成到同一条 transform 里）
    _composerRef: null,

};

export const coreMethods = {
    /** 快照副本：永远不带 appliedSnapshot 本身，否则每点一次「应用」就套一层，设置文件会越滚越大 */
    _snapshot(obj) {
        const copy = { ...obj };
        delete copy.appliedSnapshot;
        return copy;
    },

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = { ...this.defaultSettings };
        }
        const settings = extension_settings[this.name];
        for (const key of Object.keys(this.defaultSettings)) {
            if (!Object.hasOwnProperty.call(settings, key)) {
                settings[key] = this.defaultSettings[key];
            }
        }
        // iOS 上强制 fade（伪元素不渲染）
        // 旧版有三种模式，'persist' 已取消：迁移成 'fade'（同样是系统原生条）
        if (settings.mode === 'persist') settings.mode = 'fade';
        // 一次性迁移：1.19.1 的双驱动 bug 会让「关掉自动补间」变成滑块消失，用户因此在真机上关掉了它。
        // bug 已修，这里把它重新打开（只做一次，之后用户仍可自己关）。
        if (settings.smoothFix !== 1) {
            settings.autoSmooth = true;
            settings.smoothFix = 1;
        }
        return settings;
    },

    saveSettings() {
        script.saveSettingsDebounced();
    },

    isIOS() {
        return ThemeColorModule.isIOS();
    },

    escapeHtml(str) {
        return escapeHtml(str);   // 统一实现见 util.js
    },

    /** 实际使用的颜色（主题色或自定义） */
    getColorRgb(source = null) {
        const settings = source || this.getSettings();
        if (settings.colorSource === 'theme') {
            const rgb = ThemeColorModule.getAccentRgb();
            if (rgb && rgb.r + rgb.g + rgb.b > 0) return rgb;
        }
        return ThemeColorModule.hexToRgb(settings.color);
    },

    /** 浮层用的设置：有「已应用」快照就用快照，面板里的实时改动只影响预览 */
    _appliedSettings() {
        return this._applied || this.getSettings();
    },

    /** 判断面板里是否有「还没点应用」的改动（提示条用） */
    _settingsDirty() {
        const base = this._applied;
        if (!base) return false;
        const cur = this.getSettings();
        for (const k of this.DIRTY_KEYS) {
            // whitelistSel 是数组：直接比引用永远不相等，会一直误报「有未应用的改动」
            const a = base[k] ?? null;
            const b = cur[k] ?? null;
            if (typeof a === 'object' || typeof b === 'object') {
                if (JSON.stringify(a) !== JSON.stringify(b)) return true;
            } else if (a !== b) return true;
        }
        return false;
    },

    apply(silent = false, source = null) {
        const settings = source || this.getSettings();
        // 关键：这一刻的设置才生效。之后面板里怎么改都只影响预览，直到再次点应用。
        this._applied = this._snapshot(settings);
        // 只有真正点「应用」才更新持久化快照；加载时按快照渲染不覆盖快照
        if (!source) {
            this.getSettings().appliedSnapshot = this._snapshot(this._applied);
        }
        const css = this.buildCss(settings);
        let el = document.getElementById(this.STYLE_ID);
        if (!el) {
            el = document.createElement('style');
            el.id = this.STYLE_ID;
            document.head.appendChild(el);
        }
        el.textContent = css;
        settings.enabled = true;
        const lastScroller = this._lastScroller;
        if (settings.mode === 'overlay') this.startOverlay();
        else this.stopOverlay();
        if (settings.mode === 'overlay' && lastScroller) {
            // 跟谁：优先沿用“刚才真正在滚、且不是设置面板里的”容器；否则回到聊天区
            const chatEl = document.getElementById('chat');
            const inPanel = !!(lastScroller && lastScroller.closest
                && lastScroller.closest(this.PANEL_SELECTORS));
            const lastUsable = !!lastScroller && lastScroller.isConnected && !inPanel
                && lastScroller !== document.scrollingElement;
            const preferred = lastUsable
                ? lastScroller
                : ((chatEl && chatEl.scrollHeight > chatEl.clientHeight + 2) ? chatEl : lastScroller);
            this._lastScroller = preferred;
            this.drawOverlay(preferred);
        }
        this.saveSettings();
        this.refreshUi();
        const modeName = { fade: t('scrollbarSettings.mode.system'), overlay: t('scrollbarSettings.mode.custom') }[settings.mode] || settings.mode;
        if (!silent) showToast(t('scrollbarCore.appliedToast', { mode: modeName }));
        debug('[模块-滚动条] 已注入样式，模式:', settings.mode);
    },

    /* ===== 「用壁纸重点色」：颜色这一项免点「应用」 =====
       其余设置仍然要你确认；只有跟随主题色是例外——颜色是外部给的（壁纸取色），
       面板里没有"待确认的新颜色"这回事，等一次点击没有意义。
       注意只换颜色：不提交面板里其它还没应用的改动，也不动快照里的其它字段。 */
    syncThemeColor() {
        const applied = this._applied;
        if (!applied || applied.colorSource !== 'theme') return false;
        const settings = this.getSettings();
        if (!settings.featureEnabled || !settings.enabled) return false;
        const el = document.getElementById(this.STYLE_ID);
        if (!el) return false;
        el.textContent = this.buildCss(applied);
        // 自绘模式的滑块颜色写在 shadow root 里那份 <style> 上，刷新文档样式带不到
        const shadowStyle = this._shadowRoot?.querySelector?.('style');
        if (shadowStyle) shadowStyle.textContent = this._shadowCss();
        return true;
    },

    /** 切到「用壁纸重点色」：这一项立刻生效（先把已应用快照的色源改成 theme） */
    commitThemeColorSource() {
        const settings = this.getSettings();
        if (!settings.featureEnabled) return false;
        this._applied = this._snapshot(this._applied || settings);
        this._applied.colorSource = 'theme';
        // 同步持久化快照：否则刷新后色源还是旧值，用户会以为没生效
        settings.appliedSnapshot = this._snapshot(this._applied);
        settings.enabled = true;
        this.saveSettings();
        if (document.getElementById(this.STYLE_ID)) this.syncThemeColor();
        else this.apply(true, this._applied);   // 还没注入过样式：按已应用快照补一次
        return true;
    },

    /** 主题色模式下，透明度也算这一项的一部分：改了就生效（只搬当前模式那套透明度） */
    syncThemeAlpha() {
        const applied = this._applied;
        if (!applied || applied.colorSource !== 'theme') return false;
        const settings = this.getSettings();
        if (!settings.featureEnabled || !settings.enabled) return false;
        // fade 用 fadeAlpha、overlay 用 alpha，两套互不影响
        if (applied.mode === 'fade') applied.fadeAlpha = settings.fadeAlpha;
        else applied.alpha = settings.alpha;
        settings.appliedSnapshot = this._snapshot(applied);
        this.saveSettings();
        this.syncThemeColor();
        return true;
    },

    /** 拖动滑杆时每帧重写样式太重：按 80ms 合并一次 */
    _syncThemeAlphaSoon() {
        if (this._themeSyncTimer) clearTimeout(this._themeSyncTimer);
        this._themeSyncTimer = setTimeout(() => {
            this._themeSyncTimer = null;
            this.syncThemeAlpha();
        }, 80);
    },

    /** 功能总开关：关掉时立刻撤掉已注入的样式（不发提示） */
    setFeatureEnabled(on) {
        const settings = this.getSettings();
        settings.featureEnabled = !!on;
        if (!on) {
            document.getElementById(this.STYLE_ID)?.remove();
            this.stopOverlay();
            settings.enabled = false;
        }
        this.saveSettings();
        this.refreshUi();
        debug('[模块-滚动条] 总开关:', on ? '开' : '关');
    },

    clear() {
        document.getElementById(this.STYLE_ID)?.remove();
        this.stopOverlay();
        const settings = this.getSettings();
        settings.enabled = false;
        settings.appliedSnapshot = null;
        this._applied = this._snapshot(settings);   // 清除后也重置基线，提示条不要挂着
        this.saveSettings();
        this.refreshUi();
        showToast(t('scrollbarCore.clearedToast'));
        debug('[模块-滚动条] 已清除样式（恢复原生）');
    },

    init() {
        const settings = this.getSettings();
        // 旧版每次应用会把上一次的快照再套进新快照里（appliedSnapshot.appliedSnapshot…），
        // 设置文件会连带图片 dataURL 一起层层膨胀；这里顺手压平一次。
        if (settings.appliedSnapshot) settings.appliedSnapshot = this._snapshot(settings.appliedSnapshot);
        // 刷新后按「上次应用时的快照」渲染：面板里没点应用的改动不应该生效
        const snap = settings.appliedSnapshot;
        if (snap && typeof snap === 'object') this._applied = this._snapshot(snap);
        if (settings.featureEnabled && settings.enabled) this.apply(true, snap && typeof snap === 'object' ? this._applied : null);
        else if (!settings.featureEnabled) {
            document.getElementById(this.STYLE_ID)?.remove();
            this.stopOverlay();
        }
        // 没应用过也要有个基线，否则「有未应用改动」的提示永远不出现
        if (!this._applied) this._applied = this._snapshot(settings);
        this.refreshUi();
        window.STModelDisplay = window.STModelDisplay || {};
        window.STModelDisplay.scrollbar = this;   // 基准脚本/调试读取 _dbg 与内部状态（只读）
        debug('[模块-滚动条] 初始化完成，模式:', settings.mode);
    },
};
