/**
 * ChatTopBar 纯逻辑用例（确定性，不依赖 DOM / 真实计时器 / 网络）。
 *
 * 由 test/run.mjs 引入并注册到同一个串行队列；也可以单独跑：
 *   node --import ./test/register-loader.mjs test/chat-topbar-pure.mjs
 *
 * 导出的 `chatTopBarPureCases` 是 `{ name, fn }` 数组；run.mjs 负责计数与输出。
 */
import assert from 'node:assert/strict';
import {
    ChatTopBar, DEFAULT_SETTINGS, LONG_PRESS_MS, PAGE_FACTOR, REFRESH_CONFIRM_MS,
    tapRefresh, pageStep, pageTarget, isLongPress, queryTerms, highlightSegments,
    normalizeCharacterChats, normalizeGroupChats, normalizeBackground, spacerHeight,
} from '../modules/ChatTopBar.js';

/** 高亮片段的公共不变量：拼回去必须等于原文，命中片段必须非空。 */
const assertSegmentsSane = (text, segments) => {
    assert.ok(Array.isArray(segments), '应返回数组');
    assert.equal(segments.map((s) => s.text).join(''), text, '拼回原文必须完全一致');
    for (const seg of segments) {
        assert.equal(typeof seg.text, 'string');
        assert.equal(typeof seg.hit, 'boolean');
        if (seg.hit) assert.ok(seg.text.length > 0, '命中片段不能是空串（否则可能死循环/多插 mark）');
    }
};

const hitTexts = (segments) => segments.filter((s) => s.hit).map((s) => s.text);

export const chatTopBarPureCases = [
    // ── 默认值与常量 ───────────────────────────────────────────────
    {
        name: 'ChatTopBar：默认关闭、底色全透明',
        fn: () => {
            assert.deepEqual(DEFAULT_SETTINGS, { enabled: false, background: 'transparent' });
            assert.equal(DEFAULT_SETTINGS.enabled, false, '功能必须默认关闭');
            assert.equal(DEFAULT_SETTINGS.background, 'transparent', '默认底色全透明');
        },
    },
    {
        name: 'ChatTopBar：时长/翻页常量符合约定',
        fn: () => {
            assert.equal(LONG_PRESS_MS, 550);
            assert.equal(PAGE_FACTOR, 0.85);
            assert.equal(REFRESH_CONFIRM_MS, 2500);
        },
    },
    {
        name: 'ChatTopBar：未配置时 getSettings 回退默认值（不抛错）',
        fn: () => {
            const settings = ChatTopBar.getSettings();
            assert.equal(settings.enabled, false);
            assert.equal(settings.background, 'transparent');
            assert.equal(ChatTopBar.isEnabled(), false);
        },
    },

    // ── 刷新：就地二次确认 ─────────────────────────────────────────
    {
        name: '刷新：第一次点只进入确认态，不刷新',
        fn: () => {
            const first = tapRefresh({ armedAt: null }, 10_000);
            assert.equal(first.reload, false);
            assert.equal(first.armedAt, 10_000);
        },
    },
    {
        name: '刷新：2.5 秒内再点执行刷新并复位确认态',
        fn: () => {
            const armedAt = 10_000;
            const second = tapRefresh({ armedAt }, armedAt + REFRESH_CONFIRM_MS - 1);
            assert.equal(second.reload, true, '窗口内第二次点击应刷新');
            assert.equal(second.armedAt, null, '执行刷新后应复位，避免第三次点击继续刷新');
        },
    },
    {
        name: '刷新：恰好到 2.5 秒仍算窗口内',
        fn: () => {
            const second = tapRefresh({ armedAt: 10_000 }, 10_000 + REFRESH_CONFIRM_MS);
            assert.equal(second.reload, true);
            assert.equal(second.armedAt, null);
        },
    },
    {
        name: '刷新：超时后点击只重新进入确认态',
        fn: () => {
            const now = 10_000 + REFRESH_CONFIRM_MS + 1;
            const again = tapRefresh({ armedAt: 10_000 }, now);
            assert.equal(again.reload, false, '超时后不能刷新');
            assert.equal(again.armedAt, now, '应重新武装并记录本次点击时间');
        },
    },
    {
        name: '刷新：armedAt=0 是合法时间戳，不能被当成未武装',
        fn: () => {
            const second = tapRefresh({ armedAt: 0 }, 1_000);
            assert.equal(second.reload, true);
            assert.equal(second.armedAt, null);
            const first = tapRefresh({ armedAt: null }, 0);
            assert.equal(first.reload, false, 'null 才是未武装');
            assert.equal(first.armedAt, 0);
        },
    },
    {
        name: '刷新：执行后第三次点击重新进入确认态（不连续刷新）',
        fn: () => {
            let state = { armedAt: null };
            let now = 20_000;
            let result = tapRefresh(state, now);
            assert.equal(result.reload, false);
            state = { armedAt: result.armedAt };
            now += 300;
            result = tapRefresh(state, now);
            assert.equal(result.reload, true);
            state = { armedAt: result.armedAt };
            now += 100;
            result = tapRefresh(state, now);
            assert.equal(result.reload, false, '刷新后的下一击应是新确认期的第一击');
            assert.equal(result.armedAt, now);
        },
    },

    // ── 翻页步长 / 边界 ────────────────────────────────────────────
    {
        name: '翻页：步长约为视口高度的 85%',
        fn: () => {
            assert.ok(Math.abs(pageStep(1000) - 850) <= 1, `pageStep(1000)=${pageStep(1000)}`);
            assert.ok(Math.abs(pageStep(800) - 800 * PAGE_FACTOR) <= 1, `pageStep(800)=${pageStep(800)}`);
        },
    },
    {
        name: '翻页：没有高度时不产生负步长',
        fn: () => {
            assert.equal(pageStep(0), 0);
        },
    },
    {
        name: '翻页：向下按步长前进，到底后夹在最大滚动位置',
        fn: () => {
            const base = { scrollHeight: 2000, clientHeight: 800 };
            const step = pageStep(800);
            const mid = pageTarget({ ...base, scrollTop: 100, direction: 'down' });
            assert.ok(Math.abs(mid - (100 + step)) <= 1, `mid=${mid} step=${step}`);
            const nearBottom = pageTarget({ ...base, scrollTop: 900, direction: 'down' });
            assert.equal(nearBottom, 1200, '不应滚过最大滚动位置 scrollHeight-clientHeight');
            const atBottom = pageTarget({ ...base, scrollTop: 1200, direction: 'down' });
            assert.equal(atBottom, 1200);
        },
    },
    {
        name: '翻页：向上按步长后退，到顶后夹在 0',
        fn: () => {
            const base = { scrollHeight: 2000, clientHeight: 800 };
            const step = pageStep(800);
            const mid = pageTarget({ ...base, scrollTop: 900, direction: 'up' });
            assert.ok(Math.abs(mid - (900 - step)) <= 1, `mid=${mid} step=${step}`);
            assert.equal(pageTarget({ ...base, scrollTop: 100, direction: 'up' }), 0);
            assert.equal(pageTarget({ ...base, scrollTop: 0, direction: 'up' }), 0);
        },
    },
    {
        name: '翻页：内容不足一屏时上下都停在 0',
        fn: () => {
            const base = { scrollHeight: 300, clientHeight: 800 };
            assert.equal(pageTarget({ ...base, scrollTop: 0, direction: 'down' }), 0);
            assert.equal(pageTarget({ ...base, scrollTop: 0, direction: 'up' }), 0);
        },
    },

    // ── 长按判定 ──────────────────────────────────────────────────
    {
        name: '长按：达到 550ms 才算长按（短按不触发回顶/回底）',
        fn: () => {
            assert.equal(isLongPress(1000, 1000 + LONG_PRESS_MS - 1), false);
            assert.equal(isLongPress(1000, 1000 + LONG_PRESS_MS), true);
            assert.equal(isLongPress(1000, 1000 + LONG_PRESS_MS + 200), true);
            assert.equal(isLongPress(1000, 1000), false, '零时长不是长按');
            assert.equal(isLongPress(2000, 1000), false, '结束早于开始不能算长按');
        },
    },

    // ── 搜索：分词与高亮片段 ────────────────────────────────────────
    {
        name: '搜索分词：按空白切分、去首尾空白、空查询为空数组',
        fn: () => {
            assert.deepEqual(queryTerms('  你好   世界  '), ['你好', '世界']);
            assert.deepEqual(queryTerms('a\tb\nc'), ['a', 'b', 'c']);
            assert.deepEqual(queryTerms(''), []);
            assert.deepEqual(queryTerms('   \t\n '), []);
        },
    },
    {
        name: '搜索分词：忽略大小写去重，保留首次出现的大小写与顺序',
        fn: () => {
            assert.deepEqual(queryTerms('Hello hello 世界 世界 HELLO'), ['Hello', '世界']);
        },
    },
    {
        name: '搜索高亮：命中词大小写不敏感，但保留原文大小写',
        fn: () => {
            const text = 'Hello WORLD hello';
            const segments = highlightSegments(text, ['hello']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), ['Hello', 'hello'], '命中片段应保留原文大小写');
        },
    },
    {
        name: '搜索高亮：多个词各自高亮、互不影响',
        fn: () => {
            const text = 'foo bar foo';
            const segments = highlightSegments(text, ['foo', 'bar']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), ['foo', 'bar', 'foo']);
        },
    },
    {
        name: '搜索高亮：没有命中时整段原样返回（不筛选、不丢字）',
        fn: () => {
            const text = '第一行\n第二行 🙂 emoji';
            const segments = highlightSegments(text, ['不存在']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), []);
        },
    },
    {
        name: '搜索高亮：空词表/空文本不产生命中',
        fn: () => {
            assertSegmentsSane('abc', highlightSegments('abc', []));
            assert.deepEqual(hitTexts(highlightSegments('abc', [])), []);
            const empty = highlightSegments('', ['abc']);
            assert.deepEqual(hitTexts(empty), []);
            assert.equal(empty.map((s) => s.text).join(''), '');
        },
    },
    {
        name: '搜索高亮：正则元字符按字面量匹配（. 不是任意字符）',
        fn: () => {
            // '.' 若被当成正则，'abc' 会命中 3 次；按字面量则一次都不中。
            const noDot = highlightSegments('abc', ['.']);
            assertSegmentsSane('abc', noDot);
            assert.deepEqual(hitTexts(noDot), [], '正则元字符必须按字面量处理');
            const text = 'a.b [x] (y) $1 a\\b';
            const segments = highlightSegments(text, ['.', '[x]', '(y)', '$1', '\\']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), ['.', '[x]', '(y)', '$1', '\\']);
        },
    },
    {
        name: '搜索高亮：HTML 标签按纯文本处理，不实体解码、不丢字符',
        fn: () => {
            const text = '<b>bold</b> & <img src=x onerror="window.__pwned=1">';
            const segments = highlightSegments(text, ['<b>', 'onerror']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), ['<b>', 'onerror']);
            assert.ok(segments.some((s) => s.text.includes('&')), '& 等实体文本不能被改写/解码');
        },
    },
    {
        name: '搜索高亮：重叠词/重复字符不死循环、不丢字',
        fn: () => {
            const cases = [
                ['aaaa', ['a', 'aa']],
                ['foobar', ['foobar', 'foo', 'bar']],
                ['abcabc', ['abc', 'bc', 'c']],
            ];
            for (const [text, terms] of cases) {
                const segments = highlightSegments(text, terms);
                assertSegmentsSane(text, segments);
                for (const hit of hitTexts(segments)) {
                    assert.ok(text.toLowerCase().includes(hit.toLowerCase()), `命中片段 "${hit}" 必须来自原文`);
                }
            }
        },
    },
    {
        name: '搜索高亮：中文与 emoji 不被拆坏',
        fn: () => {
            const text = '你好世界 😀 再见';
            const segments = highlightSegments(text, ['世界', '😀']);
            assertSegmentsSane(text, segments);
            assert.deepEqual(hitTexts(segments), ['世界', '😀']);
        },
    },

    // ── 聊天记录归一化 / 排序 ───────────────────────────────────────
    {
        name: '聊天记录归一化：对象/字符串混用，去 .jsonl、去空白、去重、按名字升序',
        fn: () => {
            const out = normalizeCharacterChats([
                { file_name: 'chat-b.jsonl', last_mes: 300 },
                ' chat-a.JSONL ',
                { fileName: 'chat-c' },
                { name: 'chat-a' },
                { id: 'chat-d.jsonl' },
                { file_name: '' },
                null,
            ]);
            assert.deepEqual(out, ['chat-a', 'chat-b', 'chat-c', 'chat-d']);
        },
    },
    {
        name: '聊天记录归一化：非数组/空输入返回空数组，不抛错',
        fn: () => {
            assert.deepEqual(normalizeCharacterChats(null), []);
            assert.deepEqual(normalizeCharacterChats({ chats: ['a'] }), [], '只接受数组，不猜对象包装');
            assert.deepEqual(normalizeCharacterChats([]), []);
            assert.deepEqual(normalizeGroupChats(undefined), []);
            assert.deepEqual(normalizeGroupChats('x'), []);
        },
    },
    {
        name: '群聊记录归一化：字符串/对象混用也按名字升序并去重',
        fn: () => {
            assert.deepEqual(normalizeGroupChats(['group-b', 'group-a.jsonl', { name: 'group-c' }, ' group-a ']), ['group-a', 'group-b', 'group-c']);
        },
    },

    // ── 背景模式 ─────────────────────────────────────────────────
    {
        name: '背景模式：只接受 transparent / blur / field-blur，非法值回退全透明',
        fn: () => {
            assert.equal(normalizeBackground('transparent'), 'transparent');
            assert.equal(normalizeBackground('blur'), 'blur');
            assert.equal(normalizeBackground('field-blur'), 'field-blur');
            assert.equal(normalizeBackground(undefined), 'transparent');
            assert.equal(normalizeBackground(null), 'transparent');
            assert.equal(normalizeBackground(''), 'transparent');
            assert.equal(normalizeBackground('solid'), 'transparent');
            assert.equal(normalizeBackground('field'), 'transparent');
            assert.equal(normalizeBackground(123), 'transparent');
        },
    },

    // ── spacer 几何公式 ────────────────────────────────────────────
    {
        name: 'spacer：高度 = 顶栏底 + 栏目高 − 聊天顶 − 聊天内边距，且不小于 0',
        fn: () => {
            assert.equal(spacerHeight({ topbarBottom: 48, barHeight: 40, chatTop: 0, chatPaddingTop: 10 }), 78);
            assert.equal(spacerHeight({ topbarBottom: 48, barHeight: 40, chatTop: 20, chatPaddingTop: 10 }), 58);
            assert.equal(spacerHeight({ topbarBottom: 48, barHeight: 40, chatTop: 0, chatPaddingTop: 88 }), 0, '恰好抵消时为 0');
            assert.equal(spacerHeight({ topbarBottom: 48, barHeight: 40, chatTop: 0, chatPaddingTop: 200 }), 0, '不能是负数');
            assert.equal(spacerHeight({ topbarBottom: 0, barHeight: 0, chatTop: 20, chatPaddingTop: 10 }), 0);
        },
    },
    {
        name: 'spacer：缺省字段按 0 处理，不返回 NaN',
        fn: () => {
            assert.equal(spacerHeight({}), 0);
            assert.equal(spacerHeight({ topbarBottom: 48 }), 48);
            assert.equal(spacerHeight({ topbarBottom: 48, barHeight: 40 }), 88);
        },
    },
];

// 单独运行（快查）：node --import ./test/register-loader.mjs test/chat-topbar-pure.mjs
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    let passed = 0;
    let failed = 0;
    for (const item of chatTopBarPureCases) {
        try {
            await item.fn();
            passed += 1;
            console.log(`  ok   ${item.name}`);
        } catch (error) {
            failed += 1;
            console.error(`  FAIL ${item.name}\n       ${error.message}`);
        }
    }
    console.log(`\n${passed}/${passed + failed} 通过`);
    process.exit(failed ? 1 : 0);
}
