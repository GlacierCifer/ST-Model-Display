import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { escapeHtml, debug, sanitizeSvgMarkup } from './util.js';
import { extensionRoot, extensionVersion } from './shared/extension-root.js';
import { t } from './shared/messages.js';

export const ModelDisplayModule = {
    name: 'model_display',
    // Only a fallback: the real version comes from manifest.json.
    CURRENT_SCRIPT_VERSION: '1.6.0',
    _manifestVersion: null,
    modelHistory: {},
    chatContentObserver: null,
    chatContainerObserver: null,
    processingMessages: new Set(),
    pendingProcessing: new Map(),
    iconCache: new Map(),
    failedAutoIcons: new Set(),
    _rerenderTimer: null,
    _restoreTimer: null,
    knownBrands: [
        'claude', 'deepseek', 'doubao', 'gemini',
        'glm', 'gpt', 'grok', 'kimi', 'qwen'
    ],
    defaultSettings: Object.freeze({
        enabled: true,
        fontSize: '0.85em',
        prefix: '',
        suffix: '',
        modelNameOverrides: {},
        enableIconSystem: false,
        autoMatchOfficial: true,
        officialColorMode: 'original',
        matchDisplayMode: 'normal',
        iconRules: [],
    }),
    escapeHTML(str) {
        return escapeHtml(str);   // 统一实现见 util.js
    },
    init() {
        if (this.getSettings().enabled) {
            this.startObservers();
            this.restoreAllFromHistory();
            this.scheduleRestores();
            this.bindChatEvents();
        }
        this.checkForUpdates();
        debug('[模块-模型显示] 初始化成功。');
    },
    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = { ...this.defaultSettings };
        }
        const settings = extension_settings[this.name];
        for (const key of Object.keys(this.defaultSettings)) {
            if (!Object.hasOwnProperty.call(settings, key)) {
                settings[key] = this.defaultSettings[key];
            }
        }
        if (typeof settings.modelNameOverrides !== 'object' || settings.modelNameOverrides === null) {
            settings.modelNameOverrides = {};
        }
        if (!Array.isArray(settings.iconRules)) {
            settings.iconRules = [];
        }
        return settings;
    },
    saveSettings() {
        script.saveSettingsDebounced();
        // 设置是「输入即保存」，但整段聊天重排很贵：等打字停下来再重渲一次
        clearTimeout(this._rerenderTimer);
        this._rerenderTimer = setTimeout(() => {
            this._rerenderTimer = null;
            this.rerenderAllModelNames();
        }, 250);
    },
    renderSettingsHtml() {
        const settings = this.getSettings();
        const overridesHtml = Object.entries(settings.modelNameOverrides)
            .map(([original, custom], index) => this.renderOverrideRow(original, custom, index))
            .join('');

        const rulesHtml = (settings.iconRules || [])
            .map((rule, index) => this.renderIconRuleRow(rule, index))
            .join('');

        return `
        <div id="model_display_options_wrapper">
            <h3 class="sub-header">${t('modelDisplay.title')}</h3>
            <div class="form-group">
                <label for="model_display_font_size">${t('modelDisplay.fontSize')}</label>
                <div><input type="text" id="model_display_font_size" class="text_pole" placeholder="${t('modelDisplay.fontSizePlaceholder')}" value="${this.escapeHTML(settings.fontSize)}"></div>
            </div>
            <div class="form-group">
                <label for="model_display_prefix">${t('modelDisplay.prefix')}</label>
                <div><input type="text" id="model_display_prefix" class="text_pole" placeholder="${t('modelDisplay.prefixPlaceholder')}" value="${this.escapeHTML(settings.prefix)}"></div>
            </div>
            <div class="form-group">
                <label for="model_display_suffix">${t('modelDisplay.suffix')}</label>
                <div><input type="text" id="model_display_suffix" class="text_pole" placeholder="${t('modelDisplay.suffixPlaceholder')}" value="${this.escapeHTML(settings.suffix)}"></div>
            </div>

            <h4 class="sub-header" style="margin-top: 15px;">${t('modelDisplay.iconSystem')}</h4>
            <div class="form-group">
                <label class="checkbox_label">
                    <input type="checkbox" id="model_display_enable_icons" ${settings.enableIconSystem ? 'checked' : ''}>
                    <strong>${t('modelDisplay.enablePrefixMatch')}</strong>
                </label>
            </div>

            <div id="icon_system_settings" style="display: ${settings.enableIconSystem ? 'block' : 'none'}; padding-left: 10px; border-left: 3px solid var(--SmartThemeBorderColor, #555); margin-bottom: 10px;">

                <div class="form-group" style="margin-top: 10px;">
                    <label style="display:block; margin-bottom:5px;" title="${t('modelDisplay.displayModeTitle')}">${t('modelDisplay.displayMode')}</label>
                    <div class="stmd-seg" data-field="matchDisplayMode">
                        <button type="button" class="stmd-seg-btn ${settings.matchDisplayMode === 'normal' ? 'active' : ''}" data-field="matchDisplayMode" data-value="normal">${t('modelDisplay.modeNormal')}</button>
                        <button type="button" class="stmd-seg-btn ${settings.matchDisplayMode === 'icon_only' ? 'active' : ''}" data-field="matchDisplayMode" data-value="icon_only">${t('modelDisplay.modeIconOnly')}</button>
                        <button type="button" class="stmd-seg-btn ${settings.matchDisplayMode === 'keyword_only' ? 'active' : ''}" data-field="matchDisplayMode" data-value="keyword_only">${t('modelDisplay.modeKeywordOnly')}</button>
                    </div>
                    <div class="sub-setting-description">
                        ${t('modelDisplay.displayModeNote')}
                    </div>
                </div>

                <div class="form-group" style="margin-top: 10px;">
                    <label class="checkbox_label" title="${t('modelDisplay.recognizedBrands')}">
                        <input type="checkbox" id="model_display_auto_match" ${settings.autoMatchOfficial ? 'checked' : ''}>
                        ${t('modelDisplay.autoMatchOfficial')}
                    </label>
                </div>

                <div class="form-group" id="auto_match_settings" style="display: ${settings.autoMatchOfficial ? 'block' : 'none'}; margin-left: 25px; margin-bottom: 10px;">
                    <label style="display:inline-block; margin-right:5px;">${t('modelDisplay.officialColor')}</label>
                    <select id="model_display_official_color" class="text_pole" style="width: auto; display:inline-block;">
                        <option value="original" ${settings.officialColorMode === 'original' ? 'selected' : ''}>${t('modelDisplay.colorOriginal')}</option>
                        <option value="desaturated" ${settings.officialColorMode === 'desaturated' ? 'selected' : ''}>${t('modelDisplay.colorDesaturated')}</option>
                    </select>
                </div>

                <h5 class="sub-header" style="margin-top: 15px;">${t('modelDisplay.customRules')}</h5>
                <div id="model_icon_rules_container">${rulesHtml}</div>
                <button id="add_icon_rule_btn" class="menu_button fa-solid fa-plus" style="margin-top: 5px;"> </button>
            </div>
            <hr>

            <h4 class="sub-header" style="margin-top: 15px;">${t('modelDisplay.nameOverrides')}</h4>
            <div id="model_name_overrides_container">${overridesHtml}</div>
            <button id="add_model_override_btn" class="menu_button fa-solid fa-plus" style="margin-top: 5px;"> </button>
            <hr>
        </div>`;
    },
    renderOverrideRow(original, custom, index) {
        return `
        <div class="form-group model-override-row" data-index="${index}">
            <input type="text" class="text_pole original-name" placeholder="${t('modelDisplay.originalNamePlaceholder')}" value="${this.escapeHTML(original)}">
            <span style="margin: 0 5px;">→</span>
            <input type="text" class="text_pole custom-name" placeholder="${t('modelDisplay.customNamePlaceholder')}" value="${this.escapeHTML(custom)}">
            <button class="menu_button fa-solid fa-trash-can delete-override-btn" style="margin-left: 5px;"></button>
        </div>`;
    },
    renderIconRuleRow(rule = {}, index) {
        const typeText = rule.type === 'text' ? 'selected' : '';
        const typeCustom = rule.type === 'custom' ? 'selected' : '';
        const customSvgSafe = this.escapeHTML(rule.customSvg);
        const customTextSafe = rule.customTextPrefix !== undefined ? this.escapeHTML(rule.customTextPrefix) : '';
        const keywordSafe = this.escapeHTML(rule.keyword);

        return `
        <div class="form-group icon-rule-row" data-index="${index}" style="border: 1px solid var(--SmartThemeBorderColor, #555); padding: 10px; margin-bottom: 10px; border-radius: 5px;">
            <div style="display: flex; gap: 10px; align-items: center; margin-bottom: 10px;">
                <label style="white-space: nowrap;">${t('modelDisplay.keyword')}</label>
                <input type="text" class="text_pole rule-keyword" placeholder="${t('modelDisplay.keywordPlaceholder')}" value="${keywordSafe}" style="flex: 1;">

                <label style="white-space: nowrap;">${t('modelDisplay.behavior')}</label>
                <select class="text_pole rule-type" style="flex: 1;">
                    <option value="text" ${typeText}>${t('modelDisplay.ruleText')}</option>
                    <option value="custom" ${typeCustom}>${t('modelDisplay.ruleCustomSvg')}</option>
                </select>
                <button class="menu_button fa-solid fa-trash-can delete-rule-btn" title="${t('modelDisplay.deleteRule')}"></button>
            </div>

            <div class="rule-text-settings" style="display: ${rule.type === 'text' || !rule.type ? 'block' : 'none'};">
                <label>${t('modelDisplay.ruleTextLabel')}</label>
                <input type="text" class="text_pole rule-custom-text" placeholder="${t('modelDisplay.ruleTextPlaceholder')}" value="${customTextSafe}">
            </div>

            <div class="rule-custom-settings" style="display: ${rule.type === 'custom' ? 'block' : 'none'};">
                <label>${t('modelDisplay.ruleSvgLabel')}</label>
                <textarea class="text_pole rule-custom-svg" rows="3" placeholder="${t('modelDisplay.ruleSvgPlaceholder')}">${customSvgSafe}</textarea>
            </div>
        </div>`;
    },
    bindSettingsEvents() {
        if (this._settingsBound) return;
        this._settingsBound = true;
        const settings = this.getSettings();
        $(document).on('input', '#model_display_font_size', (e) => {
            settings.fontSize = $(e.currentTarget).val();
            // 字号只影响样式，就地改，不用等整段重渲
            document.querySelectorAll('.model-display-wrapper').forEach(el => {
                el.style.fontSize = settings.fontSize;
            });
            this.saveSettings();
        });
        $(document).on('input', '#model_display_prefix', (e) => { settings.prefix = $(e.currentTarget).val(); this.saveSettings(); });
        $(document).on('input', '#model_display_suffix', (e) => { settings.suffix = $(e.currentTarget).val(); this.saveSettings(); });

        $(document).on('click', '#add_model_override_btn', () => {
            const newIndex = $('#model_name_overrides_container .model-override-row').length;
            $('#model_name_overrides_container').append(this.renderOverrideRow('', '', newIndex));
        });
        $(document).on('click', '.delete-override-btn', (e) => {
            $(e.currentTarget).closest('.model-override-row').remove();
            this.updateOverridesFromUI();
        });
        $(document).on('input', '.model-override-row .text_pole', () => { this.updateOverridesFromUI(); });

        $(document).on('change', '#model_display_enable_icons', (e) => {
            const currentSettings = this.getSettings();
            currentSettings.enableIconSystem = $(e.currentTarget).is(':checked');
            if (currentSettings.enableIconSystem) $('#icon_system_settings').slideDown();
            else $('#icon_system_settings').slideUp();
            this.saveSettings();
        });

        $(document).on('click', '.stmd-seg-btn[data-field="matchDisplayMode"]', (e) => {
            const button = e.currentTarget;
            this.getSettings().matchDisplayMode = button.dataset.value;
            button.closest('.stmd-seg')?.querySelectorAll('.stmd-seg-btn').forEach(item => {
                item.classList.toggle('active', item === button);
            });
            this.saveSettings();
        });

        $(document).on('change', '#model_display_auto_match', (e) => {
            const currentSettings = this.getSettings();
            currentSettings.autoMatchOfficial = $(e.currentTarget).is(':checked');
            if (currentSettings.autoMatchOfficial) $('#auto_match_settings').slideDown();
            else $('#auto_match_settings').slideUp();
            this.saveSettings();
        });
        $(document).on('change', '#model_display_official_color', (e) => {
            this.getSettings().officialColorMode = $(e.currentTarget).val();
            this.saveSettings();
        });

        $(document).on('change', '.rule-type', (e) => {
            const row = $(e.currentTarget).closest('.icon-rule-row');
            const type = $(e.currentTarget).val();
            row.find('.rule-text-settings').css('display', type === 'text' ? 'block' : 'none');
            row.find('.rule-custom-settings').css('display', type === 'custom' ? 'block' : 'none');
            this.updateRulesFromUI();
        });
        $(document).on('click', '#add_icon_rule_btn', () => {
            const newIndex = $('#model_icon_rules_container .icon-rule-row').length;
            $('#model_icon_rules_container').append(this.renderIconRuleRow({ type: 'text', customTextPrefix: '' }, newIndex));
        });
        $(document).on('click', '.delete-rule-btn', (e) => {
            $(e.currentTarget).closest('.icon-rule-row').remove();
            this.updateRulesFromUI();
        });
        $(document).on('input', '.icon-rule-row input, .icon-rule-row textarea, .icon-rule-row select', () => {
            this.updateRulesFromUI();
        });
    },
    updateOverridesFromUI() {
        const newOverrides = {};
        $('.model-override-row').each(function() {
            const original = $(this).find('.original-name').val().trim();
            const custom = $(this).find('.custom-name').val().trim();
            if (original) {
                newOverrides[original] = custom;
            }
        });
        this.getSettings().modelNameOverrides = newOverrides;
        this.saveSettings();
    },
    updateRulesFromUI() {
        const newRules = [];
        $('.icon-rule-row').each(function() {
            const keyword = $(this).find('.rule-keyword').val().trim();
            const type = $(this).find('.rule-type').val();
            const customTextPrefix = $(this).find('.rule-custom-text').val() || '';
            const customSvg = $(this).find('.rule-custom-svg').val().trim();

            if (keyword) {
                newRules.push({ keyword, type, customTextPrefix, customSvg });
            }
        });
        this.getSettings().iconRules = newRules;
        this.saveSettings();
    },
    rerenderAllModelNames(revert = false) {
        document.querySelectorAll('.model-display-wrapper').forEach(el => el.remove());

        document.querySelectorAll('#chat .mes .timestamp-icon').forEach(icon => {
            if (revert) {
                // processIcon 只是把原生图标 display:none、再插一个兄弟节点，从没改过它自己的内容，
                // 所以还原只需要恢复显示状态；清 innerHTML 会把酒馆原生的图标毁掉且再也回不来。
                icon.style.display = '';
                icon.style.width = '';
                icon.style.height = '';
                icon.removeAttribute('data-model-injected');
            } else {
                icon.dataset.modelInjected = 'false';
                icon.style.display = '';
            }
        });
        if (!revert && this.getSettings().enabled) {
            this.restoreAllFromHistory();
        }
    },
    /**
     * 深度查询：先查自己，再下钻 shadowRoot。
     * @param {string} selector
     * @param {Document|Element} [root] 默认整篇文档
     */
    deepQuerySelector(selector, root = document) {
        try {
            const found = root.querySelector(selector);
            if (found) return found;
            for (const element of root.querySelectorAll('*')) {
                if (element.shadowRoot) {
                    const foundInShadow = element.shadowRoot.querySelector(selector);
                    if (foundInShadow) return foundInShadow;
                }
            }
        } catch (e) { console.warn('[模块-模型显示] 深度查询出错:', e); }
        return null;
    },
    getCurrentModelName(messageElement, iconElement = null) {
        // 优先用酒馆自己的消息元数据：extra.model 就是它生成时记下的真名，
        // 比从图标 <title> 里切 " - " 稳（模型名本身带 " - " 也不会切错），
        // 也不依赖「酒馆有没有把图标画出来」——图标设置关掉时这个功能照样能用。
        try {
            const id = this.getMessageId(messageElement);
            const chat = window.SillyTavern?.getContext?.()?.chat;
            const meta = id != null && Array.isArray(chat) ? chat[Number(id)]?.extra?.model : null;
            if (meta && String(meta).trim()) return String(meta).trim();
        } catch (e) { /* 元数据拿不到就退回图标解析 */ }
        const iconSvg = iconElement || this.deepQuerySelector('.timestamp-icon', messageElement);
        if (!iconSvg) return null;
        const svgTitle = iconSvg.querySelector('title');
        if (svgTitle && svgTitle.textContent.includes(' - ')) {
            return svgTitle.textContent.split(' - ')[1];
        }
        return null;
    },
    getDisplayName(originalModelName) {
        if (!originalModelName) return '';
        const overrides = this.getSettings().modelNameOverrides;
        return overrides[originalModelName] || originalModelName;
    },
    async fetchOfficialIcon(filename, silent = false) {
        if (!filename) return '';
        if (this.iconCache.has(filename)) return this.iconCache.get(filename);
        try {
            // 打包后 import.meta.url 指向 bundle.js（扩展根目录），不能再按模块文件的位置算
            const url = new URL(`modules/model_icons/${filename}`, extensionRoot()).href;
            const response = await fetch(url);
            if (response.ok) {
                const text = await response.text();
                this.iconCache.set(filename, text);
                return text;
            } else {
                if (!silent) console.warn(`[模块-模型显示] 官方图标加载失败 (${response.status}):`, url);
                this.iconCache.set(filename, '');
            }
        } catch (e) {
            if (!silent) console.warn('[模块-模型显示] 无法加载图标:', filename, e);
            this.iconCache.set(filename, '');
        }
        return '';
    },
    async getAutoMatchedSvg(modelName) {
        if (!modelName) return null;
        const lowerName = modelName.toLowerCase();
        let matchedKeyword = this.knownBrands.find(brand => lowerName.includes(brand));
        if (!matchedKeyword || this.failedAutoIcons.has(matchedKeyword)) return null;
        const svgStr = await this.fetchOfficialIcon(`${matchedKeyword}.svg`, false);
        if (svgStr) {
            return svgStr;
        } else {
            this.failedAutoIcons.add(matchedKeyword);
            return null;
        }
    },
    makeSvgIdsUnique(svgStr) {
        if (!svgStr) return '';
        const uniqueSuffix = Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
        return String(svgStr)
            .replace(/id="([^"]+)"/g, `id="$1-${uniqueSuffix}"`)
            .replace(/url\(#([^)]+)\)/g, `url(#$1-${uniqueSuffix})`);
    },
    applyColorMode(svgStr, colorMode) {
        if (!svgStr) return '';
        if (colorMode === 'desaturated') {
            let result = svgStr.replace(/fill="(?!(none|transparent))[^"]+"/gi, 'fill="currentColor"');
            result = result.replace(/stroke="(?!(none|transparent))[^"]+"/gi, 'stroke="currentColor"');
            result = result.replace(/style="[^"]*"/gi, '');
            if (!result.includes('fill=')) {
                result = result.replace(/<svg\b/i, '<svg fill="currentColor" ');
            }
            return result;
        }
        return svgStr;
    },
    async processIcon(iconSvg, modelName, messageElement = null) {
        // 防重：没有原生图标（酒馆的「显示模型图标」默认是关的）时，dataset 标记无从打，
        // 之前每扫一次就往同一条消息里再插一个 wrapper——多扫几次就叠成一串标签。
        // 以「这条消息里已经有同模型的标签」为准；晚到的原生图标顺手藏掉。
        // 若已有标签但模型变了（同一条 DOM 换了模型），删掉重画，避免显示旧名字。
        const mes = messageElement?.closest?.('.mes') || iconSvg?.closest?.('.mes') || null;
        const existing = mes?.querySelector('.model-display-wrapper') || null;
        if (existing) {
            if (existing.dataset.modelName === modelName) {
                if (iconSvg && iconSvg.style.display !== 'none') {
                    iconSvg.style.display = 'none';
                    iconSvg.dataset.modelInjected = 'true';
                }
                return;
            }
            existing.remove();
            // 旧标签已删：icon 上的「已注入」标记也要一并复位，否则下面会提前 return，
            // 变成「旧标签没了、新标签也没画、图标还被藏着」（同一 DOM 换模型时）
            if (iconSvg) delete iconSvg.dataset.modelInjected;
        }
        if (iconSvg && iconSvg.dataset.modelInjected === 'true') return;
        if (iconSvg) iconSvg.dataset.modelInjected = 'true';

        const settings = this.getSettings();
        let displayName = this.getDisplayName(modelName);

        let iconHtml = '';
        let activePrefix = settings.prefix;
        let activeSuffix = settings.suffix; // 分离后缀变量以便于被精简模式接管

        let hasMatch = false;
        let matchedKeywordForDisplay = '';
        let matchedRuleCache = null;

        if (settings.enableIconSystem) {
            let matchedRule = null;
            if (settings.iconRules && Array.isArray(settings.iconRules)) {
                for (const rule of settings.iconRules) {
                    if (rule.keyword && modelName.toLowerCase().includes(rule.keyword.toLowerCase())) {
                        matchedRule = rule;
                        break;
                    }
                }
            }

            if (matchedRule) {
                hasMatch = true;
                matchedKeywordForDisplay = matchedRule.keyword;
                matchedRuleCache = matchedRule;

                if (matchedRule.type === 'custom' && matchedRule.customSvg) {
                    iconHtml = this.makeSvgIdsUnique(sanitizeSvgMarkup(matchedRule.customSvg));
                    activePrefix = '';
                } else if (matchedRule.type === 'text') {
                    iconHtml = '';
                    activePrefix = matchedRule.customTextPrefix !== undefined ? matchedRule.customTextPrefix : settings.prefix;
                }
            }
            else if (settings.autoMatchOfficial) {
                let matchedOfficial = this.knownBrands.find(brand => modelName.toLowerCase().includes(brand));
                if (matchedOfficial) {
                    let svgStr = await this.getAutoMatchedSvg(modelName);
                    if (svgStr) {
                        hasMatch = true;
                        matchedKeywordForDisplay = matchedOfficial;
                        svgStr = this.makeSvgIdsUnique(svgStr);
                        iconHtml = this.applyColorMode(svgStr, settings.officialColorMode);
                        activePrefix = '';
                    }
                }
            }
        }

        // ====== 核心拦截/过滤修改区域 ======
        if (hasMatch && settings.matchDisplayMode && settings.matchDisplayMode !== 'normal') {
            // 一旦进入精简模式，立刻抛弃全局后缀
            activeSuffix = '';

            if (settings.matchDisplayMode === 'icon_only') {
                displayName = '';
                // 仅显示图标的情况下，如果在自定义规则里选的是"文本前缀"模式且有填值，则使用该自定义文本，否则抛弃全局前缀
                if (matchedRuleCache && matchedRuleCache.type === 'text') {
                    activePrefix = matchedRuleCache.customTextPrefix !== undefined ? matchedRuleCache.customTextPrefix : '';
                } else {
                    activePrefix = '';
                }
            } else if (settings.matchDisplayMode === 'keyword_only') {
                displayName = matchedKeywordForDisplay;
                iconHtml = '';
                activePrefix = ''; // 关键词模式下强制抛弃所有全局前缀
            }
        }
        // =====================================

        const fullText = `${activePrefix}${displayName}${activeSuffix}`;

        if (iconSvg) iconSvg.style.display = 'none';

        const wrapper = document.createElement('span');
        wrapper.className = 'model-display-wrapper';
        wrapper.dataset.modelName = modelName;   // 已渲染条目的原名：设置变化时便于定位/调试
        wrapper.style.display = 'inline-flex';
        wrapper.style.alignItems = 'center';
        wrapper.style.gap = '5px';
        wrapper.style.fontSize = settings.fontSize;
        wrapper.style.color = 'var(--underline_text_color)';
        wrapper.style.verticalAlign = 'middle';
        wrapper.style.marginLeft = '4px';

        let innerContent = '';
        if (iconHtml) {
            innerContent += `<span class="model-icon-container" style="display:flex;align-items:center;width:1.2em;height:1.2em;">${iconHtml}</span>`;
        }
        // 必须是文本节点而不是 HTML：displayName 可能来自 `extra.model`（API 返回的模型名，
        // 或导入的聊天文件里带的字段），前缀/后缀又是用户自由输入。不转义的话，
        // 一个被污染的中转 / 别人给的聊天记录里塞 `<img src=x onerror=...>` 就会在渲染时执行。
        innerContent += `<span class="model-text-container">${this.escapeHTML(fullText)}</span>`;

        wrapper.innerHTML = innerContent;

        const svgInside = wrapper.querySelector('.model-icon-container svg');
        if (svgInside) {
            svgInside.style.width = '100%';
            svgInside.style.height = '100%';
        }

        // 挂在原生图标后面；没有图标（酒馆的「显示模型图标」关着）就挂在时间戳后面
        const anchor = iconSvg
            || messageElement?.querySelector('.timestamp')
            || messageElement?.querySelector('.mesIDDisplay');
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(wrapper, anchor === iconSvg ? iconSvg.nextSibling : anchor.nextSibling);
        }
    },
    waitForElementAndProcess(messageElement, timeout = 8000) {
        if (!messageElement || messageElement.getAttribute('is_user') === 'true') return;
        const messageId = this.getMessageId(messageElement);
        if (!messageId || messageId === '0' || messageId === '1' || this.processingMessages.has(messageId)) return;
        this.processingMessages.add(messageId);
        const startTime = Date.now();
        let attempt = 0;
        const checkIcon = () => {
            if (!this.getSettings().enabled) { this.processingMessages.delete(messageId); return; }
            if (Date.now() - startTime > timeout) {
                this.processingMessages.delete(messageId);
                return;
            }
            attempt += 1;
            // Cheap path first: the timestamp icon is a plain descendant in
            // almost every case, so only fall back to the expensive shadow-DOM
            // scan every fifth attempt.
            let iconSvg = messageElement.querySelector('.icon-svg.timestamp-icon');
            if (!iconSvg && attempt % 5 === 0) {
                iconSvg = this.deepQuerySelector('.icon-svg.timestamp-icon', messageElement);
            }
            // 模型名优先取酒馆的消息元数据（extra.model）：不依赖图标是否已经画出来
            const modelName = this.getCurrentModelName(messageElement, iconSvg);
            if (modelName) {
                this.processingMessages.delete(messageId);
                this.modelHistory[messageId] = modelName;
                this.processIcon(iconSvg, modelName, messageElement);
                return;
            }
            const delay = iconSvg ? 200 : Math.min(800, Math.round(100 * Math.pow(1.4, attempt)));
            setTimeout(checkIcon, delay);
        };
        setTimeout(checkIcon, 100);
    },
    getMessageId(messageElement) {
        const idElement = messageElement.querySelector('.mesIDDisplay');
        return idElement ? idElement.textContent.replace('#', '') : null;
    },
    processAndRecordMessage(messageElement) {
        const messageId = this.getMessageId(messageElement);
        if (!messageId) return;
        if (this.pendingProcessing.has(messageId)) clearTimeout(this.pendingProcessing.get(messageId));
        const timeoutId = setTimeout(() => {
            this.pendingProcessing.delete(messageId);
            this.waitForElementAndProcess(messageElement);
        }, 50);
        this.pendingProcessing.set(messageId, timeoutId);
    },
    restoreAllFromHistory() {
        if (!this.getSettings().enabled) return;
        // 多次事件会连着调它：合并成一次扫描，避免 500ms 内排一串全量遍历
        clearTimeout(this._restoreTimer);
        this._restoreTimer = setTimeout(() => {
            this._restoreTimer = null;
            document.querySelectorAll('#chat .mes:not([is_user="true"])').forEach(message => {
                const messageId = this.getMessageId(message);
                if (!messageId) return;
                // 先走廉价路径（99% 的图标都是普通后代），找不到才扫 shadow DOM
                const iconSvg = message.querySelector('.icon-svg.timestamp-icon')
                    || this.deepQuerySelector('.icon-svg.timestamp-icon', message);
                if (iconSvg && iconSvg.dataset.modelInjected === 'true') return;
                // 以酒馆的消息元数据为准（extra.model）；只有拿不到时才退回图标 title，
                // 再不行才用历史（历史按楼层号，删楼后会错位）
                const modelName = this.getCurrentModelName(message, iconSvg) || this.modelHistory[messageId];
                if (modelName) {
                    this.modelHistory[messageId] = modelName;
                    this.processIcon(iconSvg, modelName, message);
                } else {
                    this.processAndRecordMessage(message);
                }
            });
        }, 500);
    },
    /**
     * 多档重试：进会话时消息是慢慢渲染出来的（大聊天要几秒），
     * 只等一次 500ms 会漏。这里照「标语注入」的做法：[400, 1500, 4000]ms 各补跑一次。
     */
    scheduleRestores() {
        if (this._restoreTimers) this._restoreTimers.forEach(clearTimeout);
        this._restoreTimers = [400, 1500, 4000].map((ms) => setTimeout(() => {
            if (!this.getSettings().enabled) return;
            this.restoreAllFromHistory();
        }, ms));
    },

    /** 切会话/收到新消息时也补跑（ST 的 CHAT_CHANGED 在慢会话里往往早于渲染） */
    bindChatEvents() {
        if (this._chatEventsBound) return;
        const es = script.eventSource || (window.SillyTavern?.getContext?.()?.eventSource);
        const et = script.event_types || (window.SillyTavern?.getContext?.()?.eventTypes);
        if (!es || !et) {
            // 拿不到事件总线也没关系：观察者 + 多档重试已经能覆盖
            this._chatEventsBound = true;
            return;
        }
        const kick = () => {
            // 关掉开关后这些事件还会来：不判 enabled 的话观察器会被重新拉起来，
            // 用户会以为开关坏了（模型名又冒出来）
            if (!this.getSettings().enabled) return;
            this.startObservers();
            this.scheduleRestores();
        };
        for (const name of ['CHAT_CHANGED', 'MESSAGE_RENDERED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED']) {
            if (!et[name]) continue;
            if (name === 'CHAT_CHANGED') {
                es.on(et[name], () => {
                    // 历史是按楼层号（每个会话从 0 重新编号）缓存的，换聊天必须清，
                    // 否则新会话同号楼层会显示上一个会话的模型名
                    this.modelHistory = {};
                    this.processingMessages.clear();
                    kick();
                });
            } else {
                es.on(et[name], kick);
            }
        }
        this._chatEventsBound = true;
    },
    startObservers() {
        this.stopObservers();
        if (!this.getSettings().enabled) return;
        const chatNode = document.getElementById('chat');
        if (chatNode) {
            this.chatContentObserver = new MutationObserver(mutations => {
                for (const mutation of mutations) {
                    if (mutation.type === 'childList') {
                        const added = Array.from(/** @type {NodeListOf<Element>} */ (mutation.addedNodes)).filter(n => n.nodeType === 1).flatMap(n => n.matches('.mes') ? [n] : Array.from(n.querySelectorAll('.mes')));
                        if (added.length > 0) { requestAnimationFrame(() => added.forEach(m => this.processAndRecordMessage(m))); }
                    }
                }
            });
            this.chatContentObserver.observe(chatNode, { childList: true, subtree: true });
        }
        this.chatContainerObserver = new MutationObserver(mutations => {
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    for (const node of /** @type {NodeListOf<Element>} */ (mutation.addedNodes)) {
                        if (node.nodeType === 1 && node.id === 'chat') { this.restoreAllFromHistory(); this.startObservers(); break; }
                    }
                }
            }
        });
        this.chatContainerObserver.observe(document.body, { childList: true });
    },
    stopObservers() {
        if (this.chatContentObserver) this.chatContentObserver.disconnect();
        if (this.chatContainerObserver) this.chatContainerObserver.disconnect();
        this.chatContentObserver = null;
        this.chatContainerObserver = null;
        this.pendingProcessing.forEach(clearTimeout);
        this.pendingProcessing.clear();
        this.processingMessages.clear();
        if (this._restoreTimers) this._restoreTimers.forEach(clearTimeout);
        this._restoreTimers = null;
        if (this._restoreTimer) { clearTimeout(this._restoreTimer); this._restoreTimer = null; }
        if (this._rerenderTimer) { clearTimeout(this._rerenderTimer); this._rerenderTimer = null; }
    },
    async getVersion() {
        if (this._manifestVersion) return this._manifestVersion;
        // 打包后版本号由 build.mjs 写死，启动时不再多发一次 manifest.json 请求；
        // 源码模式（没有注入）才回退到读文件。
        const injected = extensionVersion();
        if (injected) {
            this._manifestVersion = injected;
            return injected;
        }
        try {
            const response = await fetch(new URL('manifest.json', extensionRoot()), { cache: 'no-store' });
            const manifest = await response.json();
            if (manifest.version) this._manifestVersion = manifest.version;
        } catch {
            // keep the fallback
        }
        return this._manifestVersion || this.CURRENT_SCRIPT_VERSION;
    },

    async checkForUpdates() {
        const indicator = $('#model_display_version_indicator');
        if (!indicator.length) return;
        const version = await this.getVersion();
        indicator
            .text(`v${version}`)
            .css('cursor', 'default')
            .attr('title', t('modelDisplay.versionTitle'));
    }
};
