// 主页分组回归夹具：node test/home-harness.mjs [url]
// 前提：本地酒馆在跑（默认 http://127.0.0.1:8000/），小美化集已安装且「主页按角色分组」可用。
// 会临时改设置（开启/置顶），结束前还原；不删除任何聊天。
import fs from 'node:fs';

async function loadPlaywright() {
    try { return await import('playwright'); } catch { /* 继续找 */ }
    const fallback = process.env.STMD_PLAYWRIGHT || 'file:///D:/AI/Work/ssh/node_modules/playwright/index.js';
    try {
        const mod = await import(fallback);
        return mod.default ?? mod;
    } catch (error) {
        console.error('找不到 playwright：设 STMD_PLAYWRIGHT 指向它的入口，或在装有 playwright 的环境里跑。');
        console.error(String(error.message || error));
        process.exit(3);
    }
}
const { chromium } = await loadPlaywright();

const URL = process.argv[2] || 'http://127.0.0.1:8000/';
const CHROME = 'D:/chrome-win/chrome.exe';

const results = [];
const check = (name, ok, detail = '') => {
    results.push(ok);
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

const browser = await chromium.launch(fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : { channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message.slice(0, 140)));

try {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(9000);

    const hasModule = await page.evaluate(() => !!window.__stmdFolders);
    if (!hasModule) {
        console.error('夹具前提不满足：主页分组模块未暴露（扩展是否已安装/启用？）');
        process.exit(2);
    }

    // 起始状态：确保开启（记下原值，结束还原）
    const original = await page.evaluate(() => {
        const mod = window.__stmdFolders;
        const s = mod.getSettings();
        const snapshot = { enabled: s.enabled, pinnedFolders: (s.pinnedFolders || []).slice() };
        if (!s.enabled) { s.enabled = true; mod.save(); mod.refresh(); }
        return snapshot;
    });
    await page.waitForTimeout(1800);

    const snap = () => page.evaluate(() => {
        const list = document.querySelector('.welcomePanel .recentChatList');
        const mod = window.__stmdFolders;
        const heads = list ? [...list.querySelectorAll('.stmd-folder-head')] : [];
        return {
            heads: heads.length,
            built: list?.dataset?.stmdBuilt ?? null,
            openFolders: list ? list.querySelectorAll('.stmd-folder-body.stmd-open').length : 0,
            pinnedFolders: (mod?.getSettings?.().pinnedFolders || []).slice(0, 3),
        };
    });

    const s0 = await snap();
    check('主页显示文件夹', s0.heads > 0, `heads=${s0.heads}`);
    check('已构建标记存在', s0.built === '1');

    await page.evaluate(() => document.querySelector('.stmd-folder-head')?.click());
    await page.waitForTimeout(1200);
    const s1 = await snap();
    check('展开后出现打开状态', s1.openFolders >= 1, `open=${s1.openFolders}`);

    const rows = await page.evaluate(() => {
        const body = document.querySelector('.stmd-folder-body.stmd-open');
        return body ? body.querySelectorAll('.recentChat').length : -1;
    });
    check('展开后按页填充聊天行', rows > 0 && rows <= 25, `rows=${rows}`);

    await page.evaluate(() => document.querySelector('.stmd-folder-head')?.click());
    await page.waitForTimeout(800);
    const s2 = await snap();
    check('再次点击可折叠', s2.openFolders === 0, `open=${s2.openFolders}`);

    const beforePin = await page.evaluate(() => (window.__stmdFolders.getSettings().pinnedFolders || []).slice());
    await page.evaluate(() => document.querySelector('.stmd-folder-head')?.querySelector('.stmd-folder-pin')?.click());
    await page.waitForTimeout(900);
    const afterPin = await page.evaluate(() => (window.__stmdFolders.getSettings().pinnedFolders || []).slice());
    check('置顶按钮会写入设置', JSON.stringify(beforePin) !== JSON.stringify(afterPin),
        `before=${JSON.stringify(beforePin)} after=${JSON.stringify(afterPin)}`);
    await page.evaluate((target) => {
        const mod = window.__stmdFolders;
        mod.getSettings().pinnedFolders = target;
        mod.save();
        mod.refresh();
    }, beforePin);
    await page.waitForTimeout(900);

    await page.evaluate(() => {
        const mod = window.__stmdFolders;
        mod.getSettings().enabled = false;
        mod.refresh();
    });
    await page.waitForTimeout(1200);
    const off = await page.evaluate(() => {
        const list = document.querySelector('.welcomePanel .recentChatList');
        return {
            heads: list ? list.querySelectorAll('.stmd-folder-head').length : -1,
            built: list?.dataset?.stmdBuilt ?? null,
        };
    });
    check('关掉开关后还原原生列表', off.heads === 0, `heads=${off.heads} built=${off.built}`);

    await page.evaluate(() => {
        const mod = window.__stmdFolders;
        mod.getSettings().enabled = true;
        mod.refresh();
    });
    const s4 = await (async () => {
        const deadline = Date.now() + 3000;
        let last = await snap();
        while (Date.now() < deadline && last.heads === 0) { await page.waitForTimeout(150); last = await snap(); }
        await page.waitForTimeout(300);
        return snap();
    })();
    check('重新打开后文件夹恢复', s4.heads > 0, `heads=${s4.heads}`);

    // 还原初始置顶（夹具不改「是否开启」：它只验证开启状态下的行为）
    await page.evaluate((snap0) => {
        const mod = window.__stmdFolders;
        const s = mod.getSettings();
        s.enabled = true;
        s.pinnedFolders = snap0.pinnedFolders;
        mod.save();
        mod.refresh();
    }, original);
    await page.waitForTimeout(1200);

    check('无页面脚本错误', errs.length === 0, errs.slice(0, 2).join(' | '));
} finally {
    await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
