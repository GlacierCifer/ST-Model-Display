// 流式路径集成夹具：node test/stream-harness.mjs [url]
// 前提：本地酒馆在跑（默认 http://127.0.0.1:8000/），且小美化集已安装。
//
// 做法：不动扩展代码——在页面里伪造一条「带前端卡的最后一条消息」+ 假 chat 数组，
// 然后按真实顺序发事件（generation_started → stream_token_received → generation_ended），断言 DOM 结果。
// 注意：酒馆的 eventSource.emit 是 async 且逐个 await 监听器，所以这里必须 await 它，
// 否则断言会跑在监听器之前（踩过一次）。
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
    results.push({ name, ok, detail });
    console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}${detail ? '  → ' + detail : ''}`);
};

const CARD_BODY = '<body><div id="card">前端卡内容</div></body>';
const RAW_CLOSED = '开场\n```html\n' + CARD_BODY + '\n```\n收尾';
const RAW_OPEN = '开场\n```html\n<body><div id="card">前端卡内容';

// 酒馆把围栏渲染成 <pre><code>，代码文本是原始 HTML（DOM 里以 textContent 读回）
const mesHtml = ({ open }) => `
    <div class="ch_name"><span class="name_text">Bot</span></div>
    <div class="mes_text">
        <p>开场</p>
        <pre><code>${open ? '&lt;body&gt;&lt;div id="card"&gt;前端卡内容' : '&lt;body&gt;&lt;div id="card"&gt;前端卡内容&lt;/div&gt;&lt;/body&gt;'}</code></pre>
        ${open ? '' : '<p>收尾</p>'}
    </div>`;

const browser = await chromium.launch(fs.existsSync(CHROME)
    ? { executablePath: CHROME, headless: true }
    : { channel: 'msedge', headless: true });
const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message.slice(0, 160)));

const emit = (type, ...args) => page.evaluate(async ({ t, a }) => {
    const c = window.__origGetContext ? window.__origGetContext() : window.SillyTavern.getContext();
    const name = c.eventTypes[t] || t;
    await c.eventSource.emit(name, ...a);
}, { t: type, a: args });

try {
    await page.goto(URL, { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(9000);

    const ready = await page.evaluate(() => ({
        renderer: !!window.__stmdRenderer,
        ctx: !!window.SillyTavern?.getContext,
        debug: window.__stmdRenderer?.debugState?.(),
    }));
    if (!ready.renderer || !ready.ctx) {
        console.error('夹具前提不满足：扩展或酒馆上下文不可用（扩展是否已安装/启用？）');
        process.exit(2);
    }

    // 1) 让位检查关掉 + 伪造 chat 数组（最后一条 = 我们的假消息）
    await page.evaluate(() => {
        const st = window.SillyTavern;
        const orig = st.getContext.bind(st);
        if (!window.__origGetContext) window.__origGetContext = orig;
        const fakeChat = [{ name: 'tester', mes: 'hi', is_user: true }, { name: 'Bot', mes: '...', is_user: false }];
        st.getContext = () => new Proxy(orig(), {
            get(target, key) {
                if (key === 'chat') return fakeChat;
                return target[key];
            },
        });
        const es = orig().extensionSettings;
        if (es?.tavern_helper?.render) es.tavern_helper.render.enabled = false;   // 别让渲染器让位
        const rs = es?.stmd_renderer;
        if (rs) { rs.enabled = true; rs.depth = 0; rs.lazy = false; rs.maxLive = 8; }
    });

    // 2) 插入假消息（未闭合状态）
    // 注意：真实聊天里也已经有 mesid="1"，而渲染器用 querySelector 找第一个匹配，
    // 所以先把真实消息的 mesid 临时挪开，测试结束再还原。
    await page.evaluate((html) => {
        document.querySelectorAll('#chat > .mes[mesid]').forEach((el, i) => {
            el.dataset.harnessMesid = el.getAttribute('mesid') ?? '';
            el.setAttribute('mesid', 'harness-' + i);
        });
        document.getElementById('stmd-harness-mes')?.remove();
        const chat = document.getElementById('chat');
        const mes = document.createElement('div');
        mes.className = 'mes';
        mes.id = 'stmd-harness-mes';
        mes.setAttribute('mesid', '1');
        mes.setAttribute('is_user', 'false');
        mes.innerHTML = html;
        chat.appendChild(mes);
        return true;
    }, mesHtml({ open: true }));

    // 3) 开始生成
    await emit('GENERATION_STARTED');
    await page.waitForTimeout(400);
    check('开始生成后，未闭合的块不应被当成卡', await page.evaluate(() => !document.querySelector('.stmd-stream-view')));

    // 4) 来一段「围栏已闭合」的 token，同时把 DOM 更新成已闭合的渲染结果
    await page.evaluate((html) => {
        document.getElementById('stmd-harness-mes').innerHTML = html;
    }, mesHtml({ open: false }));
    await emit('STREAM_TOKEN_RECEIVED', RAW_CLOSED);
    await page.waitForTimeout(900);

    const seg = await page.evaluate(() => {
        const view = document.querySelector('.stmd-stream-view');
        return {
            view: !!view,
            gaps: view ? view.querySelectorAll('.stmd-stream-gap').length : 0,
            cards: view ? view.querySelectorAll('.stmd-render').length : 0,
            frames: view ? view.querySelectorAll('.stmd-render-frame').length : 0,
            srcdoc: view?.querySelector('iframe')?.getAttribute('srcdoc')?.includes('前端卡内容') || false,
            hidden: document.querySelector('#stmd-harness-mes .mes_text')?.classList.contains('stmd-mes-hidden') || false,
            debug: window.__stmdRenderer?.debugState?.(),
        };
    });
    check('卡闭合后接管正文（出现流式宿主）', seg.view, JSON.stringify(seg.debug));
    check('卡夹在原来的位置：两段文字 + 一张卡', seg.gaps === 2 && seg.cards === 1, `gaps=${seg.gaps} cards=${seg.cards}`);
    check('卡片用 iframe 渲染且内容正确', seg.frames === 1 && seg.srcdoc);
    check('原生正文被隐藏', seg.hidden);

    // 5) 再来一段 token：已渲染的卡不应重建（iframe 数量不变）
    await emit('STREAM_TOKEN_RECEIVED', RAW_CLOSED + '\n再补一句');
    await page.waitForTimeout(600);
    const framesAfter = await page.evaluate(() => document.querySelectorAll('.stmd-stream-view iframe').length);
    check('后续 token 不重复挂 iframe', framesAfter === 1, `iframe=${framesAfter}`);

    // 6) 生成结束：视图保留（不重建卡）
    await emit('GENERATION_ENDED');
    await page.waitForTimeout(600);
    const afterEnd = await page.evaluate(() => ({
        view: !!document.querySelector('.stmd-stream-view'),
        frames: document.querySelectorAll('.stmd-stream-view iframe').length,
    }));
    check('生成结束后保留视图（不重建卡）', afterEnd.view && afterEnd.frames === 1, `frames=${afterEnd.frames}`);

    // 7) 编辑这条消息：流式视图必须交还给酒馆原生渲染
    await page.evaluate(async () => {
        const c = window.__origGetContext();
        await c.eventSource.emit(c.eventTypes.MESSAGE_EDITED, 1);
    });
    await page.waitForTimeout(600);
    const afterEdit = await page.evaluate(() => ({
        view: !!document.querySelector('.stmd-stream-view'),
        visible: !document.querySelector('#stmd-harness-mes .mes_text')?.classList.contains('stmd-mes-hidden'),
    }));
    check('编辑消息后交还原生渲染', !afterEdit.view && afterEdit.visible);

    // 8) 切聊天：流式视图清空
    await emit('CHAT_CHANGED');
    await page.waitForTimeout(600);
    const afterSwitch = await page.evaluate(() => document.querySelectorAll('.stmd-stream-view').length);
    check('切聊天后不残留流式视图', afterSwitch === 0, `views=${afterSwitch}`);

    check('无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
} finally {
    await page.evaluate(() => {
        if (window.__origGetContext) window.SillyTavern.getContext = window.__origGetContext;
        document.getElementById('stmd-harness-mes')?.remove();
        // 还原真实消息的 mesid
        document.querySelectorAll('#chat > .mes[data-harness-mesid]').forEach((el) => {
            el.setAttribute('mesid', el.dataset.harnessMesid || '0');
            delete el.dataset.harnessMesid;
        });
    }).catch(() => {});
    await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
