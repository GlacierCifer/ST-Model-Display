/**
 * 测试用 ESM 解析钩子：把「指向酒馆本体」的 import 换成 test/stubs/tavern.js。
 *
 * 判据只看 specifier：以 `script.js` 结尾，或落在 `scripts/` 下（world-info / power-user /
 * extensions 等）——这些路径在仓库里不存在，只有装进酒馆后才成立。
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';

const STUB = pathToFileURL(path.join(import.meta.dirname, 'stubs', 'tavern.js')).href;

const isTavernImport = (specifier) => {
    if (typeof specifier !== 'string' || !specifier.startsWith('.')) return false;
    const normalized = specifier.split(path.sep).join('/');
    if (normalized.endsWith('/script.js') || normalized === '../../script.js') return true;
    // modules/PhoneContacts.js 这类相对引用（不是 scripts/extensions.js 的完整路径）
    if (normalized.endsWith('/extensions.js')) return true;
    // scripts/world-info.js、scripts/power-user.js、scripts/extensions.js 这类
    return /\/scripts\/[^/]+\.js$/.test(normalized);
};

export async function resolve(specifier, context, nextResolve) {
    if (isTavernImport(specifier)) {
        // 仓库里真的存在的本地文件不走 stub（例如 modules/messages/script.js 是文案 fragment，
        // 不是酒馆入口的 script.js）。只有仓库里不存在的酒馆路径才替换。
        let local = false;
        try {
            local = Boolean(context.parentURL) && existsSync(new URL(specifier, context.parentURL));
        } catch { /* 当酒馆路径处理 */ }
        if (local) return nextResolve(specifier, context);
        return { url: STUB, shortCircuit: true, format: 'module' };
    }
    return nextResolve(specifier, context);
}
