/**
 * 显示优化 · 长聊天离屏跳过渲染（纯前端，实验）
 *
 * 参考柏宝箱 longChatRender 的核心思路，但刻意做小、做稳：
 *   - 只加 content-visibility: auto + contain-intrinsic-size，不加 contain；
 *   - 只在聊天稳定后（切聊天/加载更多/生成结束 + 500ms）应用一次，
 *     不在 MESSAGE_RENDERED 里逐条改类，避免进入聊天时反复布局；
 *   - 最近 8 楼保持正常，避免滚动/生成时最后几楼被跳过；
 *   - 检测到柏宝箱同类样式时自动让位。
 *
 * 不改消息内容、顺序或酒馆数据；关掉开关立即移除全部类。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const DEFAULTS = { chatLongRender: true };
const STYLE_ID = 'stmd-long-chat-style';
const CHAT_CLASS = 'stmd-long-chat';
const ITEM_CLASS = 'stmd-long-chat-item';
const MESSAGE_THRESHOLD = 60;
const KEEP_TAIL = 8;
const APPLY_DELAY_MS = 500;

const STYLE_TEXT = `
#chat.${CHAT_CLASS} > .mes.${ITEM_CLASS} {
    content-visibility: auto;
    contain-intrinsic-size: auto 400px;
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
        debug('[显示优化] 长聊天设置保存失败', error);
    }
}

function supportsContentVisibility() {
    try {
        return Boolean(globalThis.CSS?.supports?.('content-visibility', 'auto'));
    } catch {
        return false;
    }
}

/** 柏宝箱的 longChatRender 已经装过时让位，避免同一批消息被两层策略接管。 */
function hasBaibaoLongChat() {
    return Boolean(document.getElementById('bai_bai_toolkit_long_chat_dom_render_style'));
}

function isGenerating() {
    const stop = document.getElementById('mes_stop');
    if (!stop) return false;
    const style = getComputedStyle(stop);
    return style.display !== 'none' && style.visibility !== 'hidden';
}

export const LongChat = {
    name: 'long_chat_render',

    _timer: 0,
    _bound: false,

    init() {
        this.apply();
        this.bind();
        globalThis.__stmdLongChat = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().chatLongRender);
    },

    setEnabled(enabled) {
        getDisplaySettings().chatLongRender = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    bind() {
        if (this._bound) return;
        this._bound = true;
        try {
            const ctx = globalThis.SillyTavern?.getContext?.();
            if (!ctx?.eventSource?.on) return;
            const types = ctx.eventTypes || {};
            const schedule = () => this.schedule();
            // 只在“聊天结构变了/生成结束”时重算，绝不在每条 MESSAGE_RENDERED 里重算
            for (const key of [
                'CHAT_CHANGED', 'CHAT_LOADED', 'MORE_MESSAGES_LOADED', 'GENERATION_ENDED',
            ]) {
                const event = types[key];
                if (event) ctx.eventSource.on(event, schedule);
            }
        } catch (error) {
            debug('[显示优化] 长聊天事件绑定失败', error);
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
        if (!chat) {
            this.clear();
            return;
        }
        const enabled = this.isEnabled() && supportsContentVisibility() && !hasBaibaoLongChat();
        if (!enabled) {
            this.clear();
            return;
        }
        if (isGenerating()) {
            // 生成中不重排消息；等 GENERATION_ENDED 再排一次
            return;
        }

        const messages = [...chat.querySelectorAll(':scope > .mes')];
        if (messages.length < MESSAGE_THRESHOLD) {
            this.clear();
            return;
        }

        this.ensureStyle();
        chat.classList.add(CHAT_CLASS);
        messages.forEach((message, index) => {
            message.classList.toggle(ITEM_CLASS, index < messages.length - KEEP_TAIL);
        });
    },

    clear() {
        const chat = document.getElementById('chat');
        chat?.classList.remove(CHAT_CLASS);
        document.querySelectorAll(`.${ITEM_CLASS}`).forEach((element) => element.classList.remove(ITEM_CLASS));
    },

    ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = STYLE_TEXT;
        (document.head || document.documentElement).appendChild(style);
    },
};


