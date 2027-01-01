#!/usr/bin/env node
/**
 * 本地发布前验证（不联网、不碰云）：
 *   npm run verify                  # i18n:check + 单测 + typecheck + UI 夹具 + build 产物同步
 *   npm run verify -- --with-dom    # 额外跑 test:dom（需要本地跑着酒馆）
 *   npm run verify -- --skip-ui      # 赶时间时跳过 UI 夹具（release:check 不会跳过）
 *
 * 关键点：build 前后给 bundle.js / locales/*.json / stmd-*.js / manifest.json 做 hash；
 * 若 build 改变了任何产物，说明提交的生成物不是最新的 —— 会失败并提示重新提交。
 * 注意：build 之后产物已经是新的，所以第一次失败后要重新 add/commit 再跑一次。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const withDom = args.includes('--with-dom');
const skipUi = args.includes('--skip-ui');
const results = [];

function run(label, command) {
    console.log(`\n── ${label} ──`);
    const started = Date.now();
    const result = spawnSync(command, { cwd: ROOT, stdio: 'inherit', shell: true });
    const ok = result.status === 0;
    results.push({ label, ok, ms: Date.now() - started });
    return ok;
}

function artifactSnapshot() {
    const files = ['bundle.js', 'manifest.json'];
    if (existsSync(path.join(ROOT, 'locales'))) {
        for (const name of readdirSync(path.join(ROOT, 'locales')).filter((x) => x.endsWith('.json')).sort()) {
            files.push(`locales/${name}`);
        }
    }
    for (const name of readdirSync(ROOT).filter((x) => /^stmd-.*\.js$/.test(x)).sort()) files.push(name);
    const out = {};
    for (const rel of files) {
        const file = path.join(ROOT, rel);
        out[rel] = existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : '<missing>';
    }
    return out;
}

let failed = 0;
if (!run('i18n:check（含过期译文）', 'node scripts/i18n-sync.mjs --check')) failed += 1;
if (!run('单测', 'npm test')) failed += 1;
if (!run('typecheck', 'npm run typecheck')) failed += 1;
if (!skipUi && !run('UI 夹具', 'npm run test:ui')) failed += 1;
if (!skipUi && !run('聊天顶栏夹具', 'npm run test:chatbar')) failed += 1;
if (withDom && !run('DOM 夹具', 'npm run test:dom')) failed += 1;

// build 同步：build 前快照 → build → 后快照必须一致，否则说明产物落后于源码。
const before = artifactSnapshot();
const built = run('build', 'npm run build');
if (built) {
    const after = artifactSnapshot();
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        .filter((key) => before[key] !== after[key])
        .sort();
    if (changed.length) {
        failed += 1;
        console.error('\n生成物和源码不同步（build 改了这些文件）：');
        for (const file of changed) console.error('  - ' + file);
        console.error('请先把 rebuild 的 bundle.js / stmd-*.js / locales/ / manifest.json 一起提交，再跑一次。');
    } else {
        console.log('\n生成物与源码同步 ✓');
    }
} else {
    failed += 1;
}

for (const step of results) console.log(`  ${step.ok ? 'ok  ' : 'FAIL'} ${step.label} (${(step.ms / 1000).toFixed(1)}s)`);
if (failed) {
    console.error(`\n本地验证未通过（${failed} 项）。`);
    process.exit(1);
}
console.log(`\n本地验证通过：${results.length} 项，用时 ${(results.reduce((s, x) => s + x.ms, 0) / 1000).toFixed(1)}s。`);
