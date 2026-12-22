/**
 * UI 夹具入口：用假数据把「扩展体积清理」面板单独渲染出来。
 *
 * 为什么不用真酒馆：这个面板依赖登录态、CSRF、后端插件，CI 里都没有；
 * 而它出问题的地方几乎全是布局与交互（按钮被挤成竖排、详情不展开、勾选不同步）。
 * 所以这里把模块真实渲染一遍，喂假数据 + 假 fetchJson，断言 DOM 行为。
 * 入口只做「把面板挂到 #slot」，断言全在 run.mjs 里。
 */
import { renderExtPanel, bindExtPanel, renderPatchesPanel } from '../../modules/beta/panels.js';
import { installLocaleMessages } from '../../modules/shared/messages.js';
import zhMessages from '../../locales/zh.json';
import enMessages from '../../locales/en.json';

// 离线夹具不走运行时 fetch 语言包，直接装进已经生成的 locale 包。
installLocaleMessages('zh', zhMessages);
installLocaleMessages('en', enMessages);

const names = [
    ['JS-Slash-Runner', '用户', true], ['ST-Prompt-Template', '用户', true],
    ['SillyTavern-GPT-SoVITS', '用户', true], ['ST-Model-Display', '用户', true],
    ['SillyTavern-MoonlitEchoesTheme', '用户', true], ['titania-theater', '用户', false],
    ['story-oracle', '用户', true], ['ST-BaiBai-Tools', '用户', true],
    ['SillyTavern-TypingIndicatorThemes', '用户', false], ['SillyTavern-Charites', '用户', true],
    ['preset-transfer', '用户', true], ['RecentRequestLog', '用户', true],
];

const fakeSize = (name) => {
    let sum = 0;
    for (const ch of name) sum = (sum * 31 + ch.charCodeAt(0)) % 1000;
    return 0.6 + (sum % 160);
};

const report = (name) => {
    const total = fakeSize(name);
    const git = total * 0.45;
    const node = total * 0.08;
    const junk = total * 0.01;
    // 一部分仓库「历史都打包了」，另一部分「提交多、还没 gc」——两种都要有，排序才测得出
    const loose = name.length % 3 === 0 ? git * 0.02 : git * 0.7;
    const shallow = name.length % 2 === 0;
    return {
        ok: true, name, scope: '用户', isRepo: true, branch: 'main', files: Math.round(total * 210),
        totalMB: Number(total.toFixed(2)),
        parts: {
            sourceMB: Number((total - git - node - junk).toFixed(2)),
            gitMB: Number(git.toFixed(2)),
            nodeModulesMB: Number(node.toFixed(2)),
            junkMB: Number(junk.toFixed(2)),
        },
        junkExamples: ['bundle.js.bak', 'notes.orig', 'old.log'],
        git: { branch: 'main', shallow, sizeKB: loose * 1024, inPackKB: (git - loose) * 1024, count: 42 },
        estimate: {
            gcMB: Number(loose.toFixed(2)),
            shallowMB: shallow ? 0 : Number((git * 0.7).toFixed(2)),
            nodeModulesMB: Number(node.toFixed(2)),
            junkMB: Number(junk.toFixed(2)),
            safeMB: Number((loose + junk).toFixed(2)),
        },
    };
};

const calls = [];
const feature = { id: 'extClean' };
const state = { body: { extensions: names.map(([name, scope, isRepo]) => ({ name, scope, isRepo })) } };
const module = {
    stateOf: () => state,
    fetchJson: async (url, options = {}) => {
        const body = JSON.parse(options.body || '{}');
        calls.push({ url, body });
        await new Promise((resolve) => setTimeout(resolve, 120));
        if (url.endsWith('/extensions/scan')) return { status: 200, body: report(body.name) };
        if (url.endsWith('/extensions/clean')) {
            return { status: 200, body: { ok: true, savedMB: 12.5, results: [{ action: 'gc', ok: true, detail: '已完成 git gc' }] } };
        }
        return { status: 404, body: null };
    },
};

globalThis.__calls = calls;
const slot = document.getElementById('slot');
slot.innerHTML = renderExtPanel(feature, module);
bindExtPanel(feature, module, slot);

// 补丁面板也渲染一遍：它里面会调 featureRowHtml 给折叠子项出行，
// 2026-12-14 就是这里漏改（模块上没有这个方法了），线上直接报错——夹具要能抓到。
const patchSlot = document.createElement('div');
patchSlot.id = 'patch-slot';
document.body.appendChild(patchSlot);
const patchModule = {
    stateOf: () => ({
        state: 'ready',
        body: {
            runtime: true,
            materialized: false,
            patches: [{
                id: 'startupA', title: '启动加速补丁 A', status: 'applied', restart: false,
                why: '为什么', fix: '怎么修', target: 'public/scripts/x.js',
            }],
        },
    }),
    // 折叠子项在真实清单里带 inFold（渲染成 stmd-patch 卡片），这里保持一致
    foldChildren: () => [{ id: 'startupB', title: '启动加速补丁 B', inFold: 'patchMode' }],
    getSettings: () => ({ startupB: { enabled: true } }),
};
patchSlot.innerHTML = renderPatchesPanel({ id: 'patchMode' }, patchModule);

globalThis.__fixtureReady = true;
