import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { ThemeColorModule } from './ThemeColor.js';
import { showToast } from './Toast.js';
import { escapeHtml, debug } from './util.js';

/**
 * 滚动条美化
 *
 * 两种模式（1.9.0 起收掉了原来的「常驻（安卓）」）：
 *   fade    → 系统原生条，只用 scrollbar-color 上色：桌面是 overlay 会淡出、安卓是经典条常驻、
 *              iOS 也是覆盖式；粗细/圆角/空心改不了（浏览器不给接口）。
 *   overlay → 藏掉原生条，自己在浮层里画：宽度/圆角/空心/材质随便调，但要接受 JS 驱动的代价。
 *
 * 旧的 'persist' 保存值在 getSettings() 里迁移成 'fade'，不会失效。
 *
 * 注入 = 往 <head> 里写一个 <style id="stmd-scrollbar-style">；清除 = 删掉它。
 */
export const ScrollbarModule = {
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
        thumbText: '一心不乱', // 文字形态的内容（符号或任意文字都行）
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
        { sel: '#chat', label: '对话/欢迎界面' },
        { sel: '#right-nav-panel', label: '角色/聊天列表' },
        { sel: '#extensions_settings', label: '扩展设置面板' },
        { sel: '.drawer-content', label: '侧边抽屉' },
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

    buildCss(source = null) {
        const s = source || this.getSettings();
        // 颜色也要跟着传入的快照走：否则刷新后「没点应用」的改色会静默生效，
        // 而透明度取的却是快照，两半来自不同来源。
        const { r, g, b } = this.getColorRgb(s);
        // 系统模式用 fadeAlpha，自绘用 alpha —— 两套透明度互不影响
        const a = Math.min(Math.max(Number(s.mode === 'fade' ? s.fadeAlpha : s.alpha) || 0, 0.02), 1);
        const rgba = `rgba(${r}, ${g}, ${b}, ${a})`;

        if (s.mode === 'fade') {
            return `/* 小美化集 · 滚动条（原生淡出模式） */
html, html body, html body :not(.no-scrollbar):not(.stmd-preview-text) {
    scrollbar-width: thin !important;
    scrollbar-color: ${rgba} transparent !important;
}
`;
        }

        if (s.mode === 'overlay') {
            // 白名单开（默认）：对话/欢迎界面用浮层自绘，藏掉它自己的原生条；
            // 其他界面退回「上色系统滑块」——纯 CSS 一次性注入，滚动时没有任何 JS 开销。
            const onlyChat = s.onlyChat !== false;
            const wl = this._whitelistSelectors();
            const wlCss = wl.map((sel) => `html body ${sel}`).join(', ');
            const nativeRules = onlyChat
                ? `html, html body, html body :not(.no-scrollbar):not(.stmd-preview-text) {
    scrollbar-width: thin !important;
    scrollbar-color: ${rgba} transparent !important;
}
/* 老内核（不支持 scrollbar-color 的 Safari）：退回用 ::-webkit-scrollbar 上色 */
@supports not (scrollbar-color: red blue) {
    html body :not(.no-scrollbar):not(.stmd-preview-text)::-webkit-scrollbar {
        width: 8px;
        height: 8px;
    }
    html body :not(.no-scrollbar):not(.stmd-preview-text)::-webkit-scrollbar-thumb {
        background-color: ${rgba};
        border-radius: 8px;
    }
    html body :not(.no-scrollbar):not(.stmd-preview-text)::-webkit-scrollbar-track {
        background: transparent;
    }
}
${wlCss} {
    scrollbar-width: none !important;
    scrollbar-color: auto !important;
}
${wl.map((sel) => `html body ${sel}::-webkit-scrollbar`).join(', ')}, html body #${this.OVERLAY_ID}::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
}`
                : `html, html body, html body :not(.no-scrollbar):not(.stmd-preview-text) {
    scrollbar-width: none !important;
    scrollbar-color: auto !important;
}
html::-webkit-scrollbar, html body::-webkit-scrollbar,
html body :not(.no-scrollbar):not(.stmd-preview-text)::-webkit-scrollbar {
    display: none !important;
    width: 0 !important;
    height: 0 !important;
}`;
            const clipTargets = onlyChat
                ? `${wlCss}, html body .stmd-tracked`
                : 'html body #chat, html body .scrollableInner, html body .drawer-content, html body .stmd-tracked';
            return `/* 小美化集 · 滚动条（自绘模式：${onlyChat ? '对话界面自绘 + 其他界面上色系统条' : '全部自绘'}） */
${nativeRules}
/* 阻断滚动链：滚到底后动量不要再传给 document，否则滑块会在两套映射间跳 */
${clipTargets} {
    overscroll-behavior: contain !important;
    /* 贴边时滑块会伸进 padding 区，WebKit 会把它算成可滚动溢出 → 容器能左右拖。
       这里直接禁掉横向滚动：视觉不影响（本来也是垂直滚动条），体感更像原生。 */
    overflow-x: clip !important;
}
#${this.OVERLAY_ID} {
    position: fixed;
    pointer-events: none;
    z-index: 3000;
    opacity: 0;
    transition: opacity .18s ease;
    contain: layout paint;   /* 不用 strict：固定定位上的 size containment 会让刚创建的浮层迟迟不进入正常滚动合成状态 */
}
#${this.OVERLAY_ID}.stmd-visible { opacity: 1; }
`;
        }

        // 只剩两种模式：fade（系统原生条，只上色）与 overlay（自绘）。
        // 旧版保存的 'persist' 在 getSettings() 里已迁移成 'fade'，走不到这里。
        return `/* 小美化集 · 滚动条（兜底：系统原生条） */
html, html body, html body :not(.no-scrollbar):not(.stmd-preview-text) {
    scrollbar-width: thin !important;
    scrollbar-color: ${rgba} transparent !important;
}
`;
    },

    /**
     * 滑块自身的样式。必须放在 shadow root 里：
     * 主文档里每帧写内联样式 → 主题的大选择器（含 58 处 :has()）把整页标脏 →
     * 实测每帧 30ms 样式重算、滚动从 16.7ms 掉到 66ms。shadow 里的样式失效不出来。
     */
    /** 素材的原生宽高比（宽/高）；拿不到返回 null（按 1:1 处理） */
    _materialAspect(settings) {
        const shape = settings.shape;
        if (shape === 'svg') {
            const code = settings.svgCode || '';
            const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(code);
            if (vb) {
                const w = Number(vb[1]), h = Number(vb[2]);
                if (w > 0 && h > 0) return w / h;
            }
            const wm = /<svg[^>]*\bwidth\s*=\s*["']([\d.]+)/i.exec(code);
            const hm = /<svg[^>]*\bheight\s*=\s*["']([\d.]+)/i.exec(code);
            if (wm && hm && Number(wm[1]) > 0 && Number(hm[1]) > 0) return Number(wm[1]) / Number(hm[1]);
            return null;
        }
        if (shape === 'image') {
            const url = settings.imageUrl || '';
            if (!url) return null;
            if (this._aspectCache && this._aspectCache[url]) return this._aspectCache[url];
            // 异步量原图比例，拿到后让浮层重算一次
            const img = new Image();
            img.onload = () => {
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    this._aspectCache = this._aspectCache || {};
                    this._aspectCache[url] = img.naturalWidth / img.naturalHeight;
                    this._invalidateOverlay();
                }
            };
            img.src = url;
            return null;
        }
        return null;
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

    _shadowCss() {
        const s = this._appliedSettings();
        const { r, g, b } = this.getColorRgb(s);
        const a = Math.min(Math.max(Number(s.alpha) || 0, 0.02), 1);
        const rgba = `rgba(${r}, ${g}, ${b}, ${a})`;
        const radius = Math.min(Math.max(Number.isFinite(Number(s.radius)) ? Number(s.radius) : 999, 0), 999);
        const textJustify = s.textAlign === 'left' ? 'flex-start' : s.textAlign === 'right' ? 'flex-end' : 'center';
        const hitPad = Math.min(Math.max(Number(s.hitPad), 0) || 0, 24);
        // SVG 自带颜色时保持原样；纯几何图才按统一色上色
        const svgHasOwnColors = /fill\s*[:=]|stroke\s*[:=]|<(image|linearGradient|radialGradient)/i.test(s.svgCode || '');
        return `
.t {
    position: absolute;
    right: 0;
    top: 0;
    font-style: normal;
    pointer-events: auto;
    touch-action: none;
    cursor: grab;
    width: 100%;
    background: ${s.hollow ? 'transparent' : rgba};
    border: ${s.hollow ? `1px solid ${rgba}` : '0'};
    border-radius: ${radius}px;
    box-sizing: border-box;
}
/* 透明命中区：放在滑块自己的 ::before 上 —— 只有一个会动的元素，
   iOS 上少一层 composite，滑块跟手更好（外扩范围由宿主宽度兜住） */
.t::before {
    content: '';
    position: absolute;
    inset: -10px var(--stmd-hit-r, 0px) -10px var(--stmd-hit-l, 0px);   /* 命中区只往容器内侧扩 */
    pointer-events: auto;
}
/* 贴左侧时：滑块靠左，命中区往右扩 */
:host(.stmd-side-left) .t { left: 0; right: auto; }
:host(:not(.stmd-visible)) .t { pointer-events: none; }
:host(:not(.stmd-visible)) .t::before { pointer-events: none; }
:host(.stmd-dragging) .t { cursor: grabbing; }
/* 材质：文字 / 图片 / SVG 时不填充、不描边、不圆角 —— 材质本身是什么样就画什么样，
   不会被圆角裁掉（色条才需要胶囊底框） */
:host(.stmd-shape-text) .t,
:host(.stmd-shape-image) .t,
:host(.stmd-shape-svg) .t {
    background: transparent;
    border: 0;
    border-radius: 0;
}
:host(.stmd-shape-text) .t {
    display: flex;
    align-items: center;
    justify-content: ${textJustify};
    overflow: visible;
    color: ${rgba};                       /* 统一颜色：文字直接用它 */
    font-size: ${Math.min(Math.max(Number(s.width) || 6, 6), 20)}px;
    line-height: 1;
    white-space: pre;
}
:host(.stmd-shape-image) .t {
    background-image: url("${String(s.imageUrl || '').replace(/"/g, '%22')}");
    background-size: 100% 100%;
    background-repeat: no-repeat;
}
:host(.stmd-shape-svg) .t {
    overflow: visible;
    opacity: ${a};                        /* 统一透明度：整体作用在 SVG 上 */
    color: ${rgba};                       /* 供 currentColor 使用 */
}
/* ===== 时间线模式：把宿主放进滚动容器里 =====
   Safari 不支持 timeline-scope 的跨树命名，所以不用命名时间线：
   宿主 sticky 钉在滚动口顶部（高度 0 不占位），滑块用隐式 scroll(nearest) —— 最近祖先滚动容器就是聊天区。 */
:host(.stmd-rail) {
    order: -9999 !important;   /* #chat 是 flex 容器，ST 给 show_more 设了 order:-1；轨道必须排第一，
                                  否则 sticky 的流内位置与粘住位置差 45px（滑块回顶反向/到底停半路） */
    contain: none !important;   /* paint containment 会连滑块一起裁掉 */
    position: sticky !important;
    top: 0 !important;
    left: 0 !important;
    height: 0 !important;
    width: 100% !important;
    margin: 0 !important;
    padding: 0 !important;
    overflow: visible !important;
    pointer-events: none;
    z-index: 5;
}
:host(.stmd-rail) .t {
    animation: stmd-ride linear both;
    animation-timeline: scroll(nearest);
}
@keyframes stmd-ride {
    from { translate: 0 0; }
    to { translate: 0 var(--stmd-sb-travel, 0px); }
}
:host(.stmd-shape-svg) .t > svg {
    width: 100%;
    height: 100%;
    display: block;
}
${svgHasOwnColors ? '' : ':host(.stmd-shape-svg) .t > svg * { fill: currentColor; stroke: currentColor; }'}
`;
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
        const modeName = { fade: '系统', overlay: '自绘' }[settings.mode] || settings.mode;
        if (!silent) showToast(`滚动条已应用（${modeName}）`);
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
        showToast('已清除，恢复原生滚动条');
        debug('[模块-滚动条] 已清除样式（恢复原生）');
    },

    /* ===== 自绘模式引擎 =====
       一条铁律：滚动中绝不能每帧改布局（width/height/left/top 都算）。
       酒馆页面本身在滚动时也大量读几何（jQuery :visible、getBoundingClientRect），
       只要我们把布局标脏，它们每读一次就是一次整页重排。实测 overlay 模式帧间隔从
       16.7ms 掉到 66ms（约 20fps），就是这条引起的。

       所以拆成两档：
         · 每帧（_frame）：只读 scrollTop，只写 thumb 的 transform —— 合成层，不重排
         · 几何（_measure）：容器矩形/可视高/滑块长/可滚距离/行程，缓存最多 150ms 重算一次
       滚动事件里不读任何 layout，只登记容器 + 排一帧。
       淡出用「活动时间戳 + 自续约定时器」，不再每帧 clearTimeout/setTimeout。 */
    /** 能力检测：只判断 CSS 是否认识这些属性；真正的可用性由运行时探针决定 */
    _detectTimeline() {
        const can = (prop, value) => {
            try { return !!(CSS && CSS.supports && CSS.supports(prop, value)); } catch (e) { return false; }
        };
        const scrollFn = can('animation-timeline', 'scroll()');
        const named = can('animation-timeline', '--stmd-sb');
        this._capFlags = (scrollFn ? 'S' : '-') + (named ? 'N' : '-');
        // 运行时探针否过一次之后，就不再尝试轨道模式（否则会重建→再失败→死循环）
        const want = this.getSettings().useTimeline !== false;
        this._timelineOk = want && (scrollFn || named) && !this._railDisabled;
        this._timelineBroken = false;
        this._timelineChecked = false;
        this._timelineProbe = 0;
        this._timelineWhy = '';
        this._clearProbeTimers();
    },

    startOverlay() {
        this.stopOverlay();
        this._detectTimeline();
        const el = document.createElement('div');
        el.id = this.OVERLAY_ID;
        // 时间线可用：宿主进滚动容器（sticky 轨道 + 隐式 scroll(nearest)），位置交给合成器
        this._railMode = !!(this._timelineOk && !this._timelineBroken);
        if (this._railMode) el.classList.add('stmd-rail');
        // 滑块放进 shadow root：逐帧的 transform 写入不再触发主文档样式失效
        const shadow = el.attachShadow({ mode: 'open' });
        const style = document.createElement('style');
        style.textContent = this._shadowCss();
        const thumb = document.createElement('i');
        thumb.className = 't';
        shadow.append(style, thumb);
        if (this._railMode) {
            const host = this._lastScroller || document.getElementById('chat') || document.body;
            host.insertBefore(el, host.firstChild);
        } else {
            document.body.appendChild(el);
        }
        this._overlayEl = el;
        this._shadowRoot = shadow;
        this._overlayThumb = thumb;
        // 新建宿主：所有「同值不写」的缓存都要清掉，否则新宿主拿不到变量/首帧
        this._railTravel = null;
        this._lastMove = '';
        this.syncThumb();
        // 新建浮层后强制一次合成更新：Chromium 有时要等页面别处发生重绘，
        // 浮层才开始正常跟着滚动（表现为「刚点应用时很卡，动一下别处就恢复」）
        requestAnimationFrame(() => {
            const settle = this._overlayEl;
            if (!settle) return;
            settle.style.transform = 'translateZ(0)';
            void settle.offsetWidth;
            settle.style.transform = '';
        });
        // 命中区：视觉范围 + 透明外扩（#stmd_sb_hitpad），按住任意一处都能拖
        const startDrag = (e) => {
            const m = this._metrics;
            if (!m || m.visibleH <= m.thumbH || m.scrollable <= 0) return;
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            this._drag = { scroller: m.scroller, startY: e.clientY, startTop: m.scroller.scrollTop, travel: m.travel || Math.max(1, m.visibleH - m.thumbH), scrollable: m.scrollable };
            el.classList.add('stmd-dragging');
            thumb.style.transition = 'none';   // 拖动要 1:1 跟手，别做平滑
            this._markActive();
        };
        // 拖动：pointermove 可能一帧内来多次，一律排进 rAF 合并，避免一帧多写
        const onMove = (e) => {
            const d = this._drag;
            if (!d) return;
            const dy = e.clientY - d.startY;
            d.scroller.scrollTop = d.startTop + (dy / d.travel) * d.scrollable;
            this._schedule(d.scroller);
        };
        const endDrag = () => {
            if (!this._drag) return;
            const scroller = this._drag.scroller;
            this._drag = null;
            el.classList.remove('stmd-dragging');
            thumb.style.transition = '';   // 每次补间由 _frame 按事件间隔重新设置
            this._schedule(scroller);
        };
        thumb.addEventListener('pointerdown', startDrag);
        thumb.addEventListener('pointermove', onMove);
        thumb.addEventListener('pointerup', endDrag);
        thumb.addEventListener('pointercancel', endDrag);

        this._scrollHandler = (event) => {
            const target = event.target;
            const scroller = target === document ? document.scrollingElement : target;
            if (!(scroller instanceof Element)) return;
            this._schedule(scroller);
        };
        // 能力检测要宽：Safari 支持命名时间线但未必支持 scroll() 简写。
        // 真正的判定放在运行时（收两个滚动事件后看 animation.timeline 是否活跃），不支持会自动退回 JS。

        document.addEventListener('scroll', this._scrollHandler, { capture: true, passive: true });
        // iOS 地址栏折叠 / 键盘 / 旋屏会让容器矩形与可视高度真的变化，
        // 这是唯一允许“滚动中重算几何”的情况
        // R9：键盘动画期间会连发几十次 resize，每次同步 measure 等于每帧强制布局。
        // 旋屏/地址栏：立即量一次 + 160ms 尾延再量；键盘（visualViewport）：只做 120ms 合并。
        // 注意：只把 _geomTs 归零触发刷新，**不置空 _geom**（置空会让每个滚动事件都同步 measure）。
        const measureSoon = () => {
            const sc = this._lastScroller;
            if (!sc || !sc.isConnected || !this._overlayEl) return;
            this._geomTs = 0;
            this._measure(sc, performance.now());
        };
        this._resizeHandler = () => {
            // 合并到下一帧：拖窗口时 resize 能连发 60 次/秒，在事件里直接测量就是每帧强制重排
            if (!this._resizeRaf) {
                this._resizeRaf = requestAnimationFrame(() => {
                    this._resizeRaf = 0;
                    measureSoon();
                });
            }
            if (this._vpTimer) clearTimeout(this._vpTimer);
            this._vpTimer = setTimeout(() => { this._vpTimer = null; measureSoon(); }, 160);
        };
        this._vvHandler = () => {
            if (this._vvTimer) clearTimeout(this._vvTimer);
            this._vvTimer = setTimeout(() => { this._vvTimer = null; measureSoon(); }, 120);
        };
        window.addEventListener('resize', this._resizeHandler, { passive: true });
        window.visualViewport?.addEventListener('resize', this._vvHandler, { passive: true });
        debug('[模块-滚动条] 自绘模式已启动');
    },

    /** 预览框 / 输入框自己会滚，不能认领全局滚动条宿主 */
    /** 白名单：只有对话/欢迎界面（#chat）响应；关掉开关则恢复「所有滚动区都响应」 */
    _whitelistSelectors() {
        const list = this.getSettings().whitelistSel;
        const clean = Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x.trim()) : [];
        return clean.length ? clean : ['#chat'];
    },

    /** 白名单：只有选中的界面响应；关掉开关则恢复「所有滚动区都响应」 */
    _allowedScroller(sc) {
        if (this.getSettings().onlyChat === false) return true;
        if (!sc || !sc.matches) return false;
        try {
            // #chat 只认容器本身（里面的嵌套滚动区不抢）；其他界面允许是容器内部元素
            return this._whitelistSelectors().some((sel) => sc.matches(sel) || (sel !== '#chat' && sc.closest && sc.closest(sel)));
        } catch (e) {
            return false;
        }
    },

    _excludedScroller(sc) {
        try {
            if (sc.matches && sc.matches('textarea, input, select, [contenteditable="true"], [contenteditable=""]')) return true;
            // 编辑器类容器（柏宝箱的 CodeMirror、Monaco 等）：把轨道插进去会挤压内容、位置也会错
            if (sc.matches && sc.matches('.cm-scroller, .cm-editor, .CodeMirror, .CodeMirror-scroll, .monaco-editor, .ProseMirror')) return true;
            if (sc.closest && sc.closest('.stmd-preview-box, .stmd-preview-text, .cm-editor, .CodeMirror, .monaco-editor')) return true;
        } catch (e) { /* 老内核没有 matches/closest */ }
        return false;
    },

    /** 排一帧（同一帧内多次滚动/拖动只算一次）。不读 layout。 */
    _schedule(scroller) {
        // 白名单外的滚动区直接不理（不认领、不测量、不加锁）
        if (!this._allowedScroller(scroller)) return;
        if (!scroller) return;
        // 预览框/输入框自己会滚，绝不能把全局滚动条宿主搬进去（实测会被塞进 TEXTAREA、滑块消失）
        if (this._excludedScroller(scroller)) return;
        const sameAsTracked = scroller === this._lastScroller;
        // R11：同一容器且几何有效时不再读 layout（读 clientHeight/scrollHeight 会强制重排）。
        // 容器从可滚变不可滚的短暂窗口由 260ms 补算兜底。
        if (!sameAsTracked || !this._geom || !this._geom.active) {
            if (scroller.clientHeight < 40 || scroller.scrollHeight <= scroller.clientHeight + 2) return;
        }
        if (!this._tops) this._tops = new Map();
        const now = performance.now();
        // 记录每个容器自己的 scrollTop，用来判断“谁真的在滚”
        const prevTop = this._tops.get(scroller);
        const top = scroller.scrollTop;
        const moved = prevTop === undefined ? 0 : Math.abs(top - prevTop);
        this._tops.set(scroller, top);

        if (this._iosDevice === null) this._iosDevice = this.isIOS();
        if (this._iosDevice && scroller === document.scrollingElement) {
            const cur = this._lastScroller;
            // iOS 上 #chat 与 document 会交替发事件；只要当前跟的是真实元素，就无视 document 的抖动
            if (cur && cur.isConnected && cur !== document.scrollingElement && cur.scrollHeight > cur.clientHeight + 2) return;
        }
        // R10：改「认领容器」为两条路径共用的一套判定（以前轨道分支会绕过迟滞，3px 就能抢走宿主）
        if (!sameAsTracked) {
            const cur = this._lastScroller;
            const curUsable = !!cur && cur.isConnected
                && cur.scrollHeight > cur.clientHeight + 2
                && cur.getBoundingClientRect().height > 40;
            // 能用的情况下只有“真的滚了”才换容器：iOS 上 document 与 #chat 会交替发小抖动
            if (curUsable && moved < 12) return;
            this._lastScroller = scroller;
            this._geom = null;               // 换容器：几何立刻作废
            this._timelineChecked = false;   // 换容器 = 时间线要重新解析
            this._clearProbeTimers();
        }
        // 轨道模式：宿主必须待在当前容器里
        if (this._railMode && this._overlayEl && this._overlayEl.parentElement !== scroller) {
            scroller.insertBefore(this._overlayEl, scroller.firstChild);
            this._geom = null;
        }
        if (!this._lastScroller) return;
        // 标记被跟踪的容器：CSS 会对它锁 overflow-x，防止贴边滑块把任何滚动区撑成可左右拖
        // 只保留当前容器；换容器/关闭时把旧容器上的标记摘掉，否则它会被永久裁剪
        this._setTrackedScroller(this._lastScroller);
        this._lastScrollAt = now;
        if (this._geomTimer) clearTimeout(this._geomTimer);
        this._geomTimer = setTimeout(() => {
            this._geomTimer = null;
            const sc = this._lastScroller;
            if (sc && sc.isConnected && this._overlayEl) this._measure(sc, performance.now());
        }, 260);
        this._markActive();          // 用「真实的滚动/拖动事件」续约淡出，跟随帧不续约
        // iOS：Safari / WKWebView 在滚动期间会节流 requestAnimationFrame，
        // 排 rAF 会让滑块更新变稀疏（一跳一跳）。这里直接同步更新，只做 8ms 节流。
        if (this._iosDevice === null) this._iosDevice = this.isIOS();
        if (this._iosDevice) {
            if (performance.now() - this._lastFrameAt < 8) return;
            this._frame();
            return;
        }
        if (this._overlayRaf) return;
        this._overlayRaf = requestAnimationFrame(() => {
            this._overlayRaf = null;
            this._frame();
        });
    },

    /** 时间线多档重试判定（学本插件的标语模块：页面是慢慢长出来的，只给一次机会会误判） */
    _scheduleTimelineProbe() {
        if (this._probeTimers && this._probeTimers.length) return;
        this._probeTimers = [];
        for (const ms of [250, 1000, 3000]) {
            this._probeTimers.push(setTimeout(() => {
                if (this._timelineChecked || this._timelineBroken) return;
                const why = this._timelineWhyBroken();
                if (!why) {
                    this._timelineChecked = true;
                    this._timelineWhy = 'ok';
                    this._railFailures = 0;
                    const t = this._overlayThumb;
                    if (t) { t.style.transform = this._thumbRotate || ''; t.style.transition = ''; }
                    this._clearProbeTimers();
                    this.refreshUi();
                } else if (ms >= 3000) {
                    this._timelineWhy = why;
                    this._degradeToFixed();
                }
            }, ms));
        }
    },

    _clearProbeTimers() {
        (this._probeTimers || []).forEach((id) => clearTimeout(id));
        this._probeTimers = [];
    },

    /** 时间线是否真的在驱动滑块；返回空串表示活着，否则返回原因 */
    _timelineWhyBroken() {
        const thumb = this._overlayThumb;
        const scroller = this._lastScroller;
        if (!thumb || !scroller) return 'no-node';
        const anims = (thumb.getAnimations ? thumb.getAnimations() : [])
            .filter((a) => a.animationName === 'stmd-ride');
        if (!anims.length) return 'no-anim';
        const tl = anims[0].timeline;
        if (!tl) return 'no-timeline';
        if (tl === document.timeline) return 'document-timeline';   // 假活：被降级成普通时间线
        if (tl.currentTime === null) return 'null-time';
        const src = tl.source;
        if (src && src !== scroller) return 'source-mismatch';
        return '';
    },

    _degradeToFixed() {
        this._railFailures = (this._railFailures || 0) + 1;
        this._railDisabled = this._railFailures >= 2;   // 连续两次失败才本会话放弃轨道
        this._timelineBroken = true;
        this._clearProbeTimers();
        const sc = this._lastScroller;
        this.startOverlay();                            // 重建为固定浮层
        if (sc && sc.isConnected) { this._lastScroller = sc; this._schedule(sc); }
        this.refreshUi();
    },
    /** 每帧只做两件事：必要时补几何 + 写一次 transform */
    _frame() {
        this._dbg.frames++;
        this._lastFrameAt = performance.now();
        const scroller = this._lastScroller;
        const thumb = this._overlayThumb;
        if (!this._overlayEl || !thumb || !scroller || !scroller.isConnected) return;

        const now = performance.now();
        if (this._iosDevice === null) this._iosDevice = this.isIOS();
        const maxAge = this._iosDevice ? this.OVERLAY_GEOM_MAX_AGE_IOS : this.OVERLAY_GEOM_MAX_AGE;
        // 滚动进行中绝不重算几何：iOS 动量滚动期间容器矩形 / 输入框位置会抖，
        // 一重算 travel 就变，同一个比例会映射到不同位置 —— 这就是滑块乱跳/倒退的来源。
        const scrolling = now - this._lastScrollAt < 250;
        if (!this._geom || this._geom.scroller !== scroller || (!scrolling && now - this._geomTs >= maxAge)) {
            this._measure(scroller, now);
        }
        const g = this._geom;
        if (!g || !g.active) return;

        // 时间线模式（Safari 26+ / Chrome 115+）：位置由 CSS 动画在合成器上按真实滚动偏移算。
        // 关键：这条路径下 JS 绝不能再写 transform，否则会和动画的 translate 叠加，
        // 滑块被推到两倍行程外——表现就是"滑块不见了"，而且只有刷新才能恢复。
        const el0 = this._overlayEl;
        if (this._railMode && !this._timelineBroken && el0.classList.contains('stmd-rail')) {
            // 判定的方式参考本插件自己的「标语」模块：页面是慢慢长出来的，
            // 只给一次机会会误判（容器还没布局、时间线还没解析完就判死 → 偶发降级）。
            // 这里改成多档重试 [250, 1000, 3000]ms，任何一次判活就锁定。
            if (!this._timelineChecked) {
                this._scheduleTimelineProbe();
                thumb.style.transform = this._thumbRotate || '';   // 判定期间不写位移，避免双驱动
                thumb.style.transition = '';
            }
            if (!this._timelineBroken) return;   // 与「自动补间」开关无关：时间线模式下一律不写位置
        }

        const ratio = g.scrollable > 0 ? Math.min(Math.max(scroller.scrollTop / g.scrollable, 0), 1) : 0;

        // iOS：不用逐帧算，改成"合成器补间"——每个 scroll 事件只写一次目标位置，
        // 过渡时长跟着实测事件间隔走（60–220ms 线性）。插值由 Core Animation 在合成器上跑，
        // 不受 60Hz rAF 限制，也不会因为主线程被打断而掉帧。
        // 反向样本要连续 2 次才接受：动量期间零星的反向读数基本是噪声，直接采信就会"倒退"。
        if (this._iosDevice) {
            const on = this._appliedSettings().autoSmooth !== false;
            if (on) {
                const gapNow = now - (this._tPrev || now);
                this._tPrev = now;
                this._gap = this._gap ? (this._gap * 0.7 + gapNow * 0.3) : gapNow;
                const ms = Math.min(Math.max(this._gap, 60), 220);
                const dir = ratio > (this._ratioPrev ?? ratio) ? 1 : (ratio < (this._ratioPrev ?? ratio) ? -1 : 0);
                this._ratioPrev = ratio;
                if (dir !== 0 && dir !== this._dir) {
                    this._rev = (this._rev || 0) + 1;
                    if (this._rev < 2) return;      // 反向还没确认：先不动，避免倒退跳变
                } else {
                    this._rev = 0;
                }
                if (dir !== 0) this._dir = dir;
                thumb.style.transition = `transform ${Math.round(ms)}ms linear`;
            } else {
                thumb.style.transition = '';
            }
        } else if (thumb.style.transition) {
            thumb.style.transition = '';
        }

        // 唯一的高频写：合成层位移，不触发重排、不重绘滚动条以外的区域。
        // R13：同值不重复写（合成器属性也会被标脏，省一次是一次）
        const move = `translate3d(0, ${(ratio * g.travel).toFixed(2)}px, 0)` + this._thumbRotate;
        if (this._lastMove !== move) { this._dbg.writes++; thumb.style.transform = move; this._lastMove = move; }

        // 非 iOS：事件之外再补一层逐帧跟随（iOS 的 rAF 会被节流，走上面的同步路径）
        if (!this._iosDevice && performance.now() - this._lastScrollAt < 400 && !this._overlayRaf) {
            this._overlayRaf = requestAnimationFrame(() => {
                this._overlayRaf = null;
                this._frame();
            });
        }
    },

    /** #send_form 缓存（它的上沿决定浮层裁到哪） */
    _composerEl() {
        if (this._composerRef && this._composerRef.isConnected) return this._composerRef;
        this._composerRef = document.querySelector('#send_form');
        return this._composerRef;
    },

    /** 亮起来 + 续约淡出（定时器只在没有的时候建一个，不每帧重建） */
    _markActive() {
        this._lastActive = performance.now();
        const el = this._overlayEl;
        if (el && !el.classList.contains('stmd-visible')) el.classList.add('stmd-visible');
        if (!this._overlayTimer) {
            this._overlayTimer = setTimeout(() => this._idleTick(), this._idleMs());
        }
    },

    /** 设备自检：在屏幕上跑一组断言（真机没有 JS 控制台，靠截图读结果） */
    _selfTest(show) {
        if (!show) {
            this._selfTestEl?.remove();
            this._selfTestEl = null;
            if (this._selfTestTimer) clearInterval(this._selfTestTimer);
            this._selfTestTimer = null;
            return;
        }
        if (this._selfTestEl) return;
        const el = document.createElement('div');
        el.id = 'stmd-selftest';
        el.setAttribute('popover', 'manual');
        el.style.cssText = 'position:fixed;inset:auto 6px 6px auto;margin:0;z-index:99998;pointer-events:none;'
            + 'background:rgba(0,0,0,.78);color:#9f9;font:10px/1.45 monospace;padding:5px 7px;border-radius:5px;'
            + 'white-space:pre-wrap;max-width:calc(100vw - 16px)';
        document.body.appendChild(el);
        try { el.showPopover(); } catch (e) { /* 老内核 */ }
        this._selfTestEl = el;
        this._selfTestTick();
        this._selfTestTimer = setInterval(() => this._selfTestTick(), 1200);
    },

    /** 跑一遍断言并渲染成一行行 ✓/✗（✗ 后面带实际值，方便截图定位） */
    _selfTestTick() {
        const el = this._selfTestEl;
        if (!el) return;
        const out = [];
        const mark = (ok, detail) => out.push((ok === null ? '·' : ok ? '✓' : '✗') + (detail !== undefined && detail !== '' ? '(' + detail + ')' : ''));
        const sc = this._lastScroller;
        const g = this._geom;
        const thumb = this._overlayThumb;
        const thumbR = thumb?.getBoundingClientRect();
        const scR = sc?.getBoundingClientRect();
        const cs = sc ? getComputedStyle(sc) : null;
        const padT = cs ? (parseFloat(cs.paddingTop) || 0) : 0;

        // ① 覆盖层与路径
        mark(!!this._overlayEl && !!thumb, this._railMode ? 'rail' : 'fixed');
        // ② 时间线状态
        if (this._railMode) mark(!this._timelineBroken, this._timelineBroken ? (this._timelineWhy || 'broken') : (this._timelineChecked ? 'on' : '…'));
        else mark(null, 'n/a');
        // ③ 贴边：滑块右缘 vs 容器右缘
        const dRight = thumbR && scR ? Math.round(scR.right - thumbR.right) : null;
        mark(dRight === null ? null : Math.abs(dRight) <= 2, dRight);
        // ④ 不横拖：设置 scrollLeft 应无效
        let panned = null;
        if (sc) {
            const prev = sc.scrollLeft;
            sc.scrollLeft = 30;
            panned = sc.scrollLeft > 0;
            sc.scrollLeft = prev;
        }
        mark(panned === null ? null : !panned, panned === null ? '' : panned ? 'PANNED' : '');
        // ⑤ 行程 + ⑥ 映射：当前比例下 实际位移 应等于 比例×行程（不打断滚动）
        const travel = g && g.active ? g.travel : 0;
        // 主页还没进会话 / 容器不可滚时，没有行程是正常状态，不报错
        if (!sc || !g) mark(null, 'no-scroll');
        else mark(travel > 0, travel ? Math.round(travel) : 0);
        if (sc && thumbR && travel > 0 && scR) {
            const ratio = (sc.scrollTop || 0) / Math.max(1, sc.scrollHeight - sc.clientHeight);
            const baseTop = this._railMode ? (this._overlayEl.getBoundingClientRect().top - padT) : g.top;
            const actual = thumbR.top - baseTop;
            const expect = ratio * travel;
            mark(Math.abs(actual - expect) <= 3, Math.round(actual - expect));
        } else mark(null, 'idle');
        // ⑦ 材质盒（文字）：字形应落在滑块盒内
        const fit = thumb?.querySelector('.stmd-fit');
        if (fit && thumbR) {
            const fr = fit.getBoundingClientRect();
            const inside = fr.left >= thumbR.left - 1 && fr.right <= thumbR.right + 1 && fr.top >= thumbR.top - 1 && fr.bottom <= thumbR.bottom + 1;
            mark(inside, Math.round(fr.width) + 'x' + Math.round(fr.height));
        } else mark(null, 'bar');
        // ⑧ 模型名称显示（最后一条 AI 消息上是否有 wrapper）
        const ctx = window.SillyTavern?.getContext?.();
        const mdEnabled = !!(ctx?.extensionSettings?.model_display?.enabled);
        const hasChat = !!(ctx && ctx.chatId && Array.isArray(ctx.chat) && ctx.chat.some((m) => !m.is_user));
        const mes = document.querySelectorAll('#chat .mes:not([is_user="true"])');
        const lastMes = mes[mes.length - 1];
        if (!mdEnabled) mark(null, 'off');
        else if (!hasChat) mark(null, 'no-chat');   // 主页/欢迎页没有会话，不该算失败
        else if (!lastMes) mark(null, 'no-mes');
        else mark(!!lastMes.querySelector('.model-display-wrapper'), lastMes.querySelector('.model-display-wrapper') ? '' : 'missing');

        // ⑨ 白名单状态
        if (this.getSettings().onlyChat === false) mark(null, 'wl:off');
        else mark(true, 'wl:' + this._whitelistSelectors().join('|'));

        el.textContent = '自检 ' + (this._railMode ? 'rail' : 'fixed') + '  ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '\n' + out.join(' ');
    },
    /** 调试 HUD：屏幕上显示帧率与计数，用来在真机上定位卡顿（不参与应用/快照） */
    _hud(show) {
        if (!show) {
            this._hudEl?.remove();
            this._hudEl = null;
            if (this._hudRaf) cancelAnimationFrame(this._hudRaf);
            this._hudRaf = 0;
            return;
        }
        if (this._hudEl) return;
        const el = document.createElement('div');
        el.id = 'stmd-hud';
        // 放到浏览器顶层（Popover）：页面上任何 transform/filter 都不会把 fixed 带跑
        el.setAttribute('popover', 'manual');
        el.style.cssText = 'position:fixed;inset:auto auto 6px 6px;margin:0;z-index:99999;pointer-events:none;'
            + 'background:rgba(0,0,0,.72);color:#9f9;font:10px/1.35 monospace;padding:4px 6px;border-radius:4px;white-space:pre';
        if (this._railMode) {
            const host = this._lastScroller || document.getElementById('chat') || document.body;
            host.insertBefore(el, host.firstChild);
        } else {
            document.body.appendChild(el);
        }
        try { el.showPopover(); } catch (e) { /* 老内核没有 popover，退回普通 fixed */ }
        this._hudEl = el;
        let last = performance.now();
        let frames = 0;
        const loop = (t) => {
            frames++;
            if (t - last >= 500) {
                const fps = Math.round((frames * 1000) / (t - last));
                frames = 0;
                last = t;
                const d = this._dbg;
                const sc = this._lastScroller;
                const g = this._geom;
                const tlState = !this._timelineOk ? 'unsupported' : (this._timelineBroken ? ('broken:' + (this._timelineWhy || '?')) : (this._timelineChecked ? 'on' : 'probing'));
                el.textContent = 'fps ' + fps
                    + '\nframe ' + d.frames + '  measure ' + d.measures
                    + '\nscroller ' + (sc ? (sc.id || sc.className || sc.tagName) : '-')
                    + '\ntimeline ' + tlState + '  travel ' + (g && g.active ? Math.round(g.travel) : '-')
                    + '\nmode ' + (this._railMode ? 'rail' : 'fixed') + '  cap ' + this._capFlags
                    + '\nrect ' + (this._overlayThumb ? (() => { const q = this._overlayThumb.getBoundingClientRect(); return Math.round(q.left) + ',' + Math.round(q.top) + ' ' + Math.round(q.width) + 'x' + Math.round(q.height); })() : '-') + '  gap ' + (this._gap ? Math.round(this._gap) : '-') + '  sm ' + (this._appliedSettings().autoSmooth !== false ? 'on' : 'off')
                    + '\ngeom ' + (g && g.active ? 'on' : 'off') + '  vis ' + (this._overlayEl?.classList.contains('stmd-visible') ? 1 : 0);
            }
            if (this._hudEl) this._hudRaf = requestAnimationFrame(loop);
        };
        this._hudRaf = requestAnimationFrame(loop);
    },

    _idleMs() {        return Math.min(Math.max(Number(this._appliedSettings().fadeIdle) || 900, 200), 5000);
    },

    _idleTick() {
        this._overlayTimer = null;
        if (this._drag) return;                       // 拖动中不淡出
        const idle = this._idleMs();
        const since = performance.now() - this._lastActive;
        if (since < idle) {
            // 只等「剩余时间」：以前每次都重排整段 idle，最坏拖到 2×idle
            this._overlayTimer = setTimeout(() => this._idleTick(), Math.max(24, idle - since));
            return;
        }
        this._overlayEl?.classList.remove('stmd-visible');
    },
    /**
     * 让文字材质适配滑块长度：
     *  stretch 按长度比例缩放（字会纵向拉伸）
     *  repeat  把文字重复到填满
     *  center  只显示一次，居中
     * 只作用于自己的滑块盒子，不影响原生滚动条。
     */
    /** 文字材质的自然长度（不设「材质高」时滑块就取这个长度） */
    /**
     * 文字材质的自然盒：直接量字符 span 的尺寸。
     * 方向已经由 writing-mode 表达（横排/竖排），所以这里不需要再判断哪个轴是「长」——
     * 以前按方向猜轴，横排时把「文字的宽」当成了「滑块的长」，才导致字形被裁。
     */
    measureTextBox(thumb) {
        const span = thumb.querySelector('.stmd-fit');
        if (!span) return { w: 12, h: 16 };
        const r = span.getBoundingClientRect();
        return { w: Math.max(1, Math.ceil(r.width)), h: Math.max(1, Math.ceil(r.height)) };
    },


    /** 文字材质：保持原尺寸（不缩放、不重复），居中显示在按滚动比例给长度的滑块上 */
    fitTextToBox(thumb, s) {
        const span = thumb.querySelector('.stmd-fit');
        if (!span) return;
        span.style.transform = '';
        const text = s.thumbText || '❘';
        if (span.textContent !== text) span.textContent = text;   // 几何每次重算都会调，别白改 DOM
    },



    /** 把当前「材质」应用到浮层：色条 / 文字 / 图片 / SVG */
    syncThumb() {
        const el = this._overlayEl;
        const thumb = this._overlayThumb;
        if (!el || !thumb) return;
        const s = this._appliedSettings();
        const shape = ['bar', 'text', 'image', 'svg'].includes(s.shape) ? s.shape : 'bar';
        el.classList.remove('stmd-shape-bar', 'stmd-shape-text', 'stmd-shape-image', 'stmd-shape-svg');
        el.classList.add('stmd-shape-' + shape);
        el.classList.remove('stmd-side-left', 'stmd-side-right');
        el.classList.add(s.side === 'left' ? 'stmd-side-left' : 'stmd-side-right');

        // 文字方向：down = 竖排正向；left/right = 旋转 ±90°
        // 注意：位置由 _frame 统一写 translate3d，这里只把旋转拼进同一个 transform，
        // 否则两条 transform 会互相覆盖（旧的 top 定位不受影响，但现在不能用 top 了）
        thumb.style.writingMode = '';
        this._thumbRotate = '';
        if (shape === 'text') {
            thumb.textContent = '';
            const fit = document.createElement('span');
            fit.className = 'stmd-fit';
            fit.style.flex = '0 0 auto';      // 别被 flex 容器压缩：量自然尺寸时必须是真实字宽
            fit.style.whiteSpace = 'pre';
            fit.textContent = s.thumbText || '❘';
            thumb.appendChild(fit);
            // 字号 = 基准字号 × 大小（px 单位时直接用像素）
            const rawSize = Number(s.size);
            const sizeVal = s.sizeUnit === 'px'
                ? Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 12, 4), 200)
                : Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 1, 0.1), 40);
            const fontPx = s.sizeUnit === 'px'
                ? Math.min(Math.max(sizeVal, 4), 200)
                : Math.min(Math.max(sizeVal * 12, 4), 200);
            thumb.style.fontSize = fontPx + 'px';
            this.fitTextToBox(thumb, s);
            // 方向用 writing-mode 表达，不用 90° 旋转：
            // 旋转会让一个很高的滑块横向也占同样宽度，把滚动容器撑出左右滚动。
            this._thumbRotate = '';
            if (s.textDir === 'down' || s.textDir === 'up') {
                thumb.style.writingMode = 'horizontal-tb';
                thumb.style.textOrientation = '';
                if (s.textDir === 'up') this._thumbRotate = ' rotate(180deg)';   // 180° 不改变外接框
            } else {
                // vertical-rl + sideways：字形顺时针转 90° → 字底朝左；再转 180° → 字底朝右
                thumb.style.writingMode = 'vertical-rl';
                thumb.style.textOrientation = 'sideways';
                if (s.textDir === 'right') this._thumbRotate = ' rotate(180deg)';
            }
            thumb.style.transformOrigin = 'center center';
        } else if (shape === 'svg') {
            thumb.textContent = '';
            thumb.innerHTML = s.svgCode || '';
        } else {
            thumb.textContent = '';
            thumb.innerHTML = '';
        }
        // 位置由 _frame 写 translate3d；这里先同步一次旋转，改完材质立刻正确
        thumb.style.transform = `translate3d(0, 0, 0)${this._thumbRotate}`;
    },

    /** 几何重算：会读 layout，所以只在换容器 / 超过 150ms / 尺寸变化时调 */
    _measure(scroller, now) {
        this._dbg.measures++;
        const el = this._overlayEl;
        const thumb = this._overlayThumb;
        if (!el || !thumb) return;

        const settings = this._appliedSettings();
        const rect = scroller.getBoundingClientRect();
        const width = Math.min(Math.max(Number(settings.width) || 6, 2), 20);
        const scrollable = scroller.scrollHeight - scroller.clientHeight;

        // 聊天区会一直延伸到输入框底下。浮层若按 scroller 的整个高度画，就会压住输入框；
        // 原生滚动条不会（它只出现在滚动容器自己的可见区域里）。所以把浮层裁到输入框上沿为止。
        const composer = this._composerEl();
        const composerTop = composer ? Math.max(0, Math.min(composer.getBoundingClientRect().top, innerHeight)) : innerHeight;
        // R12：统一用 content box 做基准（固定浮层以前贴 padding box，轨道天然在 content box，
        // 同一设置下两条路径会差一个 padding）。主题常给 #chat 加 padding，差值能到 10/20px。
        const cs = getComputedStyle(scroller);
        const padT = parseFloat(cs.paddingTop) || 0;
        const padR = parseFloat(cs.paddingRight) || 0;
        const padL = parseFloat(cs.paddingLeft) || 0;
        const padB = parseFloat(cs.paddingBottom) || 0;
        const contentTop = rect.top + padT;
        const contentBottom = rect.bottom - padB;
        const contentRight = rect.right - padR;
        const contentLeft = rect.left + padL;
        const top = Math.max(rect.top, 0);
        // 设置面板里的滚动区不该被输入框上沿裁（它跟聊天区没关系）
        const inPanel = !!(scroller.closest && scroller.closest(this.PANEL_SELECTORS));
        const bottom = Math.min(rect.bottom, inPanel ? innerHeight : composerTop, innerHeight);
        const visibleH = Math.max(0, bottom - top);

        this._geomTs = now;

        if (scrollable <= 2 || visibleH < 48 || rect.bottom < 0 || rect.top > innerHeight) {
            this._geom = { scroller, active: false };
            el.classList.remove('stmd-visible');
            return;
        }

        // 素材大小：直接决定材质本身的尺寸（盒子 = 素材，不再包一层）
        //   px  → 宽度像素
        //   倍率 → 12px × 倍率（默认宽度就是 12px）
        const sizeUnit = settings.sizeUnit === 'px' ? 'px' : 'x';
        const rawSize = Number(settings.size);
        const size = sizeUnit === 'px'
            ? Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 12, 4), 400)
            : Math.min(Math.max(Number.isFinite(rawSize) ? rawSize : 1, 0.1), 40);
        const matWidth = sizeUnit === 'px' ? size : size * 12;

        const contentW = Math.min(Math.max(Number(settings.contentW) || 0, 0), 400);
        const contentH = Math.min(Math.max(Number(settings.contentH) || 0, 0), Math.max(visibleH, 8));
        const propLen = Math.max(24, Math.round(visibleH * (scroller.clientHeight / scroller.scrollHeight)));
        const shape = ['bar', 'text', 'image', 'svg'].includes(settings.shape) ? settings.shape : 'bar';

        let thumbH;
        let thumbWpx;
        if (shape === 'bar') {
            thumbWpx = Math.max(width, contentW);
            thumbH = contentH > 0 ? contentH : propLen;
        } else if (shape === 'text') {
            // 文字：盒子 = 素材自然尺寸（横排是「宽 × 行高」，竖排是「行高 × 长」）
            this.fitTextToBox(thumb, settings);
            const box = this.measureTextBox(thumb);
            thumbWpx = box.w;
            thumbH = box.h;
        } else {
            // 图片 / SVG：只给宽度，高度按素材原比例
            const aspect = this._materialAspect(settings) || 1;
            thumbWpx = Math.round(matWidth);
            thumbH = Math.round(matWidth / aspect);
        }
        // 材质再宽也不能比可视内容还宽（否则会在容器里制造横向溢出）
        const contentAvail = Math.max(8, scroller.clientWidth - padL - padR);
        thumbWpx = Math.min(thumbWpx, contentAvail);
        const trackW = shape === 'bar' ? Math.max(width, Math.round(thumbWpx)) : Math.max(4, Math.round(thumbWpx));
        if (shape === 'bar') thumbWpx = trackW;
        // 命中区：视觉不变，透明区域往外扩，方便抓住 6px 的细条（0 = 只按视觉范围）
        const hitPad = Math.min(Math.max(Number(settings.hitPad), 0) || 0, 24);
        const hostW = trackW + hitPad;
        const offset = Math.min(Math.max(Number(settings.thumbOffset) || 0, -200), 200);
        const side = settings.side === 'left' ? 'left' : 'right';
        // 钳在容器矩形内：偏移再大也不越过页面/容器边界（否则会把容器撑出横向滚动）
        const EDGE_SAFE = 0.5;   // 贴边但留半个像素：避免亚像素级横向溢出把容器撑成可左右滑
        const offsetEff = side === 'left'
            ? Math.max(offset, -rect.left + EDGE_SAFE)
            : Math.min(offset, innerWidth - rect.right - EDGE_SAFE);
        const left = Math.round(side === 'left' ? rect.left + offsetEff : rect.right - hostW + offsetEff);
        // 命中区只能往「容器内侧」扩：外侧留 0，内侧最多到容器边缘
        const thumbLeftPx = rect.right + offsetEff - thumbWpx;
        const inward = Math.max(0, Math.floor(thumbLeftPx - Math.max(rect.left, 0)));
        const outward = Math.max(0, Math.floor(Math.min(innerWidth, rect.right + offsetEff) - (thumbLeftPx + thumbWpx)));
        if (side === 'left') {
            el.style.setProperty('--stmd-hit-l', '0px');
            el.style.setProperty('--stmd-hit-r', Math.min(hitPad, outward) + 'px');
        } else {
            el.style.setProperty('--stmd-hit-l', Math.min(hitPad, inward) + 'px');
            el.style.setProperty('--stmd-hit-r', '0px');
        }

        // 最短长度保护只作用于色条：材质形状由素材自己的尺寸决定，不额外套盒子
        const minLen = Math.min(Math.max(Number(settings.minLen) || 24, 4), Math.max(visibleH, 4));
        thumbH = shape === 'bar'
            ? Math.min(Math.max(thumbH, minLen, Math.round(thumbWpx)), visibleH)
            : Math.min(Math.max(thumbH, 8), visibleH);

        const prev = this._geom && this._geom.scroller === scroller ? this._geom : null;
        // 长度迟滞：差不到 2px 就不改，免得流式输出时滑块一直微微变长变短
        if (prev && Math.abs(thumbH - prev.thumbH) < 2) thumbH = prev.thumbH;

        const boxTop = Math.round(top);
        const boxH = Math.round(visibleH);
        const thumbW = thumbWpx + 'px';

        // 只在值真的变了才写：写一次尺寸就是一次重排，页面里所有读几何的代码都得陪跑
        if (this._railMode) {
            // 轨道模式：宿主是滚动容器里的 sticky 零高节点，位置/尺寸交给 CSS。
            if (el.parentElement !== scroller) scroller.insertBefore(el, scroller.firstChild);
            if (!prev || prev.thumbW !== thumbW) { thumb.style.width = thumbW; }
            if (!prev || prev.thumbH !== thumbH) { thumb.style.height = thumbH + 'px'; }
            // 贴屏幕边：轨道宿主仍钉在 content box 顶部，但**滑块自己**用负偏移越进 padding 区。
            // （不能靠 sticky 的负 top：sticky 在顶部会被夹住，反而造成"只有滚动时才贴边"的偏移跳变）
            thumb.style.top = (-padT) + 'px';
            if (side === 'left') { thumb.style.left = (-padL + offsetEff + EDGE_SAFE) + 'px'; thumb.style.right = 'auto'; }
            else { thumb.style.right = (0 - padR - offsetEff - EDGE_SAFE) + 'px'; thumb.style.left = 'auto'; }
            const hostTop = el.getBoundingClientRect().top;
            const baseTop = hostTop - padT;                      // 滑块 0% 时的真实顶部 = padding 边
            const bottomLine = Math.min(rect.bottom, inPanel ? innerHeight : composerTop, innerHeight);
            const travel = Math.max(0, Math.round(bottomLine - baseTop - thumbH));
            if (this._railTravel !== travel) { el.style.setProperty('--stmd-sb-travel', travel + 'px'); this._railTravel = travel; }
        } else {
            if (!prev || prev.left !== left) { el.style.left = left + 'px'; }
            if (!prev || prev.top !== boxTop) { el.style.top = boxTop + 'px'; }
            if (!prev || prev.width !== hostW) { el.style.width = hostW + 'px'; }
            if (!prev || prev.height !== boxH) { el.style.height = boxH + 'px'; }
            if (!prev || prev.thumbW !== thumbW) { thumb.style.width = thumbW; }
            if (!prev || prev.thumbH !== thumbH) { thumb.style.height = thumbH + 'px'; }
        }

        // 文字材质：尺寸确定后再算（会读 layout，同样只在几何重算时做）
        if (settings.shape === 'text') {
            this.fitTextToBox(thumb, settings);
        }

        this._geom = {
            scroller, active: true,
            left, top: boxTop, width: hostW, height: boxH,
            thumbW, thumbH, travel: this._railMode ? (this._railTravel || 0) : Math.max(0, visibleH - thumbH),
            scrollable, visibleH,
        };
        this._metrics = { visibleH, thumbH, scrollable, scroller, travel: this._geom.travel };

    },

    /** 兼容旧调用点：本身只排一帧，不直接画 */
    drawOverlay(scroller) {
        this._schedule(scroller || this._lastScroller);
    },

    /**
     * 设置改动后（不点应用）：让浮层下一帧重算一次几何。
     * 目的不是改视觉，而是避免「改完设置后浮层尺寸/图层状态停在旧值」——
     * 实测这类残留会让后续滚动的滑块更新变慢，重新算一次就恢复。
     */
    _invalidateOverlay() {
        if (!this._overlayEl || !this._lastScroller) return;
        this._geom = null;
        if (this._invalidateTimer) clearTimeout(this._invalidateTimer);
        this._invalidateTimer = setTimeout(() => {
            this._invalidateTimer = null;
            this._schedule(this._lastScroller);
        }, 120);
    },

    /** 只保留一个 .stmd-tracked：旧容器的 overflow-x 锁必须解开 */
    _setTrackedScroller(scroller) {
        if (this._trackedEl && this._trackedEl !== scroller) {
            try { this._trackedEl.classList.remove('stmd-tracked'); } catch (e) { /* ignore */ }
            this._trackedEl = null;
        }
        if (!scroller) return;
        try {
            scroller.classList.add('stmd-tracked');
            this._trackedEl = scroller;
        } catch (e) { /* ignore */ }
    },

    _clearTrackedScroller() {
        if (!this._trackedEl) return;
        try { this._trackedEl.classList.remove('stmd-tracked'); } catch (e) { /* ignore */ }
        this._trackedEl = null;
    },

    stopOverlay() {
        if (this._scrollHandler) {
            document.removeEventListener('scroll', this._scrollHandler, { capture: true });
            this._scrollHandler = null;
        }
        if (this._resizeHandler) {
            window.removeEventListener('resize', this._resizeHandler);
            this._resizeHandler = null;
        }
        if (this._vvHandler) {
            window.visualViewport?.removeEventListener('resize', this._vvHandler);
            this._vvHandler = null;
        }
        if (this._vpTimer) { clearTimeout(this._vpTimer); this._vpTimer = null; }
        if (this._vvTimer) { clearTimeout(this._vvTimer); this._vvTimer = null; }
        if (this._overlayRaf) cancelAnimationFrame(this._overlayRaf);
        this._overlayRaf = null;
        if (this._resizeRaf) { cancelAnimationFrame(this._resizeRaf); this._resizeRaf = 0; }
        if (this._overlayTimer) clearTimeout(this._overlayTimer);
        this._overlayTimer = null;
        if (this._invalidateTimer) clearTimeout(this._invalidateTimer);
        this._invalidateTimer = null;
        document.getElementById(this.OVERLAY_ID)?.remove();
        this._overlayEl = null;
        this._shadowRoot = null;
        this._overlayThumb = null;
        this._lastScroller = null;
        this._clearTrackedScroller();
        this._geom = null;
        this._geomTs = 0;
        this._tops = null;
        if (this._geomTimer) clearTimeout(this._geomTimer);
        this._geomTimer = null;
        this._clearProbeTimers();
        this._lastActive = 0;
        this._metrics = null;
        this._drag = null;
        this._thumbRotate = '';
    },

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
        const shapeName = { bar: '色条', text: '文字', image: '图片', svg: 'SVG' }[s.shape] || '色条';
        sum('stmd_sect_look_sum', s.shape === 'bar'
            ? `${shapeName} · 宽 ${s.width}`
            : `${shapeName} · ${s.sizeUnit === 'px' ? `${s.size}px` : `${s.size}×`}`);
        sum('stmd_sect_place_sum', `${s.side === 'left' ? '贴左' : '贴右'} · 偏移 ${s.thumbOffset}`);
        const wlLabel = (sel) => (this.WHITELIST_OPTIONS.find((o) => o.sel === sel)?.label || sel);
        const wlPick = Array.isArray(s.whitelistSel) && s.whitelistSel.length ? s.whitelistSel : ['#chat'];
        sum('stmd_sect_scope_sum', s.onlyChat === false
            ? '全部界面'
            : (wlPick.length === 1 ? wlLabel(wlPick[0]) : `${wlLabel(wlPick[0])} 等 ${wlPick.length} 处`));
        sum('stmd_sect_perf_sum', s.useTimeline !== false ? '时间轴' : '事件驱动');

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
                <label class="checkbox_label"><input type="radio" name="stmd_sb_color_source" value="theme" ${s.colorSource === 'theme' ? 'checked' : ''}> <span>用壁纸重点色</span></label>
                <label class="checkbox_label"><input type="radio" name="stmd_sb_color_source" value="custom" ${s.colorSource === 'custom' ? 'checked' : ''}> <span>自定义</span></label>
                <input type="color" id="stmd_sb_color" value="${s.color}">
            </div>
            <div class="stmd-row stmd-alpha">
                <span class="stmd-hint">透明度</span>
                <input type="range" id="stmd_sb_alpha" min="0.02" max="1" step="0.01" value="${s.alpha}">
                <code id="stmd_sb_alpha_val">${Number(s.alpha).toFixed(2)}</code>
                <i id="stmd_sb_swatch" class="stmd-swatch-dot" title="当前颜色预览"></i>
            </div>
            <div class="stmd-row" id="stmd_sb_alpha_warn" style="display:none">
                <span class="stmd-hint" style="color:#e0b060">
                    透明度太低，滚动条会看不见（淡出模式尤其明显，建议 ≥ 0.25）
                </span>
            </div>`;

        // 只属于「色条」的一组：选了色条才显示，也只作用于色条
        const shapeRow = `
            <div class="stmd-row stmd-three-up" data-bar-row="1">
                <label class="stmd-cell">
                    <span class="stmd-hint">宽度</span>
                    <input type="number" id="stmd_sb_width" min="2" max="20" step="1" value="${s.width}" class="text_pole stmd-num">
                </label>
                <label class="stmd-cell">
                    <span class="stmd-hint">圆角</span>
                    <input type="number" id="stmd_sb_radius" min="0" max="999" step="1" value="${s.radius}" class="text_pole stmd-num">
                </label>
                <label class="stmd-cell">
                    <span class="stmd-hint">最短</span>
                    <input type="number" id="stmd_sb_minlen" min="4" max="200" step="1" value="${s.minLen}" class="text_pole stmd-num">
                </label>
            </div>
            <div class="stmd-row" data-bar-row="1">
                <label class="checkbox_label"><input type="checkbox" id="stmd_sb_hollow" ${s.hollow ? 'checked' : ''}> <span>空心描边</span></label>
            </div>`;

        // 文字/图片/SVG 共用「大小」：倍率或像素，始终等比
        const sizeRow = `
            <div class="stmd-row" id="stmd_sb_material_size">
                <span class="stmd-hint">大小</span>
                <input type="number" id="stmd_sb_size" min="0.1" max="400" step="0.1" value="${s.size}" class="text_pole stmd-num">
                <select id="stmd_sb_size_unit" class="text_pole">
                    <option value="x" ${s.sizeUnit !== 'px' ? 'selected' : ''}>倍率</option>
                    <option value="px" ${s.sizeUnit === 'px' ? 'selected' : ''}>px</option>
                </select>
                <span class="stmd-hint">等比缩放；倍率 1 = 现在的大小</span>
            </div>`;

        const wlLabel = (sel) => (this.WHITELIST_OPTIONS.find((o) => o.sel === sel)?.label || sel);
        const wlPick = Array.isArray(s.whitelistSel) && s.whitelistSel.length ? s.whitelistSel : ['#chat'];
        const wlSum = s.onlyChat === false
            ? '全部界面'
            : (wlPick.length === 1 ? wlLabel(wlPick[0]) : `${wlLabel(wlPick[0])} 等 ${wlPick.length} 处`);
        const shapeName = { bar: '色条', text: '文字', image: '图片', svg: 'SVG' }[s.shape] || '色条';
        const lookSum = s.shape === 'bar'
            ? `${shapeName} · 宽 ${s.width}`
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
                <span class="stmd-field-label">材质</span>
                <div class="stmd-opts stmd-opts-2x2">
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="bar" ${s.shape === 'bar' ? 'checked' : ''}> <span>色条</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="text" ${s.shape === 'text' ? 'checked' : ''}> <span>文字/符号</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="image" ${s.shape === 'image' ? 'checked' : ''}> <span>图片</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_shape" value="svg" ${s.shape === 'svg' ? 'checked' : ''}> <span>SVG</span></label>
                </div>
            </div>
            ${shapeRow}
            ${sizeRow}
            <div class="stmd-shape-panel" data-shape-panel="text">
                <div class="stmd-row">
                    <span class="stmd-hint">内容</span>
                    <textarea id="stmd_sb_thumb_text" class="text_pole stmd-grow" rows="2" placeholder="符号或任意文字（回车换行）">${this.escapeHtml(s.thumbText)}</textarea>
                </div>
                <div class="stmd-row">
                    <span class="stmd-hint">方向</span>
                    <select id="stmd_sb_text_dir" class="text_pole">
                        <option value="down" ${s.textDir === 'down' ? 'selected' : ''}>字底朝下</option>
                        <option value="up" ${s.textDir === 'up' ? 'selected' : ''}>字底朝上</option>
                        <option value="left" ${s.textDir === 'left' ? 'selected' : ''}>字底朝左</option>
                        <option value="right" ${s.textDir === 'right' ? 'selected' : ''}>字底朝右</option>
                    </select>
                </div>
            </div>
            <div class="stmd-shape-panel" data-shape-panel="image">
                <div class="stmd-row">
                    <span class="stmd-hint">图片地址</span>
                    <input type="text" id="stmd_sb_image_url" class="text_pole stmd-grow" value="${this.escapeHtml(s.imageUrl)}" placeholder="https://… 或 backgrounds/xx.png">
                </div>
                <div class="stmd-row">
                    <button id="stmd_sb_image_pick" class="menu_button menu_button_icon"><i class="fa-solid fa-upload"></i><span>从本机选择图片</span></button>
                    <input type="file" id="stmd_sb_image_file" accept="image/*" style="display:none">
                    <span id="stmd_sb_image_info" class="stmd-hint">上传的图会压缩后存进设置，不需要图床</span>
                </div>
            </div>
            <div class="stmd-shape-panel" data-shape-panel="svg">
                <textarea id="stmd_sb_svg" rows="4" class="text_pole stmd-grow" placeholder="<svg viewBox=&quot;0 0 20 200&quot;>…</svg>">${this.escapeHtml(s.svgCode)}</textarea>
            </div>`;

        const placeBody = `
            <div class="stmd-field">
                <span class="stmd-field-label">位置</span>
                <div class="stmd-opts">
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_side" value="right" ${s.side !== 'left' ? 'checked' : ''}> <span>贴右</span></label>
                    <label class="checkbox_label"><input type="radio" name="stmd_sb_side" value="left" ${s.side === 'left' ? 'checked' : ''}> <span>贴左</span></label>
                </div>
            </div>
            <div class="stmd-field">
                <span class="stmd-field-label">位置偏移</span>
                <span class="stmd-field-ctl">
                    <input type="number" id="stmd_sb_offset" min="-200" max="200" step="1" value="${s.thumbOffset}" class="text_pole stmd-num">
                    <span class="stmd-unit">px</span>
                </span>
            </div>
            <div class="stmd-field">
                <span class="stmd-field-label">命中区</span>
                <span class="stmd-field-ctl">
                    <input type="number" id="stmd_sb_hitpad" min="0" max="24" step="1" value="${s.hitPad}" class="text_pole stmd-num">
                    <span class="stmd-unit">px</span>
                </span>
            </div>
            <div class="stmd-hint">偏移：负数左移、正数右移；命中区：0 = 只按视觉范围，细条调大更好抓。</div>`;

        const scopeBody = `
            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_onlychat" ${s.onlyChat !== false ? 'checked' : ''}> <span>只在勾选的界面显示</span></label>
            <div class="stmd-hint" id="stmd_sb_wl_hint" style="${s.onlyChat === false ? 'display:none' : ''}">其他面板不响应，更稳也更省。</div>
            <div class="stmd-wl-grid" id="stmd_sb_wl_row" style="${s.onlyChat === false ? 'display:none' : ''}">
                ${this.WHITELIST_OPTIONS.map((opt, i) => `<label class="checkbox_label"><input type="checkbox" class="stmd-wl-opt" id="stmd_wl_${i}" data-sel="${opt.sel}" ${Array.isArray(s.whitelistSel) && s.whitelistSel.includes(opt.sel) ? 'checked' : ''}> <span>${opt.label}</span></label>`).join('')}
            </div>`;

        const perfBody = `
            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_usetimeline" ${s.useTimeline !== false ? 'checked' : ''}> <span>使用滚动时间轴（更跟手）</span></label>
            <div class="stmd-hint">关掉退回事件驱动，滑块可能抖，但一定能用。</div>
            <div id="stmd_sb_autosmooth_row">
                <label class="checkbox_label"><input type="checkbox" id="stmd_sb_autosmooth" ${s.autoSmooth !== false ? 'checked' : ''}> <span>自动补间（旧内核回退用）</span></label>
                <div class="stmd-hint">这台机器可能不支持滚动时间轴；补间会按机型产生轻微抖动，慎用。</div>
            </div>
            <div class="stmd-warn">
                <i class="fa-solid fa-triangle-exclamation"></i>
                <span>自绘会多画一个浮层，低端机可能轻微掉帧；不占布局宽度，松手会淡出。</span>
            </div>`;

        return `
            <div class="stmd-sb">
                <div class="stmd-sb-core">
                    <div class="stmd-modes">
                        ${modeItem('fade', '系统', '只换颜色；宽度不可调')}
                        ${modeItem('overlay', '自绘', '尺寸/材质都能调')}
                    </div>

                    <div class="stmd-shared">${colorRow}</div>

                    <div class="stmd-preview">
                        <div class="stmd-preview-box stmd-preview-compact">
                            <textarea id="stmd_sb_preview_text" class="stmd-preview-text" spellcheck="false">${this.escapeHtml(this.previewText || '灯影落在旧木桌上，茶凉了也没人续。\n滚动这个框，就能看到滚动条的样子：宽度、圆角、颜色、透明度、材质、位置都按上面的设置来。\n\n窗外的雨把街灯揉成一团暖黄，\n远处的钟声敲了七下。\n她说等这场雨停了就走，\n可雨一直没停，\n她也没再提。\n\n—— 剩下的空白，留给你自己填。')}</textarea>
                            <div class="stmd-preview-bar" id="stmd_sb_preview_bar"><i id="stmd_sb_preview_thumb"></i></div>
                        </div>
                        <div class="stmd-hint">可直接改字、滚动看效果；不点「应用」不会生效。</div>
                    </div>
                </div>

                ${sect('look', '外观', 'stmd_sect_look_sum', lookSum, lookBody)}
                ${sect('place', '位置', 'stmd_sect_place_sum', `${s.side === 'left' ? '贴左' : '贴右'} · 偏移 ${s.thumbOffset}`, placeBody)}
                ${sect('scope', '显示范围', 'stmd_sect_scope_sum', wlSum, scopeBody)}
                ${sect('perf', '性能', 'stmd_sect_perf_sum', s.useTimeline !== false ? '时间轴' : '事件驱动', perfBody)}

                <div class="stmd-adv" id="stmd_sb_adv">
                    <button type="button" class="stmd-adv-toggle" id="stmd_sb_adv_toggle">
                        <i class="fa-solid fa-bug"></i><span>调试与自检</span>
                        <i class="fa-solid fa-chevron-down stmd-adv-arrow"></i>
                    </button>
                    <div class="stmd-adv-body" id="stmd_sb_adv_body" style="display: none;">
                        <div class="stmd-row">
                            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_debug" ${s.debugHud ? 'checked' : ''}> <span>显示调试 HUD</span></label>
                            <span class="stmd-hint">屏幕上显示帧率/时间线状态，排查卡顿用</span>
                        </div>
                        <div class="stmd-row">
                            <label class="checkbox_label"><input type="checkbox" id="stmd_sb_selftest" ${s.selfTest ? 'checked' : ''}> <span>设备自检（显示断言结果）</span></label>
                            <span class="stmd-hint">屏幕上显示 ✓/✗ 断言清单，真机排查用</span>
                        </div>
                        <div class="stmd-hint">报错时把这块截图发我：自检会直接写出是哪一项、偏了多少。</div>
                    </div>
                </div>

                <div class="stmd-sb-actions">
                    <span class="stmd-dirty" id="stmd_sb_dirty" style="display:none"><i class="fa-solid fa-circle-exclamation"></i> 有未应用的改动</span>
                    <div class="stmd-sb-actions-btns">
                        <button id="stmd_sb_apply" class="menu_button menu_button_icon"><i class="fa-solid fa-paintbrush"></i><span>应用</span></button>
                        <button id="stmd_sb_clear" class="menu_button menu_button_icon"><i class="fa-solid fa-eraser"></i><span>清除样式</span></button>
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
                showToast('数值不合法，已还原', 'error');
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
                if (info) info.textContent = `已嵌入 ${Math.round(dataUrl.length / 1024)} KB（${w}×${h}），点「应用」生效`;
                this.refreshUi();
                showToast('图片已读入，点「应用」生效');
            } catch (e) {
                if (info) info.textContent = '读取失败：' + (e?.message || e);
                showToast('图片读取失败', 'error');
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
                    label.textContent = '已应用';
                    setTimeout(() => { label.textContent = '应用'; }, 1200);
                }
            } catch (e) {
                console.error('[模块-滚动条] 应用失败', e);
                showToast('应用失败：' + (e?.message || e), 'error');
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
























