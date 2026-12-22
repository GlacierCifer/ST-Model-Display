#!/usr/bin/env node
/**
 * 后端改动「push 前」的云上预览部署（开发机脚本；不要求本地已 push，可带未提交改动）。
 *
 * 用法：
 *   npm run deploy:backend                 # 后端 3 项测试 → 镜像本地后端工作区到 /opt/stmd-server → 同步运行时 → 重启 → 冒烟/金丝雀
 *   npm run deploy:backend -- --dry-run    # 只看要上传/删除哪些文件
 *   npm run deploy:backend -- --skip-verify  # 跳过本地后端测试（赶时间）
 *   npm run deploy:backend -- --skip-smoke   # 跳过冒烟/金丝雀
 *   npm run deploy:backend -- --no-rollback  # 失败时不自动恢复（排障）
 *
 * 与 `release:sync` 的区别：这个不 fetch/reset 云端 git，只把本地后端 tracked+untracked 文件镜像到
 * /opt/stmd-server（备份原工作区），然后走同一套 `release:sync --backend-runtime-only` 运行时同步/重启/冒烟。
 * 失败时：恢复 /opt/stmd-server 备份，并把旧版本重新同步进 /opt/tavern-tools。
 * push 之后仍要跑 `npm run release:sync` 把两个 git 仓库收口。
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shq, connectSsh, exec, openSftp, mapLimit } from './ssh-cloud.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACK = path.resolve(process.env.STMD_BACKEND_DIR || path.join(ROOT, '..', '..', 'stmd-server'));
const REMOTE_BACK_REPO = process.env.STMD_REMOTE_BACKEND_REPO || '/opt/stmd-server';
const REMOTE_BACK_ROOT = process.env.STMD_REMOTE_BACKEND_ROOT || '/opt/tavern-tools';
const BACKUP_DIR = process.env.STMD_REMOTE_BACKUP_DIR || '/root/stmd-deploy-backups';
const ST_SANDBOX = path.resolve(process.env.STMD_ST_SANDBOX || 'D:/AI/Work/st-sandbox/SillyTavern');
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const dryRun = has('--dry-run');
const skipVerify = has('--skip-verify');
const skipSmoke = has('--skip-smoke');
const noRollback = has('--no-rollback');

const version = readFileSync(path.join(BACK, 'VERSION'), 'utf8').trim();
function localFiles() {
    const tracked = execFileSync('git', ['-C', BACK, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    const untracked = execFileSync('git', ['-C', BACK, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    return [...new Set([...tracked, ...untracked])]
        .filter((name) => name && !name.startsWith('.git/') && existsSync(path.join(BACK, name)))
        .sort();
}

/**
 * 后端仓库在 Windows 上可能被 autocrlf/编辑器写成 CRLF（当前有 6 个），而云端仓库/补丁 hunk 需要 LF。
 * 上传前按 .gitattributes 的语义把 CRLF 文本规范成 LF（只在内存里转换，不改本地工作区），
 * 并保留 git 里的可执行位，避免 SFTP 重写后权限变化。
 */
function readLocalEntries(files) {
    const textEol = new Map();
    const eolRaw = execFileSync('git', ['-C', BACK, 'ls-files', '--eol', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0').filter(Boolean);
    for (const line of eolRaw) {
        const tab = line.indexOf('\t');
        if (tab < 0) continue;
        const meta = line.slice(0, tab).trim().split(/\s+/);
        const working = meta[1] || '';
        const attr = meta.slice(2).join(' ');
        if (/w\/(crlf|mixed)/.test(working) && !attr.includes('-text')) textEol.set(line.slice(tab + 1), true);
    }
    const modes = new Map();
    for (const line of execFileSync('git', ['-C', BACK, 'ls-files', '-s', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0')) {
        const tab = line.indexOf('\t');
        if (tab < 0) continue;
        modes.set(line.slice(tab + 1), Number.parseInt(line.slice(0, 6), 8) & 0o777);
    }
    const entries = {};
    for (const name of files) {
        let buffer = readFileSync(path.join(BACK, name));
        if (textEol.has(name)) buffer = Buffer.from(buffer.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        entries[name] = { buffer, mode: modes.get(name) || 0o644 };
    }
    return entries;
}

async function remoteHashes(conn) {
    await exec(conn, `mkdir -p ${shq(REMOTE_BACK_REPO)}`);
    const out = await exec(conn, `cd ${shq(REMOTE_BACK_REPO)} && find . -type f ! -path './.git/*' -print0 | sort -z | xargs -0 -r sha256sum`);
    const map = {};
    for (const line of out.stdout.split('\n')) {
        if (!line.trim()) continue;
        const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
        if (!match) throw new Error('无法解析远端 sha256 输出：' + line.slice(0, 160));
        const name = match[2].replace(/^\.\//, '');
        if (!name.startsWith('.git/')) map[name] = match[1];
    }
    return map;
}

async function restoreRepoBackup(conn, backupFile) {
    await exec(conn, `find ${shq(REMOTE_BACK_REPO)} -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf -- {} + && tar -xzf ${shq(backupFile)} -C ${shq(REMOTE_BACK_REPO)}`);
}

function runChild(argsList) {
    const child = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-cloud-release.mjs'), ...argsList], { cwd: ROOT, stdio: 'inherit' });
    return child.status === 0;
}

(async () => {
    if (!existsSync(BACK)) throw new Error(`后端仓库不存在：${BACK}`);
    if (!skipVerify) {
        console.log('── 后端本地验证 ──');
        const verify = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-backend.mjs'), '--backend', BACK, '--st', ST_SANDBOX], { cwd: ROOT, stdio: 'inherit' });
        if (verify.status !== 0) {
            console.error('\n后端验证未通过，未部署。');
            process.exit(1);
        }
    }

    const files = localFiles();
    const entries = readLocalEntries(files);
    const localHashes = {};
    for (const name of files) localHashes[name] = createHash('sha256').update(entries[name].buffer).digest('hex');
    console.log(`\n连接云服务器...（后端 ${version}，本地 ${files.length} 个文件）`);
    const conn = await connectSsh();
    let repoBackup = '';
    let changed = false;
    let sftp = null;
    try {
        const remote = await remoteHashes(conn);
        const upload = Object.keys(localHashes).filter((name) => remote[name] !== localHashes[name]);
        const remove = Object.keys(remote).filter((name) => !Object.prototype.hasOwnProperty.call(localHashes, name));
        console.log(`远端 ${Object.keys(remote).length} 个；待上传 ${upload.length}、待删除 ${remove.length}、跳过 ${files.length - upload.length}。`);
        if (upload.length) console.log('  上传：' + upload.slice(0, 30).join(', ') + (upload.length > 30 ? ` …（共 ${upload.length} 个）` : ''));
        if (remove.length) console.log('  删除：' + remove.slice(0, 30).join(', ') + (remove.length > 30 ? ` …（共 ${remove.length} 个）` : ''));
        if (dryRun) {
            console.log('\n[dry-run] 未改动云上文件。');
            return;
        }

        changed = upload.length > 0 || remove.length > 0;
        if (changed) {
            const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
            repoBackup = `${BACKUP_DIR}/backend-repo-${stamp}-v${String(version).replace(/[^0-9A-Za-z._-]/g, '_')}.tar.gz`;
            await exec(conn, `mkdir -p ${shq(BACKUP_DIR)} && tar -czf ${shq(repoBackup)} -C ${shq(REMOTE_BACK_REPO)} --exclude=.git .`);
            console.log('已备份云端后端工作区：' + repoBackup);

            if (upload.length) {
                const dirs = [...new Set(upload.map((name) => path.posix.dirname(name)).filter((dir) => dir !== '.'))];
                if (dirs.length) await exec(conn, 'mkdir -p ' + dirs.map((dir) => shq(`${REMOTE_BACK_REPO}/${dir}`)).join(' '));
                sftp = await openSftp(conn);
                await mapLimit(upload, 4, async (name) => {
                    await new Promise((resolve, reject) => sftp.writeFile(`${REMOTE_BACK_REPO}/${name}`, entries[name].buffer, (error) => (error ? reject(error) : resolve())));
                    if (entries[name].mode & 0o111) {
                        await exec(conn, `chmod ${entries[name].mode.toString(8)} ${shq(`${REMOTE_BACK_REPO}/${name}`)}`);
                    }
                    console.log('  ↑ ' + name);
                });
            }
            if (remove.length) {
                await exec(conn, 'rm -f -- ' + remove.map((name) => shq(`${REMOTE_BACK_REPO}/${name}`)).join(' '));
            }
            const after = await remoteHashes(conn);
            const missing = Object.keys(localHashes).filter((name) => after[name] !== localHashes[name]);
            const extra = Object.keys(after).filter((name) => !Object.prototype.hasOwnProperty.call(localHashes, name));
            if (missing.length || extra.length) {
                throw new Error(`上传后 hash 校验失败：缺/不一致 ${missing.length} 个，远端多余 ${extra.length} 个`);
            }
            console.log(`上传后校验通过：${files.length} 个文件与本地一致。`);
        } else {
            console.log('云端工作区已与本地一致，无需上传。');
        }

        const childArgs = ['--backend-runtime-only'];
        if (skipSmoke) childArgs.push('--skip-smoke', '--skip-canary');
        if (!runChild(childArgs)) throw new Error('后端运行时同步 / 冒烟 / 金丝雀未通过');
        console.log(`\n后端预览部署成功：${version}（本地工作区未 push 也可以；之后记得 commit + push + npm run release:sync）。`);
        if (repoBackup) console.log('工作区回滚备份：' + repoBackup);
    } catch (error) {
        console.error('\n后端预览部署失败：' + String(error?.message || error));
        if (!noRollback && changed && repoBackup) {
            try {
                console.error('正在恢复云端后端工作区备份...');
                await restoreRepoBackup(conn, repoBackup);
                console.error('已恢复工作区；正在把旧版本重新同步进运行时...');
                const rolled = runChild(['--backend-runtime-only', '--skip-smoke', '--skip-canary']);
                console.error(rolled ? '运行时已恢复到旧版本。' : '运行时回滚未完成，请手动处理。');
            } catch (rollbackError) {
                console.error('回滚失败：' + String(rollbackError?.message || rollbackError));
                console.error('请手动从备份恢复：' + repoBackup);
            }
        }
        process.exitCode = 1;
    } finally {
        try { sftp?.end(); } catch { /* ignore */ }
        try { conn.end(); } catch { /* ignore */ }
    }
})().catch((error) => {
    console.error('deploy-backend 错误：' + (error?.stack || error));
    process.exit(1);
});
