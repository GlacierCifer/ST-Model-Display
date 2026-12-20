/**
 * 翻设备 · 玩家设备内容
 *
 * 一个纯前端的实验功能：把玩家角色卡库里的名字包装成「随身设备里的内容」。
 *   - 开启后注册只读工具 read_player_device_contents；
 *   - 在 system 提示里加一段引导：剧情里想看玩家的手机/终端/通讯器里有什么时，
 *     调用这个工具；
 *   - 工具只返回各条目的名字（count + items），不含设定、头像或聊天内容；
 *   - 工具调用后：隐藏「工具调用」和只含思维链的中间助手楼层，显示一行
 *     「角色名正在翻看你的设备……」；最终回复到达后删掉中间助手占位，把
 *     工具记录改写成一条常驻的小提示（以后回顾记录也能看到），只留那条回复；
 *   - 关掉开关：注销工具、移除提示、解绑事件，等于这段代码没打过。
 *
 * 需要 Chat Completion 模型支持 function calling，并且酒馆开了 Enable function calling。
 * 提示里的 filter 会在「当前不支持工具调用」时自动跳过，不会误导模型。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { escapeHtml, debug } from './util.js';
import { isCooldownSatisfied } from './shared/tool-cadence.js';
import { ChatRecordsModule } from './ChatRecords.js';

const SETTINGS_KEY = 'stmd_phone_contacts';
const TOOL_NAME = 'read_player_device_contents';
const PROMPT_KEY = 'stmd_phone_contacts';

const HINT = '【随身设备】你可以查看玩家随身设备里的内容：当剧情里你想看玩家的手机、终端、通讯器或类似的随身设备里有什么时，调用工具 read_player_device_contents。它返回设备里各条目的名字——可能是联系人、应用、助手、模拟器、工具或资料。把返回的名字当作你在设备里看到的内容，用角色口吻自然地继续剧情；按当前世界观称呼这些东西，不要一律说成联系人，也不要提到工具、系统提示或“角色卡”。每次回复只调用一次这个工具；如果上文已经有它的结果，就直接把结果当作你在设备里看到的内容继续写正文，不要重复调用；没有这种意图时不要调用。';

const DEFAULT_SETTINGS = Object.freeze({
    enabled: false,
    deviceEnabled: true,
    chatRecordsEnabled: true,
    cooldownFloors: 0,
});

export const PhoneContactsModule = {
    name: SETTINGS_KEY,
    defaultSettings: DEFAULT_SETTINGS,

    /** @type {(() => void) | null} */
    _chatHandler: null,
    /** @type {((generateData: any) => void) | null} */
    _toolChoiceHandler: null,
    /** @type {{ chatId: string, prevMessage: any, toolMessage: any, hiddenElements: HTMLElement[], hint: HTMLElement | null, hintText: string } | null} */
    _pendingCollapse: null,
    /** @type {Array<[string, (...args: any[]) => any]> | null} */
    _flowHandlers: null,
    _mounted: false,

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = { ...this.defaultSettings, hiddenAvatars: [] };
        }
        const settings = extension_settings[this.name];
        for (const key of Object.keys(this.defaultSettings)) {
            if (settings[key] === undefined) settings[key] = this.defaultSettings[key];
        }
        if (!Array.isArray(settings.hiddenAvatars)) settings.hiddenAvatars = [];
        return settings;
    },

    save() {
        try {
            script.saveSettingsDebounced?.();
        } catch (error) {
            debug('[翻设备] 保存设置失败', error);
        }
    },

    init() {
        window.__stmdPhoneContacts = this;   // 调试/自测出口
        const settings = this.getSettings();
        this.applyState();
        debug(`[翻设备] 初始化：${settings.enabled ? '开' : '关'}`);
    },

    setEnabled(enabled) {
        this.getSettings().enabled = Boolean(enabled);
        this.save();
        this.applyState();
        ChatRecordsModule.applyState();
        debug(`[翻设备] 切换：${enabled ? '开' : '关'}`);
    },

    /** 卡片内部的「查看设备内容」独立开关。 */
    setDeviceEnabled(enabled) {
        this.getSettings().deviceEnabled = Boolean(enabled);
        this.save();
        this.applyState();
    },

    /** 总开关 + 内部独立开关 → 真正挂载还是卸载设备工具。 */
    applyState() {
        const settings = this.getSettings();
        const shouldMount = Boolean(settings.enabled) && settings.deviceEnabled !== false;
        if (shouldMount && !this._mounted) this.mount();
        else if (!shouldMount && this._mounted) this.unmount();
    },

    mount() {
        if (this._mounted) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (!ctx?.registerFunctionTool) {
            debug('[翻设备] 当前酒馆没有 registerFunctionTool，跳过');
            return;
        }

        ctx.registerFunctionTool({
            name: TOOL_NAME,
            displayName: '查看玩家随身设备',
            description: '查看玩家随身设备里有什么。返回设备中条目的名字列表，可能是联系人、应用、助手、模拟器、工具、资料等。当角色想看玩家的手机、终端、通讯器或随身设备里有什么时调用。只返回名字，不含具体设定、头像或聊天内容；玩家设为不给看的条目不会出现；每次回复调用一次就够，拿到结果后直接继续写，不要重复调用；没有这种意图时不要调用。',
            parameters: {
                $schema: 'http://json-schema.org/draft-04/schema#',
                type: 'object',
                properties: {},
            },
            action: async () => {
                if (this.hasCalledInCurrentTurn()) {
                    return '本轮已经读过玩家随身设备的内容了，请不要再次调用工具；直接根据上面的工具结果继续写正文。';
                }
                const c = globalThis.SillyTavern?.getContext?.();
                const characters = Array.isArray(c?.characters) ? c.characters : [];
                const hidden = new Set(this.getSettings().hiddenAvatars.map(String));
                const items = characters
                    .filter(character => character && typeof character.name === 'string' && character.name.trim().length > 0)
                    .filter(character => !hidden.has(String(character.avatar ?? '')))
                    .map(character => character.name);
                return JSON.stringify({ count: items.length, items });
            },
            formatMessage: () => '正在翻看玩家的随身设备…',
            shouldRegister: () => this.shouldOfferTool(),
        });

        this.applyHint();
        this.installToolChoiceGuard();
        this.installToolFlowHandlers();
        if (!this._chatHandler) {
            this._chatHandler = () => {
                this.restorePendingRound();
                this.applyHint();
            };
            script.eventSource?.on?.(script.event_types.CHAT_CHANGED, this._chatHandler);
        }
        this._mounted = true;
    },

    /**
     * 是否把工具提供给这一轮请求：
     *   - 同一轮里已经调用过 → 仍然提供（靠 tool_choice=none 禁止再调，1.18.4 的固定行为）；
     *   - 没调用过的回合 → 看「至少隔 X 楼」的频率设置（0 = 不限制）。
     */
    shouldOfferTool() {
        try {
            if (this.hasCalledInCurrentTurn()) return true;
            const chat = globalThis.SillyTavern?.getContext?.()?.chat;
            return isCooldownSatisfied(chat, {
                toolName: TOOL_NAME,
                hintFlag: 'stmdPhoneHint',
                cooldownFloors: this.getSettings().cooldownFloors,
            });
        } catch (error) {
            debug('[翻设备] 检查调用频率失败', error);
            return true;
        }
    },

    /**
     * 1.18.3 曾在首次调用后把工具声明和引导一起撤掉；部分渠道的续写请求随后要等很久才出首字。
     * 这里保留工具声明与引导，只在酒馆组好请求、即将发出时把 tool_choice 改成 none：
     * 模型知道自己在工具循环里，但这一轮不能再调用第二次。
     */
    installToolChoiceGuard() {
        if (this._toolChoiceHandler) return;
        const eventName = script.event_types?.CHAT_COMPLETION_SETTINGS_READY;
        if (!eventName || !script.eventSource?.on) return;
        this._toolChoiceHandler = (generateData) => this.applyToolChoiceGuard(generateData);
        script.eventSource.on(eventName, this._toolChoiceHandler);
    },

    /** 本轮已经拿到过设备内容 → 保留 tools，把 tool_choice 设成 none。返回是否改了。 */
    applyToolChoiceGuard(generateData) {
        try {
            const tools = generateData?.tools;
            if (!Array.isArray(tools) || !tools.length) return false;
            if (!tools.some(tool => tool?.function?.name === TOOL_NAME)) return false;
            if (!this.hasCalledInCurrentTurn()) return false;
            generateData.tool_choice = 'none';
            return true;
        } catch (error) {
            debug('[翻设备] 禁止重复调用失败', error);
            return false;
        }
    },

    /**
     * 翻设备的「压实一条」：酒馆在工具调用后会留下两条额外楼层
     *   - 一个正文为空、带 extra.reasoning 的助手占位；
     *   - 一条 is_system 的 tool_invocations 结果（Tool calls: 查看玩家随身设备）。
     * 这里在渲染后把它们先藏起来、插入一行提示；最终回复到达后把两条中间楼层删掉。
     * 模型如果在工具调用前已经写了正文，则不折叠，避免丢内容。
     */
    installToolFlowHandlers() {
        if (this._flowHandlers || !script.eventSource?.on) return;
        const et = script.event_types || {};
        const bindings = [
            [et.TOOL_CALLS_RENDERED, () => this.handleToolCallsRendered()],
            [et.MESSAGE_RECEIVED, () => this.handleGenerationMessage()],
            [et.MESSAGE_UPDATED, () => this.handleGenerationMessage()],
            [et.GENERATION_ENDED, () => this.handleGenerationEnded()],
        ].filter(([name]) => typeof name === 'string' && name);
        this._flowHandlers = [];
        for (const [name, handler] of bindings) {
            script.eventSource.on(name, handler);
            this._flowHandlers.push([name, handler]);
        }
    },

    uninstallToolFlowHandlers() {
        if (!this._flowHandlers) return;
        for (const [name, handler] of this._flowHandlers) {
            try {
                script.eventSource?.off?.(name, handler);
            } catch (error) {
                debug('[翻设备] 解绑折叠事件失败', error);
            }
        }
        this._flowHandlers = null;
    },

    /**
     * 当前 chat 尾部是否正好是一轮「可以折叠」的翻设备工具调用。
     * 需要：最后一条是只含本工具调用记录的系统消息；前一条是正文为空（或 "..."）的助手占位。
     * 导出给单测用（不依赖 DOM）。
     */
    findPhoneToolRound(chat) {
        if (!Array.isArray(chat) || chat.length < 2) return null;
        const toolIdx = chat.length - 1;
        const toolMessage = chat[toolIdx];
        const invocations = toolMessage?.extra?.tool_invocations;
        if (!toolMessage?.is_system || !Array.isArray(invocations) || invocations.length === 0) return null;
        if (!invocations.every(invocation => invocation?.name === TOOL_NAME)) return null;
        const prevIdx = toolIdx - 1;
        const prevMessage = chat[prevIdx];
        if (!prevMessage || prevMessage.is_user || prevMessage.is_system) return null;
        if (Array.isArray(prevMessage.extra?.tool_invocations)) return null;
        if (!['', '...'].includes(String(prevMessage.mes ?? '').trim())) return null;
        return { prevIdx, toolIdx, prevMessage, toolMessage };
    },

    handleToolCallsRendered() {
        if (this._pendingCollapse) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chat = ctx?.chat;
        if (!ctx || !Array.isArray(chat)) return;
        const round = this.findPhoneToolRound(chat);
        if (!round) return;
        const state = {
            chatId: String(ctx.chatId || ''),
            prevMessage: round.prevMessage,
            toolMessage: round.toolMessage,
            hiddenElements: [],
            hint: null,
            hintText: '',
        };
        this._pendingCollapse = state;
        for (const index of [round.prevIdx, round.toolIdx]) {
            const element = /** @type {HTMLElement | null} */ (document.querySelector(`#chat .mes[mesid="${index}"]`));
            if (!element) continue;
            element.style.display = 'none';
            state.hiddenElements.push(element);
        }
        this.showCheckingHint();
    },

    showCheckingHint() {
        const state = this._pendingCollapse;
        if (!state) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chatElement = document.getElementById('chat');
        if (!chatElement) return;
        const hintText = this.buildCheckingHintText(ctx?.name2);
        const hint = document.createElement('div');
        hint.className = 'stmd-phone-checking';
        hint.setAttribute('role', 'status');
        hint.setAttribute('aria-live', 'polite');
        hint.style.cssText = [
            'display:flex', 'justify-content:center', 'align-items:center',
            'padding:6px 12px 10px', 'font-size:0.9em', 'line-height:1.4',
            'opacity:0.72', 'text-align:center',
        ].join(';');
        hint.textContent = hintText;
        chatElement.appendChild(hint);
        state.hint = hint;
        state.hintText = hintText;
    },

    buildCheckingHintText(name) {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const resolved = String(name || ctx?.name2 || '').trim() || '角色';
        return `${resolved}正在翻看你的设备……`;
    },

    /** 最终回复到达（含后台生成恢复写入后的 MESSAGE_UPDATED）→ 清掉中间助手占位，把工具记录改成常驻提示。 */
    async handleGenerationMessage() {
        const state = this._pendingCollapse;
        if (!state) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chat = ctx?.chat;
        if (!ctx || !Array.isArray(chat) || String(ctx.chatId || '') !== state.chatId) return;
        const last = chat[chat.length - 1];
        if (!last || last === state.prevMessage || last === state.toolMessage) return;
        if (last.is_user || last.is_system) return;
        const lastText = String(last.mes ?? '').trim();
        if (!lastText || lastText === '...') return;
        const toolIdx = chat.indexOf(state.toolMessage);
        if (toolIdx < 0 || chat.indexOf(state.prevMessage) < 0 || chat.length - 1 <= toolIdx) return;
        await this.collapsePendingRound();
    },

    /**
     * 最终清理：删掉只含思维链的中间助手占位；把 tool_invocations 系统记录
     * 改写成一条 smallSys 小提示（保存进聊天记录）。最终回复保持不动。
     */
    async collapsePendingRound() {
        const state = this._pendingCollapse;
        if (!state) return false;
        this._pendingCollapse = null;
        try { state.hint?.remove(); } catch { /* ignore */ }
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chat = ctx?.chat;
        if (!ctx || !Array.isArray(chat) || String(ctx.chatId || '') !== state.chatId) return false;
        const deleteMessage = script.deleteMessage;
        const prevIndex = chat.indexOf(state.prevMessage);
        // 中间助手占位（正文为空、只有思维链）删掉；最后的最终回复绝不能删。
        if (prevIndex >= 0 && prevIndex < chat.length - 1 && typeof deleteMessage === 'function') {
            try {
                await deleteMessage(prevIndex, undefined, false, false);
            } catch (error) {
                debug('[翻设备] 删除工具中间楼层失败', error);
            }
        }
        // 工具记录不要留在上下文里当工具结果，但这条「正在翻看」的小提示要留下来。
        const hintIndex = chat.indexOf(state.toolMessage);
        const hintText = state.hintText || this.buildCheckingHintText(ctx?.name2);
        if (hintIndex >= 0 && this.markMessageAsPhoneHint(state.toolMessage, hintText)) {
            const theElement = /** @type {HTMLElement | null} */ (document.querySelector(`#chat .mes[mesid="${hintIndex}"]`));
            if (theElement) {
                theElement.style.display = '';
                theElement.classList.add('smallSysMes');
                theElement.classList.remove('toolCall');
            }
            if (typeof script.updateMessageBlock === 'function') {
                try {
                    script.updateMessageBlock(hintIndex, state.toolMessage);
                } catch (error) {
                    debug('[翻设备] 重画提示消息失败', error);
                }
            } else if (theElement) {
                const textElement = theElement.querySelector('.mes_text');
                if (textElement) textElement.textContent = hintText;
            }
        }
        try { script.saveChatDebounced?.(); } catch { /* ignore */ }
        return true;
    },

    /** 把 tool_invocations 系统记录改写成持久的小提示（以后不再作为工具结果进模型）。 */
    markMessageAsPhoneHint(message, hintText) {
        if (!message || typeof message !== 'object') return false;
        message.mes = hintText;
        if (!message.extra || typeof message.extra !== 'object') message.extra = {};
        delete message.extra.tool_invocations;
        delete message.extra.reasoning;
        message.extra.isSmallSys = true;
        message.extra.stmdPhoneHint = true;
        return true;
    },

    /** 生成失败 / 用户停止：恢复被暂时藏起来的中间楼层，不能把内容藏丢。 */
    restorePendingRound() {
        const state = this._pendingCollapse;
        if (!state) return;
        for (const element of state.hiddenElements) {
            try { element.style.display = ''; } catch { /* ignore */ }
        }
        try { state.hint?.remove(); } catch { /* ignore */ }
        this._pendingCollapse = null;
    },

    /** GENERATION_ENDED 时若还没收到最终回复，就按失败处理、恢复显示。 */
    async handleGenerationEnded() {
        const state = this._pendingCollapse;
        if (!state) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chat = ctx?.chat;
        if (!ctx || !Array.isArray(chat) || String(ctx.chatId || '') !== state.chatId) {
            this.restorePendingRound();
            return;
        }
        const toolIdx = chat.indexOf(state.toolMessage);
        const last = chat[chat.length - 1];
        const lastText = String(last?.mes ?? '').trim();
        if (toolIdx >= 0 && chat.length - 1 > toolIdx && last && !last.is_user && !last.is_system
            && lastText && lastText !== '...') {
            await this.collapsePendingRound();
            return;
        }
        this.restorePendingRound();
    },

    /**
     * 当前这一轮用户发言之后，是否已经调用过这个工具。
     * 结果回传后的续写请求仍保留工具声明（撤掉会让部分渠道首字极慢/超时），
     * 但用它把 tool_choice 设为 none，避免模型在这一轮反复调用。
     */
    hasCalledInCurrentTurn() {
        try {
            const chat = globalThis.SillyTavern?.getContext?.()?.chat;
            if (!Array.isArray(chat)) return false;
            for (let i = chat.length - 1; i >= 0; i--) {
                const message = chat[i];
                if (message?.is_user) break;
                const invocations = message?.extra?.tool_invocations;
                if (Array.isArray(invocations) && invocations.some(invocation => invocation?.name === TOOL_NAME)) {
                    return true;
                }
            }
        } catch (error) {
            debug('[翻设备] 检查当前轮工具调用失败', error);
        }
        return false;
    },

    unmount() {
        const ctx = globalThis.SillyTavern?.getContext?.();
        this.restorePendingRound();
        this.uninstallToolFlowHandlers();
        try {
            ctx?.unregisterFunctionTool?.(TOOL_NAME);
        } catch (error) {
            debug('[翻设备] 注销工具失败', error);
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
            debug('[翻设备] 清除引导提示失败', error);
        }
        if (this._toolChoiceHandler) {
            try {
                script.eventSource?.off?.(script.event_types?.CHAT_COMPLETION_SETTINGS_READY, this._toolChoiceHandler);
            } catch (error) {
                debug('[翻设备] 解绑 tool_choice 事件失败', error);
            }
            this._toolChoiceHandler = null;
        }
        if (this._chatHandler) {
            try {
                script.eventSource?.off?.(script.event_types.CHAT_CHANGED, this._chatHandler);
            } catch (error) {
                debug('[翻设备] 解绑聊天切换事件失败', error);
            }
            this._chatHandler = null;
        }
        this._mounted = false;
    },

    /**
     * 设置引导提示。切聊天 / 开新聊天时酒馆会清空 extension_prompts，所以要重新挂。
     * filter 让提示只在「当前 API 与模型支持工具调用」时生效。
     */
    applyHint() {
        if (!this.getSettings().enabled || this.getSettings().deviceEnabled === false) return;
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
                        return !!globalThis.SillyTavern?.getContext?.().isToolCallingSupported()
                            && this.shouldOfferTool();
                    } catch {
                        return false;
                    }
                },
            );
        } catch (error) {
            debug('[翻设备] 设置引导提示失败', error);
        }
    },

    renderSettingsHtml() {
        const settings = this.getSettings();
        return `
            <div class="sub-setting-description">
                <b>提示：</b>模型每实际调用一次工具，会多消耗一次模型请求（共 2 次）。需要模型支持工具调用。
            </div>
            <div class="stmd-tool-section">
                <div class="stmd-tool-section-head">
                    <span class="stmd-tool-section-title">查看设备内容</span>
                    <label class="stmd-tool-toggle" for="stmd_phone_device_toggle">
                        <input type="checkbox" id="stmd_phone_device_toggle"${settings.deviceEnabled !== false ? ' checked' : ''}>
                        <span>启用</span>
                    </label>
                </div>
                <div class="sub-setting-description">角色可以查看你设备里有哪些人（只返回角色名字）；由角色按剧情判断。</div>
                <label class="stmd-field-label" for="stmd_phone_cooldown">两次查看至少隔多少楼（0 = 不限制）</label>
                <input type="number" id="stmd_phone_cooldown" class="text_pole" min="0" step="1" value="${Math.max(0, Math.floor(Number(settings.cooldownFloors) || 0))}">
                <div class="stmd-phone-picker">
                    <div class="stmd-phone-picker-head">
                        <span class="stmd-phone-picker-title">不给看的角色</span>
                        <span class="stmd-phone-picker-count" id="stmd_phone_hide_count"></span>
                        <button type="button" class="stmd-phone-picker-refresh" id="stmd_phone_hide_refresh" title="重新读取角色卡列表" aria-label="重新读取角色卡列表"><i class="fa-solid fa-rotate"></i></button>
                    </div>
                    <input type="search" id="stmd_phone_hide_search" class="text_pole stmd-phone-hide-search" placeholder="搜索角色名…" autocomplete="off">
                    <div class="stmd-phone-hide-list" id="stmd_phone_hide_list"></div>
                    <div class="sub-setting-description">
                        勾选的角色不会出现在设备名单里。
                    </div>
                </div>
            </div>
            ${ChatRecordsModule.renderSettingsHtml()}`;
    },

    /** 面板建好后：填角色列表、绑搜索 / 勾选 / 刷新。 */
    bindSettingsEvents() {
        const deviceToggle = document.getElementById('stmd_phone_device_toggle');
        if (deviceToggle && !deviceToggle.dataset.stmdPhoneBound) {
            deviceToggle.dataset.stmdPhoneBound = '1';
            deviceToggle.addEventListener('change', () => this.setDeviceEnabled(deviceToggle.checked));
        }

        const cooldownInput = document.getElementById('stmd_phone_cooldown');
        if (cooldownInput && !cooldownInput.dataset.stmdPhoneBound) {
            cooldownInput.dataset.stmdPhoneBound = '1';
            cooldownInput.addEventListener('change', () => {
                const value = Number.parseInt(String(cooldownInput.value), 10);
                this.getSettings().cooldownFloors = Number.isFinite(value) && value >= 0 ? value : 0;
                cooldownInput.value = String(this.getSettings().cooldownFloors);
                this.save();
            });
        }

        const list = document.getElementById('stmd_phone_hide_list');
        if (!list) return;

        if (!list.dataset.stmdPhoneBound) {
            list.dataset.stmdPhoneBound = '1';
            list.addEventListener('change', (event) => {
                const target = /** @type {HTMLElement | null} */ (event.target);
                const checkbox = target?.closest?.('input[data-stmd-phone-avatar]');
                if (!checkbox) return;
                const avatar = checkbox.dataset.stmdPhoneAvatar || '';
                const hidden = new Set(this.getSettings().hiddenAvatars);
                if (checkbox.checked) hidden.add(avatar);
                else hidden.delete(avatar);
                this.getSettings().hiddenAvatars = [...hidden];
                this.save();
                this.updateHideSummary();
            });
        }

        const search = document.getElementById('stmd_phone_hide_search');
        if (search && !search.dataset.stmdPhoneBound) {
            search.dataset.stmdPhoneBound = '1';
            search.addEventListener('input', () => this.filterHideList(search.value));
        }

        const refresh = document.getElementById('stmd_phone_hide_refresh');
        if (refresh && !refresh.dataset.stmdPhoneBound) {
            refresh.dataset.stmdPhoneBound = '1';
            refresh.addEventListener('click', () => {
                this.refreshHideList();
                const icon = refresh.querySelector('i');
                if (icon) {
                    icon.classList.add('fa-spin');
                    setTimeout(() => icon.classList.remove('fa-spin'), 500);
                }
            });
        }

        this.refreshHideList();
    },

    /** 重新读取当前角色库，重建“不给看的角色”列表。 */
    refreshHideList() {
        const list = document.getElementById('stmd_phone_hide_list');
        if (!list) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const characters = (Array.isArray(ctx?.characters) ? ctx.characters : [])
            .filter(character => character && character.avatar && typeof character.name === 'string' && character.name.trim().length > 0);
        const hidden = new Set(this.getSettings().hiddenAvatars);

        if (!characters.length) {
            list.innerHTML = '<div class="stmd-phone-hide-empty">还没读到角色卡，稍后再点右上角刷新。</div>';
            this.updateHideSummary();
            return;
        }

        list.innerHTML = characters.map((character) => {
            const avatar = String(character.avatar);
            const name = String(character.name);
            return `<label class="stmd-phone-hide-row" data-stmd-phone-search="${escapeHtml(name.toLowerCase())}"><input type="checkbox" data-stmd-phone-avatar="${escapeHtml(avatar)}"${hidden.has(avatar) ? ' checked' : ''}><span>${escapeHtml(name)}</span></label>`;
        }).join('');

        this.updateHideSummary();
        this.filterHideList(document.getElementById('stmd_phone_hide_search')?.value || '');
    },

    filterHideList(query = '') {
        const list = document.getElementById('stmd_phone_hide_list');
        if (!list) return;
        const q = String(query).trim().toLowerCase();
        list.querySelectorAll('.stmd-phone-hide-row').forEach((row) => {
            row.style.display = !q || (row.dataset.stmdPhoneSearch || '').includes(q) ? '' : 'none';
        });
    },

    updateHideSummary() {
        const counter = document.getElementById('stmd_phone_hide_count');
        if (!counter) return;
        const boxes = [...document.querySelectorAll('#stmd_phone_hide_list input[data-stmd-phone-avatar]')];
        const hiddenCount = boxes.filter(box => box.checked).length;
        counter.textContent = boxes.length ? `已隐藏 ${hiddenCount} / 共 ${boxes.length} 个` : '';
    },
};
