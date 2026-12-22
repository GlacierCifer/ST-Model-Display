#!/usr/bin/env node
/**
 * 一键部署云酒馆前端（开发机脚本，不上传凭据、不进 bundle）。
 *
 * 用法：
 *   npm run deploy:cloud                 # 本地验证 → 上传差量/删远端多余文件 → 云上冒烟（失败自动回滚）
 *   npm run deploy:cloud -- --dry-run     # 只列将要上传/删除的文件，不动云
 *   npm run deploy:cloud -- --skip-verify # 已跑过验证时跳过本地验证（更快）
 *   npm run deploy:cloud -- --no-smoke    # 不上传后冒烟（不推荐）
 *   npm run deploy:cloud -- --no-rollback # 冒烟失败时不自动回滚（排障用）
 *
 * 依赖：ssh2（devDependency）；凭据从 D:/ZhuSun/资源/77.txt 现读，也可用
 *   STMD_SSH_HOST / STMD_SSH_USER / STMD_SSH_PASSWORD / STMD_SSH_KEY、STMD_CREDS_FILE 覆盖。
 * 目标扩展目录可用 STMD_REMOTE_ROOT 覆盖；备份放在 /root/stmd-deploy-backups/。
 *
 * 和旧版临时 ssh_put 的区别：
 *   - 按 sha256 对比，只传变了/新增的文件；
 *   - 会自动创建远程目录、删除本地已不存在的远端文件（旧 chunk 不再堆积）；
 *   - 改之前先把当前远端打包备份；上传后校验 hash；smoke 失败自动回滚；
 *   - 上传内容 = 本地 git tracked + untracked（不含 .git / node_modules），和仓库整体保持一致。
 */
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ssh2 from 'ssh2';
import { DEFAULT_CREDS_FILE } from './cloud-helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE_ROOT = process.env.STMD_REMOTE_ROOT || '/root/SillyTavern-1.19.1/data/default-user/extensions/ST-Model-Display';
const REMOTE_BACKUP_DIR = process.env.STMD_REMOTE_BACKUP_DIR || '/root/stmd-deploy-backups';
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const dryRun = has('--dry-run');
const skipVerify = has('--skip-verify');
const noSmoke = has('--no-smoke');
const noRollback = has('--no-rollback');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

const shq = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";
const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const hashOf = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function readSshConfig() {
    let host = process.env.STMD_SSH_HOST || process.env.SSH_HOST || '';
    let user = process.env.STMD_SSH_USER || process.env.SSH_USER || '';
    let password = process.env.STMD_SSH_PASSWORD || process.env.SSH_PASSWORD || '';
    if (!host || !user || !password) {
        const file = process.env.STMD_CREDS_FILE || DEFAULT_CREDS_FILE;
        let text;
        try { text = readFileSync(file, 'utf8'); } catch (error) {
            throw new Error(`读不到 SSH 凭据：设 STMD_SSH_HOST / STMD_SSH_USER / STMD_SSH_KEY，或用 STMD_CREDS_FILE（${error.message}）`);
        }
        host = host || /服务器公网ip[:：]\s*([^\s]+)/.exec(text)?.[1] || '';
        user = user || /用户名[:：]\s*(\S+)/.exec(text)?.[1] || '';
        password = password || /密码[:：]\s*(\S+)/.exec(text)?.[1] || '';
    }
    if (!host || !user) throw new Error('SSH 配置缺 主机名/用户名');
    const keyPath = process.env.STMD_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519');
    const auth = existsSync(keyPath) ? { privateKey: readFileSync(keyPath) } : { password };
    if (!existsSync(keyPath) && !password) throw new Error('找不到 SSH 私钥，也没有密码');
    return { host, user, auth };
}

function connectSsh() {
    const { Client } = ssh2;
    return new Promise((resolve, reject) => {
        const client = new Client();
        client.once('ready', () => resolve(client)).once('error', reject);
        const config = readSshConfig();
        client.connect({ host: config.host, port: Number(process.env.STMD_SSH_PORT || 22), username: config.user, readyTimeout: 20000, ...config.auth });
    });
}

function exec(conn, command, { allowFail = false } = {}) {
    return new Promise((resolve, reject) => {
        conn.exec(command, (error, stream) => {
            if (error) return reject(error);
            let stdout = '';
            let stderr = '';
            stream.on('data', (chunk) => { stdout += chunk; });
            stream.stderr.on('data', (chunk) => { stderr += chunk; });
            stream.on('close', (code) => {
                const result = { code: code ?? -1, stdout, stderr };
                if (result.code !== 0 && !allowFail) {
                    reject(new Error(`远程命令失败（exit ${result.code}）：\n${command}\n${stderr.trim().slice(0, 1200)}`));
                } else resolve(result);
            });
        });
    });
}

function openSftp(conn) {
    return new Promise((resolve, reject) => conn.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))));
}

function putFile(sftp, local, remote) {
    return new Promise((resolve, reject) => sftp.fastPut(local, remote, (error) => (error ? reject(error) : resolve())));
}

async function mapLimit(items, limit, fn) {
    let index = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (index < items.length) {
            const current = items[index++];
            await fn(current);
        }
    });
    await Promise.all(workers);
}

function localFiles() {
    const tracked = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    const untracked = execFileSync('git', ['-C', ROOT, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    return [...new Set([...tracked, ...untracked])]
        .filter((name) => name && !name.startsWith('.git/') && existsSync(path.join(ROOT, name)))
        .sort();
}

async function remoteHashes(conn) {
    await exec(conn, `mkdir -p ${shq(REMOTE_ROOT)}`);
    const command = `cd ${shq(REMOTE_ROOT)} && find . -type f ! -path './.git/*' -print0 | sort -z | xargs -0 -r sha256sum`;
    const result = await exec(conn, command);
    const out = {};
    for (const line of result.stdout.split('\n')) {
        if (!line.trim()) continue;
        const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
        if (!match) throw new Error('无法解析远端 sha256 输出：' + line.slice(0, 160));
        let name = match[2].replace(/^\.\//, '');
        if (name.startsWith('.git/')) continue;
        out[name] = match[1];
    }
    return out;
}

function changedFiles(localHashes, remote) {
    const upload = [];
    for (const name of Object.keys(localHashes)) {
        if (remote[name] !== localHashes[name]) upload.push(name);
    }
    const remove = Object.keys(remote).filter((name) => !Object.prototype.hasOwnProperty.call(localHashes, name));
    return { upload, remove };
}

async function restoreBackup(conn, backupFile) {
    const command = `find ${shq(REMOTE_ROOT)} -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf -- {} + && tar -xzf ${shq(backupFile)} -C ${shq(REMOTE_ROOT)}`;
    await exec(conn, command);
}

(async () => {
    const startedAt = Date.now();
    if (!skipVerify) {
        console.log('── 本地验证 ──');
        const verify = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-local.mjs')], { cwd: ROOT, stdio: 'inherit' });
        if (verify.status !== 0) {
            console.error('\n本地验证未通过，未部署。');
            process.exit(1);
        }
    }

    const files = localFiles();
    const localHashes = {};
    for (const name of files) localHashes[name] = hashOf(path.join(ROOT, name));

    console.log(`\n连接云服务器（目标 ${REMOTE_ROOT}）...`);
    const conn = await connectSsh();
    let backupFile = '';
    let deployed = false;
    let sftp = null;
    try {
        const remote = await remoteHashes(conn);
        const { upload, remove } = changedFiles(localHashes, remote);
        const unchanged = files.length - upload.length;
        console.log(`本地 ${files.length} 个文件；远端 ${Object.keys(remote).length} 个；待上传 ${upload.length}、跳过 ${unchanged}、待删除 ${remove.length}。`);
        if (upload.length) console.log('  上传：' + upload.slice(0, 30).join(', ') + (upload.length > 30 ? ` …（共 ${upload.length} 个）` : ''));
        if (remove.length) console.log('  删除：' + remove.slice(0, 30).join(', ') + (remove.length > 30 ? ` …（共 ${remove.length} 个）` : ''));

        if (dryRun) {
            console.log('\n[dry-run] 未改动云上文件。');
            return;
        }

        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
        backupFile = `${REMOTE_BACKUP_DIR}/front-${stamp}-v${String(manifest.version || 'unknown').replace(/[^0-9A-Za-z._-]/g, '_')}.tar.gz`;
        if (upload.length || remove.length) {
            await exec(conn, `mkdir -p ${shq(REMOTE_BACKUP_DIR)} && tar -czf ${shq(backupFile)} -C ${shq(REMOTE_ROOT)} --exclude=.git .`);
            console.log('已备份远端：' + backupFile);
            deployed = true;
        }

        // 上传（目录先建好）
        if (upload.length) {
            const dirs = [...new Set(upload.map((name) => path.posix.dirname(name)).filter((dir) => dir !== '.'))];
            if (dirs.length) await exec(conn, 'mkdir -p ' + dirs.map((dir) => shq(`${REMOTE_ROOT}/${dir}`)).join(' '));
            sftp = await openSftp(conn);
            await mapLimit(upload, 4, async (name) => {
                await putFile(sftp, path.join(ROOT, name), `${REMOTE_ROOT}/${name}`);
                console.log('  ↑ ' + name);
            });
        }
        // 删除本地已不存在的远端文件（旧 chunk、旧脚本等）
        if (remove.length) {
            await exec(conn, 'rm -f -- ' + remove.map((name) => shq(`${REMOTE_ROOT}/${name}`)).join(' '));
        }
        // 如果只是改文件数/校验，任何变更都标记 deployed；backupFile 存在才回滚。
        const after = await remoteHashes(conn);
        const { upload: missing, remove: extra } = changedFiles(localHashes, after);
        if (missing.length || extra.length) {
            throw new Error(`上传后 hash 校验失败：缺/不一致 ${missing.length} 个（${missing.slice(0, 5).join(', ')}），远端多余 ${extra.length} 个（${extra.slice(0, 5).join(', ')}）`);
        }
        console.log(`上传后校验通过：${Object.keys(localHashes).length} 个文件全部一致。`);

        if (!noSmoke) {
            console.log('\n── 云上冒烟 ──');
            const smoke = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'smoke-cloud.mjs')], { cwd: ROOT, stdio: 'inherit' });
            if (smoke.status !== 0) throw new Error('云上冒烟未通过');
        }
        console.log(`\n部署成功：${manifest.version}；上传 ${upload.length}、删除 ${remove.length}、跳过 ${unchanged}；耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s。`);
        if (backupFile) console.log('回滚备份：' + backupFile);
    } catch (error) {
        console.error('\n部署失败：' + String(error?.message || error));
        if (deployed && backupFile && !noRollback) {
            console.error('正在自动回滚远端...');
            try {
                await restoreBackup(conn, backupFile);
                console.error('已回滚到：' + backupFile + '（备份保留，未删除）');
            } catch (rollbackError) {
                console.error('自动回滚失败：' + String(rollbackError?.message || rollbackError));
                console.error('请手动用备份恢复：' + backupFile);
            }
        } else if (deployed) {
            console.error('未自动回滚（--no-rollback 或没有备份）；备份：' + backupFile);
        } else {
            console.error('远端未改动。');
        }
        process.exitCode = 1;
    } finally {
        try { sftp?.end(); } catch { /* ignore */ }
        try { conn.end(); } catch { /* ignore */ }
    }
})().catch((error) => {
    console.error('deploy-cloud 错误：' + (error?.stack || error));
    process.exit(1);
});
