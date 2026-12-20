/**
 * 工具调用的「常驻提示」：不单独占聊天楼层，挂在最终回复的 extra 上，
 * 由 messageFormatter 钩子显示在正文顶部（只影响显示，不改 mes / 存档正文）。
 */
import { escapeHtml } from '../util.js';

let installed = false;

export function installToolHintHook() {
    if (installed) return true;
    let mf = null;
    try {
        mf = globalThis.SillyTavern?.getContext?.()?.messageFormatter;
    } catch { /* ignore */ }
    if (!mf || typeof mf.addHook !== 'function') return false;

    installed = true;
    mf.addHook((mes, ctx) => {
        try {
            if (!ctx || ctx.isReasoning) return mes;
            const chat = globalThis.SillyTavern?.getContext?.()?.chat;
            const note = Array.isArray(chat) ? chat[ctx.messageId]?.extra?.stmdToolHint : '';
            if (!note) return mes;
            return `<div class="stmd-tool-inline-hint">${escapeHtml(String(note))}</div>${mes}`;
        } catch {
            return mes;
        }
    });
    return true;
}

/** 把提示文字挂到最终回复的 extra 上；flag 用于「至少隔 X 楼」的冷却标记。 */
export function attachInlineToolHint(message, hintText, flag) {
    if (!message || typeof message !== 'object') return false;
    if (!message.extra || typeof message.extra !== 'object') message.extra = {};
    message.extra.stmdToolHint = String(hintText || '');
    if (flag) message.extra[flag] = true;
    return true;
}
