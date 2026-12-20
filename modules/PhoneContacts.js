/**
 * 查手机 · 玩家角色通讯录
 *
 * 一个纯前端的实验功能：把玩家角色卡库里的名字包装成「手机通讯录」。
 *   - 开启后注册只读工具 read_player_phone_contacts；
 *   - 在 system 提示里加一段引导：剧情里想看玩家手机、想知道手机里都有谁、
 *     想了解玩家联系人/社交圈时，调用这个工具；
 *   - 工具只返回角色名（count + contacts），不含设定、头像或聊天内容；
 *   - 关掉开关：注销工具、移除提示、解绑事件，等于这段代码没打过。
 *
 * 需要 Chat Completion 模型支持 function calling，并且酒馆开了 Enable function calling。
 * 提示里的 filter 会在「当前不支持工具调用」时自动跳过，不会误导模型。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const SETTINGS_KEY = 'stmd_phone_contacts';
const TOOL_NAME = 'read_player_phone_contacts';
const PROMPT_KEY = 'stmd_phone_contacts';

const HINT = '【手机通讯录】你可以查看玩家的手机通讯录：当剧情里你想看玩家的手机、想知道玩家手机里都有谁、或想了解玩家的联系人/社交圈时，调用工具 read_player_phone_contacts。它只返回联系人名字。把返回的名字当作你在手机里看到的内容，用角色口吻自然地继续剧情；不要提到工具、系统提示或“角色卡”。没有这种意图时不要调用。';

const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
});

export const PhoneContactsModule = {
    name: SETTINGS_KEY,
    defaultSettings: DEFAULT_SETTINGS,

    /** @type {(() => void) | null} */
    _chatHandler: null,

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = { ...this.defaultSettings };
        }
        const settings = extension_settings[this.name];
        for (const key of Object.keys(this.defaultSettings)) {
            if (settings[key] === undefined) settings[key] = this.defaultSettings[key];
        }
        return settings;
    },

    save() {
        try {
            script.saveSettingsDebounced?.();
        } catch (error) {
            debug('[查手机] 保存设置失败', error);
        }
    },

    init() {
        window.__stmdPhoneContacts = this;   // 调试/自测出口
        const settings = this.getSettings();
        if (settings.enabled) this.mount();
        debug(`[查手机] 初始化：${settings.enabled ? '开' : '关'}`);
    },

    setEnabled(enabled) {
        this.getSettings().enabled = Boolean(enabled);
        this.save();
        if (enabled) this.mount();
        else this.unmount();
        debug(`[查手机] 切换：${enabled ? '开' : '关'}`);
    },

    mount() {
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (!ctx?.registerFunctionTool) {
            debug('[查手机] 当前酒馆没有 registerFunctionTool，跳过');
            return;
        }

        ctx.registerFunctionTool({
            name: TOOL_NAME,
            displayName: '查看玩家手机通讯录',
            description: '查看玩家手机里的联系人名字，用来模拟“查看玩家手机/通讯录”的场景。当角色想看玩家的手机、想知道玩家手机里都有谁、或想了解玩家的联系人/社交圈时调用。只返回联系人名字（来自玩家的角色卡库），不包含角色设定、头像或聊天内容；没有这种意图时不要调用。',
            parameters: {
                $schema: 'http://json-schema.org/draft-04/schema#',
                type: 'object',
                properties: {},
            },
            action: async () => {
                const c = globalThis.SillyTavern?.getContext?.();
                const characters = Array.isArray(c?.characters) ? c.characters : [];
                const contacts = characters
                    .filter(character => character && typeof character.name === 'string' && character.name.trim().length > 0)
                    .map(character => character.name);
                return JSON.stringify({ count: contacts.length, contacts });
            },
            formatMessage: () => '正在翻看玩家的手机通讯录…',
        });

        this.applyHint();
        if (!this._chatHandler) {
            this._chatHandler = () => this.applyHint();
            script.eventSource?.on?.(script.event_types.CHAT_CHANGED, this._chatHandler);
        }
    },

    unmount() {
        const ctx = globalThis.SillyTavern?.getContext?.();
        try {
            ctx?.unregisterFunctionTool?.(TOOL_NAME);
        } catch (error) {
            debug('[查手机] 注销工具失败', error);
        }
        try {
            script.setExtensionPrompt(
                PROMPT_KEY,
                '',
                script.extension_prompt_types.IN_PROMPT,
                0,
                false,
                script.extension_prompt_roles.SYSTEM,
            );
        } catch (error) {
            debug('[查手机] 清除引导提示失败', error);
        }
        if (this._chatHandler) {
            try {
                script.eventSource?.off?.(script.event_types.CHAT_CHANGED, this._chatHandler);
            } catch (error) {
                debug('[查手机] 解绑聊天切换事件失败', error);
            }
            this._chatHandler = null;
        }
    },

    /**
     * 设置引导提示。切聊天 / 开新聊天时酒馆会清空 extension_prompts，所以要重新挂。
     * filter 让提示只在「当前 API 与模型支持工具调用」时生效。
     */
    applyHint() {
        if (!this.getSettings().enabled) return;
        try {
            script.setExtensionPrompt(
                PROMPT_KEY,
                HINT,
                script.extension_prompt_types.IN_PROMPT,
                0,
                false,
                script.extension_prompt_roles.SYSTEM,
                () => {
                    try {
                        return !!globalThis.SillyTavern?.getContext?.().isToolCallingSupported();
                    } catch {
                        return false;
                    }
                },
            );
        } catch (error) {
            debug('[查手机] 设置引导提示失败', error);
        }
    },

    renderSettingsHtml() {
        return `
            <div class="sub-setting-description">
                开启后，当角色在剧情里想看你的手机、想知道你手机里都有谁、或想了解你的联系人/社交圈时，会调用只读工具
                <code>read_player_phone_contacts</code>，把你角色卡库里的角色名当作“手机通讯录联系人”交给他。只返回名字，不含设定、头像或聊天内容。
            </div>
            <div class="sub-setting-description">
                触发由模型自己判断：有查看手机的意图时才会调用，不是关键词硬触发；模型不调用时，那句话就只是一句台词。
                需要 Chat Completion 模型支持工具调用，并在「AI Response Configuration」打开 <b>Enable function calling</b>。
                续写、扮演和后台静默提示不能触发工具。
            </div>`;
    },
};
