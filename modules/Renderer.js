/**
 * 苹果平台专研渲染器（自研，替代/并行于「酒馆助手」渲染器）
 *
 * 设计取向（为什么这样做）：
 * 1) 不注入任何第三方库。酒馆助手的 iframe 里同步加载 tailwind/jQuery/Vue/Router/FontAwesome/log.js，
 *    每张卡都要把这些解析一遍；前端卡本身通常只用到原生 DOM + 内联样式，不需要这些。
 * 2) 离屏不挂载。用 IntersectionObserver，卡进视口附近才创建 iframe，滚远了解放（高度用占位保留，
 *    滚动条不跳）。这样内存和首次渲染成本都和历史长度解耦。
 * 3) 不轮询。全部由事件 + IntersectionObserver 驱动，没有 setInterval / 没有 rAF 循环。
 * 4) 跳过代码高亮。前端卡的代码块本来要被替换成界面，hljs 的高亮是纯浪费。
 * 5) 流式期间不渲染最后一条，生成结束（事件）后再渲染，避免半截 HTML 反复重建 iframe。
 *
 * 苹果平台适配（WKWebView / Safari）：
 * - iframe 内关掉 iOS 的文字自动放大（-webkit-text-size-adjust）；
 * - 每张卡一个 `contain: layout paint style` 容器，避免样式/布局互相牵连；
 * - iOS 内存更紧张，默认同时存活上限降到 4；
 * - 切到后台（visibilitychange）主动卸掉所有 iframe 释放内存，回来再按可见性挂载。
 *
 * 兼容：看到酒馆助手已经包好的 div.TH-render 就跳过；接管流程见 RendererTakeover.js。
 */

import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { detectPlatform, detectFeatures, isAppleWebKit, describePlatform } from './Platform.js';
import { listActiveRenderers, takeoverRenderers, restoreRenderers } from './RendererTakeover.js';

const DEFAULTS = Object.freeze({
    enabled: false,
    depth: 0,          // 0 = 全部楼层；N = 只渲染最近 N 楼
    lazy: true,        // 离屏不挂载
    maxLive: 0,        // 同时存活的 iframe 上限；0 = 按平台自动（iOS 4 / 其他 8）
    placeholderHeight: 220, // 未挂载时的占位高度
    skipHljs: true,
    tookOver: [],      // 接管记录：我们关掉过的其它渲染器（用于还原）
});

const AUTO_MAX_LIVE = { ios: 4, other: 8 };

const FRONTEND_RE = /<body[\s>]|<html[\s>]|<head[\s>]/i;
const HASH_LEN = 96;

// 每张卡的状态记在元素上（WeakMap 语义，节点被删就自然回收）
const states = new WeakMap();
let io = null;           // IntersectionObserver
let mounted = [];        // 当前挂载中的记录，按挂载时间排序
let scanning = false;
let observerBound = false;
let messageHandlerBound = false;
let isGenerating = false;   // 流式生成中：最后一条卡先不渲染，生成结束再补
const allRecords = new Set();   // 所有受管记录（用于切后台释放 / 回前台恢复）
let memoryEventsBound = false;

const APPLE_PROFILE_ID = 'stmd-apple-profile';
const APPLE_PROFILE_CSS = `
/* 每张卡一个独立布局/绘制容器：一张卡的样式变化不会牵连整页重排（WebKit 上收益明显） */
.stmd-render { contain: layout paint style; }
/* iOS 上给 iframe 明确的宽度约束，避免滚动时横向抖动 */
.stmd-render-frame { width: 100%; max-width: 100%; }
`;

function settingsKey() {
    return 'stmd_renderer';
}

/** 注入苹果平台的容器级 CSS（幂等；按特性探测决定要不要加 content-visibility） */
function applyPlatformProfile() {
    if (document.getElementById(APPLE_PROFILE_ID)) return;
    const f = detectFeatures();
    let css = APPLE_PROFILE_CSS;
    if (f.contentVisibility) {
        // 只有未挂载的占位容器才跳过渲染；已挂载的 iframe 不能加（会连带跳过卡内渲染）
        css += `.stmd-render:not(.stmd-render-live){content-visibility:auto;contain-intrinsic-size:auto ${DEFAULTS.placeholderHeight}px;}`;
    }
    const style = document.createElement('style');
    style.id = APPLE_PROFILE_ID;
    style.textContent = css;
    document.head.appendChild(style);
}

function removePlatformProfile() {
    document.getElementById(APPLE_PROFILE_ID)?.remove();
}

/** 回到前台：把视口附近的卡重新挂上（切后台时被我们释放了） */
function remountVisible() {
    const cfg = readSettings();
    if (!cfg.enabled) return;
    const vh = window.innerHeight || 800;
    for (const record of allRecords) {
        if (record.iframe) continue;
        const rect = record.wrap.getBoundingClientRect();
        if (rect.bottom > -600 && rect.top < vh + 600) mount(record, cfg);
    }
}

/**
 * iOS 上切到后台会被系统压缩内存（Jetsam），iframe 是最容易被回收又最容易崩页的东西。
 * 所以切后台主动全卸，回来按可见性挂载——代价只是回来时重建几张卡。
 */
function bindMemoryEvents() {
    if (memoryEventsBound) return;
    memoryEventsBound = true;
    document.addEventListener('visibilitychange', () => {
        if (!readSettings().enabled) return;
        if (document.hidden) {
            mounted.slice().forEach(unmount);
        } else {
            requestAnimationFrame(() => remountVisible());
        }
    });
}

/**
 * 酒馆助手的渲染器开着吗？
 * 开着就整个不接管：否则两边都会去包同一个 pre，可能出现「双份卡」。
 * （只在扫描时判断，用户切开关后刷新页面即可生效）
 */
function jsrRendererEnabled() {
    try {
        return extension_settings?.tavern_helper?.render?.enabled === true;
    } catch (e) {
        return false;
    }
}

function readSettings() {
    if (!extension_settings[settingsKey()]) {
        extension_settings[settingsKey()] = { ...DEFAULTS };
    }
    const s = extension_settings[settingsKey()] || {};
    const plat = detectPlatform();
    const rawMaxLive = Number(s.maxLive);
    const maxLive = Number.isFinite(rawMaxLive) && rawMaxLive > 0
        ? Math.max(1, rawMaxLive)
        : (plat.ios ? AUTO_MAX_LIVE.ios : AUTO_MAX_LIVE.other);
    return {
        enabled: s.enabled === true,
        depth: Number.isFinite(Number(s.depth)) ? Math.max(0, Number(s.depth)) : DEFAULTS.depth,
        lazy: s.lazy !== false,
        maxLive,
        placeholderHeight: Number.isFinite(Number(s.placeholderHeight)) ? Math.max(40, Number(s.placeholderHeight)) : DEFAULTS.placeholderHeight,
        skipHljs: s.skipHljs !== false,
        tookOver: Array.isArray(s.tookOver) ? s.tookOver : [],
    };
}

function buildSrcDoc(code) {
    const plat = detectPlatform();
    // iOS/Safari：不加 viewport-fit 会被安全区顶到；-webkit-text-size-adjust 关掉横竖屏自动放大文字
    const head = '<meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1' + (plat.webkit ? ',viewport-fit=cover' : '') + '">' +
        '<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden;' +
        (plat.webkit ? '-webkit-text-size-adjust:100%;text-size-adjust:100%;-webkit-tap-highlight-color:transparent;' : '') +
        '}img{max-width:100%;height:auto}</style>';
    // 卡里自带完整 html 文档就不动；否则拼一个最小文档
    const doc = /<html[\s>]/i.test(code)
        ? code
        : `<!doctype html><html><head>${head}</head>${code}</html>`;
    // 只注入一段「量高度」脚本：ResizeObserver 监听内容根节点，
    // 回调合并到下一帧再上报（WebKit 官方提示：在 RO 回调里改尺寸会二次布局，
    // 未投递的通知会排到下一帧并报 "loop completed with undelivered notifications"）
    const measure = `<script>(function(){
        var last=0, queued=false;
        function post(){
            var h=Math.ceil(document.documentElement.getBoundingClientRect().height||0);
            if(h&&h!==last){last=h;try{parent.postMessage({source:'stmd-render',height:h},'*')}catch(e){}}
        }
        function schedule(){
            if(queued)return; queued=true;
            requestAnimationFrame(function(){ queued=false; post(); });
        }
        try{new ResizeObserver(schedule).observe(document.documentElement)}catch(e){}
        window.addEventListener('load',schedule);
        schedule();
    })();<\/script>`;
    return doc.replace(/<\/body>/i, measure + '</body>');
}

function hashOf(text) {
    const t = String(text || '');
    return t.length + ':' + t.slice(0, HASH_LEN) + ':' + t.slice(-HASH_LEN);
}

function isFrontendPre(pre) {
    if (!pre || pre.tagName !== 'PRE') return false;
    return FRONTEND_RE.test(pre.textContent || '');
}

function mesIdOf(pre) {
    const mes = pre.closest('.mes');
    return mes ? Number(mes.getAttribute('mesid')) : null;
}

function shouldRender(pre, settings, chatLength) {
    if (!settings.depth) return true;
    const id = mesIdOf(pre);
    if (!Number.isFinite(id)) return true;
    return id >= chatLength - settings.depth;
}

function ensureWrapper(pre) {
    const parent = pre.parentElement;
    if (parent && parent.classList.contains('stmd-render')) return parent;
    const wrap = document.createElement('div');
    wrap.className = 'stmd-render';
    wrap.style.minHeight = '0px';
    parent.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    return wrap;
}

function unmount(record) {
    const { wrap, pre } = record;
    const h = parseFloat(wrap.style.height) || parseFloat(wrap.dataset.stmdHeight) || 0;
    if (record.iframe) {
        try { record.iframe.remove(); } catch (e) { /* ignore */ }
        record.iframe = null;
    }
    wrap.classList.remove('stmd-render-live');
    wrap.style.height = (h || DEFAULTS.placeholderHeight) + 'px';
    // 原始代码块保持隐藏：卸下时显示占位提示，恢复由 destroy() 负责
    if (pre) pre.style.display = 'none';
    mounted = mounted.filter(r => r !== record);
}

/**
 * 初始高度：卡里用了 vh/dvh 时不能给太矮的初始高度——
 * iframe 里的 `100vh` 是相对 iframe 视口算的，若初始只有 220px，卡就会量出 220px 并「锁死」。
 * 所以这种情况先用父页面可视高度起步，量到真实高度后再收回来。
 */
function initialHeightFor(record) {
    if (record.height) return record.height;
    if (/\b\d+(?:\.\d+)?(?:dvh|svh|lvh|vh)\b/i.test(record.code || '')) {
        return Math.min(Math.max(window.innerHeight || 800, 320), 1200);
    }
    return DEFAULTS.placeholderHeight;
}

function mount(record, settings) {
    const { wrap, pre, code } = record;
    if (record.iframe) return;
    const startHeight = initialHeightFor(record);
    const iframe = document.createElement('iframe');
    iframe.className = 'stmd-render-frame';
    iframe.setAttribute('title', '前端卡');
    iframe.setAttribute('loading', 'lazy');
    iframe.style.cssText = 'width:100%;border:0;display:block;background:transparent;' +
        'height:' + startHeight + 'px;';
    iframe.srcdoc = buildSrcDoc(code);
    wrap.appendChild(iframe);
    wrap.classList.add('stmd-render-live');
    if (pre) pre.style.display = 'none';
    record.iframe = iframe;
    record.mountedAt = Date.now();
    mounted.push(record);
    allRecords.add(record);

    // 超出上限就先卸最久远、且当前不在视口里的
    if (mounted.length > settings.maxLive) {
        const victim = mounted.find(r => r !== record && !r.visible);
        if (victim) unmount(victim);
    }
}

function renderPre(pre, settings, chatLength) {
    if (!isFrontendPre(pre)) return;
    if (pre.closest('.TH-render')) return;       // 酒馆助手已接管，跳过
    if (!shouldRender(pre, settings, chatLength)) return;
    // 流式生成时最后一条别渲染：内容每来一段就会变，反复重建 iframe 得不偿失
    if (isGenerating && mesIdOf(pre) === chatLength - 1) return;

    const code = (pre.querySelector('code') || pre).textContent || '';
    const hash = hashOf(code);
    const wrap = ensureWrapper(pre);
    pre.style.display = 'none';                  // 原始代码块一律藏起来，由占位/iframe 接管
    let record = states.get(wrap);

    if (record && record.hash === hash) {
        // 内容没变：只按可见性决定挂载
        if (settings.lazy && io) io.observe(wrap);
        else mount(record, settings);
        return;
    }
    if (record) unmount(record);

    record = {
        wrap, pre, code, hash, iframe: null, height: 0, visible: false,
    };
    states.set(wrap, record);
    allRecords.add(record);
    wrap.style.height = initialHeightFor(record) + 'px';

    if (settings.lazy && io) io.observe(wrap);
    else mount(record, settings);
}

function scan(settings) {
    if (scanning) return;
    if (!settings.enabled) return;
    if (jsrRendererEnabled()) return;   // 酒馆助手渲染器开着 → 让位，避免双份
    const chat = document.getElementById('chat');
    if (!chat) return;
    scanning = true;
    try {
        const chatLength = (window.SillyTavern && window.SillyTavern.getContext)
            ? (window.SillyTavern.getContext().chat || []).length
            : chat.querySelectorAll(':scope > .mes').length;
        chat.querySelectorAll('.mes .mes_text pre').forEach(pre => {
            try { renderPre(pre, settings, chatLength); } catch (e) { console.warn('[自研渲染] 单张卡失败:', e); }
        });
    } finally {
        scanning = false;
    }
}

function bindObserver(settings) {
    if (io || typeof IntersectionObserver === 'undefined') return;
    io = new IntersectionObserver(entries => {
        const cfg = readSettings();
        for (const entry of entries) {
            const wrap = entry.target;
            const record = states.get(wrap);
            if (!record) continue;
            record.visible = entry.isIntersecting;
            if (entry.isIntersecting) mount(record, cfg);
            else if (cfg.lazy && mounted.length > cfg.maxLive) {
                // 视野外且超过上限 → 释放（保留高度）
                const h = parseFloat(wrap.style.height) || record.height || 0;
                if (h) record.height = h;
                unmount(record);
            }
        }
    }, { root: null, rootMargin: '600px 0px' });
}

function handleHeightMessage(event) {
    const data = event.data;
    if (!data || data.source !== 'stmd-render') return;
    const h = Number(data.height);
    if (!Number.isFinite(h) || h <= 0) return;
    for (const record of mounted) {
        const iframe = record.iframe;
        if (iframe && iframe.contentWindow === event.source) {
            record.height = Math.min(h, 6000);
            record.wrap.style.height = record.height + 'px';
            iframe.style.height = record.height + 'px';
            break;
        }
    }
}

function handleRenderEvent() {
    const cfg = readSettings();
    if (!cfg.enabled) return;
    // 延到下一帧再扫，避免和酒馆自己的 DOM 更新抢同一帧
    requestAnimationFrame(() => scan(cfg));
}

let hljsPatched = false;
let hljsOriginal = null;

/**
 * 前端卡的代码块反正要被换成界面，hljs 高亮是纯浪费。
 * 酒馆是在 messageFormatting 阶段就把 hljs 跑掉的，那时我们还没包 wrapper，
 * 所以判据用「这段 pre 的文本里有没有 <body>/<html>/<head>」。
 */
function patchHljs() {
    if (hljsPatched) return;
    const hljs = window.hljs;
    if (!hljs || typeof hljs.highlightElement !== 'function') return;
    hljsOriginal = hljs.highlightElement;
    hljs.highlightElement = function (element, ...rest) {
        try {
            let el = element;
            if (el && el.tagName === 'CODE') el = el.closest('pre') || el;
            if (el && el.tagName === 'PRE') {
                if (el.closest('.stmd-render')) return;
                if (FRONTEND_RE.test(el.textContent || '')) return;
            }
        } catch (e) { /* ignore */ }
        return hljsOriginal.call(this, element, ...rest);
    };
    hljsPatched = true;
}

function unpatchHljs() {
    if (!hljsPatched || !hljsOriginal) return;
    const hljs = window.hljs;
    if (hljs && typeof hljs.highlightElement === 'function') {
        hljs.highlightElement = hljsOriginal;
    }
    hljsOriginal = null;
    hljsPatched = false;
}

function bindEvents() {
    if (!observerBound && window.SillyTavern && window.SillyTavern.getContext) {
        const ctx = window.SillyTavern.getContext();
        const src = ctx.eventSource;
        const types = ctx.eventTypes || ctx.event_types || {};
        const names = [
            'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED',
            'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'CHAT_CHANGED', 'MORE_MESSAGES_LOADED',
        ];
        if (src) {
            names.forEach(key => {
                const name = types[key] || key.toLowerCase();
                try { src.on(name, handleRenderEvent); } catch (e) { /* ignore */ }
            });
            // 生成期保护：最后一条卡等生成结束再渲染
            try {
                src.on(types.GENERATION_STARTED || 'generation_started', () => { isGenerating = true; });
                const done = () => {
                    if (!isGenerating) return;
                    isGenerating = false;
                    requestAnimationFrame(() => scan(readSettings()));
                };
                src.on(types.GENERATION_ENDED || 'generation_ended', done);
                src.on(types.GENERATION_STOPPED || 'generation_stopped', done);
            } catch (e) { /* ignore */ }
            observerBound = true;
        }
    }
    if (!messageHandlerBound) {
        window.addEventListener('message', handleHeightMessage);
        messageHandlerBound = true;
    }
}

export const RendererModule = {
    name: 'stmd_renderer',
    defaultSettings: DEFAULTS,

    getSettings() { return readSettings(); },

    saveSettings(patch = {}) {
        extension_settings[settingsKey()] = { ...readSettings(), ...patch };
        saveSettingsDebounced();
        return extension_settings[settingsKey()];
    },

    init() {
        const settings = readSettings();
        if (!settings.enabled) return;
        if (settings.skipHljs) patchHljs();
        applyPlatformProfile();
        bindMemoryEvents();
        bindObserver(settings);
        bindEvents();
        // 我们接管过的渲染器如果又被打开了（升级/用户手滑/其它插件），这里补一次接管再渲染
        const took = settings.tookOver || [];
        if (took.length) {
            const back = listActiveRenderers().filter(a => took.some(t => t.id === a.id));
            if (back.length) {
                takeoverRenderers(back)
                    .then(() => {
                        this.notify(`已重新接管「${back.map(b => b.name).join('、')}」的前端卡渲染。`);
                        requestAnimationFrame(() => scan(readSettings()));
                    })
                    .catch(() => { });
            }
        }
        // 等酒馆把消息渲染出来再扫一次
        requestAnimationFrame(() => scan(settings));
        setTimeout(() => scan(readSettings()), 1200);
        console.log(`[模块-苹果专研渲染] 初始化成功（${describePlatform()}）`);
    },

    destroy() {
        mounted.slice().forEach(unmount);
        mounted = [];
        allRecords.clear();
        if (io) { io.disconnect(); io = null; }
        unpatchHljs();
        removePlatformProfile();
        document.querySelectorAll('.stmd-render').forEach(wrap => {
            const pre = wrap.querySelector('pre');
            if (pre) {
                pre.style.display = '';
                const parent = wrap.parentElement;
                if (parent) { parent.insertBefore(pre, wrap); }
            }
            wrap.remove();
        });
    },

    rescan() {
        const settings = readSettings();
        if (!settings.enabled) return;
        scan(settings);
    },

    /** 平台检测结果（给面板显示） */
    platformInfo() {
        const plat = detectPlatform();
        return {
            ...plat,
            appleWebKit: isAppleWebKit(plat),
            features: plat.features || detectFeatures(),
            description: describePlatform(plat),
            activeRenderers: listActiveRenderers().map(r => r.name),
        };
    },

    /**
     * 开启（带接管流程）—— 按平台与现状分四支：
     * A 苹果 + 已有渲染器  → 建议替代，确认后关掉它们再开我们
     * B 苹果 + 无渲染器    → 直接开
     * C 非苹果            → 先确认「这是苹果专研渲染器」，确认后按 A/B 继续
     * D 用户取消          → 什么都不做，开关弹回
     */
    async enableWithTakeover() {
        const plat = detectPlatform();
        const active = listActiveRenderers();
        const names = active.map(r => r.name).join('、');

        if (!plat.apple) {
            const ok = await askConfirm(
                `「苹果专研渲染器」是为 iOS/iPadOS/macOS（WebKit）专门调的。\n\n` +
                `当前平台：${plat.label}\n\n仍要开启吗？`,
            );
            if (!ok) return { ok: false, reason: 'non-apple-declined' };
        }

        let records = [];
        let needsReload = false;
        if (active.length) {
            const ok = await askConfirm(
                `检测到「${names}」渲染器正在工作。\n\n` +
                `建议改用本苹果平台专用渲染器替代：会先关闭它的「前端卡渲染」（不影响它的脚本/变量/API 等功能），` +
                `再开启我们的渲染器。\n\n是否继续？`,
            );
            if (!ok) return { ok: false, reason: 'takeover-declined' };
            const res = await takeoverRenderers(active);
            records = res.records;
            needsReload = res.needsReload;
        }

        this.saveSettings({ enabled: true, tookOver: records });
        this.init();
        this.refreshStatusUi();

        if (needsReload) {
            this.notify(`已关闭「${names}」渲染器，部分设置需刷新页面后才能完全生效。`);
        } else {
            this.notify(`已开启苹果专研渲染器${records.length ? `，并接管了「${names}」的渲染` : ''}。`);
        }
        return { ok: true, tookOver: records.map(r => r.name), needsReload };
    },

    /** 关闭（并还原被我们接管掉的渲染器） */
    async disableAndRestore() {
        const s = readSettings();
        const records = s.tookOver || [];
        this.destroy();
        this.saveSettings({ enabled: false, tookOver: [] });
        let restored = [], needsReload = false;
        if (records.length) {
            const res = await restoreRenderers(records);
            restored = res.restored;
            needsReload = res.needsReload;
        }
        this.refreshStatusUi();
        if (restored.length) {
            this.notify(`已关闭苹果专研渲染器，并恢复「${restored.join('、')}」的渲染${needsReload ? '（建议刷新页面）' : ''}。`);
        } else {
            this.notify('已关闭苹果专研渲染器。');
        }
        return { ok: true, restored, needsReload };
    },

    notify(text) {
        try {
            if (window.toastr) window.toastr.info(text, '', { timeOut: 4000, extendedTimeOut: 2000 });
            else console.log('[苹果专研渲染]', text);
        } catch (e) { /* ignore */ }
    },

    /** 刷新面板上的「当前状态」一行 */
    refreshStatusUi() {
        const dock = document.getElementById('stmd_render_status');
        if (!dock) return;
        const info = this.platformInfo();
        const s = readSettings();
        const took = (s.tookOver || []).map(r => r.name).filter(Boolean);
        dock.innerHTML =
            `<div class="stmd-render-badge ${info.appleWebKit ? 'is-apple' : ''}">${escapeHtml(info.description)}</div>` +
            `<div class="stmd-render-state">` +
            `渲染器：<b>${s.enabled ? '已开启' : '已关闭'}</b>` +
            (took.length ? ` · 已接管：<b>${escapeHtml(took.join('、'))}</b>` : '') +
            (info.activeRenderers.length ? ` · 仍在工作的渲染器：${escapeHtml(info.activeRenderers.join('、'))}` : '') +
            `</div>`;
    },

    renderSettingsHtml() {
        const s = readSettings();
        const info = this.platformInfo();
        const took = (s.tookOver || []).map(r => r.name).filter(Boolean);
        return `
            <div class="stmd-render-settings">
                <label class="checkbox_label">
                    <input type="checkbox" id="stmd_render_enabled" ${s.enabled ? 'checked' : ''}>
                    <span>启用苹果专研渲染器</span>
                </label>

                <div id="stmd_render_status" class="stmd-render-status">
                    <div class="stmd-render-badge ${info.appleWebKit ? 'is-apple' : ''}">${escapeHtml(info.description)}</div>
                    <div class="stmd-render-state">
                        渲染器：<b>${s.enabled ? '已开启' : '已关闭'}</b>${took.length ? ` · 已接管：<b>${escapeHtml(took.join('、'))}</b>` : ''}${info.activeRenderers.length ? ` · 仍在工作的渲染器：${escapeHtml(info.activeRenderers.join('、'))}` : ''}
                    </div>
                </div>

                <small class="stmd-render-hint">
                    只接管「前端卡渲染」这一件事：关闭别的渲染器时只动它的渲染开关，
                    不影响它的脚本、变量、API 等功能；关闭本渲染器会自动把它们恢复。
                </small>

                <label class="stmd-row-label">渲染深度（0 = 全部楼层）</label>
                <input type="number" id="stmd_render_depth" class="text_pole" min="0" step="1" value="${s.depth}">

                <label class="checkbox_label">
                    <input type="checkbox" id="stmd_render_lazy" ${s.lazy ? 'checked' : ''}>
                    <span>离屏不挂载（进视口才渲染）</span>
                </label>

                <label class="stmd-row-label">同时存活上限（0 = 按平台自动：iOS 4 / 其他 8）</label>
                <input type="number" id="stmd_render_maxlive" class="text_pole" min="0" max="64" step="1" value="${Number(extension_settings[settingsKey()]?.maxLive) || 0}">

                <label class="checkbox_label">
                    <input type="checkbox" id="stmd_render_skiphljs" ${s.skipHljs ? 'checked' : ''}>
                    <span>前端卡跳过代码高亮</span>
                </label>

                <div class="stmd-render-actions">
                    <div class="menu_button" id="stmd_render_rescan">重新扫描当前聊天</div>
                    <div class="menu_button" id="stmd_render_takeover">重新检测并接管</div>
                    <div class="menu_button" id="stmd_render_destroy">全部卸下</div>
                </div>
            </div>
        `;
    },

    bindSettingsEvents() {
        $(document)
            .off('change.stmdRender')
            .on('change.stmdRender', '#stmd_render_enabled', async e => {
                const on = e.currentTarget.checked;
                // 开关只是「意图」，真正的动作走流程；流程被取消就把开关弹回去
                const result = on ? await this.enableWithTakeover() : await this.disableAndRestore();
                if (!result.ok) {
                    e.currentTarget.checked = !on;
                }
                this.refreshStatusUi();
            })
            .on('change.stmdRender', '#stmd_render_depth', e => {
                this.saveSettings({ depth: Math.max(0, Number(e.currentTarget.value) || 0) });
                if (readSettings().enabled) { this.destroy(); this.init(); }
            })
            .on('change.stmdRender', '#stmd_render_lazy', e => {
                this.saveSettings({ lazy: e.currentTarget.checked });
                if (readSettings().enabled) { this.destroy(); this.init(); }
            })
            .on('change.stmdRender', '#stmd_render_maxlive', e => {
                this.saveSettings({ maxLive: Math.max(0, Number(e.currentTarget.value) || 0) });
                if (readSettings().enabled) { this.destroy(); this.init(); }
            })
            .on('change.stmdRender', '#stmd_render_skiphljs', e => {
                const on = e.currentTarget.checked;
                this.saveSettings({ skipHljs: on });
                if (on) patchHljs(); else unpatchHljs();
            })
            .on('click.stmdRender', '#stmd_render_rescan', () => {
                this.rescan();
                this.refreshStatusUi();
            })
            .on('click.stmdRender', '#stmd_render_takeover', async () => {
                if (readSettings().enabled) await this.disableAndRestore();
                await this.enableWithTakeover();
                const box = document.getElementById('stmd_render_enabled');
                if (box) box.checked = readSettings().enabled;
                this.refreshStatusUi();
            })
            .on('click.stmdRender', '#stmd_render_destroy', () => {
                this.destroy();
            });
    },
};

/** HTML 转义（面板里要显示平台/渲染器名） */
function escapeHtml(text) {
    return String(text == null ? '' : text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 确认框：优先用酒馆自带弹窗，拿不到再退回系统 confirm */
async function askConfirm(text) {
    // 自动化测试用钩子（正常使用不会存在）
    if (typeof window.__stmdTestConfirm === 'function') {
        const answer = await window.__stmdTestConfirm(text);
        window.__stmdLastPrompt = text;
        return answer;
    }
    try {
        const ctx = window.SillyTavern?.getContext?.();
        if (ctx?.callPopup) {
            window.__stmdLastPrompt = text;
            const r = await ctx.callPopup(text, 'confirm', '', { okButton: '确定', cancelButton: '取消' });
            return !(r === false || r === null || r === undefined || r === '' || r === 0);
        }
    } catch (e) { /* 落到 confirm */ }
    window.__stmdLastPrompt = text;
    return window.confirm(text);
}






