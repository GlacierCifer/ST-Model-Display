#!/usr/bin/env node
/**
 * 云酒馆小美化集验收（正式脚本，替代 D:/AI/Work/tmp 里的临时 verify 脚本）。
 *
 * 用法：
 *   npm run smoke:cloud              # 默认中英文都跑
 *   npm run smoke:cloud -- --locale en
 *   npm run smoke:cloud -- --locale zh
 *   npm run smoke:cloud -- --backend-version 0.8.104   # 顺带核对后端 /status 版本（也可用 STMD_EXPECT_BACKEND_VERSION）
 *
 * 凭据：STMD_SMOKE_USER / STMD_SMOKE_PASS；或用 STMD_CREDS_FILE 指向文件（默认 D:/ZhuSun/资源/77.txt）。
 * 目标：STMD_SMOKE_BASE_URL（默认 https://zhusunnode.com）。
 * 依赖：开发机上的 playwright（test/playwright-loader.mjs 会找本机 Edge/Chrome）。
 *
 * 检查项（每个 locale 独立 context，互不影响缓存与语言）：
 *   1. 云上版本 == 本地 manifest.version；扩展根目录正确
 *   2. 只请求当前语言的 locales/<locale>.json，不发另一语言、不发旧 devtools.js
 *   3. t() 的 count 复数在当前语言下正确
 *   4. 打开「测试中」显示页：Beta 按需 chunk 加载成功、补丁列表有内容、文案区中文检查
 *   5. 勾选「启用开发工具」：Devtools 按需 chunk 加载成功
 *   6. 没有 [stmd messages] 缺 key 警告、没有 pageerror / console.error
 */
import { launchBrowser, loginAndGetState, newAppContext, readCredentials, baseUrl, localVersion } from './cloud-helpers.mjs';

const args = process.argv.slice(2);
const localeArgAt = args.indexOf('--locale');
const localeArg = localeArgAt >= 0 ? args[localeArgAt + 1] : 'both';
const backendArgAt = args.indexOf('--backend-version');
const expectedBackend = backendArgAt >= 0 ? args[backendArgAt + 1] : (process.env.STMD_EXPECT_BACKEND_VERSION || '');
const LOCALES = [
    { key: 'en', tag: 'en-us', label: 'English' },
    { key: 'zh', tag: 'zh-cn', label: '中文' },
];
const selected = localeArg === 'both' ? LOCALES : LOCALES.filter((item) => item.key === localeArg && ['en', 'zh'].includes(localeArg));
if (!selected.length) {
    console.error('用法：npm run smoke:cloud -- [--locale en|zh|both]');
    process.exit(2);
}

const version = localVersion();
const base = baseUrl();
let failures = 0;
const check = (name, ok, detail = '') => {
    if (!ok) failures += 1;
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

async function runLocale(browser, storageState, locale) {
    console.log(`\n== ${locale.label} (${locale.tag}) ==`);
    const context = await newAppContext(browser, storageState, { language: locale.tag, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    const messageWarnings = [];
    const requests = [];
    page.on('pageerror', (e) => errors.push('pageerror: ' + String(e.message || e).slice(0, 300)));
    page.on('console', (m) => {
        const text = m.text();
        if (text.includes('[stmd messages]')) messageWarnings.push(text);
        if (m.type() === 'error') errors.push('console.error: ' + text.slice(0, 240));
    });
    page.on('request', (r) => { if (r.url().includes('/ST-Model-Display/')) requests.push(r.url()); });
    try {
        await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.waitForFunction((expected) => window.__STMD_VERSION__ === expected, version, { timeout: 90000 });
        await page.waitForTimeout(600);
        const beforeOpen = await page.evaluate(() => ({
            version: window.__STMD_VERSION__,
            root: window.__STMD_EXT_ROOT__,
            betaHead: !!document.querySelector('.stmd-group[data-group="beta"] .stmd-group-head'),
        }));
        const pathsBeforeOpen = [...new Set(requests.map((u) => u.split('/ST-Model-Display/')[1] || ''))];
        check('云上版本 = 本地 manifest', beforeOpen.version === version, `${beforeOpen.version}`);
        check('扩展根目录正确', beforeOpen.root.endsWith('/ST-Model-Display/'), beforeOpen.root);
        check('打开设置前不加载 Beta 懒加载块', !beforeOpen.betaHead && !pathsBeforeOpen.some((p) => /^stmd-Beta-.*\.js$/.test(p)), pathsBeforeOpen.filter((p) => p.startsWith('stmd-')).join(', '));

        // 用真实用户路径触发：点开 Extensions 抽屉 → 面板才构建（15s 空闲兜底之前）。
        await page.evaluate(() => document.querySelector('.drawer-icon.fa-cubes')?.click());
        await page.waitForSelector('.stmd-group[data-group="beta"] .stmd-group-head', { state: 'attached', timeout: 15000 });
        // 等 Beta chunk 的同步任务跑完、panel 完成绑定
        await page.waitForTimeout(1200);

        const first = await page.evaluate(async () => {
            const resourceNames = [...new Set(performance.getEntriesByType('resource').map((e) => e.name.split('/').pop().split('?')[0]))];
            return {
                version: window.__STMD_VERSION__,
                root: window.__STMD_EXT_ROOT__,
                locale: window.SillyTavern.getContext().getCurrentLocale(),
                resources: resourceNames,
                betaHead: !!document.querySelector('.stmd-group[data-group="beta"] .stmd-group-head'),
            };
        });
        const extPaths = [...new Set(requests.map((u) => u.split('/ST-Model-Display/')[1] || ''))];
        const expectedPack = `locales/${locale.key}.json`;
        const otherPack = `locales/${locale.key === 'en' ? 'zh' : 'en'}.json`;
        check('只请求当前语言包', extPaths.some((p) => p.startsWith(expectedPack)) && !extPaths.some((p) => p.startsWith(otherPack)), extPaths.filter((p) => p.startsWith('locales/')).join(', '));
        check('Beta 按需 chunk 已加载，未请求旧 devtools.js', extPaths.some((p) => /^stmd-Beta-.*\.js$/.test(p)) && !extPaths.some((p) => p === 'devtools.js'));

        const api = await page.evaluate(async (isEn) => {
            const m = await import(window.__STMD_EXT_ROOT__ + 'modules/shared/messages.js');
            const loc = await m.loadLocaleMessages();
            return {
                loc,
                count1: m.t('betaRender.groupCount', { count: 1 }),
                count2: m.t('betaRender.groupCount', { count: 2 }),
                chat1: m.t('recentFolders.chatCount', { count: 1 }),
                updated1: m.t('betaPanels.patches.updatedFiles', { count: 1 }),
                expected: isEn
                    ? ['1 item', '2 items', '1 chat']
                    : ['1 项', '2 项', '1 个聊天'],
            };
        }, locale.key === 'en');
        check('t() 复数按当前语言返回', api.loc === locale.key && api.count1 === api.expected[0] && api.count2 === api.expected[1] && api.chat1 === api.expected[2], `${api.loc}: ${api.count1} / ${api.count2} / ${api.chat1}`);

        if (expectedBackend) {
            const backend = await page.evaluate(async () => {
                try {
                    const headers = await SillyTavern.getContext().getRequestHeaders();
                    const response = await fetch('/api/plugins/tavern-tools/status', { headers });
                    const body = await response.json().catch(() => null);
                    return { status: response.status, ok: body?.ok, version: body?.version || null };
                } catch (error) {
                    return { error: String(error?.message || error) };
                }
            });
            check('后端版本 = 期望值', backend.ok === true && backend.version === expectedBackend, backend.error || `${backend.version}`);
        }

        // 打开「测试中」→ 显示页
        await page.evaluate(() => {
            const group = document.querySelector('.stmd-group[data-group="beta"]');
            if (!group.classList.contains('open')) group.querySelector('.stmd-group-head').click();
        });
        await page.waitForFunction(() => document.querySelector('.stmd-group[data-group="beta"]')?.classList.contains('open'));
        await page.evaluate(() => document.querySelector('.stmd-group[data-group="beta"] .stmd-tab[data-tab="display"]')?.click());
        await page.waitForFunction(() => document.querySelector('.stmd-tab-panel[data-page="display"]')?.hidden === false);
        await page.waitForFunction(() => document.querySelectorAll('[data-page="display"] [data-patch]').length >= 7, null, { timeout: 120000 });
        await page.waitForTimeout(800);

        const display = await page.evaluate(() => {
            const panel = document.querySelector('.stmd-tab-panel[data-page="display"]');
            const beta = document.querySelector('.stmd-group[data-group="beta"]');
            const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
            // 不能直接 innerText/textContent：设置面板里的「自定义启动文字」textarea 是用户数据，不算 UI 文案。
            // 这里遍历整个「测试中」文案区（含尚未点开的页签），只排除输入控件里的用户数据。
            const visibleText = [];
            const walker = document.createTreeWalker(beta, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
                const node = walker.currentNode;
                const parent = node.parentElement;
                // 启动画面示意里的 Logo / 齿轮 / 初始化文字和「当前符号」状态都是用户自定义内容，不是界面文案。
                if (!parent || parent.closest('textarea, input, select, option, #stmd_splash_preview, #stmd_logo_preview, #stmd_gear_preview, #stmd_logo_info, #stmd_gear_info, #stmd_logo_symbol_line, #stmd_gear_symbol_line')) continue;
                visibleText.push(node.nodeValue || '');
            }
            const joined = visibleText.join(' ');
            return {
                rows: panel.querySelectorAll('[data-patch]').length,
                cjkVisible: (joined.match(cjk) || []).length,
                cjkVisibleSamples: [...new Set((joined.match(cjk) || []))].slice(0, 12).join(''),
            };
        });
        check('显示页补丁列表已渲染', display.rows >= 7, `rows=${display.rows}`);
        if (locale.key === 'en') check('英文「测试中」文案区中文为 0（用户输入控件除外）', display.cjkVisible === 0, display.cjkVisible ? `cjk=${display.cjkVisible} ${display.cjkVisibleSamples}` : '');
        else check('中文页面保持中文', display.cjkVisible > 0, `cjk=${display.cjkVisible}`);

        // 勾选开发工具 → 再触发 Devtools chunk
        const clicked = await page.evaluate(() => {
            const toggle = document.getElementById('stmd_devtools_enable');
            if (!toggle) return false;
            toggle.click();
            return true;
        });
        let devtoolsLoaded = false;
        if (clicked) {
            try {
                await page.waitForFunction(() => performance.getEntriesByType('resource').some((e) => /\/stmd-Devtools-[^/]+\.js$/.test(e.name)), null, { timeout: 20000 });
                devtoolsLoaded = true;
            } catch { devtoolsLoaded = false; }
        }
        check('Devtools 按需 chunk 可由 Beta 再加载', clicked && devtoolsLoaded);

        check('无缺失文案 key 警告', messageWarnings.length === 0, messageWarnings.slice(0, 2).join(' | '));
        check('无 pageerror / console.error', errors.length === 0, errors.slice(0, 3).join(' | '));
        console.log('  请求：' + extPaths.filter((p) => /^(bundle|style|locales|stmd-|devtools)/.test(p)).join(', '));
    } finally {
        await context.close();
    }
}

(async () => {
    const browser = await launchBrowser();
    try {
        const creds = readCredentials();
        const storageState = await loginAndGetState(browser, creds);
        for (const locale of selected) await runLocale(browser, storageState, locale);
    } finally {
        await browser.close();
    }
    if (failures) {
        console.error(`\nSMOKE FAIL：${failures} 项未通过`);
        process.exit(1);
    }
    console.log('\nSMOKE OK：云上小美化集验收全部通过');
})().catch((error) => {
    console.error('SMOKE ERROR：' + (error?.stack || error));
    process.exit(1);
});
