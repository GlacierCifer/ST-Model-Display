#!/usr/bin/env node
/**
 * 轻量翻译同步脚本（只在开发机跑，不参与酒馆运行时）。
 *
 * 用法：
 *   npm run i18n:sync            # 把 zh 新增的 key 同步到其它语言（先填中文占位），保持 key 顺序
 *   npm run i18n:watch           # 监听 modules/messages/{zh,en,...}/，保存后自动同步
 *   npm run i18n:check           # 检查 key 缺失/多余、占位符不一致、仍含中文、中文改过而英文还是旧译文
 *   node scripts/i18n-sync.mjs --accept-stale   # 人工复核过：旧译文仍然适用，刷新基线（不改英文）
 *   node scripts/i18n-sync.mjs --init ja   # 新建一个语言目录（全部先复制中文占位）
 *
 * 约定：
 *   - modules/messages/zh/<namespace>.json 是唯一手写源；
 *   - 其它语言按同样的文件名、同样的 key 顺序保存；
 *   - 新增 key 自动写入目标语言（值为中文占位），之后人工把英文改好；
 *   - 已有的人工译文不会被覆盖；如果目标值还是中文占位（旧的中文），中文改动后会跟着更新；
 *   - 新增/删除 key 都按 zh 为准，目标端多出来的 key 会被清理（check 模式只报告不写）。
 *
 * 过期译文（stale）：
 *   modules/messages/.i18n-state.json 记录每个 key「上次人工确认时」的中文/目标文案 hash。
 *   中文改了但英文没改 → 英文被标记为「可能过期」，`i18n:check` 会列出，`i18n:sync` 会提示；
 *   翻译更新后同步会自动把状态更新成新的配对，不需要手工维护这个文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const messagesDir = path.join(root, 'modules', 'messages');
const stateFile = path.join(messagesDir, '.i18n-state.json');
const SOURCE_LOCALE = 'zh';
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
const PLACEHOLDER = /(?<!\{)\{(\w+)\}(?!\})/g;

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const watchMode = args.includes('--watch');
const acceptStale = args.includes('--accept-stale');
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

function hash(text) {
    return crypto.createHash('sha1').update(String(text), 'utf8').digest('hex').slice(0, 16);
}

function readState() {
    if (!fs.existsSync(stateFile)) return { version: 1, locales: {} };
    const state = readJson(stateFile);
    if (!state || state.version !== 1 || typeof state.locales !== 'object' || state.locales === null) {
        throw new Error('modules/messages/.i18n-state.json 格式不对（应删除后重新 npm run i18n:sync 生成）');
    }
    return state;
}

/** 只把发生变化的字段写回去，避免无意义的 git diff / watch 循环。 */
function writeStateIfChanged(state) {
    const next = JSON.stringify(state, null, 2) + '\n';
    if (fs.existsSync(stateFile) && fs.readFileSync(stateFile, 'utf8') === next) return false;
    fs.writeFileSync(stateFile, next);
    return true;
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
    console.log('[i18n] 之后跑 npm run i18n:sync / i18n:check；build.mjs 会自动打包这个语言目录。');
}

const stats = { added: 0, refreshed: 0, removed: 0, files: 0, stale: 0, accepted: 0 };
let staleRows = [];

function syncOneNamespace(ns, targets, state) {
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
        const oldState = state.locales[locale]?.[ns] || {};
        const next = {};
        const nextState = {};
        let changed = !existed;

        for (const key of sourceKeys) {
            const zh = source[key];
            const srcHash = hash(zh);
            if (!Object.prototype.hasOwnProperty.call(oldTarget, key)) {
                next[key] = zh;
                nextState[key] = { s: srcHash, t: srcHash };
                stats.added += 1;
                changed = true;
                continue;
            }
            let value = oldTarget[key];
            const prev = oldState[key];
            const oldTargetHash = hash(value);
            if (CJK.test(value)) {
                // 目标仍是中文占位：中文改过就跟着更新，不算人工译文。
                if (value !== zh) {
                    value = zh;
                    stats.refreshed += 1;
                    changed = true;
                }
                next[key] = value;
                nextState[key] = { s: srcHash, t: hash(value) };
                continue;
            }
            next[key] = value;
            if (!prev) {
                // 首次建立基线：不追溯历史，只记录当前配对。
                nextState[key] = { s: srcHash, t: oldTargetHash };
            } else if (prev.t !== oldTargetHash) {
                // 人工改了译文：视为已复核，刷新基线。
                nextState[key] = { s: srcHash, t: oldTargetHash };
            } else if (prev.s !== srcHash) {
                if (acceptStale) {
                    // 人工跑过 --accept-stale：确认旧英文仍然适用，刷新中文基线。
                    nextState[key] = { s: srcHash, t: oldTargetHash };
                    stats.accepted += 1;
                } else {
                    // 中文改了，英文仍是上次确认的旧译文：保留旧状态，持续标记过期，直到英文更新或被复核。
                    nextState[key] = prev;
                    stats.stale += 1;
                    staleRows.push(`${locale}/${ns}.json: ${key}`);
                }
            } else {
                nextState[key] = prev;
            }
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
        state.locales[locale] ||= {};
        state.locales[locale][ns] = nextState;
    }
}

/** check 模式：不写文件，报告所有不一致。返回错误条数。 */
function checkTargets(targets, state) {
    let errors = 0;
    const report = (msg) => {
        errors += 1;
        console.error('[i18n:check] ' + msg);
    };
    let stale = 0;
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
            const oldState = state.locales[locale]?.[ns] || {};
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
                    continue;
                }
                const prev = oldState[key];
                if (prev && prev.s !== hash(source[key]) && prev.t === hash(target[key])) {
                    stale += 1;
                    report(`${locale}/${ns}.json 中文改过、英文仍是旧译文（待复核）：${key}`);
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
    if (!errors) console.log(`[i18n:check] 通过：${sourceNamespaces.length} 个模块，${targets.length} 个目标语言，无待翻译/过期项。`);
    return { errors, stale };
}

function runSync() {
    stats.added = 0;
    stats.refreshed = 0;
    stats.removed = 0;
    stats.files = 0;
    stats.stale = 0;
    stats.accepted = 0;
    staleRows = [];
    const targets = locales();
    if (!targets.length) {
        console.log('[i18n:sync] 目前只有 zh，没有目标语言。');
        return;
    }
    const state = readState();
    for (const ns of namespaces()) syncOneNamespace(ns, targets, state);
    if (!checkOnly) {
        const stateChanged = writeStateIfChanged(state);
        if (stateChanged) stats.files += 1;
    }
    console.log(`[i18n:sync] ${stats.files} 个文件有更新；新增 ${stats.added} 条（中文占位）、更新中文占位 ${stats.refreshed} 条、删除 ${stats.removed} 条。`);
    if (stats.added || stats.refreshed) {
        console.log('[i18n:sync] 新条目仍是中文；翻译后可用 npm run i18n:check 查漏。');
    }
    if (stats.accepted) {
        console.log(`[i18n:sync] 已人工复核并接受 ${stats.accepted} 条旧译文（只更新 .i18n-state.json，不改英文）。`);
    }
    if (stats.stale) {
        console.error(`[i18n:sync] ${stats.stale} 条中文改过、英文仍是旧译文（未覆盖，待复核）：`);
        for (const row of staleRows) console.error('  ' + row);
    }
}

if (initLocale) {
    initLocaleDir(initLocale);
    process.exit(0);
}

if (checkOnly) {
    const { errors } = checkTargets(locales(), readState());
    process.exit(errors ? 1 : 0);
}

runSync();

if (watchMode) {
    console.log('[i18n:watch] 监听 modules/messages/ 下各语言目录（zh 与目标语言），Ctrl+C 退出。');
    let timer = null;
    const schedule = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
            try { runSync(); } catch (error) { console.error('[i18n:watch] 同步失败：', error.message); }
        }, 180);
    };
    let watching = 0;
    for (const locale of [SOURCE_LOCALE, ...locales()]) {
        try {
            fs.watch(path.join(messagesDir, locale), { persistent: true }, (event, filename) => {
                if (!filename || String(filename).endsWith('.json')) schedule();
            });
            watching += 1;
        } catch (error) {
            console.error(`[i18n:watch] 无法监听 ${locale}/：${error.message}`);
        }
    }
    if (!watching) {
        console.error('[i18n:watch] 没有可监听的语言目录（改用 npm run i18n:sync 手动跑）。');
        process.exit(1);
    }
}
