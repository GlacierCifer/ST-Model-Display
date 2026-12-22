/**
 * 显示优化 · 预设附加能力：聊天记录合并（ChatSquash）与宏嵌套（MacroNest）
 *
 * 从酒馆助手「预设内置正则 v2」注入脚本里迁出的两个「预设增强」功能，纯前端实现：
 * 不依赖酒馆助手运行时，只读当前预设的 `oai_settings.extensions.SPreset`
 * （酒馆 1.20.1 的 `SillyTavern.getContext().chatCompletionSettings.extensions.SPreset` 是同一个对象）。
 * 不写回预设，也不碰独立的 `SPresetSettings` prompt 条目。
 *
 * 和原版 v2 的差异（都是有意的）：
 *   - 不劫持 `eventSource.on`，也不按函数源码字符串拦截「Final Message Structure」监听器。
 *     那句日志在 ST 1.20.1 源码里搜不到；它来自另一个可选的 JS Runner 脚本 Aether
 *     （extensionsName 为 SillyTavernExtension-mergeEditor，默认关闭），不在酒馆本体里。
 *     ST 1.20.1 在 GENERATE_AFTER_DATA 之后直接 data.prompt → sendOpenAIRequest(...messages)，
 *     没有第二步合并/重排，所以不需要那套 hack。
 *   - 后处理脚本用 `Function('console', ...)` 在隔离作用域里编译，而不是直接 eval 到模块闭包里。
 *   - 处理过程中先改副本、成功后再写回 data.prompt；抛错时原 prompt 仍保持原样。
 *   - 正则/stop_string 等配置做防御性校验，坏配置不会把生成流程带崩。
 *
 * 全局总开关放在 `extension_settings.misc_beautify.display` 下：
 *   - presetChatSquash（默认 true）
 *   - presetMacroNest（默认 true）
 * 关掉时等同于没有这段代码；预设自身没开对应功能时也只走酒馆原生逻辑。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { Message, MessageCollection, oai_settings, promptManager } from '../../../../../scripts/openai.js';
import { debug } from './util.js';
import { confirmTavernHelperConflict } from './shared/tavern-helper.js';
import { t } from './shared/messages.js';

const GLOBAL_DEFAULTS = Object.freeze({
    presetChatSquash: false,
    presetMacroNest: false,
});

/** 对外用 chatSquash / macroNest；也接受 display 里的完整键名，方便 UI 与自测。 */
const GLOBAL_KEY_ALIASES = Object.freeze({
    chatSquash: 'presetChatSquash',
    macroNest: 'presetMacroNest',
    presetChatSquash: 'presetChatSquash',
    presetMacroNest: 'presetMacroNest',
});

/** 与 v2 `normalizeSPresetChatSquash` 的默认值一致。 */
const CHAT_SQUASH_DEFAULTS = Object.freeze({
    enabled: false,
    conditional_enabled: false,
    conditional_tag: '',
    separate_chat_history: false,
    parse_clewd: true,
    user_role_system: false,
    role: 'assistant',
    enable_stop_string: false,
    stop_string: 'User:',
    user_prefix: '\n\nUser:',
    user_suffix: '',
    char_prefix: '\n\nAssistant:',
    char_suffix: '',
    prefix_system: '',
    suffix_system: '',
    enable_squashed_separator: false,
    squashed_separator_regex: false,
    squashed_separator_string: '',
    squashed_post_script_enable: false,
    squashed_post_script: '',
    re_split: false,
});

const SQUASH_ROLES = ['user', 'assistant', 'system'];
const VALID_SQUASH_ROLES = ['system', 'user', 'assistant', 'follow'];
const MAX_MACRO_STEPS = 1_000_000;
const MAX_RE_SPLIT_ITERATIONS = 100_000;
const ATTACHMENT_MARKER = /<｜attachment｜(\d+)｜>/g;

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cloneData(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(GLOBAL_DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[预设附加] 保存全局开关失败', error);
    }
}

function resolveGlobalKey(key) {
    return GLOBAL_KEY_ALIASES[key] || null;
}

function normalizeChatSquash(value) {
    const source = isPlainObject(value) ? value : {};
    const merged = { ...cloneData(source) };
    const readBoolean = (key) => (merged[key] === undefined ? CHAT_SQUASH_DEFAULTS[key] : Boolean(merged[key]));
    const readString = (key) => (merged[key] == null ? CHAT_SQUASH_DEFAULTS[key] : String(merged[key]));
    const role = VALID_SQUASH_ROLES.includes(String(merged.role))
        ? String(merged.role)
        : CHAT_SQUASH_DEFAULTS.role;

    return {
        ...merged,
        enabled: readBoolean('enabled'),
        conditional_enabled: readBoolean('conditional_enabled'),
        conditional_tag: readString('conditional_tag'),
        separate_chat_history: readBoolean('separate_chat_history'),
        parse_clewd: readBoolean('parse_clewd'),
        user_role_system: readBoolean('user_role_system'),
        role,
        enable_stop_string: readBoolean('enable_stop_string'),
        stop_string: readString('stop_string'),
        user_prefix: readString('user_prefix'),
        user_suffix: readString('user_suffix'),
        char_prefix: readString('char_prefix'),
        char_suffix: readString('char_suffix'),
        prefix_system: readString('prefix_system'),
        suffix_system: readString('suffix_system'),
        enable_squashed_separator: readBoolean('enable_squashed_separator'),
        squashed_separator_regex: readBoolean('squashed_separator_regex'),
        squashed_separator_string: readString('squashed_separator_string'),
        squashed_post_script_enable: readBoolean('squashed_post_script_enable'),
        squashed_post_script: readString('squashed_post_script'),
        re_split: readBoolean('re_split'),
    };
}

function readPresetExtras() {
    const preset = oai_settings?.extensions?.SPreset;
    const rawSquash = isPlainObject(preset) ? (preset.ChatSquash ?? preset.chatSquash) : undefined;
    const rawMacroNest = isPlainObject(preset) ? (preset.MacroNest ?? preset.macroNest) : undefined;
    return {
        chatSquash: normalizeChatSquash(rawSquash),
        macroNest: rawMacroNest === undefined ? false : Boolean(rawMacroNest),
    };
}

/**
 * 把内容树里所有字符串的某个 tag 去掉（只在有命中的分支新建容器，不修改传入的对象，
 * 这样出错的半成品不会污染真正的 payload）。返回是否命中过。对应 v2 的 consumeConditionalTag。
 */
function removeTagDeep(value, tag, state) {
    if (typeof value === 'string') {
        if (!value.includes(tag)) return value;
        state.matched = true;
        return value.split(tag).join('');
    }
    if (Array.isArray(value)) {
        let changed = false;
        const next = value.map((item) => {
            const replaced = removeTagDeep(item, tag, state);
            if (replaced !== item) changed = true;
            return replaced;
        });
        return changed ? next : value;
    }
    if (value && typeof value === 'object') {
        const proto = Object.getPrototypeOf(value);
        if (proto !== Object.prototype && proto !== null) return value;
        let changed = false;
        let next = null;
        for (const key of Object.keys(value)) {
            const before = value[key];
            const after = removeTagDeep(before, tag, state);
            if (after !== before) {
                if (!next) next = { ...value };
                next[key] = after;
                changed = true;
            }
        }
        return changed ? next : value;
    }
    return value;
}

/**
 * v2: 开启条件标签时，只有整组 prompt 里出现过该 tag 才继续合并；
 * 出现的话会把所有 prompt 内容（含结构化 content）里的 tag 删掉。
 */
function consumeConditionalTag(prompts, settings) {
    if (!settings.conditional_enabled) return true;
    const tag = String(settings.conditional_tag || '');
    if (!tag) return false;
    const state = { matched: false };
    for (const prompt of prompts) {
        if (prompt && Object.prototype.hasOwnProperty.call(prompt, 'content')) {
            prompt.content = removeTagDeep(prompt.content, tag, state);
        }
    }
    return state.matched;
}

/** 原版 hyperRegex（Clewd 风格的内嵌正则）：只按 v2 的顺序 1 → 2 → 3 执行。 */
function applyHyperRegex(content, order) {
    const pattern = '<regex(?: +order *= *' + order + ')' + (order === 2 ? '?' : '')
        + '> *"(/?)(.*)\\1(.*?)" *: *"(.*?)" *</regex>';
    const matches = content.match(new RegExp(pattern, 'gm'));
    if (!matches) return content;

    for (const match of matches) {
        try {
            const reg = /<regex(?: +order *= *\d)?> *"(\/?)(.*)\1(.*?)" *: *"(.*?)" *<\/regex>/.exec(match);
            if (!reg) throw new Error(t('sPresetExtras.error.invalidRegex'));
            const replacePattern = new RegExp(reg[2], reg[3]);
            const replacement = JSON.parse('"' + reg[4].replace(/\\?"/g, '\\"') + '"');
            content = content.replace(replacePattern, replacement);
        } catch (error) {
            console.warn('[小美化集] ChatSquash 正则处理失败（已跳过该条）:', error);
        }
    }
    return content;
}

/** 原版 `HyperPmtProcess`：Clewd 的 regex / 控制标记清理。 */
function applyClewdProcessing(content) {
    let result = applyHyperRegex(content, 1);
    result = applyHyperRegex(result, 2);
    result = applyHyperRegex(result, 3);

    result = result
        .replace(/<regex( +order *= *\d)?>.*?<\/regex>/gm, '')
        .replace(/\r\n|\r/gm, '\n')
        .replace(/\s*<\|curtail\|>\s*/g, '\n')
        .replace(/\s*<\|join\|>\s*/g, '')
        .replace(/\s*<\|space\|>\s*/g, ' ')
        .replace(/<\|(\\.*?)\|>/g, (match, p1) => {
            try {
                return JSON.parse('"' + p1 + '"');
            } catch {
                return match;
            }
        });

    return result
        .replace(/\s*<\|.*?\|>\s*/g, '\n\n')
        .trim()
        .replace(/^.+:/, '\n\n$&')
        .replace(/(?<=\n)\n(?=\n)/g, '');
}

// ── squashed_post_script ────────────────────────────────────────────────

/** 编译后的后处理函数缓存（按脚本源码）。只缓存，不触碰预设数据。 */
const compiledPostScripts = new Map();

function getPostScript(source) {
    let entry = compiledPostScripts.get(source);
    if (!entry) {
        try {
            // 不用直接 eval：脚本拿不到本模块闭包里的变量，也跑在 strict 模式。
            const scriptConsole = new Proxy(console, {
                get(target, prop) {
                    const value = Reflect.get(target, prop);
                    return typeof value === 'function' ? value.bind(target) : value;
                },
            });
            // 预设里的后处理脚本常带结尾分号（如 `content => {...};`），放进 return (...) 前要剥掉，
            // 与 v2 `compileSPresetFunctionExpression` 的 `replace(/;+\s*$/, '')` 一致。
            const expression = String(source ?? '').trim().replace(/;+\s*$/, '');
            const processor = Function('console', '"use strict"; return (\n' + expression + '\n);')(scriptConsole);
            if (typeof processor !== 'function') {
                throw new TypeError(t('sPresetExtras.error.postScriptMustBeFunction'));
            }
            entry = { processor };
        } catch (error) {
            entry = { error };
        }
        compiledPostScripts.set(source, entry);
        if (compiledPostScripts.size > 32) {
            const oldest = compiledPostScripts.keys().next().value;
            compiledPostScripts.delete(oldest);
        }
    }
    if (entry.error) throw entry.error;
    return entry.processor;
}

/**
 * v2 runPostScript 的隔离版：异常时回退到调用前的字符串 / 消息数组。
 * messageArrayMode=true 用于「ChatSquash.enabled=false，但仍启用后处理脚本」的原版能力。
 */
function runPostScript(target, messageArrayMode, settings) {
    if (!settings.squashed_post_script_enable) return target;

    const backup = messageArrayMode ? cloneData(target) : target;
    try {
        const processor = getPostScript(String(settings.squashed_post_script ?? ''));
        const processed = processor(target);

        if (!messageArrayMode) {
            return processed;
        }
        if (processed === undefined || processed === target) {
            return target;
        }
        if (!Array.isArray(processed)) {
            throw new TypeError(t('sPresetExtras.error.postScriptReturnArray'));
        }
        target.splice(0, target.length, ...processed);
        return target;
    } catch (error) {
        console.warn('[小美化集] ChatSquash 后处理脚本执行失败（本次已回退）:', error);
        if (messageArrayMode) {
            if (Array.isArray(backup)) target.splice(0, target.length, ...backup);
            return target;
        }
        return backup;
    }
}

function postProcessContent(content, settings) {
    let result = content;
    if (settings.parse_clewd) {
        result = applyClewdProcessing(result);
    }
    return runPostScript(result, false, settings);
}

// ── ChatSquash 核心 ────────────────────────────────────────────────────

function resolveAffix(prefix, suffix) {
    return {
        prefix: script.substituteParams(prefix),
        suffix: script.substituteParams(suffix),
    };
}

/** v2 reSplitContent：按前后缀把 post script 处理过的合并文本重新拆成消息。 */
function reSplitContent(content, affix) {
    const result = [];
    let remaining = content;
    let guard = 0;

    while (remaining.length > 0) {
        if (++guard > MAX_RE_SPLIT_ITERATIONS) {
            console.warn('[小美化集] ChatSquash re_split 超过最大拆分次数，已停止');
            break;
        }

        let matchedRole = null;
        for (const role of SQUASH_ROLES) {
            const { prefix } = affix[role];
            if (prefix && remaining.startsWith(prefix)) {
                matchedRole = role;
                remaining = remaining.slice(prefix.length);
                break;
            }
        }
        if (!matchedRole) break;

        const { suffix } = affix[matchedRole];
        let endIdx = remaining.length;
        for (const role of SQUASH_ROLES) {
            const nextPrefix = affix[role].prefix;
            if (nextPrefix) {
                const idx = remaining.indexOf(nextPrefix);
                if (idx !== -1 && idx < endIdx) endIdx = idx;
            }
        }
        // v2 在这里遇到 endIdx === 0 会无限循环（前缀后面立刻又是前缀）。
        if (endIdx <= 0) break;

        let segmentContent = remaining.slice(0, endIdx);
        if (suffix && segmentContent.endsWith(suffix)) {
            segmentContent = segmentContent.slice(0, -suffix.length);
        }
        segmentContent = segmentContent.trim();
        if (segmentContent) {
            result.push({ role: matchedRole, content: segmentContent });
        }
        remaining = remaining.slice(endIdx);
    }
    return result;
}

function restoreAttachments(content, attachments) {
    if (attachments.length === 0) return content;

    const contentParts = [];
    const matchPattern = new RegExp(ATTACHMENT_MARKER.source, 'g');
    let match;
    let cursor = 0;
    while ((match = matchPattern.exec(content)) !== null) {
        contentParts.push({ type: 'text', text: content.slice(cursor, match.index) });
        contentParts.push(attachments[match[1]]);
        cursor = match.index + match[0].length;
    }
    contentParts.push({ type: 'text', text: content.slice(cursor) });
    return contentParts;
}

function isNativePrompt(sourcePrompt, affix) {
    if (!sourcePrompt) return false;
    if (!Object.prototype.hasOwnProperty.call(affix, sourcePrompt.role)) return true;
    if (Object.keys(sourcePrompt).some((key) => !['role', 'content'].includes(key) && sourcePrompt[key] != null)) {
        return true;
    }
    const content = sourcePrompt.content;
    if (Array.isArray(content)) {
        return content.some((part) => (
            typeof part !== 'string' && (!part || part.type !== 'text'
                || typeof part.text !== 'string'
                || Object.keys(part).some((key) => !['type', 'text'].includes(key)))
        ));
    }
    return content != null && typeof content === 'object';
}

/**
 * 对消息列表做 v2 的「同名角色合并 + 前后缀 + 分隔符 + 后处理」。
 * 返回新数组；不改传入的 prompt 对象（调用方再用 splice 提交到 data.prompt）。
 */
function squashPrompts(sourcePrompts, settings) {
    const prompts = Array.isArray(sourcePrompts) ? sourcePrompts.slice() : [];
    const newPrompts = [...prompts];
    const out = [];

    let squashRole = settings.role;
    if (settings.role === 'follow') {
        squashRole = newPrompts[0]?.role || 'user';
    }

    let lastRole = '';
    let mergedContent = '';
    const attachments = [];
    const segmentRoles = [];

    const affix = {
        user: resolveAffix(settings.user_prefix, settings.user_suffix),
        assistant: resolveAffix(settings.char_prefix, settings.char_suffix),
        system: resolveAffix(settings.prefix_system, settings.suffix_system),
    };

    let regexSeparator = null;
    if (settings.enable_squashed_separator && settings.squashed_separator_string && settings.squashed_separator_regex) {
        try {
            regexSeparator = new RegExp(settings.squashed_separator_string);
        } catch (error) {
            console.warn('[小美化集] ChatSquash 分隔符正则无效，按普通字符串处理:', error);
        }
    }

    /** 删掉内容里第一个分隔符（正则或普通字符串）以及 clewd 的 no-trans 标记。 */
    const cleanBoundaryText = (text) => {
        if (settings.enable_squashed_separator && settings.squashed_separator_string) {
            if (settings.squashed_separator_regex) {
                const regex = regexSeparator || new RegExp(settings.squashed_separator_string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                text = text.replace(regex, '');
            } else {
                text = text.replace(settings.squashed_separator_string, '');
            }
        }
        if (settings.parse_clewd) text = text.replace('<|no-trans|>', '');
        return text;
    };

    const pushMergedContent = () => {
        if (lastRole && affix[lastRole]) mergedContent += affix[lastRole].suffix;
        const processed = postProcessContent(mergedContent, settings);
        if (settings.re_split && segmentRoles.length > 0) {
            const splitMessages = reSplitContent(processed, affix);
            for (const message of splitMessages) {
                out.push({
                    role: message.role,
                    content: restoreAttachments(message.content, attachments),
                });
            }
        } else {
            out.push({
                role: squashRole,
                content: restoreAttachments(processed, attachments),
            });
        }
        mergedContent = '';
        lastRole = '';
        segmentRoles.length = 0;
    };

    for (const sourcePrompt of newPrompts) {
        // 原生 payload（带 name/tool_calls/signature/reasoning/图片等）必须保留原有 role 与元数据。
        if (isNativePrompt(sourcePrompt, affix)) {
            if (mergedContent) pushMergedContent();

            const content = sourcePrompt.content;
            const next = {
                ...sourcePrompt,
                ...(typeof content === 'string'
                    ? { content: cleanBoundaryText(content) }
                    : Array.isArray(content)
                        ? {
                            content: content.map((part) => {
                                if (typeof part === 'string') return cleanBoundaryText(part);
                                if (part?.type === 'text' && typeof part.text === 'string'
                                    && Object.keys(part).every((key) => ['type', 'text'].includes(key))) {
                                    return { ...part, text: cleanBoundaryText(part.text) };
                                }
                                return part;
                            }),
                        }
                        : {}),
            };
            out.push(next);
            if (settings.role === 'follow') squashRole = sourcePrompt.role;
            lastRole = '';
            continue;
        }

        if (!sourcePrompt) continue;
        const prompt = { ...sourcePrompt };
        if (!prompt.content && !prompt.tool_calls) continue;

        if (Array.isArray(prompt.content)) {
            let textContent = '';
            for (const item of prompt.content) {
                if (typeof item === 'string') {
                    textContent += item;
                } else if (item?.type === 'text') {
                    textContent += item.text;
                } else {
                    textContent += `<｜attachment｜${attachments.length}｜>`;
                    attachments.push(item);
                }
            }
            prompt.content = textContent;
        }
        if (settings.user_role_system && prompt.role === 'system') {
            prompt.role = 'user';
        }

        let separate = false;
        if (settings.enable_squashed_separator && settings.squashed_separator_string) {
            if (settings.squashed_separator_regex) {
                const regex = regexSeparator || new RegExp(settings.squashed_separator_string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
                if (regex.test(prompt.content)) {
                    separate = true;
                    prompt.content = prompt.content.replace(regex, '');
                }
            } else if (prompt.content.includes(settings.squashed_separator_string)) {
                prompt.content = prompt.content.replace(settings.squashed_separator_string, '');
                separate = true;
            }
        }
        if (!separate && settings.parse_clewd) {
            const marker = '<|no-trans|>';
            if (prompt.content.includes(marker)) {
                separate = true;
                prompt.content = prompt.content.replace(marker, '');
            }
        }
        if (prompt.tool_calls || prompt.role === 'tool') {
            separate = true;
        }

        if (separate) {
            if (mergedContent) pushMergedContent();
            if (settings.role === 'follow') squashRole = prompt.role;
            lastRole = '';
            out.push(prompt);
            continue;
        }

        if (prompt.role !== lastRole) {
            if (lastRole) mergedContent += affix[lastRole].suffix;
            mergedContent += affix[prompt.role].prefix;
            segmentRoles.push(prompt.role);
        } else {
            mergedContent += '\n';
        }
        mergedContent += prompt.content;
        lastRole = prompt.role;
    }

    if (mergedContent) pushMergedContent();
    return out;
}

/**
 * v2 的 separate_chat_history 分支：从 promptManager.messages（ChatCompletion 的树）重新组装消息，
 * 只把 chatHistory 相关的消息 squash 掉。ST 1.20.1 中这些根节点由 MessageCollection / Message 组成。
 */
function buildChatFromPromptManager(settings) {
    const messages = promptManager?.messages;
    if (!messages || !Array.isArray(messages.collection)) return null;

    const chat = [];
    const toSquash = [];
    const flush = () => {
        if (toSquash.length > 0) {
            chat.push(...squashPrompts(toSquash, settings));
            toSquash.length = 0;
        }
    };

    for (const item of messages.collection) {
        if (item instanceof MessageCollection) {
            flush();
            if (item.identifier === 'chatHistory') {
                chat.push(...squashPrompts(item.getChat(), settings));
            } else {
                chat.push(...item.getChat());
            }
        } else if (item instanceof Message && (item.content || item.tool_calls)) {
            const message = {
                role: item.role,
                content: item.content,
                ...(item.name ? { name: item.name } : {}),
                ...(item.tool_calls ? { tool_calls: item.tool_calls } : {}),
                ...(item.role === 'tool' ? { tool_call_id: item.identifier } : {}),
                ...(item.signature != null ? { signature: item.signature } : {}),
                ...(item.reasoning != null ? { reasoning: item.reasoning } : {}),
            };
            if (String(item.identifier || '').startsWith('chatHistory')) {
                toSquash.push(message);
            } else {
                flush();
                chat.push(message);
            }
        } else {
            console.warn('[小美化集] ChatSquash 跳过无效或空的消息:', item);
        }
    }
    flush();
    return chat;
}

// ── MacroNest：递归展开嵌套宏 ───────────────────────────────────────────

/**
 * v2 substituteParamsRecursive 的移植（参数改成对象，避免 ST 1.20.1 新旧 substituteParams 签名差异）。
 * 语义：从内向外解析 {{...}}（先让内层宏的结果拼进外层宏的文本），每轮替换的结果再受花括号保护，
 * 防止「宏替换出来的文字」又被当成宏跑一遍。MAX_STEPS 防御未闭合/异常增长。
 */
function substituteParamsRecursive(content, options = {}) {
    let s = String(content);
    if (!s.includes('{{')) return s;

    // v2 用 <|lb|> / <|rb|>，但酒馆自己的标记就是 <|...|>，容易撞。改用私用区里的两个双字符哨兵，
    // 并确认原文不包含它们。
    let left = '\uE000\uE000';
    let right = '\uE001\uE001';
    while (s.includes(left) || s.includes(right)) {
        left += '\uE000';
        right += '\uE001';
    }

    const params = {
        name1Override: options.name1,
        name2Override: options.name2,
        original: options.original,
        groupOverride: options.group,
        replaceCharacterCard: options.replaceCharacterCard ?? true,
        dynamicMacros: options.additionalMacro ?? {},
        postProcessFn: options.postProcessFn,
    };

    const resolveOne = (inner) => {
        const replaced = script.substituteParams(`{{${inner}}}`, params);
        return String(replaced).replaceAll('{', left).replaceAll('}', right);
    };

    let steps = 0;
    while (true) {
        let i = 0;
        const stack = [];
        let replacedThisRound = false;

        while (i < s.length) {
            if (++steps > MAX_MACRO_STEPS) {
                throw new Error(t('sPresetExtras.error.maxMacroSteps'));
            }

            if (s[i] === '{' && s[i + 1] === '{') {
                stack.push(i);
                i += 2;
                continue;
            }

            if (s[i] === '}' && s[i + 1] === '}') {
                if (stack.length > 0) {
                    const start = stack.pop();
                    const inner = s.slice(start + 2, i);
                    const replacement = resolveOne(inner.replaceAll('{', left).replaceAll('}', right));
                    s = s.slice(0, start) + replacement + s.slice(i + 2);
                    i = start + replacement.length;
                    replacedThisRound = true;
                    continue;
                }
                i += 2;
                continue;
            }
            i += 1;
        }

        if (!replacedThisRound) break;
    }

    return s.replaceAll(left, '{').replaceAll(right, '}');
}

// 结构化 content（OpenAI 多模态 part 数组等）里不应被宏替换的字段。
const STRUCTURED_SKIP_KEYS = new Set([
    'data', 'url', 'b64_json', 'image_url', 'video_url', 'audio_url',
    'inlineData', 'inline_data', 'file_data', 'fileData', 'source',
]);

/**
 * 递归展开结构化 content 中的文字：字符串 / 文本 part 走 substituteParamsRecursive；
 * 图片、音视频等二进制引用原样保留，不把数组 String() 成 "[object Object]"。
 */
function expandStructuredContent(value, options, depth = 0, seen = new WeakSet()) {
    if (typeof value === 'string') return substituteParamsRecursive(value, options);
    if (value === null || typeof value !== 'object') return value;
    if (depth > 64) return value;
    if (seen.has(value)) return value;

    if (Array.isArray(value)) {
        seen.add(value);
        let changed = false;
        const next = value.map((item) => {
            const replaced = expandStructuredContent(item, options, depth + 1, seen);
            if (replaced !== item) changed = true;
            return replaced;
        });
        return changed ? next : value;
    }

    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;

    seen.add(value);
    let changed = false;
    let next = null;
    for (const key of Object.keys(value)) {
        if (STRUCTURED_SKIP_KEYS.has(key)) continue;
        const before = value[key];
        let after = before;
        if (typeof before === 'string') {
            if (before.includes('{{')) after = substituteParamsRecursive(before, options);
        } else if (before && typeof before === 'object') {
            after = expandStructuredContent(before, options, depth + 1, seen);
        }
        if (after !== before) {
            if (!next) next = { ...value };
            next[key] = after;
            changed = true;
        }
    }
    return changed ? next : value;
}

// ── 模块对象 ───────────────────────────────────────────────────────────

export const SPresetExtras = {
    name: 'spreset_extras',

    _eventsBound: false,
    _onGenerateAfterData: null,
    _onCompletionSettingsReady: null,
    _reorderListeners: null,

    _macroTarget: null,
    _macroOriginal: null,
    _macroWrapper: null,
    _macroPromptCtor: null,

    _lastRun: null,

    init() {
        getDisplaySettings();
        globalThis.__stmdSPresetExtras = this;
        this.bindEvents();
        this.syncMacroPatch();
    },

    /** 读全局总开关：'chatSquash' | 'macroNest'（也接受 display 完整键名）。 */
    isEnabled(key) {
        const settingKey = resolveGlobalKey(key);
        if (!settingKey) return false;
        return Boolean(getDisplaySettings()[settingKey]);
    },

    /** 改全局总开关并立即生效（MacroNest 会当场打上 / 拆掉 preparePrompt 补丁）。 */
    setEnabled(key, enabled) {
        const settingKey = resolveGlobalKey(key);
        if (!settingKey) return false;
        if (enabled) {
            const title = t(settingKey === 'presetMacroNest'
                ? 'sPresetExtras.featureTitle.macroNest'
                : 'sPresetExtras.featureTitle.chatSquash');
            if (!confirmTavernHelperConflict(title)) return false;
        }
        getDisplaySettings()[settingKey] = Boolean(enabled);
        saveSettings();
        if (settingKey === 'presetMacroNest') {
            this.syncMacroPatch();
        }
        return true;
    },

    bindEvents() {
        if (this._eventsBound) return;
        const eventSource = script.eventSource;
        const eventTypes = script.event_types || {};
        if (!eventSource?.on) return;
        this._eventsBound = true;

        const generateEvent = eventTypes.GENERATE_AFTER_DATA || 'generate_after_data';
        const settingsReadyEvent = eventTypes.CHAT_COMPLETION_SETTINGS_READY || 'chat_completion_settings_ready';
        const appReadyEvent = eventTypes.APP_READY || 'app_ready';
        const settingsUpdatedEvent = eventTypes.SETTINGS_UPDATED || 'settings_updated';
        const presetChangedEvent = eventTypes.OAI_PRESET_CHANGED_AFTER || 'oai_preset_changed_after';

        this._onGenerateAfterData = (data) => this.handleGenerateAfterData(data);
        eventSource.on(generateEvent, this._onGenerateAfterData);
        eventSource.makeLast?.(generateEvent, this._onGenerateAfterData);

        this._onCompletionSettingsReady = (data) => this.applyStopStrings(data);
        eventSource.on(settingsReadyEvent, this._onCompletionSettingsReady);

        // 和 v2 一样：设置更新 / app ready 后把 GENERATE_AFTER_DATA 处理器重新放到队尾。
        // 这是公共 EventEmitter 的 makeLast（数组内移动），不覆盖 eventSource.on，也不动别人的监听器。
        this._reorderListeners = () => {
            eventSource.makeLast?.(generateEvent, this._onGenerateAfterData);
            this.syncMacroPatch();
        };
        eventSource.on(appReadyEvent, this._reorderListeners);
        eventSource.on(settingsUpdatedEvent, this._reorderListeners);
        eventSource.on(presetChangedEvent, this._reorderListeners);
    },

    // ── ChatSquash：GENERATE_AFTER_DATA 上改写 payload.prompt（消息数组）─

    handleGenerateAfterData(data) {
        // 兜底：如果 promptManager 初始化得比本模块晚，借一次生成事件把 MacroNest 补丁补上。
        if (this.isEnabled('macroNest')) this.syncMacroPatch();
        if (!this.isEnabled('chatSquash')) return;
        if (!Array.isArray(data?.prompt)) return;

        const settings = readPresetExtras().chatSquash;
        const beforeCount = data.prompt.length;

        // v2 行为：ChatSquash 关着时，仍允许只开 squashed_post_script 对原消息数组做后处理。
        // 这段同样由全局开关先挡住；关闭后等同于没有这段代码。
        if (!settings.enabled) {
            let ok = true;
            if (settings.squashed_post_script_enable) {
                try {
                    runPostScript(data.prompt, true, settings);
                } catch (error) {
                    ok = false;
                    console.warn('[小美化集] ChatSquash 原消息后处理失败:', error);
                }
            }
            this._lastRun = {
                at: new Date().toISOString(),
                ok,
                mode: settings.squashed_post_script_enable ? 'post-script-only' : 'disabled',
                before: beforeCount,
                after: data.prompt.length,
            };
            return;
        }

        try {
            // 在浅拷贝上操作；消费条件标签也只会改这些副本里的 content（内部数组/对象走纯函数拷贝），
            // 全部成功后才一次性写回 data.prompt。中途抛错时原 payload 还没被触碰。
            const working = data.prompt.map((prompt) => (
                prompt && typeof prompt === 'object' ? { ...prompt } : prompt
            ));

            if (!consumeConditionalTag(working, settings)) {
                this._lastRun = {
                    at: new Date().toISOString(),
                    ok: true,
                    mode: 'conditional-bypass',
                    before: beforeCount,
                    after: beforeCount,
                };
                return;
            }

            let result;
            let mode = 'squash';
            if (settings.separate_chat_history) {
                const rebuilt = buildChatFromPromptManager(settings);
                if (rebuilt) {
                    consumeConditionalTag(rebuilt, settings);
                    result = rebuilt;
                    mode = 'separate-chat-history';
                } else {
                    console.warn('[小美化集] ChatSquash separate_chat_history 找不到 promptManager.messages，退回普通合并');
                    result = squashPrompts(working, settings);
                }
            } else {
                result = squashPrompts(working, settings);
            }

            data.prompt.length = 0;
            // 不用 push(...result)：极长消息列表下展开实参会撞参数个数上限。
            for (const message of result) data.prompt.push(message);
            this._lastRun = {
                at: new Date().toISOString(),
                ok: true,
                mode,
                before: beforeCount,
                after: data.prompt.length,
            };
        } catch (error) {
            console.warn('[小美化集] ChatSquash 处理失败，已保留原 prompt:', error);
            this._lastRun = {
                at: new Date().toISOString(),
                ok: false,
                mode: 'error',
                before: beforeCount,
                after: data.prompt.length,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    },

    // ── ChatSquash：CHAT_COMPLETION_SETTINGS_READY 上补 stop strings ──────

    applyStopStrings(data) {
        if (!this.isEnabled('chatSquash')) return;
        if (!data || typeof data !== 'object') return;

        const settings = readPresetExtras().chatSquash;
        if (!settings.enabled || !settings.enable_stop_string || !settings.stop_string) return;

        let stops;
        try {
            const parsed = JSON.parse(settings.stop_string);
            stops = Array.isArray(parsed) ? parsed : [settings.stop_string];
        } catch {
            stops = [settings.stop_string];
        }
        stops = stops.filter((item) => typeof item === 'string' && item.length > 0);
        if (stops.length === 0) return;

        if (Array.isArray(data.stop)) {
            data.stop = data.stop.filter((item) => !stops.includes(item));
            data.stop.push(...stops);
        } else {
            data.stop = stops.slice();
        }
    },

    // ── MacroNest：promptManager.preparePrompt 的临时补丁 ──────────────────

    _makeMacroWrapper(original) {
        const extras = this;
        const wrapper = function spresetMacroNestPreparePrompt(prompt, originalArg = null) {
            // 全局开关按调用时实时判断：即使未能安全拆除补丁（被别的模块包了一层），关掉后也立即旁路。
            if (!extras.isEnabled('macroNest')) {
                return original.apply(this, arguments);
            }
            const preset = readPresetExtras();
            if (!preset.macroNest || !prompt || !prompt.content) {
                return original.apply(this, arguments);
            }

            try {
                if (!extras._macroPromptCtor) {
                    const probe = original.apply(this, arguments);
                    extras._macroPromptCtor = probe?.constructor || null;
                }
                const PromptCtor = extras._macroPromptCtor;
                if (typeof PromptCtor !== 'function') {
                    return original.apply(this, arguments);
                }

                const groupMembers = typeof this?.getActiveGroupCharacters === 'function'
                    ? this.getActiveGroupCharacters()
                    : [];
                const group = Array.isArray(groupMembers) && groupMembers.length > 0
                    ? groupMembers.join(', ')
                    : null;

                const options = {
                    name1: null,
                    name2: null,
                    original: typeof originalArg === 'string' ? originalArg : null,
                    group,
                    replaceCharacterCard: true,
                    additionalMacro: {},
                    postProcessFn: (text) => text,
                };

                const prepared = Reflect.construct(PromptCtor, [prompt]);
                const content = prompt.content;
                prepared.content = typeof content === 'string'
                    ? substituteParamsRecursive(content, options)
                    : expandStructuredContent(content, options);
                return prepared;
            } catch (error) {
                console.error('[小美化集] MacroNest preparePrompt 失败:', error);
                throw error;
            }
        };
        Object.defineProperty(wrapper, '__stmdSPresetMacroNest', { value: true });
        return wrapper;
    },

    syncMacroPatch() {
        if (!this.isEnabled('macroNest')) {
            this.uninstallMacroPatch();
            return;
        }

        const manager = promptManager;
        if (!manager || typeof manager.preparePrompt !== 'function') return;

        if (this._macroTarget === manager) {
            if (manager.preparePrompt === this._macroWrapper) return;
            if (manager.preparePrompt === this._macroOriginal) {
                // 有别的代码把原生方法放回去了：清掉旧记录，下面重新装一遍。
                this._macroTarget = null;
                this._macroOriginal = null;
                this._macroWrapper = null;
            } else {
                // 我们的 wrapper 被别的模块包了一层：不能重复包裹，让链里的 wrapper 自己按开关旁路。
                return;
            }
        }

        if (this._macroTarget) this.uninstallMacroPatch();

        const original = manager.preparePrompt;
        if (original?.__stmdSPresetMacroNest) return;

        const wrapper = this._makeMacroWrapper(original);
        this._macroTarget = manager;
        this._macroOriginal = original;
        this._macroWrapper = wrapper;
        manager.preparePrompt = wrapper;
    },

    uninstallMacroPatch() {
        const manager = this._macroTarget;
        if (!manager) return;

        if (manager.preparePrompt === this._macroWrapper) {
            manager.preparePrompt = this._macroOriginal;
            this._macroTarget = null;
            this._macroOriginal = null;
            this._macroWrapper = null;
            return;
        }

        // 有人在我们的 wrapper 之上又包了一层：不能抽掉自己（会连别人一起删），
        // 让 wrapper 按实时全局开关自行旁路即可。
        debug('[预设附加] preparePrompt 补丁被其它模块包了一层，保留 wrapper 以安全旁路');
    },

    // ── 自测 / 排查 ───────────────────────────────────────────────────────

    getStatus() {
        const extras = readPresetExtras();
        const globalChatSquash = this.isEnabled('chatSquash');
        const globalMacroNest = this.isEnabled('macroNest');
        const { squashed_post_script: postScript, ...chatSquashBrief } = extras.chatSquash;

        const eventSource = script.eventSource;
        const eventTypes = script.event_types || {};
        const generateEvent = eventTypes.GENERATE_AFTER_DATA || 'generate_after_data';
        const settingsReadyEvent = eventTypes.CHAT_COMPLETION_SETTINGS_READY || 'chat_completion_settings_ready';
        const generateListeners = eventSource?.events?.[generateEvent] || [];
        const settingsListeners = eventSource?.events?.[settingsReadyEvent] || [];

        return {
            switches: {
                presetChatSquash: globalChatSquash,
                presetMacroNest: globalMacroNest,
            },
            global: {
                chatSquash: globalChatSquash,
                macroNest: globalMacroNest,
                presetChatSquash: globalChatSquash,
                presetMacroNest: globalMacroNest,
            },
            presetName: oai_settings?.preset_settings_openai || '',
            preset: {
                chatSquashEnabled: extras.chatSquash.enabled,
                macroNest: extras.macroNest,
                chatSquash: {
                    ...chatSquashBrief,
                    squashed_post_script_length: String(postScript || '').length,
                },
            },
            effective: {
                chatSquash: globalChatSquash && extras.chatSquash.enabled,
                chatSquashPostScript: globalChatSquash && Boolean(extras.chatSquash.squashed_post_script_enable),
                macroNest: globalMacroNest && extras.macroNest,
            },
            hooks: {
                generateAfterData: this._onGenerateAfterData ? generateListeners.includes(this._onGenerateAfterData) : false,
                generateAfterDataIsLast: this._onGenerateAfterData
                    ? generateListeners[generateListeners.length - 1] === this._onGenerateAfterData
                    : false,
                chatCompletionSettingsReady: this._onCompletionSettingsReady
                    ? settingsListeners.includes(this._onCompletionSettingsReady)
                    : false,
                macroPatched: Boolean(this._macroTarget && this._macroWrapper
                    && this._macroTarget.preparePrompt === this._macroWrapper),
                macroTargetIsCurrent: Boolean(this._macroTarget) && this._macroTarget === promptManager,
                macroCurrentIsOriginal: Boolean(this._macroOriginal)
                    && promptManager?.preparePrompt === this._macroOriginal,
                macroCurrentHasMarker: Boolean(promptManager?.preparePrompt?.__stmdSPresetMacroNest),
                promptManagerReady: Boolean(promptManager),
            },
            lastRun: this._lastRun,
        };
    },

    debugInfo() {
        return this.getStatus();
    },
};

/** 给单测/排查用的纯函数出口；业务代码请只用 SPresetExtras。 */
export const __spresetExtrasInternals = Object.freeze({
    CHAT_SQUASH_DEFAULTS,
    normalizeChatSquash,
    readPresetExtras,
    consumeConditionalTag,
    squashPrompts,
    reSplitContent,
    substituteParamsRecursive,
    expandStructuredContent,
    applyClewdProcessing,
    runPostScript,
    buildChatFromPromptManager,
});
