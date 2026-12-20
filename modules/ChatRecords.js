/**
 * 翻聊天记录 · 玩家与别的角色的聊天记录
 *
 * 纯前端只读工具：
 *   - 开启后注册 read_user_chat_history；
 *   - 只有模型按剧情判断“确实有机会/理由看到这些记录”时才调用（工具说明与提示都写了）；
 *   - 取该角色最近更新的一段聊天，返回最新的 count 条 user / 角色消息（从旧到新）；
 *   - 单次最多条数由用户设置封顶（0 = 不限制，由模型按情境自己决定 count）；
 *   - 两次调用之间至少隔 X 楼（0 = 不限制）；数字只是最低间隔，不要求到点就调用；
 *   - 工具调用轮沿用「翻设备」的压实方式：中间占位删掉，只留一条常驻小提示 + 最终回复。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { isCooldownSatisfied } from './shared/tool-cadence.js';

const SETTINGS_KEY = 'stmd_chat_records';
const TOOL_NAME = 'read_user_chat_history';
const PROMPT_KEY = 'stmd_chat_records';
const PHONE_SETTINGS_KEY = 'stmd_phone_contacts';
const HINT_FLAG = 'stmdChatRecordHint';

const HINT = '【聊天记录】你可以用只读工具 read_user_chat_history 查看玩家（user）与某位其他角色的最近聊天记录。只有剧情里确实有合理的机会或理由看到这些记录时才可调用（例如对方把屏幕给你看、你偷看到、对方主动展示、你有权限查证）；没有这种情景就不要调用，也不要用它凭空知道没看到的内容。调用时给出准确的对方角色名，并用 count 决定这次只看最近几条——根据情境自己判断（例如偷窥时情况紧急，只看 1～2 条；兴师问罪时间不急，可以慢慢多翻）。返回的消息按时间从旧到新；一次回复最多调用一次，把内容当作你在记录里看到的东西，用角色口吻自然地继续剧情，不要提工具、系统提示或“角色卡”。';

const DEFAULT_SETTINGS = Object.freeze({
    maxMessages: 0,
    cooldownFloors: 0,
});

export const ChatRecordsModule = {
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
            debug('[翻聊天记录] 保存设置失败', error);
        }
    },

    init() {
        this.applyState();
        debug(`[翻聊天记录] 初始化：${this.isEnabled() ? '开' : '关'}`);
    },

    /** 翻设备总开关 + 内部「查看聊天记录」子开关都开着才启用。 */
    isEnabled() {
        try {
            const phoneSettings = extension_settings[PHONE_SETTINGS_KEY];
            return phoneSettings?.enabled === true && phoneSettings?.chatRecordsEnabled !== false;
        } catch {
            return false;
        }
    },

    applyState() {
        if (this.isEnabled()) {
            if (!this._mounted) this.mount();
        } else if (this._mounted) {
            this.unmount();
        }
    },

    mount() {
        if (this._mounted) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (!ctx?.registerFunctionTool) {
            debug('[翻聊天记录] 当前酒馆没有 registerFunctionTool，跳过');
            return;
        }

        ctx.registerFunctionTool({
            name: TOOL_NAME,
            displayName: '查看玩家与别的角色的聊天记录',
            description: '查看玩家(user)与某位角色的聊天记录，只读。仅在剧情里你确实有合理机会或理由看到这些记录时才调用（对方展示、偷看到屏幕、有权限查证等）；没有这种情景不要调用。用 character 指定对方角色名，用 count 指定这次看最近几条（根据情境自行决定，紧急偷窥可只填 1-2 条）。返回该角色最近一段聊天里最新的 count 条 user/角色消息，按时间从旧到新。',
            parameters: {
                $schema: 'http://json-schema.org/draft-04/schema#',
                type: 'object',
                properties: {
                    character: {
                        type: 'string',
                        description: '要查看的角色名（用角色卡里的名字）',
                    },
                    count: {
                        type: 'integer',
                        minimum: 1,
                        description: '这次想看最近多少条消息；按情境自己决定（紧急偷窥可只填 1～2）',
                    },
                },
                required: ['character', 'count'],
            },
            action: async (args) => this.readRecords(args),
            formatMessage: () => '正在翻看聊天记录…',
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
     * 读取：某个角色最近更新的一段聊天，最新的 count 条 user / 角色消息。
     * 用户设置的单次最多条数是硬上限（0 = 不限制）；count 是模型按情境自己定的。
     */
    async readRecords(args = {}) {
        try {
            const ctx = globalThis.SillyTavern?.getContext?.();
            const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
            const query = String(args?.character || '').trim();
            if (!query) return JSON.stringify({ error: 'character 参数不能为空：请填写要查看的角色名。' });
            const normalized = query.toLowerCase();
            const target = characters.find(character => String(character?.name || '').trim() === query)
                || characters.find(character => String(character?.name || '').trim().toLowerCase() === normalized);
            if (!target) return JSON.stringify({ error: `没有找到角色「${query}」` });

            const hidden = new Set(extension_settings[PHONE_SETTINGS_KEY]?.hiddenAvatars || []);
            if (hidden.has(String(target.avatar ?? ''))) {
                return JSON.stringify({ error: `角色「${query}」不在可查看范围` });
            }
            if (!target.avatar) return JSON.stringify({ error: `角色「${query}」没有可读的聊天目录` });

            const headers = script.getRequestHeaders();
            const listResponse = await fetch('/api/characters/chats', {
                method: 'POST',
                headers,
                body: JSON.stringify({ avatar_url: target.avatar, metadata: true }),
            });
            if (!listResponse.ok) return JSON.stringify({ error: `读取聊天列表失败（HTTP ${listResponse.status}）` });
            const list = await listResponse.json();
            if (!Array.isArray(list)) return JSON.stringify({ error: '读取聊天列表失败' });
            const candidates = list
                .filter(item => item && item.file_name)
                .sort((a, b) => Number(b.last_mes || 0) - Number(a.last_mes || 0));
            const chosen = candidates.find(item => Number(item.chat_items ?? 1) > 0) || candidates[0];
            if (!chosen) return JSON.stringify({ error: `没有找到与「${target.name}」的聊天记录` });

            const fileName = String(chosen.file_name).replace(/\.jsonl$/i, '');
            const chatResponse = await fetch('/api/chats/get', {
                method: 'POST',
                headers,
                body: JSON.stringify({ ch_name: target.name, file_name: fileName, avatar_url: target.avatar }),
            });
            if (!chatResponse.ok) return JSON.stringify({ error: `读取聊天记录失败（HTTP ${chatResponse.status}）` });
            const raw = await chatResponse.json();
            if (!Array.isArray(raw)) return JSON.stringify({ error: '读取聊天记录失败' });

            // 聊天文件第一行是元数据头；is_system 里还有工具记录/提示，不算聊天内容。
            const rows = raw.filter(message => message && typeof message === 'object'
                && typeof message.mes === 'string' && message.mes.trim() && !message.is_system);

            const maxMessages = Math.max(0, Math.floor(Number(this.getSettings().maxMessages) || 0));
            const parsedCount = Number.parseInt(String(args?.count ?? ''), 10);
            const requested = Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : (maxMessages > 0 ? maxMessages : 20);
            const limit = maxMessages > 0 ? Math.min(requested, maxMessages) : requested;
            const picked = rows.slice(-limit).map(message => ({
                role: message.is_user ? 'user' : 'character',
                name: String(message.name || (message.is_user ? (ctx?.name1 || 'user') : target.name)),
                text: message.mes,
            }));

            return JSON.stringify({
                character: String(target.name),
                chat_file: chosen.file_name,
                total: rows.length,
                returned: picked.length,
                capped: maxMessages > 0 && requested > maxMessages,
                order: 'oldest_to_newest',
                messages: picked,
            });
        } catch (error) {
            debug('[翻聊天记录] 读取失败', error);
            return JSON.stringify({ error: '读取聊天记录失败。' });
        }
    },

    /** 同一轮是否已经调用过这个工具（用于单次内防重复，同 1.18.4 的翻设备）。 */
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
            debug('[翻聊天记录] 检查当前轮工具调用失败', error);
        }
        return false;
    },

    /** 同一轮已调用 → 仍提供工具（靠 tool_choice=none 挡住第二次）；否则看「X 楼一次」。 */
    shouldOfferTool() {
        try {
            if (this.hasCalledInCurrentTurn()) return true;
            const chat = globalThis.SillyTavern?.getContext?.()?.chat;
            return isCooldownSatisfied(chat, {
                toolName: TOOL_NAME,
                hintFlag: HINT_FLAG,
                cooldownFloors: this.getSettings().cooldownFloors,
            });
        } catch (error) {
            debug('[翻聊天记录] 检查调用频率失败', error);
            return true;
        }
    },

    /**
     * 1.18.4 起翻设备采用的防重复：保留 tools，只在请求即将发出时把 tool_choice 改成 none。
     * 这里对新工具做同一件事，避免再次踩「续写请求撤掉工具后卡住」的坑。
     */
    installToolChoiceGuard() {
        if (this._toolChoiceHandler) return;
        const eventName = script.event_types?.CHAT_COMPLETION_SETTINGS_READY;
        if (!eventName || !script.eventSource?.on) return;
        this._toolChoiceHandler = (generateData) => this.applyToolChoiceGuard(generateData);
        script.eventSource.on(eventName, this._toolChoiceHandler);
    },

    applyToolChoiceGuard(generateData) {
        try {
            const tools = generateData?.tools;
            if (!Array.isArray(tools) || !tools.length) return false;
            if (!tools.some(tool => tool?.function?.name === TOOL_NAME)) return false;
            if (!this.hasCalledInCurrentTurn()) return false;
            generateData.tool_choice = 'none';
            return true;
        } catch (error) {
            debug('[翻聊天记录] 禁止重复调用失败', error);
            return false;
        }
    },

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
                debug('[翻聊天记录] 解绑折叠事件失败', error);
            }
        }
        this._flowHandlers = null;
    },

    /** 当前 chat 尾部是否正好是一轮可以折叠的翻聊天记录调用（与翻设备同一判定）。 */
    findChatRecordToolRound(chat) {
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

        let character = '';
        try {
            const raw = invocations[0]?.parameters;
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            character = String(parsed?.character || '').trim();
        } catch { /* 参数读不到就用通用提示 */ }
        return { prevIdx, toolIdx, prevMessage, toolMessage, character };
    },

    /** 提示文字：有角色名时写成「角色名正在翻看你和XX的聊天记录……」。 */
    buildCheckingHintText(characterName) {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const name = String(ctx?.name2 || '').trim() || '角色';
        const other = String(characterName || '').trim();
        return other ? `${name}正在翻看你和${other}的聊天记录……` : `${name}正在翻看聊天记录……`;
    },

    handleToolCallsRendered() {
        if (this._pendingCollapse) return;
        const ctx = globalThis.SillyTavern?.getContext?.();
        const chat = ctx?.chat;
        if (!ctx || !Array.isArray(chat)) return;
        const round = this.findChatRecordToolRound(chat);
        if (!round) return;
        const state = {
            chatId: String(ctx.chatId || ''),
            prevMessage: round.prevMessage,
            toolMessage: round.toolMessage,
            hiddenElements: [],
            hint: null,
            hintText: this.buildCheckingHintText(round.character),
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
        const chatElement = document.getElementById('chat');
        if (!chatElement) return;
        const hint = document.createElement('div');
        hint.className = 'stmd-phone-checking';
        hint.setAttribute('role', 'status');
        hint.setAttribute('aria-live', 'polite');
        hint.style.cssText = [
            'display:flex', 'justify-content:center', 'align-items:center',
            'padding:6px 12px 10px', 'font-size:0.9em', 'line-height:1.4',
            'opacity:0.72', 'text-align:center',
        ].join(';');
        hint.textContent = state.hintText;
        chatElement.appendChild(hint);
        state.hint = hint;
    },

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
        if (prevIndex >= 0 && prevIndex < chat.length - 1 && typeof deleteMessage === 'function') {
            try {
                await deleteMessage(prevIndex, undefined, false, false);
            } catch (error) {
                debug('[翻聊天记录] 删除工具中间楼层失败', error);
            }
        }
        const hintIndex = chat.indexOf(state.toolMessage);
        if (hintIndex >= 0 && this.markMessageAsChatRecordHint(state.toolMessage, state.hintText)) {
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
                    debug('[翻聊天记录] 重画提示消息失败', error);
                }
            } else if (theElement) {
                const textElement = theElement.querySelector('.mes_text');
                if (textElement) textElement.textContent = state.hintText;
            }
        }
        try { script.saveChatDebounced?.(); } catch { /* ignore */ }
        return true;
    },

    /** 把 tool_invocations 系统记录改写成常驻小提示；以后不再作为工具结果进模型。 */
    markMessageAsChatRecordHint(message, hintText) {
        if (!message || typeof message !== 'object') return false;
        message.mes = hintText;
        if (!message.extra || typeof message.extra !== 'object') message.extra = {};
        delete message.extra.tool_invocations;
        delete message.extra.reasoning;
        message.extra.isSmallSys = true;
        message.extra[HINT_FLAG] = true;
        return true;
    },

    restorePendingRound() {
        const state = this._pendingCollapse;
        if (!state) return;
        for (const element of state.hiddenElements) {
            try { element.style.display = ''; } catch { /* ignore */ }
        }
        try { state.hint?.remove(); } catch { /* ignore */ }
        this._pendingCollapse = null;
    },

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

    unmount() {
        const ctx = globalThis.SillyTavern?.getContext?.();
        this.restorePendingRound();
        this.uninstallToolFlowHandlers();
        try {
            ctx?.unregisterFunctionTool?.(TOOL_NAME);
        } catch (error) {
            debug('[翻聊天记录] 注销工具失败', error);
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
            debug('[翻聊天记录] 清除引导提示失败', error);
        }
        if (this._toolChoiceHandler) {
            try {
                script.eventSource?.off?.(script.event_types?.CHAT_COMPLETION_SETTINGS_READY, this._toolChoiceHandler);
            } catch (error) {
                debug('[翻聊天记录] 解绑 tool_choice 事件失败', error);
            }
            this._toolChoiceHandler = null;
        }
        if (this._chatHandler) {
            try {
                script.eventSource?.off?.(script.event_types.CHAT_CHANGED, this._chatHandler);
            } catch (error) {
                debug('[翻聊天记录] 解绑聊天切换事件失败', error);
            }
            this._chatHandler = null;
        }
        this._mounted = false;
    },

    applyHint() {
        if (!this.isEnabled()) return;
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
            debug('[翻聊天记录] 设置引导提示失败', error);
        }
    },

    renderSettingsHtml() {
        const settings = this.getSettings();
        const phoneSettings = extension_settings[PHONE_SETTINGS_KEY] || {};
        return `
            <div class="stmd-tool-section">
                <div class="stmd-tool-section-head">
                    <span class="stmd-tool-section-title">查看聊天记录</span>
                    <label class="stmd-tool-toggle" for="stmd_chat_records_subtoggle">
                        <input type="checkbox" id="stmd_chat_records_subtoggle"${phoneSettings.chatRecordsEnabled !== false ? ' checked' : ''}>
                        <span>启用</span>
                    </label>
                </div>
                <div class="sub-setting-description">角色可以在有机会时查看你和其他角色的最近聊天记录。</div>
                <label class="stmd-field-label" for="stmd_chat_records_max">单次最多看几条（0 = 不限制）</label>
                <input type="number" id="stmd_chat_records_max" class="text_pole" min="0" step="1" value="${Math.max(0, Math.floor(Number(settings.maxMessages) || 0))}">
                <label class="stmd-field-label" for="stmd_chat_records_cooldown">两次查看至少隔多少楼（0 = 不限制）</label>
                <input type="number" id="stmd_chat_records_cooldown" class="text_pole" min="0" step="1" value="${Math.max(0, Math.floor(Number(settings.cooldownFloors) || 0))}">
                <div class="sub-setting-description">填 0 时由角色按剧情决定。</div>
            </div>`;
    },

    bindSettingsEvents() {
        const subToggle = document.getElementById('stmd_chat_records_subtoggle');
        if (subToggle && !subToggle.dataset.stmdChatRecordsBound) {
            subToggle.dataset.stmdChatRecordsBound = '1';
            subToggle.addEventListener('change', () => {
                const phoneSettings = extension_settings[PHONE_SETTINGS_KEY] || (extension_settings[PHONE_SETTINGS_KEY] = {});
                phoneSettings.chatRecordsEnabled = subToggle.checked;
                this.save();
                this.applyState();
            });
        }
        const maxInput = document.getElementById('stmd_chat_records_max');
        if (maxInput && !maxInput.dataset.stmdChatRecordsBound) {
            maxInput.dataset.stmdChatRecordsBound = '1';
            maxInput.addEventListener('change', () => {
                const value = Number.parseInt(String(maxInput.value), 10);
                this.getSettings().maxMessages = Number.isFinite(value) && value >= 0 ? value : 0;
                maxInput.value = String(this.getSettings().maxMessages);
                this.save();
            });
        }
        const cooldownInput = document.getElementById('stmd_chat_records_cooldown');
        if (cooldownInput && !cooldownInput.dataset.stmdChatRecordsBound) {
            cooldownInput.dataset.stmdChatRecordsBound = '1';
            cooldownInput.addEventListener('change', () => {
                const value = Number.parseInt(String(cooldownInput.value), 10);
                this.getSettings().cooldownFloors = Number.isFinite(value) && value >= 0 ? value : 0;
                cooldownInput.value = String(this.getSettings().cooldownFloors);
                this.save();
            });
        }
    },
};
