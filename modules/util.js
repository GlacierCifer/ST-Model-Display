// 公共小工具。之前 escapeHtml 在 5 个模块里各写一份，一处修另一处忘，
// 现在统一从这里取；替换词/黑框/正则等模块都按需 import。
export const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

/**
 * 统一调试日志：默认静默，`window.__stmdDebug = true` 或设置里打开「调试日志」后才输出。
 * 以前各模块直接 console.log，控制台里常驻 20 多条，排查真问题时要先翻过它们。
 */
export const debug = (...args) => {
    if (!globalThis.__stmdDebug) return;
    console.log('[小美化集]', ...args);
};