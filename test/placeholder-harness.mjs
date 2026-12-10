// 背景 SVG 占位主题的回归夹具：node test/placeholder-harness.mjs [url]
// 前提：本地酒馆在跑（默认 http://127.0.0.1:8000/），小美化集已安装。
// 夹具只临时改写 #custom-style 的内容（不保存主题设置），结束前原样还回去；
// 不碰聊天记录、不改插件设置到磁盘。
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

// 只有输入框这一小块，够验证机制，不带 100KB 的整份主题
const SVG_TEXT = '在雨停之前，说点什么吧…';
const fixtureSvg = (width = 260, text = SVG_TEXT) =>
    `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='24'>`
    + `<text x='0' y='16.5' fill='%239A9AA2' font-size='13' letter-spacing='0.8'`
    + ` font-family='TUMatsumotoHei90, PingFang SC, Microsoft YaHei, sans-serif'>${text}</text></svg>`;

const fixture = (svg) => `
:root { --stmd-test-ph: url("data:image/svg+xml;utf8,${svg}"); }
#send_textarea:placeholder-shown {
  background-image: var(--stmd-test-ph) !important;
  background-repeat: no-repeat !important;
  background-position: 14px center !important;
  background-size: auto 22px !important;
}
#send_textarea:not(:placeholder-shown) { background-image: none !important; }
#send_textarea::placeholder,
#send_textarea:focus::placeholder {
  color: transparent !important;
  -webkit-text-fill-color: transparent !important;
  opacity: 0 !important;
  font-size: 0 !important;
}
`;

// 直写 data URL、不用变量的变体
const inlineFixture = (svg) => fixture(svg).replace('background-image: var(--stmd-test-ph) !important;', `background-image: url("data:image/svg+xml;utf8,${svg}") !important;`);

const browser = await chromium.launch(fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : { channel: 'msedge', headless: true });
// 云酒馆走自签 HTTPS，忽略证书错误才连得上（本地 http 不受影响）
const page = await (await browser.newContext({ viewport: { width: 1000, height: 900 }, ignoreHTTPSErrors: true })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message.slice(0, 160)));

let originalCss = '';
let originalSettings = null;

try {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(7000);

    const ready = await page.evaluate(() => !!document.getElementById('send_textarea'));
    if (!ready) {
        console.error('夹具前提不满足：页面上没有 #send_textarea');
        process.exit(2);
    }

    // 记下原主题，测完还回去
    originalCss = await page.evaluate(() => document.getElementById('custom-style')?.textContent || '');
    // 插件设置是内存里的同一份对象：测完还回去，免得夹具的文案被下一次存档写进设置
    originalSettings = await page.evaluate(async () => {
        const mod = await import('/scripts/extensions/third-party/ST-Model-Display/modules/Placeholder.js');
        const s = mod.PlaceholderModule.getSettings();
        return { enabled: s.enabled, placeholderSource: s.placeholderSource, customPlaceholder: s.customPlaceholder };
    });

    const setup = (css) => page.evaluate((themeCss) => {
        document.getElementById('custom-style').textContent = themeCss;
        const ta = document.getElementById('send_textarea');
        ta.value = '';
        ta.setAttribute('placeholder', '');
        return true;
    }, css);

    // 页面里跑插件自己的逻辑：动态 import 一份，和酒馆里跑的是同一份文件
    const apply = (text, source = 'custom') => page.evaluate(async ({ text, source }) => {
        const mod = await import('/scripts/extensions/third-party/ST-Model-Display/modules/Placeholder.js');
        const P = mod.PlaceholderModule;
        const s = P.getSettings();
        s.enabled = true;
        s.placeholderSource = source;
        if (source === 'custom') s.customPlaceholder = text;
        P.resetInjected();
        await P.applyLogic();
        await new Promise((r) => setTimeout(r, 120));

        const ta = document.getElementById('send_textarea');
        const bg = getComputedStyle(ta).backgroundImage;
        const url = /url\("([^"]+)"\)/.exec(bg)?.[1] || '';
        let svgSource = '';
        if (url) {
            try { svgSource = decodeURIComponent(url.slice(url.indexOf(',') + 1)); } catch (e) { svgSource = url; }
        }
        return {
            placeholderAttr: ta.getAttribute('placeholder'),
            bgIsNone: bg === 'none',
            svgSource,
            inlineVar: ta.style.getPropertyValue('--stmd-test-ph'),
            beforeContent: (() => {
                const host = document.getElementById('nonQRFormItems');
                return host ? getComputedStyle(host, '::before').content : '';
            })(),
            nativeTag: document.getElementById('worldbook-slogan-native-style')?.textContent || '',
            svgTag: document.getElementById('worldbook-slogan-svg-style')?.textContent || '',
        };
    }, { text, source });

    // ── 1. 变量承载：文案改进了 SVG，主题原文案不再出现
    await setup(fixture(fixtureSvg()));
    const r1 = await apply('换成一朵云的文案');
    check('改写 SVG 文案', r1.svgSource.includes('换成一朵云的文案') && !r1.svgSource.includes(SVG_TEXT),
        r1.svgSource ? r1.svgSource.slice(0, 60) : '背景图为空');
    check('输入框留了占位属性（:placeholder-shown 才成立）', !!r1.placeholderAttr, `placeholder=${JSON.stringify(r1.placeholderAttr)}`);
    check('变量写在输入框上', r1.inlineVar.includes('data:image/svg+xml'), r1.inlineVar.slice(0, 40));

    // ── 2. 长文案：画布按比例加宽，字不会被裁掉
    await setup(fixture(fixtureSvg()));
    const r2 = await apply('这是一个比较长的自定义文案，用来检查画布会不会自己加宽');
    const widthMatch = /width='(\d+(?:\.\d+)?)'/.exec(r2.svgSource) || /width="(\d+(?:\.\d+)?)"/.exec(r2.svgSource);
    const grownWidth = widthMatch ? Number(widthMatch[1]) : 0;
    check('长文案自动加宽画布', grownWidth > 260, `width=${grownWidth}`);

    // ── 3. 没有文案时不动主题，空间还给它
    await setup(fixture(fixtureSvg()));
    const r3 = await apply('');
    check('没文案时不改主题图', !r3.inlineVar, `inlineVar=${r3.inlineVar.slice(0, 40)}`);
    check('没文案时主题图仍在', r3.svgSource.includes(SVG_TEXT), r3.svgSource ? r3.svgSource.slice(0, 50) : '背景图为空');

    // ── 4. 关掉/重跑：变量和注入样式都撤干净，主题自己的图回来
    const r4 = await page.evaluate(async () => {
        const mod = await import('/scripts/extensions/third-party/ST-Model-Display/modules/Placeholder.js');
        mod.PlaceholderModule.resetInjected();
        const ta = document.getElementById('send_textarea');
        const bg = getComputedStyle(ta).backgroundImage;
        const url = /url\("([^"]+)"\)/.exec(bg)?.[1] || '';
        let svgSource = '';
        if (url) { try { svgSource = decodeURIComponent(url.slice(url.indexOf(',') + 1)); } catch (e) { svgSource = url; } }
        return {
            inlineVar: ta.style.getPropertyValue('--stmd-test-ph'),
            svgTag: !!document.getElementById('worldbook-slogan-svg-style'),
            nativeTag: !!document.getElementById('worldbook-slogan-native-style'),
            placeholderAttr: ta.getAttribute('placeholder'),
            svgSource,
        };
    });
    check('撤销后变量清空', !r4.inlineVar, `inlineVar=${JSON.stringify(r4.inlineVar)}`);
    check('撤销后注入样式清空', !r4.svgTag && !r4.nativeTag);
    check('撤销后主题原文案回来', r4.svgSource.includes(SVG_TEXT), r4.svgSource ? r4.svgSource.slice(0, 50) : '背景图为空');

    // ── 5. 主题直写 data URL（不走变量）也要能换
    await setup(inlineFixture(fixtureSvg()));
    const r5 = await apply('直写版本的文案');
    check('直写 data URL 也能换', r5.svgSource.includes('直写版本的文案'), r5.svgSource ? r5.svgSource.slice(0, 50) : '背景图为空');
    const r5b = await page.evaluate(async () => {
        const mod = await import('/scripts/extensions/third-party/ST-Model-Display/modules/Placeholder.js');
        mod.PlaceholderModule.resetInjected();
        return !!document.getElementById('worldbook-slogan-svg-style');
    });
    check('直写版撤销后样式清掉', r5b === false);

    // ── 6. 结构不认识的 SVG（两段文字）：退回原生文字，别叠两层
    const twoLines = `<svg xmlns='http://www.w3.org/2000/svg' width='260' height='40'>`
        + `<text x='0' y='16' font-size='13'>第一行</text><text x='0' y='34' font-size='13'>第二行</text></svg>`;
    await setup(fixture(twoLines));
    const r6 = await apply('兜底的原生文案');
    check('认不出的图退回原生文字', r6.placeholderAttr === '兜底的原生文案', `placeholder=${JSON.stringify(r6.placeholderAttr)}`);
    check('兜底时主题背景图被关掉', r6.nativeTag.includes('background-image: none'), r6.nativeTag.slice(0, 80));

    // ── 7. 老路子别坏：主题用 ::before + content 承载文案
    const beforeCss = `
:root { --stmd-test-content: "主题自己的文案"; }
#nonQRFormItems::before { content: var(--stmd-test-content); display: block; }
`;
    await setup(beforeCss);
    const r7 = await apply('伪元素版本的文案');
    check('伪元素主题走变量替换', r7.beforeContent === '"伪元素版本的文案"', `content=${r7.beforeContent}`);

    // ── 8. 啥花活都没有的主题：照旧用原生 placeholder
    await setup('/* 干干净的 */');
    const r8 = await apply('原生占位文案');
    check('普通主题用原生 placeholder', r8.placeholderAttr === '原生占位文案', `placeholder=${JSON.stringify(r8.placeholderAttr)}`);
    check('普通主题不插样式', !r8.nativeTag && !r8.svgTag);

    check('无页面脚本错误', errs.length === 0, errs.slice(0, 2).join(' | '));
} finally {
    if (originalCss || originalSettings) {
        await page.evaluate(async ({ css, settings }) => {
            const mod = await import('/scripts/extensions/third-party/ST-Model-Display/modules/Placeholder.js');
            mod.PlaceholderModule.resetInjected();
            if (settings) Object.assign(mod.PlaceholderModule.getSettings(), settings);
            const style = document.getElementById('custom-style');
            if (style && css) style.textContent = css;
        }, { css: originalCss, settings: originalSettings }).catch(() => {});
    }
    await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
