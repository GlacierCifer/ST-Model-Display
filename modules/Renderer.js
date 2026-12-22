import { escapeHtml, debug } from './util.js';
import { isFrontendText, hashOf, countFences, splitMessage, textSegSig, depthMinMessageId } from './shared/stream.js';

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
import { getPlatform, getFeatures, isAppleWebKit, describePlatform } from './Platform.js';
import { listActiveRenderers, takeoverRenderers, restoreRenderers, rendererTargetName } from './RendererTakeover.js';
import { t } from './shared/messages.js';

const DEFAULTS = Object.freeze({
    enabled: false,
    depth: 0,          // 0 = 全部楼层；N = 只渲染最近 N 楼
    lazy: true,        // 离屏不挂载
    maxLive: 0,        // 同时存活的 iframe 上限；0 = 按平台自动（iOS 4 / 其他 8）
    placeholderHeight: 220, // 未挂载时的占位高度
    skipHljs: true,
    wideDetect: false, // 宽松识别：把其他渲染器认得、但不是 <body>/完整 <html> 的代码块也当前端卡
    reuseUnchanged: false, // 流式结束后只重建有变化/漏掉的卡（默认关闭：整楼重建最稳）
    allowSameOrigin: false, // 允许前端卡访问酒馆页面（关闭沙箱隔离；默认关闭，有安全代价）
    tookOver: [],      // 接管记录：我们关掉过的其它渲染器（用于还原）
});

const AUTO_MAX_LIVE = { ios: 4, other: 8 };

/** 名称列表的分隔符（中文「、」/ 英文 ", "）。 */
const joinList = (items) => items.join(t('renderer.listSeparator'));

// 每张卡的状态记在元素上（WeakMap 语义，节点被删就自然回收）
const states = new WeakMap();

/**
 * 运行期状态集中在一处。以前这些是 20 多个散在模块顶层的 let，
 * 切聊天 / 关闭功能时得靠人肉记住清哪些——我们修过的三个流式 bug 都出在这。
 * 只放会变的东西；纯常量（DEFAULTS、MEASURE_SCRIPT…）仍留在模块顶层。
 */
const rt = {
    // 卡片挂载
    io: null,                    // IntersectionObserver
    mounted: [],                 // 当前挂载中的记录，按挂载时间排序
    allRecords: new Set(),       // 所有受管记录（切后台释放 / 回前台恢复）
    mountQueue: [],
    mountDrainScheduled: false,
    lastMountTs: 0,
    // 事件绑定
    enabled: false,              // 关闭后事件回调一律早退（只靠 .off 不够：关的瞬间可能还有在途事件）
    eventSource: null,
    eventBindings: [],           // [[事件名, handler]]：destroy 时逐个 removeListener
    observerBound: false,
    domObserver: null,           // 插件/非流式输出绕过标准事件直接写 DOM 时的兜底扫描
    domObserverTarget: null,     // 当前 observer 盯的是哪个 #chat（主题/插件可能换掉节点）
    domScanTimer: 0,
    domScanIds: new Set(),       // 兜底扫描只重算发生变动的消息；找不到 mesid 才全量
    domScanNeedsAll: false,
    messageHandlerBound: false,
    memoryEventsBound: false,
    hiddenTimer: null,
    // 流式
    isGenerating: false,
    streamRawText: '',
    streamViews: new Map(),      // mesid -> { host, mesText, gaps, cards }
    streamObserver: null,
    streamScanRaf: 0,
    streamScanTimer: 0,
    lastStreamScanTs: 0,
    lastStreamScanSig: '',
    generatingTimer: null,
    scanPending: { all: false, ids: new Set(), rafId: 0 },
    // 交互 / 语法高亮
    touching: false,
    hljsPatched: false,
    hljsOriginal: null,
};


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
    const f = getFeatures();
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
    for (const record of rt.allRecords) {
        if (record.iframe) continue;
        const rect = record.wrap.getBoundingClientRect();
        if (rect.bottom > -600 && rect.top < vh + 600) mount(record, cfg);
    }
}

/**
 * iOS 上切到后台会被系统压缩内存（Jetsam），iframe 是最容易被回收又最容易崩页的东西。
 * 完全卸载能省内存，但「看一眼通知就回来」会闪一下——所以给 8 秒宽限：
 * 短暂切走不动它，真离开了才卸；回来先取消待卸载，再补挂缺失的。
 */

function bindMemoryEvents() {
    if (rt.memoryEventsBound) return;
    rt.memoryEventsBound = true;
    document.addEventListener('visibilitychange', () => {
        if (!readSettings().enabled) return;
        if (document.hidden) {
            if (rt.hiddenTimer) clearTimeout(rt.hiddenTimer);
            rt.hiddenTimer = setTimeout(() => {
                rt.hiddenTimer = null;
                if (document.hidden) rt.mounted.slice().forEach(unmount);
            }, 8000);
        } else {
            if (rt.hiddenTimer) { clearTimeout(rt.hiddenTimer); rt.hiddenTimer = null; }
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
    const plat = getPlatform();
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
        wideDetect: s.wideDetect === true,
        reuseUnchanged: s.reuseUnchanged === true,
        allowSameOrigin: s.allowSameOrigin === true,
        tookOver: Array.isArray(s.tookOver) ? s.tookOver : [],
    };
}

// 量高度脚本：ResizeObserver 监听内容根节点，回调合并到下一帧再上报
// （WebKit 官方提示：在 RO 回调里改尺寸会二次布局，未投递的通知会排到下一帧并报
//  "loop completed with undelivered notifications"）
//
// 高度节流：卡片里的 CSS 高度动画会让 RO 每帧触发。宿主每收到一条消息就要读一次布局
// （WebKit 上 applyHeight 还会为滚动补偿再读一次），所以这里做两件事：
//   - 2px 以内的小抖动先合并，动画结束后必定补发最终高度（不会差 1px）；
//   - 大一点的变化按 60ms 节流，期间只保留最后一次。
const MEASURE_SCRIPT = `(function(){
    var last=0, lastAt=0, queued=false, timer=null;
    function post(){
        var h=Math.ceil(document.documentElement.getBoundingClientRect().height||0);
        if(h&&h!==last){
            last=h; lastAt=performance.now();
            try{parent.postMessage({source:'stmd-render',height:h},'*')}catch(e){}
        }
    }
    function flushLater(delay){
        if(timer)return;
        timer=setTimeout(function(){ timer=null; post(); }, delay);
    }
    function schedule(){
        if(queued)return; queued=true;
        requestAnimationFrame(function(){
            queued=false;
            var h=Math.ceil(document.documentElement.getBoundingClientRect().height||0);
            if(!h||h===last)return;
            if(!last){ post(); return; }              // 首次上报不延迟
            var now=performance.now();
            if(Math.abs(h-last)<2){ flushLater(120); return; }   // 小抖动：合并后补发
            var wait=60-(now-lastAt);
            if(wait>0){ flushLater(wait); return; }   // 60ms 节流：等下一次窗口
            post();
        });
    }
    try{new ResizeObserver(schedule).observe(document.documentElement)}catch(e){}
    // 卡内脚本报错也要能看见：白屏时宿主至少知道是脚本挂了
    window.addEventListener('error',function(ev){
        try{parent.postMessage({source:'stmd-render',type:'error',message:String(ev.message||''),line:ev.lineno||0},'*')}catch(e){}
    });
    window.addEventListener('unhandledrejection',function(ev){
        try{var r=ev.reason;parent.postMessage({source:'stmd-render',type:'error',message:'unhandledrejection: '+String((r&&r.message)||r||''),line:0},'*')}catch(e){}
    });
    window.addEventListener('message',function(ev){
        var d=ev.data;
        if(ev.source!==window.parent||!d||d.source!=='stmd-render-host'||d.type!=='tap')return;
        try{
            var el=document.elementFromPoint(Number(d.x),Number(d.y));
            if(!el)return;
            var opts={bubbles:true,cancelable:true,clientX:d.x,clientY:d.y,view:window};
            function mk(t){ return (typeof PointerEvent==='function')?new PointerEvent(t,{bubbles:true,cancelable:true,clientX:d.x,clientY:d.y,view:window,pointerId:1,pointerType:'touch',isPrimary:true}):new MouseEvent(t==='pointerdown'?'mousedown':t==='pointerup'?'mouseup':t,opts); }
            el.dispatchEvent(mk('pointerdown')); el.dispatchEvent(mk('pointerup'));
            if(typeof el.click==='function')el.click(); else el.dispatchEvent(new MouseEvent('click',opts));
        }catch(e){}
    });
    window.addEventListener('load',schedule);
    schedule();
})();`;
const MEASURE_TAG = `<script id="stmd-measure">${MEASURE_SCRIPT}<\/script>`;

// 基础样式：卡自带完整文档时也要有这一套，否则 iOS 文字自动放大、body 8px 边距、
// 图片撑破宽度、卡内第二层滚动都会回来。
const BASE_CSS = 'html,body{margin:0;padding:0;background:transparent;overflow:hidden;' +
    '-webkit-text-size-adjust:100%;text-size-adjust:100%;-webkit-tap-highlight-color:transparent;}' +
    'img{max-width:100%;height:auto}';

function buildSrcDoc(code) {
    const plat = getPlatform();
    // iOS/Safari：不加 viewport-fit 会被安全区顶到
    const head = '<meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width,initial-scale=1' + (plat.webkit ? ',viewport-fit=cover' : '') + '">' +
        '<style>' + BASE_CSS + '</style>';
    // 卡里自带完整 html 文档：把基础样式 + 量高/点击转发脚本注入 <head>（或紧跟 <html>）。
    // 卡片在 sandbox 里没有 allow-same-origin，父页面不能再直接访问 contentDocument 注入；
    // 所以不能沿用以前 load 后再注入的做法。
    if (/<html[\s>]/i.test(code)) {
        const injection = `<style id="stmd-base-style">${BASE_CSS}</style>${MEASURE_TAG}`;
        if (/<head[\s>]/i.test(code)) return code.replace(/<head[^>]*>/i, (tag) => tag + injection);
        return code.replace(/<html[^>]*>/i, (tag) => tag + `<head>${injection}</head>`);
    }
    // 自己拼文档时，脚本直接进 head，不依赖任何字符串匹配
    return `<!doctype html><html><head>${head}${MEASURE_TAG}</head>${code}</html>`;
}

function isFrontendPre(pre, wide = false) {
    if (!pre || pre.tagName !== 'PRE') return false;
    return isFrontendText(pre.textContent || '', wide);
}

/**
 * 正则美化等可能把 <pre> 包进 <div> 等容器里；流式切分只按 .mes_text 的直接子节点切，
 * 这种 DOM 切不出来。发现嵌套的前端 pre 就放弃流式视图，交给结束后的深层扫描。
 */
function hasNestedFrontendPre(mesText, wide = false) {
    for (const pre of mesText.querySelectorAll('pre')) {
        if (pre.parentElement === mesText) continue;
        if (isFrontendPre(pre, wide)) return true;
    }
    return false;
}

function mesIdOf(pre) {
    const mes = pre.closest('.mes');
    return mes ? Number(mes.getAttribute('mesid')) : null;
}

/**
 * 是否「触摸优先」的交互模式。
 * 只有触摸设备才需要「卡片只读、滚动优先」——桌面鼠标场景下 iframe 吞滚动没那么严重，
 * 而卡片里的 hover/pointermove（悬停态、滑块预览）是真实需求，不能一起关掉。
 */
function isTouchFirst() {
    try {
        const plat = getPlatform();
        return plat.ios || plat.os === 'android' || (navigator.maxTouchPoints || 0) > 0;
    } catch (e) {
        return false;
    }
}

function shouldRender(pre, settings, depthMin) {
    if (!settings.depth) return true;
    const id = mesIdOf(pre);
    if (!Number.isFinite(id)) return true;
    return id >= depthMin;
}

function ensureWrapper(pre) {
    const parent = pre.parentElement;
    if (parent && parent.classList.contains('stmd-render')) return parent;
    const wrap = document.createElement('div');
    wrap.className = 'stmd-render' + (isTouchFirst() ? ' stmd-touch' : '');
    wrap.style.minHeight = '0px';
    parent.insertBefore(wrap, pre);
    wrap.appendChild(pre);
    // 「查看源码」按钮：接管后源码默认藏起来，总得留个入口能看/能复制
    const srcBtn = document.createElement('div');
    srcBtn.className = 'stmd-render-src-btn';
    srcBtn.textContent = '</>';
    srcBtn.title = t('renderer.sourceToggleTitle');
    srcBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const hidden = pre.style.display === 'none';
        pre.style.display = hidden ? '' : 'none';
        wrap.classList.toggle('stmd-render-src-open', hidden);
        if (hidden) wrap.dataset.stmdSourceShown = '1';
        else delete wrap.dataset.stmdSourceShown;
    });
    wrap.appendChild(srcBtn);
    return wrap;
}

function unmount(record) {
    const { wrap, pre } = record;
    const h = parseFloat(wrap.style.height) || parseFloat(wrap.dataset.stmdHeight) || 0;
    if (record.iframe) {
        try { record.iframe.remove(); } catch (e) { /* ignore */ }
        record.iframe = null;
    }
    wrap.classList.remove('stmd-render-live', 'stmd-render-active');
    wrap.style.height = (h || DEFAULTS.placeholderHeight) + 'px';
    // 原始代码块保持隐藏：卸下时显示占位提示，恢复由 destroy() 负责
    if (pre && !wrap.dataset.stmdSourceShown) pre.style.display = 'none';
    rt.mounted = rt.mounted.filter(r => r !== record);
}

/**
 * 初始高度：卡里用了 vh/dvh 时不能给太矮的初始高度——
 * iframe 里的 `100vh` 是相对 iframe 视口算的，若初始只有 220px，卡就会量出 220px 并「锁死」。
 * 所以这种情况先用父页面可视高度起步，量到真实高度后再收回来。
 */
function initialHeightFor(record) {
    if (record.height) return record.height;
    const re = /(\d+(?:\.\d+)?)(?:dvh|svh|lvh|vh)\b/gi;
    let maxPct = 0;
    let m;
    while ((m = re.exec(record.code || ''))) maxPct = Math.max(maxPct, parseFloat(m[1]));
    if (maxPct > 0) {
        // 按卡里出现过的最大 vh 比例起步：100vh 卡不会先矮后撑，30vh 短卡也不会先撑满再缩
        const viewport = window.innerHeight || 800;
        return Math.min(Math.max(Math.ceil(viewport * Math.min(maxPct, 100) / 100), 120), 1200);
    }
    return DEFAULTS.placeholderHeight;
}

// 挂载排队：一次 rAF 里可能同时有多张卡进入视口 / 加载更多历史，
// 连续解析多个 srcdoc 会把这一帧撑爆。每 16ms 最多建一张，其余排到后面几帧。

function scheduleMountDrain() {
    if (rt.mountDrainScheduled) return;
    rt.mountDrainScheduled = true;
    requestAnimationFrame(() => {
        rt.mountDrainScheduled = false;
        const next = rt.mountQueue.shift();
        if (next) {
            next.mountQueued = false;
            const current = states.get(next.wrap);
            if (current === next && next.wrap.isConnected && !next.iframe) {
                doMount(next, readSettings());
            }
        }
        if (rt.mountQueue.length) scheduleMountDrain();
    });
}

function mount(record, settings) {
    if (!record || record.iframe) return;
    if (performance.now() - rt.lastMountTs < 16) {
        if (!record.mountQueued) {
            record.mountQueued = true;
            rt.mountQueue.push(record);
            scheduleMountDrain();
        }
        return;
    }
    doMount(record, settings);
}

function doMount(record, settings) {
    const { wrap, pre, code } = record;
    if (record.iframe) return;
    rt.lastMountTs = performance.now();
    const startHeight = initialHeightFor(record);
    const iframe = document.createElement('iframe');
    iframe.className = 'stmd-render-frame';
    iframe.setAttribute('title', t('renderer.frameTitle'));
    iframe.setAttribute('loading', 'lazy');
    // 默认是 opaque origin 沙箱：卡片不能访问 parent/document.cookie/localStorage/酒馆接口；
    // 高度与只读态点击转发走 postMessage（见 MEASURE_SCRIPT / forwardTap）。
    // 打开「允许前端卡访问酒馆」后加回 allow-same-origin：只给信任的预设/卡用。
    iframe.setAttribute('sandbox',
        'allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock' +
        (settings.allowSameOrigin ? ' allow-same-origin' : ''));
    iframe.style.cssText = 'width:100%;border:0;background:transparent;' +
        'height:' + startHeight + 'px;';
    iframe.srcdoc = buildSrcDoc(code);
    wrap.appendChild(iframe);
    wrap.classList.add('stmd-render-live');
    wrap.classList.remove('stmd-render-active');
    if (pre && !wrap.dataset.stmdSourceShown) pre.style.display = 'none';
    record.iframe = iframe;
    record.mountedAt = Date.now();
    rt.mounted.push(record);
    rt.allRecords.add(record);

    // 超出上限就先卸最久远、且当前不在视口里的
    let guard = 0;
    while (rt.mounted.length > settings.maxLive && guard++ < 100) {
        const victim = rt.mounted.find(r => r !== record && !r.visible);
        if (!victim) break;
        unmount(victim);
    }
}

function renderPre(pre, settings, chatLength, depthMin) {
    if (!isFrontendPre(pre, settings.wideDetect === true)) return;
    if (pre.closest('.TH-render')) return;       // 酒馆助手已接管，跳过
    if (!shouldRender(pre, settings, depthMin)) return;
    // 流式生成时最后一条交给 streamScan 处理（渲染到 .mes_text 的兄弟节点里）
    if (rt.isGenerating && mesIdOf(pre) === chatLength - 1) return;
    // 这条消息已经有流式宿主在管卡，就别再就地渲染一份。
    // 但生成结束后若美化把 pre 重新包进容器，旧宿主会漏掉那些卡；这时清掉宿主，走深层扫描。
    const mes = pre.closest('.mes');
    if (mes && mes.querySelector('.stmd-stream-view')) {
        const mesid = Number(mes.getAttribute('mesid'));
        const mesText = mes.querySelector('.mes_text');
        if (!rt.isGenerating && mesText && hasNestedFrontendPre(mesText, settings.wideDetect === true)) {
            destroyStreamView(mesid);
        } else {
            return;
        }
    }

    const code = (pre.querySelector('code') || pre).textContent || '';
    const hash = hashOf(code);
    const wrap = ensureWrapper(pre);
    // 用户手动点开了源码视图就不要在扫描时又藏回去
    if (!wrap.dataset.stmdSourceShown) pre.style.display = 'none';
    let record = states.get(wrap);

    if (record && record.hash === hash) {
        // 内容没变：只按可见性决定挂载
        if (settings.lazy && rt.io) rt.io.observe(wrap);
        else mount(record, settings);
        return;
    }
    // 内容变了：旧记录必须同时移出 rt.allRecords。否则它指向的 wrap 还在文档里，
    // pruneRecords 永远删不掉它，切后台回来 remountVisible 会给同一个 wrap 再挂一个 iframe。
    if (record) { unmount(record); rt.allRecords.delete(record); }

    record = {
        wrap, pre, code, hash, iframe: null, height: 0, visible: false,
    };
    states.set(wrap, record);
    rt.allRecords.add(record);
    wrap.style.height = initialHeightFor(record) + 'px';

    if (settings.lazy && rt.io) rt.io.observe(wrap);
    else mount(record, settings);
}

/**
 * 回收「已经不在 DOM 里」的记录：消息被删、切聊天、酒馆重渲染都会让 wrap 脱离文档，
 * 但 rt.allRecords / IntersectionObserver / rt.mounted 还强引用着它们 → 挂机久了内存慢慢涨。
 */
function pruneRecords() {
    for (const record of [...rt.allRecords]) {
        if (record.wrap && record.wrap.isConnected) continue;
        if (record.iframe) { try { record.iframe.remove(); } catch (e) { /* ignore */ } record.iframe = null; }
        if (rt.io && record.wrap) { try { rt.io.unobserve(record.wrap); } catch (e) { /* ignore */ } }
        rt.allRecords.delete(record);
        const idx = rt.mounted.indexOf(record);
        if (idx >= 0) rt.mounted.splice(idx, 1);
    }
}

/** 当前聊天楼数：优先问酒馆上下文，拿不到再数 DOM。一次扫描只该算一次。 */
function chatLengthOf(chatEl) {
    try {
        const ctx = window.SillyTavern?.getContext?.();
        if (ctx && Array.isArray(ctx.chat)) return ctx.chat.length;
    } catch (e) { /* ignore */ }
    return chatEl ? chatEl.querySelectorAll('.mes').length : 0;
}

function scanRoot(root, settings, chatLength, depthMin) {
    if (!root) return;
    // 楼数由调用方算好传进来：一次批量扫描里不再每条消息都问一遍 getContext
    const total = Number.isFinite(chatLength) ? chatLength : chatLengthOf(root);
    root.querySelectorAll('.mes_text pre').forEach(pre => {
        try { renderPre(pre, settings, total, depthMin); } catch (e) { console.warn('[苹果专研渲染] 单张卡失败:', e); }
    });
}

// 同一帧里可能连着来好几个事件（渲染/更新/滑动），合并成一次扫描

function requestScan({ all = false, messageId = null } = {}) {
    if (all) rt.scanPending.all = true;
    else if (Number.isFinite(Number(messageId))) rt.scanPending.ids.add(Number(messageId));
    else rt.scanPending.all = true;
    if (rt.scanPending.rafId) return;
    rt.scanPending.rafId = requestAnimationFrame(() => {
        rt.scanPending.rafId = 0;
        const { all: doAll, ids } = rt.scanPending;
        rt.scanPending = { all: false, ids: new Set(), rafId: 0 };
        const settings = readSettings();
        if (!settings.enabled) return;
        if (jsrRendererEnabled()) return;      // 酒馆助手接管中：让位，避免双份
        // 结束后保留的流式视图（开启「只重建有变化的卡」时）如果和当前 DOM 对不上，
        // 先丢掉它再照常扫描：后面的插入 / 重排事件不能又被旧视图挡住。
        if (!rt.isGenerating && rt.streamViews.size) {
            const watched = doAll ? [...rt.streamViews.keys()] : [...ids];
            for (const id of watched) {
                if (!rt.streamViews.has(id)) continue;
                let ok = false;
                try { ok = streamViewMatchesFinal(id); } catch { ok = false; }
                if (!ok) destroyStreamView(id);
            }
        }
        pruneRecords();
        // 一次批量扫描：chat 元素与楼数各取一次，分给下面所有消息
        const chatEl = document.getElementById('chat');
        const chatLength = chatLengthOf(chatEl);
        let chatArr = null;
        try {
            const ctx = window.SillyTavern?.getContext?.();
            if (Array.isArray(ctx?.chat)) chatArr = ctx.chat;
        } catch { /* ignore */ }
        // 深度按非系统消息计数：Tool calls / 隐藏生图等系统消息不占最近 N 楼的名额。
        const depthMin = chatArr
            ? depthMinMessageId(chatArr, settings.depth)
            : chatLength - settings.depth;
        if (doAll) {
            scanRoot(chatEl, settings, chatLength, depthMin);
        } else {
            ids.forEach(id => {
                // 不写死 #chat > .mes：主题/扩展可能在消息外再套一层容器
                const mes = chatEl?.querySelector(`.mes[mesid="${id}"]`) || document.querySelector(`#chat .mes[mesid="${id}"]`);
                if (mes) scanRoot(mes, settings, chatLength, depthMin);
            });
        }
    });
}

function clearPendingScan() {
    const rafId = rt.scanPending.rafId;
    if (rafId) { try { cancelAnimationFrame(rafId); } catch { /* ignore */ } }
    rt.scanPending = { all: false, ids: new Set(), rafId: 0 };
}

/** 把当前 DOM 里的卡片还原成原生代码块（关闭 / 切聊天时用）。 */
function unwrapRenderedWrappers() {
    document.querySelectorAll('.stmd-render').forEach(wrap => {
        const pre = wrap.querySelector('pre');
        if (pre) {
            pre.style.display = '';
            const parent = wrap.parentElement;
            if (parent) parent.insertBefore(pre, wrap);
        }
        wrap.remove();
    });
}

/**
 * chatLoaded：酒馆已经按当前会话把 #chat 重建好了。
 * 像酒馆助手的 rerenderAll 一样「不信旧状态」：只重建渲染状态，从当前 DOM 全量重扫；
 * 不拆事件监听、不重绑平台与高亮（那些和会话无关，全量重建反而贵且容易漏）。
 */
function resetAfterChatLoad() {
    if (!rt.enabled) return;
    clearPendingScan();
    destroyAllStreamViews();
    resetStreamRuntime();
    if (rt.domScanTimer) { clearTimeout(rt.domScanTimer); rt.domScanTimer = 0; }
    rt.domScanIds.clear();
    rt.domScanNeedsAll = false;
    for (const record of rt.mounted.slice()) unmount(record);
    rt.mounted = [];
    rt.mountQueue = [];
    rt.allRecords.clear();
    if (rt.io) { rt.io.disconnect(); rt.io = null; }
    unwrapRenderedWrappers();
    bindObserver(readSettings());
    bindDomObserver();
    requestScan({ all: true });
}

function scan(settings) {
    if (!settings || !settings.enabled) return;
    requestScan({ all: true });
}

function bindObserver(settings) {
    if (rt.io || typeof IntersectionObserver === 'undefined') return;
    rt.io = new IntersectionObserver(entries => {
        const cfg = readSettings();
        for (const entry of entries) {
            const wrap = entry.target;
            const record = states.get(wrap);
            if (!record) continue;
            record.visible = entry.isIntersecting;
            if (entry.isIntersecting) mount(record, cfg);
            else if (cfg.lazy && rt.mounted.length > cfg.maxLive) {
                // 视野外且超过上限 → 释放（保留高度）
                const h = parseFloat(wrap.style.height) || record.height || 0;
                if (h) record.height = h;
                unmount(record);
            }
        }
    }, { root: null, rootMargin: '600px 0px' });
}

function findRecordBySource(source) {
    for (const record of rt.mounted) {
        if (record.iframe && record.iframe.contentWindow === source) return record;
    }
    return null;
}

function handleCardMessage(event) {
    const data = event.data;
    if (!data || data.source !== 'stmd-render') return;

    // 卡内脚本报错：宿主这边留个记录，白屏时能定位
    if (data.type === 'error') {
        const record = findRecordBySource(event.source);
        const text = `[苹果专研渲染] 卡片脚本报错：${String(data.message || '').slice(0, 300)}${data.line ? ` (line ${data.line})` : ''}`;
        console.warn(text);
        if (record) {
            record.wrap.dataset.stmdLastError = String(data.message || '').slice(0, 200);
            record.wrap.title = t('renderer.scriptErrorTitle', { message: String(data.message || '').slice(0, 120) });
        }
        return;
    }

    const h = Number(data.height);
    if (!Number.isFinite(h) || h <= 0) return;
    const record = findRecordBySource(event.source);
    if (!record) return;
    const next = Math.min(h, 6000);
    if (Math.abs(next - (record.height || 0)) < 1) return;
    applyHeight(record, next);
}

/**
 * 改高度时要不要补偿滚动：
 * - Safari 27+ 原生支持 overflow-anchor，浏览器自己会锚住可见内容，不用我们管；
 * - 27 以下没有锚定，卡片在视口上方时改高度会让整段内容位移 → 手动按差值补 #chat.scrollTop；
 * - 手指正在拖的时候不补，避免和惯性滚动打架。
 */
function applyHeight(record, next) {
    const wrap = record.wrap;
    const iframe = record.iframe;
    const anchorChat = document.getElementById('chat');
    const needCompensate = !getFeatures().overflowAnchor && anchorChat && !rt.touching;
    let before = null;
    if (needCompensate) {
        const rect = wrap.getBoundingClientRect();
        // 只要卡片的顶部在视口底边之上，改高度就会推动它下面的内容
        if (rect.top < (window.innerHeight || 800)) before = { top: rect.top, scrollTop: anchorChat.scrollTop };
    }

    record.height = next;
    wrap.style.height = next + 'px';
    if (iframe) iframe.style.height = next + 'px';

    if (before) {
        const delta = wrap.getBoundingClientRect().top - before.top;
        if (Math.abs(delta) > 2) anchorChat.scrollTop = before.scrollTop + delta;
    }
}


/**
 * 「只绑一次 / 只提示一次」的标记直接挂在函数对象上（JS 里常见写法）。
 * 函数声明没法声明子类型，所以在访问处断言一次。
 * @typedef {((...args: any[]) => any) & { bound?: boolean, notified?: boolean }} FlaggedFn
 */
function bindTouchState() {
    if (/** @type {FlaggedFn} */ (bindTouchState).bound) return;
    /** @type {FlaggedFn} */ (bindTouchState).bound = true;
    document.addEventListener('touchstart', () => { rt.touching = true; deactivateAllCards(); }, { passive: true });
    document.addEventListener('touchend', () => { setTimeout(() => { rt.touching = false; }, 60); }, { passive: true });
    document.addEventListener('touchcancel', () => { rt.touching = false; }, { passive: true });
}

/**
 * 卡片交互（这条是 iOS 上体验的关键）：
 * WKWebView 里 iframe 内的滚动**不会冒泡到父页面**，卡片一大就把聊天区「滑动」吞掉。
 * 所以默认让 iframe 不接收指针事件（pointer-events:none），整页滑动交给聊天区；
 * 用户想操作卡片时点一下，我们把这一下的坐标回灌进 iframe（elementFromPoint + click），
 * 同时把这张卡切成「可交互」，滚动聊天时再自动切回只读。
 */
function activateCard(record) {
    if (!record || !record.iframe) return;
    deactivateAllCards(record);
    record.wrap.classList.add('stmd-render-active');
}

function deactivateAllCards(except) {
    for (const record of rt.mounted) {
        if (record === except) continue;
        if (record.wrap.classList.contains('stmd-render-active')) {
            record.wrap.classList.remove('stmd-render-active');
        }
    }
}

/** 点一下只读卡片：激活它，并把这一下转发进 iframe（这样单击就能按到卡里的按钮） */
function forwardTap(record, event) {
    const iframe = record.iframe;
    if (!iframe) return;
    activateCard(record);
    try {
        const rect = iframe.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        // 卡片已隔离为 opaque origin：不能直接用 contentDocument.elementFromPoint，
        // 改为 postMessage 让卡内脚本自己派发点击（只补 click 会漏掉用 pointerdown/up 的滑块/拖拽）。
        iframe.contentWindow?.postMessage({ source: 'stmd-render-host', type: 'tap', x, y }, '*');
    } catch (e) { /* 跨域/异常就只激活，不转发 */ }
}

function bindCardInteraction() {
    if (/** @type {FlaggedFn} */ (bindCardInteraction).bound) return;
    /** @type {FlaggedFn} */ (bindCardInteraction).bound = true;
    document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        // 我们自己的按钮（查看源码）不算「点卡片」，让它自己的 handler 干活
        if (target && target.closest('.stmd-render-src-btn')) return;
        const wrap = target ? target.closest('.stmd-render') : null;
        if (!wrap) { deactivateAllCards(); return; }
        if (wrap.classList.contains('stmd-render-active')) return; // 已激活：正常点卡片
        const record = states.get(wrap);
        if (!record || !record.iframe) return;
        // 只读状态下的点击：先吃掉这一下，再转发进 iframe
        event.preventDefault();
        event.stopPropagation();
        forwardTap(record, event);
    }, true);
}

function handleRenderEvent(messageId) {
    const cfg = readSettings();
    if (!cfg.enabled) return;
    if (jsrRendererEnabled()) {
        // 用户可能手动又开了酒馆助手渲染器：提示一次，别让人以为坏了
        if (!/** @type {FlaggedFn} */ (handleRenderEvent).notified) {
            /** @type {FlaggedFn} */ (handleRenderEvent).notified = true;
            RendererModule.notify(t('renderer.jsrYield'));
        }
        return;
    }
    requestScan({ all: messageId == null, messageId });
}


/**
 * 前端卡的代码块反正要被换成界面，hljs 高亮是纯浪费。
 * 酒馆是在 messageFormatting 阶段就把 hljs 跑掉的，那时我们还没包 wrapper，
 * 所以判据用「这段 pre 的文本里有没有 <body>/<html>/<head>」。
 */
function patchHljs() {
    if (rt.hljsPatched) return;
    const hljs = window.hljs;
    if (!hljs || typeof hljs.highlightElement !== 'function') return;
    rt.hljsOriginal = hljs.highlightElement;
    hljs.highlightElement = function (element, ...rest) {
        try {
            let el = element;
            if (el && el.tagName === 'CODE') el = el.closest('pre') || el;
            if (el && el.tagName === 'PRE') {
                if (el.closest('.stmd-render')) return;
                if (isFrontendText(el.textContent || '', readSettings().wideDetect)) return;
            }
        } catch (e) { /* ignore */ }
        return rt.hljsOriginal.call(this, element, ...rest);
    };
    rt.hljsPatched = true;
}

function unpatchHljs() {
    if (!rt.hljsPatched || !rt.hljsOriginal) return;
    const hljs = window.hljs;
    if (hljs && typeof hljs.highlightElement === 'function') {
        hljs.highlightElement = rt.hljsOriginal;
    }
    rt.hljsOriginal = null;
    rt.hljsPatched = false;
}

// 生成期标志：中途 abort / 报错 / 切聊天时可能收不到结束事件，所以还给一个兜底复位

/* ============ 流式渲染：接管整条消息 + 按块切段（卡在中间） ============
 * 为什么要接管正文：酒馆流式时每来一段就 `messageTextDom.innerHTML = 格式化(全文)`（public/script.js:3728），
 * 写在 .mes_text 里的 iframe 每段都会被连根拔掉重建。酒馆助手之所以能把卡放在中间，
 * 就是因为它隐藏 .mes_text、自己按「文字段 / 前端块」切段渲染（见其 Streaming.vue / StreamingOne.vue）。
 * 这里用原生 JS 复刻：只在消息里真的出现前端块之后才接管，生成结束立刻交还，降低风险。
 */
// 酒馆流式期间会把 chat[mesid].mes 的 fence 自动补全（public/script.js:3667），
// 所以那份文本永远看起来「已闭合」。STREAM_TOKEN_RECEIVED 在平衡之前发出（:3895 早于 :3896），
// 事件里的 text 才是原始未平衡文本 —— 闭合判定必须用它，否则生长中的卡会被当成已闭合、每段重建。

function createStreamCard(index, code) {
    const wrap = document.createElement('div');
    wrap.className = 'stmd-render stmd-stream-card' + (isTouchFirst() ? ' stmd-touch' : '');
    const record = { wrap, pre: null, code, hash: hashOf(code), iframe: null, height: 0, visible: true };
    // 源码入口：流式卡没有原生 pre 可切，自己渲染一份；保证源码永远可看可复制
    const srcBtn = document.createElement('div');
    srcBtn.className = 'stmd-render-src-btn';
    srcBtn.textContent = '</>';
    srcBtn.title = t('renderer.sourceToggleTitle');
    srcBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        const open = wrap.querySelector('.stmd-stream-src');
        if (open) {
            open.remove();
            wrap.classList.remove('stmd-render-src-open');
            return;
        }
        // 和就地渲染那张卡的行为一致：源码显示在卡片下方，不隐藏卡片本身
        const src = document.createElement('pre');
        src.className = 'stmd-stream-src';
        src.textContent = record.code || '';
        wrap.appendChild(src);
        wrap.classList.add('stmd-render-src-open');
    });
    wrap.appendChild(srcBtn);
    states.set(wrap, record);
    rt.allRecords.add(record);
    wrap.style.height = initialHeightFor(record) + 'px';
    doMount(record, readSettings());
    // 流式卡也要进 IntersectionObserver：滚远之后才轮到 maxLive 释放它
    if (rt.io) rt.io.observe(wrap);
    return { wrap, record, hash: record.hash, index };
}

function destroyStreamCard(card) {
    if (!card) return;
    if (card.record) {
        if (card.record.iframe) { try { card.record.iframe.remove(); } catch (e) { /* ignore */ } }
        card.record.iframe = null;
        if (rt.io && card.record.wrap) { try { rt.io.unobserve(card.record.wrap); } catch (e) { /* ignore */ } }
        rt.allRecords.delete(card.record);
        const i = rt.mounted.indexOf(card.record);
        if (i >= 0) rt.mounted.splice(i, 1);
    }
    try { card.wrap.remove(); } catch (e) { /* ignore */ }
}

function updateStreamCard(card, code) {
    const hash = hashOf(code);
    if (card.hash === hash) return;
    card.hash = hash;
    const record = card.record;
    record.code = code;
    record.hash = hash;
    record.height = 0;
    if (record.iframe) { try { record.iframe.remove(); } catch (e) { /* ignore */ } record.iframe = null; }
    const i = rt.mounted.indexOf(record);
    if (i >= 0) rt.mounted.splice(i, 1);
    card.wrap.style.height = initialHeightFor(record) + 'px';
    doMount(record, readSettings());
}

/** 铺切段结果：已有节点原地复用，不重排 → 已渲染的卡不会重载 */
function applyStreamSegments(view, segs) {
    let ti = 0;
    let ci = 0;
    for (const seg of segs) {
        if (seg.type === 'text') {
            let gap = view.gaps[ti];
            if (!gap) {
                gap = document.createElement('div');
                gap.className = 'stmd-stream-gap mes_text';   // 带上 mes_text 类，主题对 .mes_text 的样式才会生效
                view.host.appendChild(gap);
                view.gaps[ti] = gap;
            }
            const sig = textSegSig(seg.nodes);
            // 只有内容真的变了才重建这一段；流式时通常只有最后一段在长
            if (gap.dataset.stmdSig !== sig) {
                const frag = document.createDocumentFragment();
                for (const node of seg.nodes) frag.appendChild(node.cloneNode(true));
                gap.replaceChildren(frag);
                gap.dataset.stmdSig = sig;
            }
            ti++;
        } else {
            let card = view.cards[ci];
            if (!card) {
                card = createStreamCard(ci, seg.code);
                view.host.appendChild(card.wrap);
                view.cards[ci] = card;
            } else {
                updateStreamCard(card, seg.code);
            }
            ci++;
        }
    }
    while (view.gaps.length > ti) { view.gaps.pop()?.remove(); }
    while (view.cards.length > ci) { destroyStreamCard(view.cards.pop()); }
}

function createStreamView(mes, mesid) {
    const mesText = mes.querySelector('.mes_text');
    if (!mesText) return null;
    const host = document.createElement('div');
    host.className = 'stmd-stream-view';
    host.dataset.mesid = String(mesid);
    mesText.after(host);
    mesText.classList.add('stmd-mes-hidden');
    const view = { mesid, mes, mesText, host, gaps: [], cards: [] };
    rt.streamViews.set(mesid, view);
    return view;
}

function destroyStreamView(mesid) {
    const view = rt.streamViews.get(mesid);
    if (!view) return;
    view.cards.slice().forEach(destroyStreamCard);
    try { view.host.remove(); } catch (e) { /* ignore */ }
    try { view.mesText.classList.remove('stmd-mes-hidden'); } catch (e) { /* ignore */ }
    rt.streamViews.delete(mesid);
}

function destroyAllStreamViews() {
    for (const mesid of [...rt.streamViews.keys()]) destroyStreamView(mesid);
}

/** 流式增量扫描：只处理最后一条消息。allowOpenLastCard = 收尾时未闭合的最后一块也渲染。 */
function streamScan(allowOpenLastCard = false) {
    const cfg = readSettings();
    if (!cfg.enabled) return;
    const ctx = window.SillyTavern?.getContext?.();
    const chatArr = ctx?.chat || [];
    const mesid = chatArr.length - 1;
    if (mesid < 0) return;
    // 同样不限定直接子元素：消息外面可能被主题包了一层
    const mes = document.querySelector(`#chat .mes[mesid="${mesid}"]`);
    if (!mes) return;
    const mesText = mes.querySelector('.mes_text');
    if (!mesText) return;

    // 编辑态：酒馆把 textarea 放进 mes_text，这时显示原生正文、藏起我们的宿主
    const editing = !!mesText.querySelector('#curEditTextarea');
    const existing = rt.streamViews.get(mesid);
    if (editing) {
        mesText.classList.remove('stmd-mes-hidden');
        if (existing) existing.host.classList.add('stmd-stream-hidden');
        return;
    }
    if (hasNestedFrontendPre(mesText, cfg.wideDetect === true)) {
        // 结构化美化（正则输出包装层）会让直接子节点切分漏卡：清掉旧视图，
        // 生成结束后由 requestScan 的深层 .mes_text pre 扫描把所有卡一并渲染。
        if (existing) destroyStreamView(mesid);
        return;
    }

    let closedBlockCount;
    if (allowOpenLastCard) {
        closedBlockCount = Infinity;
    } else if (rt.streamRawText) {
        // 用未平衡的原始流式文本数围栏：酒馆会把 chat.mes 的 fence 补全，那份不可信
        closedBlockCount = Math.floor(countFences(rt.streamRawText) / 2);
    } else {
        // 拿不到原始文本：保守处理，DOM 里最后一个 pre 一律当「还在写」
        closedBlockCount = Math.max(0, mesText.querySelectorAll('pre').length - 1);
    }

    // 内容没变就别扫：我们自己写 DOM 也会触发观察器，这里把「自己触发的空跑」挡掉
    const scanSig = `${mesid}:${allowOpenLastCard ? 'final' : hashOf(rt.streamRawText)}:${mesText.childNodes.length}:${closedBlockCount}`;
    if (!allowOpenLastCard && existing && scanSig === rt.lastStreamScanSig) return;
    rt.lastStreamScanSig = scanSig;

    const isFrontend = cfg.wideDetect
        ? (text, el) => isFrontendPre(el, true)
        : (text) => isFrontendText(text);
    const segs = splitMessage(mesText, closedBlockCount, isFrontend);
    if (!segs.some(s => s.type === 'card')) return;       // 还没卡：不接管，让酒馆原生渲染
    const view = existing || createStreamView(mes, mesid);
    if (!view) return;
    view.host.classList.remove('stmd-stream-hidden');
    applyStreamSegments(view, segs);
}

function scheduleStreamScan() {
    if (rt.streamScanRaf || rt.streamScanTimer) return;
    if (document.hidden) return;   // 切后台时 rAF 本来就被节流，别再排队
    const delay = Math.max(0, 90 - (performance.now() - rt.lastStreamScanTs));
    rt.streamScanTimer = setTimeout(() => {
        rt.streamScanTimer = 0;
        rt.streamScanRaf = requestAnimationFrame(() => {
            rt.streamScanRaf = 0;
            if (!rt.isGenerating) return;
            rt.lastStreamScanTs = performance.now();
            streamScan(false);
        });
    }, delay);
}

function startStreamWatch() {
    streamScan(false);
    if (rt.streamObserver || typeof MutationObserver === 'undefined') return;
    const chat = document.getElementById('chat');
    if (!chat) return;
    rt.streamObserver = new MutationObserver(() => scheduleStreamScan());
    rt.streamObserver.observe(chat, { childList: true, subtree: true, characterData: true });
}

function stopStreamWatch() {
    if (rt.streamObserver) { rt.streamObserver.disconnect(); rt.streamObserver = null; }
    if (rt.streamScanRaf) { cancelAnimationFrame(rt.streamScanRaf); rt.streamScanRaf = 0; }
    if (rt.streamScanTimer) { clearTimeout(rt.streamScanTimer); rt.streamScanTimer = 0; }
}

/**
 * 流式状态的唯一复位入口：切聊天、关闭渲染器都走这里。
 * 以前这些复位散在事件分支里，漏清一个就是一类 bug（「切聊天后最后一楼被当流式」
 * 就是 isGenerating/streamRawText 没一起清）。
 */
function resetStreamRuntime() {
    if (rt.generatingTimer) { clearTimeout(rt.generatingTimer); rt.generatingTimer = null; }
    stopStreamWatch();
    rt.isGenerating = false;
    rt.streamRawText = '';
    rt.lastStreamScanSig = '';
    rt.lastStreamScanTs = 0;
}

/**
 * 流式看门狗：按「多久没有新 token」计时，不是按「从开始算起多久」。
 * 以前是总时长 30s：思考型模型写超 30 秒，就会在到点那一刻被判定「没在生成」，
 * 之后 token 继续来却不再扫描，结束事件又因 rt.isGenerating 已为 false 早退 → 正文永久停在 30 秒处。
 */
function armGeneratingWatchdog() {
    if (rt.generatingTimer) { clearTimeout(rt.generatingTimer); rt.generatingTimer = null; }
    if (!rt.isGenerating) return;
    rt.generatingTimer = setTimeout(() => {
        rt.generatingTimer = null;
        if (!rt.isGenerating) return;
        // 真的空了 30 秒：先把已有的铺上去，但不彻底放弃——下一个 token 到达时会自愈回生成态。
        // 走和正常结束同一套收尾：丢掉流式快照，按当前 DOM 深层重扫，避免留下漏卡的旧视图。
        rt.isGenerating = false;
        stopStreamWatch();
        rescanAfterStreaming();
    }, 30000);
}

function setGenerating(value) {
    rt.isGenerating = value;
    if (rt.generatingTimer) { clearTimeout(rt.generatingTimer); rt.generatingTimer = null; }
    if (value) {
        rt.streamRawText = '';
        rt.lastStreamScanSig = '';   // 新一轮生成：清掉上一轮的签名
        startStreamWatch();
        armGeneratingWatchdog();
        return;
    }
    stopStreamWatch();
    // 结束：不再信任流式快照，丢掉这一楼的流式宿主并按最终 DOM 深层重扫。
    // 以前这里保留视图（省一次 iframe 重建），但 renderPre 只要看到 .stmd-stream-view
    // 就会对整楼早退：流式切分只要漏掉一块（重型前端 / 正则重排时最常见），
    // 结束后就再也没有机会补回来。酒馆助手和小白X 都是在结束时按当前 DOM 重扫。
    rescanAfterStreaming();
}

/** 视图里的文字段与卡片是否与最终 .mes_text 完全一致（含顺序）。 */
function streamViewMatchesFinal(mesid) {
    const view = rt.streamViews.get(mesid);
    if (!view) return false;
    const mes = document.querySelector(`#chat .mes[mesid="${mesid}"]`);
    const mesText = mes && mes.querySelector('.mes_text');
    if (!mesText) return false;
    const cfg = readSettings();
    if (hasNestedFrontendPre(mesText, cfg.wideDetect === true)) return false;
    const isFrontend = cfg.wideDetect
        ? (text, el) => isFrontendPre(el, true)
        : (text) => isFrontendText(text);
    const segs = splitMessage(mesText, Infinity, isFrontend);
    let gi = 0;
    let ci = 0;
    let node = view.host.firstElementChild;
    for (const seg of segs) {
        if (seg.type === 'text') {
            const gap = view.gaps[gi++];
            if (!gap || gap.dataset.stmdSig !== textSegSig(seg.nodes) || node !== gap) return false;
        } else {
            const card = view.cards[ci++];
            if (!card || card.hash !== hashOf(seg.code) || node !== card.wrap) return false;
        }
        node = node ? node.nextElementSibling : null;
    }
    if (node) return false;
    return gi === view.gaps.length && ci === view.cards.length;
}

/** 结束/看门狗超时后：默认丢掉最后一楼的流式视图做完整重扫；开启「只重建有变化的卡」时先核对再复用。 */
function rescanAfterStreaming() {
    let lastId = -1;
    try {
        const chatArr = window.SillyTavern?.getContext?.()?.chat;
        if (Array.isArray(chatArr)) lastId = chatArr.length - 1;
    } catch (e) { /* ignore */ }
    let reuse = false;
    if (lastId >= 0 && readSettings().reuseUnchanged) {
        try {
            streamScan(true);   // 按最终 DOM 重算切段；同 hash 的卡原地复用，不重载 iframe
            reuse = streamViewMatchesFinal(lastId);
        } catch (e) { reuse = false; }
    }
    if (lastId >= 0 && !reuse) destroyStreamView(lastId);
    requestScan({ all: true });
}

function bindEvents() {
    if (!rt.observerBound && window.SillyTavern && window.SillyTavern.getContext) {
        const ctx = window.SillyTavern.getContext();
        const src = ctx.eventSource;
        const types = ctx.eventTypes || ctx.event_types || {};
        const names = [
            'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MESSAGE_UPDATED',
            'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_EDITED',
            'CHAT_CHANGED', 'CHAT_LOADED', 'CHAT_CREATED', 'MORE_MESSAGES_LOADED',
        ];
        if (src) {
            rt.eventSource = src;
            const bindings = [];
            // 所有监听都记账：destroy() 要能逐个摘掉（以前只关标志位不摘监听，
            // 关闭渲染器后每个 token 还在跑扫描，重开还会再包一层）
            const on = (name, handler) => {
                try {
                    src.on(name, handler);
                    bindings.push([name, handler]);
                } catch (e) { /* ignore */ }
            };
            names.forEach(key => {
                const name = types[key] || key.toLowerCase();
                // 事件名与「是否全量扫描」的对应：只有这几类才需要扫整个聊天
                const full = key === 'MORE_MESSAGES_LOADED' || key === 'MESSAGE_DELETED';
                on(name, (arg) => {
                    if (!rt.enabled) return;
                    // CHAT_LOADED 是酒馆「当前聊天已经加载并画完」的信号（酒馆助手也只在它上面做
                    // rerenderAll）：这时只重建渲染状态并从当前 DOM 全量重算，不拆事件监听。
                    if (key === 'CHAT_LOADED') {
                        resetAfterChatLoad();
                        return;
                    }
                    if (key === 'CHAT_CHANGED') {
                        // 只做流式复位，不借 setGenerating(false)：那会立刻 streamScan(true)，
                        // 在新聊最后一条上凭空建一个流式视图（隐藏原生正文、没有源码入口）。
                        destroyAllStreamViews();
                        resetStreamRuntime();
                        pruneRecords();
                        requestScan({ all: true });
                        return;
                    }
                    if (key === 'CHAT_CREATED') {
                        requestScan({ all: true });
                        return;
                    }
                    if (key === 'MESSAGE_UPDATED' || key === 'MESSAGE_SWIPED' || key === 'MESSAGE_DELETED' || key === 'MESSAGE_EDITED') {
                        // 内容被改写：这条消息上的流式卡作废，交回归内渲染重新算
                        if (Number.isFinite(Number(arg))) destroyStreamView(Number(arg));
                    }
                    // 非流式插件可能发了 generation_started 却没发 generation_ended；
                    // 酒馆在完整消息渲染后会发 CHARACTER_MESSAGE_RENDERED（流式路径不会发这个事件）。
                    // 此时还没有任何流式 token → 可以确定不是流式，把卡住的生成态复位再扫描。
                    if ((key === 'CHARACTER_MESSAGE_RENDERED' || key === 'USER_MESSAGE_RENDERED')
                        && rt.isGenerating && !rt.streamRawText) {
                        setGenerating(false);
                    }
                    handleRenderEvent(full ? null : arg);
                });
            });
            // 流式期间每来一段就尝试增量渲染已闭合的块
            on(types.STREAM_TOKEN_RECEIVED || 'stream_token_received', (text) => {
                if (!rt.enabled) return;
                // 看门狗误判过（生成还没结束）时靠下一个 token 自愈，否则这条消息会停在半截
                if (!rt.isGenerating) setGenerating(true);   // 注意：它会清空 rt.streamRawText
                if (typeof text === 'string') rt.streamRawText = text;
                armGeneratingWatchdog();
                scheduleStreamScan();
            });
            // 生成开始/结束。dryRun 是酒馆/插件拼提示词时的预演（如提示词预览、统计）：
            // 它不是真生成，也不会配一对 GENERATION_ENDED；当成生成开始会把 rt.isGenerating 钉住，
            // 冷启动第一次加载聊天后所有代码块都继续显示原文。第三个参数 dryRun=true 必须忽略。
            on(types.GENERATION_STARTED || 'generation_started', (type, options, dryRun) => {
                if (dryRun === true) return;
                if (rt.enabled) setGenerating(true);
            });
            const done = () => {
                if (!rt.enabled) return;
                // 看门狗可能已把 rt.isGenerating 置回 false；只要还有流式视图，收尾就得跑，
                // 否则最后一块没闭合的卡会永远停在那儿。
                if (!rt.isGenerating && rt.streamViews.size === 0) return;
                setGenerating(false);
            };
            on(types.GENERATION_ENDED || 'generation_ended', done);
            on(types.GENERATION_STOPPED || 'generation_stopped', done);
            rt.eventBindings = bindings;
            rt.observerBound = true;
        }
    }
    if (!rt.messageHandlerBound) {
        window.addEventListener('message', handleCardMessage);
        rt.messageHandlerBound = true;
    }
    bindTouchState();
    bindCardInteraction();
}

/**
 * 最后一道兜底：有些插件自己吐消息 / 非流式替换正文时，不走酒馆标准的
 * CHARACTER_MESSAGE_RENDERED 等事件，只把 HTML 写进 .mes_text。
 * 与酒馆助手一样按消息 id 重算：监听 #chat 的子节点变化，只扫描发生了变动的楼层；
 * 找不到 mesid 时才全量扫。生成中不扫（流式有自己的 streamScan）。
 * 我们自己的包裹也会触发一次观察，下一轮扫描看到 record 已存在不会产生新 DOM，不会循环。
 */
function bindDomObserver() {
    if (typeof MutationObserver === 'undefined') return;
    const chat = document.getElementById('chat');
    if (!chat) return;
    if (rt.domObserver && rt.domObserverTarget === chat) return;
    if (rt.domObserver) rt.domObserver.disconnect();
    rt.domObserver = new MutationObserver((records) => {
        if (!rt.enabled || rt.isGenerating) return;
        let relevant = false;
        const ids = new Set();
        const addMesId = (mes) => {
            const raw = mes.getAttribute?.('mesid');
            const id = raw == null ? NaN : Number(raw);
            if (Number.isFinite(id)) ids.add(id);
            else rt.domScanNeedsAll = true;
        };
        for (const rec of records) {
            const target = rec.target instanceof Element ? rec.target : rec.target.parentElement;
            const host = target?.closest?.('.mes_text') || target?.closest?.('.mes');
            if (host) {
                relevant = true;
                const mes = host.closest('.mes');
                if (mes) addMesId(mes);
            }
            if (rec.type !== 'childList') continue;
            for (const node of rec.addedNodes) {
                if (!(node instanceof Element)) continue;
                if (node.matches('.mes')) {
                    relevant = true;
                    addMesId(node);
                } else if (node.closest?.('.mes')) {
                    relevant = true;
                    addMesId(node.closest('.mes'));
                } else if (node.querySelector('.mes_text')) {
                    relevant = true;
                    const mesList = [...node.querySelectorAll('.mes')];
                    if (mesList.length) mesList.forEach(addMesId);
                    else rt.domScanNeedsAll = true;
                }
            }
        }
        if (!relevant) return;
        for (const id of ids) rt.domScanIds.add(id);
        if (!rt.domScanTimer) {
            rt.domScanTimer = setTimeout(() => {
                rt.domScanTimer = 0;
                if (!rt.enabled || rt.isGenerating) return;
                const pendingIds = [...rt.domScanIds];
                const all = rt.domScanNeedsAll;
                rt.domScanIds.clear();
                rt.domScanNeedsAll = false;
                if (all || pendingIds.length === 0) requestScan({ all: true });
                else pendingIds.forEach((id) => requestScan({ messageId: id }));
            }, 220);
        }
    });
    rt.domObserver.observe(chat, { childList: true, subtree: true, characterData: true });
    rt.domObserverTarget = chat;
}

export const RendererModule = {
    name: 'stmd_renderer',
    defaultSettings: DEFAULTS,

    getSettings() { return readSettings(); },

    /** 只读快照：集成夹具（test/stream-harness.mjs）与真机排查用，不参与任何渲染逻辑 */
    debugState() {
        return {
            enabled: readSettings().enabled,
            generating: rt.isGenerating,
            rawLength: rt.streamRawText.length,
            views: [...rt.streamViews.keys()],
            records: rt.allRecords.size,
            mounted: rt.mounted.length,
            lastSig: rt.lastStreamScanSig,
            hidden: document.hidden,
        };
    },

    saveSettings(patch = {}) {
        extension_settings[settingsKey()] = { ...readSettings(), ...patch };
        saveSettingsDebounced();
        return extension_settings[settingsKey()];
    },

    _recovering: false,

    /**
     * 启动后的自动补接管：
     * - 小白X 的 renderEnabled 默认是 true（旧设置里没有这个键也算开），以前按 === true 判断会漏掉它；
     * - 小白X / 酒馆助手可能比我们晚加载，init 当下看不到它的设置或 DOM；
     * - 之前没留下 tookOver 记录的旧状态，也要在「我们的渲染器已开启」时自动补一次。
     */
    async recoverTakeover() {
        if (this._recovering || !readSettings().enabled) return;
        const active = listActiveRenderers();
        if (!active.length) return;
        this._recovering = true;
        try {
            const res = await takeoverRenderers(active);
            const records = res?.records || [];
            if (!records.length) return;
            const old = readSettings().tookOver || [];
            const merged = old.map((r) => ({ ...r }));
            for (const rec of records) {
                const hit = merged.find((r) => r.id === rec.id);
                if (hit) hit.prev = hit.prev === true || rec.prev === true;
                else merged.push(rec);
            }
            this.saveSettings({ tookOver: merged });
        this.notify(t('renderer.tookOverAuto', { names: joinList(records.map(rendererTargetName)) }));
            if (res.needsReload) this.notify(t('renderer.baiXReload'));
            requestAnimationFrame(() => scan(readSettings()));
        } catch (error) {
            debug('[苹果专研渲染] 自动接管失败', error);
        } finally {
            this._recovering = false;
        }
    },

    init() {
        const settings = readSettings();
        if (!settings.enabled) return;
        rt.enabled = true;
        if (settings.skipHljs) patchHljs();
        applyPlatformProfile();
        bindMemoryEvents();
        bindObserver(settings);
        bindEvents();
        bindDomObserver();
        if (!rt.domObserver) setTimeout(() => { if (rt.enabled) bindDomObserver(); }, 800);
        // 立即补一次；再等其它扩展加载完设置/DOM 后补两次（都不依赖是否还留有 tookOver 记录）。
        void this.recoverTakeover();
        setTimeout(() => void this.recoverTakeover(), 1000);
        setTimeout(() => void this.recoverTakeover(), 3000);
        // 等酒馆把消息渲染出来再扫一次
        requestAnimationFrame(() => scan(settings));
        setTimeout(() => scan(readSettings()), 1200);
        debug(`[模块-苹果专研渲染] 初始化成功（${describePlatform()}）`);
    },

    destroy() {
        rt.enabled = false;
        // 摘掉 eventSource 监听：只关标志位的话，关闭后每个 token 仍会进来跑扫描
        if (rt.eventSource && rt.eventBindings.length) {
            for (const [name, handler] of rt.eventBindings) {
                try { rt.eventSource.removeListener?.(name, handler); } catch { /* 旧酒馆没有 removeListener */ }
            }
        }
        rt.eventBindings = [];
        rt.observerBound = false;
        if (rt.domScanTimer) { clearTimeout(rt.domScanTimer); rt.domScanTimer = 0; }
        rt.domScanIds.clear();
        rt.domScanNeedsAll = false;
        if (rt.domObserver) { rt.domObserver.disconnect(); rt.domObserver = null; }
        rt.domObserverTarget = null;
        if (rt.messageHandlerBound) {
            try { window.removeEventListener('message', handleCardMessage); } catch { /* ignore */ }
            rt.messageHandlerBound = false;
        }
        resetStreamRuntime();
        destroyAllStreamViews();
        rt.mounted.slice().forEach(unmount);
        rt.mounted = [];
        rt.allRecords.clear();
        if (rt.io) { rt.io.disconnect(); rt.io = null; }
        unpatchHljs();
        removePlatformProfile();
        unwrapRenderedWrappers();
    },

    /** 诊断用：看记录/挂载/包裹数量（排查泄漏） */
    debugStats() {
        return {
            records: rt.allRecords.size,
            mounted: rt.mounted.length,
            wrappers: document.querySelectorAll('.stmd-render').length,
            observer: rt.io ? 'on' : 'off',
        };
    },

    rescan() {
        const settings = readSettings();
        if (!settings.enabled) return;
        scan(settings);
    },

    /** 平台检测结果（给面板显示） */
    platformInfo() {
        const plat = getPlatform();
        return {
            ...plat,
            appleWebKit: isAppleWebKit(plat),
            features: plat.features || getFeatures(),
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
        const plat = getPlatform();
        const active = listActiveRenderers();
        const names = joinList(active.map(r => r.name));

        if (!plat.apple) {
            const ok = await askConfirm(
                t('renderer.confirm.nonApple', { platform: plat.label }),
            );
            if (!ok) return { ok: false, reason: 'non-apple-declined' };
        }

        let records = [];
        let needsReload = false;
        if (active.length) {
            const ok = await askConfirm(
                t('renderer.confirm.takeover', { names }),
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
            this.notify(t('renderer.tookOverReload', { names }));
        } else if (records.length) {
            this.notify(t('renderer.enabledTookOver', { names }));
        } else {
            this.notify(t('renderer.enabled'));
        }
        return { ok: true, tookOver: records.map(rendererTargetName), needsReload };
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
            this.notify(needsReload
                ? t('renderer.disabledRestoredReload', { names: joinList(restored) })
                : t('renderer.disabledRestored', { names: joinList(restored) }));
        } else {
            this.notify(t('renderer.disabled'));
        }
        return { ok: true, restored, needsReload };
    },

    notify(text) {
        try {
            if (window.toastr) window.toastr.info(text, '', { timeOut: 4000, extendedTimeOut: 2000 });
            else debug('[苹果专研渲染]', text);
        } catch (e) { /* ignore */ }
    },

    /** 面板顶部的「平台 + 渲染器状态」块（首屏和运行中刷新共用同一份 HTML） */
    statusHtml() {
        const info = this.platformInfo();
        const s = readSettings();
        const took = (s.tookOver || []).map(rendererTargetName).filter(Boolean);
        const badge = `${escapeHtml(info.label)}${info.appleWebKit ? t('renderer.status.appleAvailable') : ''}`;
        return `<div class="stmd-render-badge ${info.appleWebKit ? 'is-apple' : ''}">${badge}</div>` +
            `<div class="stmd-render-state">` +
            `${t('renderer.status.label')}<b>${s.enabled ? t('renderer.status.on') : t('renderer.status.off')}</b>` +
            (took.length ? t('renderer.status.tookOver', { names: escapeHtml(joinList(took)) }) : '') +
            (info.activeRenderers.length ? t('renderer.status.stillWorking', { names: escapeHtml(joinList(info.activeRenderers)) }) : '') +
            `</div>` +
            (info.appleWebKit ? '' : `<div class="stmd-render-note">${t('renderer.nonAppleNote')}</div>`);
    },

    /** 刷新面板上的「当前状态」一行；同时通知外层分组更新「运行中」样式 */
    refreshStatusUi() {
        const dock = document.getElementById('stmd_render_status');
        if (dock) dock.innerHTML = this.statusHtml();
        try {
            document.dispatchEvent(new CustomEvent('stmd:render-state', { detail: { enabled: readSettings().enabled } }));
        } catch (e) { /* ignore */ }
    },

    renderSettingsHtml() {
        const s = readSettings();
        return `
            <div class="stmd-render-settings">
                <label class="checkbox_label stmd-render-enable">
                    <input type="checkbox" id="stmd_render_enabled" ${s.enabled ? 'checked' : ''}>
                    <span>${t('renderer.settings.enable')}</span>
                </label>

                <div id="stmd_render_status" class="stmd-render-status">${this.statusHtml()}</div>

                <div class="stmd-render-hint">
                    ${t('renderer.settings.hint')}
                </div>

                <section class="stmd-render-box">
                    <div class="stmd-render-box-title">${t('renderer.settings.groupLoad')}</div>
                    <div class="stmd-render-pair">
                        <div class="stmd-render-field">
                            <label for="stmd_render_depth">${t('renderer.settings.depth')}</label>
                            <span class="stmd-field-ctl">
                                <input type="number" id="stmd_render_depth" class="text_pole stmd-num" min="0" step="1" value="${s.depth}">
                                <span class="stmd-unit">${t('renderer.settings.depthUnit')}</span>
                            </span>
                        </div>
                        <div class="stmd-render-field">
                            <label for="stmd_render_maxlive">${t('renderer.settings.maxLive')}</label>
                            <span class="stmd-field-ctl">
                                <input type="number" id="stmd_render_maxlive" class="text_pole stmd-num" min="0" max="64" step="1" value="${Number(extension_settings[settingsKey()]?.maxLive) || 0}">
                                <span class="stmd-unit">${t('renderer.settings.maxLiveUnit')}</span>
                            </span>
                        </div>
                    </div>
                    <div class="stmd-render-hint">${t('renderer.settings.depthHint')} ${t('renderer.settings.maxLiveHint')}</div>

                    <label class="checkbox_label">
                        <input type="checkbox" id="stmd_render_lazy" ${s.lazy ? 'checked' : ''}>
                        <span>${t('renderer.settings.lazy')}</span>
                    </label>
                    <label class="checkbox_label">
                        <input type="checkbox" id="stmd_render_skiphljs" ${s.skipHljs ? 'checked' : ''}>
                        <span>${t('renderer.settings.skipHljs')}</span>
                    </label>
                </section>

                <section class="stmd-render-box">
                    <div class="stmd-render-box-title">${t('renderer.settings.groupDetect')}</div>
                    <label class="checkbox_label">
                        <input type="checkbox" id="stmd_render_wide" ${s.wideDetect ? 'checked' : ''}>
                        <span>${t('renderer.settings.wideDetect')}</span>
                    </label>
                    <div class="stmd-render-hint">${t('renderer.settings.wideHint')}</div>

                    <label class="checkbox_label">
                        <input type="checkbox" id="stmd_render_reconcile" ${s.reuseUnchanged ? 'checked' : ''}>
                        <span>${t('renderer.settings.reuseUnchanged')}</span>
                    </label>
                    <div class="stmd-render-hint">${t('renderer.settings.reuseUnchangedHint')}</div>
                </section>

                <section class="stmd-render-box stmd-render-box-warn">
                    <div class="stmd-render-box-title">${t('renderer.settings.groupCompat')}</div>
                    <label class="checkbox_label">
                        <input type="checkbox" id="stmd_render_allow_same_origin" ${s.allowSameOrigin ? 'checked' : ''}>
                        <span>${t('renderer.settings.allowSameOrigin')}</span>
                    </label>
                    <div class="stmd-render-hint">${t('renderer.settings.allowSameOriginHint')}</div>
                </section>

                <div class="stmd-render-actions">
                    <button type="button" class="menu_button" id="stmd_render_rescan">${t('renderer.settings.rescan')}</button>
                    <button type="button" class="menu_button" id="stmd_render_takeover">${t('renderer.settings.takeover')}</button>
                    <button type="button" class="menu_button" id="stmd_render_destroy">${t('renderer.settings.detachAll')}</button>
                </div>
            </div>
        `;
    },

    bindSettingsEvents() {

        if (this._settingsBound) return;

        this._settingsBound = true;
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
            .on('change.stmdRender', '#stmd_render_wide', e => {
                this.saveSettings({ wideDetect: e.currentTarget.checked });
                if (readSettings().enabled) { this.destroy(); this.init(); }
            })
            .on('change.stmdRender', '#stmd_render_reconcile', e => {
                this.saveSettings({ reuseUnchanged: e.currentTarget.checked });
            })
            .on('change.stmdRender', '#stmd_render_allow_same_origin', async e => {
                const on = e.currentTarget.checked;
                if (on && !(await askConfirm(t('renderer.confirm.sameOrigin')))) {
                    e.currentTarget.checked = false;
                    return;
                }
                this.saveSettings({ allowSameOrigin: on });
                if (readSettings().enabled) { this.destroy(); this.init(); }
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

/** 确认框：优先用酒馆自带弹窗，拿不到再退回系统 confirm */
async function askConfirm(text) {
    // 自动化测试用钩子：必须显式打开 __stmdTestMode 才生效（正式使用不会存在）
    if (window.__stmdTestMode === true && typeof window.__stmdTestConfirm === 'function') {
        const answer = await window.__stmdTestConfirm(text);
        window.__stmdLastPrompt = text;
        return answer;
    }
    try {
        const ctx = window.SillyTavern?.getContext?.();
        if (ctx?.callPopup) {
            window.__stmdLastPrompt = text;
            const r = await ctx.callPopup(text, 'confirm', '', { okButton: t('renderer.confirm.ok'), cancelButton: t('renderer.confirm.cancel') });
            return !(r === false || r === null || r === undefined || r === '' || r === 0);
        }
    } catch (e) { /* 落到 confirm */ }
    window.__stmdLastPrompt = text;
    return window.confirm(text);
}
