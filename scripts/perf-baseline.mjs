#!/usr/bin/env node
/**
 * 云酒馆启动耗时基线（正式脚本；替代临时 Playwright 脚本）。
 *
 * 用法：
 *   npm run perf:baseline                              # 当前 manifest 版本，3 次新 context（冷缓存），英文
 *   npm run perf:baseline -- --label 1.19.72 --runs 5 --locale zh
 *   npm run perf:baseline -- --out D:/AI/Work/tmp/perf.json
 *   npm run perf:baseline -- --expect-version 1.19.71 --label 1.19.71-old   # 临时放旧版做 A/B 时用
 *
 * 凭据/目标同 smoke-cloud.mjs：STMD_SMOKE_USER / STMD_SMOKE_PASS 或 D:/ZhuSun/资源/77.txt；
 * STMD_SMOKE_BASE_URL 默认 https://zhusunnode.com。
 *
 * 每次新 context 清掉 stmd.boot.* 历史 -> 页面重新走一遍真实启动；等 Boot 面板自己算出的
 * welcomeMs（能看到东西）和 settledMs（完全稳定）落盘后，取本次记录。
 * 同时记录导航时间、扩展资源请求数与传输字节，方便解释变化来自哪里。
 * 不设置 CPU/网络限速（保留真实网络波动；至少跑 3 次取中位数）。
 */
import { writeFileSync } from 'node:fs';
import { launchBrowser, loginAndGetState, newAppContext, readCredentials, baseUrl, localVersion } from './cloud-helpers.mjs';

const args = process.argv.slice(2);
const valueOf = (flag, fallback) => {
    const at = args.indexOf(flag);
    return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const runsCount = Math.max(1, Math.min(10, Number.parseInt(valueOf('--runs', '3'), 10) || 3));
const locale = valueOf('--locale', 'en-us');
const label = valueOf('--label', localVersion());
const outFile = valueOf('--out', '');
const version = valueOf('--expect-version', localVersion());
const base = baseUrl();

const median = (values) => {
    const list = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    if (!list.length) return null;
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : Math.round((list[mid - 1] + list[mid]) / 2);
};
const summarize = (values) => {
    const list = values.filter((v) => Number.isFinite(v));
    return { median: median(list), min: list.length ? Math.min(...list) : null, max: list.length ? Math.max(...list) : null };
};

async function oneRun(browser, storageState, index) {
    const context = await newAppContext(browser, storageState, { language: locale, clearBoot: true, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 240)));
    try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.waitForFunction((expected) => window.__STMD_VERSION__ === expected, version, { timeout: 90000 });
        await page.waitForFunction(() => {
            try {
                const runs = JSON.parse(localStorage.getItem('stmd.boot.runs') || '[]');
                return Array.isArray(runs) && runs[0] && runs[0].welcomeMs > 0 && runs[0].settledMs > 0;
            } catch { return false; }
        }, null, { timeout: 130000 });
        const data = await page.evaluate(() => {
            const nav = performance.getEntriesByType('navigation')[0];
            return {
                version: window.__STMD_VERSION__,
                runs: JSON.parse(localStorage.getItem('stmd.boot.runs') || '[]'),
                timeline: JSON.parse(localStorage.getItem('stmd.boot.timeline') || 'null'),
                navigation: nav ? {
                    domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
                    loadEventEnd: Math.round(nav.loadEventEnd),
                    responseEnd: Math.round(nav.responseEnd),
                } : null,
                resources: performance.getEntriesByType('resource')
                    .filter((entry) => entry.name.includes('/ST-Model-Display/'))
                    .map((entry) => ({
                        path: entry.name.split('/ST-Model-Display/')[1] || '',
                        start: Math.round(entry.startTime),
                        end: Math.round(entry.responseEnd),
                        transfer: entry.transferSize || 0,
                        encoded: entry.encodedBodySize || 0,
                    })),
            };
        });
        const boot = data.runs[0] || {};
        const extensionRequests = data.resources.map((r) => r.path);
        const transferBytes = data.resources.reduce((sum, r) => sum + (r.transfer || 0), 0);
        const result = {
            index: index + 1,
            at: boot.at || null,
            version: data.version,
            welcomeMs: Math.round(boot.welcomeMs || 0),
            settledMs: Math.round(boot.settledMs || 0),
            totalMs: Math.round(boot.totalMs || 0),
            extensionLoadedAt: Math.round(data.timeline?.loadedAt || 0),
            welcomeAfterLoadMs: Math.max(0, Math.round((boot.welcomeMs || 0) - (data.timeline?.loadedAt || 0))),
            settledAfterLoadMs: Math.max(0, Math.round((boot.settledMs || 0) - (data.timeline?.loadedAt || 0))),
            navigation: data.navigation,
            timeline: data.timeline,
            extensionRequests,
            resources: data.resources,
            requestCount: extensionRequests.length,
            transferKB: Math.round(transferBytes / 1024),
            errors,
        };
        console.log(`  run ${index + 1}: welcome=${result.welcomeMs}ms settled=${result.settledMs}ms total=${result.totalMs}ms req=${result.requestCount} transfer=${result.transferKB}KB${errors.length ? ' ERR=' + errors[0] : ''}`);
        return result;
    } finally {
        await context.close();
    }
}

(async () => {
    const browser = await launchBrowser();
    try {
        const creds = readCredentials();
        const storageState = await loginAndGetState(browser, creds);
        console.log(`启动耗时基线：label=${label} version=${version} locale=${locale} runs=${runsCount} base=${base}`);
        const runs = [];
        for (let i = 0; i < runsCount; i += 1) runs.push(await oneRun(browser, storageState, i));
        const summary = {
            label,
            version,
            locale,
            baseUrl: base,
            runs: runsCount,
            welcomeMs: summarize(runs.map((r) => r.welcomeMs)),
            settledMs: summarize(runs.map((r) => r.settledMs)),
            extensionLoadedAt: summarize(runs.map((r) => r.extensionLoadedAt)),
            welcomeAfterLoadMs: summarize(runs.map((r) => r.welcomeAfterLoadMs)),
            settledAfterLoadMs: summarize(runs.map((r) => r.settledAfterLoadMs)),
            bootFinishMs: summarize(runs.map((r) => r.totalMs)),
            domContentLoaded: summarize(runs.map((r) => r.navigation?.domContentLoaded)),
            loadEventEnd: summarize(runs.map((r) => r.navigation?.loadEventEnd)),
            requestCount: summarize(runs.map((r) => r.requestCount)),
            transferKB: summarize(runs.map((r) => r.transferKB)),
        };
        const payload = { summary, runs };
        console.log('\n' + JSON.stringify(summary, null, 2));
        if (outFile) {
            writeFileSync(outFile, JSON.stringify(payload, null, 2) + '\n');
            console.log(`已写入 ${outFile}`);
        }
        if (runs.some((r) => r.errors.length)) process.exitCode = 1;
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error('PERF ERROR：' + (error?.stack || error));
    process.exit(1);
});
