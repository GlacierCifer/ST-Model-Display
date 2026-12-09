// 滚动条拆分回归：overlay 模式能注入样式/浮层，clear 能完全移除
// 前提：本地酒馆在跑（默认 127.0.0.1:8000）；会临时改设置，结束前还原（不写设置文件）。
import fs from 'node:fs';
import { loadChromium } from './playwright-loader.mjs';

const chromium = await loadChromium();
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

    const hasModule = await page.evaluate(() => !!window.STModelDisplay?.scrollbar);
    if (!hasModule) {
        console.error('夹具前提不满足：滚动条模块未暴露（扩展是否已安装/启用？）');
        process.exit(2);
    }

    const out = await page.evaluate(async () => {
        const sb = (await import('/scripts/extensions/third-party/ST-Model-Display/modules/Scrollbar.js')).ScrollbarModule;
        const s = sb.getSettings();
        const backup = {
            featureEnabled: s.featureEnabled,
            enabled: s.enabled,
            mode: s.mode,
            appliedSnapshot: s.appliedSnapshot,
        };
        const origSave = sb.saveSettings;
        sb.saveSettings = () => {};
        try {
            s.featureEnabled = true;
            s.enabled = true;
            s.mode = 'overlay';
            s.appliedSnapshot = null;
            sb.init();
            sb.apply(true);
            await new Promise((r) => setTimeout(r, 400));
            const mid = {
                css: !!document.getElementById(sb.STYLE_ID),
                overlay: !!sb._overlayEl,
                applied: !!sb._applied,
                mode: s.mode,
            };
            sb.clear();
            await new Promise((r) => setTimeout(r, 250));
            const end = {
                css: !!document.getElementById(sb.STYLE_ID),
                overlay: !!sb._overlayEl,
            };
            return { mid, end };
        } finally {
            Object.assign(s, backup);
            sb.saveSettings = origSave;
        }
    });

    check('自绘模式注入样式与浮层', out.mid.css && out.mid.overlay && out.mid.applied && out.mid.mode === 'overlay', JSON.stringify(out.mid));
    check('清除后样式与浮层移除', !out.end.css && !out.end.overlay, JSON.stringify(out.end));
    check('无页面脚本错误', errs.length === 0, errs.slice(0, 2).join(' | '));
} finally {
    await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
