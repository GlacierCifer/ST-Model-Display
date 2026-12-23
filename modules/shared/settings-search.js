/** 设置搜索的纯文本工具：多个词要同时命中，摘要只高亮命中的词。 */
import { escapeHtml } from '../util.js';

/** 小写、按空白拆词；空查询返回空数组。 */
export function searchTokens(query) {
    return String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
}

/** 每个词都要在文本里出现（不要求顺序 / 连续）。 */
export function matchesSearchTokens(text, tokens) {
    if (!tokens || !tokens.length) return false;
    const haystack = String(text || '').toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}

/** 把命中的词包成 <mark>。先按原文找到区间，再分别转义，避免转义后的 & 打不中。 */
export function highlightSearchText(text, tokens) {
    const value = String(text || '');
    const words = [...new Set((tokens || []).filter(Boolean))].sort((a, b) => b.length - a.length);
    if (!words.length) return escapeHtml(value);
    const sorted = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp(`(${sorted.join('|')})`, 'gi');
    let out = '';
    let last = 0;
    let match;
    while ((match = re.exec(value))) {
        out += escapeHtml(value.slice(last, match.index));
        out += `<mark>${escapeHtml(match[0])}</mark>`;
        last = match.index + match[0].length;
        if (!match[0].length) re.lastIndex += 1;
    }
    return out + escapeHtml(value.slice(last));
}

/** 取第一个命中词附近的一小段摘要（压成单行）；没有命中返回空串。 */
export function buildSearchExcerpt(text, tokens, before = 28, after = 48) {
    const flat = String(text || '').replace(/\s+/g, ' ').trim();
    if (!flat || !tokens || !tokens.length) return '';
    const lower = flat.toLowerCase();
    let first = -1;
    for (const token of tokens) {
        const index = lower.indexOf(token);
        if (index >= 0 && (first < 0 || index < first)) first = index;
    }
    if (first < 0) return '';
    const start = Math.max(0, first - before);
    const end = Math.min(flat.length, first + after);
    const part = flat.slice(start, end);
    return `${start > 0 ? '…' : ''}${highlightSearchText(part, tokens)}${end < flat.length ? '…' : ''}`;
}
