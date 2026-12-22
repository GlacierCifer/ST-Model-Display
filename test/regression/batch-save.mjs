/**
 * 批量延迟保存的浏览器回归（手动跑在本地酒馆沙箱上，不在 verify/CI 里）。
 *
 * 为什么单列：这些路径依赖真酒馆的扩展初始化、DOM、事件和缓存，离线夹具测不到；
 * 而 1.19.84→1.19.86 的翻转 bug、1.19.87 的关闭正则免重载都只会在真实交互里出现。
 *
 * 前置：
 *   - 本地酒馆 http://127.0.0.1:8001 （沙箱，不要指向真酒馆/云）
 *   - 扩展目录已同步当前构建
 *   - 至少有一本世界书（取 world_names[0]）、一个角色/聊天（取 characters[0]）
 *   - 本脚本会改写沙箱里的测试正则、角色描述、用户人设和第一本世界书，只用于沙箱
 *   - 关闭正则免重载的分支需要沙箱已应用小优化集补丁 regex-disabled-no-reload；未应用时自动跳过
 *   - 运行：node test/regression/run.mjs   （npm run test:regression）
 */
import fs from 'node:fs';
import { loadChromium } from '../playwright-loader.mjs';

const BASE = process.env.STMD_REGRESSION_URL || 'http://127.0.0.1:8001/';
const CHROME = 'D:/chrome-win/chrome.exe';
const results = [];
let failed = 0;
const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    if (!ok) failed += 1;
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};
const wait = (page, ms) => page.waitForTimeout(ms);

const chromium = await loadChromium();
const launchOptions = fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : (process.platform === 'win32' ? { channel: 'msedge', headless: true } : { headless: true });
const browser = await chromium.launch(launchOptions);
const context = await browser.newContext({ viewport: { width: 900, height: 900 }, serviceWorkers: 'block' });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e.message || e).slice(0, 200)));

let chatGets = 0;
let charEdits = 0;
let worldEdits = 0;
page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/api/chats/get')) chatGets += 1;
    else if (u.includes('/api/characters/edit')) charEdits += 1;
    else if (u.includes('/api/worldinfo/edit')) worldEdits += 1;
});

try {
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => Boolean(window.__stmdRegexBatch && window.__stmdEditBatch && window.__stmdWorldInfoBatch), null, { timeout: 60000 });
    await wait(page, 1200);

    // ── 测试数据：两枚极简全局正则（脚本自己建，和用户的正则无关） ──
    await page.evaluate(() => {
        const c = window.SillyTavern.getContext();
        const mk = (id, name) => ({
            id, scriptName: name, findRegex: '/__stmd_regression__/g', replaceString: 'x', trimStrings: [],
            placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: false,
            substituteRegex: 0, minDepth: null, maxDepth: null,
        });
        c.extensionSettings.regex = [mk('stmd-regression-1', 'stmd-regression-1'), mk('stmd-regression-2', 'stmd-regression-2')];
        c.saveSettingsDebounced();
    });
    await wait(page, 1300);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForFunction(() => Boolean(window.__stmdRegexBatch && window.__stmdEditBatch), null, { timeout: 60000 });
    await wait(page, 900);
    await page.evaluate(async () => { await window.SillyTavern.getContext().selectCharacterById(0); });
    await wait(page, 1400);
    await page.evaluate(() => window.__stmdRegexBatch.setNotifyEnabled(true));

    // 打开「扩展程序」抽屉 + 正则面板（用 fa-cubes 找图标，避免界面语言不同）。
    await page.evaluate(() => document.querySelector('.drawer-icon.fa-cubes')?.click());
    await wait(page, 400);
    await page.evaluate(() => document.querySelector('#regex_container .inline-drawer-toggle')?.click());
    await wait(page, 700);
    const regState = () => page.evaluate(() => {
        const c = window.SillyTavern.getContext();
        return {
            data: c.extensionSettings.regex.map((s) => [s.id, s.disabled]),
            boxes: [...document.querySelectorAll('#saved_regex_scripts .regex-script-label')].map((row) => [row.id, row.querySelector('.disable_regex')?.checked]),
            pending: window.__stmdRegexBatch.debugState(),
        };
    });

    // ═══ 1. RegexBatch：拨关闭 → 立刻是内存数据 → 排序重画不回弹 → 关面板才应用并 toast ═══
    await page.evaluate(() => { window.__regToast = 0; const o = window.toastr.success.bind(window.toastr); window.toastr.success = (...a) => { window.__regToast += 1; return o(...a); }; });
    await page.evaluate(() => document.querySelectorAll('#saved_regex_scripts .disable_regex')[0].click());
    await wait(page, 150);
    let s = await regState();
    check('正则：拨关闭后内存 script.disabled 立刻变 true（不是只记界面）', s.data.find((x) => x[0] === 'stmd-regression-1')?.[1] === true && s.pending.pending === 1, JSON.stringify(s));
    await page.evaluate(async () => {
        const list = document.querySelector('#saved_regex_scripts');
        list.appendChild(list.children[0]);
        await window.jQuery(list).sortable('option', 'stop').call(list);
    });
    await wait(page, 300);
    s = await regState();
    check('正则：拨关闭后拖动排序，关闭状态不回弹（1.19.86 回归）', s.data.find((x) => x[0] === 'stmd-regression-1')?.[1] === true && s.boxes.find((x) => x[0] === 'stmd-regression-1')?.[1] === true, JSON.stringify(s));
    check('正则：排序重画后 pending 仍保留', s.pending.pending === 1, JSON.stringify(s.pending));
    await page.evaluate(() => document.querySelector('#regex_container .inline-drawer-toggle')?.click());
    // 关面板后 applyPending 会 await saveScriptsByType + reloadCurrentChat，内存快的机器 1.2s 可能还不够。
    await page.waitForFunction(() => {
        const d = window.__stmdRegexBatch.debugState();
        return d.pending === 0 && d.applying === false;
    }, null, { timeout: 8000 });
    await wait(page, 200);
    s = await regState();
    check('正则：关面板后统一应用并弹一次成功提示', s.pending.pending === 0 && await page.evaluate(() => window.__regToast) > 0, JSON.stringify(s.pending));

    // ═══ 2. EditBatch：角色编辑 1s 后没有保存请求（只 dirty），用户人设 input 不立刻改模型，flush 后都补齐 ═══
    const charEditsBefore = charEdits;
    await page.evaluate(() => {
        const t = document.getElementById('description_textarea');
        t.value = (t.value || '') + ' [stmd-regression-edit]';
        t.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(page, 1250);
    check('角色编辑：停 1.25s 只记 dirty，没有发出 /api/characters/edit', await page.evaluate(() => window.__stmdEditBatch.debugState().dirtyCharacter === true) && charEdits === charEditsBefore, `requests=${charEdits - charEditsBefore}`);
    const personaBefore = await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.persona_description);
    await page.evaluate(() => {
        const t = document.getElementById('persona_description');
        t.value = (t.value || '') + ' [stmd-regression-persona]';
        t.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(page, 120);
    check('用户人设：input 只记 dirty，模型仍是旧值', await page.evaluate((old) => window.__stmdEditBatch.debugState().dirtyPersona === true && window.SillyTavern.getContext().powerUserSettings.persona_description === old, personaBefore));
    await page.evaluate(() => window.__stmdEditBatch.flush());
    await wait(page, 2600);
    check('人设 flush：角色保存发出一次、用户人设模型生效', await page.evaluate(() => window.__stmdEditBatch.debugState().dirtyCharacter === false && window.__stmdEditBatch.debugState().dirtyPersona === false && String(window.SillyTavern.getContext().powerUserSettings.persona_description || '').includes('[stmd-regression-persona]')) && charEdits === charEditsBefore + 1, `charEdits=${charEdits - charEditsBefore}`);

    // ═══ 3. WorldInfoBatch：停 1.3s 请求被挂起、内存 cache 已有内容；失焦后补发一次 ═══
    await page.evaluate(() => document.getElementById('WIDrawerIcon')?.click());
    await wait(page, 400);
    await page.evaluate(() => window.jQuery('#world_editor_select').val('0').trigger('change'));
    await wait(page, 1500);
    await page.locator('#world_popup_entries_list .world_entry .inline-drawer-toggle').first().click();
    await wait(page, 600);
    const wiBefore = worldEdits;
    const wiTextarea = page.locator('#world_popup_entries_list textarea[name="content"]').first();
    check('世界书：沙箱第一本有可编辑条目', await wiTextarea.count() > 0);
    if (await wiTextarea.count() > 0) {
        await wiTextarea.fill((await wiTextarea.inputValue()) + ' [stmd-regression-worldinfo]');
        await wait(page, 1300);
        const wiState = await page.evaluate(() => window.__stmdWorldInfoBatch.debugState());
        check('世界书：停 1.3s 后请求被挂起、没有发 /api/worldinfo/edit', wiState.armed === true && wiState.pending.length === 1 && worldEdits === wiBefore, JSON.stringify(wiState));
        await page.evaluate(() => document.activeElement?.blur?.());
        await wait(page, 1000);
        const wiAfter = await page.evaluate(() => window.__stmdWorldInfoBatch.debugState());
        check('世界书：失焦后补发一次并清空 pending', wiAfter.pending.length === 0 && worldEdits === wiBefore + 1, `requests=${worldEdits - wiBefore}`);
    }

    // ═══ 4. 小优化集源码补丁 regex-disabled-no-reload（未物化时跳过） ═══
    const patchedSource = await page.evaluate(async () => (await (await fetch('/scripts/extensions/regex/index.js', { cache: 'no-store' })).text()).includes('regex-disabled-no-reload'));
    if (!patchedSource) {
        console.log('  skip 源码补丁回归：沙箱未物化 regex-disabled-no-reload（先在沙箱应用小优化集该补丁再跑）');
    } else {
        // 此时正则面板已关；重新打开（扩展抽屉可能已被世界书抽屉替换）
        await page.evaluate(() => document.querySelector('.drawer-icon.fa-cubes')?.click());
        await wait(page, 400);
        await page.evaluate(() => document.querySelector('#regex_container .inline-drawer-toggle')?.click());
        await wait(page, 700);
        const disabledRow = await page.evaluate(() => [...document.querySelectorAll('#saved_regex_scripts .regex-script-label')].findIndex((r) => r.querySelector('.disable_regex')?.checked));
        check('源码补丁：能找到关闭状态的正则行', disabledRow >= 0);
        if (disabledRow >= 0) {
            await page.evaluate(() => { const m = document.querySelector('#chat .mes'); if (m) m.dataset.stmdNoReloadMarker = '1'; });
            const before = chatGets;
            await page.evaluate((i) => document.querySelectorAll('#saved_regex_scripts .regex-script-label')[i].querySelector('.edit_existing_regex').click(), disabledRow);
            await wait(page, 900);
            const popupOpen = await page.locator('.popup .regex_script_name').count();
            check('源码补丁：能打开正则编辑器', popupOpen > 0);
            if (popupOpen) {
                await page.evaluate(() => { const el = document.querySelector('.popup .regex_script_name'); el.value += '-reg'; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.popup-button-ok')?.click(); });
                await wait(page, 1600);
                check('源码补丁：编辑关闭的正则不重载聊天（marker 还在、无 /api/chats/get）', await page.evaluate(() => Boolean(document.querySelector('#chat .mes[data-stmd-no-reload-marker="1"]'))) && chatGets === before, `chatGets=${chatGets - before}`);
            }
        }
    }

    check('页面无 pageerror', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (error) {
    check('回归脚本执行完成', false, String(error?.stack || error).slice(0, 600));
} finally {
    await browser.close();
}

console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 项通过`);
if (failed) process.exitCode = 1;
