/**
 * 小美化集 · 集中文案表（试点）
 *
 * 这里开始试行「key → 中文 / 英文」的写法：
 *   - 新文案在 MESSAGES 里加一条，中文、英文写在一起；
 *   - 原位置只写 t('模块.用途')，不再直接在 JS 里写中文，也不用往 i18n/en.json 里同步中文原文；
 *   - 带数字/变量的句子用 {name} 占位，调用方传变量，不再新增 PATTERN_RULES 正则。
 *
 * 旧文案仍走 modules/shared/i18n.js（酒馆词典 + DOM 观察器）。等这一批试点稳定后按模块迁过来，
 * 旧的 en.json 里被迁走的条目和对应正则再删掉；两种方式在过渡期可以共存。
 * 其它语言会回退到中文（和现在的行为一致）。
 */

export const MESSAGES = {
    'common.collapse': { zh: '收起', en: 'Collapse' },
    'common.show': { zh: '显示', en: 'Show' },
    'common.refresh': { zh: '刷新', en: 'Refresh' },
    'common.close': { zh: '关闭', en: 'Close' },
    'common.expandAll': { zh: '展开全部', en: 'Expand all' },
    'common.collapseAll': { zh: '收起全部', en: 'Collapse all' },
    'common.copyAll': { zh: '复制全部', en: 'Copy all' },

    'detailsFold.collapse': { zh: '▴ 点击收起 ▴', en: '▴ Click to collapse ▴' },
    'detailsFold.collapseAria': { zh: '收起此折叠框', en: 'Collapse this block' },

    'worldInfo.foldBar': { zh: '已折叠 {count} 项 · {action}', en: 'Collapsed {count} items · {action}' },

    'promptViewer.menuTitle': {
        zh: '查看当前发送的提示词（虚拟请求，不会发给 AI）',
        en: 'View the prompt being sent (dry run; nothing is sent to the AI)',
    },
    'promptViewer.title': { zh: '查看提示词', en: 'View prompt' },
    'promptViewer.subtitle': { zh: '虚拟请求 · 不会发给 AI', en: 'Dry run · nothing is sent to the AI' },
    'promptViewer.closeTitle': { zh: '关闭 (Esc)', en: 'Close (Esc)' },
    'promptViewer.assembling': { zh: '正在组装提示词…', en: 'Assembling prompt…' },
    'promptViewer.footer': {
        zh: 'dry-run：只组装当前提示词，不会调用模型，也不会写入聊天。',
        en: 'Dry run: only assembles the current prompt; it does not call the model or write to chat.',
    },
    'promptViewer.simulating': { zh: '正在模拟…', en: 'Simulating…' },
    'promptViewer.capturing': {
        zh: '正在发送虚拟请求，捕获提示词…（不会调用模型）',
        en: 'Sending a dry-run request and capturing the prompt… (the model is not called)',
    },
    'promptViewer.noCaptured': {
        zh: '没有捕获到提示词。请先打开一个角色聊天后再试。',
        en: 'No prompt was captured. Open a character chat first and try again.',
    },
    'promptViewer.emptyContent': { zh: '（空内容）', en: '(empty content)' },
    'promptViewer.noContext': {
        zh: '拿不到酒馆上下文，无法查看提示词。',
        en: 'Cannot access SillyTavern context; unable to view the prompt.',
    },
    'promptViewer.generating': { zh: '当前正在生成回复', en: 'A reply is currently being generated' },
    'promptViewer.generatingHint': {
        zh: '请等这次生成结束后，再点「刷新」。',
        en: 'Wait for this generation to finish, then click "Refresh".',
    },
    'promptViewer.captureFailed': { zh: '捕获失败', en: 'Capture failed' },
    'promptViewer.noPrompt': { zh: '没有可查看的提示词', en: 'No prompt to view' },
    'promptViewer.needChat': {
        zh: '请先打开一个角色聊天；dry-run 需要当前角色与提示词上下文。',
        en: 'Open a character chat first; dry run needs the current character and prompt context.',
    },
    'promptViewer.captured': {
        zh: '已捕获当前提示词（没有调用模型）。',
        en: 'Captured the current prompt (the model was not called).',
    },
    'promptViewer.noRowsToCopy': { zh: '目前没有可复制的提示词', en: 'There is no prompt to copy' },
    'promptViewer.copiedAll': { zh: '已复制全部提示词', en: 'Copied all prompts' },
    'promptViewer.copyFailed': { zh: '复制失败，请手动选中内容复制', en: 'Copy failed; select the content and copy it manually' },
    'promptViewer.imagePlaceholder': { zh: '[图片]', en: '[Image]' },
    'promptViewer.videoPlaceholder': { zh: '[视频]', en: '[Video]' },
    'promptViewer.toolCalls': { zh: '[工具调用]', en: '[Tool calls]' },
    'promptViewer.messages': { zh: '{count} 条消息', en: '{count} messages' },
    'promptViewer.messagesTokens': { zh: '{count} 条消息 · 约 {tokens} tokens', en: '{count} messages · about {tokens} tokens' },

    'worldInfoToolbar.bookActions': { zh: '书的操作', en: 'Book actions' },
    'worldInfoToolbar.entryActions': { zh: '条目操作', en: 'Entry actions' },
    'worldInfoToolbar.importBook': { zh: '导入世界书', en: 'Import world book' },
    'worldInfoToolbar.export': { zh: '导出', en: 'Export' },
    'worldInfoToolbar.rename': { zh: '重命名', en: 'Rename' },
    'worldInfoToolbar.duplicateBook': { zh: '复制本书', en: 'Duplicate this book' },
    'worldInfoToolbar.deleteBook': { zh: '删除本书', en: 'Delete this book' },
    'worldInfoToolbar.backfill': { zh: '用关键词回填标题', en: 'Backfill titles from keywords' },
    'worldInfoToolbar.applySorting': { zh: '把当前排序写回 Order', en: 'Write the current sorting back to Order' },
    'worldInfoToolbar.refreshList': { zh: '刷新列表', en: 'Refresh list' },
    'worldInfoToolbar.foldDisplay': { zh: '折叠显示…', en: 'Fold display…' },
    'worldInfoToolbar.foldTitle': { zh: '选择要在条目里折叠的字段', en: 'Choose which fields to fold in entries' },
    'worldInfoToolbar.moreBook': { zh: '更多书的操作', en: 'More book actions' },
    'worldInfoToolbar.entryTools': { zh: '条目的工具', en: 'Entry tools' },
    'worldInfoToolbar.tools': { zh: '工具', en: 'Tools' },
};

let warnedMissing = false;

function locale() {
    try {
        return String(globalThis.SillyTavern?.getContext?.()?.getCurrentLocale?.() || '').toLowerCase();
    } catch {
        return '';
    }
}

/** 读当前语言下的一条文案。未知的 key 返回 key 本身，方便在界面上立刻发现（测试也会检查）。 */
export function t(key, vars = {}) {
    const entry = MESSAGES[key];
    if (!entry) {
        if (!warnedMissing && typeof console !== 'undefined') {
            warnedMissing = true;
            console.warn('[stmd messages] missing message key:', key);
        }
        return String(key);
    }
    const text = locale().startsWith('en') ? entry.en : entry.zh;
    return String(text).replace(/\{(\w+)\}/g, (whole, name) => (
        Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : whole
    ));
}
