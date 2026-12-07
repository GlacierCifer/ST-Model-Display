// 公共小工具。之前 escapeHtml 在 5 个模块里各写一份，一处修另一处忘，
// 现在统一从这里取；替换词/黑框/正则等模块都按需 import。
export const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
