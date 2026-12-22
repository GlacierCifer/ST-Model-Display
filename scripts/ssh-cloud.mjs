/**
 * 云服务器 SSH/SFTP 共用工具（开发脚本用，不进酒馆 bundle）。
 * 凭据从 D:/ZhuSun/资源/77.txt 或环境变量现读，绝不写日志。
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ssh2 from 'ssh2';
import { DEFAULT_CREDS_FILE } from './cloud-helpers.mjs';

export const shq = (value) => "'" + String(value).replace(/'/g, "'\\''") + "'";

export function readSshConfig() {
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

export function connectSsh() {
    const { Client } = ssh2;
    return new Promise((resolve, reject) => {
        const client = new Client();
        client.once('ready', () => resolve(client)).once('error', reject);
        const config = readSshConfig();
        client.connect({
            host: config.host,
            port: Number(process.env.STMD_SSH_PORT || 22),
            username: config.user,
            readyTimeout: 20000,
            ...config.auth,
        });
    });
}

export function exec(conn, command, { allowFail = false } = {}) {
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

export function openSftp(conn) {
    return new Promise((resolve, reject) => conn.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))));
}

export function putFile(sftp, local, remote) {
    return new Promise((resolve, reject) => sftp.fastPut(local, remote, (error) => (error ? reject(error) : resolve())));
}

export async function mapLimit(items, limit, fn) {
    let index = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (index < items.length) {
            const current = items[index++];
            await fn(current);
        }
    });
    await Promise.all(workers);
}
