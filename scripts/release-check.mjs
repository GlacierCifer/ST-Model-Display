#!/usr/bin/env node
/**
 * 发布后/推送前检查：把之前人工踩过的坑变成硬检查。
 *
 *   npm run release:check
 *   npm run release:check -- --backend D:/path/to/stmd-server
 *
 * 检查两件事：
 *   1. 版本号在 manifest.json / VERSION / CHANGELOG / bundle URL 里一致；
 *   2. 前端、后端两个仓库的工作区都干净，HEAD 已等于本地记录的 origin/main（也就是已经 push，且云端 git 可以 reset 到这个提交）。
 * 不联网；push 前先 git fetch 一下远端，结果才反映 GitHub 最新状态。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONT = path.resolve(HERE, '..');
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i === -1 ? '' : (argv[i + 1] || ''); };
const BACK = path.resolve(arg('--backend') || process.env.STMD_BACKEND_DIR || path.join(FRONT, '..', '..', 'stmd-server'));
const failures = [];
const fail = (message) => { failures.push(message); console.log('  FAIL  ' + message); };
const ok = (message) => console.log('  ok    ' + message);
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
const read = (file) => fs.readFileSync(file, 'utf8');

function checkRepo(label, repo) {
    const status = git(repo, 'status', '--porcelain');
    if (status) fail(`${label} 工作区有未提交改动：\n${status}`);
    else ok(`${label} 工作区干净`);
    const head = git(repo, 'rev-parse', 'HEAD');
    let remote = '';
    try { remote = git(repo, 'rev-parse', 'origin/main'); } catch { /* ignore */ }
    if (!remote) fail(`${label} 读不到 origin/main（先 git fetch origin）`);
    else if (remote !== head) fail(`${label} HEAD ${head.slice(0, 7)} !== origin/main ${remote.slice(0, 7)}（还没 push？）`);
    else ok(`${label} HEAD 已对齐 origin/main（${head.slice(0, 7)}）`);
    return head;
}

function topHeading(text) {
    const match = /^##\s+([^\n]+)/m.exec(text);
    return match ? match[1].trim() : '';
}

console.log('发布检查：前端 ' + FRONT + '\n            后端 ' + BACK);
checkRepo('前端', FRONT);
checkRepo('后端', BACK);

const manifest = JSON.parse(read(path.join(FRONT, 'manifest.json')));
const version = String(manifest.version || '');
if (!version) fail('manifest.json 没有 version');
else {
    for (const key of ['js', 'css']) {
        if (!String(manifest[key] || '').includes('v=' + version)) fail(`manifest.${key} URL 没带 v=${version}：${manifest[key] || ''}`);
    }
    if (!read(path.join(FRONT, 'CHANGELOG.md')).startsWith(`## ${version} `)) fail(`前端 CHANGELOG 顶部不是 ${version}`);
    if (!fs.existsSync(path.join(FRONT, 'modules/shared/messages.js'))) fail('缺少集中文案表 modules/shared/messages.js');
    else if (String(manifest.i18n || '') !== '') fail('manifest 还挂着旧 i18n 词典映射（文案已全部走 messages.js）');
    else ok(`前端版本 ${version} / bundle URL / CHANGELOG / messages.js 齐全`);
}

const backendVersion = read(path.join(BACK, 'VERSION')).trim();
if (!backendVersion) fail('后端 VERSION 为空');
else {
    if (!read(path.join(BACK, 'CHANGELOG.md')).startsWith(`## ${backendVersion} `)) fail(`后端 CHANGELOG 顶部不是 ${backendVersion}`);
    else ok(`后端版本 ${backendVersion} / CHANGELOG 一致`);
    try {
        const st = git(BACK, 'show', 'HEAD:VERSION').trim();
        if (st !== backendVersion) fail(`后端 HEAD 的 VERSION=${st}，工作区=${backendVersion}（改完没 commit？）`);
    } catch { /* ignore */ }
}

if (failures.length) {
    console.error(`\n发布检查未通过：${failures.length} 项。`);
    process.exit(1);
}
console.log('\n发布检查通过。推完 git 后记得在云上同步两个仓库的 HEAD，并实测 /api/extensions/version 与更新检查。');
