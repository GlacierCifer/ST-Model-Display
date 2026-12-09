import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, createWorldInfoEntry } from '../../../../../scripts/world-info.js';
import { debug } from './util.js';

export const PlaceholderModule = {
    name: 'worldbook_placeholder',
    TEXTAREA_ID: 'send_textarea',
    _modifiedRuleState: {
        rule: null,
        originalContent: '',
        varTarget: null, // { el, name, prev, hadPrev }：主题用 content: var(--x) 承载文案时，只改变量，不改主题规则
    },
    defaultSettings: Object.freeze({
        enabled: true,
        customPlaceholder: '',
        placeholderSource: 'custom',
        sloganPrompt: ['slogan内容变量内仅包含当前角色极具个人风格的语录，格式模仿座右铭、网络用语、另类名言、爱语、吐槽等形式，具备黑色幽默感，最长 15 个汉字。','语录不要重复，也不要额外解释。'].join('\n'),
        sloganPosition: 'append_last_user', // 新增：默认位置设为追加到最后一条用户消息
    }),
    currentSlogan: null,
    isSwitchingCharacter: false,
    worldbookUpdateDebounce: null,
    _applying: false,
    _reapplyQueued: false,
    _reapplyTimers: [],
    _headObserver: null,
    _chatHandler: null,        // CHAT_CHANGED 的处理器引用：关掉时能解绑
    _worldbookHandler: null,   // WORLDINFO_UPDATED 的处理器引用
    _worldbookSaving: false,   // 我们自己保存世界书时，别被 WORLDINFO_UPDATED 再触发一轮
    _worldbookRefreshTimer: null,
    _customApplyTimer: null,   // 自定义文案输入的防抖
    _styleCache: { sig: '', values: new Map() },

    init() {
        if (!this.getSettings().enabled) {
            this.cleanup();
            return;
        }
        // 只绑一次：面板反复开关会让处理器越叠越多
        if (script.eventSource && script.event_types) {
            if (!this._chatHandler) {
                this._chatHandler = this.onCharacterSwitch.bind(this);
                script.eventSource.on(script.event_types.CHAT_CHANGED, this._chatHandler);
            }
            if (!this._worldbookHandler && script.event_types.WORLDINFO_UPDATED) {
                this._worldbookHandler = this.onWorldInfoUpdated.bind(this);
                script.eventSource.on(script.event_types.WORLDINFO_UPDATED, this._worldbookHandler);
            }
        } else {
            console.error('[模块-输入框] 致命错误：无法访问 script.eventSource。');
        }
        this.applyLogic();
        this.scheduleReapply(); // 主题自定义 CSS 常常比插件更晚注入，补几次重跑
        debug('[模块-输入框] 初始化成功。');
    },

    /**
     * 主题的 #custom-style 通常是异步注入的，插件 init 时可能还看不到那条伪元素规则。
     * 这里做两件事：init 后延迟补跑几次；并监听 <head> 里新增 <style>/<link> 时再跑一次。
     * 只排一轮，避免反复重排。
     */
    scheduleReapply() {
        if (this._reapplyTimers.length) return;
        const run = () => {
            if (!document.getElementById(this.TEXTAREA_ID)) return;
            this.applyLogic().catch(() => {});
        };
        this._reapplyTimers = [400, 1500, 4000].map((ms) => setTimeout(run, ms));

        if (document.head && !this._headObserver && typeof MutationObserver !== 'undefined') {
            let debounce = null;
            this._headObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    for (const n of m.addedNodes) {
                        if (n.nodeType !== 1) continue;
                        if (n.id === 'worldbook-slogan-native-style') continue; // 自己插的样式，别自激
                        if (n.tagName === 'STYLE' || n.tagName === 'LINK') {
                            clearTimeout(debounce);
                            debounce = setTimeout(run, 400);
                            return;
                        }
                    }
                }
            });
            this._headObserver.observe(document.head, { childList: true });
        }
    },

    /** 只撤销「本次注入」的东西，供 applyLogic 重跑前使用（不解绑事件） */
    resetInjected() {
        const state = this._modifiedRuleState;
        if (state.rule) {
            try {
                state.rule.style.setProperty('content', state.originalContent);
            } catch (e) {}
        }
        if (state.varTarget) {
            const { el, name, prev, hadPrev } = state.varTarget;
            try {
                if (hadPrev) el.style.setProperty(name, prev);
                else el.style.removeProperty(name);
            } catch (e) {}
        }
        this._modifiedRuleState = { rule: null, originalContent: '', varTarget: null };

        const nativeStyleTag = document.getElementById('worldbook-slogan-native-style');
        if (nativeStyleTag) nativeStyleTag.remove();

        const textarea = document.getElementById(this.TEXTAREA_ID);
        if (textarea) {
            textarea.placeholder = this.resolveFallbackPlaceholder(textarea);
        }
    },

    /** 关掉开关时彻底停手：事件、定时器、观察器都要清掉 */
    cleanup() {
        // 解绑 CHAT_CHANGED：否则关掉开关后切角色仍在跑
        if (this._chatHandler && script.eventSource && script.event_types) {
            try { script.eventSource.off(script.event_types.CHAT_CHANGED, this._chatHandler); } catch (e) { /* ignore */ }
        }
        this._chatHandler = null;
        if (this._worldbookHandler && script.eventSource && script.event_types?.WORLDINFO_UPDATED) {
            try { script.eventSource.off(script.event_types.WORLDINFO_UPDATED, this._worldbookHandler); } catch (e) { /* ignore */ }
        }
        this._worldbookHandler = null;
        if (this._worldbookRefreshTimer) {
            clearTimeout(this._worldbookRefreshTimer);
            this._worldbookRefreshTimer = null;
        }
        if (this._customApplyTimer) {
            clearTimeout(this._customApplyTimer);
            this._customApplyTimer = null;
        }
        if (this._headObserver) {
            this._headObserver.disconnect();
            this._headObserver = null;
        }
        this._reapplyTimers.forEach(clearTimeout);
        this._reapplyTimers = [];

        this.resetInjected();
    },

    stopPlaceholderObserver() {
        // 防止面板开关报错专用
    },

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

    setAutoSlogan(text) {
        const slogan = (text || '').trim();
        if (!slogan) return;
        this.currentSlogan = slogan;
        if (this.getSettings().enabled && this.getSettings().placeholderSource === 'auto') this.applyLogic();
    },
    getCurrentAutoSlogan() { return this.currentSlogan || ''; },

    async applyLogic() {
        // 重跑可能来自定时器 / MutationObserver，避免并发把状态打乱
        if (this._applying) {
            this._reapplyQueued = true;
            return;
        }
        this._applying = true;
        try {
            await this._applyLogicInner();
        } finally {
            this._applying = false;
            if (this._reapplyQueued) {
                this._reapplyQueued = false;
                setTimeout(() => { this.applyLogic().catch(() => {}); }, 50);
            }
        }
    },

    async _applyLogicInner() {
        // 只撤销本次注入；不能走 cleanup()，那会连 CHAT_CHANGED 一起解绑
        this.resetInjected();

        if (!this.getSettings().enabled) return;

        const textarea = document.getElementById(this.TEXTAREA_ID);
        if (!textarea) return;

        const settings = this.getSettings();
        const mode = settings.placeholderSource;
        let effectivePlaceholderText = '';

        if (mode === 'custom') {
            effectivePlaceholderText = settings.customPlaceholder.trim();
        } else if (mode === 'auto') {
            effectivePlaceholderText = this.getCurrentAutoSlogan();
        } else if (mode === 'worldbook') {
            effectivePlaceholderText = await this.applyWorldBookLogic(textarea, { setPlaceholder: false });
        }

        if (!effectivePlaceholderText) {
            // 没有可注入的文案时，不写兜底句，把输入框交给主题 / 酒馆自己显示
            textarea.placeholder = '';
            return;
        }

        this.handlePlaceholderDisplay(effectivePlaceholderText, textarea);
    },

    handlePlaceholderDisplay(placeholderText, textarea) {
        if (!placeholderText) return;
        // 折行压成空格：JSON.stringify 的 \n 在 CSS 字符串里会被当成字符 n
        const contentLiteral = JSON.stringify(String(placeholderText).replace(/\r?\n/g, ' '));
        const beforeRule = this.findPlaceholderBeforeRule();

        // 优先判定是否有纯粹的伪元素渲染
        if (beforeRule) {
            // 主题用 content: var(--x) 承载文案时：只改那个变量。
            // 主题的规则、字体、字距、定位、动画全部保留，撤销时也只还原变量。
            const rawContent = (beforeRule.style.getPropertyValue('content') || '').trim();
            const varMatch = /^var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,[\s\S]*)?\)$/.exec(rawContent);

            if (varMatch) {
                const name = varMatch[1];
                const host = this.resolveRuleHost(beforeRule) || document.documentElement;
                const prev = host.style.getPropertyValue(name);
                host.style.setProperty(name, contentLiteral);
                this._modifiedRuleState.varTarget = { el: host, name, prev, hadPrev: prev !== '' };
                textarea.placeholder = ' ';
                return;
            }

            // content 是写死的字符串：只能覆写这一条规则（保留 !important，否则压不过原规则）
            this._modifiedRuleState.rule = beforeRule;
            this._modifiedRuleState.originalContent = beforeRule.style.getPropertyValue('content');
            beforeRule.style.setProperty('content', contentLiteral, 'important');
            textarea.placeholder = ' ';
            return;
        }

        textarea.placeholder = placeholderText;

        const maskInfo = this.isPlaceholderMasked();

        if (maskInfo) {
            let styleTag = document.getElementById('worldbook-slogan-native-style');
            if (!styleTag) {
                styleTag = document.createElement('style');
                styleTag.id = 'worldbook-slogan-native-style';
                document.head.appendChild(styleTag);
            }

            let cssFixes = '';

            if (maskInfo.overrideOpacity) cssFixes += 'opacity: revert !important;\n';
            if (maskInfo.overrideColor) cssFixes += 'color: revert !important;\n';

            styleTag.innerHTML = `
                textarea#send_textarea::placeholder {
                    ${cssFixes}
                }
                textarea#send_textarea::-webkit-input-placeholder {
                    ${cssFixes}
                }
            `;
        } else {
            const styleTag = document.getElementById('worldbook-slogan-native-style');
            if (styleTag) styleTag.remove();
        }
    },

    /** 样式表签名：主题不变时同一份扫描结果可以复用（逐条扫全部规则很贵） */
    styleSignature() {
        try {
            let rules = 0;
            for (const sheet of document.styleSheets) {
                try { rules += sheet.cssRules?.length || 0; } catch (e) { rules += 1; }
            }
            return `${document.styleSheets.length}:${rules}`;
        } catch (e) {
            return String(Date.now());
        }
    },

    cachedScan(key, factory) {
        const sig = this.styleSignature();
        if (this._styleCache.sig !== sig) {
            this._styleCache = { sig, values: new Map() };
        }
        if (!this._styleCache.values.has(key)) {
            this._styleCache.values.set(key, factory());
        }
        return this._styleCache.values.get(key);
    },

    isPlaceholderMasked() {
        return this.cachedScan('mask', () => this.scanPlaceholderMasked());
    },

    scanPlaceholderMasked() {
        let maskInfo = { overrideOpacity: false, overrideColor: false };

        for (const sheet of document.styleSheets) {
            try {
                if (!sheet.cssRules) continue;
                for (const rule of sheet.cssRules) {
                    if (rule.selectorText && rule.selectorText.toLowerCase().includes('send_textarea::placeholder')) {
                        const rawColor = rule.style.getPropertyValue('color');
                        const rawOpacity = rule.style.getPropertyValue('opacity');

                        const color = rawColor ? rawColor.replace(/\s/g, '') : '';
                        const opacity = rawOpacity ? rawOpacity.trim() : '';

                        if (opacity === '0' || opacity === '0.0') {
                            maskInfo.overrideOpacity = true;
                        }
                        if (color === 'transparent' || color === 'rgba(0,0,0,0)') {
                            maskInfo.overrideColor = true;
                        }
                    }
                }
            } catch (e) { continue; }
        }

        if (maskInfo.overrideColor) {
            const textarea = document.getElementById('send_textarea');
            if (textarea) {
                const pStyle = window.getComputedStyle(textarea, '::placeholder');

                const hasShadow = (pStyle.textShadow && pStyle.textShadow !== 'none' && pStyle.textShadow !== '') ||
                                  (pStyle.webkitTextStrokeWidth && parseInt(pStyle.webkitTextStrokeWidth) > 0);

                if (hasShadow) {
                    maskInfo.overrideColor = false;
                }
            }
        }

        return (maskInfo.overrideOpacity || maskInfo.overrideColor) ? maskInfo : false;
    },

    /**
     * 找承载输入框文案的伪元素规则。
     * 递归进入 @media / @supports / @container 等分组规则（很多主题把规则写在媒体查询里）。
     * 跳过插件自己注入的样式表，避免命中自身。
     */
    findPlaceholderBeforeRule() {
        return this.cachedScan('before', () => this.scanPlaceholderBeforeRule());
    },

    scanPlaceholderBeforeRule() {
        const scan = (rules) => {
            for (const rule of rules) {
                if (rule.selectorText === undefined && rule.cssRules && rule.cssRules.length) {
                    const found = scan(rule.cssRules); // 分组规则
                    if (found) return found;
                    continue;
                }
                if (!(rule.selectorText && rule.style)) continue;

                const sText = rule.selectorText.toLowerCase();
                const targetsForm = sText.includes('send_textarea') || sText.includes('nonqrformitems');
                const isPseudo = sText.includes('::before') || sText.includes('::after') || sText.includes(':before') || sText.includes(':after');
                if (!(targetsForm && isPseudo)) continue;

                const rawContent = rule.style.getPropertyValue('content');
                const contentValue = rawContent ? rawContent.trim() : '';
                if (contentValue && contentValue !== '""' && contentValue !== "''" && contentValue !== 'none') {
                    return rule;
                }
            }
            return null;
        };

        for (const sheet of document.styleSheets) {
            if (sheet.ownerNode && sheet.ownerNode.id === 'worldbook-slogan-native-style') continue;
            let rules; try { rules = sheet.cssRules; } catch (e) { continue; }
            if (!rules) continue;
            const found = scan(rules);
            if (found) return found;
        }
        return null;
    },

    /**
     * 把伪元素选择器还原成宿主元素：`#send_form #nonQRFormItems::after` → `#send_form #nonQRFormItems`
     * 找不到时返回 null（调用方会退回 <html>）。
     */
    resolveRuleHost(rule) {
        try {
            const selector = (rule.selectorText || '').replace(/::?(before|after)\b/gi, '');
            const first = selector.split(',')[0].trim();
            return first ? document.querySelector(first) : null;
        } catch (e) {
            return null;
        }
    },

    async onCharacterSwitch() {
        if (this.isSwitchingCharacter) return;
        this.isSwitchingCharacter = true;
        try {
            this.currentSlogan = null;
            await new Promise(r => setTimeout(r, 300));
            const settings = this.getSettings();
            if (settings.placeholderSource === 'worldbook') await this.loadWorldBookContentToPanel();
            if (settings.placeholderSource === 'auto') await this.tryExtractSloganFromLatestMessage();
            await this.applyLogic();
        } finally { this.isSwitchingCharacter = false; }
    },

    /**
     * 世界书被改动（酒馆编辑器、酒馆助手或本面板）时，刷新输入框文案。
     * 官方保存流程会 emit WORLDINFO_UPDATED(name, data)；只处理当前角色那本。
     */
    onWorldInfoUpdated(name) {
        if (this._worldbookSaving) return;   // 我们自己的保存，跳过
        if (!this.getSettings().enabled) return;
        if (this.getSettings().placeholderSource !== 'worldbook') return;
        const current = this.getCurrentCharacterLorebookName();
        if (name && current && name !== current) return;
        if (this._worldbookRefreshTimer) clearTimeout(this._worldbookRefreshTimer);
        this._worldbookRefreshTimer = setTimeout(() => {
            this._worldbookRefreshTimer = null;
            this.applyLogic().catch(() => {});
        }, 120);
    },

    /** 当前角色的主世界书名（与 #world_button 打开的是同一本）；群聊/未选角色返回空串 */
    getCurrentCharacterLorebookName() {
        const index = Number(script.this_chid);
        if (!Number.isInteger(index) || index < 0) return '';
        return script.characters?.[index]?.data?.extensions?.world || '';
    },

    /** 读当前角色世界书里的「输入框」条目；没有则返回 null */
    async findWorldBookEntry(name = this.getCurrentCharacterLorebookName()) {
        if (!name) return null;
        const data = await loadWorldInfo(name);
        if (!data?.entries) return null;
        return Object.values(data.entries).find(entry => entry?.comment === '输入框') || null;
    },

    async tryExtractSloganFromLatestMessage() {
        try {
            const messages = document.querySelectorAll('#chat .mes:not([is_user="true"])');
            for (let i = messages.length - 1; i >= 0; i--) {
                const sloganEl = messages[i].querySelector('.mes_text div[hidden]');
                if (sloganEl) {
                    const slogan = sloganEl.textContent.trim().replace(/^✦❋/, '').trim();
                    if (slogan) { this.setAutoSlogan(slogan); return; }
                }
            }
        } catch (error) { console.error('[Placeholder] 检测最新消息时出错:', error); }
    },

    renderSettingsHtml() {
        const s = this.getSettings();
        return `
            <div id="placeholder_options_wrapper"><h3 class="sub-header">输入框文字替换</h3><p class="sub-label">选择提示来源，对应配置项会动态显示。</p>
                <div class="form-group placeholder-radio-group">
                    <label><input type="radio" name="placeholder_source_radio" value="custom" ${s.placeholderSource === 'custom' ? 'checked' : ''}><span>自定义</span></label>
                    <label><input type="radio" name="placeholder_source_radio" value="auto" ${s.placeholderSource === 'auto' ? 'checked' : ''}><span>AI摘录</span></label>
                    <label><input type="radio" name="placeholder_source_radio" value="worldbook" ${s.placeholderSource === 'worldbook' ? 'checked' : ''}><span>世界书</span></label>
                </div>
                <div id="placeholder_panel_custom" class="placeholder-panel" style="${s.placeholderSource === 'custom' ? '' : 'display: none;'}"><input type="text" id="custom_placeholder_input" class="text_pole" placeholder="输入自定义全局提示..." value="${s.customPlaceholder}"></div>
                <div id="placeholder_panel_auto" class="placeholder-panel" style="${s.placeholderSource === 'auto' ? '' : 'display: none;'}">
                    <p class="sub-label">指令插入位置：</p>
                    <select id="slogan_position_select" class="text_pole" style="margin-bottom: 10px;">
                        <option value="append_last_user" ${s.sloganPosition === 'append_last_user' ? 'selected' : ''}>附加在最后一条用户消息末尾 (推荐)</option>
                        <option value="push_end" ${s.sloganPosition === 'push_end' ? 'selected' : ''}>作为独立系统消息放于最末尾</option>
                        <option value="system_start" ${s.sloganPosition === 'system_start' ? 'selected' : ''}>附加在主系统提示词末尾 (顶部)</option>
                    </select>
                    <p class="sub-label">注入的提示词（别忘记限制回复字数）：</p>
                    <textarea id="slogan_prompt_input" class="text_pole" rows="4">${s.sloganPrompt}</textarea>
                </div>
                <div id="placeholder_panel_worldbook" class="placeholder-panel" style="${s.placeholderSource === 'worldbook' ? '' : 'display: none;'}"><p class="sub-label">当前角色世界书中的“输入框”条目：</p><textarea id="worldbook_placeholder_input" class="text_pole" rows="3" placeholder="正在从世界书加载..."></textarea></div>
            <hr></div>`;
    },

    bindSettingsEvents() {

        if (this._settingsBound) return;

        this._settingsBound = true;
        $(document).on('change', 'input[name="placeholder_source_radio"]', e => {
            const selected = $(e.currentTarget).val();
            this.getSettings().placeholderSource = selected;
            script.saveSettingsDebounced();
            $('.placeholder-panel').hide();
            $(`#placeholder_panel_${selected}`).show();
            if (selected === 'worldbook') this.loadWorldBookContentToPanel();
            this.applyLogic();
        });
        $(document).on('input', '#custom_placeholder_input', e => {
            this.getSettings().customPlaceholder = $(e.currentTarget).val();
            script.saveSettingsDebounced();
            // 每敲一个字都跑一次样式表扫描/伪元素处理太贵：停手 200ms 再应用
            clearTimeout(this._customApplyTimer);
            this._customApplyTimer = setTimeout(() => {
                this._customApplyTimer = null;
                this.applyLogic().catch(() => {});
            }, 200);
        });
        $(document).on('input', '#slogan_prompt_input', e => {
            this.getSettings().sloganPrompt = $(e.currentTarget).val();
            script.saveSettingsDebounced();
        });
        $(document).on('change', '#slogan_position_select', e => {
            this.getSettings().sloganPosition = $(e.currentTarget).val();
            script.saveSettingsDebounced();
        });
        $(document).on('input', '#worldbook_placeholder_input', e => {
            const content = $(e.currentTarget).val();
            clearTimeout(this.worldbookUpdateDebounce);
            this.worldbookUpdateDebounce = setTimeout(() => {
                this.updateWorldBookFromPanel(content).then(() => { if (this.getSettings().placeholderSource === 'worldbook') this.applyLogic(); });
            }, 500);
        });
    },

    async loadWorldBookContentToPanel() {
        const textarea = $('#worldbook_placeholder_input');
        if (!textarea.length) return;
        textarea.val('').attr('placeholder', '正在读取世界书...');
        try {
            const name = this.getCurrentCharacterLorebookName();
            const entry = await this.findWorldBookEntry(name);
            if (entry?.content?.trim()) {
                textarea.val(entry.content).attr('placeholder', '修改此处可同步更新世界书条目...');
            } else {
                textarea.val('').attr('placeholder', name
                    ? '未找到“输入框”条目，输入内容可创建。'
                    : '当前角色没有关联世界书。');
            }
        } catch (error) {
            console.error('[模块-输入框] 读取世界书失败:', error);
            textarea.attr('placeholder', '加载失败，请检查控制台。');
        }
    },

    /**
     * 面板里的世界书文案 → 写回「输入框」条目。
     * 走官方 loadWorldInfo / saveWorldInfo（保存会 emit WORLDINFO_UPDATED）；
     * 条目不存在且内容非空时用 createWorldInfoEntry 新建，并保持「禁用」（只用于显示）。
     */
    async updateWorldBookFromPanel(content) {
        const name = this.getCurrentCharacterLorebookName();
        if (!name) return;
        const text = String(content ?? '');
        try {
            const data = await loadWorldInfo(name);
            if (!data?.entries) return;
            let entry = Object.values(data.entries).find(item => item?.comment === '输入框');
            if (!entry) {
                if (!text.trim()) return;
                entry = createWorldInfoEntry(name, data);
                if (!entry) return;
                entry.comment = '输入框';
                entry.key = ['输入框'];
                entry.disable = true;   // 只用于输入框文案，不进提示词
            }
            if ((entry.content || '') === text) return;
            entry.content = text;
            this._worldbookSaving = true;
            try {
                await saveWorldInfo(name, data, true);
            } finally {
                this._worldbookSaving = false;
            }
        } catch (error) {
            this._worldbookSaving = false;
            console.error('[模块-输入框] 更新世界书时发生错误:', error);
        }
    },

    // 兜底：只还原酒馆自己的文本（connected_text），不再写死"输入想发送的消息…"，
    // 没有内容时把输入框交给主题自己画。
    resolveFallbackPlaceholder(textarea) { return textarea?.getAttribute('connected_text') || ''; },

    async applyWorldBookLogic(textarea, { setPlaceholder = true } = {}) {
        let finalPlaceholder = this.resolveFallbackPlaceholder(textarea);
        try {
            const entry = await this.findWorldBookEntry();
            if (entry?.content?.trim()) finalPlaceholder = entry.content;
        } catch (error) { console.error('[模块-输入框] 读取世界书时出错:', error); }
        if (setPlaceholder && textarea) textarea.placeholder = finalPlaceholder;
        return finalPlaceholder;
    },
};

export const SloganInjectionModule = {
    initialized: false,
    PROMPT_PREFIX: '请在每次正文的末尾额外输出一个隐藏的HTML元素，格式为 `<div hidden class="slogan-container">✦❋{{内容}}</div>`。',
    extractionDebounceTimer: null,

    init() {
        if (this.initialized || !script.eventSource || !script.event_types) return;
        const ev = script.event_types;
        script.eventSource.on(ev.CHAT_COMPLETION_PROMPT_READY, this.onPromptReady.bind(this));
        script.eventSource.on(ev.CHARACTER_MESSAGE_RENDERED, this.onMessageEvent.bind(this));
        script.eventSource.on(ev.MESSAGE_SWIPED, this.onMessageEvent.bind(this));
        script.eventSource.on(ev.MESSAGE_DELETED, this.onMessageEvent.bind(this));
        this.initialized = true;
        debug('[Slogan] 模块初始化完成。');
    },

    onPromptReady(eventData = {}) {
        if (eventData.dryRun === true || !Array.isArray(eventData.chat)) return;
        const ps = PlaceholderModule.getSettings();
        if (!ps.enabled || ps.placeholderSource !== 'auto') return;

        const injectionText = `${this.PROMPT_PREFIX}\n${ps.sloganPrompt || ''}`;
        const positionMode = ps.sloganPosition || 'append_last_user';

        if (positionMode === 'append_last_user') {
            let lastUserIndex = -1;
            for (let i = eventData.chat.length - 1; i >= 0; i--) {
                if (eventData.chat[i].role === 'user') {
                    lastUserIndex = i;
                    break;
                }
            }
            if (lastUserIndex !== -1) {
                eventData.chat[lastUserIndex].content += `\n\n[System note: ${injectionText}]`;
            } else {
                eventData.chat.push({ role: 'system', content: injectionText });
            }
        }
        else if (positionMode === 'system_start') {
            let systemIndex = eventData.chat.findIndex(msg => msg.role === 'system');
            if (systemIndex !== -1) {
                eventData.chat[systemIndex].content += `\n\n${injectionText}`;
            } else {
                eventData.chat.unshift({ role: 'system', content: injectionText });
            }
        }
        else {
            eventData.chat.push({ role: 'system', content: injectionText });
        }
    },

    onMessageEvent() {
        clearTimeout(this.extractionDebounceTimer);
        this.extractionDebounceTimer = setTimeout(() => this.extractSlogan(), 500);
    },

    extractSlogan() {
        PlaceholderModule.setAutoSlogan(this.extractSloganFromLatestAIMessage());
    },

    extractSloganFromLatestAIMessage() {
        try {
            const messages = document.querySelectorAll('#chat .mes:not([is_user="true"])');
            for (let i = messages.length - 1; i >= 0; i--) {
                const sloganEl = messages[i].querySelector('.mes_text div[hidden]');
                if (sloganEl) {
                    const slogan = sloganEl.textContent.trim().replace(/^✦❋/, '').trim();
                    if (slogan) return slogan;
                }
            }
        } catch (error) { console.error('[Slogan] DOM查询失败:', error); }
        return null;
    },
};