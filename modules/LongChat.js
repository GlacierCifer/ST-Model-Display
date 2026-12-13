/**
 * 显示优化 · 长聊天离屏跳过渲染（纯前端）
 *
 * 参考柏宝箱 longChatRender / Cocktail chat-render-optimizer 的共同思路：
 * 楼层很多时，屏幕外的消息不需要参与布局和绘制。这里只做最小、可回滚的一层：
 *   - 给 #chat 加类，开启 content-visibility: auto；
 *   - 最近 4 楼不跳过，避免生成/滚动时最后一条被隐藏；
 *   - 用 contain-intrinsic-size: auto 400px 保留滚动条高度；
 *   - 检测到柏宝箱同类样式时自动让位，避免两层 content-visibility 打架。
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
const MESSAGE_THRESHOLD = 30;
const KEEP_TAIL = 4;

const STYLE_TEXT = `
#chat.${CHAT_CLASS} > .mes.${ITEM_CLASS} {
    content-visibility: auto;
    contain: layout paint style;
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
            for (const key of [
                'CHAT_CHANGED', 'CHAT_LOADED', 'MORE_MESSAGES_LOADED',
                'MESSAGE_RENDERED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED',
                'GENERATION_STARTED', 'GENERATION_ENDED',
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
        }, 120);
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
