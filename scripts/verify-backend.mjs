#!/usr/bin/env node
/**
 * 后端仓库本地验证（release:check 与 deploy:backend 共用）。
 *   npm run verify:backend
 *   node scripts/verify-backend.mjs --backend D:/path/to/stmd-server --st D:/path/to/SillyTavern
 *
 * 依次跑：路由测试、补丁支持版本审计、补丁物化/还原测试、生成捕获测试、生成提交测试、生成代理安全重试测试、生成诊断测试。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? '' : (argv[i + 1] || ''); };
const BACK = path.resolve(arg('--backend') || process.env.STMD_BACKEND_DIR || path.join(ROOT, '..', '..', 'stmd-server'));
const ST_SANDBOX = path.resolve(arg('--st') || process.env.STMD_ST_SANDBOX || 'D:/AI/Work/st-sandbox/SillyTavern');

if (!existsSync(BACK)) {
    console.error(`后端目录不存在：${BACK}`);
    process.exit(1);
}
if (!existsSync(ST_SANDBOX)) {
    console.error(`酒馆源码沙箱不存在：${ST_SANDBOX}（--st 指定 test-materialize 用）`);
    process.exit(1);
}

const steps = [
    ['后端路由测试', 'tools/test-routes.mjs', []],
    ['补丁支持版本审计', 'tools/audit-originals.mjs', []],
    ['补丁物化/还原测试', 'tools/test-materialize.mjs', ['--st', ST_SANDBOX]],
    ['生成捕获测试', 'tools/test-gen-capture.mjs', []],
    ['生成提交测试', 'tools/test-gen-commit.mjs', []],
    ['生成代理安全重试测试', 'tools/test-gen-proxy.mjs', []],
    ['生成诊断测试', 'tools/test-gen-diagnostics.mjs', []],
    ['分档加载调度测试', 'tools/test-defer-scheduler.mjs', []],
];
let failed = 0;
for (const [label, script, args] of steps) {
    console.log(`\n── ${label} ──`);
    const result = spawnSync(process.execPath, [script, ...args], { cwd: BACK, stdio: 'inherit' });
    if (result.status !== 0) {
        failed += 1;
        console.error(`  FAIL ${label}（exit ${result.status}）`);
    }
}
if (failed) {
    console.error(`\n后端验证未通过：${failed} 项。`);
    process.exit(1);
}
console.log(`\n后端验证通过：${steps.length} 项。`);
