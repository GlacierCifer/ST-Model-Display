/**
 * 扫描 JS 源码里的「中文界面文案」遗漏（给 test/run.mjs 的防遗漏测试用）。
 *
 * 不依赖任何解析器：手写一个够用的词法扫描，区分注释、字符串、模板、正则；
 * 出现在 console.* / debug() / debugWarn() / warn() 调用括号里的中文不算 UI，
 * 因为那些是开发者日志。其余字符串 / 模板字面量只要含中文就报出来。
 *
 * 返回 [{ line, kind, text }]；text 是字面量源码的压缩版，方便在断言里看。
 */

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const LOG_NAMES = new Set(['log', 'info', 'warn', 'error', 'debug', 'trace']);
const REGEX_WORDS = new Set([
    'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw',
    'case', 'do', 'else', 'yield', 'await',
]);

/**
 * 模板字符串里常装着 CSS / iframe 内嵌脚本，它们的注释不是界面文案，先去掉再查中文。
 * 只去掉真正的注释形态：块注释 `/* … *\/`，以及整行以 `//` 开头的内容；
 * URL 里的 `https://` 不在行首，不会被误删。
 */
function stripEmbeddedComments(text) {
    return text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

/**
 * @param {string} src
 * @returns {{ line: number, kind: 'string' | 'template', text: string }[]}
 */
export function findChineseLiterals(src) {
    const out = [];
    const len = src.length;
    let i = 0;
    let line = 1;
    /** @type {{ close: string, isLog: boolean, template?: boolean }[]} */
    const stack = [];
    let last = { kind: 'punct', value: '' };

    const ch = (offset = 0) => src[i + offset];
    const inLog = () => stack.some((frame) => frame.isLog);
    const addLine = (count = 1) => { line += count; };
    const consume = (n = 1) => {
        for (let k = 0; k < n; k++) if (src[i + k] === '\n') line++;
        i += n;
    };
    const compress = (text) => text.replace(/\s+/g, ' ').trim();

    /** 在 `(` 前面找调用者，判断这次调用是不是日志。 */
    function isLogCallAt(parenIndex) {
        let j = parenIndex - 1;
        while (j >= 0 && /\s/.test(src[j])) j--;
        let end = j + 1;
        while (j >= 0 && /[A-Za-z0-9_$?.]/.test(src[j])) j--;
        const chain = src.slice(j + 1, end).replace(/\s+/g, '');
        if (!chain) return false;
        const parts = chain.split(/[?.]+/).filter(Boolean);
        const name = parts[parts.length - 1] || '';
        if (parts.length >= 2 && parts[parts.length - 2] === 'console') return LOG_NAMES.has(name);
        return chain === 'debug' || chain === 'debugWarn' || chain === 'warn';
    }

    function readString(quote) {
        const start = i;
        const startLine = line;
        let value = '';
        consume(1);
        while (i < len) {
            const c = ch();
            if (c === '\\') {
                if (ch(1) === '\n') { consume(2); continue; }
                value += ch(1) ?? '';
                consume(2);
                continue;
            }
            if (c === quote) { consume(1); break; }
            if (c === '\n') { consume(1); break; } // 语法错误的字符串不吃掉整份文件
            value += c;
            consume(1);
        }
        if (CJK.test(value) && !inLog()) {
            out.push({ line: startLine, kind: 'string', text: compress(src.slice(start, i)) });
        }
        last = { kind: 'value', value: '' };
    }

    function readTemplate() {
        const start = i;
        const startLine = line;
        let rawHasCjk = false;
        let rawChunk = '';
        const flushRaw = () => {
            if (!rawHasCjk && CJK.test(stripEmbeddedComments(rawChunk))) rawHasCjk = true;
            rawChunk = '';
        };
        consume(1); // `
        while (i < len) {
            const c = ch();
            if (c === '\\') { rawChunk += src.slice(i, i + 2); consume(2); continue; }
            if (c === '`') { consume(1); break; }
            if (c === '$' && ch(1) === '{') {
                flushRaw();
                consume(2);
                stack.push({ close: '}', isLog: false, template: true });
                scanCode(true);
                continue;
            }
            rawChunk += c;
            consume(1);
        }
        flushRaw();
        if (rawHasCjk && !inLog()) {
            out.push({ line: startLine, kind: 'template', text: compress(src.slice(start, i)) });
        }
        last = { kind: 'value', value: '' };
    }

    function skipRegex() {
        consume(1); // /
        let inClass = false;
        while (i < len) {
            const c = ch();
            if (c === '\\') { consume(2); continue; }
            if (c === '\n') break;
            if (c === '[') inClass = true;
            else if (c === ']') inClass = false;
            else if (c === '/' && !inClass) { consume(1); break; }
            consume(1);
        }
        while (i < len && /[a-z]/i.test(ch())) consume(1);
        last = { kind: 'value', value: '' };
    }

    function skipComment() {
        if (ch(1) === '/') {
            while (i < len && ch() !== '\n') consume(1);
            return;
        }
        consume(2);
        while (i < len && !(ch() === '*' && ch(1) === '/')) consume(1);
        if (i < len) consume(2);
    }

    function regexAllowed() {
        if (last.kind === 'punct') return !['', ')', ']'].includes(last.value);
        if (last.kind === 'word') return REGEX_WORDS.has(last.value);
        return false;
    }

    function scanCode(stopAtTemplateBrace) {
        while (i < len) {
            const c = ch();
            if (c === '\n' || c === '\r' || c === '\t' || c === ' ' || c === '\uFEFF') { consume(1); continue; }
            if (c === '/' && (ch(1) === '/' || ch(1) === '*')) { skipComment(); continue; }

            if (c === "'" || c === '"') { readString(c); continue; }
            if (c === '`') { readTemplate(); continue; }

            if (c === '/') {
                if (regexAllowed()) { skipRegex(); continue; }
                consume(1);
                last = { kind: 'punct', value: '/' };
                continue;
            }

            if (/[A-Za-z_$]/.test(c)) {
                let j = i + 1;
                while (j < len && /[A-Za-z0-9_$]/.test(src[j])) j++;
                const word = src.slice(i, j);
                consume(j - i);
                last = { kind: 'word', value: word };
                continue;
            }
            if (/[0-9]/.test(c)) {
                let j = i + 1;
                while (j < len && /[0-9A-Fa-fxXoObBeEn._]/.test(src[j])) j++;
                consume(j - i);
                last = { kind: 'value', value: '' };
                continue;
            }

            if (c === '(') {
                const log = isLogCallAt(i);
                consume(1);
                stack.push({ close: ')', isLog: log });
                last = { kind: 'punct', value: '(' };
                continue;
            }
            if (c === '[') { consume(1); stack.push({ close: ']', isLog: false }); last = { kind: 'punct', value: '[' }; continue; }
            if (c === '{') { consume(1); stack.push({ close: '}', isLog: false, template: false }); last = { kind: 'punct', value: '{' }; continue; }
            if (c === ')' || c === ']' || c === '}') {
                if (stack.length && stack[stack.length - 1].close === c) {
                    const top = stack.pop();
                    if (stopAtTemplateBrace && c === '}' && top.template) {
                        consume(1);
                        return;
                    }
                }
                consume(1);
                last = { kind: 'value', value: '' };
                continue;
            }

            consume(1);
            last = { kind: 'punct', value: c };
        }
    }

    scanCode(false);
    return out;
}
