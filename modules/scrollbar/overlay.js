import { debug, sanitizeSvgMarkup } from './deps.js';

/** 从 Scrollbar.js 拆出：overlay。成员在门面里合并成同一个对象，this 指向不变。 */
export const overlayMethods = {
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
            thumb.innerHTML = sanitizeSvgMarkup(s.svgCode);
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
        // 右侧还要额外钳在「滚动容器自己的右边缘」内：聊天区比屏幕窄时（开侧栏/桌面布局），
        // 按 offset 往外推会把滑块推出 #chat，被 overflow: clip 裁掉一半。
        const viewportLimit = Math.min(innerWidth, rect.right) - rect.right - EDGE_SAFE;
        const offsetEff = side === 'left'
            ? Math.max(offset, -rect.left + EDGE_SAFE)
            : Math.min(offset, viewportLimit);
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
};
