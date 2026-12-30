// 纯逻辑自测：node test/run.mjs
// 只测不依赖 DOM/酒馆的那部分（切段、签名、正则、黑框、替换），
// 因为这几处最容易在改动时悄悄坏掉，而且坏了很难在真机上发现。
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    isFrontendText, countFences, splitMessage, textSegSig, hashOf, depthMinMessageId,
} from '../modules/shared/stream.js';
import {
    buildRegex, blockFor, applyRules, markdownSafeToken, escapeRegExp,
} from '../modules/shared/privacy-rules.js';
import { pickHighestVersion, UpdaterModule } from '../modules/Updater.js';
import { normalizeMode, resolveActions, needsSystemWatch, sameAsRecord, resolveWallpaperName, normalizePageBg, normalizePageBgColor, resolvePageBgColor, PAGE_BG_DEFAULT_COLOR } from '../modules/shared/day-night.js';
import { rootOf, nextIndex, nextTreeIndex, descendantsOf, withoutSubtree, sortPersonaIds, siblingsOf, depthOf, withBranch, pruneRecords, branchLabel, BRANCH_TITLE } from '../modules/shared/persona-branch.js';
import { classifyProbe, classifyHttp, versionAtLeast, BETA_FEATURES, BetaModule, blockedByEnv } from '../modules/Beta.js';
import { renderTavernUpdatePanel } from '../modules/beta/panels.js';
import { featureRowHtml } from '../modules/beta/render.js';
import { BootModule, extensionDir } from '../modules/Boot.js';
import { PerfLog as PerfLogModule } from '../modules/PerfLog.js';
import {
    ResumeGen, installFetchWrapper, unmountFetchWrapper,
    buildRequestMeta, messageFingerprint, reconcileCapture, nudgeResumeStreams, chatHasCapture,
} from '../modules/ResumeGen.js';
import {
    DIAG_STORAGE_KEY, recordDiagnostic, readStoredEvents, sanitizeEvent, collectEnvironment,
    parseBrowserFromUa, parseOsFromUa, parseDeviceModelFromUa, mergeDiagnosticEvents,
    buildDiagnosticsPayload, diagnosticsFilename, exportDiagnostics, flushDiagnostics,
    initDiagnostics, bindDiagnosticsButton, ensureSession, getServerDiagnostics,
    resetDiagnosticsForTests, setDiagnosticsReportingForTests,
} from '../modules/ResumeDiag.js';
import {
    pendingForChat, noteGenerationStarted, noteGenerationEnded, genRuntime,
    writePending, readPending, consumePending,
} from '../modules/GenState.js';
import { reuseFetch } from '../modules/SettingsCache.js';
import { AvatarOptimize } from '../modules/AvatarOptimize.js';
import { SettingsPersist } from '../modules/SettingsPersist.js';
import { Backend } from '../modules/Backend.js';
import { FeatureHost } from '../modules/FeatureHost.js';
import { isLocalOrPrivateHost } from '../modules/shared/net.js';
import { PhoneContactsModule } from '../modules/PhoneContacts.js';
import { ChatRecordsModule } from '../modules/ChatRecords.js';
import { isCooldownSatisfied } from '../modules/shared/tool-cadence.js';
import { attachInlineToolHint } from '../modules/shared/tool-hint.js';
import { findMatchingMessageIndex, GlobalChatSearch } from '../modules/GlobalChatSearch.js';
import { worldBookOf, otherCardsLinkedToWorld } from '../modules/shared/worldbook-links.js';
import { MESSAGES, installLocaleMessages, resolveLocale, t as messageT } from '../modules/shared/messages.js';
import { patchText } from '../modules/beta/patch-text.js';
import { findChineseLiterals } from './i18n-scan.mjs';
import { ALLOWED_NON_UI_LITERALS } from './i18n-allowlist.mjs';
import { searchTokens, matchesSearchTokens, buildSearchExcerpt } from '../modules/shared/settings-search.js';

// 单测没有浏览器 fetch：直接从源 locale 目录装中英两份（生产运行时只装当前 locale 的 locales/<locale>.json）。
const messagesSourceDir = new URL('../modules/messages/', import.meta.url);
function loadLocaleSource(locale) {
    const dir = new URL(`${locale}/`, messagesSourceDir);
    const dict = {};
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
        Object.assign(dict, JSON.parse(readFileSync(new URL(file, dir), 'utf8')));
    }
    return dict;
}
installLocaleMessages('zh', loadLocaleSource('zh'));
installLocaleMessages('en', loadLocaleSource('en'));
// 恢复诊断默认不要把单测里的事件真的 POST 出去（否则定时器/网络桩会污染后面的用例）；
// 诊断上报用例会单独打开。
setDiagnosticsReportingForTests(false);

let passed = 0;
const queue = [];

/**
 * 用例先入队，最后按声明顺序逐个 await。
 * 早期的用例都是同步的，但异步用例（fetchJson 这类）如果和同步用例混跑，
 * 后者的桩会污染前者——所以统一串行执行。
 */
const test = (name, fn) => {
    queue.push({ name, fn });
};

// ── 假节点：只提供 splitMessage / textSegSig 读到的字段
const text = (value) => ({ nodeType: 3, nodeValue: value, textContent: value });
const pre = (code) => ({ nodeType: 1, tagName: 'PRE', textContent: code, querySelector: () => null });
const box = (...nodes) => ({ childNodes: nodes });

console.log('stream.js');

test('前端卡判定：<body> / 完整 <html> 算卡', () => {
    assert.equal(isFrontendText('<body class="x">'), true);
    assert.equal(isFrontendText('<html><head></head><body></body></html>'), true);
    assert.equal(isFrontendText('<html lang="zh">…</html>'), true);
});

test('前端卡判定：<head>、单独 <html>、单独 </body> 不算', () => {
    assert.equal(isFrontendText('<head>'), false);
    assert.equal(isFrontendText('<html>'), false);
    assert.equal(isFrontendText('</body>'), false);
    assert.equal(isFrontendText('教程里提到 <html> 和 <head>'), false);
});

test('宽松前端卡判定：照酒馆助手范围（html> / <head> / <body）', () => {
    assert.equal(isFrontendText('<div>只有片段</div>'), false);
    assert.equal(isFrontendText('<div>只有片段</div>', true), false);
    assert.equal(isFrontendText('<details><summary>小下拉框</summary>内容</details>', true), false);
    assert.equal(isFrontendText('<select><option>选项</option></select>', true), false);
    assert.equal(isFrontendText('<style>body{color:red}</style>', true), false);
    assert.equal(isFrontendText('<script>alert(1)</script>', true), false);
    // 酒馆助手按子串 'html>' 判断，所以大写 DOCTYPE html> 也会命中。
    assert.equal(isFrontendText('<!DOCTYPE html><p>x</p>', true), true);
    assert.equal(isFrontendText('https://example.com/card.html', true), false);
    assert.equal(isFrontendText('<!-- xb-src: https://example.com -->', true), false);
    // 酒馆助手 isFrontend 的三个 includes：大小写敏感。
    assert.equal(isFrontendText('<div>没有 body</div><html><div>x</div>', true), true);
    assert.equal(isFrontendText('<div>只有 head</div><head>', true), true);
    assert.equal(isFrontendText('<div>只有 body 开头</div><body class="x">', true), true);
    assert.equal(isFrontendText('<HEAD>大写不认</HEAD>', true), false);
    assert.equal(isFrontendText('console.log("hello")', true), false);
    // 严格模式（默认）不变。
    assert.equal(isFrontendText('<div>snippet</div><head>', true), true);
    assert.equal(isFrontendText('<div>snippet</div><head>'), false);
});

test('渲染深度：只数非系统消息，系统消息不占名额', () => {
    const chat = [
        { is_system: false }, { is_system: false }, { is_system: true },
        { is_system: false }, { is_system: true }, { is_system: false },
    ];
    assert.equal(depthMinMessageId(chat, 0), -1);
    assert.equal(depthMinMessageId(chat, 1), 5);
    assert.equal(depthMinMessageId(chat, 2), 3);
    assert.equal(depthMinMessageId(chat, 3), 1);
    assert.equal(depthMinMessageId(chat, 4), 0);
    assert.equal(depthMinMessageId(chat, 99), 0);
    assert.equal(depthMinMessageId(null, 5), 0);
    assert.equal(depthMinMessageId([{ is_system: true }, { is_system: true }], 3), 0);
});

test('宽松切段：<head> 片段能当卡（酒馆助手同样认）', () => {
    const fragment = '<div>不是完整文档但带 head</div><head>';
    assert.deepEqual(splitMessage(box(pre(fragment)), 1).map((s) => s.type), ['text']);
    assert.deepEqual(
        splitMessage(box(pre(fragment)), 1, (text) => isFrontendText(text, true)).map((s) => s.type),
        ['card'],
    );
});

test('围栏计数：按行首 ``` 计', () => {
    assert.equal(countFences('普通文本'), 0);
    assert.equal(countFences('```html\n<div></div>\n```'), 2);
    assert.equal(countFences('行内 `代码` 不算'), 0);
});

test('切段：全是文字 → 一段', () => {
    const segs = splitMessage(box(text('你好'), text('世界')), 0);
    assert.equal(segs.length, 1);
    assert.equal(segs[0].type, 'text');
    assert.equal(segs[0].nodes.length, 2);
});

test('切段：文字 / 已闭合卡 / 文字 → 三段', () => {
    const card = '<html><body><div>卡</div></body></html>';
    const segs = splitMessage(box(text('前'), pre(card), text('后')), 1);
    assert.deepEqual(segs.map((s) => s.type), ['text', 'card', 'text']);
    assert.equal(segs[1].code, card);
});

test('切段：没闭合的块继续当文字（closedBlockCount=0）', () => {
    const segs = splitMessage(box(text('前'), pre('<body>还在写')), 0);
    assert.deepEqual(segs.map((s) => s.type), ['text']);
    assert.equal(segs[0].nodes.length, 2);
});

test('签名：尾部变长即变化，内容相同则稳定', () => {
    const a = textSegSig([text('abc')]);
    assert.equal(textSegSig([text('abc')]), a);
    assert.notEqual(textSegSig([text('abcd')]), a);
});

test('哈希：能发现中间改动', () => {
    const a = hashOf('aaa' + 'bbb'.repeat(50) + 'ccc');
    const b = hashOf('aaa' + 'bXb'.repeat(50) + 'ccc');
    assert.notEqual(a, b);
    assert.equal(a, hashOf('aaa' + 'bbb'.repeat(50) + 'ccc'));
});

console.log('privacy-rules.js');

test('正则：字面量 / 斜杠写法 / 非法写法', () => {
    assert.equal(buildRegex('小明').test('我是小明'), true);
    const slash = buildRegex('/a.b/i');
    assert.equal(slash.test('AxB'), true);
    assert.equal(buildRegex('[').test('['), true);
    assert.equal(buildRegex(''), null);
});

test('转义：正则字面量', () => {
    assert.equal(escapeRegExp('a.b*c'), 'a\\.b\\*c');
});

test('黑框：只换非空白字符，空格换行保留', () => {
    assert.equal(blockFor('ab c\n'), '██ █\n');
    assert.equal(blockFor('张三'), '██');
});

test('替换：默认 token / 规则自带替换词', () => {
    const rules = [{ regex: buildRegex('小明'), replacement: '' }];
    assert.equal(applyRules('我是小明', rules).text, '我是***');
    const custom = [{ regex: buildRegex('小明'), replacement: '某君' }];
    assert.equal(applyRules('我是小明', custom).text, '我是某君');
});

test('替换：黑框模式忽略替换词', () => {
    const rules = [{ regex: buildRegex('小明'), replacement: '某君' }];
    assert.equal(applyRules('我是小明', rules, { asBar: true }).text, '我是██');
});

test('替换：未命中时 hit=false 且文本不变', () => {
    const rules = [{ regex: buildRegex('小红'), replacement: '' }];
    const out = applyRules('我是小明', rules);
    assert.equal(out.hit, false);
    assert.equal(out.text, '我是小明');
});

test('替换：多条规则依次生效', () => {
    const rules = [
        { regex: buildRegex('小明'), replacement: '' },
        { regex: buildRegex('小红'), replacement: '' },
    ];
    assert.equal(applyRules('小明和小红', rules).text, '***和***');
});

test('替换词：Markdown 元字符要转义', () => {
    assert.equal(markdownSafeToken('***'), '\\*\\*\\*');
    assert.equal(markdownSafeToken('', ), '\\*\\*\\*');
});

console.log('Updater.js');

test('镜像取最高：旧的镜像不覆盖新的', () => {
    assert.equal(pickHighestVersion(['1.9.26', '1.9.25']), '1.9.26');
    assert.equal(pickHighestVersion(['1.9.25', '1.9.26']), '1.9.26');
});

test('镜像取最高：按数字比较，不是按字符串', () => {
    assert.equal(pickHighestVersion(['1.9.9', '1.9.10']), '1.9.10');
    assert.equal(pickHighestVersion(['1.10.0', '1.9.99']), '1.10.0');
});

test('镜像取最高：拿不到的镜像跳过', () => {
    assert.equal(pickHighestVersion([null, '1.9.26', undefined, '']), '1.9.26');
    assert.equal(pickHighestVersion([]), null);
    assert.equal(pickHighestVersion([null]), null);
});

test('镜像取最高：全一样时原样返回', () => {
    assert.equal(pickHighestVersion(['1.9.26', '1.9.26']), '1.9.26');
});

test('更新检查的镜像列表：都是 https、都指向 manifest.json、至少三个', () => {
    const urls = UpdaterModule.manifestSources;
    assert.ok(urls.length >= 3, `只有 ${urls.length} 个镜像`);
    for (const url of urls) {
        assert.match(url, /^https:\/\/[^/]+\//);
        assert.ok(url.endsWith('/manifest.json'), url);
    }
    // raw 没有 CDN 缓存，必须留在列表里
    assert.ok(urls.some((url) => url.includes('raw.githubusercontent.com')));
});

test('更新检查：多一个不走 CDN 的 GitHub API 源', () => {
    // jsDelivr 会对 @main 缓存很久，而且 ?t= 击不穿（实测），CDN 全旧时靠这个源拿真版本。
    const api = UpdaterModule.apiSource;
    assert.match(api, /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/manifest\.json\?ref=/);
    assert.ok(!UpdaterModule.manifestSources.includes(api), 'API 源是单独一条，不该混进纯 manifest 列表');
});

test('更新说明：最新版本号取 CHANGELOG 里第一个 ## x.y.z', () => {
    assert.equal(UpdaterModule.latestVersionFromChangelog('## 1.3.0\n- x\n## 1.2.0'), '1.3.0');
    assert.equal(UpdaterModule.latestVersionFromChangelog('# 更新日志\n\n## 1.4.0 — 说明'), '1.4.0');
    assert.equal(UpdaterModule.latestVersionFromChangelog('没有版本标题'), null);
    assert.equal(UpdaterModule.latestVersionFromChangelog(''), null);
});

test('更新说明切片：只取「本地 → 最新」之间的段落', () => {
    const text = [
        '# 更新日志',
        '',
        '## 1.3.0 — 最新',
        '- c 新功能',
        '',
        '## 1.2.0 — 中间',
        '- b 修复',
        '',
        '## 1.1.0 — 本地',
        '- a 旧内容',
        '',
    ].join('\n');
    const section = UpdaterModule.parseChangelog(text, '1.1.0', '1.3.0');
    assert.match(section, /1\.3\.0/);
    assert.match(section, /1\.2\.0/);
    assert.doesNotMatch(section, /1\.1\.0/);
    // 本地就是最新：没有可展示的段落
    assert.equal(UpdaterModule.parseChangelog(text, '1.3.0', '1.3.0'), '');
    // 找不到远端版本 / 没有版本标题：返回空，由调用方退回兜底话术
    assert.equal(UpdaterModule.parseChangelog(text, '1.2.0', '9.9.9'), '');
    assert.equal(UpdaterModule.parseChangelog('没有任何标题', '1.0.0', '1.1.0'), '');
});

console.log('Updater.js · 写接口的 CSRF（1.10.2 修的 bug）');

const testAsync = async (name, fn) => {
    try {
        await fn();
        passed += 1;
        console.log(`  ok   ${name}`);
    } catch (error) {
        console.error(`  FAIL ${name}\n       ${error.message}`);
        process.exitCode = 1;
    }
};

// 假 fetch：Node 侧不联网，只验证「令牌有没有带上」「错误信息是不是人话」
const withFakeFetch = async (impl, run) => {
    const original = globalThis.fetch;
    globalThis.fetch = impl;
    try { return await run(); } finally { globalThis.fetch = original; }
};

const CSRF_BODY = '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
    + '<title>Error</title>\n</head>\n<body>\n<pre>ForbiddenError: Invalid CSRF token. '
    + 'Please refresh the page and try again.</pre>\n</body>\n</html>\n';

const tokenRoute = { ok: true, status: 200, json: async () => ({ token: 'tok-123' }) };

await testAsync('更新请求会带上 /csrf-token 给的令牌', async () => {
    let sent = null;
    await withFakeFetch(async (url, options = {}) => {
        if (url === '/csrf-token') return tokenRoute;
        sent = { url, headers: options.headers };
        return { ok: true, status: 200, text: async () => '' };
    }, () => UpdaterModule.post('update', { extensionName: 'x', global: false }));
    assert.equal(sent.url, '/api/extensions/update');
    assert.equal(sent.headers['X-CSRF-Token'], 'tok-123');
});

await testAsync('令牌取不到时照旧发请求，让服务端说明原因', async () => {
    let headers = null;
    await withFakeFetch(async (url, options = {}) => {
        if (url === '/csrf-token') throw new Error('offline');
        headers = options.headers;
        return { ok: true, status: 200, text: async () => '' };
    }, () => UpdaterModule.post('update', {}));
    assert.equal(headers['X-CSRF-Token'], undefined);
    assert.equal(headers['Content-Type'], 'application/json');
});

await testAsync('403 的 HTML 错误页不再被当成错误信息', async () => {
    await assert.rejects(
        withFakeFetch(async (url) => (url === '/csrf-token'
            ? tokenRoute
            : { ok: false, status: 403, text: async () => CSRF_BODY }), () => UpdaterModule.post('update', {})),
        (error) => {
            assert.ok(!error.message.includes('<!DOCTYPE'), error.message);
            assert.match(error.message, /CSRF/);
            return true;
        },
    );
});

await testAsync('服务端的文字报错原文保留', async () => {
    const replies = async (url) => (url === '/csrf-token'
        ? tokenRoute
        : { ok: false, status: 404, text: async () => 'Directory does not exist at data/default-user/extensions/x' });
    await assert.rejects(
        withFakeFetch(replies, () => UpdaterModule.post('update', {})),
        (error) => {
            assert.match(error.message, /Directory does not exist/);
            return true;
        },
    );
});

await testAsync('重装时删除失败会说明是删除失败', async () => {
    await assert.rejects(
        withFakeFetch(async (url) => (url === '/csrf-token'
            ? tokenRoute
            : { ok: false, status: 403, text: async () => CSRF_BODY }), () => UpdaterModule.reinstall()),
        (error) => {
            assert.match(error.message, /^删除扩展目录失败：/);
            return true;
        },
    );
});

console.log('shared/day-night.js');

test('昼夜模式：非法值退回「跟随设备」', () => {
    assert.equal(normalizeMode('day'), 'day');
    assert.equal(normalizeMode('night'), 'night');
    assert.equal(normalizeMode('follow'), 'follow');
    assert.equal(normalizeMode('dark'), 'follow');
    assert.equal(normalizeMode(undefined), 'follow');
});

test('昼夜模式：跟随设备时按设备昼夜取预设', () => {
    const preset = {
        wallpaper: { enabled: true, day: 'white.png', night: 'black.png' },
        theme: { enabled: true, day: '日主题', night: '夜主题' },
    };
    const dark = resolveActions({ mode: 'follow', systemIsDark: true, ...preset });
    assert.equal(dark.effective, 'night');
    assert.equal(dark.wallpaper, 'black.png');
    assert.equal(dark.theme, '夜主题');

    const light = resolveActions({ mode: 'follow', systemIsDark: false, ...preset });
    assert.equal(light.effective, 'day');
    assert.equal(light.wallpaper, 'white.png');
    assert.equal(light.theme, '日主题');
});

test('昼夜模式：固定日间/夜间时忽略设备状态', () => {
    const preset = {
        wallpaper: { enabled: true, day: 'white.png', night: 'black.png' },
        theme: { enabled: false, day: '日主题', night: '夜主题' },
    };
    assert.equal(resolveActions({ mode: 'day', systemIsDark: true, ...preset }).effective, 'day');
    assert.equal(resolveActions({ mode: 'night', systemIsDark: false, ...preset }).effective, 'night');
    // 主题没开 → 不产生动作
    assert.equal(resolveActions({ mode: 'day', systemIsDark: true, ...preset }).theme, null);
});

test('昼夜模式：没选这一档 / 没开开关 → 不动', () => {
    assert.equal(resolveActions({ mode: 'day', wallpaper: { enabled: false, day: 'x.png' } }).wallpaper, null);
    assert.equal(resolveActions({ mode: 'day', wallpaper: { enabled: true, day: '' } }).wallpaper, null);
    assert.equal(resolveActions({ mode: 'day', wallpaper: { enabled: true, day: '   ' } }).wallpaper, null);
    assert.equal(resolveActions({ mode: 'day', theme: {} }).theme, null);
    assert.equal(resolveActions({}).effective, 'day');   // 跟随 + 系统亮色
});

test('昼夜模式：名字两边的空格会被清掉', () => {
    assert.equal(resolveActions({ mode: 'night', wallpaper: { enabled: true, night: '  a b.png  ' } }).wallpaper, 'a b.png');
});

test('壁纸解析：完整名字优先，原样返回', () => {
    const list = ['white.png', 'white.webp', 'black.webp'];
    assert.equal(resolveWallpaperName('white.png', list), 'white.png');
    assert.equal(resolveWallpaperName('black.webp', list), 'black.webp');
});

test('壁纸解析：被压成别的后缀后按主名兜住', () => {
    // 预设里记的是 png，实际文件已经被压成 webp
    assert.equal(resolveWallpaperName('white.png', ['white.webp', 'black.webp']), 'white.webp');
    assert.equal(resolveWallpaperName('night.JPG', ['night.jpg']), 'night.jpg');   // 大小写不敏感
    assert.equal(resolveWallpaperName('带 空格 的名字.png', ['带 空格 的名字.webp']), '带 空格 的名字.webp');
});

test('壁纸解析：同名多种格式时结果固定，不来回跳', () => {
    const list = ['bg.webp', 'bg.png'];
    assert.equal(resolveWallpaperName('bg.jpg', list), 'bg.png');   // 优先原图
    assert.equal(resolveWallpaperName('bg.jpg', [...list].reverse()), 'bg.png');
});

test('壁纸解析：对不上就是 null（不能拿别的壁纸顶上）', () => {
    assert.equal(resolveWallpaperName('white.png', ['black.webp']), null);
    assert.equal(resolveWallpaperName('bi.png', ['big.png']), null);   // 不做前缀匹配
    assert.equal(resolveWallpaperName('', ['a.png']), null);
    assert.equal(resolveWallpaperName('   ', ['a.png']), null);
    assert.equal(resolveWallpaperName('a.png', []), null);
    assert.equal(resolveWallpaperName('a.png', null), null);
});

test('页面底色：默认关闭，非法模式/颜色回退默认', () => {
    assert.deepEqual(normalizePageBg(undefined), { enabled: false, mode: 'main', color: PAGE_BG_DEFAULT_COLOR });
    const bad = normalizePageBg({ enabled: true, mode: 'weird', color: 'red' });
    assert.equal(bad.mode, 'main');
    assert.equal(bad.color, PAGE_BG_DEFAULT_COLOR);
    assert.equal(normalizePageBgColor('#abc'), '#aabbcc');
    assert.equal(normalizePageBgColor('#AABBCC'), '#aabbcc');
    assert.equal(normalizePageBgColor('abc'), PAGE_BG_DEFAULT_COLOR);
});

test('页面底色：主色模式按 主色→重点色→主题tint 兜底；自定义优先；关闭时不出色', () => {
    const main = { enabled: true, mode: 'main', color: '#123456' };
    assert.equal(resolvePageBgColor(main, { dominant: '#111111', accent: '#222222', tint: 'rgba(0,0,0,.5)' }), '#111111');
    assert.equal(resolvePageBgColor(main, { dominant: '', accent: '#222222', tint: 'rgba(0,0,0,.5)' }), '#222222');
    assert.equal(resolvePageBgColor(main, { dominant: '', accent: '', tint: 'rgba(0,0,0,.5)' }), 'rgba(0,0,0,.5)');
    assert.equal(resolvePageBgColor(main, {}), '', '三层都拿不到色 → 空（不瞎填）');
    assert.equal(resolvePageBgColor({ enabled: true, mode: 'custom', color: '#123456' }, { dominant: '#111111' }), '#123456');
    assert.equal(resolvePageBgColor({ enabled: false, mode: 'custom', color: '#123456' }, { dominant: '#111111' }), '');
});

test('人设分支：根的判定与编号', () => {
    const records = { b: { parent: 'a', index: 1, root: 'a' } };
    assert.equal(rootOf(records, 'a'), 'a');       // 自己就是根
    assert.equal(rootOf(records, 'b'), 'a');       // 跟着父走
    assert.equal(rootOf({}, 'x'), 'x');
    assert.equal(rootOf(records, ''), '');
    assert.equal(nextIndex(records, 'a'), 2);      // a 下已有 1 个 → 新的是 2
    assert.equal(nextIndex(records, 'zzz'), 1);
});

test('人设分支：同一棵树里切换的排序（根在最前，其余按序号）', () => {
    const records = {
        b: { parent: 'a', index: 2, root: 'a' },
        c: { parent: 'a', index: 1, root: 'a' },
        d: { parent: 'b', index: 1, root: 'a' },   // 孙辈也在这棵树里
        e: { parent: 'z', index: 1, root: 'z' },   // 别人家的
    };
    assert.deepEqual(siblingsOf(records, ['a', 'b', 'c', 'd', 'e'], 'd'), ['a', 'c', 'b', 'd']);
    assert.deepEqual(siblingsOf(records, ['a', 'b', 'c', 'd', 'e'], 'e'), ['e']);
    assert.equal(depthOf(records, 'a'), 0);
    assert.equal(depthOf(records, 'c'), 1);
    assert.equal(depthOf(records, 'd'), 2);
});

test('人设分支：写记录不污染原对象；删人设后清孤儿', () => {
    const before = {};
    const after = withBranch(before, 'b', 'a', 1);
    assert.deepEqual(before, {});                 // 入参没被改
    assert.equal(after.b.root, 'a');
    const pruned = pruneRecords({ b: { parent: 'a', index: 1, root: 'a' } }, ['b']);
    assert.deepEqual(pruned, {});                 // 父 a 不在了 → 丢掉
    assert.deepEqual(pruneRecords(after, ['a', 'b']), after);
});

test('人设分支：编号按整棵树延续', () => {
    const records = {
        b: { parent: 'a', index: 1, root: 'a' },
        c: { parent: 'a', index: 2, root: 'a' },
        d: { parent: 'b', index: 1, root: 'a' },   // 分支上再开的分支也算同一棵树
    };
    assert.equal(nextTreeIndex(records, 'a'), 3);
    assert.equal(nextTreeIndex(records, 'b'), 3);
    assert.equal(nextTreeIndex(records, 'd'), 3);
    assert.equal(nextTreeIndex({}, 'x'), 1);
});

test('人设分支：移除分支会连带解组后代', () => {
    const records = {
        b: { parent: 'a', index: 1, root: 'a' },
        c: { parent: 'a', index: 2, root: 'a' },
        d: { parent: 'b', index: 1, root: 'a' },
        e: { parent: 'd', index: 1, root: 'a' },
        z: { parent: 'y', index: 1, root: 'y' },
    };
    assert.deepEqual(descendantsOf(records, 'a'), ['b', 'c', 'd', 'e']);
    assert.deepEqual(descendantsOf(records, 'b'), ['d', 'e']);
    assert.deepEqual(descendantsOf(records, 'e'), []);
    assert.deepEqual(withoutSubtree(records, 'b'), {
        c: { parent: 'a', index: 2, root: 'a' },
        z: { parent: 'y', index: 1, root: 'y' },
    });
    assert.deepEqual(withoutSubtree(records, 'a'), {
        z: { parent: 'y', index: 1, root: 'y' },
    });
    // 环也不会死循环
    const cyclic = {
        x: { parent: 'y', index: 1, root: 'x' },
        y: { parent: 'x', index: 1, root: 'x' },
    };
    assert.deepEqual(descendantsOf(cyclic, 'x'), ['y']);
});

test('人设分支：下拉文字', () => {
    assert.equal(branchLabel('晏酩酊', BRANCH_TITLE(1)), '晏酩酊 · 同位异构体 1');
    assert.equal(branchLabel('晏酩酊', ''), '晏酩酊');
    assert.equal(branchLabel('', '备注'), '备注');
    assert.equal(branchLabel('', ''), '(未命名)');
});

test('人设分支：分支不进分页列表；衍生优先把主干排前', () => {
    const records = {
        b: { parent: 'a', index: 1, root: 'a' },
        d: { parent: 'c', index: 1, root: 'c' },
    };
    const ids = ['z', 'a', 'b', 'c', 'd', 'x'];
    assert.deepEqual(sortPersonaIds(ids, records, 'native', []), ['z', 'a', 'c', 'x']);
    assert.deepEqual(sortPersonaIds(ids, records, 'derived', ['c', 'a']), ['c', 'a', 'z', 'x']);
    assert.deepEqual(sortPersonaIds(ids, records, 'derived', []), ['a', 'c', 'z', 'x']);
});

test('昼夜模式：只有「跟随 + 至少配了一个动作」才装设备监听', () => {
    assert.equal(needsSystemWatch({ mode: 'follow' }), false);
    assert.equal(needsSystemWatch({ mode: 'follow', wallpaper: { enabled: true } }), true);
    assert.equal(needsSystemWatch({ mode: 'follow', theme: { enabled: true } }), true);
    assert.equal(needsSystemWatch({ mode: 'day', wallpaper: { enabled: true } }), false);
    assert.equal(needsSystemWatch({ mode: 'night', theme: { enabled: true } }), false);
});

test('上次记录：同一档 + 同一主题/壁纸 → 算「已经做过」', () => {
    const record = { effective: 'day', theme: '日主题', wallpaper: 'white.png', at: 1 };
    assert.equal(sameAsRecord(record, { effective: 'day', theme: '日主题', wallpaper: 'white.png' }), true);
    // 差了任何一项都要重做
    assert.equal(sameAsRecord(record, { effective: 'night', theme: '日主题', wallpaper: 'white.png' }), false);
    assert.equal(sameAsRecord(record, { effective: 'day', theme: '别的', wallpaper: 'white.png' }), false);
    assert.equal(sameAsRecord(record, { effective: 'day', theme: '日主题', wallpaper: 'black.png' }), false);
    // 空值/未配置也要能比
    assert.equal(sameAsRecord({ effective: 'day', theme: '', wallpaper: '' }, { effective: 'day' }), true);
    assert.equal(sameAsRecord(null, { effective: 'day' }), false);
    assert.equal(sameAsRecord(undefined, { effective: 'day' }), false);
    assert.equal(sameAsRecord('oops', { effective: 'day' }), false);
});

console.log('Beta.js');
test('版本比较：后端恰好等于最低要求也算可用', () => {
    assert.equal(versionAtLeast('1.0.0', '1.0.0'), true);
    assert.equal(versionAtLeast('1.0.1', '1.0.0'), true);
    assert.equal(versionAtLeast('1.10.0', '1.9.9'), true);
    assert.equal(versionAtLeast('1.0', '1.0.0'), true);
    assert.equal(versionAtLeast('0.9.9', '1.0.0'), false);
    assert.equal(versionAtLeast('', '1.0.0'), false);
});

test('探测分类：没有后端时是 missing，不是「报错」', () => {
    // 关键：这几种都不能被当成 error，否则界面上会冒出红色异常，
    // 用户以为自己装坏了，实际只是没装后端。
    assert.equal(classifyProbe(0, null).state, 'offline');
    assert.equal(classifyProbe(404, null).state, 'missing');
    assert.equal(classifyProbe(200, null).state, 'bad');
    assert.equal(classifyProbe(200, { ok: false }).state, 'bad');
});

test('探测分类：权限/服务端故障各自可分', () => {
    assert.equal(classifyProbe(401, null).state, 'auth');
    assert.equal(classifyProbe(403, null).state, 'auth');
    assert.equal(classifyProbe(500, null).state, 'error');
    assert.equal(classifyProbe(503, null).state, 'error');
});

test('探测分类：版本过旧要说得出旧在哪', () => {
    const result = classifyProbe(200, { ok: true, version: '0.9.0' });
    assert.equal(result.state, 'old');
    assert.equal(result.version, '0.9.0');
});

test('探测分类：合格后端才算 ready', () => {
    assert.deepEqual(classifyProbe(200, { ok: true, version: '1.0.0' }), { state: 'ready', version: '1.0.0' });
    assert.equal(classifyProbe(200, { ok: true, version: '2.3.4' }).state, 'ready');
});

test('测试中的功能：探测路径必须同源（免证书、免跨域）', () => {
    assert.ok(BETA_FEATURES.length >= 3, '至少要有去重 / 头像 / 背景压缩三条');
    for (const feature of BETA_FEATURES) {
        assert.ok(feature.id && feature.title, `${feature.id} 缺少 id/title`);
        if (feature.backend === false) {
            assert.ok(['display', 'perf'].includes(feature.page) || feature.inFold === 'iosPatches', `${feature.id} 纯前端功能应在 display / perf 页或 iOS 修复里`);
            assert.equal(feature.probePath, undefined, `${feature.id} 纯前端功能不该有探测路径`);
            continue;
        }
        assert.match(feature.probePath, /^\/api\/|^\/tt-/, `${feature.id} 的探测路径必须是同源路径`);
        assert.doesNotMatch(feature.probePath, /^https?:/);
        for (const action of feature.actions || []) {
            assert.match(action.path, /^\/api\/|^\/tt-/, `${feature.id}/${action.label} 必须同源`);
            assert.ok(['GET', 'POST'].includes(action.method), `${feature.id}/${action.label} 方法不规范`);
        }
    }
});

test('fetchJson：网络失败折成 status 0，且不依赖未定义的常量', async () => {
    // 这条专门挡「拆分文件后漏导入」：fetchJson 用到了探测超时常量与 requestHeaders，
    // 若某个符号没导入，node --check 查不出来，只有真跑一次才会 ReferenceError。
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('network down'); };
    try {
        const result = await BetaModule.fetchJson('/api/example', { method: 'GET' });
        assert.equal(result.status, 0);
        assert.equal(result.body, null);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('fetchJson：HTTP 非 2xx 保留状态码，body 还会尝试解析', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: false, status: 404, json: async () => ({ reason: 'nope' }) });
    try {
        const result = await BetaModule.fetchJson('/api/missing', { method: 'GET' });
        assert.equal(result.status, 404);
        assert.equal(result.body.reason, 'nope');
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('HTTP 层分类：没有后端不等于后端坏了', () => {
    assert.equal(classifyHttp(404).state, 'missing');
    assert.equal(classifyHttp(0).state, 'offline');
    assert.equal(classifyHttp(401).state, 'auth');
    assert.equal(classifyHttp(502).state, 'error');
    assert.equal(classifyHttp(200).state, 'ok');
});

test('头像：符号链接没建好要说出来，不能当成可用', () => {
    const avatar = BETA_FEATURES.find((f) => f.id === 'avatar');
    // 探测改成 /status 后，数据在 capabilities.avatar 里
    const body = (over = {}) => ({
        capabilities: {
            avatar: {
                available: true, linked: true, cardCount: 107, displayCount: 107,
                displayMB: 40, bigMB: 33, cardsMB: 87, ...over,
            },
        },
    });
    assert.equal(avatar.interpret(body({ linked: false })).state, 'bad');
    assert.equal(avatar.interpret(body()).state, 'ready');
    assert.equal(avatar.interpret(body({ available: false })).state, 'missing');
    // 有卡但一张派生图都没有：可用，但提示先重建
    const empty = avatar.interpret(body({ displayCount: 0 }));
    assert.equal(empty.state, 'ready');
    assert.match(empty.detail, /重建/);
});

test('效果：头像与背景都要说清改善了什么', () => {
    const avatar = BETA_FEATURES.find((f) => f.id === 'avatar');
    const shrink = BETA_FEATURES.find((f) => f.id === 'bgShrink');
    const avatarLine = avatar.effect({
        capabilities: {
            avatar: { cardCount: 110, displayCount: 108, displayMB: 40, bigMB: 33, cardsMB: 87 },
        },
    });
    assert.match(avatarLine, /少加载/);
    assert.match(avatarLine, /MB/);
    // 有超限图：说明换背景慢在大图
    assert.match(shrink.effect({ ok: true, total: 17, totalMB: 20, overLimit: 3 }), /大图/);
    // 全部达标：老实说帮不上忙
    assert.match(shrink.effect({ ok: true, total: 17, totalMB: 4.1, overLimit: 0 }), /帮不上忙/);
});

test('背景压缩：接口没建时走「不认识」，不会误开', () => {
    const shrink = BETA_FEATURES.find((f) => f.id === 'bgShrink');
    assert.equal(shrink.interpret(null).state, 'bad');
    assert.equal(shrink.interpret({ ok: false }).state, 'bad');
    assert.equal(shrink.interpret({ ok: true, overLimit: 3, total: 42 }).state, 'ready');
});

test('更新检查：前端或后端任一有新版本，详情分别列出两端版本', () => {
    const update = BETA_FEATURES.find((f) => f.id === 'selfUpdate');
    const onlyBackend = update.interpret({
        ok: true, local: '0.8.87', remoteVersion: '0.8.88', needsUpdate: true,
        frontends: [{ localVersion: '1.17.251', remoteVersion: '1.17.251', needsUpdate: false }],
    });
    assert.equal(onlyBackend.state, 'ready');
    assert.match(onlyBackend.detail, /后端 0\.8\.87 → 0\.8\.88/);
    assert.doesNotMatch(onlyBackend.detail, /前端/);
    const onlyFront = update.interpret({
        ok: true, local: '0.8.87', needsUpdate: false,
        frontends: [{ localVersion: '1.17.251', remoteVersion: '1.17.252', needsUpdate: true }],
    });
    assert.match(onlyFront.detail, /前端 1\.17\.251 → 1\.17\.252/);
    const both = update.interpret({
        ok: true, local: '0.8.87', remoteVersion: '0.8.88', needsUpdate: true,
        frontends: [{ localVersion: '1.17.251', remoteVersion: '1.17.252', needsUpdate: true }],
    });
    assert.match(both.detail, /后端 0\.8\.87 → 0\.8\.88.*前端 1\.17\.251 → 1\.17\.252/);
});

test('更新请求超时放宽到 5 分钟（旧版跨多版本更新不能按 12 秒探测超时掐断）', () => {
    for (const id of ['selfUpdate', 'tavernUpdate']) {
        const feature = BETA_FEATURES.find((item) => item.id === id);
        const posts = feature.actions.filter((item) => item.method === 'POST');
        assert.ok(posts.length > 0, `${id} 应有 POST 动作`);
        for (const action of posts) {
            assert.ok(Number.isFinite(action.timeoutMs) && action.timeoutMs >= 300000,
                `${id} ${action.path} 应带 >=300000ms 超时，实际 ${action.timeoutMs}`);
        }
    }
});

test('更新横条条件：前端或后端任一 needsUpdate 才算有更新', () => {
    const saved = BetaModule.stateOf;
    const withBody = (body) => {
        BetaModule.stateOf = () => ({ state: 'ready', body });
        return BetaModule.backendUpdateInfo();
    };
    try {
        const backendOnly = withBody({
            needsUpdate: true, local: '0.8.87', remoteVersion: '0.8.88', frontends: [],
            changes: [{ version: '0.8.88', title: '0.8.88 — test', body: '- 后端更新了某功能' }],
        });
        assert.equal(backendOnly.available, true);
        assert.match(backendOnly.backend.changes[0].body, /后端更新了某功能/);
        const frontOnly = withBody({
            needsUpdate: false,
            frontends: [{
                localVersion: '1.17.251', remoteVersion: '1.17.252', needsUpdate: true,
                changes: [{ version: '1.17.252', title: '1.17.252 — test', body: '- 前端更新了某功能' }],
            }],
        });
        assert.equal(frontOnly.available, true);
        assert.equal(frontOnly.frontends[0].needsUpdate, true);
        assert.match(frontOnly.frontends[0].changes[0].body, /前端更新了某功能/);
        const none = withBody({
            needsUpdate: false,
            frontends: [{ localVersion: '1.17.252', remoteVersion: '1.17.252', needsUpdate: false }],
        });
        assert.equal(none.available, false);
    } finally {
        BetaModule.stateOf = saved;
    }
});

console.log('Boot.js');

test('测试中的页签：更新归 pinned 声明但嵌入后端模式块，启动加速补丁在性能页，iOS 修复在显示优化「修复」组，其余在内存页', () => {
    for (const feature of BETA_FEATURES) {
        assert.ok(['memory', 'perf', 'display', 'pinned'].includes(feature.page), `${feature.id} 的 page 不合法`);
    }
    // page 的 pinned 声明顺序保留；selfUpdate 在渲染时并进「这台机器装了…后端扩展」那一块，不再单独固定一行。
    assert.deepEqual(
        BETA_FEATURES.filter((feature) => feature.page === 'pinned').map((feature) => feature.id),
        ['patchMode', 'selfUpdate', 'tavernUpdate'],
    );
    const patchMode = BETA_FEATURES.find((feature) => feature.id === 'patchMode');
    assert.ok(patchMode.warning.includes('自动先还原源码'), '总开关要说明更新会自动还原源码');
    assert.ok(patchMode.warning.includes('手动关掉这里'), '手动 git pull 前要先关的提醒要保留');
    assert.equal(typeof patchMode.toggleAction, 'function', '总开关的勾选框要能直接开关');
    const patchOff = patchMode.toggleAction(false);
    assert.ok(patchOff.path.endsWith('/patches/mode'), '物化总开关关闭 = 只调 /patches/mode 还原物化');
    assert.equal(patchOff.body.mode, 'off');
    assert.equal(patchOff.skipAfterAction, undefined, '还原后还能重新探测，不再封存后端');
    assert.ok(patchMode.toggleAction(true).path.endsWith('/patches/unpark'), '物化总开关开启 = 重新物化');
    // 启动加速补丁归性能页，iOS 修复归显示优化
    assert.deepEqual(
        BETA_FEATURES.filter((feature) => feature.page === 'perf').map((feature) => feature.id),
        ['resumeGen', 'perfPatches', 'saveGzip', 'settingsPersist'],
        '性能页逐项开关顺序：后台生成恢复 → 启动加速补丁 → 保存设置压缩 → 设置跨会话复用',
    );
    // 保存压缩 / 设置复用：只保留一个开关，真实状态来自模块本身
    for (const id of ['saveGzip', 'settingsPersist', 'avatarOptimize']) {
        const feature = BETA_FEATURES.find((item) => item.id === id);
        assert.equal(typeof feature.isEnabled, 'function', id + ' 应该由模块状态决定开关');
        assert.equal(typeof feature.onToggle, 'function', id + ' 应该直接驱动模块，不再套一层面板');
        assert.equal(feature.renderPanel, undefined, id + ' 不该再渲染一个带重复勾选框的面板');
        assert.equal(feature.directToggle, true, id + ' 是行开关，不该挂空面板');
    }
    // 保存压缩 / 设置复用收进「启动加速补丁」的逐项折叠
    for (const id of ['saveGzip', 'settingsPersist']) {
        const feature = BETA_FEATURES.find((item) => item.id === id);
        assert.equal(feature.inFold, 'perfPatches', id + ' 应该收进逐项开关折叠');
    }
    const ios = BETA_FEATURES.find((feature) => feature.id === 'iosPatches');
    const perf = BETA_FEATURES.find((feature) => feature.id === 'perfPatches');
    assert.equal(ios.page, 'display', 'iOS 修复应在显示优化页');
    assert.ok(ios.probePath.includes('group=ios'), 'iOS 修复应只取 ios 组');
    assert.ok(perf.probePath.includes('group=perf'), '启动加速应只取 perf 组');
    assert.deepEqual(perf.excludePatches, ['chat-append-client', 'chat-append-server'], '聊天保存增量补丁应归到后台生成恢复下面，不跟随启动加速总开关');
    assert.equal(perf.toggleAction(false).body.exclude.length, 2, '启动加速总开关要把这两个补丁排除在外');
    const recover = BETA_FEATURES.find((feature) => feature.id === 'resumeGen');
    assert.equal(recover.page, 'perf');
    assert.equal(recover.alwaysMount, true, '关闭恢复开关时配套补丁面板也要可见');
    assert.equal(typeof recover.renderPanel, 'function');
    assert.equal(typeof recover.bindPanel, 'function');
    assert.equal(typeof recover.onToggle, 'function');
    for (const feature of BETA_FEATURES) {
        if (['selfUpdate', 'perfPatches', 'saveGzip', 'settingsPersist', 'patchMode', 'tavernUpdate'].includes(feature.id)) continue;
        if (feature.page === 'display' || feature.page === 'perf') continue;
        assert.equal(feature.page, 'memory', `${feature.id} 应在内存优化页`);
    }
});

test('后台生成恢复：配套补丁折叠默认收起（和其他折叠一致，不单独记忆状态）', () => {
    const recover = BETA_FEATURES.find((feature) => feature.id === 'resumeGen');
    const module = {
        stateOf: () => ({
            body: {
                runtime: true,
                patches: [
                    { id: 'chat-append-client', status: 'applied' },
                    { id: 'chat-append-server', status: 'applied' },
                ],
            },
        }),
    };
    const html = recover.renderPanel(recover, module);
    assert.ok(html.includes('<details class="stmd-patch-details">'));
    assert.ok(!/<details class="stmd-patch-details"[^>]*\bopen\b/.test(html), '配套补丁默认收起');
});

test('后台生成恢复：最低后端版本 0.8.131（面板门槛与中英文提示同步）', async () => {
    const recover = BETA_FEATURES.find((feature) => feature.id === 'resumeGen');
    await withGlobals({
        localStorage: fakeStorage(),
        SillyTavern: { getContext: () => ({ getCurrentLocale: () => 'zh-cn' }) },
    }, () => {
        Backend.note('0.8.130', { generation: { available: true } });
        const old = recover.interpret({});
        assert.equal(old.state, 'unavailable', '低于 0.8.131 要提示后端过旧');
        assert.match(old.detail, /0\.8\.131/, '提示文案要写清新门槛');
        Backend.note('0.8.131', { generation: { available: true } });
        assert.equal(recover.interpret({}).state, 'ready', '0.8.131 起才可用');
    });
    const zh = JSON.parse(readFileSync(new URL('../modules/messages/zh/betaFeatures.json', import.meta.url), 'utf8'));
    const en = JSON.parse(readFileSync(new URL('../modules/messages/en/betaFeatures.json', import.meta.url), 'utf8'));
    assert.match(zh['betaFeatures.resumeGen.oldBackend'], /0\.8\.131/);
    assert.match(en['betaFeatures.resumeGen.oldBackend'], /0\.8\.131/);
});

test('后台生成恢复：低于 0.8.131 的后端即使能力表说可用也不接管生成请求', async () => {
    const storage = fakeStorage({
        'stmd.backend.v2': JSON.stringify({
            version: '0.8.130', caps: { generation: { available: true } },
            checkedAt: Date.now(), absentUntil: 0, result: 'ok',
        }),
    });
    const calls = [];
    const original = async (url) => { calls.push(String(url)); return new Response('{}', { status: 200 }); };
    const ctx = { chatId: 'chat-old', chat: [], name2: '', getRequestHeaders: () => ({}), saveChat: async () => {} };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.deepEqual(calls, ['/api/backends/chat-completions/generate'], '不接管，直接走原地址（避免旧后端协议不匹配）');
            assert.equal(storage.getItem('stmd.gen.pending'), null, '不写 pending');
        } finally {
            unmountFetchWrapper();
        }
    });
});

test('内存优化分组：三个图像优化、三个体积优化（含去重）各收进一个折叠', () => {
    const memory = BETA_FEATURES.filter((feature) => feature.page === 'memory');
    assert.deepEqual(
        memory.filter((feature) => feature.memoryGroup === 'image').map((feature) => feature.id),
        ['avatar', 'avatarOptimize', 'bgShrink'],
    );
    assert.deepEqual(
        memory.filter((feature) => feature.memoryGroup === 'storage').map((feature) => feature.id),
        ['dedupe', 'backupPrune', 'extClean'],
    );
    assert.equal(memory.find((feature) => feature.id === 'dedupe').memoryGroup, 'storage', '去重并入体积优化');
});

test('启动测速默认只露完全稳定时间一行，其余内容与卡顿排行收进同一个折叠', () => {
    const html = BootModule.renderHtml('<div id="stmd_perflog"></div>');
    assert.ok(html.includes('id="stmd_boot_fold"'), '要有折叠容器');
    assert.ok(html.includes('<span class="stmd-boot-total" id="stmd_boot_total">'), '总时间在 summary 里');
    assert.ok(html.indexOf('stmd_boot_total') < html.indexOf('stmd-boot-actions'), '总时间在折叠内容之前');
    assert.ok(html.includes('id="stmd_boot_timeline"'));
    assert.ok(html.includes('id="stmd_perflog"'), '传入的卡顿排行要放进同一个折叠');
    assert.ok(html.indexOf('stmd_perflog') < html.indexOf('</details>'), '卡顿排行必须在折叠内部');
    assert.ok(!/<details[^>]*id="stmd_boot_fold"[^>]*\bopen\b/.test(html), '默认收起');
    // 右侧展开提示是一个带秒表图标的小徽章，不用箭头
    assert.ok(html.includes('class="stmd-boot-more"'), '折叠摘要右侧要有图标徽章');
    assert.ok(html.includes('class="stmd-boot-more-icon"'), '徽章内要有独立的小图标');
    assert.ok(html.includes('stmd-more-closed') && html.includes('stmd-more-open'), '展开/收起两种文字都预留，由 CSS 切换');
    assert.ok(!/stmd_boot_fold[\s\S]{0,600}▸/.test(html), '启动速度折叠不再用箭头');
});

test('酒馆本体升级说明：写明只支持 git checkout 的酒馆（zip / 手动拷贝不行，Docker 走镜像）', () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'tavernUpdate');
    assert.match(feature.note, /git checkout/);
    assert.match(feature.note, /zip/);
    assert.match(feature.note, /Docker/);
});

test('酒馆本体升级：缓存过期回旧 tag 时标「刷新中」，新 tag 到了显示有新版本', () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'tavernUpdate');
    const base = {
        ok: true,
        current: { version: '1.19.1', detached: true, tag: '1.19.1', commit: '82b64a4' },
        latest: '1.19.1', tags: ['1.19.1', '1.19.0'], tagsError: '',
    };
    const refreshing = feature.interpret({ ...base, tagsRefreshing: true });
    assert.match(refreshing.detail, /官方最新 1\.19\.1（刷新中…）/);
    assert.doesNotMatch(refreshing.detail, /有新版本/);
    const fresh = feature.interpret({ ...base, latest: '1.20.0', tags: ['1.20.0', '1.19.1'], tagsRefreshing: false });
    assert.match(fresh.detail, /官方最新 1\.20\.0/);
    assert.match(fresh.detail, /有新版本/);
    const pending = feature.interpret({ ...base, latest: '', tags: [], tagsPending: true, tagsRefreshing: true });
    assert.match(pending.detail, /官方最新 查询中…/);
});

test('补丁总开关：确认框点「否」→ 勾翻回去，不改设置，不发 park/unpark', async () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'patchMode');
    const input = { dataset: {}, checked: true, addEventListener(type, fn) { this.listener = fn; } };
    const store = { patchMode: { enabled: true } };
    const saved = {
        getSettings: BetaModule.getSettings, saveSettings: BetaModule.saveSettings,
        runAction: BetaModule.runAction, probe: BetaModule.probe,
    };
    let confirms = 0; let saves = 0; let actions = 0;
    try {
        await withGlobals({
            document: { getElementById: (id) => (id === 'stmd_beta_patchMode_toggle' ? input : null) },
            window: { confirm: () => { confirms += 1; return false; } },
        }, async () => {
            BetaModule.getSettings = () => store;
            BetaModule.saveSettings = () => { saves += 1; };
            BetaModule.runAction = async () => { actions += 1; return true; };
            BetaModule.probe = async () => {};
            BetaModule.bindFeatureToggle(feature);
            input.checked = false; // 浏览器先替用户把勾翻了
            await input.listener({ target: input });
            assert.equal(confirms, 1, '应该问过一次确认');
            assert.equal(input.checked, true, '点「否」后勾必须回到原来的开启状态');
            assert.equal(store.patchMode.enabled, true, '点「否」不能改保存的设置');
            assert.equal(saves, 0, '点「否」不该保存设置');
            assert.equal(actions, 0, '点「否」不能调 park/unpark');
        });
    } finally {
        Object.assign(BetaModule, saved);
    }
});

test('补丁总开关：确认后动作失败 → 勾和设置翻回去并重新探测，不切纯前端', async () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'patchMode');
    const input = { dataset: {}, checked: true, addEventListener(type, fn) { this.listener = fn; } };
    const store = { patchMode: { enabled: true } };
    const saved = {
        getSettings: BetaModule.getSettings, saveSettings: BetaModule.saveSettings,
        runAction: BetaModule.runAction, probe: BetaModule.probe,
    };
    let probes = 0;
    try {
        await withGlobals({
            document: { getElementById: (id) => (id === 'stmd_beta_patchMode_toggle' ? input : null) },
            window: { confirm: () => true },
        }, async () => {
            BetaModule.getSettings = () => store;
            BetaModule.saveSettings = () => {};
            BetaModule.runAction = async () => false;
            BetaModule.probe = async () => { probes += 1; };
            BetaModule.bindFeatureToggle(feature);
            input.checked = false;
            await input.listener({ target: input });
            assert.equal(input.checked, true, '动作没成功，开关不能留在关闭态');
            assert.equal(store.patchMode.enabled, true, '动作没成功，设置也要翻回去');
            assert.equal(probes, 1, '动作没成功，要重新探测后端真实状态');
        });
    } finally {
        Object.assign(BetaModule, saved);
    }
});

test('酒馆本体升级面板：刷新中提示且下拉列到新 tag，重新检查按钮仍在', () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'tavernUpdate');
    const body = {
        ok: true,
        current: { version: '1.19.1', detached: true, tag: '1.19.1', commit: '82b64a4' },
        latest: '1.19.1', tags: ['1.19.1', '1.19.0'], tagsRefreshing: true,
    };
    const html = renderTavernUpdatePanel(feature, { stateOf: () => ({ state: 'ready', body }) });
    assert.match(html, /官方最新 1\.19\.1（刷新中…）/);
    assert.match(html, /data-tavern-refresh/);
    const fresh = renderTavernUpdatePanel(feature, {
        stateOf: () => ({
            state: 'ready',
            body: { ...body, latest: '1.20.0', tags: ['1.20.0', '1.19.1'], tagsRefreshing: false },
        }),
    });
    assert.match(fresh, /官方最新 1\.20\.0/);
    assert.match(fresh, /<option value="1\.20\.0">1\.20\.0（最新）<\/option>/);
    assert.match(fresh, /<option value="1\.19\.1" selected>1\.19\.1<\/option>/);
});

test('补丁总开关：关掉时标签显示「已还原」而不是「可用」；源码物化时显示「已物化」', () => {
    const feature = BETA_FEATURES.find((item) => item.id === 'patchMode');
    const off = feature.interpret({ ok: true, mode: 'off', summary: {}, stVersion: '1.19.1' });
    assert.equal(off.label, '已还原');
    assert.equal(off.tone, 'off');
    assert.equal(off.state, 'ready');
    const on = feature.interpret({ ok: true, mode: 'materialized', summary: { patched: 12 }, stVersion: '1.19.1' });
    assert.equal(on.label, '已物化');
    assert.match(feature.note, /人设头像优化/);
    assert.match(feature.note, /不改酒馆源码/);
});

test('启动测速：从资源 URL 认扩展目录，不误伤普通资源', () => {
    assert.equal(extensionDir('http://h/scripts/extensions/third-party/ST-Model-Display/modules/Boot.js?v=1'), 'ST-Model-Display');
    assert.equal(extensionDir('/scripts/extensions/third-party/Other%20Ext/index.js'), 'Other Ext');
    assert.equal(extensionDir('http://h/scripts/extensions/regex/index.js'), 'regex');
    assert.equal(extensionDir('http://h/scripts/extensions/third-party/x/style.css'), '');
    assert.equal(extensionDir('http://h/script.js'), '');
});

test('启动测速：面板只报两个时间点，不再出扩展排行', () => {
    const html = BootModule.renderHtml();
    assert.ok(html.includes('完全稳定'), '缺少「完全稳定」');
    assert.ok(html.includes('欢迎页稳定'), '缺少「欢迎页稳定」');
    assert.ok(!html.includes('stmd_boot_rows'), '排行列表应已移除');
    assert.equal(typeof BootModule.init, 'function');
    assert.equal(typeof BootModule.bind, 'function');
});
console.log('ResumeGen.js');

/** 临时替换全局：用完按原描述符还原（别的用例也会桩 fetch，不能留尾巴）。 */
async function withGlobals(patch, run) {
    const saved = Object.keys(patch).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
    for (const [key, value] of Object.entries(patch)) {
        try {
            globalThis[key] = value;
        } catch {
            // Node 里 navigator 这类是只读访问器（只有 getter），赋值会抛，得显式覆盖描述符
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
    }
    try {
        return await run();
    } finally {
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
}

function fakeStorage(initial = {}) {
    const store = { ...initial };
    return {
        getItem: (key) => store[key] ?? null,
        setItem: (key, value) => { store[key] = String(value); },
        removeItem: (key) => { delete store[key]; },
    };
}

const tavernGlobal = { getContext: () => ({ getRequestHeaders: () => ({ 'x-csrf-token': 'stmd' }) }) };

test('停止通知：有 pending 时按 id POST 到插件的 /generation/stop', async () => {
    const calls = [];
    await withGlobals({
        localStorage: fakeStorage({ 'stmd.gen.pending': JSON.stringify({ id: 'g-1', startedAt: 1 }), 'stmd.backend.v2': JSON.stringify({ version: '0.8.14', caps: {}, checkedAt: 1, absentUntil: 0, result: 'ok' }) }),
        SillyTavern: tavernGlobal,
        fetch: async (url, init) => { calls.push({ url: String(url), init }); return { ok: true, status: 200 }; },
    }, () => ResumeGen.stopServer());
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/api\/plugins\/tavern-tools\/generation\/stop\?id=g-1$/);
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['x-csrf-token'], 'stmd', '要带酒馆的请求头，否则插件路由 403');
});

test('停止通知：没有 pending 时一个请求都不发', async () => {
    const calls = [];
    await withGlobals({
        localStorage: fakeStorage(),
        SillyTavern: tavernGlobal,
        fetch: async (url) => { calls.push(String(url)); return { ok: true, status: 200 }; },
    }, () => ResumeGen.stopServer());
    assert.equal(calls.length, 0);
});

test('停止通知：接口抛错不能把「停止」本身带崩', async () => {
    await withGlobals({
        localStorage: fakeStorage({ 'stmd.gen.pending': JSON.stringify({ id: 'g-2' }) }),
        SillyTavern: tavernGlobal,
        fetch: async () => { throw new Error('network down'); },
    }, () => ResumeGen.stopServer());
    // 走到这里没抛 = 通过
});

test('停止通知：不清 pending（清掉看门狗就查不到服务端状态了）', async () => {
    const storage = fakeStorage({ 'stmd.gen.pending': JSON.stringify({ id: 'g-3', startedAt: 1 }) });
    await withGlobals({
        localStorage: storage,
        SillyTavern: tavernGlobal,
        fetch: async () => ({ ok: true, status: 200 }),
    }, () => ResumeGen.stopServer());
    assert.deepEqual(JSON.parse(storage.getItem('stmd.gen.pending')), { id: 'g-3', startedAt: 1 });
});

/** 让 Backend.available('0.8.2') 为真（recover / watchdog 的第一步）。 */
const readyBackendState = () => JSON.stringify({
    version: '0.8.131', caps: { generation: { available: true } },
    checkedAt: Date.now(), absentUntil: 0, result: 'ok',
});

const jsonReply = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'content-type': 'application/json' },
});
/** init() 只允许跑一次；它注册的 generation_started 回调留给后面的用例复用。 */
let resumeGenHandlers = null;

test('后台生成恢复：正常读完后消费 pending，不会把旧捕获留给下一次 messages', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-1', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const calls = [];
    const originalFetch = async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response('data: {"choices":[{"delta":{"content":"新回复"}}]}\n\n', {
            status: 200, headers: { 'content-type': 'text/event-stream' },
        });
    };
    const fetchStub = async () => new Response('{}', { status: 200 });
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: originalFetch },
        fetch: fetchStub,
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"messages":[]}',
            });
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            assert.ok(pending?.id, '请求发出后应写入 pending');
            assert.equal(pending.chatId, 'chat-1', 'pending 要记住所属聊天');
            const sent = calls.find((call) => call.url.includes('/gen-proxy'));
            assert.ok(sent, '生成请求应转给插件代理');
            assert.equal(sent.init.headers['x-tt-chat'], 'chat-1');
            const requestMeta = JSON.parse(decodeURIComponent(sent.init.headers['x-tt-meta']));
            assert.equal(requestMeta.type, 'normal', '生成类型要随锚点发给服务端');
            assert.equal(requestMeta.index, 0, '普通生成锚点是回复将落入的位置');
            assert.equal(pending.meta?.type, 'normal', 'pending 里也要留锚点，页面被杀后能按它放回原位');

            await response.text(); // 模拟酒馆正常把这次响应读完
            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.ok(storage.getItem('stmd.gen.pending'), '流读完 ≠ 落盘成功：等保存确认前 pending 要留着');
            assert.equal(storage.getItem('stmd.gen.recovered'), null, '还没确认落盘，不能先标已处理');

            // 酒馆自己的收尾保存（走被包装的 fetch）成功 —— 这时才算真的处理完
            const saved = await window.fetch('/api/chats/save', { method: 'POST', body: '{}' });
            assert.equal(saved.ok, true);
            assert.equal(storage.getItem('stmd.gen.pending'), null, '保存成功后才清 pending');
            await new Promise((resolve) => setTimeout(resolve, 10)); // 等 ack 确认
            assert.equal(storage.getItem('stmd.gen.recovered'), pending.id, '保存成功才标为已处理');

            // text-completions 的流也是 SSE：必须标成 chat 让捕获器解析 choices[0].text。
            const second = await window.fetch('/api/backends/text-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            assert.equal(calls[calls.length - 1].init.headers['x-tt-capture-type'], 'chat');
            await second.text();
            await new Promise((resolve) => setTimeout(resolve, 10));
            await window.fetch('/api/chats/save', { method: 'POST', body: '{}' });
        } finally {
            unmountFetchWrapper();
        }
    });
});

test('后台生成恢复：切后台时代理请求网络失败，不能 ack 捕获，也不能直连重发', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-net', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const originalCalls = [];
    const ackCalls = [];
    const originalFetch = async (url) => {
        originalCalls.push(String(url));
        if (String(url).includes('/gen-proxy')) throw new TypeError('Load failed');
        return new Response('{}', { status: 200 });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: originalFetch },
        setTimeout: () => 0,
        fetch: async (url) => {
            if (String(url).includes('/generation/ack')) ackCalls.push(String(url));
            return new Response('{}', { status: 200 });
        },
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            await assert.rejects(
                () => window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' }),
                /Load failed/,
            );
            assert.equal(originalCalls.filter((u) => u.includes('/gen-proxy')).length, 1, '代理请求只发一次');
            assert.equal(originalCalls.filter((u) => u.includes('/api/backends/')).length, 0, '不得回退直连重发（会二次调用模型）');
            assert.equal(ackCalls.length, 0, '不得删掉捕获');
            assert.ok(storage.getItem('stmd.gen.pending'), 'pending 要保留，等页面恢复后找回');
        } finally {
            unmountFetchWrapper();
        }
    });
});

test('后台生成恢复：聊天增量保存 /api/chats/append 成功也算落盘（CHAT_SAVE_RE 回归）', async () => {
    // 0.8.78 把普通保存改走 /api/chats/append 时，CHAT_SAVE_RE 只认 /api/chats/save，
    // 恢复合并后的保存虽然成功、观察器却看不到 → 一直显示「保存失败，稍后自动重试」。
    // 这里走与上面相同的「流读完 → 保存确认」路径，只把确认请求换成 append。
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-append-1', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const originalFetch = async (url) => {
        if (String(url).includes('/api/chats/append')) {
            return new Response('{"ok":true}', { status: 200 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"增量保存确认"}}]}\n\n', {
            status: 200, headers: { 'content-type': 'text/event-stream' },
        });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: originalFetch },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            assert.ok(pending?.id, '请求发出后应写入 pending');
            await response.text(); // 模拟酒馆正常把这次响应读完
            await new Promise((resolve) => setTimeout(resolve, 10));
            assert.ok(storage.getItem('stmd.gen.pending'), '流读完但还没确认落盘：pending 要留着');

            // 酒馆的收尾保存走聊天增量保存（0.8.78 起）—— append 成功也算真的落盘。
            const saved = await window.fetch('/api/chats/append', { method: 'POST', body: '{}' });
            assert.equal(saved.ok, true);
            assert.equal(storage.getItem('stmd.gen.pending'), null, 'append 成功也要清 pending');
            await new Promise((resolve) => setTimeout(resolve, 10)); // 等 ack 确认
            assert.equal(storage.getItem('stmd.gen.recovered'), pending.id, 'append 成功也要标为已恢复');
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：收尾保存失败（断网被 saveChat 吞掉）时留着 pending，网络恢复后自动补存', async () => {
    // 事故复现：流在断网期间读完了（数据是本地代理已经送过来的），酒馆的收尾保存
    // fetch 被 ERR_INTERNET_DISCONNECTED 拒绝，saveChat 自己 catch 掉 —— 回复只在内存里。
    // 以前这里已经 markRecovered + 清 pending，recover() 直接 return，文件永远没这条 assistant。
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    let saveOk = false;
    let saveCalls = 0;
    const ctx = {
        chatId: 'chat-1', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}),
        // 模拟酒馆的 saveChatConditional：内部把 fetch 的错吞掉，调用方 await 完也不知道失败
        saveChat: async () => {
            try { await window.fetch('/api/chats/save', { method: 'POST', body: '{}' }); } catch { /* 酒馆也 swallow */ }
        },
        stopGeneration: () => {},
    };
    const originalFetch = async (url) => {
        if (String(url).includes('/api/chats/save')) {
            saveCalls += 1;
            if (!saveOk) throw new TypeError('Failed to fetch');
            return new Response('{"ok":true}', { status: 200 });
        }
        return new Response('data: {"choices":[{"delta":{"content":"断网时读完的回复"}}]}\n\n', {
            status: 200, headers: { 'content-type': 'text/event-stream' },
        });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: originalFetch },
        document: { body: { dataset: {} } },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            await response.text();
            await new Promise((resolve) => setTimeout(resolve, 20));
            assert.ok(storage.getItem('stmd.gen.pending'), '流读完但还没确认落盘：pending 要留着');
            assert.equal(storage.getItem('stmd.gen.recovered'), null);

            await ctx.saveChat();
            assert.equal(saveCalls, 1, '酒馆收尾保存发了一次（失败了）');
            assert.ok(storage.getItem('stmd.gen.pending'), '保存失败不能清 pending');
            assert.equal(storage.getItem('stmd.gen.recovered'), null, '保存失败不能算已恢复');

            saveOk = true; // 网络恢复
            await new Promise((resolve) => setTimeout(resolve, 2500)); // 等退避重试定时器
            assert.ok(saveCalls >= 2, '应该真的重试了保存');
            assert.equal(storage.getItem('stmd.gen.pending'), null, '补存成功后才清 pending');
            assert.equal(storage.getItem('stmd.gen.recovered'), pending.id, '补存成功后才标已恢复');
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：旧 pending（早于最后一条 user 消息）不能把上一条回复插进新问题后面', async () => {
    // 事故复现：上一条生成正常结束、pending 残留旧 id；用户又发了新消息，
    // 新请求的 id 还没写进 pending 时 recover() 被触发。
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'old-capture', chatId: 'chat-1', startedAt: Date.now() - 60000 }),
    });
    const chat = [
        { is_user: true, mes: '旧问题', send_date: new Date(Date.now() - 70000).toISOString() },
        { is_user: false, mes: '旧回复', name: '角色', send_date: new Date(Date.now() - 60000).toISOString() },
        { is_user: true, mes: '刚发的新问题', send_date: new Date().toISOString() },
    ];
    const before = chat.length;
    const calls = [];
    const ctx = {
        chatId: 'chat-1', chat, name2: '',
        getRequestHeaders: () => ({}),
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不能为了旧捕获停掉新生成'); },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null },
        fetch: async (url) => {
            calls.push(String(url));
            if (String(url).includes('/generation/sync')) {
                return jsonReply({
                    ok: true, items: [{
                        id: 'old-capture', status: 'ok', text: '旧回复', finishedAt: Date.now(),
                        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(chat[0]) },
                    }],
                });
            }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(chat.length, before, '旧捕获不能被追加成新的 assistant 消息');
        assert.equal(chat[chat.length - 1].mes, '刚发的新问题');
        assert.equal(calls.some((url) => url.includes('/generation/sync')), true, '回来先按聊天拉取捕获列表');
    });
});

test('后台生成恢复：别的聊天的 pending 不参与当前聊天的恢复', async () => {
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'other-chat-capture', chatId: 'chat-other', startedAt: Date.now() }),
    });
    const chat = [{ is_user: true, mes: '当前聊天的问题', send_date: new Date().toISOString() }];
    const calls = [];
    const ctx = {
        chatId: 'chat-1', chat, name2: '',
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null },
        fetch: async (url) => {
            calls.push(String(url));
            if (String(url).includes('/generation/get')) {
                return jsonReply({ ok: true, id: 'other-chat-capture', status: 'ok', text: '别的聊天回复', finishedAt: Date.now() });
            }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(chat.length, 1, '别的聊天的捕获不能写进当前聊天');
        assert.equal(calls.some((url) => url.includes('/generation/get')), false);
    });
});

test('后台生成恢复：新一轮生成开始就作废旧 pending（拼提示词阶段也不能拿旧捕获）', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const handlers = {};
    resumeGenHandlers = handlers;
    const ctx = {
        chatId: '', chat: [], name2: '',
        getRequestHeaders: () => ({}),
        eventTypes: { GENERATION_STARTED: 'generation_started', CHAT_CHANGED: 'chat_id_changed' },
        eventSource: { on: (name, fn) => { handlers[name] = fn; } },
    };
    const documentStub = {
        addEventListener: () => {}, getElementById: () => null, querySelector: () => null,
        body: { dataset: {} }, visibilityState: 'visible',
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: documentStub,
        window: {},
        setInterval: () => 0,
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        ResumeGen.init(); // 模块级 installed 只允许 init 一次；本文件里没有别处调它
        await new Promise((resolve) => setTimeout(resolve, 10)); // 等 init 尾部那次 recover（chatId 为空会直接返回）
        const key = 'stmd.gen.pending';
        storage.setItem(key, JSON.stringify({ id: 'old', chatId: 'c', startedAt: 1 }));
        handlers['generation_started']('normal', {}, false);
        assert.equal(storage.getItem(key), null, '新生成开始应作废旧 pending');
        storage.setItem(key, JSON.stringify({ id: 'old2', chatId: 'c', startedAt: 1 }));
        handlers['generation_started']('quiet', {}, false);
        assert.ok(storage.getItem(key), 'quiet 辅助生成不能清主生成的 pending');
    });
});

test('后台生成恢复：quiet 辅助生成不接管、不写 pending', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const storageBefore = storage.getItem('stmd.gen.pending');
    const calls = [];
    const original = async (url) => { calls.push(String(url)); return new Response('{}', { status: 200 }); };
    const ctx = {
        chatId: 'chat-1', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        resumeGenHandlers['generation_started']('quiet', {}, false);
        installFetchWrapper();
        try {
            await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.equal(calls.length, 1);
            assert.equal(calls[0], '/api/backends/chat-completions/generate', 'quiet 生成直接走原地址');
            assert.equal(storage.getItem('stmd.gen.pending'), storageBefore, 'quiet 不写 pending');

            resumeGenHandlers['generation_started']('normal', {}, false);
            await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.match(calls[1], /\/gen-proxy\?/, '普通生成仍走代理');
            assert.ok(storage.getItem('stmd.gen.pending'), '普通生成照常写 pending');
        } finally {
            unmountFetchWrapper();
            resumeGenHandlers['generation_started']('normal', {}, false);
        }
    });
});

test('后台生成恢复：上游 502 不重发；只有带 safe-retry 的代理错误才回退原地址，504 无 safe-retry 保留捕获/pending', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-1', chat: [], name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    let mode = 'upstream-502';
    const calls = [];
    const ackCalls = [];
    const original = async (url) => {
        calls.push(String(url));
        const viaProxy = String(url).includes('/gen-proxy');
        if (viaProxy && mode === 'upstream-502') return new Response('{"error":{"message":"bad gateway"}}', { status: 502 });
        if (viaProxy && mode === 'proxy-error') {
            return new Response('{}', { status: 504, headers: { 'x-tt-proxy-error': '1', 'x-tt-proxy-safe-retry': '1' } });
        }
        if (viaProxy && mode === 'proxy-unsafe') return new Response('{}', { status: 504, headers: { 'x-tt-proxy-error': '1' } });
        return new Response('{}', { status: 200 });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        setTimeout: () => 0,
        fetch: async (url) => {
            if (String(url).includes('/generation/ack')) ackCalls.push(String(url));
            return new Response('{}', { status: 200 });
        },
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const first = await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.equal(first.status, 502);
            assert.equal(calls.length, 1, '上游 502 不能重发（重发=重复生成）');

            mode = 'proxy-error';
            const second = await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.equal(second.status, 200);
            assert.equal(calls.length, 3);
            assert.match(calls[1], /\/gen-proxy\?/);
            assert.equal(calls[2], '/api/backends/chat-completions/generate', '代理自己的错才回退原地址');

            // 504 代理错误但没有 x-tt-proxy-safe-retry：不能直连重发（可能模型已经在上游生成），
            // 错误响应原样交给酒馆显示失败；捕获和 pending 都要保留给恢复。
            const acksBefore = ackCalls.length;
            mode = 'proxy-unsafe';
            const third = await window.fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{}' });
            assert.equal(third.status, 504);
            assert.equal(calls.length, 4, '没有 safe-retry 头的代理错误不能直连重发');
            assert.match(calls[3], /\/gen-proxy\?/);
            assert.ok(storage.getItem('stmd.gen.pending'), '捕获与 pending 要保留，等页面恢复后找回');
            assert.equal(ackCalls.length, acksBefore, '不能 ack 删掉捕获');
        } finally {
            unmountFetchWrapper();
        }
    });
});

test('后台生成恢复：流式正常读完时 MESSAGE_RECEIVED 给消息打 stmdGenFinal（保存前写入）', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-final', chat: [{ is_user: true, mes: '问题', send_date: new Date(Date.now() - 5000).toISOString() }],
        name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const sse = 'data: {"choices":[{"delta":{"content":"正常读完"}}]}\n\ndata: [DONE]\n\n';
    const original = async () => new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":true}',
            });
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            assert.ok(pending?.id, '请求发出后应写入 pending');
            assert.equal(await response.text(), sse);
            await new Promise((resolve) => setImmediate(resolve));
            // 酒馆流式收尾：先 syncMesToSwipe，再 emit MESSAGE_RECEIVED，最后才 saveChatConditional。
            const message = {
                is_user: false, name: '角色', mes: '正常读完', extra: { reasoning: '' },
                swipes: ['正常读完'], swipe_id: 0, swipe_info: [{ extra: {} }],
            };
            ctx.chat.push(message);
            resumeGenHandlers['message_received'](ctx.chat.length - 1);
            assert.equal(message.extra.stmdGenId, pending.id);
            assert.equal(message.extra.stmdGenFinal, true, '正常读完要在保存前打完成标记');
            assert.equal(message.swipe_info[0].extra.stmdGenId, pending.id, '当前滑动槽也要带捕获 id');
            assert.equal(message.swipe_info[0].extra.stmdGenFinal, true, '当前滑动槽也要同步完成标记');
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：流中断没正常结束，MESSAGE_RECEIVED 不能打 stmdGenFinal', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-broken', chat: [{ is_user: true, mes: '问题', send_date: new Date(Date.now() - 5000).toISOString() }],
        name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const enc = new TextEncoder();
    let firstSent = false;
    const original = async (url) => {
        if (String(url).includes('/generation/raw')) return new Response('{}', { status: 404 });
        return new Response(new ReadableStream({
            pull(controller) {
                if (!firstSent) {
                    firstSent = true;
                    controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"半截"}}]}\n\n'));
                } else {
                    controller.error(new Error('network down'));
                }
            },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":true}',
            });
            await assert.rejects(() => response.text(), /network down|raw resume/);
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            assert.ok(pending?.id, '中断时 pending 要保留给恢复');
            const message = {
                is_user: false, name: '角色', mes: '半截', extra: {},
                swipes: ['半截'], swipe_id: 0, swipe_info: [{ extra: {} }],
            };
            ctx.chat.push(message);
            resumeGenHandlers['message_received'](ctx.chat.length - 1);
            assert.equal(message.extra.stmdGenId, pending.id);
            assert.notEqual(message.extra.stmdGenFinal, true, '中断/半截不能打完成标记');
            assert.notEqual(message.swipe_info[0].extra.stmdGenFinal, true);
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：非流式 JSON 成功响应也给消息打 stmdGenFinal', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const ctx = {
        chatId: 'chat-json', chat: [{ is_user: true, mes: '问题', send_date: new Date(Date.now() - 5000).toISOString() }],
        name2: '角色', groupId: null,
        getRequestHeaders: () => ({}), saveChat: async () => {}, stopGeneration: () => {},
    };
    const body = '{"choices":[{"message":{"content":"非流式回复"}}]}';
    const original = async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"stream":false}',
            });
            const pending = JSON.parse(storage.getItem('stmd.gen.pending') || 'null');
            assert.ok(pending?.id, '请求发出后应写入 pending');
            assert.equal(await response.text(), body);
            await new Promise((resolve) => setImmediate(resolve));
            const message = {
                is_user: false, name: '角色', mes: '非流式回复', extra: {},
                swipes: ['非流式回复'], swipe_id: 0, swipe_info: [{ extra: {} }],
            };
            ctx.chat.push(message);
            resumeGenHandlers['message_received'](ctx.chat.length - 1);
            assert.equal(message.extra.stmdGenId, pending.id);
            assert.equal(message.extra.stmdGenFinal, true, '非流式成功响应也要有等效完成标记');
            assert.equal(message.swipe_info[0].extra.stmdGenFinal, true);
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：原流断掉时从已交付字节续读原始 SSE，拼回同一条响应流', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const enc = new TextEncoder();
    const first = 'data: {"choices":[{"delta":{"content":"前"}}]}\n\n';
    const rest = 'data: {"choices":[{"delta":{"content":"后"}}]}\n\ndata: [DONE]\n\n';
    const firstBytes = enc.encode(first);
    const restBytes = enc.encode(rest);
    const frame = (bytes) => {
        const out = new Uint8Array(4 + bytes.length);
        new DataView(out.buffer).setUint32(0, bytes.length);
        out.set(bytes, 4);
        return out;
    };
    const endFrame = new Uint8Array([0xff, 0xff, 0xff, 0xff]);
    const rawBody = new Uint8Array(frame(restBytes).length + endFrame.length);
    rawBody.set(frame(restBytes), 0);
    rawBody.set(endFrame, frame(restBytes).length);
    let firstSent = false;
    const upstream = new Response(new ReadableStream({
        pull(controller) {
            if (!firstSent) {
                firstSent = true;
                controller.enqueue(firstBytes);
            } else {
                controller.error(new Error('network down'));
            }
        },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const rawRequests = [];
    const originalFetchStub = async (url) => {
        const target = String(url);
        if (target.includes('/generation/raw')) {
            rawRequests.push(target);
            return new Response(rawBody, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
        }
        return upstream;
    };
    const ctx = {
        chatId: 'chat-raw', chat: [], name2: '角色',
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: originalFetchStub },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            const text = await response.text();
            assert.equal(text, first + rest, '原流 + 续读原始字节要拼成完整响应');
            assert.ok(rawRequests.length >= 1, '断流后应请求 /generation/raw');
            const offset = Number(new URL(rawRequests[0], 'http://localhost').searchParams.get('offset'));
            assert.equal(offset, firstBytes.length, '续读 offset 必须是已经交付给酒馆的字节数');
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：切回前台主动中止挂起的旧流，从已交付字节续上（不等读流报错）', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const enc = new TextEncoder();
    const first = 'data: {"choices":[{"delta":{"content":"前"}}]}\n\n';
    const rest = 'data: {"choices":[{"delta":{"content":"后"}}]}\n\ndata: [DONE]\n\n';
    const firstBytes = enc.encode(first);
    const restBytes = enc.encode(rest);
    const frame = (bytes) => {
        const out = new Uint8Array(4 + bytes.length);
        new DataView(out.buffer).setUint32(0, bytes.length);
        out.set(bytes, 4);
        return out;
    };
    const rawBody = new Uint8Array(frame(restBytes).length + 4);
    rawBody.set(frame(restBytes), 0);
    rawBody.set([0xff, 0xff, 0xff, 0xff], frame(restBytes).length);
    let firstSent = false;
    const originalFetchStub = async (url, init = {}) => {
        const target = String(url);
        if (target.includes('/generation/raw')) {
            return new Response(rawBody, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
        }
        return new Response(new ReadableStream({
            start(controller) {
                init.signal?.addEventListener?.('abort', () => {
                    try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* ignore */ }
                }, { once: true });
            },
            pull(controller) {
                if (!firstSent) {
                    firstSent = true;
                    controller.enqueue(firstBytes);
                    return undefined;
                }
                // 模拟切后台：旧连接既不结束也不报错，一直挂着
                return new Promise(() => {});
            },
            cancel() { /* ignore */ },
        }, { highWaterMark: 0 }), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
        });
    };
    const ctx = {
        chatId: 'chat-nudge', chat: [], name2: '角色',
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    const wrappedFetch = async (url, init = {}) => originalFetchStub(url, init);
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: wrappedFetch },
        AbortController: globalThis.AbortController,
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            const reader = response.body.getReader();
            const firstRead = await reader.read();
            assert.equal(new TextDecoder().decode(firstRead.value), first);
            // 这里旧流会一直挂着：切回前台时主动 nudge，应中止旧流并从 offset 续上
            nudgeResumeStreams();
            let text = '';
            const decoder = new TextDecoder();
            for (;;) {
                const { done, value } = await Promise.race([
                    reader.read(),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('nudge 后仍挂起')), 2000)),
                ]);
                if (done) break;
                text += decoder.decode(value, { stream: true });
            }
            assert.equal(text, rest, 'nudge 后应续上剩余字节');
        } finally {
            unmountFetchWrapper();
            genRuntime.unsaved = null;
        }
    });
});

test('后台生成恢复：群聊也带 x-tt-chat（generation/latest 索引不再缺群聊）', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const calls = [];
    const ctx = {
        chatId: '群聊 - 2026-12-17.jsonl', groupId: 'group-1', chat: [],
        getRequestHeaders: () => ({}), saveChat: async () => {},
    };
    const original = async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response('data: {"choices":[{"delta":{"content":"群聊回复"}}]}\n\n', {
            status: 200, headers: { 'content-type': 'text/event-stream' },
        });
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        location: { href: 'http://localhost/' },
        window: { fetch: original },
        fetch: async () => new Response('{}', { status: 200 }),
    }, async () => {
        noteGenerationStarted('normal', false);
        installFetchWrapper();
        try {
            const response = await window.fetch('/api/backends/chat-completions/generate', {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
            });
            const sent = calls.find((call) => call.url.includes('/gen-proxy'));
            assert.ok(sent);
            assert.equal(sent.init.headers['x-tt-chat'], encodeURIComponent(ctx.chatId));
            await response.text();
            await new Promise((resolve) => setTimeout(resolve, 10));
        } finally {
            unmountFetchWrapper();
        }
    });
});

test('后台生成恢复：按锚点用酒馆自己的 saveReply 写回普通回复并打捕获标记', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(Date.now() - 5000).toISOString() };
    const chat = [user];
    const ctx = {
        chatId: 'chat-1', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        saveReply: async (params) => {
            savedParams.push(params);
            chat.push({
                is_user: false, name: ctx.name2, mes: params.getMessage, extra: {},
                swipes: [params.getMessage], swipe_id: 0, swipe_info: [{}],
                send_date: new Date().toISOString(),
            });
        },
        saveChat: async () => { saved += 1; },
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    let saved = 0;
    const savedParams = [];
    const meta = buildRequestMeta(ctx, 'normal');
    const item = {
        id: 'cap-normal', status: 'ok', text: '新的回复正文', reasoning: '想一下',
        startedAt: Date.now() - 4000, finishedAt: Date.now(), meta,
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) return jsonReply({ ok: true, id: item.id, expiresAt: Date.now() + 30000 });
            if (u.includes('/generation/release')) return jsonReply({ ok: true });
            if (u.includes('/generation/ack')) return jsonReply({ ok: true });
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(chat.length, 2, '应在 user 后追加一条回复');
        assert.equal(chat[1].mes, '新的回复正文');
        assert.equal(chat[1].extra.stmdGenId, 'cap-normal', '要打捕获 id 标记，换设备也不重复补');
        assert.equal(savedParams.length, 1);
        assert.equal(savedParams[0].type, 'normal', '普通回复走酒馆 saveReply 的 normal 流程');
        assert.equal(savedParams[0].reasoning, '想一下');
        assert.ok(saved >= 1, '写回后要保存聊天');
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：重新生成/swipe/继续只放回原位，聊天变了就报冲突', () => {
    const user = { is_user: true, mes: '问', name: '我', send_date: '2026-12-30T09:00:00.000Z' };
    const oldReply = { is_user: false, mes: '旧回复', name: '角色', swipes: ['旧回复'], swipe_id: 0, extra: {} };
    const metaRegen = {
        type: 'regenerate', index: 1,
        prevFp: messageFingerprint(user), replacedFp: messageFingerprint(oldReply),
    };
    const regen = reconcileCapture({ meta: metaRegen }, { chat: [user, oldReply] });
    assert.equal(regen.action, 'apply');
    assert.equal(regen.mode, 'normal');
    assert.equal(regen.removeOld, true, '重新生成要先删掉被替换的旧回复');
    assert.equal(reconcileCapture({ meta: metaRegen }, { chat: [user, { ...oldReply, mes: '被我改过' }] }).action, 'conflict');

    const target = { is_user: false, mes: '原文', name: '角色', swipes: ['原文'], swipe_id: 0, extra: {} };
    const metaSwipe = { type: 'swipe', index: 0, targetFp: messageFingerprint(target), swipeCount: 1 };
    assert.equal(reconcileCapture({ meta: metaSwipe }, { chat: [target] }).mode, 'swipe');
    assert.equal(reconcileCapture({ meta: metaSwipe }, { chat: [{ ...target, swipes: ['原文', '另一个'] }] }).action, 'conflict');

    const metaContinue = { type: 'continue', index: 0, targetFp: messageFingerprint(target) };
    assert.equal(reconcileCapture({ meta: metaContinue }, { chat: [target] }).mode, 'continue');
    assert.equal(reconcileCapture({ meta: { ...metaContinue, targetFp: 'nope' } }, { chat: [target] }).action, 'conflict');

    const metaNormal = { type: 'normal', index: 1, prevFp: messageFingerprint(user) };
    assert.equal(reconcileCapture({ meta: metaNormal }, { chat: [user] }).mode, 'normal');
    assert.equal(reconcileCapture({ meta: metaNormal }, { chat: [user, { is_user: true, mes: '新问题' }] }).action, 'conflict');

    // 半截/占位自愈：页面没被杀但流断了，酒馆已经把占位或半截回复放进聊天
    const placeholder = { is_user: false, mes: '...', name: '角色', swipes: ['...'], swipe_id: 0, extra: {} };
    const normalPartial = reconcileCapture(
        { text: '完整的新回复正文', meta: metaNormal },
        { chat: [user, placeholder] },
    );
    assert.equal(normalPartial.action, 'apply');
    assert.equal(normalPartial.removeOld, true, '占位回复应被替换');
    const half = { is_user: false, mes: '完整的新', name: '角色', swipes: ['完整的新'], swipe_id: 0, extra: {} };
    assert.equal(reconcileCapture({ text: '完整的新回复正文', meta: metaNormal }, { chat: [user, half] }).removeOld, true, '半截前缀应被替换');
    assert.equal(reconcileCapture(
        { text: '完整的新回复正文', meta: metaNormal },
        { chat: [user, { ...half, mes: '被用户改过的半截' }] },
    ).action, 'conflict', '被改过的半截不能静默覆盖');

    const swipesHash = (arr) => { let h = 2166136261 >>> 0; const s = JSON.stringify(arr.map((x) => String(x ?? ''))); for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); };
    const partialSwipe = {
        is_user: false, mes: '半截滑动', name: '角色',
        swipes: ['原文', '半截滑动'], swipe_id: 1, extra: {},
    };
    const swipeMeta = {
        type: 'swipe', index: 0, targetFp: 'old-target-fp', swipeCount: 1,
        swipesHash: swipesHash(['原文']),
    };
    const swipePartial = reconcileCapture(
        { text: '半截滑动后面的完整内容', meta: swipeMeta },
        { chat: [partialSwipe] },
    );
    assert.equal(swipePartial.action, 'apply');
    assert.equal(swipePartial.replacePartial, true, '已保存的半截 swipe 应原地替换而不是再加一条');
    assert.equal(swipePartial.swipeCount, 1);

    const continueMeta = {
        type: 'continue', index: 0, targetFp: 'old-target-fp',
        continueBaseLen: 2, continueBaseFp: (() => { let h = 2166136261 >>> 0; for (const ch of '原文') { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); })(),
    };
    const continuePartial = { is_user: false, mes: '原文半截续写', name: '角色', swipes: ['原文半截续写'], swipe_id: 0, extra: {} };
    const cont = reconcileCapture({ text: '半截续写完成', meta: continueMeta }, { chat: [continuePartial] });
    assert.equal(cont.action, 'apply');
    assert.equal(cont.baseLen, 2, 'continue 要按原文长度剥离半截，再重写完整版');
    assert.equal(reconcileCapture(
        { text: '半截续写完成', meta: continueMeta },
        { chat: [{ ...continuePartial, mes: '原文不是这个' }] },
    ).action, 'conflict');
});

test('后台生成恢复：内容相同但属于旧回复或另一次捕获时，不算已经写进聊天', () => {
    const user = { is_user: true, mes: '问', name: '我', send_date: '2026-12-30T09:00:00.000Z' };
    const oldReply = {
        is_user: false, mes: '同样的回复', name: '角色', send_date: '2026-12-30T09:00:05.000Z',
        swipes: ['同样的回复'], swipe_id: 0, extra: { stmdGenId: 'old-id' },
    };
    const metaRegen = { type: 'regenerate', replacedFp: messageFingerprint(oldReply) };
    const item = { id: 'new-id', text: '同样的回复', meta: metaRegen };
    assert.equal(chatHasCapture([user, oldReply], item), false, '旧回复带着另一次捕获的 id，不能因为文字一样就当成本次已写回');

    const legacyOld = { ...oldReply, extra: {} };
    assert.equal(
        chatHasCapture([user, legacyOld], { ...item, meta: { type: 'regenerate', replacedFp: messageFingerprint(legacyOld) } }),
        false,
        '旧版本生成的旧回复没有 id，但指纹正是这次要替换的旧回复，也不能当成本次已写回',
    );
    assert.equal(
        chatHasCapture([user, { ...legacyOld, extra: { stmdGenId: 'new-id' } }], item),
        true,
        '新回复带本次捕获 id 时才算已写进聊天',
    );
    const normalItem = { id: 'new-id', text: '同样的回复', meta: { type: 'normal' } };
    assert.equal(
        chatHasCapture([{ is_user: false, mes: '同样的回复', extra: {} }], normalItem),
        true,
        '旧版本写回、没有 id 也没有旧回复锚点的消息，保留内容兜底',
    );
    const partialWithId = {
        is_user: false, mes: '新的', name: '角色', send_date: '2026-12-30T09:00:06.000Z',
        swipes: ['新的'], swipe_id: 0, swipe_info: [{ extra: { stmdGenId: 'new-id' } }], extra: { stmdGenId: 'new-id' },
    };
    assert.equal(
        chatHasCapture([user, partialWithId], { id: 'new-id', text: '新的完整回复正文', meta: { type: 'regenerate' } }),
        false,
        '带本次 id 的半截回复也不能算已经写完，要恢复成完整版',
    );
});

test('后台生成恢复：带完成标记（stmdGenFinal / stmdBackend / stmdBackendFormatted）的消息即使正文是原文前缀也算完整', () => {
    const user = { is_user: true, mes: '问', name: '我', send_date: '2026-12-30T09:00:00.000Z' };
    // 格式化后正文变短，恰好是捕获原文的严格前缀：以前会被误判成半截，带完成标记后按完整处理。
    for (const mark of [{ stmdGenFinal: true }, { stmdBackend: true }, { stmdBackendFormatted: true }]) {
        const message = {
            is_user: false, mes: '格式化后', name: '角色', send_date: '2026-12-30T09:00:05.000Z',
            swipes: ['格式化后'], swipe_id: 0,
            swipe_info: [{ extra: { stmdGenId: 'cap-short', ...mark } }],
            extra: { stmdGenId: 'cap-short', ...mark },
        };
        assert.equal(
            chatHasCapture([user, message], { id: 'cap-short', text: '格式化后的完整原始回复', meta: { type: 'normal' } }),
            true,
            `${Object.keys(mark)[0]} 应按完整处理，不能回退成半截`,
        );
    }
    // 完成标记必须带本次 id：别的捕获的标记不能算到这条头上。
    const otherMarked = {
        is_user: false, mes: '格式化后', name: '角色', send_date: '2026-12-30T09:00:05.000Z',
        swipes: ['格式化后'], swipe_id: 0,
        swipe_info: [{ extra: { stmdGenId: 'other-id', stmdGenFinal: true } }],
        extra: { stmdGenId: 'other-id', stmdGenFinal: true },
    };
    assert.equal(
        chatHasCapture([user, otherMarked], { id: 'cap-short', text: '格式化后的完整原始回复', meta: { type: 'normal' } }),
        false,
        '别的捕获的完成标记不能算成这条已写完',
    );
    // 只有 swipe_info 当前槽带标记、message.extra 只有 id 时同样按完整处理。
    const swipeOnlyMark = {
        is_user: false, mes: '格式化后', name: '角色', send_date: '2026-12-30T09:00:05.000Z',
        swipes: ['格式化后'], swipe_id: 0,
        swipe_info: [{ extra: { stmdGenId: 'cap-short', stmdGenFinal: true } }],
        extra: { stmdGenId: 'cap-short' },
    };
    assert.equal(
        chatHasCapture([user, swipeOnlyMark], { id: 'cap-short', text: '格式化后的完整原始回复', meta: { type: 'normal' } }),
        true,
        '当前滑动槽带完成标记也要认',
    );
});

test('后台生成恢复：出错/停止但已有正文或思维链时，写回而不是 ack 删除', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(Date.now() - 5000).toISOString() };
    const chat = [user];
    const savedParams = [];
    const acked = [];
    const ctx = {
        chatId: 'chat-stopped', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        saveReply: async (params) => {
            savedParams.push(params);
            chat.push({
                is_user: false, name: ctx.name2, mes: params.getMessage, extra: {},
                swipes: [params.getMessage], swipe_id: 0, swipe_info: [{}],
                send_date: new Date().toISOString(),
            });
        },
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const meta = buildRequestMeta(ctx, 'normal');
    const item = {
        id: 'cap-stopped', status: 'stopped', text: '停止前的半截正文', reasoning: '想到一半',
        startedAt: Date.now() - 4000, finishedAt: Date.now(), meta,
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: {
            getElementById: () => null, querySelector: () => null, body: { dataset: {} },
        },
        setTimeout: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) return jsonReply({ ok: true, id: item.id, expiresAt: Date.now() + 30000 });
            if (u.includes('/generation/release')) return jsonReply({ ok: true });
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(savedParams.length, 1, '有正文就应写回');
        assert.equal(chat[1].mes, '停止前的半截正文');
        assert.equal(chat[1].extra.stmdGenId, 'cap-stopped');
        assert.equal(acked.length, 0, '有内容时绝不能 ack 删除');
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：本地锚点对不上且未更新时，后端已写入仍从文件重载并 ack', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(Date.now() - 8000).toISOString() };
    const oldReply = { is_user: false, mes: '旧回复', name: '角色', send_date: new Date(Date.now() - 6000).toISOString(), swipes: ['旧回复'], swipe_id: 0, swipe_info: [{}], extra: {} };
    const newReply = { is_user: false, mes: '后端写入的完整回复', name: '角色', send_date: new Date().toISOString(), swipes: ['后端写入的完整回复'], swipe_id: 0, swipe_info: [{}], extra: { stmdGenId: 'cap-backend' } };
    // 本地旧回复被改过（锚点对不上），不是「重新生成时旧回复已被 pop」的中间态
    const chat = [user, { ...oldReply, mes: '被我改过', swipes: ['被我改过'] }];
    const savedParams = [];
    const acked = [];
    let reloads = 0;
    let stopped = 0;
    let claims = 0;
    const document = {
        getElementById: () => null,
        querySelector: () => null,
        body: { dataset: { generating: 'true' } },
    };
    const ctx = {
        chatId: 'chat-backend', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        stopGeneration: () => { stopped += 1; },
        activateSendButtons: () => { delete document.body.dataset.generating; },
        reloadCurrentChat: async () => {
            reloads += 1;
            chat.splice(0, chat.length, user, newReply);
            delete document.body.dataset.generating;
        },
        saveReply: async (params) => { savedParams.push(params); },
        saveChat: async () => {},
    };
    const meta = {
        type: 'regenerate', index: 1,
        prevFp: messageFingerprint(user), replacedFp: messageFingerprint(oldReply),
    };
    const item = {
        id: 'cap-backend', status: 'ok', text: newReply.mes, reasoning: '后端思维链',
        startedAt: Date.now() - 5000, finishedAt: Date.now(), meta, backendCommitted: true,
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claims += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(reloads, 1, '应从聊天文件重载一次');
        assert.equal(stopped, 1, '本地还卡在生成中时应先停掉');
        assert.equal(claims, 0, '后端已经写入，前端不应再认领写回');
        assert.equal(savedParams.length, 0, '不应再 saveReply');
        assert.equal(chat[1].mes, '后端写入的完整回复');
        assert.equal(acked.length, 1, '重载确认后要 ack 删除捕获');
        assert.match(String(acked[0]), /backend-committed/);
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：重新生成把旧回复从内存删掉后，后端已写入要增量补回而不是整页重载', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(Date.now() - 8000).toISOString() };
    const oldReply = { is_user: false, mes: '旧回复', name: '角色', send_date: new Date(Date.now() - 6000).toISOString(), swipes: ['旧回复'], swipe_id: 0, swipe_info: [{}], extra: {} };
    // 模拟 ST 重新生成时先把旧回复从 ctx.chat 里 pop 掉、随后流失败/切后台的状态。
    const chat = [user];
    const savedParams = [];
    const acked = [];
    let reloads = 0;
    let claimed = 0;
    const document = {
        getElementById: () => null,
        querySelector: () => null,
        body: { dataset: {} },
    };
    const ctx = {
        chatId: 'chat-missing', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => getMessage,
        reloadCurrentChat: async () => { reloads += 1; },
        saveReply: async (params) => {
            savedParams.push(params);
            chat.push({
                is_user: false, name: ctx.name2, mes: params.getMessage, extra: {},
                swipes: [params.getMessage], swipe_id: 0, swipe_info: [{}],
                send_date: new Date().toISOString(),
            });
            return { type: 'normal', getMessage: params.getMessage };
        },
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const meta = {
        type: 'regenerate', index: 1,
        prevFp: messageFingerprint(user), replacedFp: messageFingerprint(oldReply),
    };
    const item = {
        id: 'cap-missing', status: 'ok', text: '后端写入的完整回复', reasoning: '后端思维链',
        startedAt: Date.now() - 5000, finishedAt: Date.now(), meta, backendCommitted: true,
        committedIntegrity: 'new-integrity',
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document,
        setTimeout: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(reloads, 0, '不应整页 reload，只增量补回这一条');
        assert.equal(claimed, 1);
        assert.equal(savedParams.length, 1, '用酒馆自己的 saveReply 增量补回');
        assert.equal(savedParams[0].type, 'normal');
        assert.equal(chat.length, 2);
        assert.equal(chat[1].mes, '后端写入的完整回复');
        assert.equal(chat[1].extra.stmdGenId, 'cap-missing');
        assert.equal(ctx.chatMetadata.integrity, 'new-integrity', '保存前要把 integrity 对齐后端写入后的值');
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：后端写入的原文要由前端补跑 cleanUpMessage/正则后再保存', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(Date.now() - 8000).toISOString() };
    const rawBackend = {
        is_user: false, mes: '原始回复', name: '角色', send_date: new Date().toISOString(),
        swipes: ['原始回复'], swipe_id: 0, swipe_info: [{ extra: {} }],
        extra: { stmdGenId: 'cap-format', stmdBackend: true },
    };
    const chat = [user, rawBackend];
    let saved = 0;
    const acked = [];
    let cleaned = '';
    const ctx = {
        chatId: 'chat-format', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        cleanUpMessage: ({ getMessage }) => { cleaned = getMessage; return `【格式化】${getMessage}`; },
        updateMessageBlock: () => {},
        saveChat: async () => { saved += 1; genRuntime.unsaved = null; },
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const item = {
        id: 'cap-format', status: 'ok', text: '原始回复', reasoning: '原始思维链',
        startedAt: Date.now() - 5000, finishedAt: Date.now(),
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
        backendCommitted: true,
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(cleaned, '原始回复', '前端补跑的是模型原始正文，不是再调用模型');
        assert.equal(chat[1].mes, '【格式化】原始回复');
        assert.equal(chat[1].swipes[0], '【格式化】原始回复');
        assert.equal(chat[1].extra.stmdBackendFormatted, true);
        assert.ok(saved >= 1, '格式化后要通过酒馆保存');
        assert.equal(acked.length, 1);
        assert.match(String(acked[0]), /backend-formatted/);
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：后端已提交但本地同 id 只是半截 → 不 ack，增量替换成完整版并打 stmdGenFinal', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now = Date.now();
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(now - 8000).toISOString() };
    const partial = {
        is_user: false, mes: '完整的', name: '角色', send_date: new Date(now - 4000).toISOString(),
        swipes: ['完整的'], swipe_id: 0, swipe_info: [{ extra: { stmdGenId: 'cap-partial' } }],
        extra: { stmdGenId: 'cap-partial' },
    };
    const chat = [user, partial];
    const savedParams = [];
    const acked = [];
    let claimed = 0;
    let savedChat = 0;
    const ctx = {
        chatId: 'chat-partial', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => `【格式化】${getMessage}`,
        deleteLastMessage: async () => { chat.pop(); },
        saveReply: async (params) => {
            savedParams.push(params);
            chat.push({
                is_user: false, name: ctx.name2, mes: params.getMessage, extra: {},
                swipes: [params.getMessage], swipe_id: 0, swipe_info: [{}],
                send_date: new Date().toISOString(),
            });
        },
        saveChat: async () => { savedChat += 1; },
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const item = {
        id: 'cap-partial', status: 'ok', text: '完整的后端回复正文', reasoning: '想一下',
        startedAt: now - 5000, finishedAt: now, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(claimed, 1, '本地只有半截时要接管：先认领');
        assert.equal(savedParams.length, 1, '用酒馆自己的 saveReply 替换半截');
        assert.equal(savedParams[0].type, 'normal');
        assert.equal(chat.length, 2, '半截要被替换掉，不能多出一条');
        assert.equal(chat[1].mes, '【格式化】完整的后端回复正文');
        assert.equal(chat[1].extra.stmdGenId, 'cap-partial');
        assert.equal(chat[1].extra.stmdGenFinal, true, '前端写回完整回复要打完成标记');
        assert.equal(chat[1].swipe_info[0].extra.stmdGenFinal, true);
        assert.equal(ctx.chatMetadata.integrity, 'new-integrity', '真正接管（增量写回）前才对齐 integrity');
        assert.equal(acked.length, 0, '本地只有半截时不能 ack 删除捕获');
        assert.ok(savedChat >= 1, '写回后要保存聊天');
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：后端已提交的增量写回遇到酒馆仍在生成 → 先等待，不写回、不 ack、不打断当前生成', async () => {
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'cap-busy', chatId: 'chat-busy', startedAt: Date.now() - 4000 }),
    });
    const now = Date.now();
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(now - 8000).toISOString() };
    const partial = {
        is_user: false, mes: '流式半截', name: '角色', send_date: new Date(now - 2000).toISOString(),
        swipes: ['流式半截'], swipe_id: 0, swipe_info: [{ extra: { stmdGenId: 'cap-busy' } }],
        extra: { stmdGenId: 'cap-busy' },
    };
    const chat = [user, partial];
    const savedParams = [];
    const acked = [];
    let stopped = 0;
    let claimed = 0;
    const ctx = {
        chatId: 'chat-busy', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => getMessage,
        saveReply: async (params) => { savedParams.push(params); },
        saveChat: async () => {},
        stopGeneration: () => { stopped += 1; },
    };
    const item = {
        id: 'cap-busy', status: 'ok', text: '流式半截后面的完整正文', reasoning: '',
        startedAt: now - 5000, finishedAt: now, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: { generating: 'true' } } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(stopped, 0, '酒馆还在流式写同一消息时不能停当前生成');
        assert.equal(claimed, 0, '生成中不能抢写同一条消息');
        assert.equal(savedParams.length, 0, '生成中不能执行增量 finalize');
        assert.equal(acked.length, 0, '不能 ack 删除捕获');
        assert.equal(chat.length, 2);
        assert.equal(chat[1].mes, '流式半截', '本地半截先保持原样，等生成收尾');
        assert.equal(ctx.chatMetadata.integrity, 'old-integrity', '还没接管时不能对齐 integrity');
        assert.ok(storage.getItem('stmd.gen.pending'), 'pending 要保留');
    });
});

test('后台生成恢复：旧 backendCommitted 捕获不能停掉当前新生成（pending 是另一条捕获）', async () => {
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'new-capture', chatId: 'chat-newgen', startedAt: Date.now() - 1000 }),
    });
    const now = Date.now();
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(now - 9000).toISOString() };
    const oldReply = { is_user: false, mes: '旧回复', name: '角色', send_date: new Date(now - 7000).toISOString(), swipes: ['旧回复'], swipe_id: 0, swipe_info: [{ extra: {} }], extra: {} };
    const chat = [user, { ...oldReply, mes: '被我改过', swipes: ['被我改过'] }];
    const acked = [];
    let stopped = 0;
    let reloads = 0;
    let claimed = 0;
    const ctx = {
        chatId: 'chat-newgen', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        stopGeneration: () => { stopped += 1; },
        activateSendButtons: () => {},
        reloadCurrentChat: async () => { reloads += 1; },
        saveReply: async () => {},
        saveChat: async () => {},
    };
    const item = {
        id: 'old-committed', status: 'ok', text: '新的后端回复', reasoning: '',
        startedAt: now - 6000, finishedAt: now - 2000, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'regenerate', index: 1, prevFp: messageFingerprint(user), replacedFp: messageFingerprint(oldReply) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: { generating: 'true' } } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(stopped, 0, 'pending 是另一条捕获时绝不能停当前新生成');
        assert.equal(reloads, 0, '生成中不能整页重载（会冲掉正在生成的内容）');
        assert.equal(claimed, 0, '不能抢写');
        assert.equal(acked.length, 0, '不能 ack 删除旧捕获');
        assert.equal(ctx.chatMetadata.integrity, 'old-integrity', '还没接管时不能对齐 integrity');
        assert.equal(chat[1].mes, '被我改过', '本地聊天不能被旧捕获动到');
    });
});

test('后台生成恢复：本地已有完整格式化消息（正文比原文短）→ 只 ack，不回退、不对齐 integrity', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now = Date.now();
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(now - 8000).toISOString() };
    const formatted = {
        is_user: false, mes: '格式化后的', name: '角色', send_date: new Date(now - 3000).toISOString(),
        swipes: ['格式化后的'], swipe_id: 0,
        swipe_info: [{ extra: { stmdGenId: 'cap-formatted', stmdBackend: true, stmdBackendFormatted: true } }],
        extra: { stmdGenId: 'cap-formatted', stmdBackend: true, stmdBackendFormatted: true },
    };
    const chat = [user, formatted];
    const acked = [];
    let claimed = 0;
    let savedReply = 0;
    let cleaned = 0;
    const ctx = {
        chatId: 'chat-formatted', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => { cleaned += 1; return getMessage; },
        saveReply: async () => { savedReply += 1; },
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const item = {
        id: 'cap-formatted', status: 'ok', text: '格式化后的完整原始回复', reasoning: '',
        startedAt: now - 5000, finishedAt: now, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(claimed, 0, '完整消息不需要再认领写回');
        assert.equal(savedReply, 0, '不能重写/覆盖已格式化的消息');
        assert.equal(cleaned, 0, '不能重复补跑格式化');
        assert.equal(chat.length, 2);
        assert.equal(chat[1].mes, '格式化后的', '完整格式化消息不能被回退成原文/半截');
        assert.equal(chat[1].extra.stmdBackendFormatted, true);
        assert.equal(acked.length, 1);
        assert.match(String(acked[0]), /backend-committed/);
        assert.equal(ctx.chatMetadata.integrity, 'old-integrity', '只是 ack，不是接管，不能无条件对齐 integrity');
    });
});

test('后台生成恢复：本地带 stmdGenFinal 的完整消息即使正文是原文前缀也不回退', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now = Date.now();
    const user = { is_user: true, mes: '问题', name: '我', send_date: new Date(now - 8000).toISOString() };
    const finished = {
        is_user: false, mes: '格式化后的', name: '角色', send_date: new Date(now - 3000).toISOString(),
        swipes: ['格式化后的'], swipe_id: 0,
        swipe_info: [{ extra: { stmdGenId: 'cap-final', stmdGenFinal: true } }],
        extra: { stmdGenId: 'cap-final', stmdGenFinal: true },
    };
    const chat = [user, finished];
    const acked = [];
    let claimed = 0;
    let savedReply = 0;
    const ctx = {
        chatId: 'chat-final-local', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => getMessage,
        saveReply: async () => { savedReply += 1; },
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    const item = {
        id: 'cap-final', status: 'ok', text: '格式化后的完整原始回复', reasoning: '',
        startedAt: now - 5000, finishedAt: now, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(claimed, 0);
        assert.equal(savedReply, 0, '带 stmdGenFinal 的完整消息不能再写一遍');
        assert.equal(chat[1].mes, '格式化后的', '正文是原文前缀也不能被回退');
        assert.equal(acked.length, 1);
        assert.match(String(acked[0]), /backend-committed/);
        assert.equal(ctx.chatMetadata.integrity, 'old-integrity', '只 ack 不接管，不对齐 integrity');
    });
});

test('后台生成恢复：本地比后端新时不对齐 integrity/不 ack；冲突不阻塞后续捕获', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now = Date.now();
    const user1 = { is_user: true, mes: '第一问', name: '我', send_date: new Date(now - 9000).toISOString() };
    const reply1 = { is_user: false, mes: '被改过的旧回复', name: '角色', send_date: new Date(now - 7000).toISOString(), swipes: ['被改过的旧回复'], swipe_id: 0, swipe_info: [{ extra: {} }], extra: {} };
    const user2 = { is_user: true, mes: '第二问', name: '我', send_date: new Date(now - 3000).toISOString() };
    const chat = [user1, reply1, user2];
    const conflictItem = {
        id: 'cap-conflict', status: 'ok', text: '后端写好的回复', reasoning: '',
        startedAt: now - 6000, finishedAt: now - 2000, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user1) },
    };
    const secondItem = {
        id: 'cap-second', status: 'ok', text: '第二条回复', reasoning: '',
        startedAt: now - 1500, finishedAt: now - 500,
        meta: { type: 'normal', index: 3, prevFp: messageFingerprint(user2) },
    };
    const savedParams = [];
    const acked = [];
    let claimed = 0;
    const ctx = {
        chatId: 'chat-conflict', chat, name2: '角色', characterId: 0, characters: [{ avatar: 'a.png', name: '角色' }],
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        cleanUpMessage: ({ getMessage }) => getMessage,
        saveReply: async (params) => {
            savedParams.push(params);
            chat.push({
                is_user: false, name: ctx.name2, mes: params.getMessage, extra: {},
                swipes: [params.getMessage], swipe_id: 0, swipe_info: [{}],
                send_date: new Date().toISOString(),
            });
        },
        saveChat: async () => {},
        stopGeneration: () => { throw new Error('不应打断'); },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url, init) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [conflictItem, secondItem] });
            if (u.includes('/generation/claim')) { claimed += 1; return jsonReply({ ok: true }); }
            if (u.includes('/generation/ack')) { acked.push(init?.body); return jsonReply({ ok: true }); }
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        assert.equal(claimed, 1, '冲突的捕获不应认领写回；后面那条照常处理');
        assert.equal(savedParams.length, 1, '冲突不能阻塞后面的捕获');
        assert.equal(savedParams[0].getMessage, '第二条回复');
        assert.equal(chat.length, 4);
        assert.equal(chat[3].extra.stmdGenId, 'cap-second');
        assert.equal(chat[3].extra.stmdGenFinal, true);
        assert.equal(chat[3].swipe_info[0].extra.stmdGenFinal, true);
        assert.equal(ctx.chatMetadata.integrity, 'old-integrity', '本地比后端新且未接管时不能无条件对齐 integrity');
        assert.equal(acked.length, 0, '冲突那条不能被 ack 删除');
        genRuntime.unsaved = null;
    });
});

test('后台生成恢复：冲突提示消失后到点自动再提示，未到时间不刷屏', async () => {
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now = Date.now();
    const user1 = { is_user: true, mes: '第一问', name: '我', send_date: new Date(now - 9000).toISOString() };
    const reply1 = { is_user: false, mes: '被改过的旧回复', name: '角色', send_date: new Date(now - 7000).toISOString(), swipes: ['被改过的旧回复'], swipe_id: 0, swipe_info: [{ extra: {} }], extra: {} };
    const user2 = { is_user: true, mes: '第二问', name: '我', send_date: new Date(now - 3000).toISOString() };
    const chat = [user1, reply1, user2];
    const conflictItem = {
        id: 'cap-reask', status: 'ok', text: '后端写好的回复', reasoning: '',
        startedAt: now - 6000, finishedAt: now - 2000, backendCommitted: true,
        committedIntegrity: 'new-integrity',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user1) },
    };
    const ctx = {
        chatId: 'chat-reask', chat, name2: '角色',
        getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old-integrity' },
        saveChat: async () => {},
    };
    const toasts = [];
    const timers = [];
    const fakeDocument = {
        getElementById: () => null,
        querySelector: () => null,
        createElement: () => ({
            style: {},
            children: [],
            appendChild(child) { this.children.push(child); },
            addEventListener() {},
            remove() {},
        }),
        body: { dataset: {}, appendChild(box) { toasts.push(box); } },
        visibilityState: 'visible',
    };
    const realNow = Date.now;
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: fakeDocument,
        setTimeout: (fn, ms) => { timers.push(Number(ms) || 0); return timers.length; },
        clearTimeout: () => {},
        setInterval: () => 0,
        fetch: async (url) => {
            if (String(url).includes('/generation/sync')) return jsonReply({ ok: true, items: [conflictItem] });
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        try {
            await ResumeGen.recover();
            assert.equal(toasts.length, 1, '首次遇到冲突要弹一次处理入口');
            assert.ok(timers.includes(120000), '冲突要有 120 秒后再提示/复查的定时');
            await ResumeGen.recover();
            assert.equal(toasts.length, 1, '120 秒内重复 recover 不能反复刷提示');
            Date.now = () => realNow() + 130000;
            await ResumeGen.recover();
            assert.equal(toasts.length, 2, '提示自动消失后到点要重新给处理入口');
        } finally {
            Date.now = realNow;
        }
    });
});

test('后台生成恢复：watchdog 遇到 generation/get 404（捕获已不存在）立即强制收尾并清 pending', async () => {
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'gone-cap', chatId: 'chat-watch', startedAt: Date.now() - 11000 }),
    });
    const chat = [{ is_user: true, mes: '问题', send_date: new Date(Date.now() - 30000).toISOString() }];
    let stopped = 0;
    let activated = 0;
    const calls = [];
    const ctx = {
        chatId: 'chat-watch', chat, name2: '',
        getRequestHeaders: () => ({}),
        stopGeneration: () => { stopped += 1; },
        activateSendButtons: () => { activated += 1; },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: {
            getElementById: () => null, querySelector: () => null,
            body: { dataset: { generating: 'true' } }, visibilityState: 'visible',
        },
        fetch: async (url) => {
            const u = String(url);
            calls.push(u);
            if (u.includes('/generation/get')) return jsonReply({ ok: false, reason: 'not-found' }, 404);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [] });
            return jsonReply({});
        },
    }, async () => {
        await ResumeGen.watchdog();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(calls.some((u) => u.includes('/generation/get')), true, '看门狗要查服务端状态');
        assert.equal(stopped, 1, '捕获已不存在时要强制收尾，不能永远停在生成中');
        assert.equal(activated, 1, '要把发送按钮恢复出来');
        assert.equal(storage.getItem('stmd.gen.pending'), null, 'pending 要清掉，避免反复查一条不存在的捕获');
    });
});

console.log('GenState.js');

test('GenState：pendingForChat 只接受当前聊天、且不早于最后一条 user 消息', () => {
    const now = Date.now();
    const pending = { id: 'p1', chatId: 'c1', startedAt: now };
    const olderUser = [{ is_user: true, mes: '旧问题', send_date: new Date(now - 1000).toISOString() }];
    assert.equal(pendingForChat(pending, 'c1', olderUser)?.id, 'p1');
    assert.equal(pendingForChat(pending, 'c2', olderUser), null, '别的聊天不能用');
    assert.equal(pendingForChat({ id: 'p2', startedAt: now }, 'c1', olderUser), null, '旧格式没有 chatId 不能用');
    const newerUser = [{ is_user: true, mes: '新问题', send_date: new Date(now + 1000).toISOString() }];
    assert.equal(pendingForChat(pending, 'c1', newerUser), null, '早于新 user 消息的旧 pending 不能用');
    const placeholder = [{ is_user: false, mes: '...' }];
    assert.equal(pendingForChat(pending, 'c1', placeholder)?.id, 'p1', '最后一条是 assistant 占位不受时间限制');
});

test('GenState：normal 生成开始清旧 pending 并重置计数；quiet 只改类型、不碰 pending', async () => {
    const storage = fakeStorage();
    await withGlobals({ localStorage: storage }, () => {
        writePending({ id: 'old', chatId: 'c1', startedAt: 1 });
        genRuntime.stuck = 2;
        genRuntime.retry = 5;
        noteGenerationStarted('normal', false);
        assert.equal(readPending(), null, '新生成开始要作废旧 pending');
        assert.equal(genRuntime.stuck, 0);
        assert.equal(genRuntime.retry, 0);
        assert.equal(genRuntime.generationType, 'normal');

        writePending({ id: 'keep', chatId: 'c1', startedAt: 1 });
        genRuntime.stuck = 2;
        genRuntime.retry = 5;
        noteGenerationStarted('quiet', false);
        assert.equal(genRuntime.generationType, 'quiet');
        assert.equal(readPending()?.id, 'keep', 'quiet 不能清主生成的 pending');
        assert.equal(genRuntime.stuck, 2, 'quiet 也不能重置看门狗计数');
        assert.equal(genRuntime.retry, 5);

        noteGenerationEnded();
        assert.equal(genRuntime.generationType, '', 'GENERATION_ENDED 要清类型，quiet 不能残留');
    });
});

test('GenState：consumePending 只清 id 对得上的那条', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        writePending({ id: 'a', chatId: 'c1', startedAt: 1 });
        consumePending('b');
        assert.equal(readPending()?.id, 'a', '慢半拍的旧收尾不能清掉新的 pending');
        consumePending('a');
        assert.equal(readPending(), null);
    });
});

console.log('ResumeDiag.js');

test('诊断日志：本地环最多 120 条、保留 7 天，写入前按白名单过滤（text/chatId/token 等不落盘）', async () => {
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
    const storage = fakeStorage();
    await withGlobals({ localStorage: storage }, () => {
        for (let i = 0; i < 130; i += 1) recordDiagnostic('tick', { index: i, phase: 'test' });
        let list = readStoredEvents();
        assert.equal(list.length, 120, '本地环最多 120 条');
        assert.equal(list[0].index, 10, '超出时丢最旧的，保留最近 120 条');
        assert.equal(list[list.length - 1].index, 129);

        recordDiagnostic('leak-test', {
            id: 'g-1', type: 'normal', reason: 'x'.repeat(200), userAgent: 'u'.repeat(500),
            text: 'SECRET_BODY', mes: 'SECRET_MES', content: 'SECRET_CONTENT', prompt: 'SECRET_PROMPT',
            chat: 'SECRET_CHAT', chatId: 'SECRET_CHAT_ID', name: 'SECRET_NAME', title: 'SECRET_TITLE',
            headers: { authorization: 'Bearer SECRET_TOKEN' }, token: 'SECRET_TOKEN', apiKey: 'SECRET_KEY',
            index: 1, attempt: 2, httpStatus: 504, elapsedMs: 12.5, ok: false, safeRetry: true,
            weirdNumber: 9, weirdBoolean: true,
        });
        const raw = storage.getItem(DIAG_STORAGE_KEY) || '';
        for (const secret of [
            'SECRET_BODY', 'SECRET_MES', 'SECRET_CONTENT', 'SECRET_PROMPT', 'SECRET_CHAT',
            'SECRET_NAME', 'SECRET_TITLE', 'SECRET_TOKEN', 'SECRET_KEY', 'Bearer SECRET_TOKEN',
            'weirdNumber', 'weirdBoolean',
        ]) {
            assert.equal(raw.includes(secret), false, `敏感/未知字段不能落盘：${secret}`);
        }
        list = readStoredEvents();
        const last = list[list.length - 1];
        assert.equal(last.kind, 'leak-test');
        assert.equal(last.source, 'client');
        assert.equal(last.id, 'g-1');
        assert.equal(last.reason.length, 80, '字符串按白名单上限截断');
        assert.equal(last.userAgent.length, 320);
        assert.equal(last.index, 1);
        assert.equal(last.httpStatus, 504);
        assert.equal(last.safeRetry, true);
        assert.equal(last.ok, false);
        assert.equal(last.chatId, undefined);
        assert.equal(last.headers, undefined);
        assert.ok(Date.parse(last.at) > 0, 'at 要是合法 ISO 时间');
        // 非法事件直接丢弃
        assert.equal(sanitizeEvent({ kind: 'x', at: 'not-a-time' }), null);
        assert.equal(sanitizeEvent({ at: new Date().toISOString() }), null);
        assert.equal(sanitizeEvent({ kind: 'x', at: new Date().toISOString(), source: 'server' }, { source: 'server' }).source, 'server');
    });
    // 7 天前的旧事件读取时丢弃；从存储读回也再过一次白名单
    const oldStorage = fakeStorage({
        [DIAG_STORAGE_KEY]: JSON.stringify([
            { at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), source: 'client', kind: 'old' },
            { at: new Date(Date.now() - 1000).toISOString(), source: 'client', kind: 'fresh', text: 'SECRET' },
        ]),
    });
    await withGlobals({ localStorage: oldStorage }, () => {
        const list = readStoredEvents();
        assert.equal(list.length, 1, '超过 7 天的旧事件要丢掉');
        assert.equal(list[0].kind, 'fresh');
        assert.equal(list[0].text, undefined, '从存储读回也再过一次白名单');
    });
});

test('诊断日志：批量上报按 30 条/批、带酒馆请求头，404/网络错误静默且本地环仍在', async () => {
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(true);
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const posts = [];
    const ctx = {
        chatId: 'chat-diag',
        getRequestHeaders: () => ({ 'x-csrf-token': 'csrf-123', 'content-type': 'application/json' }),
        getCurrentLocale: () => 'zh-cn',
    };
    let fail = false;
    try {
        await withGlobals({
            localStorage: storage,
            SillyTavern: { getContext: () => ctx },
            fetch: async (url, init) => {
                posts.push({ url: String(url), init, body: init?.body ? JSON.parse(init.body) : null });
                if (fail) return new Response('{}', { status: 404 });
                return new Response(JSON.stringify({ ok: true, accepted: 1 }), {
                    status: 200, headers: { 'content-type': 'application/json' },
                });
            },
        }, async () => {
            for (let i = 0; i < 35; i += 1) recordDiagnostic('batch', { index: i, phase: 'test' });
            const result = await flushDiagnostics();
            assert.equal(result.ok, true, '上报成功');
            assert.equal(result.sent, 35);
            assert.equal(posts.length, 2, '35 条要拆成 30 + 5 两批，每批最多 30 条');
            assert.equal(posts[0].url, '/api/plugins/tavern-tools/generation/event');
            assert.equal(posts[0].init.method, 'POST');
            assert.equal(posts[0].init.headers['x-csrf-token'], 'csrf-123', '带上酒馆请求头（CSRF）');
            assert.equal(posts[0].body.events.length, 30);
            assert.equal(posts[1].body.events.length, 5);
            assert.equal(posts[0].body.events[0].kind, 'batch');
            assert.equal(posts[0].body.events[0].source, 'client');

            // 404 / 网络错误：静默、不抛错，事件仍保留在本地环供导出
            fail = true;
            recordDiagnostic('after-fail', { index: 1 });
            const failed = await flushDiagnostics();
            assert.equal(failed.ok, false, '404/失败要静默返回失败，不能抛错');
            const stored = readStoredEvents();
            assert.equal(stored.some((event) => event.kind === 'after-fail'), true, '上报失败不影响本地环');
        });
    } finally {
        setDiagnosticsReportingForTests(false);
        resetDiagnosticsForTests();
    }
});

test('诊断日志：设备/浏览器信息解析（UA-CH 优先、Android/iOS/Windows/macOS UA 回退）', async () => {
    const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    assert.deepEqual(parseBrowserFromUa(chromeWin), { browser: 'Chrome', browserVersion: '131.0.0.0' });
    assert.deepEqual(
        parseBrowserFromUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'),
        { browser: 'Edge', browserVersion: '131.0.0.0' },
    );
    assert.deepEqual(
        parseBrowserFromUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'),
        { browser: 'Firefox', browserVersion: '133.0' },
    );
    assert.deepEqual(
        parseBrowserFromUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15'),
        { browser: 'Safari', browserVersion: '17.2' },
    );
    assert.deepEqual(
        parseBrowserFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49(0x18003133) NetType/WIFI Language/zh_CN'),
        { browser: 'WeChat', browserVersion: '8.0.49' },
    );
    assert.deepEqual(
        parseOsFromUa('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'),
        { os: 'Android', osVersion: '13' },
    );
    assert.deepEqual(parseOsFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15'), { os: 'iOS', osVersion: '17.2' });
    assert.deepEqual(parseOsFromUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), { os: 'Windows', osVersion: '10/11' });
    assert.deepEqual(parseOsFromUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), { os: 'macOS', osVersion: '10.15.7' });
    assert.equal(parseDeviceModelFromUa('Mozilla/5.0 (Linux; Android 13; Pixel 7)'), 'Pixel 7');
    assert.equal(parseDeviceModelFromUa('Mozilla/5.0 (Linux; Android 11; SM-G991B Build/RP1A; wv)'), 'SM-G991B');
    assert.equal(parseDeviceModelFromUa('Mozilla/5.0 (Linux; Android 10; K)'), '', 'UA 缩减占位符 K 不是机型');
    assert.equal(parseDeviceModelFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X)'), 'iPhone');

    // Android UA-CH：机型 + 完整版本号优先
    const androidUa = 'Mozilla/5.0 (Linux; Android 13; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
    const androidEnv = await withGlobals({
        navigator: {
            userAgent: androidUa, language: 'zh-CN', maxTouchPoints: 5,
            userAgentData: {
                brands: [{ brand: 'Google Chrome', version: '131' }, { brand: 'Chromium', version: '131' }],
                mobile: true,
                getHighEntropyValues: async () => ({
                    model: 'Pixel 7', platform: 'Android', platformVersion: '14.0.0',
                    architecture: 'arm', bitness: '64',
                    fullVersionList: [
                        { brand: 'Google Chrome', version: '131.0.6778.135' },
                        { brand: 'Chromium', version: '131.0.6778.135' },
                    ],
                }),
            },
        },
        window: {
            __STMD_VERSION__: '1.19.154',
            innerWidth: 412, innerHeight: 915, devicePixelRatio: 2.625,
            screen: { width: 412, height: 915 },
            matchMedia: () => ({ matches: true }),
            addEventListener: () => {},
        },
        document: { visibilityState: 'visible', documentElement: { clientWidth: 412, clientHeight: 915 } },
    }, () => collectEnvironment());
    assert.equal(androidEnv.extensionVersion, '1.19.154');
    assert.equal(androidEnv.browser, 'Chrome');
    assert.equal(androidEnv.browserVersion, '131.0.6778.135', 'UA-CH fullVersionList 优先');
    assert.equal(androidEnv.os, 'Android');
    assert.equal(androidEnv.osVersion, '14.0.0', 'Android 系统版本以 UA-CH platformVersion 为准（UA 可能被冻结）');
    assert.equal(androidEnv.deviceModel, 'Pixel 7');
    assert.equal(androidEnv.deviceModelSource, 'ua-ch');
    assert.equal(androidEnv.platform, 'Android');
    assert.equal(androidEnv.platformVersion, '14.0.0');
    assert.equal(androidEnv.architecture, 'arm');
    assert.equal(androidEnv.bitness, '64');
    assert.equal(androidEnv.screenW, 412);
    assert.equal(androidEnv.screenH, 915);
    assert.equal(androidEnv.viewportW, 412);
    assert.equal(androidEnv.viewportH, 915);
    assert.equal(androidEnv.dpr, 2.625);
    assert.equal(androidEnv.mobile, true);
    assert.equal(androidEnv.touch, true);
    assert.equal(androidEnv.standalone, true);
    assert.equal(androidEnv.language, 'zh-CN');

    // iOS 只有 UA：Safari + iPhone + 系统版本；机型来源回退 'ua'
    const iosUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1';
    const iosEnv = await withGlobals({
        navigator: { userAgent: iosUa, language: 'zh-CN', maxTouchPoints: 5 },
        window: {
            __STMD_VERSION__: '1.19.154', innerWidth: 390, innerHeight: 844, devicePixelRatio: 3,
            screen: { width: 390, height: 844 }, matchMedia: () => ({ matches: false }), addEventListener: () => {},
        },
        document: { visibilityState: 'visible', documentElement: { clientWidth: 390, clientHeight: 844 } },
    }, () => collectEnvironment());
    assert.equal(iosEnv.browser, 'Safari');
    assert.equal(iosEnv.browserVersion, '17.2');
    assert.equal(iosEnv.os, 'iOS');
    assert.equal(iosEnv.osVersion, '17.2');
    assert.equal(iosEnv.deviceModel, 'iPhone');
    assert.equal(iosEnv.deviceModelSource, 'ua');
    assert.equal(iosEnv.standalone, false);

    // Windows UA 回退：不伪造机型
    const winEnv = await withGlobals({
        navigator: { userAgent: chromeWin, language: 'en-US', maxTouchPoints: 0 },
        window: {
            innerWidth: 1280, innerHeight: 800, devicePixelRatio: 1,
            screen: { width: 1920, height: 1080 }, addEventListener: () => {},
        },
        document: { visibilityState: 'visible', documentElement: { clientWidth: 1280, clientHeight: 800 } },
    }, () => collectEnvironment());
    assert.equal(winEnv.browser, 'Chrome');
    assert.equal(winEnv.os, 'Windows');
    assert.equal(winEnv.osVersion, '10/11');
    assert.equal(winEnv.deviceModel, '');
    assert.equal(winEnv.deviceModelSource, 'unknown');
    assert.equal(winEnv.mobile, false);
    assert.equal(winEnv.touch, false);
});

test('诊断日志：导出 payload 合并去重、时间排序、captures 脱敏，不含正文/chatId/请求头/密钥', () => {
    const localEvents = [
        {
            at: '2026-12-30T10:00:02.000Z', source: 'client', kind: 'recover', id: 'cap-1',
            decision: 'wait', reason: 'generating', text: 'SECRET_LOCAL_TEXT', chatId: 'SECRET_CHAT_ID',
            headers: { cookie: 'SECRET_COOKIE' },
        },
        { at: '2026-12-30T10:00:01.000Z', source: 'client', kind: 'session', browser: 'Chrome' },
    ];
    const serverEvents = [
        {
            at: '2026-12-30T10:00:02.000Z', source: 'server', kind: 'recover', id: 'cap-1',
            decision: 'wait', reason: 'generating', receivedAt: 'x', chat: 'SECRET_CHAT', text: 'SECRET_SERVER_TEXT',
        },
        { at: '2026-12-30T10:00:03.000Z', source: 'server', kind: 'commit', id: 'cap-1', decision: 'commit', reason: 'ok', ok: true },
    ];
    const serverCaptures = [{
        id: 'cap-1', status: 'ok', type: 'normal', startedAt: 100, finishedAt: 200,
        backendCommitted: true, committedAt: 150, committedIndex: 1, persisted: true,
        textLength: 42, reasoningLength: 7, metaType: 'normal', index: 1,
        text: 'SECRET_CAPTURE_TEXT', reasoning: 'SECRET_REASONING', chat: 'SECRET_CHAT',
        name: 'SECRET_NAME', title: 'SECRET_TITLE', meta: { prevFp: 'SECRET_META' }, speaker: { avatar: 'secret.png' },
    }];
    const payload = buildDiagnosticsPayload({
        environment: {
            browser: 'Chrome', browserVersion: '131', os: 'Android', osVersion: '13', userAgent: 'UA',
            extensionVersion: '1.19.154', text: 'SECRET_ENV_TEXT', chatId: 'SECRET_ENV_CHAT',
        },
        state: {
            enabled: true, backendVersion: '0.8.131', pendingId: 'cap-1', pendingType: 'normal',
            pendingStartedAt: 123, generating: true, text: 'SECRET_STATE_TEXT', chatId: 'SECRET_STATE_CHAT',
        },
        server: { ok: true, events: serverEvents, captures: serverCaptures, backend: { version: 'SECRET_BACKEND' } },
        localEvents,
        now: new Date('2026-12-30T12:15:01.000Z'),
    });
    assert.equal(payload.schema, 'stmd-gen-diagnostics');
    assert.equal(payload.schemaVersion, 1);
    assert.equal(payload.exportedAt, '2026-12-30T12:15:01.000Z');
    assert.equal(payload.extension.version, '1.19.154');
    assert.equal(payload.environment.browser, 'Chrome');
    assert.equal(payload.state.pendingId, 'cap-1');
    assert.equal(payload.server.ok, true);
    assert.equal(payload.server.backend, undefined, 'server 只保留 ok/error');
    assert.equal(payload.captures.length, 1);
    assert.deepEqual(payload.captures[0], {
        id: 'cap-1', status: 'ok', type: 'normal', startedAt: 100, finishedAt: 200,
        backendCommitted: true, committedAt: 150, committedIndex: 1, persisted: true,
        textLength: 42, reasoningLength: 7, metaType: 'normal', index: 1,
    });
    // 合并去重：同一条 local/server 事件只留一条；按时间排序
    assert.equal(payload.events.length, 3, '重复事件去重');
    assert.deepEqual(
        payload.events.map((event) => event.at),
        ['2026-12-30T10:00:01.000Z', '2026-12-30T10:00:02.000Z', '2026-12-30T10:00:03.000Z'],
    );
    assert.equal(payload.events[1].source, 'client', '同一事件本地优先');
    const json = JSON.stringify(payload);
    for (const secret of [
        'SECRET_LOCAL_TEXT', 'SECRET_CHAT_ID', 'SECRET_COOKIE', 'SECRET_SERVER_TEXT', 'SECRET_CAPTURE_TEXT',
        'SECRET_REASONING', 'SECRET_CHAT', 'SECRET_NAME', 'SECRET_TITLE', 'SECRET_META', 'secret.png',
        'SECRET_ENV_TEXT', 'SECRET_ENV_CHAT', 'SECRET_STATE_TEXT', 'SECRET_STATE_CHAT', 'SECRET_BACKEND',
    ]) {
        assert.equal(json.includes(secret), false, `导出不能包含敏感字段：${secret}`);
    }
    assert.equal(json.includes('"chatId"'), false);
    assert.equal(json.includes('"headers"'), false);
    assert.equal(json.includes('"token"'), false);
    assert.equal(diagnosticsFilename(new Date(2026, 11, 30, 20, 15, 1)), 'stmd-gen-diagnostics-2026-12-30-201501.json');
    // 纯函数合并：非法事件被丢弃、时间正序
    const merged = mergeDiagnosticEvents(
        [{ at: '2026-12-30T10:00:05.000Z', kind: 'a' }, { at: 'bad', kind: 'a' }, { at: '2026-12-30T10:00:01.000Z', kind: 'b' }],
        [{ at: '2026-12-30T10:00:03.000Z', kind: 'c', source: 'server' }],
    );
    assert.deepEqual(merged.map((event) => event.kind), ['b', 'c', 'a']);
});

test('诊断日志：exportDiagnostics 合并服务端+本地事件、调用 diagnostics 接口并下载 JSON', async () => {
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
    const storage = fakeStorage({
        'stmd.backend.v2': readyBackendState(),
        'stmd.gen.pending': JSON.stringify({ id: 'cap-live', chatId: 'SECRET_CHAT_ID', type: 'normal', startedAt: 1700000000000 }),
    });
    const calls = [];
    const ctx = {
        chatId: 'SECRET_CHAT_ID',
        getRequestHeaders: () => ({ 'x-csrf-token': 'SECRET_CSRF' }),
        getCurrentLocale: () => 'zh-cn',
    };
    const downloads = [];
    const fakeDocument = {
        visibilityState: 'visible',
        body: { dataset: { generating: 'true' }, appendChild: (el) => { downloads.push(el); } },
        createElement: () => ({ href: '', download: '', click() { this.clicked = true; }, remove() {} }),
        getElementById: () => null,
        querySelector: () => null,
    };
    const originalCreate = URL.createObjectURL;
    const originalRevoke = URL.revokeObjectURL;
    try {
        await withGlobals({
            localStorage: storage,
            SillyTavern: { getContext: () => ctx },
            navigator: {
                userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1',
                language: 'zh-CN', maxTouchPoints: 5, onLine: true,
            },
            window: {
                __STMD_VERSION__: '1.19.154', innerWidth: 390, innerHeight: 844, devicePixelRatio: 3,
                screen: { width: 390, height: 844 }, matchMedia: () => ({ matches: false }), addEventListener: () => {},
            },
            document: fakeDocument,
            setTimeout: () => 0,
            fetch: async (url, init) => {
                calls.push({ url: String(url), init });
                return jsonReply({
                    ok: true,
                    generatedAt: new Date().toISOString(),
                    backend: { version: '0.8.131' },
                    events: [{
                        at: new Date().toISOString(), source: 'server', kind: 'commit', id: 'cap-live',
                        decision: 'commit', reason: 'ok', ok: true, text: 'SECRET_SERVER_TEXT',
                    }],
                    captures: [{
                        id: 'cap-live', status: 'ok', type: 'normal', textLength: 10, reasoningLength: 2,
                        metaType: 'normal', index: 1, backendCommitted: false, text: 'SECRET_CAPTURE',
                    }],
                });
            },
        }, async () => {
            recordDiagnostic('recover', {
                id: 'cap-live', decision: 'ack', reason: 'backend-committed', ok: true, text: 'SECRET_LOCAL_TEXT',
            });
            let capturedBlob = null;
            URL.createObjectURL = (blob) => { capturedBlob = blob; return 'blob:diag'; };
            URL.revokeObjectURL = () => {};
            const result = await exportDiagnostics({ now: new Date(2026, 11, 30, 20, 15, 1) });
            assert.equal(result.ok, true, '导出成功');
            assert.equal(result.serverOk, true);
            assert.equal(result.filename, 'stmd-gen-diagnostics-2026-12-30-201501.json');
            assert.equal(calls.length, 1);
            assert.match(calls[0].url, /\/generation\/diagnostics\?limit=300&chat=SECRET_CHAT_ID$/);
            assert.equal(calls[0].init.headers['x-csrf-token'], 'SECRET_CSRF');
            assert.ok(capturedBlob, '应生成 JSON blob');
            assert.equal(downloads.length, 1);
            assert.equal(downloads[0].download, result.filename);
            assert.equal(downloads[0].clicked, true);
            const saved = JSON.parse(await capturedBlob.text());
            assert.equal(saved.schema, 'stmd-gen-diagnostics');
            assert.equal(saved.extension.version, '1.19.154');
            assert.equal(saved.state.pendingId, 'cap-live');
            assert.equal(saved.state.pendingType, 'normal');
            assert.equal(saved.state.backendVersion, '0.8.131');
            assert.equal(saved.state.generating, true);
            assert.equal(saved.state.visibility, 'visible');
            assert.equal(saved.environment.browser, 'Safari');
            assert.equal(saved.environment.os, 'iOS');
            assert.equal(saved.environment.deviceModel, 'iPhone');
            assert.equal(saved.captures.length, 1);
            assert.equal(saved.captures[0].textLength, 10);
            assert.ok(saved.events.some((event) => event.kind === 'session' && event.source === 'client'), '导出时会补 session 事件');
            assert.ok(saved.events.some((event) => event.kind === 'recover' && event.decision === 'ack'));
            assert.ok(saved.events.some((event) => event.kind === 'commit' && event.source === 'server'));
            const raw = JSON.stringify(saved);
            for (const secret of ['SECRET_CHAT_ID', 'SECRET_CSRF', 'SECRET_SERVER_TEXT', 'SECRET_CAPTURE', 'SECRET_LOCAL_TEXT']) {
                assert.equal(raw.includes(secret), false, `导出 JSON 不能含 ${secret}`);
            }
            assert.equal(raw.includes('chatId'), false);
            assert.equal(raw.includes('headers'), false);
            const times = saved.events.map((event) => Date.parse(event.at));
            assert.deepEqual(times, [...times].sort((a, b) => a - b));
        });
    } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
        setDiagnosticsReportingForTests(false);
        resetDiagnosticsForTests();
    }
});

test('诊断日志：无后端或诊断接口 404/网络错误时仍导出本地事件；不包含聊天正文/chatId', async () => {
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
    const calls = [];
    await withGlobals({
        localStorage: fakeStorage(),
        SillyTavern: { getContext: () => ({ chatId: 'chat-no-backend', getRequestHeaders: () => ({}) }) },
        navigator: { userAgent: 'UA', language: 'en-US', maxTouchPoints: 0, onLine: false },
        window: { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, screen: { width: 800, height: 600 }, addEventListener: () => {} },
        document: { visibilityState: 'visible', documentElement: { clientWidth: 800, clientHeight: 600 } },
        setTimeout: () => 0,
        fetch: async (url) => { calls.push(String(url)); return jsonReply({ ok: true }); },
    }, async () => {
        recordDiagnostic('recover', { id: 'cap-local', decision: 'conflict', reason: 'chat-length-changed', text: 'SECRET_LOCAL' });
        const result = await ResumeGen.exportDiagnostics({ download: false });
        assert.equal(result.ok, true);
        assert.equal(result.serverOk, false);
        assert.equal(calls.length, 0, '后端不可用时不去撞 diagnostics 接口');
        assert.equal(result.payload.server.ok, false);
        assert.equal(result.payload.server.error, 'backend-unavailable');
        assert.deepEqual(result.payload.captures, []);
        assert.equal(result.payload.state.online, false);
        assert.ok(result.payload.events.some((event) => event.kind === 'recover' && event.id === 'cap-local'));
        assert.ok(result.payload.events.some((event) => event.kind === 'session'));
        assert.equal(JSON.stringify(result.payload).includes('SECRET_LOCAL'), false);
        assert.equal(JSON.stringify(result.payload).includes('chat-no-backend'), false);
    });

    for (const mode of ['404', 'network']) {
        resetDiagnosticsForTests();
        const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
        const httpCalls = [];
        await withGlobals({
            localStorage: storage,
            SillyTavern: { getContext: () => ({ chatId: 'chat-http-fail', getRequestHeaders: () => ({}), getCurrentLocale: () => 'zh-cn' }) },
            navigator: { userAgent: 'UA', language: 'en-US', maxTouchPoints: 0, onLine: true },
            window: { innerWidth: 800, innerHeight: 600, devicePixelRatio: 1, screen: { width: 800, height: 600 }, addEventListener: () => {} },
            document: { visibilityState: 'visible', documentElement: { clientWidth: 800, clientHeight: 600 } },
            setTimeout: () => 0,
            fetch: async (url) => {
                httpCalls.push(String(url));
                if (mode === 'network') throw new TypeError('Failed to fetch');
                return new Response('{}', { status: 404 });
            },
        }, async () => {
            recordDiagnostic('save', { id: 'cap-x', decision: 'failed', ok: false });
            const result = await exportDiagnostics({ download: false });
            assert.equal(result.ok, true, '导出本身仍成功');
            assert.equal(result.serverOk, false);
            assert.equal(result.payload.server.ok, false);
            assert.equal(result.payload.server.error, mode === '404' ? 'http-404' : 'network');
            assert.equal(httpCalls.length, 1);
            assert.ok(result.payload.events.some((event) => event.kind === 'save' && event.id === 'cap-x'));
            assert.equal(JSON.stringify(result.payload).includes('chat-http-fail'), false);
        });
    }
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
});

test('诊断导出 UI：恢复面板/PerfLog 始终有入口（不放进默认收起的 details），按钮点击后短暂显示已导出', async () => {
    const recover = BETA_FEATURES.find((feature) => feature.id === 'resumeGen');
    const noPatches = recover.renderPanel(recover, { stateOf: () => ({ body: {} }) });
    assert.ok(noPatches.includes('id="stmd_resume_export_diag"'), '补丁还没加载也要渲染导出按钮');
    assert.ok(noPatches.includes(messageT('resumeGen.exportDiagNote')), '要写清包含/不包含什么');
    assert.equal(/<details/.test(noPatches), false, '补丁未加载时没有 details，按钮始终可见');
    const withPatches = recover.renderPanel(recover, {
        stateOf: () => ({
            body: {
                patches: [
                    { id: 'chat-append-client', status: 'applied' },
                    { id: 'chat-append-server', status: 'applied' },
                ],
            },
        }),
    });
    assert.ok(withPatches.includes('<details class="stmd-patch-details">'));
    assert.ok(withPatches.lastIndexOf('stmd_resume_export_diag') > withPatches.lastIndexOf('</details>'), '诊断按钮要在默认收起的 details 外面');
    const perfHtml = PerfLogModule.renderHtml();
    assert.ok(perfHtml.includes('id="stmd_perflog_gen_diag"'), 'PerfLog 面板也要有同一导出入口');
    assert.ok(perfHtml.indexOf('stmd_perflog_gen_diag') < perfHtml.indexOf('<details'), 'PerfLog 诊断入口必须在始终可见区域');
    assert.ok(perfHtml.includes(messageT('resumeGen.exportDiagNote')));

    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
    let handler = null;
    const button = {
        dataset: {}, textContent: messageT('resumeGen.exportDiag'), disabled: false,
        addEventListener: (name, fn) => { if (name === 'click') handler = fn; },
    };
    const downloads = [];
    try {
        await withGlobals({
            localStorage: fakeStorage(),
            navigator: { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', language: 'en-US', maxTouchPoints: 0, onLine: true },
            window: { __STMD_VERSION__: '1.19.154', innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1, screen: { width: 1024, height: 768 }, addEventListener: () => {} },
            document: {
                visibilityState: 'visible',
                body: { dataset: {}, appendChild: (el) => downloads.push(el) },
                createElement: () => ({ href: '', download: '', click() { this.clicked = true; }, remove() {} }),
            },
            setTimeout: () => 0,
            fetch: async () => new Response('{}', { status: 404 }),
        }, async () => {
            assert.equal(bindDiagnosticsButton(button), true);
            assert.equal(typeof handler, 'function');
            handler();
            for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
            assert.equal(button.textContent, messageT('resumeGen.exportDiagDone'), '下载成功后按钮显示已导出');
            assert.equal(button.disabled, false);
            assert.equal(downloads.length, 1);
            assert.match(downloads[0].download, /^stmd-gen-diagnostics-\d{4}-\d{2}-\d{2}-\d{6}\.json$/);
        });
    } finally {
        resetDiagnosticsForTests();
        setDiagnosticsReportingForTests(false);
    }
});

test('诊断日志：恢复冲突与后端已提交 ack 路径会记录元数据事件（不带聊天正文）', async () => {
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
    const now = Date.now();
    // a) 后端已提交 + 本地已有完整格式化消息 → recover 决策 ack + ack 成功
    const storage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const user = { is_user: true, mes: '原问题正文', name: '我', send_date: new Date(now - 8000).toISOString() };
    const formatted = {
        is_user: false, mes: '格式化后的', name: '角色', send_date: new Date(now - 3000).toISOString(),
        swipes: ['格式化后的'], swipe_id: 0,
        swipe_info: [{ extra: { stmdGenId: 'cap-ack', stmdBackend: true, stmdBackendFormatted: true } }],
        extra: { stmdGenId: 'cap-ack', stmdBackend: true, stmdBackendFormatted: true },
    };
    const ctx = {
        chatId: 'chat-diag-ack', chat: [user, formatted], name2: '角色', characterId: 0,
        characters: [{ avatar: 'a.png', name: '角色' }], getRequestHeaders: () => ({}),
        chatMetadata: { integrity: 'old' }, saveChat: async () => {}, stopGeneration: () => {},
    };
    const item = {
        id: 'cap-ack', status: 'ok', text: '格式化后的完整原始回复正文', reasoning: '',
        startedAt: now - 5000, finishedAt: now, backendCommitted: true, committedIntegrity: 'new',
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user) },
    };
    await withGlobals({
        localStorage: storage,
        SillyTavern: { getContext: () => ctx },
        document: { getElementById: () => null, querySelector: () => null, body: { dataset: {} } },
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url) => {
            const u = String(url);
            if (u.includes('/generation/sync')) return jsonReply({ ok: true, items: [item] });
            if (u.includes('/generation/ack')) return jsonReply({ ok: true });
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        const events = JSON.parse(storage.getItem(DIAG_STORAGE_KEY) || '[]');
        assert.ok(events.some((event) => event.kind === 'recover' && event.id === 'cap-ack'
            && event.decision === 'ack' && event.reason === 'backend-committed'
            && event.type === 'normal' && event.index === 1 && event.complete === true
            && event.backendCommitted === true), 'recover 的 ack 决策要记录（带元数据）');
        assert.ok(events.some((event) => event.kind === 'ack' && event.id === 'cap-ack'
            && event.decision === 'accepted' && event.reason === 'backend-committed'
            && event.httpStatus === 200), 'ack 成功/被拒要有 httpStatus 记录');
        const raw = JSON.stringify(events);
        assert.equal(raw.includes('格式化后的'), false, '诊断事件不能记录聊天正文');
        assert.equal(raw.includes('原问题正文'), false);
        assert.equal(raw.includes('chat-diag-ack'), false, '诊断事件/导出都不能出现 chatId');
    });

    // b) 冲突：recover 决策 + 冲突弹出都记录
    resetDiagnosticsForTests();
    const conflictStorage = fakeStorage({ 'stmd.backend.v2': readyBackendState() });
    const now2 = Date.now();
    const user2 = { is_user: true, mes: '原问题', name: '我', send_date: new Date(now2 - 9000).toISOString() };
    const newUser = { is_user: true, mes: '新问题', name: '我', send_date: new Date(now2 - 2000).toISOString() };
    const ctx2 = {
        chatId: 'chat-diag-conflict', chat: [user2, newUser], name2: '角色', getRequestHeaders: () => ({}),
        saveChat: async () => {}, stopGeneration: () => {},
    };
    const item2 = {
        id: 'cap-conflict-diag', status: 'ok', text: '冲突的回复正文', reasoning: '',
        startedAt: now2 - 5000, finishedAt: now2 - 1000,
        meta: { type: 'normal', index: 1, prevFp: messageFingerprint(user2) },
    };
    const documentStub = {
        getElementById: () => null,
        querySelector: () => null,
        body: { dataset: {}, appendChild: () => {} },
        createElement: () => ({
            style: {}, children: [], textContent: '',
            appendChild(child) { this.children.push(child); },
            addEventListener() {},
            remove() {},
        }),
    };
    await withGlobals({
        localStorage: conflictStorage,
        SillyTavern: { getContext: () => ctx2 },
        document: documentStub,
        setTimeout: () => 0,
        setInterval: () => 0,
        fetch: async (url) => {
            if (String(url).includes('/generation/sync')) return jsonReply({ ok: true, items: [item2] });
            return new Response('{}', { status: 404 });
        },
    }, async () => {
        await ResumeGen.recover();
        const events = JSON.parse(conflictStorage.getItem(DIAG_STORAGE_KEY) || '[]');
        assert.ok(events.some((event) => event.kind === 'recover' && event.id === 'cap-conflict-diag'
            && event.decision === 'conflict' && event.reason === 'chat-length-changed'), 'recover 冲突决策要记录');
        assert.ok(events.some((event) => event.kind === 'conflict' && event.id === 'cap-conflict-diag'
            && event.decision === 'prompt'), '冲突弹出也要记录');
        const raw = JSON.stringify(events);
        assert.equal(raw.includes('冲突的回复正文'), false, '事件不能带正文');
        assert.equal(raw.includes('原问题'), false);
        assert.equal(raw.includes('新问题'), false);
        assert.equal(raw.includes('chat-diag-conflict'), false);
    });
    resetDiagnosticsForTests();
    setDiagnosticsReportingForTests(false);
});

console.log('SettingsCache.js');

/** 假的 performance.now：让「启动窗口」能可控地推进 */
function fakeClock(start = 0) {
    let t = start;
    return { now: () => t, advance: (ms) => { t += ms; } };
}

const jsonOut = (value) => new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
});

test('设置复用：同样的 settings/get 只出网一次，第二次拿到完整内容', async () => {
    let calls = 0;
    const fetch = reuseFetch(async () => {
        calls += 1;
        return jsonOut({ settings: { a: 1 }, world_names: ['x'], quickReplyPresets: [{ n: 'q' }] });
    });
    const first = await (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    const second = await (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    assert.equal(calls, 1);
    assert.deepEqual(second, first);
    // 不能裁剪字段：历史教训是返回只含一个字段的假响应，所有调用方都中招
    assert.deepEqual(second.world_names, ['x']);
    assert.deepEqual(second.quickReplyPresets, [{ n: 'q' }]);
});

test('设置复用：同时发起的第二个调用等第一次的结果，不重复出网', async () => {
    let calls = 0;
    const fetch = reuseFetch(async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return jsonOut({ ok: true, v: 7 });
    });
    const [a, b] = await Promise.all([
        fetch('/api/settings/get', { method: 'POST', body: '{}' }),
        fetch('/api/settings/get', { method: 'POST', body: '{}' }),
    ]);
    assert.equal(calls, 1);
    assert.deepEqual(await a.json(), { ok: true, v: 7 });
    assert.deepEqual(await b.json(), { ok: true, v: 7 });
});

test('设置复用：body 不同就不复用', async () => {
    let calls = 0;
    const fetch = reuseFetch(async () => { calls += 1; return jsonOut({ n: calls }); });
    await fetch('/api/settings/get', { method: 'POST', body: '{"a":1}' });
    await fetch('/api/settings/get', { method: 'POST', body: '{"a":2}' });
    assert.equal(calls, 2);
});

test('设置复用：别的请求一律原样透传', async () => {
    const seen = [];
    const fetch = reuseFetch(async (url, init) => { seen.push([url, init.body]); return new Response('x'); });
    await fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{"p":1}' });
    await fetch('/api/backends/chat-completions/generate', { method: 'POST', body: '{"p":1}' });
    await fetch('/api/settings/get');
    assert.equal(seen.length, 3, 'GET 不是 POST：不能被缓存吞掉');
});

test('设置复用：非 2xx 不缓存，下一次照常出网', async () => {
    let calls = 0;
    const fetch = reuseFetch(async () => { calls += 1; return new Response('nope', { status: 500 }); });
    const first = await fetch('/api/settings/get', { method: 'POST', body: '{}' });
    assert.equal(first.status, 500);
    await fetch('/api/settings/get', { method: 'POST', body: '{}' });
    assert.equal(calls, 2);
});

test('保存去重：内容一字不差的第二次保存不出网，且返回成功', async () => {
    let saves = 0;
    const fetch = reuseFetch(async () => { saves += 1; return jsonOut({ ok: true }); });
    await fetch('/api/settings/save', { method: 'POST', body: '{"a":1}' });
    const skipped = await fetch('/api/settings/save', { method: 'POST', body: '{"a":1}' });
    assert.equal(saves, 1);
    assert.equal(skipped.ok, true);
    await fetch('/api/settings/save', { method: 'POST', body: '{"a":2}' });
    assert.equal(saves, 2);
});

test('保存去重：上次保存失败不记账，重试必须真的出网', async () => {
    let saves = 0;
    const fetch = reuseFetch(async () => {
        saves += 1;
        return saves === 1 ? new Response('boom', { status: 500 }) : jsonOut({ ok: true });
    });
    await fetch('/api/settings/save', { method: 'POST', body: '{"a":1}' });
    const retried = await fetch('/api/settings/save', { method: 'POST', body: '{"a":1}' });
    assert.equal(saves, 2);
    assert.equal(retried.ok, true);
});

test('保存去重：保存成功后拉取缓存立即失效（不读过期的设置）', async () => {
    let gets = 0;
    let saves = 0;
    const fetch = reuseFetch(async (url) => {
        if (url.includes('/api/settings/get')) {
            gets += 1;
            return jsonOut({ v: gets });
        }
        saves += 1;
        return jsonOut({ ok: true });
    });
    await (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    await (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    assert.equal(gets, 1);
    await fetch('/api/settings/save', { method: 'POST', body: '{"b":1}' });
    const after = await (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    assert.equal(gets, 2);
    assert.deepEqual(after, { v: 2 });
    assert.equal(saves, 1);
});

test('设置复用：新建 / 删除 / 导入世界书成功后 settings/get 缓存立即失效（world_names 不拿旧名单）', async () => {
    let gets = 0;
    const writes = [];
    const fetch = reuseFetch(async (url) => {
        if (url.includes('/api/settings/get')) {
            gets += 1;
            return jsonOut({ v: gets });
        }
        writes.push(url);
        return jsonOut({ ok: true });
    });
    const get = async () => (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    await get();
    await get();
    assert.equal(gets, 1, '同样的 get 仍然命中缓存');
    for (const path of ['/api/worldinfo/edit', '/api/worldinfo/delete', '/api/worldinfo/import']) {
        await fetch(path, { method: 'POST', body: '{}' });
        assert.equal((await get()).v, gets, path + ' 成功后必须重新拉取');
    }
    assert.equal(gets, 4);
    assert.equal(writes.length, 3);
    await fetch('/api/worldinfo/get', { method: 'POST', body: '{}' });
    await get();
    assert.equal(gets, 4, '只读的 worldinfo/get 不该清缓存');
});

test('设置复用：世界书写接口失败（非 2xx）不清缓存', async () => {
    let gets = 0;
    const fetch = reuseFetch(async (url) => {
        if (url.includes('/api/settings/get')) {
            gets += 1;
            return jsonOut({ v: gets });
        }
        return new Response('nope', { status: 500 });
    });
    const get = async () => (await fetch('/api/settings/get', { method: 'POST', body: '{}' })).json();
    await get();
    await fetch('/api/worldinfo/edit', { method: 'POST', body: '{}' });
    await get();
    assert.equal(gets, 1, '写失败不能把旧名单清到需要重拉（本来就还准）');
});

test('保存去重：酒馆自己 gzip 后的 Uint8Array 同样内容也要跳过', async () => {
    let saves = 0;
    const fetch = reuseFetch(async () => { saves += 1; return jsonOut({ ok: true }); });
    const gz = new TextEncoder().encode('fake-gzip-payload-1');
    await fetch('/api/settings/save', { method: 'POST', body: gz });
    const second = await fetch('/api/settings/save', { method: 'POST', body: gz });
    assert.equal(saves, 1, '同样的 gzip 字节不该再传一遍');
    assert.equal(second.ok, true);
    const other = new TextEncoder().encode('fake-gzip-payload-2');
    await fetch('/api/settings/save', { method: 'POST', body: other });
    assert.equal(saves, 2, '内容变了还是要发');
});

test('保存合并：一份还在飞时又来新保存，不并发上传，落地后只发最新那份', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const sent = [];
    const fetch = reuseFetch(async (url, init) => {
        sent.push(init.body);
        if (sent.length === 1) await gate;
        return jsonOut({ ok: true });
    });
    const first = fetch('/api/settings/save', { method: 'POST', body: '{"n":1}' });
    const second = await fetch('/api/settings/save', { method: 'POST', body: '{"n":2}' });
    assert.equal(sent.length, 1, '第一份还在飞：第二份先不并发传');
    assert.equal(second.ok, true, '第二份对酒馆先回成功（deferred）');
    release();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(sent, ['{"n":1}', '{"n":2}'], '第一份落地后补发最新那份');
});

test('保存合并：在飞那份成功且内容和排队的一样时，补发直接跳过', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const sent = [];
    const fetch = reuseFetch(async (url, init) => {
        sent.push(init.body);
        if (sent.length === 1) await gate;
        return jsonOut({ ok: true });
    });
    const first = fetch('/api/settings/save', { method: 'POST', body: '{"same":1}' });
    const second = await fetch('/api/settings/save', { method: 'POST', body: '{"same":1}' });
    assert.equal(second.ok, true);
    release();
    await first;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(sent, ['{"same":1}'], '排队那份和已保存内容相同，不必再发');
});

test('冷启动保存合并：窗口内连发 5 次只发最后一份，内容不丢', async () => {
    const clock = fakeClock(0);
    const sent = [];
    const timers = [];
    const timer = { set: (fn) => { timers.push(fn); return timers.length - 1; }, clear: () => {} };
    const fetch = reuseFetch(async (url, init) => { sent.push(init.body); return jsonOut({ ok: true }); }, { startupHoldMs: 45000, now: clock.now, timer });
    const bodies = ['{"n":1}', '{"n":2}', '{"n":3}', '{"n":4}', '{"n":5}'];
    for (const body of bodies) {
        const res = await fetch('/api/settings/save', { method: 'POST', body });
        assert.equal(res.ok, true);
    }
    assert.equal(sent.length, 0, '窗口内一份都不该发');
    assert.equal(timers.length, 1, '只挂一个到点触发器');
    // 窗口到期：只发最后一份（前面几份必然被它覆盖）
    timers[0]();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(sent, ['{"n":5}']);
});

test('冷启动保存合并：窗口外的保存照常立刻发', async () => {
    const clock = fakeClock(0);
    const sent = [];
    const fetch = reuseFetch(async (url, init) => { sent.push(init.body); return jsonOut({ ok: true }); }, { startupHoldMs: 1000, now: clock.now });
    clock.advance(5000); // 已过窗口
    await fetch('/api/settings/save', { method: 'POST', body: '{"a":1}' });
    assert.deepEqual(sent, ['{"a":1}']);
});

test('冷启动保存合并：旧快照还没发时来了新保存，旧的必须被淘汰（不能后到覆盖新设置）', async () => {
    const clock = fakeClock(0);
    const sent = [];
    const timers = [];
    const timer = { set: (fn) => { timers.push(fn); return timers.length - 1; }, clear: () => {} };
    const fetch = reuseFetch(async (url, init) => { sent.push(init.body); return jsonOut({ ok: true }); }, { startupHoldMs: 1000, now: clock.now, timer });
    await fetch('/api/settings/save', { method: 'POST', body: '{"old":1}' });
    assert.equal(sent.length, 0, '窗口内压住');
    clock.advance(2000); // 窗口过了，但定时器还没烧（后台标签页会被节流）
    await fetch('/api/settings/save', { method: 'POST', body: '{"new":1}' });
    assert.deepEqual(sent, ['{"new":1}'], '只发最新一份');
    // 旧 timer 之后才烧，也不能把旧快照补发出去
    timers.forEach((fn) => fn());
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sent, ['{"new":1}']);
});

test('头像优化：1.19.123 起所有设备默认开', async () => {
    await withGlobals({ localStorage: fakeStorage(), matchMedia: () => ({ matches: true }), window: { innerWidth: 390 } }, () => {
        assert.equal(AvatarOptimize.enabled(), true, '触屏设备默认开');
    });
    await withGlobals({ localStorage: fakeStorage(), matchMedia: () => ({ matches: false }), window: { innerWidth: 1440 } }, () => {
        assert.equal(AvatarOptimize.enabled(), true, '桌面现在也默认开（统一显示优化缩图）');
    });
});

test('头像优化：手动开关优先于设备默认，也能恢复默认', async () => {
    const storage = fakeStorage();
    await withGlobals({ localStorage: storage, matchMedia: () => ({ matches: true }), window: { innerWidth: 390 } }, () => {
        AvatarOptimize.setEnabled(false);
        assert.equal(AvatarOptimize.enabled(), false, '手机上手动关掉要生效');
        assert.equal(AvatarOptimize.hasChoice(), true);
        AvatarOptimize.setEnabled(null);
        assert.equal(AvatarOptimize.hasChoice(), false, '恢复默认后不再覆盖');
        assert.equal(AvatarOptimize.enabled(), true, '恢复默认 = 默认开');
    });
});

console.log('shared/net.js');

test('内网判定：本机/局域网/回环 → 不接管保存', () => {
    for (const host of ['localhost', '127.0.0.1', '::1', '10.0.0.5', '192.168.1.2', '172.16.0.9', '172.31.255.1', '169.254.1.1', 'nas.local', 'box.lan']) {
        assert.equal(isLocalOrPrivateHost(host), true, host);
    }
});

test('内网判定：公网地址/域名 → 正常接管', () => {
    for (const host of ['98.142.241.77', 'example.com', '172.32.0.1', '192.169.1.1', '100.example.com']) {
        assert.equal(isLocalOrPrivateHost(host), false, host);
    }
});

console.log('features.js 分类');

test('全局查找：在已打开聊天里定位命中楼层（同条命中 / 跨条命中 / 无命中）', () => {
    const chat = [
        { mes: '第一楼 hello world', name: '甲' },
        { mes: '第二楼 nothing here', name: '乙' },
        { mes: '第三楼 another hello', name: '丙' },
    ];
    assert.equal(findMatchingMessageIndex(chat, 'hello world'), 0);
    assert.equal(findMatchingMessageIndex(chat, 'hello nothing'), 1, '关键词跨多条消息时定位到补齐最后一个词的那条');
    assert.equal(findMatchingMessageIndex(chat, '不存在的词'), -1);
    assert.equal(findMatchingMessageIndex([], 'x'), -1);
});

test('全局查找：手机键盘弹出（visualViewport 缩小）后，遮罩跟着可见区域收小，弹窗仍在可见区域居中', () => {
    const had = Object.prototype.hasOwnProperty.call(globalThis, 'visualViewport');
    const old = globalThis.visualViewport;
    try {
        const fake = { style: {} };
        globalThis.visualViewport = { offsetTop: 40, offsetLeft: 0, width: 390, height: 500 };
        GlobalChatSearch._syncToVisualViewport.call({ _overlay: fake });
        assert.equal(fake.style.top, '40px');
        assert.equal(fake.style.height, '500px');
        assert.equal(fake.style.width, '390px');
        assert.equal(fake.style.right, 'auto');
        assert.equal(fake.style.bottom, 'auto');
        // 没有 visualViewport 的环境不能报错，保底 CSS inset:0 + align-items:center 仍然生效
        delete globalThis.visualViewport;
        const fallback = { style: {} };
        GlobalChatSearch._syncToVisualViewport.call({ _overlay: fallback });
        assert.deepEqual(fallback.style, {});
    } finally {
        if (had) globalThis.visualViewport = old;
        else delete globalThis.visualViewport;
    }
});

test('后端功能分类：显示优化里 Logo 替换和 iOS 修复需要后端，其余是纯前端', () => {
    for (const feature of BETA_FEATURES) {
        if (feature.id === 'wiMobileFit') {
            assert.equal(feature.backend, false, '移动端防溢出是纯前端');
            continue;
        }
        if (feature.page === 'perf' && feature.backend === false) {
            assert.equal(typeof feature.onToggle, 'function', feature.id + ' 性能页的纯前端项要能直接开关');
            continue;
        }
        if (feature.page === 'display') {
            if (feature.id === 'logoPatches') {
                assert.equal(feature.backend, true, 'Logo 替换要上传图 + 物化，应标记为后端功能');
                continue;
            }
            if (feature.id === 'iosPatches') {
                assert.equal(feature.backend, true, 'iOS 修复要调后端补丁接口，应标记为后端功能');
                continue;
            }
            assert.equal(feature.backend, false, feature.id + ' 显示优化应为纯前端');
            assert.equal(typeof feature.onToggle, 'function', feature.id + ' 显示优化要能直接开关');
        } else {
            assert.equal(feature.backend, true, feature.id + ' 其余功能应标记为后端功能');
        }
    }
});

test('显示优化按面板分组：Logo 1、世界书 9、预设 11、正则 3、渲染 3、其它 2、修复 1（修复放最后）；移动端防溢出收进修复', () => {
    const html = BetaModule.pageHtml('display');
    const groups = [...html.matchAll(/<details class="stmd-display-group" data-display-group="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(groups, ['Logo', '世界书', '预设', '正则', '渲染', '其它', '修复']);
    const counts = [...html.matchAll(/<summary class="stmd-display-group-head">.*?<small>(\d+) 项<\/small>/g)].map((m) => Number(m[1]));
    assert.deepEqual(counts, [1, 9, 11, 3, 3, 2, 1]);
    assert.doesNotMatch(html, /<details class="stmd-display-group"[^>]*\bopen\b/);
    assert.equal((html.match(/data-beta=/g) || []).length, 30);
    assert.match(html, /data-display-group="修复"[\s\S]*?data-beta="iosPatches"/, 'iOS 修复应挂在「修复」分组里');
    const logoFeature = BETA_FEATURES.find((item) => item.id === 'logoPatches');
    assert.equal(logoFeature.title, '酒馆 Logo 替换', 'Logo 组改名但内部 title 不变');
    assert.equal(logoFeature.displayGroup, 'Logo');
    const deleteWorldbookFeature = BETA_FEATURES.find((item) => item.id === 'deleteCharWorldbook');
    assert.equal(deleteWorldbookFeature?.displayGroup, '世界书', '删除角色提示世界书放进世界书组');
    assert.equal(deleteWorldbookFeature?.backend, false, '删除角色提示是纯前端功能');
    for (const id of ['chatLongRender', 'chatImageUnload', 'chatRenderWindow']) {
        assert.equal(BETA_FEATURES.find((item) => item.id === id)?.displayGroup, '渲染', id + ' 归到渲染组');
    }
    for (const id of ['presetSaveWithEntry', 'presetLock', 'presetRegex', 'presetChatSquash', 'presetMacroNest',
        'chatRenderWindow', 'presetMaxContext', 'presetLorebookRecommended', 'presetDisableIncompatible']) {
        const feature = BETA_FEATURES.find((item) => item.id === id);
        assert.doesNotMatch(feature.benefit || '', /酒馆助手/, id + ' 的效果描述不写酒馆助手');
        assert.doesNotMatch(feature.note || '', /酒馆助手|v2 的|预设内置正则/, id + ' 的说明只写效果，不写酒馆助手');
    }
    for (const id of ['presetSaveWithEntry', 'presetLock', 'presetRegex', 'presetChatSquash', 'presetMacroNest',
        'chatRenderWindow', 'presetMaxContext', 'presetLorebookRecommended', 'presetDisableIncompatible']) {
        const feature = BETA_FEATURES.find((item) => item.id === id);
        assert.equal(feature?.page, 'display', id + ' 应归到预设的显示优化组');
        assert.equal(feature?.backend, false, id + ' 是纯前端功能');
        assert.equal(typeof feature.isEnabled, 'function', id + ' 要能读模块真实状态');
        assert.equal(typeof feature.onToggle, 'function', id + ' 要能直接驱动模块');
    }
    const mobileFit = BETA_FEATURES.find((feature) => feature.id === 'wiMobileFit');
    assert.equal(mobileFit.inFold, 'iosPatches');
    assert.equal(mobileFit.page, 'display');
    assert.deepEqual(BetaModule.foldChildren('iosPatches').map((feature) => feature.id), ['wiMobileFit']);
    const memoryHtml = BetaModule.pageHtml('memory');
    assert.equal((memoryHtml.match(/data-beta="wiMobileFit"/g) || []).length, 0, '不应在内存页顶层单独再出现一次');
    assert.equal((memoryHtml.match(/data-beta="iosPatches"/g) || []).length, 0, 'iOS 修复不应再出现在内存页');
    assert.equal((html.match(/data-beta="wiMobileFit"/g) || []).length, 0, '移动端防溢出不应在显示页顶层单独出现');
});

console.log('worldbook-links.js');

test('messages：集中表每条中英文齐全、占位符对齐，t() 按 locale 取文', () => {
    const old = globalThis.SillyTavern;
    const placeholders = (text) => [...text.matchAll(/(?<!\{)\{(\w+)\}(?!\})/g)].map((m) => m[1]).sort().join(',');
    try {
        for (const [key, entry] of Object.entries(MESSAGES)) {
            assert.ok(entry.zh && entry.en, `${key} 缺中文或英文`);
            assert.equal(placeholders(entry.zh), placeholders(entry.en), `${key} 的占位符不一致`);
        }
        globalThis.SillyTavern = { getContext: () => ({ getCurrentLocale: () => 'en-us' }) };
        assert.equal(messageT('detailsFold.collapse'), '▴ Click to collapse ▴');
        assert.equal(messageT('detailsFold.collapseAria'), 'Collapse this block');
        assert.equal(
            messageT('worldInfo.foldBarCollapse', { count: 3 }),
            'Collapsed 3 items · Collapse',
        );
        assert.equal(messageT('worldInfo.foldBarCollapse', { count: 1 }), 'Collapsed 1 item · Collapse', '英文 count=1 用 .one 变体');
        assert.equal(messageT('worldInfo.foldBarShow', { count: 1 }), 'Collapsed 1 item · Show');
        assert.equal(messageT('betaRender.groupCount', { count: 1 }), '1 item');
        assert.equal(messageT('betaRender.groupCount', { count: 0 }), '0 items');
        assert.equal(messageT('recentFolders.chatCount', { count: 1 }), '1 chat');
        assert.equal(messageT('recentFolders.chatCount', { count: 2 }), '2 chats', '复数基线不再带 (s)');
        assert.equal(messageT('betaPanels.patches.updatedFiles', { count: 1 }), 'Updated 1 file. Refresh the page to apply (patches under src/** need a SillyTavern restart).');
        assert.equal(messageT('betaPanels.patches.updatedFiles', { count: 2 }), 'Updated 2 files. Refresh the page to apply (patches under src/** need a SillyTavern restart).');
        assert.equal(messageT('promptViewer.title'), 'View prompt');
        assert.equal(messageT('promptViewer.messages', { count: 2 }), '2 messages');
        assert.equal(
            messageT('promptViewer.messagesTokens', { count: 2, tokens: 120 }),
            '2 messages · about 120 tokens',
        );
        assert.equal(messageT('promptViewer.captured'), 'Captured the current prompt (the model was not called).');
        assert.equal(messageT('worldInfoToolbar.duplicateBook'), 'Duplicate this book');
        assert.equal(messageT('worldInfoToolbar.tools'), 'Tools');
        globalThis.SillyTavern = { getContext: () => ({ getCurrentLocale: () => 'zh-cn' }) };
        assert.equal(
            messageT('worldInfo.foldBarShow', { count: 3 }),
            '已折叠 3 项 · 显示',
        );
        assert.equal(messageT('betaRender.groupCount', { count: 1 }), '1 项');
        assert.equal(messageT('recentFolders.chatCount', { count: 1 }), '1 个聊天', '中文没有 one 变体（CLDR other），直接用原句');
        assert.equal(messageT('promptViewer.messages', { count: 2 }), '2 条消息');
        assert.equal(messageT('no.such.key'), 'no.such.key');
    } finally {
        globalThis.SillyTavern = old;
    }
});

test('messages：locale 回退链 en-US→en、zh-TW→zh、未知→zh，新语言进入打包清单后按基础语言命中', () => {
    assert.equal(resolveLocale('en-us'), 'en');
    assert.equal(resolveLocale('en_GB'), 'en');
    assert.equal(resolveLocale('zh-tw'), 'zh');
    assert.equal(resolveLocale('zh-cn'), 'zh');
    assert.equal(resolveLocale('fr-FR'), 'zh');
    const old = globalThis.__STMD_LOCALES__;
    try {
        globalThis.__STMD_LOCALES__ = ['zh', 'en', 'ja'];
        assert.equal(resolveLocale('ja-JP'), 'ja');
        assert.equal(resolveLocale('ja'), 'ja');
        assert.equal(resolveLocale('fr-FR'), 'zh');
    } finally {
        if (old === undefined) delete globalThis.__STMD_LOCALES__;
        else globalThis.__STMD_LOCALES__ = old;
    }
});

test('i18n-sync：新增同步中文占位；中文改动不覆盖旧英文、标记过期；改英文后解除；--accept-stale 可人工确认', async () => {
    const { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { spawnSync } = await import('node:child_process');
    const tmp = mkdtempSync(path.join(tmpdir(), 'stmd-i18n-'));
    try {
        const script = fileURLToPath(new URL('../scripts/i18n-sync.mjs', import.meta.url));
        mkdirSync(path.join(tmp, 'scripts'));
        mkdirSync(path.join(tmp, 'modules', 'messages', 'zh'), { recursive: true });
        mkdirSync(path.join(tmp, 'modules', 'messages', 'en'), { recursive: true });
        copyFileSync(script, path.join(tmp, 'scripts', 'i18n-sync.mjs'));
        const zhFile = path.join(tmp, 'modules', 'messages', 'zh', 'a.json');
        const enFile = path.join(tmp, 'modules', 'messages', 'en', 'a.json');
        const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
        const writeZh = (o) => writeFileSync(zhFile, JSON.stringify(o, null, 2) + '\n');
        const writeEn = (o) => writeFileSync(enFile, JSON.stringify(o, null, 2) + '\n');
        const run = (...args) => spawnSync(process.execPath, [path.join(tmp, 'scripts', 'i18n-sync.mjs'), ...args], { encoding: 'utf8' });
        writeZh({ 'a.one': '甲', 'a.two': '乙' });
        writeEn({ 'a.one': 'A one', 'a.two': 'B two' });
        assert.equal(run().status, 0, '首次 sync 建立基线');
        assert.equal(run('--check').status, 0, '基线 check 通过');

        writeZh({ 'a.one': '甲', 'a.two': '乙改' });
        const staleSync = run();
        assert.equal(staleSync.status, 0);
        assert.match(staleSync.stderr, /待复核/);
        assert.equal(readJson(enFile)['a.two'], 'B two', '中文改动不能覆盖已有英文译文');
        const staleCheck = run('--check');
        assert.equal(staleCheck.status, 1);
        assert.match(staleCheck.stderr, /旧译文/);

        writeEn({ 'a.one': 'A one', 'a.two': 'B two updated' });
        assert.equal(run().status, 0);
        assert.equal(run('--check').status, 0, '更新英文后过期状态自动解除');

        writeZh({ 'a.one': '甲', 'a.two': '乙再改' });
        assert.equal(run().status, 0);
        assert.equal(run('--check').status, 1);
        const accepted = run('--accept-stale');
        assert.equal(accepted.status, 0);
        assert.match(accepted.stdout, /人工复核并接受/);
        assert.equal(run('--check').status, 0, '人工确认后基线刷新');
        assert.equal(readJson(enFile)['a.two'], 'B two updated', '--accept-stale 不改动英文');

        writeZh({ 'a.one': '甲', 'a.two': '乙再改', 'a.three': '新增' });
        assert.equal(run().status, 0);
        assert.equal(readJson(enFile)['a.three'], '新增', '新增 key 先同步中文占位到英文对应位置');
        const untranslated = run('--check');
        assert.equal(untranslated.status, 1);
        assert.match(untranslated.stderr, /待翻译/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('messages：防遗漏——除日志/内部数据白名单外，源码里没有散落的中文界面文案', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const files = [path.join(root, 'script.js')];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) files.push(full);
        }
    };
    walk(path.join(root, 'modules'));
    const leftovers = [];
    for (const file of files) {
        const rel = path.relative(root, file).split(path.sep).join('/');
        // 集中表本身放中文，是唯一允许的文案来源（入口 + 按模块拆的 fragment）。
        if (rel === 'modules/shared/messages.js' || rel.startsWith('modules/messages/')) continue;
        const allowed = new Set(ALLOWED_NON_UI_LITERALS[rel] || []);
        for (const item of findChineseLiterals(readFileSync(file, 'utf8'))) {
            if (!allowed.has(item.text)) leftovers.push(`${rel}:${item.line} ${item.text.slice(0, 160)}`);
        }
    }
    assert.deepEqual(
        leftovers,
        [],
        '这些中文没有走 messages.js + t()（确实是日志/内部数据才可加进 test/i18n-allowlist.mjs）：\n' + leftovers.join('\n'),
    );
});

test('messages：防遗漏——源码中每个静态 t() key 都存在于集中表', () => {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const files = [path.join(root, 'script.js')];
    const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name.endsWith('.js')) files.push(full);
        }
    };
    walk(path.join(root, 'modules'));
    const problems = [];
    let checked = 0;
    for (const file of files) {
        const rel = path.relative(root, file).split(path.sep).join('/');
        const src = readFileSync(file, 'utf8');
        const importRe = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*messages\.js['"]/g;
        const aliases = [];
        let match;
        while ((match = importRe.exec(src))) {
            for (const part of match[1].split(',')) {
                const alias = part.trim().match(/^t(?:\s+as\s+(\w+))?$/);
                if (alias) aliases.push(alias[1] || 't');
            }
        }
        for (const alias of aliases) {
            const callRe = new RegExp(`\\b${alias}\\s*\\(\\s*(['"\`])([A-Za-z0-9_.-]+)\\1`, 'g');
            while ((match = callRe.exec(src))) {
                checked += 1;
                if (!Object.prototype.hasOwnProperty.call(MESSAGES, match[2])) {
                    problems.push(`${rel}: t('${match[2]}') 不在 MESSAGES 里`);
                }
            }
        }
    }
    assert.ok(checked > 500, '静态 t() key 扫描数量异常：' + checked);
    assert.deepEqual(problems, [], '集中表缺 key：\n' + problems.join('\n'));
});

test('messages：英文表不应夹带中文', () => {
    const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;
    const bad = Object.entries(MESSAGES)
        .filter(([, entry]) => cjk.test(entry.en))
        .map(([key, entry]) => `${key}: ${entry.en}`);
    assert.deepEqual(bad, [], '英文文案还夹着中文：\n' + bad.join('\n'));
});

test('messages：per-locale 模块文案 zh/en 文件同名、key 一致、无重复、前缀=文件名', () => {
    const dir = new URL('../modules/messages/', import.meta.url);
    const locales = ['zh', 'en'];
    const dicts = {};
    const filesByLocale = {};
    for (const locale of locales) {
        const localeDir = new URL(`${locale}/`, dir);
        const files = readdirSync(localeDir).filter((name) => name.endsWith('.json')).sort();
        assert.ok(files.length > 0, `modules/messages/${locale}/ 下应该有按模块拆的文案文件`);
        filesByLocale[locale] = files;
        const map = new Map();
        for (const file of files) {
            const body = JSON.parse(readFileSync(new URL(file, localeDir), 'utf8'));
            const prefix = file.replace(/\.json$/, '');
            for (const [key, text] of Object.entries(body)) {
                assert.equal(typeof text, 'string', `${locale}/${file}: ${key} 必须是字符串`);
                assert.ok(text, `${locale}/${file}: ${key} 是空文案`);
                assert.equal(key.split('.')[0], prefix, `${locale}/${file} 里的 ${key} 前缀和文件名不一致`);
                assert.ok(!map.has(key), `${key} 在 ${locale} 的 ${file} 和 ${map.get(key)} 重复`);
                map.set(key, file);
            }
        }
        dicts[locale] = map;
    }
    assert.deepEqual(filesByLocale.en, filesByLocale.zh, 'zh/en 模块文件列表应一致');
    assert.deepEqual([...dicts.en.keys()].sort(), [...dicts.zh.keys()].sort(), 'zh/en 的 key 集合应一致');
    assert.equal(dicts.zh.size, Object.keys(MESSAGES).length, '源文案 key 总数与装进 MESSAGES 的不一致');
});

test('补丁文案：每个后端补丁的 title/why/fix 都有中英文，patchText 按 id 取当前语言', () => {
    const ids = new Set(Object.keys(MESSAGES)
        .filter((key) => key.startsWith('betaPatches.'))
        .map((key) => key.slice('betaPatches.'.length).replace(/\.(title|why|fix)$/, '')));
    assert.ok(ids.size >= 34, 'iOS 3 条 + 性能 27 条 + Logo 4 条补丁都应有文案，当前只有 ' + ids.size + ' 条');
    for (const id of ids) {
        for (const field of ['title', 'why', 'fix']) {
            const key = `betaPatches.${id}.${field}`;
            assert.ok(MESSAGES[key]?.zh && MESSAGES[key]?.en, `${key} 缺中文或英文`);
        }
    }
    const old = globalThis.SillyTavern;
    try {
        globalThis.SillyTavern = { getContext: () => ({ getCurrentLocale: () => 'en-us' }) };
        assert.equal(patchText({ id: 'st-6250-card-replace', title: '中文', why: '中文', fix: '中文' }, 'title'),
            'Character card "Replace / Update" does nothing on iOS');
        globalThis.SillyTavern = { getContext: () => ({ getCurrentLocale: () => 'zh-cn' }) };
        assert.equal(patchText({ id: 'st-6250-card-replace', title: '中文', why: '中文', fix: '中文' }, 'title'),
            '角色卡「替换 / 更新」在 iOS 上没反应');
        assert.equal(patchText({ id: 'future-patch' }, 'title'),
            'betaPatches.future-patch.title', '未知的新补丁要露出缺失 key，不能退回后端中文');
    } finally {
        globalThis.SillyTavern = old;
    }
});

test('补丁文案：本地后端仓库的每个补丁 id 都能在前端找到对应文案（后端目录存在时）', () => {
    const backendRoot = new URL('../../../stmd-server/', import.meta.url);
    if (!existsSync(backendRoot)) return; // 独立 clone 前端时没有后端仓库，跳过
    const backendIds = new Set();
    for (const group of ['ios', 'perf', 'logo']) {
        const groupDir = new URL(`patches/${group}/`, backendRoot);
        if (!existsSync(groupDir)) continue;
        for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            const metaPath = new URL(`${entry.name}/meta.json`, groupDir);
            if (!existsSync(metaPath)) continue;
            const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
            backendIds.add(String(meta.id || entry.name));
        }
    }
    assert.ok(backendIds.size > 0, '找到后端仓库却没有补丁目录？路径可能不对');
    const frontIds = new Set(Object.keys(MESSAGES)
        .filter((key) => key.startsWith('betaPatches.') && key.endsWith('.title'))
        .map((key) => key.slice('betaPatches.'.length, -'.title'.length)));
    assert.deepEqual([...backendIds].sort(), [...frontIds].sort(), '后端补丁 id 和前端 betaPatches 文案 id 不一致：新增/删除补丁时要同步前端文案');
});

test('删除角色提示：只认主世界书，列出其它也关联同一本的卡并排除已删的', () => {
    const withWorld = (world) => ({ data: { extensions: world === undefined ? {} : { world } } });
    const chars = [
        { name: '甲', avatar: 'a.png', ...withWorld('共读') },
        { name: '乙', avatar: 'b.png', ...withWorld('共读') },
        { name: '丙', avatar: 'c.png', ...withWorld('另一本') },
        { name: '丁', avatar: 'd.png', ...withWorld() },
        { name: '乙', avatar: 'e.png', ...withWorld('共读') },
        { name: '', avatar: 'f.png', ...withWorld('共读') },
        { name: '带空格', avatar: 'g.png', ...withWorld(' 共读 ') },
    ];
    assert.equal(worldBookOf(chars[0]), '共读');
    assert.equal(worldBookOf(chars[3]), '');
    assert.equal(worldBookOf(null), '');
    assert.deepEqual(
        otherCardsLinkedToWorld(chars, '共读', ['a.png']).map((c) => c.name),
        ['乙', '乙', 'f.png'],
        '同名卡各自列出，不 trim 世界书名',
    );
    assert.deepEqual(otherCardsLinkedToWorld(chars, '共读', ['a.png', 'b.png', 'e.png', 'f.png']), []);
    assert.deepEqual(otherCardsLinkedToWorld(chars, '不存在', ['a.png']), []);
    assert.deepEqual(otherCardsLinkedToWorld(null, '共读'), []);
});

console.log('Backend.js');

test('逐项开关的折叠子项与源码补丁行同款：两按钮「启用 / 关闭」，不再是 checkbox 标签', () => {
    const html = featureRowHtml({ id: 'x', title: '测试子项', note: '说明', inFold: 'someParent' });
    assert.match(html, /<button type="button" data-fold-toggle-id="x" data-fold-toggle="on">启用<\/button>/);
    assert.match(html, /<button type="button" data-fold-toggle-id="x" data-fold-toggle="off">关闭<\/button>/);
    assert.doesNotMatch(html, /checkbox_label stmd-patch-toggle/);
    assert.match(html, /<input type="checkbox" id="stmd_beta_x_toggle" hidden>/);
});

test('后端记忆：没探测到 = 不可用，不猜', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        assert.equal(Backend.available(), false);
        assert.equal(Backend.available('0.8.14'), false);
        assert.equal(Backend.version(), '');
    });
});

test('后端记忆：note(版本) 之后按最低版本判断', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        Backend.note('0.8.14');
        assert.equal(Backend.version(), '0.8.14');
        assert.equal(Backend.available('0.8.14'), true);
        assert.equal(Backend.available('0.8.15'), false, '版本不够就不能当可用');
        assert.equal(Backend.knownAbsent(), false);
    });
});

test('后端记忆：标记不存在后不再可用，探测成功会清掉标记', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        Backend.note('0.8.14');
        Backend.noteAbsent();
        assert.equal(Backend.knownAbsent(), true);
        assert.equal(Backend.available('0.8.14'), false);
        Backend.note('0.8.14');
        assert.equal(Backend.knownAbsent(), false, '面板探测成功要清掉「不存在」标记');
        assert.equal(Backend.available('0.8.14'), true);
    });
});

test('后端发现：404 = 没有后端，记 7 天不再问', async () => {
    let calls = 0;
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => { calls += 1; return { ok: false, status: 404, json: async () => ({}) }; },
    }, async () => {
        const state = await Backend.discover();
        assert.equal(state.result, 'missing');
        assert.equal(Backend.available(), false);
        assert.equal(Backend.knownAbsent(), true);
        const perRound = Backend.ENDPOINTS.length;
        assert.equal(calls, perRound, '三个端点都会试一遍（都 404 才算没装）');
        await Backend.discover();
        assert.equal(calls, perRound, '缓存期内不该再发请求');
        await Backend.discover({ force: true });
        assert.equal(calls, perRound * 2, 'force 必须真查');
    });
});

test('后端发现：200 记下版本与能力，cap 只认「明确不可用」', async () => {
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => ({
            ok: true, status: 200,
            json: async () => ({ ok: true, version: '0.8.15', capabilities: { settingsCache: { available: false }, avatar: { available: true } } }),
        }),
    }, async () => {
        const state = await Backend.discover();
        assert.equal(state.result, 'ok');
        assert.equal(Backend.version(), '0.8.15');
        assert.equal(Backend.available('0.8.14'), true);
        assert.equal(Backend.cap('settingsCache'), false, '明确 available:false 才判死');
        assert.equal(Backend.cap('avatar'), true);
        assert.equal(Backend.cap('no-such-cap'), true, '老后端没这个字段时不能误伤');
    });
});

test('能力三态：capability() 分得清「没听说过」和「明确不可用」', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        Backend.note('0.8.43', { extClean: { available: false, reason: '这台机器没装可清理的扩展' } });
        assert.equal(Backend.capability('extClean')?.available, false);
        assert.equal(Backend.capability('extClean')?.reason, '这台机器没装可清理的扩展');
        assert.equal(Backend.capability('nope'), null, '没报过要返回 null，留给版本兜底');
        assert.equal(Backend.cap('nope'), true, 'cap() 保持「不知道 = 不判死」');
    });
});

test('能力补全：需要能力门控时，补一次 /status 把能力表填进缓存', async () => {
    const urls = [];
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async (url) => {
            urls.push(String(url));
            if (String(url).endsWith('/status')) {
                return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.8.43', capabilities: { extClean: { available: true } } }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.8.43' }) };
        },
    }, async () => {
        await Backend.discover();
        assert.equal(Backend.capability('extClean'), null, '便宜端点不返回能力表');
        assert.equal(Backend.wantCapabilities(), true, '缺失时应该发起补全');
        await new Promise((resolve) => setTimeout(resolve, 30));
        assert.equal(Backend.capability('extClean')?.available, true, '后台补全的能力表要落进缓存');
        assert.ok(urls.some((url) => url.endsWith('/status')), '应该额外问了一次 /status');
        assert.equal(Backend.wantCapabilities(), false, '已经拿到能力表就不该再补');
    });
});

test('后端发现：网络错 = 暂时不可用，但要 15 分钟后才重试（不是 7 天）', async () => {
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => { throw new Error('offline'); },
    }, async () => {
        const state = await Backend.discover({ retries: 0 });
        assert.equal(state.result, 'error');
        assert.equal(Backend.available(), false);
        assert.equal(Backend.knownAbsent(), false, '网络抖动不能当成「没装后端」');
    });
});

test('后端发现：网络错不再依次试完所有端点（弱网别干等）', async () => {
    let calls = 0;
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => { calls += 1; throw new Error('offline'); },
    }, async () => {
        const state = await Backend.discover({ retries: 0 });
        assert.equal(state.result, 'error');
        assert.equal(calls, 1, '第一个端点网络错就停，不要每个端点各等一次超时');
    });
});

test('探测：能力接口返回 JSON 404 不能把整个后端标成不存在', async () => {
    const documentStub = { querySelector: () => null, getElementById: () => null };
    await withGlobals({ localStorage: fakeStorage(), document: documentStub }, async () => {
        Backend.setMode('installed');
        const saved = BetaModule.fetchJson;
        BetaModule._env = { viaProxy: true };
        BetaModule.fetchJson = async () => ({ status: 404, body: { ok: false, reason: 'no-backup-dir' } });
        try {
            await BetaModule.probe({ id: 'backupPrune', title: '备份', probePath: '/backups/status' });
            assert.equal(Backend.knownAbsent(), false, '只是这个能力不可用，不是没装后端');
        } finally {
            BetaModule.fetchJson = saved;
            BetaModule._env = null;
        }
    });
});

test('探测：纯前端功能不去请求后端（不会打 /undefined）', async () => {
    const documentStub = { querySelector: () => null, getElementById: () => null };
    await withGlobals({ localStorage: fakeStorage(), document: documentStub }, async () => {
        const saved = BetaModule.fetchJson;
        let calls = 0;
        BetaModule.fetchJson = async () => { calls += 1; return { status: 200, body: {} }; };
        try {
            await BetaModule.probe({ id: 'frontOnly', backend: false, title: '前端' });
            assert.equal(calls, 0, '纯前端功能不该发请求');
            assert.equal(BetaModule.stateOf('frontOnly').state, 'ready');
        } finally {
            BetaModule.fetchJson = saved;
        }
    });
});

test('探测：自定义 probe 返回 404 不能把整个后端标成不存在', async () => {
    const documentStub = { querySelector: () => null, getElementById: () => null };
    await withGlobals({ localStorage: fakeStorage(), document: documentStub }, async () => {
        Backend.setMode('installed');
        BetaModule._env = { viaProxy: true };
        try {
            await BetaModule.probe({
                id: 'custom404',
                title: 'x',
                probePath: '/api/ping',
                probe: async () => ({ status: 404, body: {} }),
                interpret: () => ({ state: 'bad' }),
            });
            assert.equal(Backend.knownAbsent(), false, '只是自定义探测失败，不是没装后端');
        } finally {
            BetaModule._env = null;
        }
    });
});

test('探测：记版本时不能清掉已发现的能力表', async () => {
    const documentStub = { querySelector: () => null, getElementById: () => null };
    await withGlobals({ localStorage: fakeStorage(), document: documentStub }, async () => {
        Backend.setMode('installed');
        Backend.note('0.8.18', { settingsCache: { available: false } });
        assert.equal(Backend.cap('settingsCache'), false);
        const saved = BetaModule.fetchJson;
        BetaModule._env = { viaProxy: true };
        BetaModule.fetchJson = async () => ({ status: 200, body: { ok: true, version: '0.8.19' } });
        try {
            await BetaModule.probe({ id: 'probeOnly', title: 'x', probePath: '/health' });
            assert.equal(Backend.version(), '0.8.19');
            assert.equal(Backend.cap('settingsCache'), false, 'caps 不能被清空成「全都可用」');
        } finally {
            BetaModule.fetchJson = saved;
            BetaModule._env = null;
        }
    });
});

test('探测：同一轮里两个功能共用同一个探测路径只发一次请求', async () => {
    const documentStub = { querySelector: () => null, getElementById: () => null };
    await withGlobals({ localStorage: fakeStorage(), document: documentStub }, async () => {
        const saved = BetaModule.fetchJson;
        let calls = 0;
        BetaModule._env = { viaProxy: true };
        BetaModule.fetchJson = async () => {
            calls += 1;
            return { status: 200, body: { ok: true, version: '0.8.19' } };
        };
        BetaModule._probeRound = new Map();
        try {
            await Promise.all([
                BetaModule.probe({ id: 'sameA', title: 'a', probePath: '/api/plugins/tavern-tools/status' }),
                BetaModule.probe({ id: 'sameB', title: 'b', probePath: '/api/plugins/tavern-tools/status' }),
            ]);
            assert.equal(calls, 1, '同一轮只该打一次');
        } finally {
            BetaModule.fetchJson = saved;
            BetaModule._env = null;
            BetaModule._probeRound = null;
        }
    });
});

test('后端发现：便宜端点 404 时自动换下一个（/env → /health）', async () => {
    const seen = [];
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async (url) => {
            seen.push(String(url));
            if (String(url).includes('/env')) return { ok: false, status: 404, json: async () => ({}) };
            return { ok: true, status: 200, json: async () => ({ ok: true, version: '0.8.17' }) };
        },
    }, async () => {
        const state = await Backend.discover();
        assert.equal(state.result, 'ok');
        assert.equal(state.version, '0.8.17');
        assert.equal(state.via, '/api/plugins/tavern-tools/health');
        assert.equal(seen.length, 2);
    });
});

console.log('FeatureHost.js');

test('模块挂载：没后端时前端模块照常，后端模块不接管', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({ id: 'front', isEnabled: () => true, mount: () => calls.push('front+'), unmount: () => calls.push('front-') });
    FeatureHost.registerFeature({
        id: 'back', needs: { minVersion: '0.8.14', cap: 'settingsCache' }, isEnabled: () => true,
        mount: () => calls.push('back+'), unmount: () => calls.push('back-'),
    });
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    }, async () => {
        Backend.setMode('installed');
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['front+'], '没后端时后端模块一次都不能挂');
        assert.deepEqual(FeatureHost.mountedIds(), ['front']);
    });
});

test('模块挂载：有后端且能力可用时，挂上后端模块', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({
        id: 'back', needs: { minVersion: '0.8.14', cap: 'settingsCache' }, isEnabled: () => true,
        mount: () => calls.push('back+'), unmount: () => calls.push('back-'),
    });
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ version: '0.8.15', capabilities: { settingsCache: { available: true } } }) }),
    }, async () => {
        Backend.setMode('installed');
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['back+']);
    });
});

test('模块挂载：用户关掉 / 能力被后端标为不可用 → 卸载', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    let on = true;
    FeatureHost.registerFeature({
        id: 'back', needs: { minVersion: '0.8.14', cap: 'settingsCache' }, isEnabled: () => on,
        mount: () => calls.push('+'), unmount: () => calls.push('-'),
    });
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ version: '0.8.15', capabilities: { settingsCache: { available: true } } }) }),
    }, async () => {
        Backend.setMode('installed');
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['+']);
        on = false;
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['+', '-'], '用户关掉要真的摘掉');
    });
    FeatureHost.resetFeatures();
});

test('后端模式：默认纯前端；之前发现过后端的视为已安装', async () => {
    await withGlobals({ localStorage: fakeStorage() }, () => {
        assert.equal(Backend.mode(), 'none', '默认不探测');
    });
    await withGlobals({
        localStorage: fakeStorage({ 'stmd.backend.v2': JSON.stringify({ version: '0.8.16', caps: {}, checkedAt: 1, absentUntil: 0, result: 'ok' }) }),
    }, () => {
        assert.equal(Backend.mode(), 'installed', '老用户升级后不能突然被关掉');
    });
});

test('后端模式：切换持久化；切到纯前端会清掉发现缓存', async () => {
    const storage = fakeStorage();
    await withGlobals({ localStorage: storage }, () => {
        Backend.setMode('installed');
        assert.equal(storage.getItem('stmd.backend.mode'), 'installed');
        localStorage.setItem('stmd.backend.v2', JSON.stringify({ version: '0.8.16', caps: {}, checkedAt: 1, absentUntil: 0, result: 'ok' }));
        Backend.setMode('none');
        assert.equal(storage.getItem('stmd.backend.mode'), 'none');
        assert.equal(localStorage.getItem('stmd.backend.v2'), null, '切回纯前端要像没发现过一样');
    });
});

test('模块挂载：mount 失败要拆干净、不标记已挂，下一次还能重试', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    let attempts = 0;
    FeatureHost.registerFeature({
        id: 'flaky',
        isEnabled: () => true,
        mount: () => {
            attempts += 1;
            calls.push('+');
            if (attempts === 1) throw new Error('boom');
        },
        unmount: () => calls.push('-'),
    });
    await withGlobals({ localStorage: fakeStorage() }, async () => {
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['+', '-'], '同步抛错后要尝试移除半挂的资源');
        assert.deepEqual(FeatureHost.mountedIds(), [], '失败不能标记成已挂');
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['+', '-', '+'], '下一次必须重试');
        assert.deepEqual(FeatureHost.mountedIds(), ['flaky']);
    });
    FeatureHost.resetFeatures();
});

test('模块挂载：mount 异步 reject 也不能算挂上', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({
        id: 'asyncFlaky',
        isEnabled: () => true,
        mount: async () => { calls.push('+'); throw new Error('async boom'); },
        unmount: () => calls.push('-'),
    });
    await withGlobals({ localStorage: fakeStorage() }, async () => {
        await FeatureHost.applyFeatures();
        assert.deepEqual(calls, ['+', '-']);
        assert.deepEqual(FeatureHost.mountedIds(), []);
    });
    FeatureHost.resetFeatures();
});

test('模块挂载：前台重挂不再重新探测后端', async () => {
    FeatureHost.resetFeatures();
    let calls = 0;
    FeatureHost.registerFeature({ id: 'back', needs: { minVersion: '0.8.14' }, isEnabled: () => true, mount: () => {}, unmount: () => {} });
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ version: '0.8.18' }) }; },
    }, async () => {
        Backend.setMode('installed');
        await FeatureHost.applyFeatures();
        assert.ok(calls >= 1);
        const first = calls;
        await FeatureHost.applyFeatures({ discover: false });
        assert.equal(calls, first, '前台重挂不能重新探测后端');
        assert.deepEqual(FeatureHost.mountedIds(), ['back']);
    });
    FeatureHost.resetFeatures();
});

test('模块挂载：用户选「未安装」时一个请求都不发，后端模块也不挂', async () => {
    FeatureHost.resetFeatures();
    let calls = 0;
    FeatureHost.registerFeature({ id: 'back', needs: { minVersion: '0.8.14' }, isEnabled: () => true, mount: () => {}, unmount: () => {} });
    await withGlobals({
        localStorage: fakeStorage(),
        fetch: async () => { calls += 1; return { ok: true, status: 200, json: async () => ({ version: '0.8.16' }) }; },
    }, async () => {
        await FeatureHost.applyFeatures();
        assert.equal(calls, 0, '纯前端模式不能探测');
        assert.deepEqual(FeatureHost.mountedIds(), []);
    });
    FeatureHost.resetFeatures();
});

test('能力优先：后端明确说没有这项能力时，版本再新也不挂', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({
        id: 'capOff',
        needs: { minVersion: '0.8.1', cap: 'extClean' },
        isEnabled: () => true,
        mount: () => calls.push('on'),
        unmount: () => calls.push('off'),
    });
    await withGlobals({ localStorage: fakeStorage() }, async () => {
        Backend.setMode('installed');
        Backend.note('0.8.43', { extClean: { available: false, reason: '没有可清理的扩展' } });
        await FeatureHost.applyFeatures({ discover: false });
        assert.deepEqual(calls, [], '能力明确不可用 → 不挂');
        Backend.note('0.8.43', { extClean: { available: true } });
        await FeatureHost.applyFeatures({ discover: false });
        assert.deepEqual(calls, ['on'], '能力可用 → 挂上');
    });
    FeatureHost.resetFeatures();
});

test('能力优先：后端报能力可用时，版本门槛不再是硬条件', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({
        id: 'capNew',
        needs: { minVersion: '9.9.9', cap: 'generation' },
        isEnabled: () => true,
        mount: () => calls.push('on'),
        unmount: () => calls.push('off'),
    });
    await withGlobals({ localStorage: fakeStorage() }, async () => {
        Backend.setMode('installed');
        Backend.note('0.8.43', { generation: { available: true } });
        await FeatureHost.applyFeatures({ discover: false });
        assert.deepEqual(calls, ['on'], '能力说可用就信后端，不再被一个过时的版本号卡住');
    });
    FeatureHost.resetFeatures();
});

test('版本兜底：后端没报这条能力时仍然看版本（老后端不能误伤也不能放行）', async () => {
    FeatureHost.resetFeatures();
    const calls = [];
    FeatureHost.registerFeature({
        id: 'oldBackend',
        needs: { minVersion: '9.9.9', cap: 'generation' },
        isEnabled: () => true,
        mount: () => calls.push('on'),
        unmount: () => {},
    });
    await withGlobals({ localStorage: fakeStorage() }, async () => {
        Backend.setMode('installed');
        Backend.note('0.8.43', {});   // 老后端：capabilities 里没有这一项
        await FeatureHost.applyFeatures({ discover: false });
        assert.deepEqual(calls, [], '没报能力 → 退回版本判断，版本不够就不挂');
    });
    FeatureHost.resetFeatures();
});

console.log('SettingsPersist.js');

test('设置跨会话复用：没探测到后端时一个请求都不发（没装后端的人不该看到 404）', async () => {
    const calls = [];
    const registered = [];
    await withGlobals({
        localStorage: fakeStorage(),
        isSecureContext: true,
        navigator: { serviceWorker: { getRegistrations: async () => [], register: async (url) => { registered.push(url); return {}; } } },
        fetch: async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true, hash: 'x' }) }; },
    }, async () => { await SettingsPersist.init(); });
    assert.deepEqual(calls, [], '不知道后端在不在时不能探测');
    assert.deepEqual(registered, []);
});

test('设置跨会话复用：后端版本过旧（0.8.13）也不探测、不注册', async () => {
    const calls = [];
    const registered = [];
    await withGlobals({
        localStorage: fakeStorage({ 'stmd.backend.v1': JSON.stringify({ version: '0.8.13', absentUntil: 0, at: 1 }) }),
        isSecureContext: true,
        navigator: { serviceWorker: { getRegistrations: async () => [], register: async (url) => { registered.push(url); return {}; } } },
        fetch: async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true, hash: 'x' }) }; },
    }, async () => { await SettingsPersist.init(); });
    assert.deepEqual(calls, [], '旧后端没有 /settings/hash，不该去撞 404');
    assert.deepEqual(registered, []);
});

test('设置跨会话复用：默认开，手动关掉后记住，再开恢复', async () => {
    const storage = fakeStorage();
    await withGlobals({ localStorage: storage }, async () => {
        assert.equal(SettingsPersist.enabled(), true, '默认开启');
        await SettingsPersist.setEnabled(false);
        assert.equal(SettingsPersist.enabled(), false, '关掉要写进 localStorage');
        await SettingsPersist.setEnabled(true);
        assert.equal(SettingsPersist.enabled(), true, '再开恢复');
    });
});

test('设置跨会话复用：后端在但 hash 接口 404（更老的后端）时不注册', async () => {
    const registered = [];
    await withGlobals({
        localStorage: fakeStorage(),
        isSecureContext: true,
        navigator: {
            serviceWorker: {
                getRegistrations: async () => [],
                register: async (url, options) => { registered.push({ url, options }); return {}; },
            },
        },
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    }, async () => {
        Backend.note('0.8.14');
        await SettingsPersist.init();
    });
    assert.equal(registered.length, 0, '后端没有这条路由时不该在控制台刷 404');
});

test('设置跨会话复用：后端在时用整站 scope + updateViaCache=none 注册', async () => {
    const registered = [];
    const storage = fakeStorage();
    await withGlobals({
        localStorage: storage,
        isSecureContext: true,
        navigator: {
            serviceWorker: {
                getRegistrations: async () => [],
                register: async (url, options) => { registered.push({ url, options }); return {}; },
            },
        },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, hash: 'abc123' }) }),
    }, async () => {
        Backend.note('0.8.14');
        await SettingsPersist.init();
    });
    assert.equal(registered.length, 1);
    assert.equal(registered[0].url, '/api/plugins/tavern-tools/sw.js');
    assert.equal(registered[0].options.scope, '/', '要控制整站，否则拦不到 settings/get');
    assert.equal(registered[0].options.updateViaCache, 'none', '脚本更新不能被 HTTP 缓存挡住');
});

test('设置跨会话复用：非安全上下文（http 直连）不注册', async () => {
    const registered = [];
    await withGlobals({
        localStorage: fakeStorage(),
        isSecureContext: false,
        navigator: {
            serviceWorker: {
                getRegistrations: async () => [],
                register: async (url, options) => { registered.push({ url, options }); return {}; },
            },
        },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, hash: 'abc' }) }),
    }, async () => { await SettingsPersist.init(); });
    assert.equal(registered.length, 0);
});

test('设置跨会话复用：关掉开关 = 只注销自己的 SW + 只清自己的缓存', async () => {
    const unregistered = [];
    const deleted = [];
    await withGlobals({
        localStorage: fakeStorage({ 'stmd.settingsPersist.enabled': '0' }),
        isSecureContext: true,
        navigator: {
            serviceWorker: {
                getRegistrations: async () => [
                    { scriptURL: 'https://h/api/plugins/tavern-tools/sw.js', unregister: async () => { unregistered.push('ours'); return true; } },
                    { scriptURL: 'https://h/some-other-sw.js', unregister: async () => { unregistered.push('other'); return true; } },
                ],
                register: async () => { throw new Error('关掉时不应注册'); },
            },
        },
        caches: {
            keys: async () => ['stmd-settings-v1', 'unrelated-cache'],
            delete: async (name) => { deleted.push(name); return true; },
        },
    }, async () => { await SettingsPersist.init(); });
    assert.deepEqual(unregistered, ['ours'], '别注销别的 Service Worker');
    assert.deepEqual(deleted, ['stmd-settings-v1']);
});

console.log('Beta.js 运行环境');

test('环境检测：标了 requiresProxy 的功能在直连时被拦住', () => {
    const feature = { id: 'x', requiresProxy: true };
    assert.match(blockedByEnv(feature, { viaProxy: false }), /仅反代访问可用/);
    assert.equal(blockedByEnv(feature, { viaProxy: true }), '');
});

test('环境检测：requiresDirect 在反代时被拦住', () => {
    const feature = { id: 'y', requiresDirect: true };
    assert.match(blockedByEnv(feature, { viaProxy: true }), /仅直连可用/);
    assert.equal(blockedByEnv(feature, { viaProxy: false }), '');
});

test('环境检测：没探测到环境时不拦（避免误伤）', () => {
    assert.equal(blockedByEnv({ id: 'z', requiresProxy: true }, null), '');
    assert.equal(blockedByEnv({ id: 'w' }, { viaProxy: false }), '');
});

test('补丁冲突：逐文件输入 1/2/3；1 带 replaceExternal、3 带 skipExternal、2 停止不重试', async () => {
    const calls = [];
    const savedFetch = BetaModule.fetchJson;
    const savedProbe = BetaModule.probe;
    const feature = { id: 'conflictTest', title: '冲突测试' };
    const action = {
        label: '开启补丁',
        path: '/api/plugins/tavern-tools/patches/mode',
        method: 'POST',
        body: { mode: 'materialized' },
    };
    let answers = ['1', '3'];
    try {
        await withGlobals({
            document: { querySelector: () => null, getElementById: () => null },
            window: { prompt: () => answers.shift() },
        }, async () => {
            BetaModule.probe = async () => {};
            BetaModule.fetchJson = async (_path, init) => {
                calls.push(JSON.parse(init.body || '{}'));
                if (calls.length === 1) {
                    return {
                        status: 409,
                        body: {
                            ok: false,
                            conflicts: [{ target: 'public/script.js' }, { target: 'public/other.js' }],
                            errors: [{ target: 'public/script.js', reason: 'modified-externally' }],
                        },
                    };
                }
                return { status: 200, body: { ok: true } };
            };
            await BetaModule.runAction(feature, action);
            assert.equal(calls.length, 2, '逐项选择后应带两个清单重试一次');
            assert.deepEqual(calls[1].replaceExternal, ['public/script.js']);
            assert.deepEqual(calls[1].skipExternal, ['public/other.js']);
            assert.deepEqual(calls[1].mode, 'materialized', '重试必须沿用原动作参数');

            calls.length = 0;
            answers = ['2'];
            await BetaModule.runAction(feature, action);
            assert.equal(calls.length, 1, '选 2 后不能再次请求或替换');
            assert.equal(calls[0].replaceExternal, undefined);
        });
    } finally {
        BetaModule.fetchJson = savedFetch;
        BetaModule.probe = savedProbe;
    }
});

test('补丁冲突：无效输入重问当前文件；取消等同 2，不写入', async () => {
    const seen = [];
    let result = null;
    const answers = ['9', '3', null];
    await withGlobals({
        window: { prompt: (text) => { seen.push(text); return answers.shift(); } },
    }, async () => {
        result = await BetaModule.askConflictDecisions(['a.js']);
        assert.deepEqual(result, { replaceTargets: [], skipTargets: ['a.js'] });
    });
    assert.equal(seen.length, 2, '无效输入应重问同一个文件');
    assert.ok(seen.every((text) => text.includes('1 是') && text.includes('2 否') && text.includes('3 跳过并继续')));

    answers.push(null);
    await withGlobals({ window: { prompt: () => null } }, async () => {
        result = await BetaModule.askConflictDecisions(['a.js']);
        assert.equal(result, null, '取消（等价 2 否）必须停止本次补丁应用');
    });
});

test('更新后对账：先查预算建了补丁，再更新、对账；3=跳过并继续，1=备份替换', async () => {
    const calls = [];
    const savedFetch = BetaModule.fetchJson;
    const savedWait = BetaModule.waitForRestart;
    const savedProbe = BetaModule.probe;
    const savedRender = BetaModule.renderLine;
    const feature = { id: 'selfUpdate', title: '更新' };
    const action = {
        label: '立即更新', path: '/api/plugins/tavern-tools/update', method: 'POST',
        body: { dryRun: false, restart: true }, reconcilePatchesAfterRestart: true, timeoutMs: 123456,
    };
    const answers = ['3', '1'];
    try {
        await withGlobals({
            document: { querySelector: () => null, getElementById: () => null },
            window: { confirm: () => true, prompt: () => answers.shift() },
        }, async () => {
            let reconcileCount = 0;
            BetaModule.probe = async () => {};
            BetaModule.renderLine = () => {};
            BetaModule.waitForRestart = async () => true;
            BetaModule.fetchJson = async (url, init) => {
                calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(init.body) : null, timeoutMs: init?.timeoutMs });
                if (url.endsWith('/patches/mode')) return { status: 200, body: { ok: true, summary: { patched: 2 } } };
                if (url.endsWith('/update')) return { status: 200, body: { ok: true, restarting: true } };
                if (url.endsWith('/patches/reconcile')) {
                    reconcileCount += 1;
                    if (reconcileCount === 1) return { status: 409, body: { ok: false, conflicts: [{ target: 'a.js' }] } };
                    if (reconcileCount === 2) return { status: 409, body: { ok: false, conflicts: [{ target: 'b.js' }] } };
                    return { status: 200, body: { ok: true, changed: ['a.js'], skippedExternal: [{ target: 'b.js' }] } };
                }
                throw new Error(`unexpected url ${url}`);
            };
            await BetaModule.runAction(feature, action);
            assert.equal(calls[0].url, '/api/plugins/tavern-tools/patches/mode');
            assert.equal(calls[1].url, '/api/plugins/tavern-tools/update');
            assert.equal(calls[1].timeoutMs, 123456, '动作上的 timeoutMs 必须传给 fetchJson');
            assert.equal(calls.filter((c) => c.url.endsWith('/patches/reconcile')).length, 3);
            const retries = calls.filter((c) => c.url.endsWith('/patches/reconcile')).slice(1);
            assert.deepEqual(retries[0].body, { replaceExternal: [], skipExternal: ['a.js'] });
            assert.deepEqual(retries[1].body, { replaceExternal: ['b.js'], skipExternal: [] });
        });
    } finally {
        BetaModule.fetchJson = savedFetch;
        BetaModule.waitForRestart = savedWait;
        BetaModule.probe = savedProbe;
        BetaModule.renderLine = savedRender;
    }
});

test('更新后对账：原来没物化补丁就不自动应用；选 2 则停止重试', async () => {
    const calls = [];
    const savedFetch = BetaModule.fetchJson;
    const savedWait = BetaModule.waitForRestart;
    const savedProbe = BetaModule.probe;
    const savedRender = BetaModule.renderLine;
    const feature = { id: 'selfUpdate', title: '更新' };
    const action = {
        label: '立即更新', path: '/api/plugins/tavern-tools/update', method: 'POST',
        body: { dryRun: false, restart: true }, reconcilePatchesAfterRestart: true,
    };
    try {
        await withGlobals({
            document: { querySelector: () => null, getElementById: () => null },
            window: { prompt: () => '2' },
        }, async () => {
            BetaModule.probe = async () => {};
            BetaModule.renderLine = () => {};
            BetaModule.waitForRestart = async () => true;
            let modePatched = 0;
            BetaModule.fetchJson = async (url, init) => {
                calls.push(url);
                if (url.endsWith('/patches/mode')) return { status: 200, body: { ok: true, summary: { patched: modePatched } } };
                if (url.endsWith('/update')) return { status: 200, body: { ok: true, restarting: true } };
                if (url.endsWith('/patches/reconcile')) return { status: 409, body: { ok: false, conflicts: [{ target: 'a.js' }] } };
                throw new Error(`unexpected url ${url}`);
            };
            await BetaModule.runAction(feature, action);
            assert.ok(!calls.some((u) => u.endsWith('/patches/reconcile')), '未物化补丁时不能自动应用');

            calls.length = 0;
            modePatched = 1;
            await BetaModule.runAction(feature, action);
            const reconciles = calls.filter((u) => u.endsWith('/patches/reconcile'));
            assert.equal(reconciles.length, 1, '选 2 后不能再写补丁或重试');
        });
    } finally {
        BetaModule.fetchJson = savedFetch;
        BetaModule.waitForRestart = savedWait;
        BetaModule.probe = savedProbe;
        BetaModule.renderLine = savedRender;
    }
});

test('更新后文案：0 个补丁文件只说更新完成，有补丁才报数量；src 需重启', async () => {
    const savedFetch = BetaModule.fetchJson;
    const savedProbe = BetaModule.probe;
    const savedRender = BetaModule.renderLine;
    const lines = [];
    try {
        BetaModule.probe = async () => {};
        BetaModule.renderLine = (_feature, text) => { lines.push(text); };
        const cases = [
            [[], '更新完成，刷新页面即可生效。'],
            [['public/script.js'], '更新完成，更新了 1 个补丁文件，刷新页面即可生效。'],
            [['public/script.js', 'src/endpoints/chats.js'],
                '更新完成，更新了 2 个补丁文件；包含服务端补丁，需要重启酒馆后刷新页面才生效。'],
        ];
        for (const [changed, expected] of cases) {
            BetaModule.fetchJson = async () => ({ status: 200, body: { ok: true, changed, skippedExternal: [] } });
            await BetaModule.reconcilePatchesAfterUpdate({ id: 'selfUpdate' }, '');
            assert.equal(lines.pop(), expected);
        }
    } finally {
        BetaModule.fetchJson = savedFetch;
        BetaModule.probe = savedProbe;
        BetaModule.renderLine = savedRender;
    }
});

test('面板卸载：先只读预检并显示保留文件；默认保留备份，彻底删除需再次确认', async () => {
    const calls = [];
    const savedFetch = BetaModule.fetchJson;
    const button = { disabled: false };
    const note = { textContent: '' };
    const confirms = [];
    let confirmAnswers = [];
    try {
        await withGlobals({
            document: { getElementById: (id) => (id.endsWith('_note') ? note : id.endsWith('_uninstall') ? button : null) },
            window: { confirm: (text) => { confirms.push(text); return confirmAnswers.shift(); } },
        }, async () => {
            let preflight = {
                status: 200,
                body: {
                    ok: true, restored: ['a.js'],
                    skippedExternal: [{ target: 'b.js', source: 'external' }],
                    controlSync: { offline: true, localVersion: '0.8.64' },
                },
            };
            BetaModule.fetchJson = async (url, init) => {
                calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
                if (url.endsWith('/uninstall/preflight')) return preflight;
                if (url.endsWith('/uninstall')) return { status: 200, body: { ok: true, uninstalled: true, restarting: false, purged: calls.at(-1).body.purge } };
                throw new Error(`unexpected url ${url}`);
            };

            confirmAnswers = [true, false]; // 继续卸载，但保留备份
            await BetaModule.uninstallBackend();
            assert.equal(calls.length, 2);
            assert.ok(calls[0].url.endsWith('/uninstall/preflight'));
            assert.equal(calls[0].body.purge, undefined, '预检必须只读，不带 purge');
            assert.ok(calls[1].url.endsWith('/uninstall'));
            assert.equal(calls[1].body.purge, false, '第二次确认取消 = 默认保留备份');
            assert.ok(confirms[0].includes('b.js') && confirms[0].includes('原样保留'), '确认前必须列出保留文件');
            assert.ok(confirms[0].includes('现有的卸载器') && confirms[0].includes('0.8.64'), '离线用本地脚本要告知用户');
            assert.match(note.textContent, /保留/);

            calls.length = 0; confirms.length = 0; button.disabled = false; note.textContent = '';
            confirmAnswers = [true, true]; // 继续卸载，并明确选择彻底删除
            await BetaModule.uninstallBackend();
            assert.equal(calls[1].body.purge, true);
            assert.match(note.textContent, /删除/);

            calls.length = 0; confirms.length = 0; button.disabled = false; note.textContent = '';
            preflight = { status: 409, body: { ok: false, reason: 'missing-backup', errors: [{ target: 'a.js', reason: 'missing-backup' }] } };
            await BetaModule.uninstallBackend();
            assert.equal(calls.length, 1, '预检不通过绝对不能调用真卸载');
            assert.equal(confirms.length, 0, '预检不通过不应再问确认');
            assert.match(note.textContent, /预检未通过.*没有卸载任何东西/);

            calls.length = 0; confirms.length = 0; button.disabled = false; note.textContent = '';
            preflight = { status: 404, body: { ok: false } };
            await BetaModule.uninstallBackend();
            assert.equal(calls.length, 1, '旧后端不支持预检时不能回退到旧卸载接口');
            assert.equal(confirms.length, 0);
            assert.match(note.textContent, /预检接口/);
        });
    } finally {
        BetaModule.fetchJson = savedFetch;
    }
});

test('头像优化已并入主插件：动作走新路径，检查未同步/重建失败都给具体提示', () => {
    const avatar = BETA_FEATURES.find((feature) => feature.id === 'avatar');
    assert.ok(avatar);
    const paths = avatar.actions.map((action) => action.path);
    assert.ok(paths.includes('/api/plugins/tavern-tools/avatar/check'));
    assert.ok(paths.includes('/api/plugins/tavern-tools/avatar/rebuild'));
    assert.ok(!paths.some((item) => item.includes('/api/plugins/tavern-avatar/')));
    const synced = avatar.formatResult({ ok: true, synced: false, output: 'OUT OF SYNC: 3 card(s)' });
    assert.match(synced, /检查/);
    assert.match(synced, /重建派生图/);
    assert.match(avatar.formatResult({ ok: false, output: 'missing PIL' }), /重建失败.*missing PIL/);
    assert.match(avatar.formatResult({ ok: true, output: 'done' }), /重建完成/);
    assert.match(avatar.note, /0\.8\.70/);
});

console.log('PhoneContacts.js');

test('翻设备：本轮已调用过工具 → 续写请求保留 tools，只把 tool_choice 设为 none', () => {
    const original = globalThis.SillyTavern;
    try {
        const tools = [{ type: 'function', function: { name: 'read_player_device_contents' } }];
        const chat = [
            { is_user: true, extra: {} },
            { is_user: false, extra: { tool_invocations: [{ name: 'read_player_device_contents' }] } },
        ];
        globalThis.SillyTavern = { getContext: () => ({ chat }) };
        assert.equal(PhoneContactsModule.hasCalledInCurrentTurn(), true);

        const data = { tools: structuredClone(tools), tool_choice: 'auto' };
        assert.equal(PhoneContactsModule.applyToolChoiceGuard(data), true);
        assert.equal(data.tool_choice, 'none');
        assert.equal(data.tools.length, 1, '工具声明必须保留：撤掉它会让部分渠道的续写请求卡住');

        chat.push({ is_user: true, extra: {} });
        assert.equal(PhoneContactsModule.hasCalledInCurrentTurn(), false, '用户下一句话开始后要重新允许调用');
        const next = { tools: structuredClone(tools), tool_choice: 'auto' };
        assert.equal(PhoneContactsModule.applyToolChoiceGuard(next), false);
        assert.equal(next.tool_choice, 'auto');
    } finally {
        if (original === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = original;
    }
});

test('翻设备：没调用过 / 没有本工具声明时不动 tool_choice', () => {
    const original = globalThis.SillyTavern;
    try {
        const tools = [{ type: 'function', function: { name: 'read_player_device_contents' } }];
        const chat = [{ is_user: true, extra: {} }];
        globalThis.SillyTavern = { getContext: () => ({ chat }) };
        const fresh = { tools: structuredClone(tools), tool_choice: 'auto' };
        assert.equal(PhoneContactsModule.applyToolChoiceGuard(fresh), false);
        assert.equal(fresh.tool_choice, 'auto');

        chat.push({ is_user: false, extra: { tool_invocations: [{ name: 'read_player_device_contents' }] } });
        const otherTool = { tools: [{ type: 'function', function: { name: 'some_other_tool' } }], tool_choice: 'auto' };
        assert.equal(PhoneContactsModule.applyToolChoiceGuard(otherTool), false);
        assert.equal(otherTool.tool_choice, 'auto');
    } finally {
        if (original === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = original;
    }
});

test('翻设备：工具调用轮可折叠 —— 空正文的中间助手 + 只含本工具的系统记录', () => {
    const chat = [
        { is_user: true, mes: '看看你手机' },
        { mes: '', extra: { reasoning: '查看设备思维链' } },
        {
            is_system: true,
            mes: '<details>Tool calls</details>',
            extra: { tool_invocations: [{ name: 'read_player_device_contents', result: '{}' }] },
        },
    ];
    const round = PhoneContactsModule.findPhoneToolRound(chat);
    assert.ok(round, '这一轮应该可折叠');
    assert.equal(round.prevIdx, 1);
    assert.equal(round.toolIdx, 2);
    assert.equal(round.prevMessage, chat[1]);
    assert.equal(round.toolMessage, chat[2]);
});

test('翻设备：工具调用前已有正文 / 混了别的工具 / 尾部不是工具记录 → 不折叠', () => {
    const chat = [
        { is_user: true, mes: '看看你手机' },
        { mes: '我先看看……', extra: { reasoning: '查看设备思维链' } },
        { is_system: true, mes: '<details>Tool calls</details>', extra: { tool_invocations: [{ name: 'read_player_device_contents' }] } },
    ];
    assert.equal(PhoneContactsModule.findPhoneToolRound(chat), null, '有正文的中间楼层不能删');

    chat[1].mes = '';
    chat[2].extra.tool_invocations.push({ name: 'some_other_tool' });
    assert.equal(PhoneContactsModule.findPhoneToolRound(chat), null, '混了别的工具就不能整条删');

    chat[2].extra.tool_invocations.pop();
    chat.push({ mes: '最终回复', extra: {} });
    assert.equal(PhoneContactsModule.findPhoneToolRound(chat), null, '最终回复已经在尾部时不是待处理状态');
});

test('翻设备：恢复被暂时藏起来的中间楼层，并移除提示元素', () => {
    let removed = false;
    const hidden = { style: { display: 'none' } };
    PhoneContactsModule._pendingCollapse = {
        chatId: 'c', prevMessage: {}, toolMessage: {}, hint: { remove() { removed = true; } },
        hiddenElements: [hidden],
    };
    PhoneContactsModule.restorePendingRound();
    assert.equal(hidden.style.display, '');
    assert.equal(removed, true);
    assert.equal(PhoneContactsModule._pendingCollapse, null);
});

test('翻设备：常驻提示贴在最终回复的 extra 上，正文不变、不另占一楼', () => {
    const message = { mes: '最终回复', extra: { reasoning: 'x' } };
    const hintText = PhoneContactsModule.buildCheckingHintText('竺言蹊');
    assert.equal(hintText, '竺言蹊正在翻看你的设备……');
    assert.equal(attachInlineToolHint(message, hintText, 'stmdPhoneHint'), true);
    assert.equal(message.mes, '最终回复', '不能改最终回复的正文');
    assert.equal(message.extra.stmdToolHint, hintText);
    assert.equal(message.extra.stmdPhoneHint, true);
});

console.log('ChatRecords.js');

test('调用频率：至少隔 X 楼；0 = 不限制；两类标记都认', () => {
    const chat = [{ mes: '' }, { mes: '' }, { mes: '' }, { mes: '' }, { mes: '' }];
    chat[1].extra = { stmdPhoneHint: true };
    assert.equal(isCooldownSatisfied(chat, { toolName: 'x', hintFlag: 'stmdPhoneHint', cooldownFloors: 4 }), true, '5-1=4 楼，刚好放行');
    assert.equal(isCooldownSatisfied(chat, { toolName: 'x', hintFlag: 'stmdPhoneHint', cooldownFloors: 5 }), false, '差 4 楼时还不能看');
    assert.equal(isCooldownSatisfied(chat, { toolName: 'x', hintFlag: 'stmdPhoneHint', cooldownFloors: 0 }), true, '0 = 不限制');

    const invocationChat = [{ mes: '' }, { mes: '', extra: { tool_invocations: [{ name: 'read_user_chat_history' }] } }];
    assert.equal(isCooldownSatisfied(invocationChat, {
        toolName: 'read_user_chat_history', hintFlag: 'stmdChatRecordHint', cooldownFloors: 2,
    }), false, '工具结果还在（同一轮）时也要认出来');
    invocationChat.push({ mes: '' });
    assert.equal(isCooldownSatisfied(invocationChat, {
        toolName: 'read_user_chat_history', hintFlag: 'stmdChatRecordHint', cooldownFloors: 2,
    }), true);
    assert.equal(isCooldownSatisfied([{ mes: '' }], {
        toolName: 'read_user_chat_history', hintFlag: 'stmdChatRecordHint', cooldownFloors: 999,
    }), true, '从没调用过不受限制');
});

test('翻聊天记录：可折叠的一轮能取出目标角色名', () => {
    const chat = [
        { is_user: true, mes: '你看看她的手机' },
        { mes: '', extra: { reasoning: '翻记录思维链' } },
        {
            is_system: true,
            mes: '<details>Tool calls</details>',
            extra: {
                tool_invocations: [{
                    name: 'read_user_chat_history',
                    parameters: JSON.stringify({ character: '阿明', count: 2 }),
                }],
            },
        },
    ];
    const round = ChatRecordsModule.findChatRecordToolRound(chat);
    assert.ok(round);
    assert.equal(round.character, '阿明');
    assert.equal(round.prevIdx, 1);
    assert.equal(round.toolIdx, 2);
});

test('翻聊天记录：别的工具 / 有正文的中间楼层 → 不折叠', () => {
    const chat = [
        { is_user: true, mes: 'hi' },
        { mes: '', extra: {} },
        { is_system: true, extra: { tool_invocations: [{ name: 'read_player_device_contents' }] } },
    ];
    assert.equal(ChatRecordsModule.findChatRecordToolRound(chat), null);

    chat[2].extra.tool_invocations[0].name = 'read_user_chat_history';
    chat[1].mes = '我先翻翻看';
    assert.equal(ChatRecordsModule.findChatRecordToolRound(chat), null);
});

test('翻聊天记录：常驻提示贴在最终回复的 extra 上，正文不变、不另占一楼', () => {
    const message = { mes: '最终回复', extra: {} };
    const hintText = '竺言蹊正在翻看你和阿明的聊天记录……';
    assert.equal(attachInlineToolHint(message, hintText, 'stmdChatRecordHint'), true);
    assert.equal(message.mes, '最终回复');
    assert.equal(message.extra.stmdToolHint, hintText);
    assert.equal(message.extra.stmdChatRecordHint, true);
});

test('翻聊天记录：取最近聊天的最新 count 条，剔除系统消息并受单次上限约束', async () => {
    const origFetch = globalThis.fetch;
    const origST = globalThis.SillyTavern;
    const origGetSettings = ChatRecordsModule.getSettings;
    try {
        ChatRecordsModule.getSettings = () => ({ enabled: true, maxMessages: 2, cooldownFloors: 0 });
        globalThis.SillyTavern = {
            getContext: () => ({
                characters: [{ name: '阿明', avatar: 'aming.png' }],
                name1: '我', name2: '小美', chat: [], chatId: 'chat-1',
            }),
        };
        const calls = [];
        globalThis.fetch = async (url, init = {}) => {
            const body = JSON.parse(init.body || '{}');
            calls.push({ url, body });
            if (url === '/api/characters/chats') {
                return new Response(JSON.stringify([
                    { file_name: 'older.jsonl', last_mes: 100, chat_items: 9 },
                    { file_name: 'latest.jsonl', last_mes: 200, chat_items: 4 },
                ]), { status: 200 });
            }
            if (url === '/api/chats/get') {
                return new Response(JSON.stringify([
                    { chat_metadata: {}, user_name: '我', character_name: '阿明' },
                    { is_user: true, name: '我', mes: '第一条' },
                    { is_system: true, mes: '系统提示，不算聊天' },
                    { is_user: false, name: '阿明', mes: '第二条' },
                    { is_user: true, name: '我', mes: '第三条' },
                    { is_user: false, name: '阿明', mes: '第四条' },
                ]), { status: 200 });
            }
            throw new Error('unexpected fetch ' + url);
        };

        const out = JSON.parse(await ChatRecordsModule.readRecords({ character: '阿明', count: 5 }));
        assert.equal(calls[0].url, '/api/characters/chats');
        assert.equal(calls[1].url, '/api/chats/get');
        assert.equal(calls[1].body.file_name, 'latest', '要选最近更新的那段聊天');
        assert.equal(out.character, '阿明');
        assert.equal(out.total, 4, '聊天头、系统消息都不算');
        assert.equal(out.returned, 2, '用户设的单次上限 2 要盖住模型请求的 5');
        assert.equal(out.capped, true);
        assert.equal(out.order, 'oldest_to_newest');
        assert.deepEqual(out.messages.map(m => m.text), ['第三条', '第四条']);
        assert.equal(out.messages[1].role, 'character');
        assert.equal(out.messages[0].role, 'user');
    } finally {
        globalThis.fetch = origFetch;
        if (origST === undefined) delete globalThis.SillyTavern;
        else globalThis.SillyTavern = origST;
        ChatRecordsModule.getSettings = origGetSettings;
    }
});

test('设置搜索：多词同时命中（顺序无关）', () => {
    assert.deepEqual(searchTokens('  正则   刷新 '), ['正则', '刷新']);
    assert.equal(matchesSearchTokens('正则 关闭后免刷新', ['正则', '刷新']), true);
    assert.equal(matchesSearchTokens('正则关闭', ['正则', '刷新']), false);
});

test('设置搜索：摘要只高亮命中词并转义 HTML', () => {
    const html = buildSearchExcerpt('这个 <b>正则</b> 关闭后免刷新，正则相关设置在这里', ['正则', '刷新']);
    assert.match(html, /<mark>正则<\/mark>/);
    assert.match(html, /<mark>刷新<\/mark>/);
    assert.ok(!html.includes('<b>'));
    assert.ok(html.includes('&lt;b&gt;'));
});

test('设置搜索：没命中返回空摘要 / 空查询不匹配', () => {
    assert.equal(buildSearchExcerpt('毫无关系', ['正则']), '');
    assert.equal(matchesSearchTokens('正则', []), false);
});

for (const item of queue) {
    try {
        await item.fn();
        passed += 1;
        console.log(`  ok   ${item.name}`);
    } catch (error) {
        console.error(`  FAIL ${item.name}\n       ${error.message}`);
        process.exitCode = 1;
    }
}

console.log(`\n${passed} 项通过`);
