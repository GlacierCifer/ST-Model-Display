// 昼夜模式回归夹具：四个动作都要真生效，且刷新后不强制切换
// 前提：本地酒馆在跑（默认 127.0.0.1:8000）。
//
// 会临时切主题/切壁纸，并会把插件设置写进服务端（第二段要跨刷新验证），
// 所以还原必须走酒馆自己的保存流程：
//   先把设置对象写回内存 → 再切回原主题（这一步的 /theme 会顺带把还原后的设置存盘）
//   → 补回原壁纸 → 等去抖存盘落盘 → 清掉本机记录。
// 顺序反了会把测试用的预设/主题留在 settings.json 里（踩过）。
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

/** 结构比较：JSON 的键顺序不该影响「设置是否还原」的结论 */
const sameJson = (a, b) => {
    const norm = (value) => {
        if (Array.isArray(value)) return value.map(norm);
        if (value && typeof value === 'object') {
            return Object.keys(value).sort().reduce((acc, key) => {
                acc[key] = norm(value[key]);
                return acc;
            }, {});
        }
        return value;
    };
    return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
};

// 用酒馆自带的轻量主题试切换（这些是默认就有的，不依赖任何美化主题）
const SWEEP_THEMES = ['Azure', 'Cappuccino', 'Dark Lite', '极简灰'];

const browser = await chromium.launch(fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : { channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message.slice(0, 140)));

const open = async () => {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(9000);
};

/** 页面里的还原动作：任何一步失败都要能收尾。
 *  备份同时写进 localStorage——第二段会刷新页面，刷新后页面里的模块对象是新的，
 *  只存在内存里的备份会丢。 */
const restoreInPage = () => page.evaluate(async () => {
    const st = window.SillyTavern.getContext();
    const m = window.__stmdDayNight;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem('stmd.harness.backup') || 'null'); } catch { /* ignore */ }
    const backup = m?._harnessBackup || saved?.settings || null;
    const origTheme = m?._harnessOrigTheme || saved?.theme || null;
    const origWallpaper = m?._harnessOrigWallpaper || saved?.wallpaper || '';
    if (!m || !st || !backup) return { ok: false, why: '没有备份' };
    m.unwatch();
    Object.assign(m.getSettings(), backup);
    m.saveSettings = window.__stmdDayNightSave ?? m.saveSettings;
    if (origTheme) await m.applyTheme(origTheme);
    if (origWallpaper) await m.applyWallpaper(origWallpaper);
    m.clearRecord();
    try { localStorage.removeItem('stmd.harness.backup'); } catch { /* ignore */ }
    st.saveSettingsDebounced?.();
    await new Promise((r) => setTimeout(r, 1600));
    return {
        ok: true,
        theme: st.powerUserSettings.theme,
        wallpaper: await m.currentWallpaper(),
        dayNight: JSON.parse(JSON.stringify(m.getSettings())),
    };
});

try {
    await open();
    const hasModule = await page.evaluate(() => !!window.__stmdDayNight);
    if (!hasModule) {
        console.error('夹具前提不满足：昼夜模块未暴露（扩展是否已安装/启用？）');
        process.exit(2);
    }

    // ── 第一段：功能正确性（不跨刷新） ──
    const out = await page.evaluate(async (sweepNames) => {
        const m = window.__stmdDayNight;
        const st = window.SillyTavern.getContext();
        const s = m.getSettings();
        const backup = JSON.parse(JSON.stringify(s));
        const origSave = m.saveSettings;
        m.saveSettings = () => {};   // 这一段不写设置（酒馆自己存盘照旧）

        const origTheme = st.powerUserSettings.theme;
        const origWallpaper = await m.currentWallpaper();
        const themes = m.listThemes();
        const otherTheme = themes.find((name) => name !== origTheme);
        const bgs = await m.listBackgrounds();
        const dayBg = bgs.find((name) => name !== origWallpaper);
        const nightBg = bgs.find((name) => name !== dayBg && name !== origWallpaper);
        const result = { origTheme, origWallpaper, otherTheme, dayBg, nightBg };

        // 记录给收尾用（localStorage 里也放一份：第二段要刷新，刷新后内存里的会丢）
        m._harnessBackup = backup;
        m._harnessOrigTheme = origTheme;
        m._harnessOrigWallpaper = origWallpaper;
        m._harnessOrigSave = origSave;
        window.__stmdDayNightSave = origSave;
        try {
            localStorage.setItem('stmd.harness.backup', JSON.stringify({
                settings: backup,
                theme: origTheme,
                wallpaper: origWallpaper,
            }));
        } catch { /* ignore */ }
        result.originalSettings = backup;

        // A) 用酒馆自带的轻量主题走一圈：每个都要真的切过去
        result.sweep = [];
        for (const name of sweepNames.filter((n) => themes.includes(n))) {
            const r = await m.applyTheme(name);
            await new Promise((resolve) => setTimeout(resolve, 250));
            result.sweep.push({ name, result: r, now: st.powerUserSettings.theme, cssLen: st.powerUserSettings.custom_css?.length || 0 });
        }
        await m.applyTheme(origTheme);

        // B) 固定夜间：主题 + 壁纸都要换
        s.enabled = true;                       // 总开关
        s.mode = 'night';
        s.theme = { enabled: true, day: origTheme, night: otherTheme };
        s.wallpaper = { enabled: true, day: dayBg || '', night: nightBg || '' };
        result.night = await m.apply('harness-night');
        result.themeAfterNight = st.powerUserSettings.theme;
        result.wallpaperAfterNight = await m.currentWallpaper();
        result.mqAfterNight = !!m._mq;

        // C) 固定日间：换回另一套
        s.mode = 'day';
        result.day = await m.apply('harness-day');
        result.themeAfterDay = st.powerUserSettings.theme;
        result.wallpaperAfterDay = await m.currentWallpaper();
        result.mqAfterDay = !!m._mq;

        // D) 跟随设备：装了监听；关掉两个动作后要卸掉
        s.mode = 'follow';
        await m.apply('harness-follow');
        result.mqFollowEnabled = !!m._mq;
        s.theme.enabled = false;
        s.wallpaper.enabled = false;
        await m.apply('harness-follow-idle');
        result.mqFollowIdle = !!m._mq;

        // D2) 总开关关掉：什么都不该做
        s.enabled = false;
        const themeBeforeDisabled = st.powerUserSettings.theme;
        s.mode = 'night';
        await m.apply('harness-disabled');
        result.disabledDidNothing = st.powerUserSettings.theme === themeBeforeDisabled;
        result.disabledNoWatch = !m._mq;

        // E) 面板：三态按钮 + 四个下拉 + 重新应用按钮
        result.panel = {
            modeButtons: document.querySelectorAll('.stmd-seg-btn[data-dn-field="mode"]').length,
            masterToggle: !!document.getElementById('misc_day_night_toggle'),
            reapply: !!document.getElementById('stmd_dn_reapply'),
            masterPanelHidden: document.getElementById('day_night_settings_panel')?.style.display === 'none',
            selects: ['wallpaper_day', 'wallpaper_night', 'theme_day', 'theme_night']
                .map((id) => ({ id, options: document.getElementById(`stmd_dn_${id}`)?.options.length ?? -1 })),
        };
        s.enabled = true;

        // G) 列表同步：酒馆壁纸墙变了要被观察到（面板没开时只记脏，不发请求）
        m._listsDirty = false;
        const gallery = document.getElementById('bg_menu_content');
        const probe = document.createElement('span');
        gallery?.appendChild(probe);
        await new Promise((resolve) => setTimeout(resolve, 900));
        result.listDirtyAfterMutation = m._listsDirty === true;
        probe.remove();
        m._listsDirty = false;

        // G2) 主题下拉的变化同样要被观察到（导入主题时酒馆会往 #themes 追加 option）
        const themeProbe = document.createElement('option');
        themeProbe.value = '__stmd_harness_probe__';
        document.getElementById('themes')?.appendChild(themeProbe);
        await new Promise((resolve) => setTimeout(resolve, 900));
        result.themeDirtyAfterMutation = m._listsDirty === true;
        themeProbe.remove();
        m._listsDirty = false;

        // F) 「上次记录」：同一档 + 同一目标 → 自动路径应跳过
        s.mode = 'follow';
        s.theme = { enabled: true, day: origTheme, night: otherTheme };
        s.wallpaper = { enabled: false, day: '', night: '' };
        await m.apply('manual-force', { force: true });
        const record = m.readRecord();
        const skip = await m.apply('init');          // 模拟刷新时的自动路径
        result.record = record;
        result.skipSkipped = skip.skipped === true;
        const forced = await m.apply('init', { force: true });   // 强制时应恢复执行
        result.forceSkipped = forced.skipped === true;

        // 收尾状态留给第二段：模式=日间，日间主题=原主题（要真存盘）
        m.saveSettings = origSave;
        s.mode = 'day';
        s.theme = { enabled: true, day: origTheme, night: otherTheme };
        s.wallpaper = { enabled: false, day: '', night: '' };
        return result;
    }, SWEEP_THEMES);

    console.log('\n轻量主题切换：');
    out.sweep.forEach((item) => console.log(`  ${item.name} → ${item.now}（${item.result}，CSS ${item.cssLen} 字符）`));
    console.log('\n结果:', JSON.stringify(out, null, 1));

    // ── 第二段：跨刷新验证「不重复强制切换」 ──
    // 1) 固定日间 + 日间主题=原主题，写进服务端
    await page.evaluate(async () => {
        const m = window.__stmdDayNight;
        const s = m.getSettings();
        s.enabled = true;
        s.enabled = true;
        s.mode = 'day';
        s.theme.enabled = true;
        s.wallpaper.enabled = false;
        m.saveSettings();                       // 真存盘
        m.clearRecord();
        await m.apply('manual');                // 切到日间主题 + 记下记录
        await new Promise((r) => setTimeout(r, 2200));
    });
    const dayTheme = await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme);
    const recordAfterDay = await page.evaluate(() => window.__stmdDayNight.readRecord());

    // 2) 用户手动换成别的主题
    const manualTheme = out.sweep.find((item) => item.name !== out.origTheme)?.name || 'Azure';
    await page.evaluate(async (name) => {
        await window.__stmdDayNight.applyTheme(name);
        await new Promise((r) => setTimeout(r, 2200));
    }, manualTheme);
    const themeBeforeReload = await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme);

    // 3) 刷新：自动路径应因「上次记录一致」而跳过，主题保持用户手动选的那个
    await open();
    const themeAfterReload = await page.evaluate(() => window.SillyTavern.getContext().powerUserSettings.theme);
    const statusAfterReload = await page.evaluate(() => document.getElementById('stmd_dn_status')?.textContent || '');
    const recordAfterReload = await page.evaluate(() => window.__stmdDayNight.readRecord());

    console.log('\n刷新前主题 =', themeBeforeReload, '；刷新后 =', themeAfterReload);
    console.log('刷新后状态行 =', statusAfterReload);
    check('切换轻量主题：每个都真的切过去了',
        out.sweep.length > 0 && out.sweep.every((item) => item.now === item.name && item.result === 'ok'),
        out.sweep.map((i) => `${i.name}:${i.now}`).join(', '));
    check('固定夜间 → 主题已切换', out.themeAfterNight === out.otherTheme, `${out.origTheme} → ${out.themeAfterNight}`);
    check('固定夜间 → 壁纸已切换', out.wallpaperAfterNight === out.nightBg, String(out.wallpaperAfterNight));
    check('固定夜间 → 不装设备监听', out.mqAfterNight === false);
    check('固定日间 → 主题切回', out.themeAfterDay === out.origTheme, String(out.themeAfterDay));
    check('固定日间 → 壁纸切回', out.wallpaperAfterDay === out.dayBg, String(out.wallpaperAfterDay));
    check('固定日间 → 不装设备监听', out.mqAfterDay === false);
    check('跟随设备 + 有动作 → 装监听', out.mqFollowEnabled === true);
    check('跟随设备 + 没动作 → 卸监听', out.mqFollowIdle === false);
    check('面板：三态按钮 3 个', out.panel.modeButtons === 3, String(out.panel.modeButtons));
    check('面板：有总开关（和全局字体替换一致）', out.panel.masterToggle === true);
    check('面板：总开关关着时整块收起', out.panel.masterPanelHidden === true);
    check('总开关关掉：不执行任何切换', out.disabledDidNothing === true);
    check('总开关关掉：不装设备监听', out.disabledNoWatch === true);
    check('面板：有「重新应用」按钮', out.panel.reapply === true);
    check('面板：四个下拉都有选项', out.panel.selects.every((s) => s.options > 1), JSON.stringify(out.panel.selects));
    check('列表同步：酒馆壁纸墙变化会被观察到', out.listDirtyAfterMutation === true);
    check('列表同步：酒馆主题下拉变化会被观察到', out.themeDirtyAfterMutation === true);
    check('上次记录：自动路径与记录一致时跳过', out.skipSkipped === true);
    check('上次记录：强制时仍然执行', out.forceSkipped === false);
    check('刷新后：不强制切回预设（保持用户手动选的主题）',
        themeAfterReload === themeBeforeReload && themeAfterReload === manualTheme,
        `${themeBeforeReload} → ${themeAfterReload}`);
    check('刷新后：状态行说明跳过了', statusAfterReload.includes('不重复切换'), statusAfterReload);
    check('刷新后：记录还在', recordAfterReload?.effective === 'day', JSON.stringify(recordAfterReload));
    check('页面无脚本错误', errs.length === 0, errs.join(' | '));

    // 收尾：还原并核对
    const restored = await restoreInPage();
    await page.waitForTimeout(1500);
    console.log('\n还原后：', JSON.stringify(restored));
    check('还原：主题回到原样', restored.theme === out.origTheme, `${restored.theme}（原 ${out.origTheme}）`);
    check('还原：昼夜设置回到原样', sameJson(restored.dayNight, out.originalSettings),
        `${JSON.stringify(restored.dayNight)}（原 ${JSON.stringify(out.originalSettings)}）`);
} finally {
    // 任何时候崩了都要尽量还原一次（幂等）
    try { await restoreInPage(); } catch { /* ignore */ }
    await browser.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exitCode = failed ? 1 : 0;
