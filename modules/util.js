// 公共小工具。之前 escapeHtml 在 5 个模块里各写一份，一处修另一处忘，
// 现在统一从这里取；替换词/黑框/正则等模块都按需 import。
export const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

// 自定义 SVG（滚动条素材、模型图标）是用户可编辑的 HTML sink：解析后只保留几何/渐变白名单标签，
// 删除 on*、style、外链 href、javascript: 与外部 url()。返回 '' 表示不是合法 SVG，调用方渲染空。
const SVG_TAGS = new Set([
    'svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon',
    'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'mask', 'pattern', 'marker',
    'use', 'symbol', 'title', 'desc', 'text', 'tspan',
    'filter', 'fegaussianblur', 'feoffset', 'femerge', 'femergenode', 'fecomponenttransfer',
    'fefuncr', 'fefuncg', 'fefuncb', 'fefunca', 'fecomposite', 'feflood', 'fecolormatrix',
    'feblend', 'femorphology', 'fedropshadow', 'fetile', 'feturbulence', 'fedisplacementmap',
]);

export function sanitizeSvgMarkup(raw) {
    if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return '';
    const text = String(raw ?? '').trim();
    if (!text) return '';
    let doc;
    try { doc = new DOMParser().parseFromString(text, 'image/svg+xml'); } catch { return ''; }
    const root = doc?.documentElement;
    if (!root || doc.getElementsByTagName('parsererror').length) return '';
    if (String(root.localName || '').toLowerCase() !== 'svg') return '';

    const cleanAttrs = (el) => {
        for (const attr of [...el.attributes]) {
            const name = attr.name.toLowerCase();
            const value = String(attr.value);
            const lower = value.trim().toLowerCase();
            const isHref = name === 'href' || name === 'xlink:href';
            if (name.startsWith('on') || name === 'style' || name === 'srcdoc' || name === 'src' || name === 'action' || name === 'formaction') {
                el.removeAttribute(attr.name);
            } else if (isHref && !value.trim().startsWith('#')) {
                el.removeAttribute(attr.name);
            } else if (/javascript\s*:|vbscript\s*:|data\s*:\s*text\/html/i.test(value)) {
                el.removeAttribute(attr.name);
            } else if (/url\s*\(/i.test(value) && /url\s*\(\s*['"]?(?!#)/i.test(value)) {
                el.removeAttribute(attr.name);
            }
        }
    };
    const walk = (el) => {
        cleanAttrs(el);
        for (const child of [...el.children]) {
            if (!SVG_TAGS.has(String(child.localName || '').toLowerCase())) {
                child.remove();
                continue;
            }
            walk(child);
        }
    };
    walk(root);
    try { return new XMLSerializer().serializeToString(root); } catch { return ''; }
}

/**
 * 统一调试日志：默认静默，`window.__stmdDebug = true` 或设置里打开「调试日志」后才输出。
 * 以前各模块直接 console.log，控制台里常驻 20 多条，排查真问题时要先翻过它们。
 */
export const debug = (...args) => {
    if (!globalThis.__stmdDebug) return;
    console.log('[小美化集]', ...args);
};
