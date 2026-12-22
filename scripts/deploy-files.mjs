/**
 * deploy-cloud / deploy-backend 共用的文件对账、备份与恢复。
 * 只做管道：本地 tracked+untracked、远端 sha256、备份 tar、恢复 tar。
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { shq, exec } from './ssh-cloud.mjs';

// 部署目录是公开的扩展/仓库目录：像 .env / 私钥 / 凭据文件这类东西不该被自动镜像上去。
const SENSITIVE_BASENAME = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|77\.txt|.*\.(?:pem|key|p12|pfx|kdbx|keystore))$/i;

export function localRepoFiles(repo) {
    const tracked = execFileSync('git', ['-C', repo, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    const untracked = execFileSync('git', ['-C', repo, 'ls-files', '--others', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).split('\0');
    const files = [...new Set([...tracked, ...untracked])]
        .filter((name) => {
            if (!name || name.startsWith('.git/')) return false;
            try {
                const stat = lstatSync(path.join(repo, name));
                return stat.isFile() && !stat.isSymbolicLink();
            } catch { return false; }
        })
        .sort();
    const sensitive = files.filter((name) => SENSITIVE_BASENAME.test(path.posix.basename(name)));
    if (sensitive.length) {
        throw new Error('检测到疑似敏感文件，拒绝部署：' + sensitive.slice(0, 8).join(', ') + '（请 gitignore/移出仓库，不要上传公开目录）');
    }
    return files;
}

export function hashFile(file) {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export async function remoteFileHashes(conn, root) {
    await exec(conn, `mkdir -p ${shq(root)}`);
    const result = await exec(conn, `cd ${shq(root)} && find . -type f ! -path './.git/*' -print0 | sort -z | xargs -0 -r sha256sum`);
    const out = {};
    for (const line of result.stdout.split('\n')) {
        if (!line.trim()) continue;
        const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line);
        if (!match) throw new Error('无法解析远端 sha256 输出：' + line.slice(0, 160));
        const name = match[2].replace(/^\.\//, '');
        if (!name.startsWith('.git/')) out[name] = match[1];
    }
    return out;
}

export function diffFileHashes(localHashes, remoteHashes) {
    const upload = Object.keys(localHashes).filter((name) => remoteHashes[name] !== localHashes[name]);
    const remove = Object.keys(remoteHashes).filter((name) => !Object.prototype.hasOwnProperty.call(localHashes, name));
    return { upload, remove };
}

export function backupStamp() {
    return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
}

export function backupName(prefix, version) {
    return `${prefix}-${backupStamp()}-v${String(version || 'unknown').replace(/[^0-9A-Za-z._-]/g, '_')}.tar.gz`;
}

export async function backupRemoteDir(conn, root, backupFile) {
    await exec(conn, `mkdir -p ${shq(path.posix.dirname(backupFile))} && tar -czf ${shq(backupFile)} -C ${shq(root)} --exclude=.git .`);
    return backupFile;
}

export async function restoreRemoteDir(conn, root, backupFile) {
    await exec(conn, `find ${shq(root)} -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf -- {} + && tar -xzf ${shq(backupFile)} -C ${shq(root)}`);
}
