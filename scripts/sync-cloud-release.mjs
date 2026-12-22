#!/usr/bin/env node
/**
 * push 之后的云上收尾脚本（只在本机跑；不替代 git push，必须先由用户明确同意并完成 push）。
 *
 * 用法：
 *   npm run release:sync                 # 对齐云端两个 git 仓库 → 同步后端运行时 → 重启 → 冒烟
 *   npm run release:sync -- --tag        # 另在本地打前端版本 tag（v<manifest.version>）
 *   npm run release:sync -- --push-tag   # 打 tag 并推送该 tag（隐含 --tag）
 *   npm run release:sync -- --dry-run    # 只检查并列出计划，不 reset/不重启
 *   npm run release:sync -- --skip-smoke   # 跳过云上冒烟（金丝雀仍跑；另可 --skip-canary）
 *   npm run release:sync -- --backend-runtime-only  # 只把当前 /opt/stmd-server 同步进 /opt/tavern-tools 并重启（排障/预演）
 *
 * 做之前会要求：前端 + 后端本地仓库都干净、HEAD == origin/main（也就是已经 push）。
 * 云端前端仓库：只有工作区与 origin/main 完全一致才允许 reset（避免覆盖没部署的新文件）；
 * 云端后端仓库：/opt/stmd-server reset 到 origin/main 后，把 services/patches/upstream/boot/tools 等
 * 复制到运行时 /opt/tavern-tools（备份到 /root/stmd-deploy-backups/），重启 supervisor 并核对
 * VERSION / 首页 200 / 云上浏览器冒烟（含后端 /status 版本）。
 * 运行时同步或重启失败：恢复运行时备份并把服务拉回旧版本（不会自动 reset 回旧 commit）；
 * 冒烟或金丝雀失败：只退出报错（此时两个 git 仓库已对齐、运行时已更新，保留现场供排查）。
 */
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shq, connectSsh, exec } from './ssh-cloud.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACK = path.resolve(process.env.STMD_BACKEND_DIR || path.join(ROOT, '..', '..', 'stmd-server'));
const REMOTE_FRONT = process.env.STMD_REMOTE_ROOT || '/root/SillyTavern-1.19.1/data/default-user/extensions/ST-Model-Display';
const REMOTE_BACK_REPO = process.env.STMD_REMOTE_BACKEND_REPO || '/opt/stmd-server';
const REMOTE_BACK_ROOT = process.env.STMD_REMOTE_BACKEND_ROOT || '/opt/tavern-tools';
const BACKUP_DIR = process.env.STMD_REMOTE_BACKUP_DIR || '/root/stmd-deploy-backups';
const SERVICE = process.env.STMD_SERVICE_NAME || 'st:st_00';
// 直连 127.0.0.1:8000 可能返回空回复（酒馆本体的行为），探活走 nginx 的公网入口；
// 登录跳转会返回 302，所以接受 2xx/3xx。
const ST_ROOT_URL = process.env.STMD_LOCAL_ST_URL || 'https://zhusunnode.com/';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const dryRun = has('--dry-run');
const skipSmoke = has('--skip-smoke');
const skipCanary = has('--skip-canary');
const runtimeOnly = has('--backend-runtime-only');
const tagWanted = has('--tag') || has('--push-tag');
const pushTag = has('--push-tag');

const frontVersion = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
let expectedBackendVersion = existsSync(path.join(BACK, 'VERSION')) ? readFileSync(path.join(BACK, 'VERSION'), 'utf8').trim() : '';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function git(repo, ...gitArgs) {
    return execFileSync('git', ['-C', repo, ...gitArgs], { encoding: 'utf8' }).trim();
}

function checkLocalPushed(label, repo) {
    if (!existsSync(repo)) throw new Error(`${label}仓库不存在：${repo}`);
    const status = git(repo, 'status', '--porcelain');
    if (status) throw new Error(`${label}工作区不干净，先 commit：\n${status}`);
    const head = git(repo, 'rev-parse', 'HEAD');
    let originMain = '';
    try { originMain = git(repo, 'rev-parse', 'origin/main'); } catch { /* ignore */ }
    if (!originMain) throw new Error(`${label}读不到 origin/main（先 git fetch origin）`);
    if (head !== originMain) {
        throw new Error(`${label}还没 push：HEAD ${head.slice(0, 7)} != origin/main ${originMain.slice(0, 7)}。得到用户明确同意、git push 成功后再跑本脚本。`);
    }
    return head;
}

async function remoteHead(conn, repo) {
    const out = await exec(conn, `git -C ${shq(repo)} rev-parse HEAD`);
    return out.stdout.trim().split('\n').pop().trim();
}

async function syncGitRepo(conn, label, remoteRepo, expectedHead, { requireWorktreeMatches = false } = {}) {
    console.log(`\n── ${label} git：fetch origin/main ──`);
    const fetched = await exec(conn, `cd ${shq(remoteRepo)} && timeout 120 git fetch origin main 2>&1`);
    const remoteMain = (await exec(conn, `git -C ${shq(remoteRepo)} rev-parse origin/main`)).stdout.trim().split('\n').pop().trim();
    if (remoteMain !== expectedHead) {
        throw new Error(`${label}云端 fetch 后 origin/main=${remoteMain.slice(0, 7)}，本地 HEAD=${expectedHead.slice(0, 7)} 不一致（push 没成功或云端网络/远端分支不同？）`);
    }
    if (requireWorktreeMatches) {
        // 不能直接 git diff origin/main：云端 HEAD/index 还是旧提交，新文件在 index 里是 untracked，
        // git diff 会把 origin/main 里新增的文件误报成“被删除”。先 git add -A 把当前工作区完整
        // 镜进 index（不改 HEAD、不提交），再和 origin/main 的树比较；成功后会马上 reset --hard。
        await exec(conn, `git -C ${shq(remoteRepo)} add -A`);
        const diff = await exec(conn, `git -C ${shq(remoteRepo)} diff --cached --quiet origin/main -- .`, { allowFail: true });
        if (diff.code !== 0) {
            const names = (await exec(conn, `git -C ${shq(remoteRepo)} diff --cached --name-only origin/main -- . | head -15`, { allowFail: true })).stdout.trim();
            await exec(conn, `git -C ${shq(remoteRepo)} reset --quiet`).catch(() => {});
            throw new Error(`${label}云端工作区和 origin/main 不一致（${names.split('\n').filter(Boolean).slice(0, 8).join(', ')}）。先跑 npm run deploy:cloud 把本地工作区镜像到云端，再重试 release:sync。`);
        }
        console.log(`${label} 云端工作区与 origin/main 完全一致 ✓`);
    } else {
        console.log(`${label} 云端仓库目前有旧工作区内容，将 reset 到 origin/main（只更新仓库，运行时文件由后面的同步步骤处理）`);
    }
    const oldHead = await remoteHead(conn, remoteRepo);
    if (dryRun) {
        console.log(`[dry-run] 将 git reset --hard origin/main（${oldHead.slice(0, 7)} → ${expectedHead.slice(0, 7)}）`);
        return;
    }
    await exec(conn, `git -C ${shq(remoteRepo)} reset --hard origin/main`);
    const newHead = await remoteHead(conn, remoteRepo);
    if (newHead !== expectedHead) throw new Error(`${label} reset 后 HEAD=${newHead.slice(0, 7)}，不等于预期 ${expectedHead.slice(0, 7)}`);
    console.log(`${label} git 已对齐 ${oldHead.slice(0, 7)} → ${newHead.slice(0, 7)} ✓`);
}

async function backupRuntime(conn, version) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
    const backupFile = `${BACKUP_DIR}/backend-${stamp}-v${String(version).replace(/[^0-9A-Za-z._-]/g, '_')}.tar.gz`;
    const command = `mkdir -p ${shq(BACKUP_DIR)} && cd ${shq(REMOTE_BACK_ROOT)} && tar -czf ${shq(backupFile)} $(for x in services patches upstream boot tools VERSION README.md CHANGELOG.md .update.json; do if [ -e "$x" ]; then printf '%s ' "$x"; fi; done)`;
    await exec(conn, command);
    const size = (await exec(conn, `stat -c %s ${shq(backupFile)}`)).stdout.trim();
    return { backupFile, size };
}

async function waitForRunning(conn, label) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
        const status = await exec(conn, `supervisorctl status ${shq(SERVICE)}`, { allowFail: true });
        if (status.stdout.includes('RUNNING')) return status.stdout.trim();
        await sleep(1000);
    }
    throw new Error(`${label}：${SERVICE} 在 40 秒内没有 RUNNING`);
}

async function waitForSite(conn) {
    for (let attempt = 0; attempt < 40; attempt += 1) {
        const probe = await exec(conn, `curl -s -o /dev/null -w '%{http_code}' --max-time 3 ${shq(ST_ROOT_URL)}`, { allowFail: true });
        const code = probe.stdout.trim();
        if (code.startsWith('2') || code.startsWith('3')) return;
        await sleep(1000);
    }
    throw new Error(`首页 ${ST_ROOT_URL} 在 40 秒内没有返回 2xx/3xx`);
}

async function restoreRuntime(conn, backupFile) {
    const command = `cd ${shq(REMOTE_BACK_ROOT)} && rm -rf services patches upstream boot tools VERSION README.md CHANGELOG.md .update.json && tar -xzf ${shq(backupFile)} -C ${shq(REMOTE_BACK_ROOT)}`;
    await exec(conn, command);
}

async function syncBackendRuntime(conn, version) {
    console.log('\n── 后端运行时同步（/opt/stmd-server → /opt/tavern-tools）──');
    const repoVersion = (await exec(conn, `cat ${shq(REMOTE_BACK_REPO + '/VERSION')}`)).stdout.trim();
    if (version && repoVersion !== version) throw new Error(`云端仓库 VERSION=${repoVersion} 与期望 ${version} 不一致`);
    if (dryRun) {
        console.log(`[dry-run] 将备份运行时到 ${BACKUP_DIR}/backend-<时间>-v${repoVersion}.tar.gz，复制 services/patches/upstream/boot/tools/VERSION/README.md/CHANGELOG.md 并重启服务。`);
        return;
    }
    const backup = await backupRuntime(conn, repoVersion);
    console.log(`已备份运行时：${backup.backupFile}（${Math.round(Number(backup.size) / 1024)} KB）`);
    try {
        const copy = [
            'set -e',
            `mkdir -p ${shq(REMOTE_BACK_ROOT + '/services')} ${shq(REMOTE_BACK_ROOT + '/patches')} ${shq(REMOTE_BACK_ROOT + '/upstream')} ${shq(REMOTE_BACK_ROOT + '/boot')} ${shq(REMOTE_BACK_ROOT + '/tools')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/services/.')} ${shq(REMOTE_BACK_ROOT + '/services/')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/patches/.')} ${shq(REMOTE_BACK_ROOT + '/patches/')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/upstream/.')} ${shq(REMOTE_BACK_ROOT + '/upstream/')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/services/plugins/tavern-tools/boot/.')} ${shq(REMOTE_BACK_ROOT + '/boot/')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/tools/.')} ${shq(REMOTE_BACK_ROOT + '/tools/')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/VERSION')} ${shq(REMOTE_BACK_ROOT + '/VERSION')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/README.md')} ${shq(REMOTE_BACK_ROOT + '/README.md')}`,
            `cp -a ${shq(REMOTE_BACK_REPO + '/CHANGELOG.md')} ${shq(REMOTE_BACK_ROOT + '/CHANGELOG.md')}`,
            `printf '{"repoDir":"%s","version":"%s","installedAt":"%s"}\\n' ${shq(REMOTE_BACK_REPO)} ${shq(repoVersion)} "$(date -Iseconds)" > ${shq(REMOTE_BACK_ROOT + '/.update.json')}`,
        ].join(' && ');
        await exec(conn, copy);
        await exec(conn, `supervisorctl restart ${shq(SERVICE)}`);
        const status = await waitForRunning(conn, '重启');
        console.log(status);
        await waitForSite(conn);
        const got = (await exec(conn, `cat ${shq(REMOTE_BACK_ROOT + '/VERSION')}`)).stdout.trim();
        if (got !== repoVersion) throw new Error(`运行时 VERSION=${got}，预期 ${repoVersion}`);
        console.log(`运行时已到 ${got}，首页 200 ✓`);
    } catch (error) {
        console.error('后端运行时同步失败：' + String(error?.message || error));
        console.error('正在恢复运行时备份并重启旧版本...');
        try {
            await restoreRuntime(conn, backup.backupFile);
            await exec(conn, `supervisorctl restart ${shq(SERVICE)}`);
            await waitForRunning(conn, '回滚');
            await waitForSite(conn);
            console.error('运行时已恢复到：' + backup.backupFile);
        } catch (rollbackError) {
            console.error('运行时回滚失败：' + String(rollbackError?.message || rollbackError));
            console.error('请手动恢复备份：' + backup.backupFile);
        }
        throw error;
    }
}

async function runSmoke() {
    if (skipSmoke) {
        console.log('\n跳过云上冒烟（--skip-smoke）。');
        return;
    }
    console.log('\n── 云上中英文冒烟（含后端版本）──');
    const env = { ...process.env };
    if (expectedBackendVersion) env.STMD_EXPECT_BACKEND_VERSION = expectedBackendVersion;
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'smoke-cloud.mjs')], { cwd: ROOT, stdio: 'inherit', env });
    if (result.status !== 0) throw new Error('云上冒烟未通过');
}

async function runCanary() {
    if (skipCanary) {
        console.log('\n跳过兼容性金丝雀（--skip-canary）。');
        return;
    }
    console.log('\n── 兼容性金丝雀（只读）──');
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'compat-canary.mjs')], { cwd: ROOT, stdio: 'inherit' });
    if (result.status !== 0) throw new Error('酒馆兼容性金丝雀未通过（补丁未审计/未物化/冲突）');
}

async function createTag() {
    const tagName = `v${frontVersion}`;
    const head = git(ROOT, 'rev-parse', 'HEAD');
    const existing = git(ROOT, 'tag', '--list', tagName);
    if (dryRun) {
        console.log(`\n[dry-run] 将打 tag：${tagName} → ${head.slice(0, 7)}${pushTag ? '（并 push 到 origin）' : ''}`);
        return;
    }
    if (existing) {
        const tagged = git(ROOT, 'rev-list', '-n', '1', tagName);
        if (tagged !== head) throw new Error(`tag ${tagName} 已存在但指向 ${tagged.slice(0, 7)}，不是 HEAD ${head.slice(0, 7)}`);
        console.log(`tag ${tagName} 已存在并指向 HEAD ✓`);
    } else {
        git(ROOT, 'tag', '-a', tagName, '-m', `小美化集 ${frontVersion}`);
        console.log(`已创建 tag ${tagName}`);
    }
    if (pushTag) {
        const proxy = process.env.STMD_GIT_PROXY || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '';
        const pushArgs = ['-C', ROOT];
        if (proxy) pushArgs.push('-c', `http.proxy=${proxy}`, '-c', `https.proxy=${proxy}`);
        pushArgs.push('push', 'origin', `refs/tags/${tagName}`);
        const pushed = spawnSync('git', pushArgs, { stdio: 'inherit' });
        if (pushed.status !== 0) throw new Error(`git push tag ${tagName} 失败（不会自己改远端；检查网络/代理后重跑）`);
        console.log(`已推送 tag ${tagName} ✓`);
    } else {
        console.log(`（未推送 tag；需要时运行 git -C ${ROOT} push origin ${tagName}）`);
    }
}

(async () => {
    const startedAt = Date.now();
    let conn = null;
    try {
        if (!runtimeOnly) {
            console.log('── 检查本地是否已 push ──');
            const frontHead = checkLocalPushed('前端', ROOT);
            const backHead = checkLocalPushed('后端', BACK);
            if (!expectedBackendVersion) throw new Error('读不到本地后端 VERSION');
            console.log(`前端 ${frontVersion} @ ${frontHead.slice(0, 7)}；后端 ${expectedBackendVersion} @ ${backHead.slice(0, 7)} 都已 push ✓`);

            console.log('\n连接云服务器...');
            conn = await connectSsh();
            await syncGitRepo(conn, '前端扩展仓库', REMOTE_FRONT, frontHead, { requireWorktreeMatches: true });
            await syncGitRepo(conn, '后端仓库', REMOTE_BACK_REPO, backHead, { requireWorktreeMatches: false });
            await syncBackendRuntime(conn, expectedBackendVersion);
        } else {
            console.log('只同步后端运行时（--backend-runtime-only）：跳过本地 push 检查和 git reset。');
            conn = await connectSsh();
            const repoVersion = (await exec(conn, `cat ${shq(REMOTE_BACK_REPO + '/VERSION')}`)).stdout.trim();
            expectedBackendVersion = repoVersion;
            await syncBackendRuntime(conn, repoVersion);
        }

        if (dryRun) console.log('\n[dry-run] 未做 reset/重启/冒烟/金丝雀/tag。');
        else {
            await runSmoke();
            await runCanary();
        }
        if (tagWanted && !runtimeOnly) await createTag();

        console.log(`\n${runtimeOnly ? '后端运行时同步' : '云上发布收尾'}完成：前端 ${frontVersion} / 后端 ${expectedBackendVersion || '（按云端）'}；耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s。`);
    } catch (error) {
        console.error('\nrelease:sync 未完成：' + String(error?.message || error));
        process.exitCode = 1;
    } finally {
        try { conn?.end(); } catch { /* ignore */ }
    }
})();
