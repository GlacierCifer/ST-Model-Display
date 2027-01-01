// 启动诊断包的纯逻辑用例（不依赖 DOM / 酒馆 / 网络）。
import assert from 'node:assert/strict';
import {
    sanitizeDiagnosticText,
    redactDiagnosticText,
    sanitizeDiagnosticStack,
    describeResourceUrl,
    pickBooleanFlags,
    pickEnabledFlags,
    getCapturedErrors,
    StartupDiag,
} from '../modules/StartupDiag.js';

export const startupDiagPureCases = [
    {
        name: '启动诊断：错误文本压成单行、限长，对象/Error 都能处理',
        fn: () => {
            assert.equal(sanitizeDiagnosticText('  boom\n  line2  '), 'boom line2');
            assert.equal(sanitizeDiagnosticText('abcdef', 3), 'abc');
            assert.equal(sanitizeDiagnosticText(new Error('bad thing'), 100), 'bad thing');
            assert.equal(sanitizeDiagnosticText({ a: 1, b: 'x' }), '{"a":1,"b":"x"}');
            assert.equal(sanitizeDiagnosticText(null), '');
            assert.equal(sanitizeDiagnosticText('x'.repeat(999), 400).length, 400);
        },
    },
    {
        name: '启动诊断：错误消息去掉 URL 查询串、抹掉引号里的内容（避免带出角色名/正文片段）',
        fn: () => {
            assert.equal(redactDiagnosticText('GET https://t.example/api/chats/get?chat=secret failed'),
                'GET /api/chats/get failed');
            assert.equal(redactDiagnosticText('failed for "角色正文片段" and \'另一段\''),
                'failed for "…" and \'…\'');
            assert.equal(redactDiagnosticText('读取「不应该出现的内容」失败'), '读取「…」失败');
            assert.equal(redactDiagnosticText('plain message'), 'plain message');
            assert.equal(redactDiagnosticText('x'.repeat(999), 320).length, 320);
        },
    },
    {
        name: '启动诊断：调用栈只留帧，异常消息行/URL 查询串/引号内容不泄漏',
        fn: () => {
            const stack = sanitizeDiagnosticStack('Error: boom "STACK_SECRET"\n    at foo (https://t.example/scripts/extensions/third-party/A/x.js?token=abc:10:5)\n    at bar (https://t.example/scripts/script.js:2:3)');
            assert.ok(stack.includes('at foo'), '应保留栈帧');
            assert.ok(stack.includes('/scripts/extensions/third-party/A/x.js'), '应保留扩展文件路径');
            assert.ok(!stack.includes('STACK_SECRET') && !stack.includes('token=abc') && !stack.includes('Error: boom'), '不应带出异常消息与查询串');
            assert.equal(sanitizeDiagnosticStack('Error: only message'), '');
            assert.equal(sanitizeDiagnosticStack(''), '');
        },
    },
    {
        name: '启动诊断：资源 URL 去查询串；用户文件/头像只归类，不泄露名字',
        fn: () => {
            assert.equal(describeResourceUrl('https://t.example/api/characters/all?avatar=secret', 'https://t.example/'), '/api/characters/all');
            assert.equal(describeResourceUrl('https://t.example/scripts/extensions/third-party/Foo/script.js?v=2', 'https://t.example/'),
                '/scripts/extensions/third-party/Foo/script.js');
            assert.equal(describeResourceUrl('https://t.example/thumbnail?type=avatar&file=alice.png', 'https://t.example/'), 'thumbnail');
            assert.equal(describeResourceUrl('https://t.example/User%20Avatars/alice.png', 'https://t.example/'), 'user-files');
            assert.equal(describeResourceUrl('https://t.example/user/files/characters/alice.png', 'https://t.example/'), 'user-files');
            assert.equal(describeResourceUrl('https://t.example/characters/alice.png', 'https://t.example/'), 'user-files');
            assert.equal(describeResourceUrl('https://t.example/scripts/group-chats.js', 'https://t.example/'), '/scripts/group-chats.js');
            assert.equal(describeResourceUrl('https://t.example/some/random/path', 'https://t.example/'), 'other');
            assert.equal(describeResourceUrl('', 'https://t.example/'), '');
            assert.equal(describeResourceUrl('http://[bad', 'https://t.example/'), 'invalid-url');
        },
    },
    {
        name: '启动诊断：设置只导出布尔开关，嵌套用户数据（分组/预设等）不进入报告',
        fn: () => {
            const source = {
                enabled: true,
                debug: false,
                name: '不应导出',
                nested: { secret: '不应导出' },
                display: {
                    wiQuickPick: true,
                    chatLongRender: false,
                    worldGroups: { '角色名': { map: { 1: '分组名' } } },
                },
            };
            assert.deepEqual(pickBooleanFlags(source), { enabled: true, debug: false });
            assert.deepEqual(pickBooleanFlags(source.display), { wiQuickPick: true, chatLongRender: false });
            assert.deepEqual(pickEnabledFlags({
                perfPatches: { enabled: true },
                resumeGen: false,
                settingsPersist: { enabled: 'yes' },
                other: { note: 'should not be enabled' },
            }), { perfPatches: true, resumeGen: false });
            assert.deepEqual(pickBooleanFlags(null), {});
            assert.deepEqual(pickEnabledFlags(undefined), {});
        },
    },
    {
        name: '启动诊断：模块导出 collect/export/init；未加载时错误缓冲为空且不抛错',
        fn: () => {
            assert.equal(typeof StartupDiag.init, 'function');
            assert.equal(typeof StartupDiag.collect, 'function');
            assert.equal(typeof StartupDiag.export, 'function');
            assert.ok(Array.isArray(getCapturedErrors()));
            // 没有浏览器环境时 init 也不能抛错（Node 单测）
            assert.doesNotThrow(() => StartupDiag.init());
        },
    },
];
