/**
 * 显示优化 · 聊天图片离屏卸载（实验）
 *
 * iOS Safari 的图片内存压力：消息里的 `<img>` 即使滚出屏幕，已经解码的位图通常还留在内存里；
 * content-visibility 只跳过布局/绘制，不会取消已经加载的图片，也不能释放解码后的位图。
 *
 * 做法（参考 IntersectionObserver 的常见用法 + Flutter WebKit 的释放方式）：
 *   - 只处理当前聊天的消息图片（正文、思考区、媒体附件），不碰头像、背景、图标；
 *   - 图片滚出当前可视区域 → 把原始 src/srcset 存进 WeakMap，清掉 src 换成 1x1 占位图，
 *     并用卸载前的显示宽高占住位置，避免滚动条跳动；
 *   - 滚回来 → 恢复原始 src/srcset；
 *   - 关掉开关 → 断开观察器，立即恢复所有图片的原始属性。
 *
 * 不改聊天记录/消息顺序/图片文件；不清缓存，不删除任何东西。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const DEFAULTS = { chatImageUnload: false };
const STYLE_ID = 'stmd-chat-image-unload-style';
const PARKED_CLASS = 'stmd-chat-image-parked';
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const IMG_SELECTOR = '#chat > .mes .mes_text img, #chat > .mes .mes_reasoning img, #chat > .mes .mes_img';
const APPLY_DELAY_MS = 120;
const STYLE_TEXT = `
#chat > .mes img.${PARKED_CLASS} {
    background-color: color-mix(in srgb, currentColor 6%, transparent);
    background-position: center;
    background-repeat: no-repeat;
}
`;

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 聊天图片离屏设置保存失败', error);
    }
}

function supportsObserver() {
    return typeof globalThis.IntersectionObserver === 'function';
}

export const ChatImages = {
    name: 'chat_image_unload',

    /** @type {IntersectionObserver | null} */
    _observer: null,
    _observerRoot: null,
    _mutation: null,
    _bind: false,
    _timer: 0,
    _states: new WeakMap(),
    _observed: new Set(),

    init() {
        this.bind();
        this.apply();
        globalThis.__stmdChatImages = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().chatImageUnload);
    },

    setEnabled(enabled) {
        getDisplaySettings().chatImageUnload = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    bind() {
        if (this._bind) return;
        this._bind = true;
        try {
            const ctx = globalThis.SillyTavern?.getContext?.();
            if (!ctx?.eventSource?.on) return;
            const types = ctx.eventTypes || {};
            // 功能关着时这些事件不做任何事（不扫描 DOM、不建观察器）。
            const schedule = () => { if (this.isEnabled()) this.schedule(); };
            // 聊天换页、加载更多、消息插入/更新/删除、生成结束，都会改变图片节点。
            for (const key of [
                'CHAT_CHANGED', 'CHAT_LOADED', 'MORE_MESSAGES_LOADED',
                'MESSAGE_RECEIVED', 'MESSAGE_UPDATED', 'MESSAGE_EDITED', 'MESSAGE_DELETED',
                'MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED', 'GENERATION_ENDED',
                'USER_MESSAGE_RENDERED', 'CHARACTER_MESSAGE_RENDERED',
            ]) {
                const event = types[key];
                if (event) ctx.eventSource.on(event, schedule);
            }
        } catch (error) {
            debug('[显示优化] 聊天图片卸载事件绑定失败', error);
        }
    },

    schedule() {
        if (this._timer) return;
        this._timer = setTimeout(() => {
            this._timer = 0;
            this.apply();
        }, APPLY_DELAY_MS);
    },

    apply() {
        const chat = document.getElementById('chat');
        if (!chat || !this.isEnabled() || !supportsObserver()) {
            this.stop();
            return;
        }

        this.ensureStyle();
        this.ensureObserver(chat);
        this.bindMutation(chat);

        const images = [...chat.querySelectorAll(IMG_SELECTOR)];
        const current = new Set(images);
        for (const img of [...this._observed]) {
            if (current.has(img) && img.isConnected) continue;
            try { this._observer?.unobserve(img); } catch { /* ignore */ }
            this._observed.delete(img);
        }

        for (const img of images) {
            const state = this.state(img);
            const src = img.getAttribute('src');

            // 酒馆在图片停放期间换了 src（切 swipe / 更新消息）：认新的图片地址。
            if (state.parked && src !== PLACEHOLDER) {
                state.parked = false;
                state.origSrc = src;
                state.origSrcset = img.getAttribute('srcset');
                state.naturalWidth = 0;
                state.naturalHeight = 0;
                img.classList.remove(PARKED_CLASS);
            } else if (!state.parked && src && src !== PLACEHOLDER) {
                state.origSrc = src;
                state.origSrcset = img.getAttribute('srcset');
            }

            this._observer.observe(img);
            this._observed.add(img);

            // 不等 IntersectionObserver 回调：开启的瞬间就把窗口外的图卸掉。
            if (this.inViewport(img)) this.wake(img);
            else this.park(img);
        }
    },

    stop() {
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = 0;
        }
        try { this._observer?.disconnect(); } catch { /* ignore */ }
        this._observer = null;
        this._observerRoot = null;
        this._observed.clear();
        try { this._mutation?.disconnect(); } catch { /* ignore */ }
        this._mutation = null;

        const chat = document.getElementById('chat');
        if (!chat) return;
        for (const img of chat.querySelectorAll('img')) {
            const state = this._states.get(img);
            if (!state) continue;
            if (state.parked) this.wake(img);
            this.restoreAttributes(img, state);
        }
    },

    ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = STYLE_TEXT;
        (document.head || document.documentElement).appendChild(style);
    },

    ensureObserver(chat) {
        if (this._observer && this._observerRoot === chat) return;
        try { this._observer?.disconnect(); } catch { /* ignore */ }
        this._observed.clear();
        this._observerRoot = chat;
        this._observer = new IntersectionObserver((entries) => {
            if (!this.isEnabled()) return;
            for (const entry of entries) {
                const img = entry.target;
                if (!(img instanceof HTMLImageElement) || !img.isConnected) continue;
                if (entry.isIntersecting) this.wake(img);
                else this.park(img);
            }
        }, { root: chat, rootMargin: '0px', threshold: 0 });
    },

    bindMutation(chat) {
        if (this._mutation) return;
        this._mutation = new MutationObserver((records) => {
            if (!this.isEnabled()) return;
            let relevant = false;
            for (const record of records) {
                if (record.type === 'attributes') {
                    const target = record.target;
                    if (target instanceof HTMLImageElement && target.matches(IMG_SELECTOR) && target.getAttribute('src') !== PLACEHOLDER) {
                        relevant = true;
                        break;
                    }
                    continue;
                }
                for (const node of record.addedNodes) {
                    if (!(node instanceof Element)) continue;
                    if (node.matches('img') || node.querySelector('img')) {
                        relevant = true;
                        break;
                    }
                }
                if (relevant) break;
            }
            if (relevant) this.schedule();
        });
        this._mutation.observe(chat, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'srcset'],
        });
    },

    state(img) {
        let state = this._states.get(img);
        if (state) return state;
        state = {
            origSrc: img.getAttribute('src'),
            origSrcset: img.getAttribute('srcset'),
            origStyleWidth: img.style.width,
            origStyleHeight: img.style.height,
            naturalWidth: img.naturalWidth || 0,
            naturalHeight: img.naturalHeight || 0,
            parked: false,
        };
        this._states.set(img, state);
        return state;
    },

    inViewport(img) {
        if (!img.getClientRects().length) return false;
        const rect = img.getBoundingClientRect();
        const height = globalThis.innerHeight || document.documentElement.clientHeight || 0;
        const width = globalThis.innerWidth || document.documentElement.clientWidth || 0;
        return rect.bottom >= 0 && rect.top <= height && rect.right >= 0 && rect.left <= width;
    },

    /** 离屏：保存原地址，换成 1x1 占位；尽量保留原来的占位尺寸。 */
    park(img) {
        const state = this.state(img);
        if (state.parked) return;
        const current = img.getAttribute('src');
        if (!current || current === PLACEHOLDER) {
            state.parked = true;
            img.classList.add(PARKED_CLASS);
            return;
        }
        state.origSrc = current;
        state.origSrcset = img.getAttribute('srcset');
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            state.naturalWidth = img.naturalWidth;
            state.naturalHeight = img.naturalHeight;
        }
        // 用「当前显示尺寸」占位，而不是直接写 naturalWidth/Height：
        // .mes_text img 同时有 max-width:100% 和 max-height，两个上限分别生效时
        // 用自然宽高当属性可能破坏原始比例（实测会让长聊天高度涨 47%）。
        const rect = img.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            img.style.width = `${rect.width}px`;
            img.style.height = `${rect.height}px`;
        }
        img.setAttribute('src', PLACEHOLDER);
        img.removeAttribute('srcset');
        state.parked = true;
        img.classList.add(PARKED_CLASS);
    },

    /** 回到窗口内：恢复原地址；加载期间保留占位宽高，避免页面跳动。 */
    wake(img) {
        const state = this.state(img);
        if (!state.parked) return;
        state.parked = false;
        img.classList.remove(PARKED_CLASS);
        if (state.origSrc === null) img.removeAttribute('src');
        else img.setAttribute('src', state.origSrc);
        if (state.origSrcset !== null) img.setAttribute('srcset', state.origSrcset);
        // 等原图（或缓存图）重新可显示后再交还给主题的原尺寸规则，期间不让布局掉高度。
        const releaseSize = () => {
            if (state.parked) return;
            img.style.width = state.origStyleWidth || '';
            img.style.height = state.origStyleHeight || '';
        };
        img.addEventListener('load', releaseSize, { once: true });
        if (img.complete) releaseSize();
    },

    restoreAttributes(img, state) {
        if (state.origStyleWidth || img.style.width) img.style.width = state.origStyleWidth || '';
        if (state.origStyleHeight || img.style.height) img.style.height = state.origStyleHeight || '';
    },
};
