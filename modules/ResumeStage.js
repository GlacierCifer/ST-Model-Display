/**
 * 后台生成恢复 · 输入框上方阶段状态条（只给 ResumeGen 用，不注册独立 feature；
 * 显示与否由恢复面板内的“在输入框上方显示生成阶段”子开关控制，关掉不影响恢复本身）。
 *
 * 为什么需要：超大聊天组装提示词可能耗时 1–2 分钟，酒馆的“生成中”在请求真正发到后端前就出现；
 * 这里只负责把「当前阶段」显示在输入框玻璃卡片顶部（#send_form 内、#nonQRFormItems 之前），
 * 让用户看见进度与是否已被代理接管。状态行与输入区共用一张卡片，避免手机端多包一层圆角框。
 * 条内只显示阶段文字 + 很小的已用时计时，不放任何“切后台/保持前台”提示语。
 *
 * 生命周期：
 *   assembling → sending → generating（代理已接管）
 *             ↘ direct（safe-retry / 后端不存在等原生直连，必须与“已接管”区分）
 *             ↘ reconnecting（网络失败/代理非安全错误，等待恢复）
 *   generating → resuming（断流后续流）
 *   reconnecting → recovering（酒馆外层已结束，但服务端捕获的结果还在取回）
 *   ended / stopped 短暂显示后自动隐藏；新生成开始时重置计时。
 */
import { t } from './shared/messages.js';

export const STAGE_ID = 'stmd_gen_stage';
export const STAGE_TERMINAL_HIDE_MS = 1800;
export const STAGE_ACTIVE_CLASS = 'stmd-gen-stage-active';
/** 「在输入框上方显示生成阶段」子开关：只有明确写 '0' 才关闭，默认开启。 */
export const STAGE_ENABLED_KEY = 'stmd.gen.stage.enabled';
export const STAGE_PHASES = Object.freeze([
    'assembling', 'sending', 'generating', 'direct', 'resuming', 'reconnecting', 'recovering', 'ended', 'stopped',
]);

const TERMINAL = new Set(['ended', 'stopped']);
const TONES = {
    assembling: 'info',
    sending: 'info',
    generating: 'ok',
    resuming: 'ok',
    direct: 'warn',
    reconnecting: 'warn',
    recovering: 'info',
    ended: 'muted',
    stopped: 'muted',
};
const TICK_MS = 1000;
const NAME_LIMIT = 40;

let stageEl = null;
let textEl = null;
let timeEl = null;
let tickTimer = 0;
let hideTimer = 0;
let gate = null;
let domReadyHooked = false;
let domRetryTimer = 0;
let domRetryCount = 0;
const displayListeners = new Set();

const state = {
    phase: '',
    visible: false,
    startedAt: 0,
    text: '',
    elapsed: '',
    tone: 'info',
};

/** 由 ResumeGen 注入「功能仍启用且包装器仍挂着」的判断；关闭/卸载后下一拍自动隐藏。 */
export function setStageGate(fn) {
    gate = typeof fn === 'function' ? fn : null;
}

/** 当前是否显示输入框上方的阶段条。读取失败（隐私模式）默认开启；只有明确 '0' 才关闭。 */
export function stageDisplayEnabled() {
    try {
        return localStorage.getItem(STAGE_ENABLED_KEY) !== '0';
    } catch {
        return true;
    }
}

/**
 * 保存“显示生成阶段”偏好。只影响阶段条显示与捕获确认轮询的显示时机，
 * 不影响后台生成恢复本身（代理捕获/续流/写回照常）。
 * 关闭时立即收起当前阶段条并停表；重新开启后下一次阶段事件正常显示。
 */
export function setStageDisplayEnabled(on) {
    const next = Boolean(on);
    try { localStorage.setItem(STAGE_ENABLED_KEY, next ? '1' : '0'); } catch { /* 隐私模式：至少本次调用立即生效 */ }
    if (!next) hideStage();
    for (const fn of [...displayListeners]) {
        try { fn(next); } catch { /* ignore */ }
    }
    return next;
}

/** ResumeGen 用来在关闭显示时立刻停掉捕获确认轮询；返回取消注册函数。 */
export function onStageDisplayChange(fn) {
    if (typeof fn !== 'function') return () => {};
    displayListeners.add(fn);
    return () => { displayListeners.delete(fn); };
}

/** 秒表文本：mm:ss。 */
export function formatElapsed(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function cleanName(value) {
    return String(value ?? '')
        .replace(/\{\{\s*char\s*\}\}/gi, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, NAME_LIMIT);
}

/**
 * 当前角色/说话人名字：优先 ctx.name2（群聊生成时酒馆会把它设为当前说话人），
 * 再试 substituteParams('{{char}}')，再退回角色卡名字，最后用本地化的兜底名（中文“角色”）。
 */
export function resolveCharacterName() {
    let ctx = null;
    try { ctx = globalThis.SillyTavern?.getContext?.(); } catch { ctx = null; }
    const direct = cleanName(ctx?.name2);
    if (direct) return direct;
    try {
        if (typeof ctx?.substituteParams === 'function') {
            const resolved = cleanName(ctx.substituteParams('{{char}}'));
            if (resolved) return resolved;
        }
    } catch { /* ignore */ }
    try {
        const character = Array.isArray(ctx?.characters) && Number.isInteger(ctx?.characterId)
            ? ctx.characters[ctx.characterId]
            : null;
        const named = cleanName(character?.name);
        if (named) return named;
    } catch { /* ignore */ }
    try {
        const fallback = cleanName(t('resumeGen.stage.fallbackName'));
        if (fallback) return fallback;
    } catch { /* ignore */ }
    return '';
}

function phaseText(phase, options = {}) {
    switch (phase) {
        case 'assembling':
            return t('resumeGen.stage.assembling');
        case 'sending':
            return t('resumeGen.stage.sending');
        case 'generating': {
            const name = cleanName(options.name) || resolveCharacterName();
            return t('resumeGen.stage.generating', { name });
        }
        case 'direct':
            return t('resumeGen.stage.direct');
        case 'resuming':
            return t('resumeGen.stage.resuming');
        case 'reconnecting':
            return t('resumeGen.stage.reconnecting');
        case 'recovering':
            return t('resumeGen.stage.recovering');
        case 'ended':
            return t('resumeGen.stage.ended');
        case 'stopped':
            return t('resumeGen.stage.stopped');
        default:
            return '';
    }
}

function getDocument() {
    try {
        const doc = globalThis.document;
        if (!doc || typeof doc.getElementById !== 'function' || typeof doc.createElement !== 'function') return null;
        return doc;
    } catch {
        return null;
    }
}

function isInside(node, ancestor) {
    let current = node;
    for (let depth = 0; current && depth < 30; depth += 1) {
        if (current === ancestor) return true;
        current = current.parentNode || null;
    }
    return false;
}

function hookDomReady(doc) {
    if (domReadyHooked) return;
    if (doc.readyState !== 'loading' || typeof doc.addEventListener !== 'function') return;
    domReadyHooked = true;
    try {
        doc.addEventListener('DOMContentLoaded', () => {
            domReadyHooked = false;
            if (state.visible) {
                ensureElement();
                applyDom();
            }
        }, { once: true });
    } catch {
        domReadyHooked = false;
    }
}

function clearDomRetry() {
    if (domRetryTimer) {
        try { clearTimeout(domRetryTimer); } catch { /* ignore */ }
        domRetryTimer = 0;
    }
    domRetryCount = 0;
}

/** 输入框结构还没渲染出来时，短间隔有限次重试（不退回 #form_sheld，也不无限轮询）。 */
function scheduleDomRetry(doc) {
    if (!state.visible || domRetryTimer || typeof setTimeout !== 'function') return;
    if (domRetryCount >= 20) return;
    domRetryCount += 1;
    domRetryTimer = setTimeout(() => {
        domRetryTimer = 0;
        if (!state.visible) {
            domRetryCount = 0;
            return;
        }
        const el = ensureElement();
        if (el && el.parentNode) {
            applyDom();
            return;
        }
        scheduleDomRetry(getDocument() || doc);
    }, 300);
    try { /** @type {any} */ (domRetryTimer).unref?.(); } catch { /* ignore */ }
}

function childByClass(el, cls) {
    try {
        if (typeof el?.querySelector === 'function') {
            const found = el.querySelector(`.${cls}`);
            if (found) return found;
        }
    } catch { /* ignore */ }
    try {
        const children = Array.isArray(el?.children) ? el.children : Array.from(el?.children || []);
        return children.find((child) => String(child?.className || '').includes(cls)) || null;
    } catch {
        return null;
    }
}

function toggleClass(el, cls, on) {
    if (!el) return;
    try {
        if (el.classList && typeof el.classList.toggle === 'function') {
            el.classList.toggle(cls, Boolean(on));
            return;
        }
        const tokens = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
        if (on) tokens.add(cls);
        else tokens.delete(cls);
        el.className = [...tokens].join(' ');
    } catch { /* ignore */ }
}

/**
 * 把状态行放进输入框的玻璃卡片：#send_form 内、#nonQRFormItems 之前（第一个全宽子行）。
 * 若 #send_form/#nonQRFormItems 还没就绪返回 false（等待 DOM 就绪/下一次重试），
 * 绝不退回插到 #form_sheld，避免手机端 iOS玻璃主题多包一层圆角框。
 */
function placeInSendForm(doc, el) {
    let sendForm = null;
    let nonQR = null;
    try {
        sendForm = doc.getElementById('send_form');
        nonQR = doc.getElementById('nonQRFormItems');
        if (!sendForm || !nonQR || !isInside(nonQR, sendForm)) return false;
        const parent = nonQR.parentNode;
        if (!parent || typeof parent.insertBefore !== 'function') return false;
        let inPlace = false;
        try {
            const children = Array.from(parent.children || []);
            const elIndex = children.indexOf(el);
            const nonIndex = children.indexOf(nonQR);
            inPlace = elIndex >= 0 && nonIndex >= 0 && elIndex === nonIndex - 1;
        } catch { inPlace = false; }
        if (!inPlace) parent.insertBefore(el, nonQR);
        return true;
    } catch {
        return false;
    }
}

function createElement(doc) {
    const el = doc.createElement('div');
    el.id = STAGE_ID;
    el.className = 'stmd-gen-stage';
    el.hidden = true;
    if (el.dataset) {
        el.dataset.phase = '';
        el.dataset.tone = 'info';
    }
    try { el.setAttribute?.('role', 'status'); } catch { /* ignore */ }
    try { el.setAttribute?.('aria-live', 'polite'); } catch { /* ignore */ }
    const dot = doc.createElement('span');
    dot.className = 'stmd-gen-stage-dot';
    try { dot.setAttribute?.('aria-hidden', 'true'); } catch { /* ignore */ }
    const text = doc.createElement('span');
    text.className = 'stmd-gen-stage-text';
    const time = doc.createElement('span');
    time.className = 'stmd-gen-stage-time';
    time.hidden = true;
    el.appendChild?.(dot);
    el.appendChild?.(text);
    el.appendChild?.(time);

    const inserted = placeInSendForm(doc, el);
    return { el, text, time, inserted };
}

/**
 * 把状态条放进 #send_form 内（#nonQRFormItems 之前）。
 * DOM 未就绪/节点不存在时安全返回 null，等 DOMContentLoaded 或下一次阶段更新再补插；
 * 若旧版本留在了 #form_sheld 里，这里会把它移到新位置。
 */
function ensureElement() {
    const doc = getDocument();
    if (!doc) return null;
    try {
        const existing = doc.getElementById(STAGE_ID);
        if (existing) {
            stageEl = existing;
            if (!textEl || textEl.parentNode !== existing) {
                textEl = childByClass(existing, 'stmd-gen-stage-text') || textEl;
                timeEl = childByClass(existing, 'stmd-gen-stage-time') || timeEl;
            }
            // 旧位置（#form_sheld 里）：能放就移到 #send_form 的玻璃卡片内；结构还没就绪就稍后重试。
            if (placeInSendForm(doc, existing)) {
                clearDomRetry();
            } else {
                hookDomReady(doc);
                scheduleDomRetry(doc);
            }
            return existing;
        }
        if (!doc.getElementById('send_form') || !doc.getElementById('nonQRFormItems')) {
            hookDomReady(doc);
            scheduleDomRetry(doc);
            return null;
        }
        const created = createElement(doc);
        if (!created.inserted) {
            hookDomReady(doc);
            scheduleDomRetry(doc);
            return null;
        }
        clearDomRetry();
        stageEl = created.el;
        textEl = created.text;
        timeEl = created.time;
        return stageEl;
    } catch {
        return null;
    }
}

function syncActiveClass() {
    const doc = getDocument();
    if (!doc) return;
    try {
        const sendForm = doc.getElementById('send_form');
        if (!sendForm) return;
        // 进入终态（已结束/已停止）就移除 active class，让主题的顶部横线恢复；隐藏/卸载时同样移除。
        const active = state.visible && !TERMINAL.has(state.phase)
            && Boolean(stageEl && sendForm && isInside(stageEl, sendForm));
        toggleClass(sendForm, STAGE_ACTIVE_CLASS, active);
    } catch { /* ignore */ }
}

function applyDom() {
    syncActiveClass();
    const el = stageEl;
    if (!el) return;
    try {
        el.hidden = !state.visible;
        if (el.dataset) {
            el.dataset.phase = state.visible ? state.phase : '';
            el.dataset.tone = state.tone || 'info';
        }
        if (textEl) textEl.textContent = state.visible ? state.text : '';
        if (timeEl) {
            const showTime = state.visible && !TERMINAL.has(state.phase) && Boolean(state.elapsed);
            timeEl.hidden = !showTime;
            timeEl.textContent = showTime ? t('resumeGen.stage.elapsed', { time: state.elapsed }) : '';
        }
    } catch { /* DOM 异常不影响恢复 */ }
}

function updateElapsed() {
    if (!state.visible || TERMINAL.has(state.phase)) return;
    state.elapsed = formatElapsed(Date.now() - state.startedAt);
    if (timeEl) {
        try {
            timeEl.hidden = false;
            timeEl.textContent = t('resumeGen.stage.elapsed', { time: state.elapsed });
        } catch { /* ignore */ }
    }
}

function startTicker() {
    if (tickTimer) return;
    if (typeof setInterval !== 'function') return;
    tickTimer = setInterval(() => {
        try {
            if ((gate && !gate()) || !stageDisplayEnabled()) {
                hideStage();
                return;
            }
            if (!state.visible || TERMINAL.has(state.phase)) return;
            updateElapsed();
        } catch { /* ignore */ }
    }, TICK_MS);
    try { /** @type {any} */ (tickTimer).unref?.(); } catch { /* ignore */ }
}

function stopTicker() {
    if (tickTimer) {
        try { clearInterval(tickTimer); } catch { /* ignore */ }
        tickTimer = 0;
    }
}

function clearHideTimer() {
    if (hideTimer) {
        try { clearTimeout(hideTimer); } catch { /* ignore */ }
        hideTimer = 0;
    }
}

/**
 * 显示一个阶段。
 * - 活跃阶段：assembling 重置计时起点；后续 sending/generating/direct/resuming/reconnecting 沿用同一次生成的起点。
 * - terminal（ended/stopped）：只在当前有条子时显示，短暂后自动隐藏；STOPPED 可覆盖 STOPPED 前到的 ENDED。
 * @param {string} phase
 * @param {{ now?: number, name?: string, hideMs?: number }} [options]
 */
export function showStage(phase, options = {}) {
    try {
        if (!STAGE_PHASES.includes(phase)) return false;
        // 显示开关关闭：不显示也不残留（保持恢复逻辑运行，只是不画阶段条）。
        if (!stageDisplayEnabled()) {
            hideStage();
            return false;
        }
        if (gate && !gate()) {
            hideStage();
            return false;
        }
        const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
        if (TERMINAL.has(phase)) {
            if (!state.visible) return false;
            if (TERMINAL.has(state.phase) && !(phase === 'stopped' && state.phase === 'ended')) return false;
            stopTicker();
            clearHideTimer();
            state.phase = phase;
            state.tone = TONES[phase] || 'muted';
            state.text = phaseText(phase);
            state.elapsed = '';
            state.visible = true;
            ensureElement();
            applyDom();
            if (typeof setTimeout === 'function') {
                const hideMs = Math.max(1, Number(options.hideMs) || STAGE_TERMINAL_HIDE_MS);
                hideTimer = setTimeout(() => {
                    hideTimer = 0;
                    hideStage();
                }, hideMs);
                try { /** @type {any} */ (hideTimer).unref?.(); } catch { /* ignore */ }
            }
            return true;
        }
        clearHideTimer();
        if (phase === 'assembling' || !state.visible || TERMINAL.has(state.phase) || !state.startedAt) {
            state.startedAt = now;
        }
        state.phase = phase;
        state.tone = TONES[phase] || 'info';
        state.text = phaseText(phase, options);
        state.visible = true;
        state.elapsed = formatElapsed(Math.max(0, now - state.startedAt));
        ensureElement();
        applyDom();
        startTicker();
        return true;
    } catch {
        return false;
    }
}

/** 结束阶段：ended（正常结束）或 stopped（用户停止）；只对正在显示的条子生效。 */
export function finishStage(phase) {
    if (phase !== 'ended' && phase !== 'stopped') return false;
    return showStage(phase);
}

/** 隐藏并停表（保留 DOM 节点，下次复用）。 */
export function hideStage() {
    try {
        stopTicker();
        clearHideTimer();
        clearDomRetry();
        state.visible = false;
        state.phase = '';
        state.text = '';
        state.elapsed = '';
        syncActiveClass();
        applyDom();
        return true;
    } catch {
        return false;
    }
}

/** 关闭/卸载恢复功能时调用：隐藏、停表并从 DOM 移除；重新挂载后按需重建。 */
export function unmountStage() {
    try {
        stopTicker();
        clearHideTimer();
        clearDomRetry();
        state.visible = false;
        state.phase = '';
        state.text = '';
        state.elapsed = '';
        state.startedAt = 0;
        domReadyHooked = false;
        syncActiveClass();
        if (stageEl) {
            try {
                if (typeof stageEl.remove === 'function') stageEl.remove();
                else stageEl.parentNode?.removeChild?.(stageEl);
            } catch { /* ignore */ }
        }
        stageEl = null;
        textEl = null;
        timeEl = null;
        return true;
    } catch {
        return false;
    }
}

/** 自测/排障用：当前阶段快照（不返回 DOM 节点本身）。 */
export function getStageState() {
    return {
        phase: state.phase,
        visible: state.visible,
        startedAt: state.startedAt,
        text: state.text,
        elapsed: state.elapsed,
        tone: state.tone,
        hasElement: Boolean(stageEl),
        hidden: stageEl ? Boolean(stageEl.hidden) : true,
    };
}
