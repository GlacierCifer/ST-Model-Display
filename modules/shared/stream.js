// 流式切段的纯逻辑：只读节点属性、不碰 DOM API，所以可以直接被 node 单测覆盖。
// Renderer 里只保留「什么时候扫、怎么挂载」，切分/签名/哈希都在这里。

/** 前端卡判定：含 <body>（`<body>` 或 `<body ...>`），或成对的 <html>…</html>。
 *  单独的 </body>、以及 <html>/<head> 字样不算——教程里出现一个标签就被当卡执行，口子太宽。 */
export const FRONTEND_RE = /<body[\s>]|<html[\s>][\s\S]*<\/html\s*>/i;

// 宽松识别（Apple 渲染器的开关，默认关）：兼容其他渲染器会当成前端卡的常见写法。
// 严格模式只认 <body> / 完整 <html>…</html>，避免把教程里出现的 HTML 字样当卡。
const WIDE_FRONTEND_CONTAINS_RE = /<!doctype\s+html\b|<html[\s>]|<script[\s>]|<!--\s*xb-src\s*:/i;
const WIDE_HTML_START_RE = /^\s*(?:<!--[\s\S]*?-->\s*)*<\/?[a-z][a-z0-9:-]*(?:\s|>|\/)/i;
const WIDE_URL_ONLY_RE = /^\s*https?:\/\/\S+\s*$/i;

export function isFrontendText(text, wide = false) {
    const value = String(text || '');
    if (FRONTEND_RE.test(value)) return true;
    if (!wide) return false;
    return WIDE_FRONTEND_CONTAINS_RE.test(value)
        || WIDE_HTML_START_RE.test(value)
        || WIDE_URL_ONLY_RE.test(value);
}

/** 内容哈希：整段 djb2（一张卡通常 2–10KB，成本可忽略）；只取首尾会漏掉中间的改动 */
export function hashOf(text) {
    const t = String(text || '');
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    return t.length + ':' + h;
}

/** 数原始文本里以 ``` 开头的行（围栏） */
export function countFences(raw) {
    const m = String(raw || '').match(/^[ \t]*```/gm);
    return m ? m.length : 0;
}

/**
 * 把容器的子节点切成「文字段 / 前端卡」；最后一个未闭合的块继续当文字显示。
 * 返回的是节点引用（不克隆、不序列化）：写 DOM 由调用方按签名决定重建哪一段。
 */
export function splitMessage(container, closedBlockCount, isFrontend = (text, _el) => isFrontendText(text)) {
    const segs = [];
    let buf = [];
    const flush = () => {
        if (!buf.length) return;
        segs.push({ type: 'text', nodes: buf });
        buf = [];
    };
    let preIndex = 0;
    const nodes = container ? container.childNodes : [];
    for (const node of nodes) {
        const el = node.nodeType === 1 ? node : null;
        const isPre = !!el && el.tagName === 'PRE';
        const thisIndex = isPre ? preIndex++ : -1;
        // 只有「已闭合」的前端块才当卡；还没闭合的那块继续当文字（显示代码）
        const isCard = isPre && isFrontend(el.textContent || '', el) && thisIndex < closedBlockCount;
        if (isCard) {
            flush();
            const codeNode = typeof el.querySelector === 'function' ? el.querySelector('code') : null;
            segs.push({ type: 'card', code: (codeNode || el).textContent || '' });
        } else {
            buf.push(node);
        }
    }
    flush();
    return segs;
}

/** 文字段的轻量签名：节点数 + 总长度 + 首尾各 8 字（流式时只有尾部在长） */
export function textSegSig(nodes) {
    let len = 0;
    for (const node of nodes) len += node.nodeValue != null ? node.nodeValue.length : (node.textContent || '').length;
    const first = nodes.length ? (nodes[0].textContent || '').slice(0, 8) : '';
    const last = nodes.length ? (nodes[nodes.length - 1].textContent || '').slice(-8) : '';
    return `${nodes.length}:${len}:${first}|${last}`;
}
