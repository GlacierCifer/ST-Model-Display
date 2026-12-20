/**
 * 工具调用的「常驻提示」：不单独占聊天楼层，也不塞进回复正文，
 * 而是插在最终回复那条消息的上面（两楼中间），只显示一行小字。
 *
 * 提示文字存在最终回复的 extra.stmdToolHint 里；由这里的 DOM 装饰器渲染。
 */
const HINT_CLASS = 'stmd-tool-between-hint';

let observer = null;
let scheduled = false;

/** 给所有带 extra.stmdToolHint 的回复，在它上面放一行提示；没有的就清掉。 */
export function decorateToolHints() {
    try {
        const chat = globalThis.SillyTavern?.getContext?.()?.chat;
        const container = document.getElementById('chat');
        if (!Array.isArray(chat) || !container) return;

        const existing = new Map();
        container.querySelectorAll(`.${HINT_CLASS}`).forEach((el) => {
            const key = el.getAttribute('data-stmd-hint-for');
            if (key !== null) existing.set(key, el);
        });

        const seen = new Set();
        container.querySelectorAll('.mes[mesid]').forEach((mesEl) => {
            const id = String(mesEl.getAttribute('mesid'));
            const note = chat[Number(id)]?.extra?.stmdToolHint;
            if (!note) return;
            seen.add(id);
            const text = String(note);
            let el = existing.get(id);
            if (!el) {
                el = document.createElement('div');
                el.className = HINT_CLASS;
                el.setAttribute('data-stmd-hint-for', id);
                el.setAttribute('role', 'note');
            }
            if (el.textContent !== text) el.textContent = text;
            if (mesEl.previousElementSibling !== el) mesEl.parentNode?.insertBefore(el, mesEl);
        });

        for (const [id, el] of existing) {
            if (!seen.has(id)) el.remove();
        }
    } catch { /* 渲染失败不能影响聊天 */ }
}

function scheduleDecorate() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
        scheduled = false;
        decorateToolHints();
    }, 60);
}

/** 装一次：聊天区增删消息（刷新、加载更早消息、发新消息）时刷新提示位置。 */
export function installToolHintDecoration() {
    const container = document.getElementById('chat');
    if (!container) return;
    if (!observer) {
        observer = new MutationObserver(scheduleDecorate);
        observer.observe(container, { childList: true });
    }
    decorateToolHints();
}

/** 把提示文字挂到最终回复的 extra 上；flag 用于「至少隔 X 楼」的冷却标记。 */
export function attachInlineToolHint(message, hintText, flag) {
    if (!message || typeof message !== 'object') return false;
    if (!message.extra || typeof message.extra !== 'object') message.extra = {};
    message.extra.stmdToolHint = String(hintText || '');
    if (flag) message.extra[flag] = true;
    return true;
}
