// 打码规则的纯逻辑：正则构造、替换词/Markdown 转义、黑框字符。
// 不依赖 DOM 与酒馆，因此可被 node 单测直接覆盖；PrivacyMask 里只留「扫哪里、写哪个节点」。

export const BLOCK_CHAR = '█';

export const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 规则字符串 → 全局正则；`/pattern/flags` 写法也支持，非法时退回字面量匹配 */
export function buildRegex(pattern) {
    const raw = String(pattern || '').trim();
    if (!raw) return null;
    try {
        if (raw.startsWith('/') && raw.lastIndexOf('/') > 0) {
            const body = raw.slice(1, raw.lastIndexOf('/'));
            const flags = raw.slice(raw.lastIndexOf('/') + 1) || 'g';
            return new RegExp(body, flags.includes('g') ? flags : `${flags}g`);
        }
        return new RegExp(raw, 'g');
    } catch {
        return new RegExp(escapeRegExp(raw), 'g');
    }
}

/** 黑框：把每个非空白字符换成 █，空格与换行保留（行内断行位置不变） */
export const blockFor = (text) => String(text).replace(/[^\s]/g, BLOCK_CHAR);

/** 替换词用于正文时会被 Markdown 处理（钩子在 markdown 之前），`***` 会变成强调/分隔线，
 *  这里按 Markdown 规则转义成字面量。 */
export const markdownSafeToken = (token) =>
    String(token || '***').replace(/([\\`*_{}\[\]()#+\-.!|>~])/g, '\\$1');

/**
 * 按规则改写一段文本。bars = 黑框模式，否则用规则的替换词/全局 token。
 * 返回 { text, hit }：调用方据此决定要不要动 DOM / 记录原值。
 */
export function applyRules(text, rules, { asBar = false, token = '***' } = {}) {
    let out = text;
    let hit = false;
    for (const rule of rules) {
        rule.regex.lastIndex = 0;
        if (!rule.regex.test(out)) continue;
        rule.regex.lastIndex = 0;
        hit = true;
        out = out.replace(rule.regex, (match) => (asBar ? blockFor(match) : (rule.replacement || token)));
    }
    return { text: out, hit };
}
