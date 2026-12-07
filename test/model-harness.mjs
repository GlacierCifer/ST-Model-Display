// 模型名称显示回归：没有原生图标时也不能叠标签
// 前提：本地酒馆在跑（默认 127.0.0.1:8000）；会在页面里临时改设置与造一条假消息，结束还原。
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

    const hasModule = await page.evaluate(() => !!window.__stmdModelDisplay);
    if (!hasModule) {
        console.error('夹具前提不满足：模型名称显示模块未暴露（扩展是否已安装/启用？）');
        process.exit(2);
    }

    const out = await page.evaluate(async () => {
        const script = await import('/script.js');
        const pu = await import('/scripts/power-user.js');
        const mod = window.__stmdModelDisplay;
        const chat = window.SillyTavern.getContext().chat;
        const backup = {
            len: chat.length,
            enabled: mod.getSettings().enabled,
            icon: pu.power_user.timestamp_model_icon,
        };
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));

        chat.push({ name: 'Bot', is_user: false, mes: 'x', send_date: Date.now(), extra: { api: 'openai', model: 'gpt-4o' } });
        const idx = chat.length - 1;
        mod.getSettings().enabled = true;
        mod.startObservers();

        const countWrappers = () => document.querySelectorAll(`#chat .mes[mesid="${idx}"] .model-display-wrapper`).length;
        const iconState = () => {
            const icon = document.querySelector(`#chat .mes[mesid="${idx}"] .icon-svg.timestamp-icon`);
            return icon ? { present: true, visible: getComputedStyle(icon).display !== 'none' } : { present: false };
        };

        // ① 没有原生图标：连续两次补扫，只能有一个标签
        pu.power_user.timestamp_model_icon = false;
        await script.printMessages();
        await wait(700);
        mod.restoreAllFromHistory();
        await wait(700);
        const afterFirst = countWrappers();
        mod.restoreAllFromHistory();
        await wait(700);
        const afterSecond = countWrappers();
        const icon1 = iconState();

        // ② 原生图标晚到：标签仍然只有一个，原生图标要被藏掉
        pu.power_user.timestamp_model_icon = true;
        await script.printMessages();
        await wait(700);
        mod.restoreAllFromHistory();
        await wait(700);
        const afterLateIcon = countWrappers();
        const icon2 = iconState();

        // ③ 同一个 icon 元素换了模型：删旧标签后必须能重画，不能「删了就不画」
        const mesEl = document.querySelector(`#chat .mes[mesid="${idx}"]`);
        const iconEl = mesEl.querySelector('.icon-svg.timestamp-icon');
        chat[idx].extra.model = 'claude-3-opus';
        await mod.processIcon(iconEl, 'claude-3-opus', mesEl);
        await wait(300);
        const afterSwitch = mesEl.querySelectorAll('.model-display-wrapper').length;
        const switchedText = [...mesEl.querySelectorAll('.model-display-wrapper')]
            .map((el) => el.textContent.trim()).join('|');
        const icon3 = iconState();

        // 还原
        chat.length = backup.len;
        mod.getSettings().enabled = backup.enabled;
        pu.power_user.timestamp_model_icon = backup.icon;
        await script.printMessages();
        return { afterFirst, afterSecond, icon1, afterLateIcon, icon2, afterSwitch, switchedText, icon3 };
    });

    check('没有原生图标时也只显示一个标签', out.afterFirst === 1, `第一次=${out.afterFirst}`);
    check('重复补扫不会叠加标签', out.afterSecond === 1, `第二次=${out.afterSecond}`);
    check('没有图标时不出现原生图标', out.icon1.present === false || out.icon1.visible === false, JSON.stringify(out.icon1));
    check('图标晚到后标签仍只有一个', out.afterLateIcon === 1, `=${out.afterLateIcon}`);
    check('晚到的原生图标被隐藏', out.icon2.present === false || out.icon2.visible === false, JSON.stringify(out.icon2));
    check('同一 icon 换模型后仍只有一个标签', out.afterSwitch === 1, `=${out.afterSwitch}`);
    check('同一 icon 换模型后显示新名字', out.switchedText.includes('claude-3-opus') && !out.switchedText.includes('gpt-4o'), out.switchedText.slice(0, 60));
    check('换模型后原生图标仍被隐藏', out.icon3.present === false || out.icon3.visible === false, JSON.stringify(out.icon3));
    check('无页面脚本错误', errs.length === 0, errs.slice(0, 2).join(' | '));
} finally {
    await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
