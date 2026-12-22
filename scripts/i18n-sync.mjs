#!/usr/bin/env node
/**
 * 轻量翻译同步脚本（只在开发机跑，不参与酒馆运行时）。
 *
 * 用法：
 *   npm run i18n:sync            # 把 zh 新增的 key 同步到其它语言（先填中文占位），并保持 key 顺序
 *   npm run i18n:watch           # 监听 modules/messages/zh/，保存后自动同步
 *   npm run i18n:check           # 检查 key 缺失/多余、占位符不一致、目标语言仍含中文
 *   node scripts/i18n-sync.mjs --init ja   # 新建一个语言目录（全部先复制中文占位）
 *
 * 约定：
 *   - modules/messages/zh/<namespace>.json 是唯一手写源；
 *   - 其它语言按同样的文件名、同样的 key 顺序保存；
 *   - 新增 key 自动写入目标语言（值为中文占位），之后人工把英文改好；
 *   - 已有的人工译文不会被覆盖；如果目标值还是中文占位（旧的中文），中文改动后会跟着更新；
 *   - 新增/删除 key 都按 zh 为准，目标端多出来的 key 会被清理（check 模式只报告不写）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const messagesDir = path.join(root, 'modules', 'messages');
const SOURCE_LOCALE = 'zh';
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const PLACEHOLDER = /(?<!\{)\{(\w+)\}(?!\})/g;

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const watchMode = args.includes('--watch');
const initAt = args.indexOf('--init');
const initLocale = initAt >= 0 ? args[initAt + 1] : '';

function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(`${path.relative(root, file)} 不是合法 JSON：${error.message}`);
    }
}

function writeJson(file, value) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

/** 当前 zh 文件里的 namespace；其它语言必须和它一一对应。 */
function namespaces() {
    return fs.readdirSync(path.join(messagesDir, SOURCE_LOCALE))
        .filter((name) => name.endsWith('.json'))
        .map((name) => name.replace(/\.json$/, ''))
        .sort();
}

function locales() {
    return fs.readdirSync(messagesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== SOURCE_LOCALE)
        .map((entry) => entry.name)
        .sort();
}

function placeholders(text) {
    return [...String(text).matchAll(PLACEHOLDER)].map((m) => m[1]).sort().join(',');
}

function initLocaleDir(locale) {
    if (!/^[a-z][a-z0-9-]*$/i.test(locale)) throw new Error(`语言代码不合法：${locale}`);
    if (locale === SOURCE_LOCALE) throw new Error('源语言就是 zh，不需要 --init');
    const target = path.join(messagesDir, locale);
    if (fs.existsSync(target)) throw new Error(`${locale} 已存在，不覆盖：modules/messages/${locale}/`);
    fs.mkdirSync(target, { recursive: true });
    let count = 0;
    for (const ns of namespaces()) {
        const source = readJson(path.join(messagesDir, SOURCE_LOCALE, ns + '.json'));
        writeJson(path.join(target, ns + '.json'), source);
        count += Object.keys(source).length;
    }
    console.log(`[i18n] 已创建语言目录 modules/messages/${locale}/，复制了 ${namespaces().length} 个模块、${count} 条中文占位。`);
    console.log('[i18n] 记得在 build 时确认新语言已被打包（build.mjs 会扫描该目录），并人工翻译这些条目。');
}

const stats = { added: 0, refreshed: 0, removed: 0, files: 0 };

function syncOneNamespace(ns, targets) {
    const sourceFile = path.join(messagesDir, SOURCE_LOCALE, ns + '.json');
    const source = readJson(sourceFile);
    const sourceKeys = Object.keys(source);
    const sourceSet = new Set(sourceKeys);

    for (const locale of targets) {
        const targetDir = path.join(messagesDir, locale);
        if (!fs.existsSync(targetDir)) continue;
        const targetFile = path.join(targetDir, ns + '.json');
        const existed = fs.existsSync(targetFile);
        const oldTarget = existed ? readJson(targetFile) : {};
        const next = {};
        let changed = !existed;

        for (const key of sourceKeys) {
            const zh = source[key];
            if (!Object.prototype.hasOwnProperty.call(oldTarget, key)) {
                next[key] = zh;
                stats.added += 1;
                changed = true;
                continue;
            }
            let value = oldTarget[key];
            // 目标值仍是中文占位（例如之前自动复制过来的），中文改了要跟着改；人工译文不动。
            if (CJK.test(value) && value !== zh) {
                value = zh;
                stats.refreshed += 1;
                changed = true;
            }
            next[key] = value;
        }
        for (const key of Object.keys(oldTarget)) {
            if (!sourceSet.has(key)) {
                stats.removed += 1;
                changed = true;
            }
        }
        if (!checkOnly && changed) {
            writeJson(targetFile, next);
            stats.files += 1;
        }
    }
    return sourceKeys;
}

/** check 模式：不写文件，报告所有不一致。返回错误条数。 */
function checkTargets(targets) {
    let errors = 0;
    const report = (msg) => {
        errors += 1;
        console.error('[i18n:check] ' + msg);
    };
    const sourceNamespaces = namespaces();
    for (const locale of targets) {
        const targetDir = path.join(messagesDir, locale);
        const targetNamespaces = fs.readdirSync(targetDir).filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, ''));
        for (const ns of sourceNamespaces) {
            if (!targetNamespaces.includes(ns)) {
                report(`${locale}/${ns}.json 缺失`);
                continue;
            }
            const source = readJson(path.join(messagesDir, SOURCE_LOCALE, ns + '.json'));
            const target = readJson(path.join(targetDir, ns + '.json'));
            const sourceKeys = Object.keys(source);
            for (const key of sourceKeys) {
                if (!Object.prototype.hasOwnProperty.call(target, key)) {
                    report(`${locale}/${ns}.json 缺 key：${key}`);
                    continue;
                }
                if (placeholders(source[key]) !== placeholders(target[key])) {
                    report(`${locale}/${ns}.json 占位符不一致：${key}`);
                }
                if (CJK.test(target[key])) {
                    report(`${locale}/${ns}.json 还是中文（待翻译）：${key}`);
                }
            }
            for (const key of Object.keys(target)) {
                if (!Object.prototype.hasOwnProperty.call(source, key)) {
                    report(`${locale}/${ns}.json 多余 key（源语言已删）：${key}`);
                }
            }
        }
        for (const ns of targetNamespaces) {
            if (!sourceNamespaces.includes(ns)) report(`${locale}/${ns}.json 多余文件（源语言无此模块）`);
        }
    }
    if (!errors) console.log(`[i18n:check] 通过：${sourceNamespaces.length} 个模块，${targets.length} 个目标语言。`);
    return errors;
}

function runSync() {
    stats.added = 0;
    stats.refreshed = 0;
    stats.removed = 0;
    stats.files = 0;
    const targets = locales();
    if (!targets.length) {
        console.log('[i18n:sync] 目前只有 zh，没有目标语言。');
        return;
    }
    for (const ns of namespaces()) syncOneNamespace(ns, targets);
    console.log(`[i18n:sync] ${stats.files} 个文件有更新；新增 ${stats.added} 条（中文占位）、更新中文占位 ${stats.refreshed} 条、删除 ${stats.removed} 条。`);
    if (stats.added || stats.refreshed) {
        console.log('[i18n:sync] 新条目仍是中文；翻译后可用 npm run i18n:check 查漏。');
    }
}

if (initLocale) {
    initLocaleDir(initLocale);
    process.exit(0);
}

if (checkOnly) {
    const errors = checkTargets(locales());
    process.exit(errors ? 1 : 0);
}

runSync();

if (watchMode) {
    console.log('[i18n:watch] 监听 modules/messages/zh/，Ctrl+C 退出。');
    let timer = null;
    let running = false;
    const schedule = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            if (running) return;
            running = true;
            try { runSync(); } catch (error) { console.error('[i18n:watch] 同步失败：', error.message); } finally { running = false; }
        }, 180);
    };
    try {
        fs.watch(path.join(messagesDir, SOURCE_LOCALE), { persistent: true }, schedule);
    } catch (error) {
        console.error('[i18n:watch] 无法监听（改用 npm run i18n:sync 手动跑）：', error.message);
        process.exit(1);
    }
}
