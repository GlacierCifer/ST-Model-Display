/**
 * 性能优化 · 从酒馆助手 4.12.3 的「优化」页迁来的纯前端功能。
 *
 * 保留真正有实现、且对当前配置生效的四项：
 *   - 聊天只渲染最近 N 条（better_message_to_load）
 *   - 预设上下文上限解锁到 2,000,000（maximize_preset_context_length）
 *   - 世界书全局设置采用推荐值（force_recommended_worldbook_global_settings）
 *   - 关闭与酒馆助手预设功能不兼容的选项（disable_incompatible_option）
 *
 * 酒馆助手源码里还有 better_character_update / export / deletion 和
 * save_preset_when_saving_preset_entries 四个开关，但 4.12.3 源码只有设置与 UI、
 * 没有实际实现，所以不搬；空开关不算职责。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { oai_settings } from '../../../../../scripts/openai.js';
import { power_user } from '../../../../../scripts/power-user.js';
import { debug } from './util.js';
import { confirmTavernHelperConflict } from './shared/tavern-helper.js';
import { t } from './shared/messages.js';

const DEFAULTS = {
    chatRenderWindow: false,
    presetMaxContext: false,
    presetLorebookRecommended: false,
    presetDisableIncompatible: false,
};
const FEATURE_TITLE_KEYS = {
    chatRenderWindow: 'tavernOptimize.title.chatRenderWindow',
    presetMaxContext: 'tavernOptimize.title.presetMaxContext',
    presetLorebookRecommended: 'tavernOptimize.title.presetLorebookRecommended',
    presetDisableIncompatible: 'tavernOptimize.title.presetDisableIncompatible',
};
const MAX_CONTEXT = 2000000;
const LOREBOOK_SETTINGS = {
    scan_depth: 2,
    context_percentage: 100,
    budget_cap: 0,
    min_activations: 0,
    max_depth: 0,
    max_recursion_steps: 0,
    insertion_strategy: 'character_first',
    include_names: false,
    recursive: true,
    case_sensitive: false,
    match_whole_words: false,
    use_group_scoring: false,
    overflow_alert: false,
};
const INCOMPATIBLE_OPTIONS = {
    auto_fix_generated_markdown: false,
    trim_sentences: false,
    forbid_external_media: false,
    encode_tags: false,
    allow_name1_display: true,
    allow_name2_display: true,
};

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[性能优化] 设置保存失败', error);
    }
}

export const TavernOptimize = {
    name: 'tavern_optimize',

    _bound: false,
    _presetChanged: null,
    _messageHandler: null,
    _deleteHandler: null,

    init() {
        getDisplaySettings();
        globalThis.__stmdTavernOptimize = this;
        this.bindEvents();
        this.applyChatRenderWindow();
        this.applyPresetMaxContext();
        if (this.isEnabled('presetLorebookRecommended')) this.applyRecommendedLorebook();
        if (this.isEnabled('presetDisableIncompatible')) this.applyIncompatibleOptions();
    },

    isEnabled(key) {
        return Boolean(getDisplaySettings()[key]);
    },

    setEnabled(key, enabled) {
        if (!(key in DEFAULTS)) return;
        if (enabled && !confirmTavernHelperConflict(t(FEATURE_TITLE_KEYS[key]))) return;
        getDisplaySettings()[key] = Boolean(enabled);
        saveSettings();
        if (key === 'chatRenderWindow') this.applyChatRenderWindow();
        if (key === 'presetMaxContext') this.applyPresetMaxContext();
        if (key === 'presetLorebookRecommended' && enabled) this.applyRecommendedLorebook();
        if (key === 'presetDisableIncompatible' && enabled) this.applyIncompatibleOptions();
    },

    bindEvents() {
        if (this._bound) return;
        this._bound = true;
        const es = script.eventSource;
        const et = script.event_types || {};

        this._messageHandler = (messageId) => {
            if (!this.isEnabled('chatRenderWindow')) return;
            const chat = script.chat || [];
            if (Number(messageId) >= chat.length - 1) this.trimRenderedMessages();
        };
        for (const name of [et.CHARACTER_MESSAGE_RENDERED, et.USER_MESSAGE_RENDERED]) {
            if (name) es?.on?.(name, this._messageHandler);
        }
        this._deleteHandler = () => {
            if (this.isEnabled('chatRenderWindow')) void this.auditChatMessages();
        };
        if (et.MESSAGE_DELETED) es?.on?.(et.MESSAGE_DELETED, this._deleteHandler);

        this._presetChanged = () => this.applyPresetMaxContext();
        const presetEvent = et.OAI_PRESET_CHANGED_AFTER || 'oai_preset_changed_after';
        if (es?.on) es.on(presetEvent, this._presetChanged);
    },

    // ── 聊天：只渲染最近 N 条 ──────────────────────────────────────────────

    applyChatRenderWindow() {
        const enabled = this.isEnabled('chatRenderWindow');
        const $input = $('#chat_truncation, #chat_truncation_counter');
        const $text = $input.parent().find('[data-i18n="# Messages to Load"]');
        if (enabled) {
            const text = $text.text();
            if (text) {
                $text.attr('data-stmd-original-text', text);
                // 后两个是酒馆中文 / 繁体界面原文，仅用于匹配，不会直接显示
                if (text === '# Msg. to Load') $text.text(t('tavernOptimize.msgToRender'));
                else if (text === '要加载 # 条消息') $text.text(t('tavernOptimize.msgToRender'));
                else if (text === '每頁載入的訊息數') $text.text(t('tavernOptimize.msgPerPageRender'));
            }
            $input.attr('step', 1);
            return;
        }
        const original = $text.attr('data-stmd-original-text');
        if (original) $text.text(original);
        $input.attr('step', 5);
    },

    trimRenderedMessages() {
        const truncation = Number(power_user.chat_truncation) || 0;
        if (!(truncation > 0)) return;
        let $mes = $('#chat > .mes');
        if ($mes.length <= truncation) return;
        $mes.slice(0, $mes.length - truncation).remove();
        $mes = $('#chat > .mes');
        const firstMesId = Number($mes.first().attr('mesid'));
        const $more = $('#show_more_messages');
        if (firstMesId > 0 && $more.length === 0) {
            $('#chat').append('<div id="show_more_messages">Show more messages</div>');
        } else if (firstMesId === 0 && $more.length > 0) {
            $more.remove();
        }
    },

    async auditChatMessages() {
        const truncation = Number(power_user.chat_truncation) || 0;
        if (!(truncation > 0)) return;
        const chat = script.chat || [];
        const firstMesId = $('#chat > .mes').first().attr('mesid');
        const lastShowed = firstMesId ? Number(firstMesId) : undefined;
        if (lastShowed === undefined || chat.length - truncation < lastShowed) {
            const shouldShow = [];
            for (let id = Math.max(0, chat.length - truncation); id < (lastShowed ?? chat.length); id++) shouldShow.push(id);
            for (const messageId of shouldShow) {
                const message = chat[messageId];
                if (!message || typeof script.addOneMessage !== 'function') continue;
                script.addOneMessage(message, { insertBefore: lastShowed, forceId: messageId, scroll: false });
                const event = message.is_user
                    ? script.event_types?.USER_MESSAGE_RENDERED
                    : script.event_types?.CHARACTER_MESSAGE_RENDERED;
                if (event) await script.eventSource?.emit?.(event, messageId);
            }
            script.scrollChatToBottom?.({ waitForFrame: true });
        }
    },

    // ── 预设：最大化上下文 ────────────────────────────────────────────────

    applyPresetMaxContext() {
        if (!this.isEnabled('presetMaxContext')) return;
        try {
            if (oai_settings.max_context_unlocked === true && oai_settings.openai_max_context === MAX_CONTEXT) return;
            const $unlocked = $('#oai_max_context_unlocked');
            const $context = $('#openai_max_context');
            if (!$context.length) return;
            $unlocked.prop('checked', true).trigger('input');
            $context.attr('max', MAX_CONTEXT).val(MAX_CONTEXT).trigger('input');
            // 有些事件被锁 / 被别的扩展拦住时，保证对象里也真的写入
            oai_settings.max_context_unlocked = true;
            oai_settings.openai_max_context = MAX_CONTEXT;
        } catch (error) {
            debug('[性能优化] 最大化上下文失败', error);
        }
    },

    // ── 预设：世界书推荐全局设置 ─────────────────────────────────────────

    applyRecommendedLorebook() {
        try {
            const values = LOREBOOK_SETTINGS;
            const toInput = [];
            const toChange = [];
            // 只有值真的不一样才写、才触发事件：ST 的 input/change 处理器不便宜，
            // 启动时对着「已经是推荐值」的 DOM 重放 13 个事件纯属白做（实测约 40ms）。
            const setVal = (selector, value, bucket = toInput) => {
                const $el = $(selector);
                if (!$el.length || String($el.val()) === String(value)) return;
                $el.val(value);
                bucket.push(selector);
            };
            const setCheck = (selector, value, bucket = toInput) => {
                const $el = $(selector);
                const want = Boolean(value);
                if (!$el.length || $el.prop('checked') === want) return;
                $el.prop('checked', want);
                bucket.push(selector);
            };
            setVal('#world_info_depth', values.scan_depth);
            setVal('#world_info_budget', values.context_percentage);
            setVal('#world_info_budget_cap', values.budget_cap);
            setVal('#world_info_min_activations', values.min_activations);
            setVal('#world_info_min_activations_depth_max', values.max_depth);
            setVal('#world_info_max_recursion_steps', values.max_recursion_steps);
            const converted = { evenly: 0, character_first: 1, global_first: 2 }[values.insertion_strategy];
            setVal('#world_info_character_strategy', converted, toChange);
            setCheck('#world_info_include_names', values.include_names);
            setCheck('#world_info_recursive', values.recursive);
            setCheck('#world_info_case_sensitive', values.case_sensitive);
            setCheck('#world_info_match_whole_words', values.match_whole_words);
            setCheck('#world_info_use_group_scoring', values.use_group_scoring, toChange);
            setCheck('#world_info_overflow_alert', values.overflow_alert, toChange);
            if (toInput.length) $(toInput.join(', ')).trigger('input');
            if (toChange.length) $(toChange.join(', ')).trigger('change');
        } catch (error) {
            debug('[性能优化] 写入世界书推荐设置失败', error);
        }
    },

    // ── 预设：禁用不兼容选项 ─────────────────────────────────────────────

    applyIncompatibleOptions() {
        try {
            let changed = false;
            for (const [key, expected] of Object.entries(INCOMPATIBLE_OPTIONS)) {
                if (power_user[key] === expected) continue;
                power_user[key] = expected;
                const el = document.getElementById(key);
                if (el instanceof HTMLInputElement) el.checked = expected;
                changed = true;
            }
            if (changed) script.saveSettingsDebounced?.();
        } catch (error) {
            debug('[性能优化] 禁用不兼容选项失败', error);
        }
    },

    debugInfo() {
        return {
            settings: Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, this.isEnabled(key)])),
            chatTruncation: power_user.chat_truncation,
            renderedMessages: $('#chat > .mes').length,
            maxContextUnlocked: oai_settings.max_context_unlocked,
            openaiMaxContext: oai_settings.openai_max_context,
        };
    },
};
