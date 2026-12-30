#!/usr/bin/env node
/**
 * 发布后/推送前的完整门禁：
 *   npm run release:check
 *   npm run release:check -- --backend D:/path/to/stmd-server --st D:/path/to/SillyTavern-sandbox
 *
 * 做四件事：
 *   1. 本地验证：i18n:check、单测、typecheck、UI 夹具、build 产物同步（调 verify-local.mjs）
 *   2. 后端验证：test-routes、audit-originals、test-materialize（需要本地干净的酒馆源码沙箱）
 *   3. 版本/CHANGELOG/文案文件/生成物检查
 *   4. 前端 + 后端两个 git 仓库：工作区干净，HEAD 已等于本地记录的 origin/main（也就是已经 push）
 *
 * 不联网；push 前先 git fetch 一下远端，结果才反映 GitHub 最新状态。
 * 云上运行时验收不在这里（不会自动登录云酒馆）：部署后跑 npm run deploy:cloud / npm run smoke:cloud。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? '' : (argv[i + 1] || ''); };
const BACK = path.resolve(arg('--backend') || process.env.STMD_BACKEND_DIR || path.join(FRONT, '..', '..', 'stmd-server'));
const ST_SANDBOX = path.resolve(arg('--st') || process.env.STMD_ST_SANDBOX || 'D:/AI/Work/st-sandbox/SillyTavern');
const skipVerify = argv.includes('--skip-verify');
const failures = [];
const fail = (message) => { failures.push(message); console.log('  FAIL  ' + message); };
const ok = (message) => console.log('  ok    ' + message);
const read = (file) => fs.readFileSync(file, 'utf8');
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();

function runNode(label, script, args = [], cwd = FRONT) {
    console.log(`\n── ${label} ──`);
    const result = spawnSync(process.execPath, [script, ...args], { cwd, stdio: 'inherit' });
    if (result.status !== 0) fail(`${label}未通过（exit ${result.status}）`);
    else ok(`${label}通过`);
    return result.status === 0;
}

function checkRepo(label, repo) {
    if (!fs.existsSync(repo)) { fail(`${label}目录不存在：${repo}`); return ''; }
    let status = '';
    try { status = git(repo, 'status', '--porcelain'); } catch (error) { fail(`${label}不是 git 仓库：${repo}`); return ''; }
    if (status) fail(`${label}工作区有未提交改动：\n${status}`);
    else ok(`${label}工作区干净`);
    let head = '';
    try { head = git(repo, 'rev-parse', 'HEAD'); } catch { fail(`${label}读不到 HEAD`); return ''; }
    let remote = '';
    try { remote = git(repo, 'rev-parse', 'origin/main'); } catch { /* ignore */ }
    if (!remote) fail(`${label}读不到 origin/main（先 git fetch origin）`);
    else if (remote !== head) fail(`${label} HEAD ${head.slice(0, 7)} !== origin/main ${remote.slice(0, 7)}（还没 push？）`);
    else ok(`${label} HEAD 已对齐 origin/main（${head.slice(0, 7)}）`);
    return head;
}

console.log('发布检查：前端 ' + FRONT + '\n            后端 ' + BACK + '\n            沙箱 ' + ST_SANDBOX);

// 1) 本地验证（构建产物同步也在这里检查）
if (!skipVerify) {
    runNode('本地验证 verify-local', path.join(HERE, 'verify-local.mjs'), [], FRONT);
} else {
    console.log('\n— 跳过本地验证（--skip-verify）—');
}

// 2) 后端验证（与 deploy:backend 共用 verify-backend，不再各写一份三步）
if (!fs.existsSync(BACK)) {
    fail(`后端目录不存在：${BACK}（可用 --backend 指定）`);
} else if (!fs.existsSync(ST_SANDBOX)) {
    fail(`酒馆源码沙箱不存在：${ST_SANDBOX}（可用 --st 指定；test-materialize 需要它）`);
} else {
    runNode('后端验证 verify-backend', path.join(HERE, 'verify-backend.mjs'), ['--backend', BACK, '--st', ST_SANDBOX], FRONT);
}

// 3) 前端版本/生成物检查
console.log('\n── 版本 / CHANGELOG / 文案 ──');
const manifest = JSON.parse(read(path.join(FRONT, 'manifest.json')));
const version = String(manifest.version || '');
if (!version) fail('manifest.json 没有 version');
else {
    for (const key of ['js', 'css']) {
        if (!String(manifest[key] || '').includes('v=' + version)) fail(`manifest.${key} URL 没带 v=${version}：${manifest[key] || ''}`);
    }
    if (!read(path.join(FRONT, 'CHANGELOG.md')).startsWith(`## ${version} `)) fail(`前端 CHANGELOG 顶部不是 ${version}`);
    if (!fs.existsSync(path.join(FRONT, 'modules/shared/messages.js'))) fail('缺少集中文案入口 modules/shared/messages.js');
    else if (String(manifest.i18n || '') !== '') fail('manifest 还挂着旧 i18n 词典映射（文案已全部走 messages.js）');
    else if (!fs.existsSync(path.join(FRONT, 'locales', 'zh.json'))) fail('缺少 locales/zh.json（先 npm run build）');
    else ok(`前端版本 ${version} / bundle URL / CHANGELOG / 文案入口 / locales 齐全`);

    // 公开仓库首页看的就是 README；版本号忘了改会让 GitHub/搜索索引看起来像停在旧版本。
    const readme = fs.existsSync(path.join(FRONT, 'README.md')) ? read(path.join(FRONT, 'README.md')) : '';
    const readmeVersion = (readme.match(/当前版本\s*\*\*([0-9]+\.[0-9]+\.[0-9]+)\*\*/) || [])[1] || '';
    if (!readmeVersion) fail('README 缺少「当前版本 **x.y.z**」');
    else if (readmeVersion !== version) fail(`README 当前版本 ${readmeVersion} 与 manifest ${version} 不一致（公开页面会显示旧版本）`);
    else ok(`README 当前版本 ${readmeVersion} 与 manifest 一致`);
}

// 4) git 状态（两个仓库都要已 commit 且已 push）
console.log('\n── git 状态 ──');
checkRepo('前端', FRONT);
if (fs.existsSync(BACK)) {
    checkRepo('后端', BACK);
    const backendVersion = fs.existsSync(path.join(BACK, 'VERSION')) ? read(path.join(BACK, 'VERSION')).trim() : '';
    if (!backendVersion) fail('后端 VERSION 为空');
    else {
        if (!read(path.join(BACK, 'CHANGELOG.md')).startsWith(`## ${backendVersion} `)) fail(`后端 CHANGELOG 顶部不是 ${backendVersion}`);
        else ok(`后端版本 ${backendVersion} / CHANGELOG 一致`);
        try {
            const st = git(BACK, 'show', 'HEAD:VERSION').trim();
            if (st !== backendVersion) fail(`后端 HEAD 的 VERSION=${st}，工作区=${backendVersion}（改完没 commit？）`);
        } catch { /* ignore */ }
    }
}

if (failures.length) {
    console.error(`\n发布检查未通过：${failures.length} 项。`);
    for (const line of failures) console.error('  - ' + line.split('\n')[0]);
    process.exit(1);
}
console.log('\n发布检查通过。push 后运行 npm run release:sync（可加 --tag --push-tag 打前端版本 tag）：会同步云上两个 git 仓库、后端运行时、重启并冒烟。前端预览仍用 npm run deploy:cloud。');
