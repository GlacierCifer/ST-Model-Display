import {  } from './deps.js';

/** 从 Scrollbar.js 拆出：style。成员在门面里合并成同一个对象，this 指向不变。 */
export const styleMethods = {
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
${this._nativeBarCss(rgba)}
`;
        }

        if (s.mode === 'overlay') {
            // 白名单开（默认）：对话/欢迎界面用浮层自绘，藏掉它自己的原生条；
            // 其他界面退回「上色系统滑块」——纯 CSS 一次性注入，滚动时没有任何 JS 开销。
            const onlyChat = s.onlyChat !== false;
            const wl = this._whitelistSelectors();
            const wlCss = wl.map((sel) => `html body ${sel}`).join(', ');
            const nativeRules = onlyChat
                ? `${this._nativeBarCss(rgba)}
${this._legacyBarCss(rgba)}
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
${this._nativeBarCss(rgba)}
`;
    },


    /** 系统原生条上色（fade / overlay 的两个分支共用，避免同一组规则抄三遍） */
    _nativeBarCss(rgba) {
        return `html, html body, html body :not(.no-scrollbar):not(.stmd-preview-text) {
    scrollbar-width: thin !important;
    scrollbar-color: ${rgba} transparent !important;
}`;
    },

    /** 老内核（不支持 scrollbar-color 的 Safari）：退回 ::-webkit-scrollbar 上色 */
    _legacyBarCss(rgba) {
        return `/* 老内核（不支持 scrollbar-color 的 Safari）：退回用 ::-webkit-scrollbar 上色 */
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
}`;
    },

    /** 素材的原生宽高比（宽/高）；拿不到返回 null（按 1:1 处理） */    _materialAspect(settings) {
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

    /**
     * 滑块自身的样式。必须放在 shadow root 里：
     * 主文档里每帧写内联样式 → 主题的大选择器（含 58 处 :has()）把整页标脏 →
     * 实测每帧 30ms 样式重算、滚动从 16.7ms 掉到 66ms。shadow 里的样式失效不出来。
     */    _shadowCss() {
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
};
