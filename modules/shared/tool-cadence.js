/**
 * 「最多 X 楼允许一次」的纯逻辑（不碰 DOM）。
 *
 * “楼”取当前聊天的消息下标：上一次工具调用留在聊天里的标记（已经改写的提示消息，
 * 或还在的同名 tool_invocations）所在位置，与即将生成的下一楼（chat.length）比较，
 * 差 >= cooldownFloors 才放行。
 *
 * 0 / 非法值 = 不限制。有标记只是“最早可以再调用”的门槛，不要求到点就调用；
 * 模型仍然按剧情自己决定要不要看。
 * @param {any} chat
 * @param {{ toolName?: string, hintFlag?: string, cooldownFloors?: number }} [options]
 */
export function isCooldownSatisfied(chat, { toolName, hintFlag, cooldownFloors = 0 } = {}) {
    const limit = Math.floor(Number(cooldownFloors) || 0);
    if (!Number.isFinite(limit) || limit <= 0) return true;
    if (!Array.isArray(chat) || chat.length === 0) return true;

    for (let i = chat.length - 1; i >= 0; i--) {
        const extra = chat[i]?.extra;
        if (!extra) continue;

        // 已完成并压成提示的那次（1.18.6 起）：tool_invocations 已删，只留标记字段。
        if (hintFlag && extra[hintFlag] === true) {
            return chat.length - i >= limit;
        }

        // 仍在工具结果回传中（或 1.18.5 及更早留下的记录）：看同名工具调用。
        const invocations = extra.tool_invocations;
        if (Array.isArray(invocations) && invocations.some(invocation => invocation?.name === toolName)) {
            return chat.length - i >= limit;
        }
    }

    return true;
}
