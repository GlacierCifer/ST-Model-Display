#!/usr/bin/env node
/**
 * 酒馆升级后的兼容性金丝雀（只读，不改任何东西）。
 *
 *   npm run compat:canary
 *
 * 适合在酒馆本体升级后 / 每次发布收尾时跑：
 *   - 读取云端实际酒馆版本（/root/SillyTavern-1.19.1/package.json）和补丁开关；
 *   - 登录云酒馆，用当前会话调后端 /patches、/patches/mode；
 *   - 任一组补丁有 supported=false / unsupported、conflict、missing、partial → 报错；
 *   - 开关里启用的补丁，后端必须报 applied（或 official-fixed），且物化模式必须是 materialized；
 *   - 物化状态里不能出现 modified / unmanaged / missing 文件（酒馆升级冲掉/改了补丁源码时能立刻发现）。
 * 只读，不会触发 reconcile、不会重启、不会改写补丁。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    launchBrowser, loginAndGetState, newAppContext, readCredentials, baseUrl,
} from './cloud-helpers.mjs';
import { connectSsh, exec } from './ssh-cloud.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ST_ROOT = process.env.STMD_REMOTE_ST_ROOT || '/root/SillyTavern-1.19.1';
const BACKEND_ROOT = process.env.STMD_REMOTE_BACKEND_ROOT || '/opt/tavern-tools';
const GROUPS = ['ios', 'perf', 'logo'];
let failed = 0;
let seenStVersion = '';
const check = (name, ok, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

async function readCloudState(conn) {
    const pkg = JSON.parse((await exec(conn, `cat ${ST_ROOT}/package.json`)).stdout || '{}');
    let enabled = [];
    const stateRaw = (await exec(conn, `cat ${BACKEND_ROOT}/state/patches.json`, { allowFail: true })).stdout.trim();
    if (stateRaw) {
        try {
            const state = JSON.parse(stateRaw);
            enabled = Object.entries(state).filter(([, value]) => value === true).map(([id]) => id);
        } catch { /* 状态文件写坏也由后续兜底 */ }
    }
    return { stVersionOnDisk: String(pkg.version || '').trim(), enabled };
}

async function main() {
    const conn = await connectSsh();
    let browser = null;
    try {
        const disk = await readCloudState(conn);
        seenStVersion = disk.stVersionOnDisk;
        console.log(`云端酒馆版本（磁盘）：${disk.stVersionOnDisk || '?'}；补丁开关启用：${disk.enabled.length} 个`);
        browser = await launchBrowser();
        const creds = readCredentials();
        const state = await loginAndGetState(browser, creds);
        const context = await newAppContext(browser, state, { language: 'en-us' });
        const page = await context.newPage();
        page.setDefaultTimeout(180000);
        await page.goto(baseUrl() + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.waitForFunction(() => window.__STMD_VERSION__, null, { timeout: 90000 });

        const data = await page.evaluate(async (groups) => {
            const headers = await SillyTavern.getContext().getRequestHeaders();
            const out = { groups: {}, mode: null };
            for (const group of groups) {
                const response = await fetch(`/api/plugins/tavern-tools/patches?group=${group}`, { headers });
                const body = await response.json().catch(() => null);
                out.groups[group] = {
                    status: response.status,
                    ok: body?.ok,
                    stVersion: body?.stVersion || '',
                    version: body?.version || '',
                    materialized: body?.materialized,
                    patches: Array.isArray(body?.patches) ? body.patches : [],
                };
            }
            const modeRes = await fetch('/api/plugins/tavern-tools/patches/mode', { headers });
            const modeBody = await modeRes.json().catch(() => null);
            out.mode = modeBody ? {
                status: modeRes.status,
                ok: modeBody.ok,
                mode: modeBody.mode,
                summary: modeBody.summary,
                stVersion: modeBody.stVersion,
                version: modeBody.version,
            } : { status: modeRes.status };
            return out;
        }, GROUPS);

        const all = [];
        const versions = new Set();
        for (const group of GROUPS) {
            const info = data.groups[group];
            check(`/patches?group=${group} 可读取`, info?.status === 200 && info?.ok === true, `status=${info?.status}`);
            if (!info) continue;
            versions.add(info.stVersion);
            for (const patch of info.patches) all.push({ ...patch, group });
        }
        const stVersion = [...versions].find(Boolean) || '';
        check('后端报告的 ST 版本 = 磁盘实际版本', Boolean(stVersion) && stVersion === disk.stVersionOnDisk, `api=${stVersion || '?'} disk=${disk.stVersionOnDisk || '?'}`);
        check('三组补丁都有内容', GROUPS.every((group) => (data.groups[group]?.patches?.length || 0) > 0), GROUPS.map((g) => `${g}=${data.groups[g]?.patches?.length || 0}`).join(' '));
        // 官方已经修掉的补丁（official-fixed）允许不在 supports 已审计区间里，不算未兼容。
        const unsupported = all.filter((p) => p.status === 'unsupported' || (p.supported === false && p.status !== 'official-fixed'));
        check('没有 unsupported / 未审计兼容的补丁（official-fixed 除外）', unsupported.length === 0,
            unsupported.map((p) => `${p.id}:${p.status}`).slice(0, 10).join(', '));
        const badStates = all.filter((p) => ['conflict', 'unknown', 'partial', 'missing'].includes(p.status));
        check('没有 conflict / unknown / partial / missing 补丁', badStates.length === 0, badStates.map((p) => `${p.id}:${p.status}`).slice(0, 10).join(', '));

        const byId = new Map(all.map((p) => [p.id, p]));
        const enabledMissing = disk.enabled.filter((id) => !byId.has(id));
        const enabledNotApplied = disk.enabled
            .map((id) => byId.get(id))
            .filter((p) => p && !['applied', 'official-fixed'].includes(p.status));
        check('启用开关里的补丁都对应到当前列表', enabledMissing.length === 0, enabledMissing.slice(0, 10).join(', '));
        check('启用的补丁状态都是 applied / official-fixed', enabledNotApplied.length === 0, enabledNotApplied.map((p) => `${p.id}:${p.status}`).slice(0, 10).join(', '));

        const mode = data.mode || {};
        check('/patches/mode 可读取且 ST 版本一致', mode.status === 200 && mode.ok === true && mode.stVersion === disk.stVersionOnDisk, `status=${mode.status} mode=${mode.mode || '?'} st=${mode.stVersion || '?'}`);
        if (disk.enabled.length > 0) {
            const summary = mode.summary || {};
            check('有启用的补丁时必须处于 materialized 模式', mode.mode === 'materialized', `mode=${mode.mode || '?'} summary=${JSON.stringify(summary)}`);
            check('物化文件没有 modified / unmanaged / missing', !summary.modified && !summary.unmanaged && !summary.missing, JSON.stringify(summary));
        }
        const statuses = {};
        for (const p of all) statuses[p.status] = (statuses[p.status] || 0) + 1;
        console.log(`  ST ${stVersion} · 后端 ${data.groups.ios?.version || '?'} · 补丁 ${all.length} 个（${Object.entries(statuses).map(([k, v]) => `${k} ${v}`).join(', ')}）· 开关启用 ${disk.enabled.length} 个 · 物化 ${JSON.stringify(mode.summary || {})}`);
        await context.close();
    } finally {
        try { await browser?.close(); } catch { /* ignore */ }
        try { conn.end(); } catch { /* ignore */ }
    }
    if (failed) {
        console.error(`\nCOMPAT FAIL：酒馆 ${seenStVersion || '?'} 有 ${failed} 项兼容性问题（只读检查，未改动任何文件）。`);
        process.exit(1);
    }
    console.log('\nCOMPAT OK：酒馆版本在审计范围内，启用的补丁都已物化且没有冲突。');
}

main().catch((error) => {
    console.error('COMPAT ERROR：' + (error?.stack || error));
    process.exit(1);
});
