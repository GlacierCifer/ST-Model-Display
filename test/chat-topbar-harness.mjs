/**
 * Chat Top Bar 离线 DOM 夹具：node test/chat-topbar-harness.mjs
 *
 * 不连酒馆、不连后端、不加载 style.css/旧插件：用 esbuild 把真实的
 * modules/ChatTopBar.js 打进一个带 #top-settings-holder / #chat / .mes_text 的假页面，
 * 再在 Chromium 里用真实鼠标/键盘事件驱动。验证单测覆盖不到的交互：
 *   - 默认关闭、开启后 #chat 不被推下去且首屏消息不被 bar 遮住（spacer 几何）
 *   - 背景两档自包含（无主题 CSS 也能算出透明 / blur）
 *   - 刷新就地二次确认（首击不刷新、超时复原、窗口内第二击整页刷新）
 *   - 搜索高亮：大小写/多词/正则元字符/HTML 字面量、不筛选、不破坏消息 DOM、清空与切聊天清理
 *   - 聊天记录下拉：排序、当前选中、切换调用、群聊、无聊天禁用态
 *   - 翻页：短按约 85% 视口、长按 550ms 回底/回顶且不叠加 short page、键盘可达
 *   - 设置卡：renderSettingsHtml + bindSettingsEvents，背景切换落盘并即时生效
 *
 * 为什么值得单独一套：这些行为（滚动、布局、事件顺序、确认态）写错时纯逻辑单测抓不到，
 * 只能在真实渲染里点出来。夹具不依赖酒馆登录/后端，CI 里可跑。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { loadChromium } from './playwright-loader.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CHROME = 'D:/chrome-win/chrome.exe';
const STUB = path.join(HERE, 'chat-topbar', 'stub-tavern.js');
const ENTRY = path.join(HERE, 'chat-topbar', 'fixture.js');

const results = [];
const check = (name, ok, detail = '') => {
    results.push({ name, ok });
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

const readLocaleMessages = (locale) => {
    const dir = path.join(ROOT, 'modules', 'messages', locale);
    const dict = {};
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
        Object.assign(dict, JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
    }
    return dict;
};

const MESSAGES = { zh: readLocaleMessages('zh'), en: readLocaleMessages('en') };
const zhText = (pattern) => Object.values(MESSAGES.zh).find((value) => typeof value === 'string' && pattern.test(value)) || '';

const FILLERS = Array.from({ length: 15 }, (_, i) => `
    <div class="mes" is_user="false" data-id="${i + 3}">
        <div class="mes_block">
            <div class="ch_name"><span class="name_text">角色${i + 3}</span></div>
            <div class="mes_text"><p>第 ${i + 3} 楼内容，用来把聊天撑长以便翻页。filler text only.</p></div>
        </div>
    </div>`).join('\n');

const HTML = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<style>
html,body{margin:0;height:100%;font-family:"Microsoft YaHei",sans-serif;background:#f3f1ec;color:#222}
*{box-sizing:border-box}
/* 贴近用户当前主题：顶栏在文档流里悬浮在聊天之上；#sheld 全屏出血 top:0；
   #chat 是 flex 列、padding-top=顶栏高+16（64px），所以 #chat 顶部仍是 0。 */
#top-settings-holder{position:relative;height:48px;z-index:90;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12)}
#top-bar{height:48px;display:flex;align-items:center;padding:0 12px;font-size:13px}
#sheld{position:absolute;top:0;left:0;right:0;bottom:0;display:flex;flex-direction:column}
#chat{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;overflow-y:auto;padding:64px 18px 0;background:#faf8f4}
#form_sheld{flex:0 0 64px;background:#fff;display:flex;align-items:center;padding:0 12px}
#send_form{width:100%;display:flex}
#send_textarea{width:100%;height:40px}
.mes{flex:0 0 auto;margin:0 0 16px;min-height:104px;padding:8px 10px;background:#fff;border-radius:10px}
.mes .ch_name{font-weight:600;margin-bottom:4px}
.mes .mes_text p{margin:0 0 6px}
.mes .mes_text pre{background:#eee;padding:4px 6px;border-radius:6px;overflow:auto}
img.inline-img{width:12px;height:12px;vertical-align:middle}
</style></head>
<body>
<div id="top-settings-holder"><div id="top-bar"><span>顶部工具栏（夹具，不是搜索范围）</span></div></div>
<div id="sheld">
  <div id="chat">
    <div class="mes" is_user="true" data-id="0"><div class="mes_block"><div class="ch_name"><span class="name_text">我</span></div><div class="mes_text"><p>Hello <b>world</b> 搜索测试 .* 特殊字符 [x] (y) $1 <span class="keep">保留节点</span></p></div></div></div>
    <div class="mes" is_user="false" data-id="1"><div class="mes_block"><div class="ch_name"><span class="name_text">阿明</span></div><div class="mes_text"><p>hello WORLD 第二楼带 <img class="inline-img" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="pic"> 图片</p><pre><code>const a = "hello world";</code></pre></div></div></div>
    <div class="mes" is_user="false" data-id="2"><div class="mes_block"><div class="ch_name"><span class="name_text">阿明</span></div><div class="mes_text"><p>安全测试 &lt;img src=x onerror="window.__pwned=1"&gt; 和 &lt;script&gt;window.__pwned=2&lt;/script&gt; 文本</p></div></div></div>
    ${FILLERS}
  </div>
  <div id="form_sheld"><div id="send_form"><textarea id="send_textarea"></textarea></div></div>
</div>
<script src="fixture.js"></script>
</body></html>`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stmd-ctb-'));

async function prepare() {
    await build({
        entryPoints: [ENTRY],
        outfile: path.join(tmp, 'fixture.js'),
        bundle: true,
        format: 'iife',
        logLevel: 'warning',
        plugins: [{
            name: 'tavern-stub',
            setup(build) {
                // modules/ChatTopBar.js 对酒馆本体的 import（仓库里不存在的 script.js / extensions.js /
                // scripts/*.js）统一指到 stub；本地真实存在的文件保持原样。
                build.onResolve({ filter: /(?:^|\/)(?:script|extensions)\.js$|\/scripts\/[^/]+\.js$/ }, (args) => {
                    if (args.path.startsWith('.')) {
                        const abs = path.resolve(args.resolveDir, args.path);
                        if (fs.existsSync(abs)) return null;
                    }
                    return { path: STUB };
                });
            },
        }],
    });
    fs.writeFileSync(path.join(tmp, 'index.html'), HTML);
    return pathToFileURL(path.join(tmp, 'index.html')).href;
}

const launchOptions = fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : (process.platform === 'win32' ? { channel: 'msedge', headless: true } : { headless: true });

const chromium = await loadChromium();
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (error) => pageErrors.push(String(error?.message || error).slice(0, 200)));
page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 200)); });

const settleScroll = async () => {
    let last = null;
    let stable = 0;
    for (let i = 0; i < 50; i += 1) {
        const pos = await page.evaluate(() => Math.round(document.getElementById('chat').scrollTop));
        if (pos === last) { stable += 1; if (stable >= 3) return pos; } else { stable = 0; last = pos; }
        await page.waitForTimeout(50);
    }
    return last;
};

const resetScroll = async (top = 0) => {
    await page.waitForTimeout(350); // 让上一段平滑滚动结束，避免它继续推进
    await page.evaluate((value) => {
        const chat = document.getElementById('chat');
        chat.scrollTop = value;
        window.__scrollCalls = [];
    }, top);
};

const scrollTop = () => page.evaluate(() => Math.round(document.getElementById('chat').scrollTop));

const setSearch = async (value) => {
    await page.evaluate((v) => {
        const input = document.getElementById('stmd-ctb-search');
        if (!input) throw new Error('找不到搜索框 #stmd-ctb-search');
        input.value = v;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
};

const waitForSearch = async (predicate, timeout = 4000) => {
    try {
        await page.waitForFunction(predicate, { timeout });
        return true;
    } catch {
        return false;
    }
};

const optionSnapshot = () => page.evaluate(() => {
    const select = document.getElementById('stmd-ctb-chat');
    if (!select) return null;
    return {
        disabled: select.disabled,
        value: select.value,
        options: [...select.options].map((option) => ({
            value: option.value, text: option.textContent.trim(), selected: option.selected, disabled: option.disabled,
        })),
    };
});

const restoreCharacterContext = async (overrides = {}) => {
    await page.evaluate((extra) => {
        window.__makeContext({
            characterId: 0,
            groupId: null,
            groups: [],
            chatId: 'chat-b',
            getCurrentChatId: () => 'chat-b',
            ...extra,
        });
        window.__tavern.eventSource.emit(window.__tavern.event_types.CHAT_CHANGED);
    }, overrides);
    await page.waitForTimeout(400);
};

try {
    await page.addInitScript((messages) => { globalThis.__STMD_TEST_MESSAGES__ = messages; }, MESSAGES);
    await page.goto(await prepare(), { waitUntil: 'load', timeout: 30000 });
    await page.waitForFunction(() => globalThis.__fixtureReady === true, { timeout: 10000 });

    // ── 0. 基线：记住原始 DOM 节点/文本/几何，后面用来证明「没破坏消息 DOM / 没推 #chat」
    await page.evaluate(() => {
        const chat = document.getElementById('chat');
        window.__before = {
            nodes: [...document.querySelectorAll('#chat .mes_text b, #chat .mes_text .keep, #chat .mes_text img, #chat .mes_text pre, #chat .mes_text code')],
            html: [...document.querySelectorAll('#chat .mes_text')].map((el) => el.innerHTML),
            text: [...document.querySelectorAll('#chat .mes_text')].map((el) => el.textContent),
            mesCount: document.querySelectorAll('#chat .mes').length,
            chatTop: chat.getBoundingClientRect().top,
            chatClientHeight: chat.clientHeight,
            firstChildClass: chat.firstElementChild?.className || '',
            chatChildren: chat.children.length,
            imgs: document.querySelectorAll('#chat img').length,
            scripts: document.querySelectorAll('#chat script').length,
        };
    });

    // ── 1. 初始化与默认关闭
    const initInfo = await page.evaluate(() => {
        window.__makeContext({ chatId: 'chat-b', getCurrentChatId: () => 'chat-b' });
        window.__ChatTopBar.init();
        return {
            exports: Object.keys(window.__ctbModule).sort(),
            settings: window.__ChatTopBar.getSettings(),
            enabled: window.__ChatTopBar.isEnabled(),
            bar: !!document.getElementById('stmd-chat-topbar'),
            spacer: !!document.getElementById('stmd-ctb-spacer'),
        };
    });
    const requiredExports = ['ChatTopBar', 'DEFAULT_SETTINGS', 'LONG_PRESS_MS', 'PAGE_FACTOR', 'REFRESH_CONFIRM_MS',
        'tapRefresh', 'pageStep', 'pageTarget', 'isLongPress', 'queryTerms', 'highlightSegments',
        'normalizeCharacterChats', 'normalizeGroupChats', 'normalizeBackground', 'spacerHeight'];
    const missingExports = requiredExports.filter((name) => !initInfo.exports.includes(name));
    check('模块导出齐全（纯逻辑 helper 可测）', missingExports.length === 0, missingExports.join(','));
    check('默认关闭：init 后不渲染栏目、不插 spacer', initInfo.enabled === false && initInfo.bar === false && initInfo.spacer === false);
    check('默认设置 enabled=false / background=transparent',
        initInfo.settings.enabled === false && initInfo.settings.background === 'transparent',
        JSON.stringify(initInfo.settings));

    // ── 2. 开启后的几何：bar 是浮层、#chat 仍在 top=0、首屏消息不被遮
    await page.evaluate(() => { window.__ChatTopBar.setEnabled(true); });
    await page.waitForFunction(() => !!document.getElementById('stmd-chat-topbar') && !!document.getElementById('stmd-ctb-spacer'), { timeout: 4000 });
    await page.waitForTimeout(250); // 等一帧测量/布局

    const geo = await page.evaluate(() => {
        const bar = document.getElementById('stmd-chat-topbar');
        const chat = document.getElementById('chat');
        const spacer = document.getElementById('stmd-ctb-spacer');
        const firstMes = document.querySelector('#chat .mes');
        const topbar = document.getElementById('top-settings-holder');
        const chatStyle = getComputedStyle(chat);
        const barStyle = getComputedStyle(bar);
        return {
            barRect: bar.getBoundingClientRect().toJSON(),
            barPosition: barStyle.position,
            chatRect: chat.getBoundingClientRect().toJSON(),
            chatClientHeight: chat.clientHeight,
            chatPaddingTop: parseFloat(chatStyle.paddingTop),
            spacerRect: spacer.getBoundingClientRect().toJSON(),
            spacerIsFirst: chat.firstElementChild === spacer,
            spacerId: spacer.id,
            firstMesTop: firstMes.getBoundingClientRect().top,
            topbarBottom: topbar.getBoundingClientRect().bottom,
            controls: ['stmd-ctb-refresh', 'stmd-ctb-chat', 'stmd-ctb-search', 'stmd-ctb-page-up', 'stmd-ctb-page-down']
                .map((id) => ({ id, exists: !!document.getElementById(id) })),
            wrap: !!document.querySelector('.stmd-ctb-select-wrap #stmd-ctb-chat'),
            arrow: !!document.querySelector('.stmd-ctb-select-wrap svg'),
        };
    });
    check('栏目的五个控件齐全（刷新/记录下拉/搜索/上翻页/下翻页）',
        geo.controls.every((item) => item.exists), geo.controls.filter((item) => !item.exists).map((item) => item.id).join(','));
    check('记录下拉包在 .stmd-ctb-select-wrap 里且带自绘箭头 svg', geo.wrap && geo.arrow);
    check('bar 是浮层（position fixed/absolute），不在文档流里',
        geo.barPosition === 'fixed' || geo.barPosition === 'absolute', geo.barPosition);
    check('bar 定位在实测顶栏底部（#top-settings-holder bottom）',
        Math.abs(geo.barRect.top - geo.topbarBottom) <= 1, `barTop=${geo.barRect.top} topbarBottom=${geo.topbarBottom}`);
    check('#chat 顶仍在 0，没有被栏目推下去', Math.abs(geo.chatRect.top - 0) <= 0.5, `chatTop=${geo.chatRect.top}`);
    check('#chat 高度/位置未被改变（不挤压聊天区）',
        geo.chatClientHeight === await page.evaluate(() => window.__before.chatClientHeight),
        `now=${geo.chatClientHeight}`);
    check('spacer 是 #chat 第一个子元素', geo.spacerIsFirst, `first=${geo.spacerId}`);
    const expectedSpacer = Math.max(0, geo.topbarBottom + geo.barRect.height - geo.chatRect.top - geo.chatPaddingTop);
    check('spacer 高度符合公式 topbarBottom+barHeight−chatTop−paddingTop',
        Math.abs(geo.spacerRect.height - expectedSpacer) <= 1.5,
        `spacer=${geo.spacerRect.height} expected=${expectedSpacer} (topbarBottom=${geo.topbarBottom} barH=${geo.barRect.height} chatTop=${geo.chatRect.top} paddingTop=${geo.chatPaddingTop})`);
    check('首屏第一条消息在 bar 下方，不被遮住',
        geo.firstMesTop >= geo.barRect.bottom - 1 && geo.firstMesTop >= geo.topbarBottom,
        `firstMesTop=${geo.firstMesTop} barBottom=${geo.barRect.bottom}`);

    // 回归（2027-01-01 云端真机发现）：酒馆载入/切换聊天时会重写 #chat 的 innerHTML，
    // 首个子节点 spacer 也会被一起删掉。模块必须靠 MutationObserver 把它插回；
    // 若原本贴着底部，插回后还要继续贴底。离线夹具之前没有模拟这一步，漏掉了该问题。
    await page.evaluate(() => {
        const chat = document.getElementById('chat');
        chat.scrollTop = chat.scrollHeight - chat.clientHeight;
        const messages = [...chat.children].filter((el) => el.id !== 'stmd-ctb-spacer');
        chat.replaceChildren(...messages);
    });
    await page.waitForFunction(() => document.getElementById('stmd-ctb-spacer')
        && document.getElementById('chat').firstElementChild?.id === 'stmd-ctb-spacer', { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(250);
    const rewritten = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        const spacer = document.getElementById('stmd-ctb-spacer');
        const topbar = document.getElementById('top-settings-holder');
        const bar = document.getElementById('stmd-chat-topbar');
        const firstMes = chat.querySelector('.mes');
        const cs = getComputedStyle(chat);
        const expected = Math.max(0, topbar.getBoundingClientRect().bottom + bar.getBoundingClientRect().height
            - chat.getBoundingClientRect().top - (parseFloat(cs.paddingTop) || 0));
        return {
            spacerExists: !!spacer,
            spacerCount: document.querySelectorAll('#stmd-ctb-spacer').length,
            spacerIsFirst: !!spacer && chat.firstElementChild === spacer,
            spacerHeight: spacer ? spacer.getBoundingClientRect().height : -1,
            expected,
            atBottom: Math.abs(chat.scrollHeight - chat.scrollTop - chat.clientHeight) <= 2,
            mesCount: chat.querySelectorAll('.mes').length,
            firstMesTop: firstMes ? firstMes.getBoundingClientRect().top : null,
            barBottom: bar.getBoundingClientRect().bottom,
            scrollTop: chat.scrollTop,
            scrollHeight: chat.scrollHeight,
            clientHeight: chat.clientHeight,
        };
    });
    check('聊天内容被重写后：spacer 自动插回、只有一个、高度仍正确',
        rewritten.spacerExists && rewritten.spacerCount === 1 && rewritten.spacerIsFirst
            && Math.abs(rewritten.spacerHeight - rewritten.expected) <= 1.5,
        JSON.stringify(rewritten));
    check('聊天内容被重写后：原本贴底仍保持贴底，消息数量未变',
        rewritten.atBottom && rewritten.mesCount === 18,
        JSON.stringify({ atBottom: rewritten.atBottom, mesCount: rewritten.mesCount, scrollTop: rewritten.scrollTop, scrollHeight: rewritten.scrollHeight, clientHeight: rewritten.clientHeight }));

    // 回归：酒馆原生 #show_more_messages 是 order:-1（见 ST public/style.css），
    // 会排在默认 order:0 的 spacer 前面、顶部露到栏底下；同时滚动条 overlay 的轨道是
    // order:-9999 !important，必须继续排第一（否则 sticky 轨道位置错，滑块会反向/停半路）。
    // 所以 spacer 用 -9998：压过 show_more，但不抢滚动条轨道的首位。
    const orderInfo = await page.evaluate(async () => {
        const chat = document.getElementById('chat');
        chat.scrollTop = 0;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const overlay = document.createElement('div');
        overlay.id = 'ctb-overlay-probe';
        overlay.style.cssText = 'order:-9999; flex:0 0 auto; height:0;';
        chat.appendChild(overlay);
        const probe = document.createElement('div');
        probe.id = 'ctb-order-probe';
        probe.textContent = 'Show more messages';
        probe.style.cssText = 'order:-1; flex:0 0 auto; height:10px;';
        chat.appendChild(probe);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const spacer = document.getElementById('stmd-ctb-spacer');
        const sp = spacer.getBoundingClientRect();
        const pp = probe.getBoundingClientRect();
        const op = overlay.getBoundingClientRect();
        const result = {
            spacerOrder: getComputedStyle(spacer).order,
            spacerTop: sp.top,
            spacerBottom: sp.bottom,
            probeTop: pp.top,
            probeAfterSpacer: pp.top >= sp.bottom - 0.5,
            probeBelowBar: pp.top >= document.getElementById('stmd-chat-topbar').getBoundingClientRect().bottom - 0.5,
            overlayTop: op.top,
            overlayBeforeSpacer: op.top <= sp.top + 0.5,
        };
        overlay.remove();
        probe.remove();
        return result;
    });
    check('spacer 排在 order:-1 的 Show more 之前，且不抢 order:-9999 的滚动条轨道首位',
        orderInfo.spacerOrder === '-9998' && orderInfo.probeAfterSpacer && orderInfo.probeBelowBar && orderInfo.overlayBeforeSpacer,
        JSON.stringify(orderInfo));

    const writtenKeys = await page.evaluate(() => Object.keys(window.__tavern.extension_settings.misc_beautify).sort());
    check('设置只写自己的 chatTopBar 键（不碰旧插件/其它设置）',
        JSON.stringify(writtenKeys) === JSON.stringify(['chatTopBar']), JSON.stringify(writtenKeys));
    // iOS 长按：按钮不能弹系统 callout / 选中文字；Chromium 读不到 -webkit-touch-callout 的计算值，
    // 所以既查计算后的 user-select/touch-action，也查模块自注入样式里确实声明了 callout。
    const iosGuard = await page.evaluate(() => {
        const button = document.getElementById('stmd-ctb-page-down');
        const cs = getComputedStyle(button);
        const cssText = [...document.querySelectorAll('style')].map((el) => el.textContent || '').join('\n');
        const contextmenu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
        button.dispatchEvent(contextmenu);
        return {
            userSelect: cs.userSelect,
            touchAction: cs.touchAction,
            calloutNoneDeclared: /-webkit-touch-callout\s*:\s*none/.test(cssText),
            userSelectNoneDeclared: /-webkit-user-select\s*:\s*none/.test(cssText),
            contextmenuPrevented: contextmenu.defaultPrevented,
        };
    });
    check('iOS 长按保护：按钮禁 callout/选中、touch-action=manipulation、contextmenu 被拦',
        iosGuard.calloutNoneDeclared && iosGuard.userSelectNoneDeclared && iosGuard.userSelect === 'none'
        && iosGuard.touchAction === 'manipulation' && iosGuard.contextmenuPrevented === true,
        JSON.stringify(iosGuard));

    // ── 3. 背景三档自包含（夹具没有加载 style.css / 主题变量）
    const bgState = () => page.evaluate(() => {
        const bar = document.getElementById('stmd-chat-topbar');
        const pick = (el) => {
            if (!el) return null;
            const cs = getComputedStyle(el);
            return {
                backgroundColor: cs.backgroundColor,
                backgroundImage: cs.backgroundImage,
                backdropFilter: cs.backdropFilter || cs.webkitBackdropFilter || '',
            };
        };
        return {
            dataBg: bar.dataset.bg,
            bar: pick(bar),
            select: pick(document.getElementById('stmd-ctb-chat')),
            search: pick(document.getElementById('stmd-ctb-search')),
            settings: window.__ChatTopBar.getSettings().background,
            persisted: window.__tavern.extension_settings.misc_beautify?.chatTopBar?.background,
        };
    });
    const alphaOf = (color) => {
        if (!color || color === 'transparent') return 0;
        const match = /rgba?\(([^)]+)\)/.exec(color);
        if (!match) return color.includes('oklch') || color.includes('color(') ? 1 : 0;
        const parts = match[1].split(/[,\s/]+/).filter(Boolean);
        return parts.length >= 4 ? Number(parts[3]) : 1;
    };
    const bgDefault = await bgState();
    check('默认背景：data-bg=transparent 且栏底完全透明、无背景模糊',
        bgDefault.dataBg === 'transparent' && alphaOf(bgDefault.bar.backgroundColor) === 0 && bgDefault.bar.backdropFilter === 'none'
        && bgDefault.select.backdropFilter === 'none' && bgDefault.search.backdropFilter === 'none',
        JSON.stringify(bgDefault));

    await page.evaluate(() => { window.__ChatTopBar.setBackground('blur'); });
    await page.waitForTimeout(120);
    const bgBlur = await bgState();
    check('整条模糊：data-bg=blur，整条栏有自带底色 + blur，两个控件不单独加模糊',
        bgBlur.dataBg === 'blur'
        && (alphaOf(bgBlur.bar.backgroundColor) > 0 || bgBlur.bar.backgroundImage !== 'none')
        && /blur\(/.test(bgBlur.bar.backdropFilter)
        && bgBlur.select.backdropFilter === 'none' && bgBlur.search.backdropFilter === 'none',
        JSON.stringify(bgBlur));
    check('整条模糊：写入设置并落盘',
        bgBlur.settings === 'blur' && bgBlur.persisted === 'blur',
        `settings=${bgBlur.settings} persisted=${bgBlur.persisted}`);

    await page.evaluate(() => { window.__ChatTopBar.setBackground('field-blur'); });
    await page.waitForTimeout(120);
    const bgField = await bgState();
    check('仅输入框模糊：栏目本身透明无模糊，搜索框和下拉框各有自带底色 + blur',
        bgField.dataBg === 'field-blur'
        && alphaOf(bgField.bar.backgroundColor) === 0 && bgField.bar.backdropFilter === 'none'
        && alphaOf(bgField.select.backgroundColor) > 0 && alphaOf(bgField.search.backgroundColor) > 0
        && /blur\(/.test(bgField.select.backdropFilter) && /blur\(/.test(bgField.search.backdropFilter),
        JSON.stringify(bgField));
    check('仅输入框模糊：写入设置并落盘',
        bgField.settings === 'field-blur' && bgField.persisted === 'field-blur',
        `settings=${bgField.settings} persisted=${bgField.persisted}`);

    await page.evaluate(() => { window.__ChatTopBar.setBackground('不存在的模式'); });
    await page.waitForTimeout(120);
    const bgInvalid = await bgState();
    check('非法背景模式回退全透明并落盘 transparent',
        bgInvalid.dataBg === 'transparent' && bgInvalid.settings === 'transparent' && bgInvalid.persisted === 'transparent',
        JSON.stringify(bgInvalid));

    // ── 4. 搜索高亮：只标 .mes_text、不筛选、不破坏 DOM
    await setSearch('hello world');
    const marksAppeared = await waitForSearch(() => document.querySelectorAll('#stmd-ctb-hit, .stmd-ctb-hit').length >= 3);
    const search1 = await page.evaluate(() => {
        const marks = [...document.querySelectorAll('.stmd-ctb-hit')];
        return {
            marks: marks.length,
            markTexts: marks.map((mark) => mark.textContent),
            allInMesText: marks.every((mark) => !!mark.closest('.mes_text')),
            inChName: document.querySelectorAll('.ch_name .stmd-ctb-hit').length,
            text: [...document.querySelectorAll('#chat .mes_text')].map((el) => el.textContent),
            nodesConnected: window.__before.nodes.every((node) => node.isConnected),
            mesCount: document.querySelectorAll('#chat .mes').length,
            visibleMes: [...document.querySelectorAll('#chat .mes')].filter((el) => el.getBoundingClientRect().height > 0 && getComputedStyle(el).display !== 'none').length,
        };
    });
    const lowered = search1.markTexts.map((text) => text.toLowerCase());
    check('搜索：输入后出现高亮（多词、大小写不敏感、保留原文大小写）',
        marksAppeared && lowered.includes('hello') && lowered.includes('world') && search1.markTexts.includes('Hello') && search1.markTexts.includes('WORLD'),
        JSON.stringify(search1.markTexts));
    check('搜索：只高亮 .mes_text，不碰名字栏', search1.allInMesText && search1.inChName === 0, `inChName=${search1.inChName}`);
    const beforeMesCount = await page.evaluate(() => window.__before.mesCount);
    check('搜索：不筛选消息（条数不变、全部仍可见）',
        search1.mesCount === beforeMesCount && search1.visibleMes === beforeMesCount, `count=${search1.mesCount} visible=${search1.visibleMes} before=${beforeMesCount}`);
    check('搜索：高亮不改动消息文本（textContent 与搜索前一致）',
        JSON.stringify(search1.text) === JSON.stringify(await page.evaluate(() => window.__before.text)));
    check('搜索：原有元素节点仍连接（不是把 mes_text 整个重写）', search1.nodesConnected);

    // 名字栏里的「阿明」不应被高亮
    await setSearch('阿明');
    await page.waitForTimeout(500);
    const nameSearch = await page.evaluate(() => ({
        marks: document.querySelectorAll('.stmd-ctb-hit').length,
        inChName: document.querySelectorAll('.ch_name .stmd-ctb-hit').length,
    }));
    check('搜索：名字栏文字不在搜索范围（搜「阿明」0 命中）', nameSearch.marks === 0 && nameSearch.inChName === 0, JSON.stringify(nameSearch));

    // 正则元字符按字面量
    const metaChecks = [];
    for (const [term, expectedCount] of [['.*', 1], ['[x]', 1], ['(y)', 1], ['$1', 1]]) {
        await setSearch(term);
        await page.waitForTimeout(450);
        const snapshot = await page.evaluate(() => [...document.querySelectorAll('.stmd-ctb-hit')].map((mark) => mark.textContent));
        metaChecks.push({ term, marks: snapshot, ok: snapshot.length === expectedCount && snapshot.every((text) => text === term) });
    }
    check('搜索：正则元字符 .* [x] (y) $1 都按字面量命中，不会变成正则',
        metaChecks.every((item) => item.ok), JSON.stringify(metaChecks));

    // HTML 字面量安全
    await setSearch('onerror');
    // 不能只看「有 mark」——上一次搜索（$1）的 mark 还在 300ms 防抖窗口内；要等 onerror 真正命中。
    const htmlSearchOk = await waitForSearch(
        () => [...document.querySelectorAll('.stmd-ctb-hit')].some((mark) => mark.textContent === 'onerror'));
    const htmlSearch = await page.evaluate(() => ({
        marks: [...document.querySelectorAll('.stmd-ctb-hit')].map((mark) => mark.textContent),
        imgs: document.querySelectorAll('#chat img').length,
        scripts: document.querySelectorAll('#chat script').length,
        pwned: window.__pwned ?? null,
    }));
    check('搜索：搜 onerror 只高亮文本，不生成 img/script、不执行注入',
        htmlSearchOk && htmlSearch.marks.includes('onerror') && htmlSearch.imgs === 1 && htmlSearch.scripts === 0 && htmlSearch.pwned === null,
        JSON.stringify(htmlSearch));

    await setSearch('<img');
    await page.waitForTimeout(450);
    const tagSearch = await page.evaluate(() => ({
        marks: [...document.querySelectorAll('.stmd-ctb-hit')].map((mark) => mark.textContent),
        imgs: document.querySelectorAll('#chat img').length,
        scripts: document.querySelectorAll('#chat script').length,
        pwned: window.__pwned ?? null,
    }));
    check('搜索：搜 <img 按纯文本高亮，不新增图片/脚本',
        tagSearch.marks.includes('<img') && tagSearch.imgs === 1 && tagSearch.scripts === 0 && tagSearch.pwned === null,
        JSON.stringify(tagSearch));

    // 清空输入 → mark 清理、DOM 还原
    await setSearch('');
    const cleared = await waitForSearch(() => document.querySelectorAll('.stmd-ctb-hit').length === 0);
    const afterClear = await page.evaluate(() => ({
        marks: document.querySelectorAll('.stmd-ctb-hit, mark').length,
        html: [...document.querySelectorAll('#chat .mes_text')].map((el) => el.innerHTML),
        text: [...document.querySelectorAll('#chat .mes_text')].map((el) => el.textContent),
        nodesConnected: window.__before.nodes.every((node) => node.isConnected),
        imgs: document.querySelectorAll('#chat img').length,
    }));
    check('搜索：清空查询后高亮全部移除', cleared && afterClear.marks === 0, `marks=${afterClear.marks}`);
    check('搜索：清空后消息 DOM 原样还原（innerHTML 与搜索前一致）',
        JSON.stringify(afterClear.html) === JSON.stringify(await page.evaluate(() => window.__before.html)));
    check('搜索：清空后文本一致、原有节点仍连接', JSON.stringify(afterClear.text) === JSON.stringify(await page.evaluate(() => window.__before.text)) && afterClear.nodesConnected);

    // 切聊天时清理 mark + 输入框
    await setSearch('hello');
    await waitForSearch(() => document.querySelectorAll('.stmd-ctb-hit').length >= 1);
    await page.evaluate(() => { window.__tavern.eventSource.emit(window.__tavern.event_types.CHAT_CHANGED); });
    const switchCleared = await waitForSearch(() => document.querySelectorAll('.stmd-ctb-hit').length === 0);
    const afterSwitch = await page.evaluate(() => ({
        marks: document.querySelectorAll('.stmd-ctb-hit').length,
        input: document.getElementById('stmd-ctb-search')?.value ?? null,
    }));
    check('搜索：切聊天后高亮清空，搜索框也清空', switchCleared && afterSwitch.marks === 0 && afterSwitch.input === '', JSON.stringify(afterSwitch));

    // ── 5. 聊天记录下拉
    await restoreCharacterContext({ characterId: 0, groupId: null, chatId: 'chat-b' });
    await page.waitForFunction(() => {
        const select = document.getElementById('stmd-ctb-chat');
        return select && [...select.options].some((option) => /chat-a|chat-b/.test(option.value + option.textContent));
    }, { timeout: 4000 }).catch(() => {});
    const charOptions = await optionSnapshot();
    const charIds = (charOptions?.options || []).map((option) => option.value || option.text).filter((text) => /chat-[ab]/.test(text));
    check('记录下拉：角色聊天按名字升序（chat-a 在 chat-b 前）',
        charIds.length === 2 && charIds[0].includes('chat-a') && charIds[1].includes('chat-b'), JSON.stringify(charIds));
    check('记录下拉：option value 不带 .jsonl', charIds.every((id) => !id.endsWith('.jsonl')), JSON.stringify(charIds));
    check('记录下拉：当前聊天（chat-b）被选中',
        charOptions?.value === 'chat-b' || charOptions?.options?.some((option) => option.selected && option.value === 'chat-b'),
        JSON.stringify(charOptions));

    await page.selectOption('#stmd-ctb-chat', 'chat-a');
    await page.waitForTimeout(300);
    const switchCalls = await page.evaluate(() => window.__tavern.calls);
    const openCharCall = switchCalls.find((call) => call.fn.endsWith('openCharacterChat'));
    check('记录下拉：切换聊天调用 openCharacterChat("chat-a")',
        !!openCharCall && openCharCall.args[0] === 'chat-a', JSON.stringify(openCharCall || switchCalls));

    // 当前聊天不在接口返回列表里时，也要补进选项并选中（避免变成「未选择」）
    await page.evaluate(() => {
        window.__makeContext({ characterId: 0, groupId: null, chatId: 'chat-z', getCurrentChatId: () => 'chat-z' });
        window.__tavern.eventSource.emit(window.__tavern.event_types.CHAT_CHANGED);
    });
    await page.waitForTimeout(700);
    const extraOptions = await optionSnapshot();
    check('记录下拉：当前聊天不在接口列表里时也补进选项并选中',
        !!extraOptions && extraOptions.value === 'chat-z' && extraOptions.options.some((option) => option.value === 'chat-z' && option.selected),
        JSON.stringify(extraOptions));

    // 群聊：context.groups[groupId].chats
    await page.evaluate(() => {
        window.__makeContext({
            characterId: null,
            groupId: 'g1',
            groups: [{ id: 'g1', name: '群聊一', chats: ['group-b.jsonl', 'group-a.jsonl'] }],
            chatId: 'group-a',
            getCurrentChatId: () => 'group-a',
        });
        window.__tavern.eventSource.emit(window.__tavern.event_types.CHAT_CHANGED);
    });
    await page.waitForTimeout(900);
    const groupOptions = await optionSnapshot();
    const groupIds = (groupOptions?.options || []).map((option) => option.value || option.text).filter((text) => /group-[ab]/.test(text));
    check('记录下拉：群聊列出 context.groups[groupId].chats 并按名字升序',
        groupIds.length === 2 && groupIds[0].includes('group-a') && groupIds[1].includes('group-b'), JSON.stringify(groupIds));
    check('记录下拉：群聊当前聊天 group-a 被选中', groupOptions?.value === 'group-a', JSON.stringify(groupOptions?.value));
    await page.selectOption('#stmd-ctb-chat', 'group-b');
    await page.waitForTimeout(300);
    const groupCalls = await page.evaluate(() => window.__tavern.calls);
    const openGroupCall = groupCalls.find((call) => call.fn.endsWith('openGroupChat'));
    check('记录下拉：切换群聊调用 openGroupChat(g1, "group-b")',
        !!openGroupCall && openGroupCall.args[0] === 'g1' && openGroupCall.args[1] === 'group-b', JSON.stringify(openGroupCall || groupCalls));

    // 没有聊天时的禁用态
    await page.evaluate(() => {
        window.__makeContext({ characterId: null, groupId: null, groups: [], chatId: null, getCurrentChatId: () => null });
        window.__tavern.eventSource.emit(window.__tavern.event_types.CHAT_CHANGED);
    });
    await page.waitForTimeout(700);
    const noChat = await optionSnapshot();
    const noChatText = zhText(/未选择|没有聊天|无聊天|不在聊天|No chat/i);
    const noChatLabel = noChat?.options?.[0]?.text || '';
    check('无聊天：记录下拉禁用并显示未选择提示',
        noChat?.disabled === true && (noChatLabel.length > 0) && (!noChatText || noChatLabel.includes(noChatText)),
        JSON.stringify(noChat));
    const noChatControls = await page.evaluate(() => ['stmd-ctb-search', 'stmd-ctb-page-up', 'stmd-ctb-page-down']
        .map((id) => ({ id, disabled: !!document.getElementById(id)?.disabled })));
    check('无聊天：搜索与上下翻页也禁用（刷新仍可用）',
        noChatControls.every((item) => item.disabled) && !(await page.evaluate(() => !!document.getElementById('stmd-ctb-refresh')?.disabled)),
        JSON.stringify(noChatControls));

    // 回到有聊天的上下文，后面测翻页
    await restoreCharacterContext();

    // ── 6. 翻页：短按 / 长按 / click 去重 / 键盘
    await page.evaluate(() => {
        window.__scrollCalls = [];
        const proto = Element.prototype;
        if (!proto.__ctbScrollPatched) {
            const origTo = proto.scrollTo;
            const origBy = proto.scrollBy;
            proto.scrollTo = function patchedScrollTo(...args) {
                if (this.id === 'chat') window.__scrollCalls.push({ fn: 'scrollTo', args: JSON.parse(JSON.stringify(args)) });
                return origTo.apply(this, args);
            };
            proto.scrollBy = function patchedScrollBy(...args) {
                if (this.id === 'chat') window.__scrollCalls.push({ fn: 'scrollBy', args: JSON.parse(JSON.stringify(args)) });
                return origBy.apply(this, args);
            };
            proto.__ctbScrollPatched = true;
        }
    });
    const chatMetrics = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        return { clientHeight: chat.clientHeight, scrollHeight: chat.scrollHeight, step: window.__ctbModule.pageStep(chat.clientHeight) };
    });
    const maxScroll = chatMetrics.scrollHeight - chatMetrics.clientHeight;

    await resetScroll(0);
    await page.click('#stmd-ctb-page-down');
    let afterDown = await settleScroll();
    const callsDown = await page.evaluate(() => window.__scrollCalls.slice());
    check('翻页：短按下翻约 85% 视口',
        Math.abs(afterDown - chatMetrics.step) <= 2, `scrollTop=${afterDown} step=${chatMetrics.step}`);
    check('翻页：短按使用平滑滚动（behavior: smooth）',
        callsDown.some((call) => JSON.stringify(call.args).includes('smooth')), JSON.stringify(callsDown));

    await page.click('#stmd-ctb-page-up');
    let afterUp = await settleScroll();
    const callsUp = await page.evaluate(() => window.__scrollCalls.slice());
    check('翻页：短按上翻回到 0（从一屏处）', afterUp === 0, `scrollTop=${afterUp}`);
    check('翻页：上翻也使用平滑滚动', callsUp.some((call) => JSON.stringify(call.args).includes('smooth')));

    // 长按下翻：回到底部，且松开后不额外触发 short page
    await resetScroll(200);
    const downBox = await page.locator('#stmd-ctb-page-down').boundingBox();
    await page.mouse.move(downBox.x + downBox.width / 2, downBox.y + downBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(720);
    await page.mouse.up();
    const callsAtRelease = await page.evaluate(() => window.__scrollCalls.length);
    await page.waitForTimeout(320);
    const callsAfterRelease = await page.evaluate(() => window.__scrollCalls.length);
    const afterLongDown = await settleScroll();
    check('长按：下翻长按 ~550ms 回到底部',
        Math.abs(afterLongDown - maxScroll) <= 2, `scrollTop=${afterLongDown} max=${maxScroll}`);
    check('长按：松开后的 click 被去重（没有额外翻页调用）',
        callsAfterRelease === callsAtRelease, `callsAtRelease=${callsAtRelease} callsAfterRelease=${callsAfterRelease}`);

    // 长按上翻：回到顶部
    await resetScroll(Math.max(0, maxScroll - 200));
    const upBox = await page.locator('#stmd-ctb-page-up').boundingBox();
    await page.mouse.move(upBox.x + upBox.width / 2, upBox.y + upBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(720);
    await page.mouse.up();
    await settleScroll();
    const afterLongUp = await scrollTop();
    check('长按：上翻长按回顶部（0）', afterLongUp === 0, `scrollTop=${afterLongUp}`);

    // 键盘可达：聚焦按钮后 Enter 翻页
    await resetScroll(0);
    await page.focus('#stmd-ctb-page-down');
    await page.evaluate(() => { window.__scrollCalls = []; });
    await page.keyboard.press('Enter');
    const afterKey = await settleScroll();
    const keyCalls = await page.evaluate(() => window.__scrollCalls.slice());
    check('翻页：键盘可达（Enter 触发下翻约 85% 视口）',
        Math.abs(afterKey - chatMetrics.step) <= 2, `scrollTop=${afterKey} step=${chatMetrics.step}`);
    check('翻页：键盘触发也走平滑滚动', keyCalls.some((call) => JSON.stringify(call.args).includes('smooth')));

    // ── 7. 顶栏高度变化后重算（bar 位置 + spacer 高度 + 首屏）
    await resetScroll(0);
    await page.evaluate(() => { document.getElementById('top-settings-holder').style.height = '72px'; });
    await page.waitForTimeout(500);
    const afterTopbarChange = await page.evaluate(() => {
        const bar = document.getElementById('stmd-chat-topbar');
        const chat = document.getElementById('chat');
        const spacer = document.getElementById('stmd-ctb-spacer');
        return {
            barTop: bar.getBoundingClientRect().top,
            barHeight: bar.getBoundingClientRect().height,
            spacerHeight: spacer.getBoundingClientRect().height,
            firstMesTop: document.querySelector('#chat .mes').getBoundingClientRect().top,
            topbarBottom: document.getElementById('top-settings-holder').getBoundingClientRect().bottom,
            chatTop: chat.getBoundingClientRect().top,
            paddingTop: parseFloat(getComputedStyle(chat).paddingTop),
            barBottom: bar.getBoundingClientRect().bottom,
        };
    });
    const expectedSpacer2 = Math.max(0, afterTopbarChange.topbarBottom + afterTopbarChange.barHeight - afterTopbarChange.chatTop - afterTopbarChange.paddingTop);
    check('顶栏变高后：bar 跟着下移并重算 spacer（ResizeObserver/重算生效）',
        Math.abs(afterTopbarChange.barTop - afterTopbarChange.topbarBottom) <= 1
        && Math.abs(afterTopbarChange.spacerHeight - expectedSpacer2) <= 1.5
        && afterTopbarChange.firstMesTop >= afterTopbarChange.barBottom - 1,
        JSON.stringify(afterTopbarChange));
    await page.evaluate(() => { document.getElementById('top-settings-holder').style.height = '48px'; });
    await page.waitForTimeout(400);

    // ── 8. 窄屏/手机宽度：栏不横向溢出、控件在视口内、首屏不遮
    await resetScroll(0);
    await page.setViewportSize({ width: 360, height: 640 });
    await page.waitForTimeout(500);
    const narrow = await page.evaluate(() => {
        const bar = document.getElementById('stmd-chat-topbar');
        const rect = bar.getBoundingClientRect();
        const controls = ['stmd-ctb-refresh', 'stmd-ctb-chat', 'stmd-ctb-search', 'stmd-ctb-page-up', 'stmd-ctb-page-down']
            .map((id) => {
                const el = document.getElementById(id);
                const r = el.getBoundingClientRect();
                return { id, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), h: Math.round(r.height) };
            });
        return {
            barRect: rect.toJSON(),
            barOverflow: bar.scrollWidth - bar.clientWidth,
            controls,
            innerWidth: window.innerWidth,
            firstMesTop: document.querySelector('#chat .mes').getBoundingClientRect().top,
            barBottom: rect.bottom,
        };
    });
    check('窄屏：栏不横向溢出且所有控件都在视口内',
        narrow.barOverflow <= 1 && narrow.controls.every((item) => item.left >= -1 && item.right <= narrow.innerWidth + 1 && item.width > 0 && item.h > 0),
        JSON.stringify({ overflow: narrow.barOverflow, controls: narrow.controls }));
    check('窄屏：首屏消息仍在 bar 下方', narrow.firstMesTop >= narrow.barBottom - 1, `firstTop=${narrow.firstMesTop} barBottom=${narrow.barBottom}`);
    await page.setViewportSize({ width: 900, height: 900 });
    await page.waitForTimeout(400);

    // ── 9. 设置卡：renderSettingsHtml + bindSettingsEvents 联动
    const settingsPanel = await page.evaluate(() => {
        const host = document.createElement('div');
        host.id = 'panel-slot';
        document.body.appendChild(host);
        host.innerHTML = window.__ChatTopBar.renderSettingsHtml();
        window.__ChatTopBar.bindSettingsEvents();
        window.__ChatTopBar.bindSettingsEvents();
        const select = document.getElementById('misc_chat_topbar_bg');
        return {
            hasHtml: host.innerHTML.trim().length > 0,
            bgSelect: !!select,
            bgValue: select?.value ?? null,
            bgOptions: select ? [...select.options].map((option) => ({ value: option.value, text: option.textContent.trim() })) : [],
            duplicateToggle: document.querySelectorAll('#misc_chat_topbar_toggle').length,
        };
    });
    check('设置卡：renderSettingsHtml 渲染出背景下拉（默认 transparent，含整条/仅输入框模糊）',
        settingsPanel.hasHtml && settingsPanel.bgSelect && settingsPanel.bgValue === 'transparent'
        && settingsPanel.bgOptions.some((option) => option.value === 'blur')
        && settingsPanel.bgOptions.some((option) => option.value === 'field-blur')
        && settingsPanel.bgOptions.some((option) => option.value === 'transparent'),
        JSON.stringify(settingsPanel));
    check('设置卡：不重复渲染主开关（misc_chat_topbar_toggle 由 script.js 负责）', settingsPanel.duplicateToggle === 0);

    const savesBeforePanel = await page.evaluate(() => window.__tavern.saveCount);
    await page.evaluate(() => {
        const select = document.getElementById('misc_chat_topbar_bg');
        select.value = 'blur';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const panelAfterBlur = await page.evaluate(() => ({
        settings: window.__ChatTopBar.getSettings().background,
        dataBg: document.getElementById('stmd-chat-topbar')?.dataset.bg,
        persisted: window.__tavern.extension_settings.misc_beautify?.chatTopBar?.background,
        saveCount: window.__tavern.saveCount,
    }));
    check('设置卡：下拉切到 blur 后即时生效并落盘',
        panelAfterBlur.settings === 'blur' && panelAfterBlur.dataBg === 'blur' && panelAfterBlur.persisted === 'blur'
        && panelAfterBlur.saveCount === savesBeforePanel + 1,
        `${JSON.stringify(panelAfterBlur)} savesBefore=${savesBeforePanel}`);
    await page.evaluate(() => {
        const select = document.getElementById('misc_chat_topbar_bg');
        select.value = 'field-blur';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const panelAfterFieldBlur = await page.evaluate(() => ({
        settings: window.__ChatTopBar.getSettings().background,
        dataBg: document.getElementById('stmd-chat-topbar')?.dataset.bg,
        persisted: window.__tavern.extension_settings.misc_beautify?.chatTopBar?.background,
        selectBackdrop: getComputedStyle(document.getElementById('stmd-ctb-chat')).backdropFilter,
        saveCount: window.__tavern.saveCount,
    }));
    check('设置卡：下拉切到 field-blur 后即时生效并落盘',
        panelAfterFieldBlur.settings === 'field-blur' && panelAfterFieldBlur.dataBg === 'field-blur'
        && panelAfterFieldBlur.persisted === 'field-blur' && /blur\(/.test(panelAfterFieldBlur.selectBackdrop)
        && panelAfterFieldBlur.saveCount === savesBeforePanel + 2,
        `${JSON.stringify(panelAfterFieldBlur)} savesBefore=${savesBeforePanel}`);
    await page.evaluate(() => {
        const select = document.getElementById('misc_chat_topbar_bg');
        select.value = 'transparent';
        select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const panelAfterTransparent = await page.evaluate(() => ({
        settings: window.__ChatTopBar.getSettings().background,
        dataBg: document.getElementById('stmd-chat-topbar')?.dataset.bg,
    }));
    check('设置卡：切回 transparent 即时生效', panelAfterTransparent.settings === 'transparent' && panelAfterTransparent.dataBg === 'transparent', JSON.stringify(panelAfterTransparent));

    // ── 10. 关闭清理与幂等
    await setSearch('hello');
    await waitForSearch(() => document.querySelectorAll('.stmd-ctb-hit').length >= 1);
    await page.evaluate(() => { window.__ChatTopBar.setEnabled(false); });
    const disabled = await waitForSearch(() => !document.getElementById('stmd-chat-topbar') && !document.getElementById('stmd-ctb-spacer'));
    await page.waitForTimeout(200);
    const offState = await page.evaluate(() => {
        const chat = document.getElementById('chat');
        return {
            bar: !!document.getElementById('stmd-chat-topbar'),
            spacer: !!document.getElementById('stmd-ctb-spacer'),
            marks: document.querySelectorAll('.stmd-ctb-hit').length,
            firstChildClass: chat.firstElementChild?.className || '',
            chatChildren: chat.children.length,
            input: document.getElementById('stmd-ctb-search')?.value ?? null,
            settings: window.__ChatTopBar.getSettings().enabled,
            beforeChildren: window.__before.chatChildren,
        };
    });
    check('关闭：栏目与 spacer 都被移除、聊天恢复原样',
        disabled && offState.bar === false && offState.spacer === false
        && offState.chatChildren === offState.beforeChildren && String(offState.firstChildClass).includes('mes')
        && offState.settings === false,
        JSON.stringify(offState));
    check('关闭：搜索高亮被清理（搜索框也清空）', offState.marks === 0 && (offState.input === null || offState.input === ''), JSON.stringify(offState));

    await page.evaluate(() => { window.__ChatTopBar.setEnabled(true); window.__ChatTopBar.init(); window.__ChatTopBar.init(); });
    await page.waitForTimeout(500);
    const reEnabled = await page.evaluate(() => ({
        bars: document.querySelectorAll('#stmd-chat-topbar').length,
        spacers: document.querySelectorAll('#stmd-ctb-spacer').length,
        styles: document.querySelectorAll('#stmd-chat-topbar-style').length,
        firstChild: document.getElementById('chat').firstElementChild?.id || '',
    }));
    check('重新开启/重复 init：只出现一个栏目、一个 spacer、一个自注入样式',
        reEnabled.bars === 1 && reEnabled.spacers === 1 && reEnabled.styles <= 1, JSON.stringify(reEnabled));

    // ── 11. 刷新：就地二次确认 → 整页刷新（放最后，会重置页面）
    await page.evaluate(() => { window.__reloadGuard = true; });
    const refreshTipText = zhText(/再点一次刷新/);
    await page.click('#stmd-ctb-refresh');
    await page.waitForTimeout(220);
    const armed = await page.evaluate(() => {
        const tip = document.getElementById('stmd-ctb-refresh-tip');
        const tipStyle = tip ? getComputedStyle(tip) : null;
        const rect = tip ? tip.getBoundingClientRect() : null;
        return {
            guard: window.__reloadGuard === true,
            tip: tip ? {
                text: tip.textContent.trim(),
                visible: tipStyle.display !== 'none' && tipStyle.visibility !== 'hidden' && rect.width > 0 && rect.height > 0 && !tip.hidden,
            } : null,
            buttonText: (document.getElementById('stmd-ctb-refresh')?.textContent || '').trim(),
        };
    });
    check('刷新：第一次点不刷新，只在原地显示「再点一次刷新」',
        armed.guard === true && !!armed.tip && armed.tip.visible && armed.tip.text.includes('再点一次刷新'),
        JSON.stringify(armed));
    check('刷新：确认文案来自 i18n（zh 含「再点一次刷新」）', refreshTipText.includes('再点一次刷新'), refreshTipText);

    await page.waitForTimeout(2600); // 超过 2.5 秒确认窗
    const expired = await page.evaluate(() => {
        const tip = document.getElementById('stmd-ctb-refresh-tip');
        const visible = tip ? getComputedStyle(tip).display !== 'none' && !tip.hidden && tip.getBoundingClientRect().height > 0 : false;
        return { guard: window.__reloadGuard === true, tipVisible: visible };
    });
    check('刷新：2.5 秒后确认态自动消失且没有刷新', expired.guard === true && expired.tipVisible === false, JSON.stringify(expired));

    // 超时后单击只重新进入确认态，不刷新
    await page.click('#stmd-ctb-refresh');
    await page.waitForTimeout(220);
    const rearmed = await page.evaluate(() => {
        const tip = document.getElementById('stmd-ctb-refresh-tip');
        return { guard: window.__reloadGuard === true, tipVisible: !!tip && !tip.hidden && getComputedStyle(tip).display !== 'none' && tip.getBoundingClientRect().height > 0 };
    });
    check('刷新：超时后再点只重新进入确认态，不刷新', rearmed.guard === true && rearmed.tipVisible === true, JSON.stringify(rearmed));
    await page.waitForTimeout(2700);

    // 窗口内第二击 → 整页刷新
    await page.click('#stmd-ctb-refresh');
    await page.waitForTimeout(180);
    let reloaded = false;
    try {
        const navigation = page.waitForEvent('framenavigated', { timeout: 6000 });
        await page.click('#stmd-ctb-refresh');
        await navigation;
        await page.waitForFunction(() => globalThis.__fixtureReady === true, { timeout: 8000 });
        reloaded = true;
    } catch { /* 断言处报告 */ }
    const afterReload = reloaded ? await page.evaluate(() => ({ guard: window.__reloadGuard === true, bar: !!document.getElementById('stmd-chat-topbar'), enabled: window.__ChatTopBar.isEnabled() })) : null;
    check('刷新：2.5 秒内第二击执行整页刷新（页面状态重置，默认关闭）',
        reloaded && afterReload && afterReload.guard === false && afterReload.bar === false && afterReload.enabled === false,
        JSON.stringify(afterReload));

    check('无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    check('无 console.error', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
} catch (error) {
    console.error('FATAL', error);
    results.push({ name: '夹具执行未中断', ok: false });
} finally {
    await browser.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
}

const failed = results.filter((item) => !item.ok).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
