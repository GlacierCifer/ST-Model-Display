/**
 * UI 夹具自测：node test/ui/run.mjs（npm run test:ui）
 *
 * 做法：用 esbuild 把「扩展体积清理」面板 + 假数据打成一个离线页面，浏览器里点一遍，
 * 断言布局与交互。不连酒馆、不连后端，CI 里能跑。
 *
 * 为什么值得单独一套：这个面板出过的两个真问题（「探测」按钮被挤成竖排、
 * 详情排版被右边缘切掉）都不是逻辑错误，单元测试抓不到，只能靠「渲染出来量一下」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { loadChromium } from '../playwright-loader.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const CHROME = 'D:/chrome-win/chrome.exe';

const results = [];
const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stmd-ui-'));

async function prepare() {
    await build({
        entryPoints: [path.join(HERE, 'fixture-entry.js')],
        outfile: path.join(tmp, 'fixture.js'),
        bundle: true,
        format: 'iife',
        logLevel: 'warning',
    });
    fs.copyFileSync(path.join(ROOT, 'style.css'), path.join(tmp, 'style.css'));
    fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><link rel="stylesheet" href="style.css">
<style>html,body{margin:0}body{background:#f5f3ef;color:#333;font-family:"PingFang SC","Microsoft YaHei",sans-serif}
#frame{width:360px;padding:12px}</style></head>
<body><div id="frame"><div id="slot"></div></div><script src="fixture.js"></script></body></html>`);
    return pathToFileURL(path.join(tmp, 'index.html')).href;
}

(async () => {
    const chromium = await loadChromium();
    const launch = fs.existsSync(CHROME)
        ? { executablePath: CHROME, headless: true }
        : (process.platform === 'win32' ? { channel: 'msedge', headless: true } : { headless: true });
    const browser = await chromium.launch(launch);
    const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
    const errs = [];
    page.on('pageerror', (error) => errs.push(String(error?.message || error)));
    const dialogs = [];
    page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.accept(); });

    try {
        await page.goto(await prepare(), { waitUntil: 'load' });
        await page.waitForFunction(() => globalThis.__fixtureReady === true, { timeout: 10000 });

        // ── 1. 初始列表
        const initial = await page.evaluate(() => ({
            rows: document.querySelectorAll('.stmd-ext-item').length,
            hint: document.getElementById('stmd_ext_hint')?.textContent || '',
            firstSize: document.querySelector('.stmd-ext-size')?.textContent,
            runDisabled: document.getElementById('stmd_ext_run')?.disabled,
        }));
        check('列出全部扩展', initial.rows === 12, `rows=${initial.rows}`);
        check('未扫描时显示「未扫描」', initial.firstSize === '未扫描', initial.firstSize);
        check('没勾选时「清理所选…」是灰的', initial.runDisabled === true);
        // 补丁面板：折叠子项走 featureRowHtml（曾在重构里漏改，线上直接报错）
        const patchPanel = await page.evaluate(() => ({
            text: (document.getElementById('patch-slot')?.innerText || '').replace(/\s+/g, ' '),
            rows: document.querySelectorAll('#patch-slot .stmd-patch').length,
        }));
        check('补丁面板渲染出主项 + 折叠子项', patchPanel.rows >= 2, `rows=${patchPanel.rows}`);
        check('补丁面板有「逐项开关」摘要', /逐项开关/.test(patchPanel.text), patchPanel.text.slice(0, 60));

        // ── 2. 全部扫描
        await page.click('#stmd_ext_scan_all');
        await page.waitForFunction(
            () => /已扫 12/.test(document.getElementById('stmd_ext_hint')?.textContent || ''),
            { timeout: 20000 },
        );
        const scanned = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('.stmd-ext-item')].map((item) => ({
                name: item.querySelector('.stmd-ext-name')?.textContent,
                shown: item.querySelector('.stmd-ext-size')?.textContent,
            }));
            return {
                rows,
                hint: document.getElementById('stmd_ext_hint')?.textContent || '',
                button: document.getElementById('stmd_ext_scan_all')?.textContent,
            };
        });
        const sizes = scanned.rows.map((row) => Number.parseFloat(row.shown));
        check('扫描后按体积倒序', sizes.every((v, i) => i === 0 || sizes[i - 1] >= v), scanned.rows.slice(0, 2).map((r) => `${r.name}=${r.shown}`).join(' / '));
        check('顶部出现合计', /合计/.test(scanned.hint), scanned.hint);
        check('按钮变「重新扫描」', scanned.button === '重新扫描', scanned.button);

        // ── 3. 展开详情
        await page.click('.stmd-ext-item:first-child .stmd-ext-head');
        const detail = await page.evaluate(() => {
            const box = document.querySelector('.stmd-ext-item:first-child .stmd-ext-detail');
            return {
                hidden: box?.hidden,
                bars: box?.querySelectorAll('.stmd-ext-bars > div').length,
                est: box?.querySelectorAll('.stmd-ext-est').length,
                caret: document.querySelector('.stmd-ext-item:first-child .stmd-ext-caret')?.textContent,
                safeLine: /安全可省/.test(box?.innerText || ''),
            };
        });
        check('点行首展开详情', detail.hidden === false && detail.caret === '▾', detail.caret);
        check('详情有四项构成', detail.bars === 4, `bars=${detail.bars}`);
        check('详情有四个动作预估', detail.est === 4, `est=${detail.est}`);
        check('详情有「安全可省」一行', detail.safeLine === true);
        check('详情没有被容器横向切掉（scrollWidth 不超出）', await page.evaluate(() => {
            const box = document.querySelector('.stmd-ext-item:first-child .stmd-ext-detail');
            return box.scrollWidth <= box.clientWidth + 1;
        }));

        // ── 4. 排序切换
        const sortBy = (key) => page.evaluate(async (metric) => {
            document.querySelector(`[data-ext-sort="${metric}"]`).click();
            await new Promise((resolve) => setTimeout(resolve, 120));
            const rows = [...document.querySelectorAll('.stmd-ext-item')].map((item) => ({
                name: item.querySelector('.stmd-ext-name')?.textContent,
                shown: item.querySelector('.stmd-ext-size')?.textContent,
                title: item.querySelector('.stmd-ext-size')?.title,
            }));
            const nums = rows.map((row) => Number.parseFloat(row.shown));
            return {
                names: rows.map((row) => row.name),
                desc: nums.every((v, i) => i === 0 || nums[i - 1] >= v),
                on: document.querySelector('.stmd-ext-sort button.is-on')?.textContent,
                title: rows[0]?.title,
                note: document.getElementById('stmd_ext_note')?.textContent || '',
            };
        }, key);
        const total = await sortBy('total');
        const safe = await sortBy('safe');
        check('「总体积」排序仍倒序', total.desc && total.on === '总体积', total.on);
        check('「安全可省」排序仍倒序', safe.desc && safe.on === '安全可省', safe.on);
        check('切换排序会重排', JSON.stringify(total.names) !== JSON.stringify(safe.names));
        check('悬停能看到两个数', /安全可省/.test(safe.title || ''), safe.title);
        check('排序切换有说明', /安全可省/.test(safe.note), safe.note);
        await sortBy('total');

        // ── 5. 全选 / 反选
        await page.click('#stmd_ext_all');
        const all = await page.evaluate(() => ({
            checked: document.querySelectorAll('[data-ext-pick]:checked').length,
            runDisabled: document.getElementById('stmd_ext_run')?.disabled,
        }));
        check('全选勾上 12 个', all.checked === 12, `checked=${all.checked}`);
        check('全选后可以清理', all.runDisabled === false);
        await page.click('#stmd_ext_invert');
        check('反选后全部取消', await page.evaluate(() => document.querySelectorAll('[data-ext-pick]:checked').length === 0));

        // ── 6. 清理所选（假接口）
        await page.evaluate(() => {
            for (const input of [...document.querySelectorAll('[data-ext-pick]')].slice(0, 2)) {
                input.checked = true;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            }
        });
        await page.click('#stmd_ext_run');
        await page.waitForTimeout(1200);
        const cleaned = await page.evaluate(() => ({
            calls: globalThis.__calls.filter((call) => call.url.endsWith('/extensions/clean')).map((call) => call.body),
            note: document.getElementById('stmd_ext_note')?.textContent || '',
        }));
        check('按勾选的扩展逐个清理', cleaned.calls.length === 2, JSON.stringify(cleaned.calls.map((c) => c.name)));
        check('默认只带安全动作', JSON.stringify(cleaned.calls[0]?.actions) === JSON.stringify(['gc', 'junk']), JSON.stringify(cleaned.calls[0]?.actions));
        check('清理前有确认弹窗', dialogs.length >= 1, `${dialogs.length} 个`);
        check('清理后报告省了多少', /省 /.test(cleaned.note), cleaned.note);

        // ── 7. 窄屏：按钮不能被挤成竖排（这是真出现过的 bug）
        await page.setViewportSize({ width: 320, height: 900 });
        await page.waitForTimeout(150);
        const narrow = await page.evaluate(() => [...document.querySelectorAll('.stmd-ext-toolbar button')]
            .map((button) => ({ text: button.textContent, h: Math.round(button.getBoundingClientRect().height), w: Math.round(button.getBoundingClientRect().width) })));
        check('窄屏下工具栏按钮都是横排（高 < 32）', narrow.every((item) => item.h < 32), JSON.stringify(narrow));

        // ── 8. 自定义 SVG 净化（滚动条素材 / 模型图标）：只留几何与渐变
        await build({
            entryPoints: [path.join(ROOT, 'modules', 'util.js')],
            outfile: path.join(tmp, 'util.js'),
            bundle: true,
            format: 'iife',
            globalName: 'STMD_UTIL',
            logLevel: 'warning',
        });
        await page.addScriptTag({ path: path.join(tmp, 'util.js') });
        const svg = await page.evaluate(() => {
            const run = (value) => window.STMD_UTIL.sanitizeSvgMarkup(value);
            const cleaned = run('<svg viewBox="0 0 10 10" onload="alert(1)"><path d="M0 0" fill="#fff"/><script>alert(1)</script><a href="javascript:alert(1)"><text>x</text></a><foreignObject><img src="x" onerror="alert(1)"/></foreignObject></svg>');
            const bad = run('<svg><img src="x" onerror="alert(1)"/></svg>');
            const good = run('<svg viewBox="0 0 20 20"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><path fill="url(#g)" d="M0 0h10v10z"/></svg>');
            return { cleaned, bad, good, notSvg: run('<div onclick="alert(1)">x</div>') };
        });
        check('SVG 净化：保留几何路径，去掉 onload/script/外链/foreignObject',
            svg.cleaned.includes('<svg') && svg.cleaned.includes('path') && !/onload|script|javascript:|<a\b|foreignObject/i.test(svg.cleaned),
            svg.cleaned.slice(0, 120));
        check('SVG 净化：去掉 img/onerror，非 SVG 返回空', !/img|onerror/i.test(svg.bad) && svg.notSvg === '', `${svg.bad} | ${svg.notSvg}`);
        check('SVG 净化：保留内部渐变引用', /linearGradient/.test(svg.good) && svg.good.includes('url(#g)'), svg.good.slice(0, 120));

        check('无页面脚本错误', errs.length === 0, errs.slice(0, 2).join(' | '));
    } finally {
        await browser.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }

    const failed = results.filter((item) => !item.ok).length;
    console.log(`\n${results.length - failed}/${results.length} 通过`);
    process.exit(failed ? 1 : 0);
})().catch((error) => {
    console.error('FATAL', error);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.exit(1);
});
