/**
 * 小美化集 · 英文 i18n 的显示层小帮手。
 *
 * 翻译运行时、词条装载都用酒馆自己的：
 *   - manifest.json 的 i18n 映射 → 酒馆 addExtensionLocale() 自动 fetch + addLocaleData()；
 *   - getContext().translate(中文原文) → 当前 locale 的译文（没有就原样返回）。
 * 我们只负责把「自己设置面板里」的文本节点 / title / placeholder / aria-label 过一遍翻译；
 * 不扫聊天、角色名、世界书名等用户数据（它们不在词典里，自然原样）。
 *
 * 中文原文就是词典的 key；i18n/en.json 是英文译文。
 * 关掉 / 非英文 locale：translate() 原样返回中文，等于没装。
 */

const ATTRS = ['title', 'placeholder', 'aria-label'];
const SKIP_TAGS = 'script, style, noscript, textarea, code, pre, [contenteditable="true"]';

let observer = null;
let translateFn = null;
let translateMap = new Map();

function getTranslate() {
    if (translateFn) return translateFn;
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (typeof ctx?.translate === 'function') translateFn = ctx.translate;
    } catch { /* test / early boot */ }
    return translateFn;
}

/** 对一段文本查一次 ST 的词典；保留原文前后空白。 */
export function translateText(raw) {
    const value = String(raw ?? '');
    if (!value.trim()) return value;
    let key = value.trim();
    if (!translateMap.has(key)) {
        // 多行 HTML 模板里的文本节点带换行/缩进；词典 key 是空白压成一个空格后的样子。
        const normalized = key.replace(/\s+/g, ' ');
        if (normalized !== key) {
            const trTry = getTranslate();
            if (trTry) {
                let outTry = normalized;
                try { outTry = trTry(normalized) || normalized; } catch { outTry = normalized; }
                if (outTry !== normalized) {
                    translateMap.set(normalized, outTry);
                    return outTry;
                }
            }
        }
    }
    if (translateMap.has(key)) {
        const cached = translateMap.get(key);
        if (cached === key) return value;
        const at = value.indexOf(key);
        return value.slice(0, at) + cached + value.slice(at + key.length);
    }
    const tr = getTranslate();
    if (!tr) return value;
    let out = key;
    try { out = tr(key) || key; } catch { out = key; }
    translateMap.set(key, out);
    if (out === key) return value;
    const at = value.indexOf(key);
    return value.slice(0, at) + out + value.slice(at + key.length);
}

function skipNode(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el?.closest?.(SKIP_TAGS));
}

function localizeNode(node) {
    if (!node || node.nodeType !== 3 || skipNode(node)) return;
    const next = translateText(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
}

function localizeAttr(el, name) {
    if (!el?.getAttribute || !ATTRS.includes(name)) return;
    const old = el.getAttribute(name);
    if (!old) return;
    const next = translateText(old);
    if (next !== old) el.setAttribute(name, next);
}

/** 把一个节点/子树里我们自己的文案翻掉。 */
export function translateDom(root) {
    if (!root) return;
    if (root.nodeType === 3) { localizeNode(root); return; }
    if (root.nodeType !== 1) return;

    if (root.matches?.('[title], [placeholder], [aria-label]')) {
        for (const name of ATTRS) localizeAttr(root, name);
    }
    for (const el of root.querySelectorAll?.('[title], [placeholder], [aria-label]') || []) {
        for (const name of ATTRS) localizeAttr(el, name);
    }

    if (typeof document === 'undefined' || !document.createTreeWalker) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) localizeNode(node);
}

/**
 * 面板外壳挂到 #extensions_settings 后调用（script.js 的初始化早期）。
 * 面板内容稍后由 requestIdleCallback 建出来，所以用一个只盯这个小容器的观察器把新文案翻掉。
 */
export function setupI18nDom() {
    if (observer || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const attach = () => {
        const root = document.getElementById('misc_beautify_settings');
        if (!root) { setTimeout(attach, 200); return; }
        translateDom(root);
        observer = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type === 'characterData') localizeNode(m.target);
                else if (m.type === 'attributes') localizeAttr(m.target, m.attributeName);
                else {
                    for (const added of m.addedNodes) {
                        if (added.nodeType === 3) localizeNode(added);
                        else if (added.nodeType === 1) translateDom(added);
                    }
                }
            }
        });
        observer.observe(root, {
            subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ATTRS,
        });
    };
    attach();
}

/** 测试用：清掉缓存/观察器。 */
export function resetI18nForTests() {
    try { observer?.disconnect(); } catch { /* ignore */ }
    observer = null;
    translateFn = null;
    translateMap = new Map();
}
