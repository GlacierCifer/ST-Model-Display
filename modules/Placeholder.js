import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { loadWorldInfo, saveWorldInfo, createWorldInfoEntry } from '../../../../../scripts/world-info.js';
import { debug, escapeHtml } from './util.js';
import { t } from './shared/messages.js';
import { PLACEHOLDER_WORLDBOOK_LEGACY_LABELS } from './shared/legacy-ui-ids.js';

// ── 主题把占位文案画成背景 SVG 时的工具 ─────────────────────────────────────
// 这类主题的写法：`#send_textarea::placeholder { color: transparent; font-size: 0 }`
// 把原生文案藏掉，再用 `#send_textarea:placeholder-shown { background-image: var(--x) }`
// 给输入框铺一张 data:image/svg+xml 的图当文案。要换字只能改这张图里的 <text>。

/** 选择器里「输入框现在是空的」那部分；判断规则打不打得到输入框前先去掉 */
const PLACEHOLDER_SHOWN_RE = /:not\(\s*:placeholder-shown\s*\)|:placeholder-shown/gi;

/** 我们自己插的两个 <style>，扫样式表时要跳过，避免命中自身 */
const OWN_STYLE_IDS = ['worldbook-slogan-native-style', 'worldbook-slogan-svg-style', 'worldbook-slogan-font-style'];

const SVG_DATA_URL_RE = /^data:image\/svg\+xml/i;

/**
 * 从 background-image 的值里挖出 SVG 的 data URL。
 * 主题可能写 url("data:…") / url('data:…') / url(data:…)，也可能塞在 background 简写里；
 * 不是 SVG 图就返回空串。
 */
function extractSvgDataUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const pattern = /url\(\s*(?:'([^']*)'|"([^"]*)"|([^)]*))\s*\)/gi;
    let match;
    while ((match = pattern.exec(raw))) {
        const inner = (match[1] ?? match[2] ?? match[3] ?? '').trim();
        if (SVG_DATA_URL_RE.test(inner)) return inner;
    }
    return SVG_DATA_URL_RE.test(raw) ? raw : '';
}

/** data:image/svg+xml;utf8,<svg…> / …;base64,… → 源码。
 *  utf8 那串里有裸 % 时整串解不开，就先把孤立的 % 转义再试 */
function decodeSvgDataUrl(url) {
    const text = String(url || '');
    const comma = text.indexOf(',');
    if (comma < 0) return '';
    const meta = text.slice(5, comma);
    const body = text.slice(comma + 1);
    if (/;base64/i.test(meta)) {
        try {
            const bytes = Uint8Array.from(atob(body), (ch) => ch.charCodeAt(0));
            return new TextDecoder().decode(bytes);
        } catch (e) {
            return '';
        }
    }
    try {
        return decodeURIComponent(body);
    } catch (e) {
        try { return decodeURIComponent(body.replace(/%(?![0-9a-f]{2})/gi, '%25')); }
        catch (e2) { return body; }
    }
}

/** 源码 → 能直接塞进 CSS url() 的 data URL（整串百分号编码，引号和中文都不会把 CSS 拆坏） */
function encodeSvgDataUrl(source) {
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}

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
        get sloganPrompt() { return t('placeholder.defaultSloganPrompt'); },
        sloganPosition: 'append_last_user', // 新增：默认位置设为追加到最后一条用户消息
        stripSloganPrefix: true, // 旧版 prompt 会在 slogan 开头输出 ✦❋；新版不再要求输出，开关只负责兼容旧聊天记录
        sloganFontSize: 0, // 0 = 跟随主题；>0 = 只改 slogan 占位文字的字号（px）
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
                    // addedNodes 的声明类型是 Node；下面只处理元素节点（nodeType !== 1 已跳过）
                    for (const n of /** @type {NodeListOf<Element>} */ (m.addedNodes)) {
                        if (n.nodeType !== 1) continue;
                        if (OWN_STYLE_IDS.includes(n.id)) continue; // 自己插的样式，别自激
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

        for (const id of OWN_STYLE_IDS) {
            const tag = document.getElementById(id);
            if (tag) tag.remove();
        }

        const textarea = document.getElementById(this.TEXTAREA_ID);
        if (textarea) {
            /** @type {HTMLTextAreaElement} */ (textarea).placeholder = this.resolveFallbackPlaceholder(textarea);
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
        if (this._sloganFontSizeTimer) {
            clearTimeout(this._sloganFontSizeTimer);
            this._sloganFontSizeTimer = null;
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

    cleanSloganText(text) {
        const slogan = (text || '').trim();
        if (!slogan) return '';
        if (this.getSettings().stripSloganPrefix === false) return slogan;
        return slogan.replace(/^\s*✦❋\s*/, '').trim();
    },

    /** 只对自动 slogan 生效；0 表示跟随主题。 */
    sloganFontSize() {
        if (this.getSettings().placeholderSource !== 'auto') return 0;
        const n = Number(this.getSettings().sloganFontSize);
        return Number.isFinite(n) && n > 0 ? Math.min(96, Math.max(6, Math.round(n))) : 0;
    },

    /** 单独给 slogan 占位文字加字号，不碰输入框里用户打的字和其它内容。 */
    applySloganFontSize(beforeRule) {
        const px = this.sloganFontSize();
        if (!px) return;
        let styleTag = document.getElementById('worldbook-slogan-font-style');
        if (!styleTag) {
            styleTag = document.createElement('style');
            styleTag.id = 'worldbook-slogan-font-style';
            document.head.appendChild(styleTag);
        }
        const selectors = [
            'textarea#send_textarea::placeholder',
            'textarea#send_textarea:focus::placeholder',
            'textarea#send_textarea::-webkit-input-placeholder',
            'textarea#send_textarea:focus::-webkit-input-placeholder',
        ];
        let css = `${selectors.join(',\n')} { font-size: ${px}px !important; }\n`;
        // 主题用 ::before/::after 承载 slogan 时，字号要跟着它自己的伪元素选择器走。
        if (beforeRule?.selectorText) css += `${beforeRule.selectorText} { font-size: ${px}px !important; }\n`;
        styleTag.textContent = css;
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
            // 没有可注入的文案时，不写兜底句，把输入框交给主题 / 酒馆自己显示。
            // 但背景 SVG 主题靠 :placeholder-shown 才铺图：属性完全留空时部分内核（WebKit）
            // 会认为没有占位文案，连主题自己的图一起藏掉，所以留一个空格占位。
            /** @type {HTMLTextAreaElement} */ (textarea).placeholder = this.findSvgPlaceholder() ? ' ' : '';
            return;
        }

        this.handlePlaceholderDisplay(effectivePlaceholderText, textarea);
    },

    handlePlaceholderDisplay(placeholderText, textarea) {
        if (!placeholderText) return;
        // 折行压成空格：JSON.stringify 的 \n 在 CSS 字符串里会被当成字符 n
        const contentLiteral = JSON.stringify(String(placeholderText).replace(/\r?\n/g, ' '));
        const beforeRule = this.findPlaceholderBeforeRule();
        this.applySloganFontSize(beforeRule);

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

        // 主题把文案画成背景 SVG：直接改图里的字，主题的字体 / 颜色 / 字距 / 位置全保留
        const svgInfo = this.findSvgPlaceholder();
        if (svgInfo && this.applySvgPlaceholder(svgInfo, placeholderText)) {
            textarea.placeholder = ' ';
            return;
        }

        textarea.placeholder = placeholderText;

        // svgInfo 还在，说明这张图的结构我们不认识：退回去用原生占位文字，
        // 同时把主题的背景图关掉，否则会和原生文字叠成两层。
        const maskInfo = this.isPlaceholderMasked();
        if (maskInfo || svgInfo) {
            let styleTag = document.getElementById('worldbook-slogan-native-style');
            if (!styleTag) {
                styleTag = document.createElement('style');
                styleTag.id = 'worldbook-slogan-native-style';
                document.head.appendChild(styleTag);
            }

            let cssFixes = '';
            if (svgInfo) cssFixes += 'background-image: none !important;\n';
            if (maskInfo?.overrideOpacity) cssFixes += 'opacity: revert !important;\n';
            if (maskInfo?.overrideColor) cssFixes += 'color: revert !important;\n';
            if (maskInfo?.overrideFill) cssFixes += '-webkit-text-fill-color: revert !important;\n';
            const sloganFontSize = this.sloganFontSize();
            if (maskInfo?.overrideFontSize) cssFixes += sloganFontSize
                ? `font-size: ${sloganFontSize}px !important;\n`
                : 'font-size: revert !important;\n';

            // :focus 那一条也要写：主题常把 ::placeholder 和 :focus::placeholder 一起设成透明，
            // 只压前一条的话，点进输入框文案又不见了。
            styleTag.innerHTML = `
                textarea#send_textarea::placeholder,
                textarea#send_textarea:focus::placeholder {
                    ${cssFixes}
                }
                textarea#send_textarea::-webkit-input-placeholder,
                textarea#send_textarea:focus::-webkit-input-placeholder {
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
            // 主题整份重写时规则条数常常不变，再带上 #custom-style 的文本长度（读 Text.data.length 是 O(1)）
            const themeNode = document.getElementById('custom-style')?.firstChild;
            const themeLength = themeNode && themeNode.nodeType === 3 ? /** @type {Text} */ (themeNode).data.length : 0;
            return `${document.styleSheets.length}:${rules}:${themeLength}`;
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
        let maskInfo = { overrideOpacity: false, overrideColor: false, overrideFill: false, overrideFontSize: false };

        for (const sheet of document.styleSheets) {
            try {
                if (!sheet.cssRules) continue;
                for (const rule of sheet.cssRules) {
                    const styleRule = /** @type {CSSStyleRule} */ (rule);
                    if (styleRule.selectorText && styleRule.selectorText.toLowerCase().includes('send_textarea::placeholder')) {
                        const rawColor = styleRule.style.getPropertyValue('color');
                        const rawOpacity = styleRule.style.getPropertyValue('opacity');
                        const rawFill = styleRule.style.getPropertyValue('-webkit-text-fill-color');
                        const rawFontSize = styleRule.style.getPropertyValue('font-size');

                        const color = rawColor ? rawColor.replace(/\s/g, '') : '';
                        const opacity = rawOpacity ? rawOpacity.trim() : '';
                        const fill = rawFill ? rawFill.replace(/\s/g, '') : '';
                        const fontSize = rawFontSize ? rawFontSize.trim() : '';

                        if (opacity === '0' || opacity === '0.0') {
                            maskInfo.overrideOpacity = true;
                        }
                        if (color === 'transparent' || color === 'rgba(0,0,0,0)') {
                            maskInfo.overrideColor = true;
                        }
                        // 背景 SVG 主题常用这两条把原生文字彻底藏掉
                        if (fill === 'transparent' || fill === 'rgba(0,0,0,0)') {
                            maskInfo.overrideFill = true;
                        }
                        if (fontSize === '0' || fontSize === '0px') {
                            maskInfo.overrideFontSize = true;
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
        const scan = () => this.cachedScan('before', () => this.scanPlaceholderBeforeRule());
        const cached = scan();
        if (this.isRuleLive(cached)) return cached;
        this.clearScanCache();   // 主题整份换掉，缓存里的规则已脱钩
        return scan();
    },

    /**
     * 缓存的规则对象还挂在「当前生效」的样式表上吗？
     * 主题切换时酒馆会整份重写 #custom-style：旧规则对象仍然 parentStyleSheet 非空，
     * 但那张表已经不是元素的当前表了，往它上面写样式不会生效。
     */
    isRuleLive(rule) {
        if (!rule) return true;   // 没有缓存（null）不用重扫
        const sheet = rule.parentStyleSheet;
        if (!sheet) return false;
        const owner = sheet.ownerNode;
        return owner ? owner.sheet === sheet : true;
    },

    clearScanCache() {
        this._styleCache = { sig: '', values: new Map() };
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
            if (OWN_STYLE_IDS.includes(/** @type {Element} */ (sheet.ownerNode)?.id)) continue;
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
        return this.resolveSelectorHost((rule.selectorText || '').replace(/::?(before|after)\b/gi, ''));
    },

    /** 取逗号分隔选择器的第一段 → 元素；选择器非法或没匹配到返回 null */
    resolveSelectorHost(selector) {
        try {
            const first = String(selector || '').split(',')[0].trim();
            return first ? document.querySelector(first) : null;
        } catch (e) {
            return null;
        }
    },

    /**
     * 有些主题把占位文案画成背景 SVG：
     *   `#send_textarea:placeholder-shown { background-image: var(--input-placeholder-svg) }`
     * 这里找出承载它的规则（和变量名）；主题不这么干就返回 null。
     * 只缓存规则本身、不缓存 URL：主题切白天/夜间常常只换变量值、规则条数不变，
     * 缓存值就会停在上一套图上。
     */
    findSvgPlaceholder() {
        const scan = () => this.cachedScan('svgph', () => this.scanSvgPlaceholder());
        const cached = scan();
        if (!cached || this.isRuleLive(cached.rule)) return cached;
        this.clearScanCache();
        return scan();
    },

    scanSvgPlaceholder() {
        const textarea = document.getElementById(this.TEXTAREA_ID);
        if (!textarea) return null;

        const scan = (rules) => {
            for (const rule of rules) {
                if (rule.selectorText === undefined && rule.cssRules?.length) {
                    // @media 里当前不生效的那份先跳过（主题常给手机/横屏各写一套）
                    if (rule.media && !window.matchMedia(rule.media.mediaText).matches) continue;
                    const found = scan(rule.cssRules);   // @media / @supports 里的也要看
                    if (found) return found;
                    continue;
                }
                if (!(rule.selectorText && rule.style)) continue;
                if (!/send_textarea|nonqrformitems/i.test(rule.selectorText)) continue;

                const value = (rule.style.getPropertyValue('background-image')
                    || rule.style.getPropertyValue('background') || '').trim();
                if (!value) continue;

                // 选择器基本都带 :placeholder-shown，去掉再判断会不会打到输入框
                // （带着它判断，用户正在打字时就不匹配，等于抓不到主题）
                let hits = false;
                try { hits = textarea.matches(rule.selectorText.replace(PLACEHOLDER_SHOWN_RE, '')); }
                catch (e) { hits = /send_textarea/i.test(rule.selectorText); }
                if (!hits) continue;

                const varMatch = /var\(\s*(--[A-Za-z0-9_-]+)/i.exec(value);
                if (varMatch) return { rule, selector: rule.selectorText, varName: varMatch[1] };
                if (extractSvgDataUrl(value)) return { rule, selector: rule.selectorText, varName: '' };
            }
            return null;
        };

        for (const sheet of document.styleSheets) {
            if (OWN_STYLE_IDS.includes(/** @type {Element} */ (sheet.ownerNode)?.id)) continue;
            let rules;
            try { rules = sheet.cssRules; } catch (e) { continue; }
            if (!rules) continue;
            const found = scan(rules);
            if (found) return found;
        }
        return null;
    },

    /**
     * 把文案写进主题那张 SVG，成功返回 true。
     * 主题用 var(--x) 时只改输入框上的变量（主题规则、背景位置、缩放全部保留）；
     * 主题直接写 data URL 时补一条同选择器的规则压过它。
     */
    applySvgPlaceholder(info, text) {
        const textarea = document.getElementById(this.TEXTAREA_ID);
        const url = this.resolveSvgDataUrl(info, textarea);
        const rewritten = this.rewriteSvgSource(decodeSvgDataUrl(url), text);
        if (!rewritten) return false;

        const cssValue = `url("${encodeSvgDataUrl(rewritten)}")`;
        const host = this.resolveSelectorHost(info.selector.replace(PLACEHOLDER_SHOWN_RE, '')) || textarea;

        if (info.varName && host) {
            const prev = host.style.getPropertyValue(info.varName);
            host.style.setProperty(info.varName, cssValue);
            this._modifiedRuleState.varTarget = { el: host, name: info.varName, prev, hadPrev: prev !== '' };
            return true;
        }

        // 直写 data URL 的主题：用同选择器的规则覆盖。
        // 不能改内联 !important——那会连「有输入时隐藏」的规则一起压掉，打字时文案还在。
        let styleTag = document.getElementById('worldbook-slogan-svg-style');
        if (!styleTag) {
            styleTag = document.createElement('style');
            styleTag.id = 'worldbook-slogan-svg-style';
            document.head.appendChild(styleTag);
        }
        styleTag.textContent = `${info.selector} { background-image: ${cssValue} !important; }`;
        return true;
    },

    /** 现取主题那张图的 data URL：变量写在规则里或 :root 上都能取，两处都是实时值 */
    resolveSvgDataUrl(info, textarea) {
        const candidates = [];
        if (info.varName) {
            candidates.push(info.rule?.style.getPropertyValue(info.varName));
            if (textarea) candidates.push(getComputedStyle(textarea).getPropertyValue(info.varName));
        }
        candidates.push(info.rule?.style.getPropertyValue('background-image'));
        if (textarea) candidates.push(getComputedStyle(textarea).backgroundImage);
        for (const value of candidates) {
            const url = extractSvgDataUrl(value);
            if (url) return url;
        }
        return '';
    },

    /**
     * 改写 SVG 源码里的占位文案。只认结构清楚的单行 <text>：
     * 字体 / 颜色 / 字距 / 字号 / 基线沿用主题，放不下时按比例加宽画布
     * （背景是 background-size: auto 22px，宽高比自己会跟上，字不会变形）。
     * 结构不认识返回空串，交给调用方走原生文字兜底。
     */
    rewriteSvgSource(source, text) {
        const value = String(text ?? '').replace(/\s+/g, ' ').trim();
        if (!value || !source) return '';

        let doc;
        try { doc = new DOMParser().parseFromString(source, 'image/svg+xml'); } catch (e) { return ''; }
        if (!doc || doc.querySelector('parsererror') || doc.querySelector('foreignObject')) return '';

        const texts = doc.querySelectorAll('text');
        if (texts.length !== 1) return '';   // 多段文字多半是主题排好的两行，硬改会缺一半
        const node = texts[0];
        const svg = doc.documentElement;
        const inline = node.style || {};

        const fontSize = parseFloat(node.getAttribute('font-size') || inline.fontSize || '') || 13;
        const letterSpacing = parseFloat(node.getAttribute('letter-spacing') || inline.letterSpacing || '') || 0;
        const fontFamily = node.getAttribute('font-family') || inline.fontFamily || '';
        const anchor = (node.getAttribute('text-anchor') || 'start').trim().toLowerCase();
        const x = parseFloat(node.getAttribute('x') || '0') || 0;
        const textWidth = this.measureSvgTextWidth(value, fontSize, letterSpacing, fontFamily);

        node.textContent = value;

        const box = this.svgViewport(svg);
        if (box.width > 0) {
            const pad = 6;
            const tail = anchor === 'middle' ? x + textWidth / 2 : anchor === 'end' ? x : x + textWidth;
            const delta = tail + pad - box.width;
            if (delta > 0.5) {
                const newWidth = box.width + delta;
                if (box.viewBox) {
                    svg.setAttribute('viewBox', `${box.minX} ${box.minY} ${newWidth} ${box.height}`);
                    // 有显式 width 时一起放大，保持「每单位多少像素」不变，字才不会缩
                    if (box.widthAttr > 0) svg.setAttribute('width', String(box.widthAttr * (newWidth / box.width)));
                } else {
                    svg.setAttribute('width', String(newWidth));
                }
                if (anchor === 'middle') node.setAttribute('x', String(x + delta / 2));
                else if (anchor === 'end') node.setAttribute('x', String(x + delta));
            }
        }

        try { return new XMLSerializer().serializeToString(svg); } catch (e) { return ''; }
    },

    /** SVG 画布尺寸：有 viewBox 按 viewBox 算（单位是 viewBox 单位），否则按 width 属性（单位=像素） */
    svgViewport(svg) {
        const widthAttr = parseFloat(svg.getAttribute('width'));
        const usableWidth = Number.isFinite(widthAttr) && widthAttr > 0 ? widthAttr : 0;
        const viewBox = svg.getAttribute('viewBox');
        if (viewBox) {
            const [minX, minY, width, height] = viewBox.trim().split(/[\s,]+/).map(Number);
            if ([minX, minY, width, height].every(Number.isFinite) && width > 0) {
                return { viewBox: true, minX, minY, width, height, widthAttr: usableWidth };
            }
        }
        return { viewBox: false, width: usableWidth, widthAttr: usableWidth };
    },

    /** 量文案在 SVG 用户单位下的宽度：字号就是单位，额外补字距（canvas 不认 letter-spacing） */
    measureSvgTextWidth(text, fontSize, letterSpacing, fontFamily) {
        const value = String(text);
        try {
            const canvas = this._measureCanvas || (this._measureCanvas = document.createElement('canvas'));
            const ctx = canvas.getContext('2d');
            if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
            ctx.font = `${fontSize}px ${fontFamily || 'sans-serif'}`;
            return ctx.measureText(value).width + letterSpacing * Math.max(0, [...value].length - 1);
        } catch (e) {
            return [...value].length * (fontSize + letterSpacing);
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
        const label = t('placeholder.worldbookEntryName');
        return Object.values(data.entries)
            .find(entry => entry?.comment === label || PLACEHOLDER_WORLDBOOK_LEGACY_LABELS.includes(entry?.comment)) || null;
    },

    async tryExtractSloganFromLatestMessage() {
        try {
            const messages = document.querySelectorAll('#chat .mes:not([is_user="true"])');
            for (let i = messages.length - 1; i >= 0; i--) {
                // 优先用 class 标识；旧的 div[hidden] 只做兼容兜底。去掉 ✦❋ 只是兼容旧消息。
                const sloganEl = messages[i].querySelector('.mes_text .slogan-container') || messages[i].querySelector('.mes_text div[hidden]');
                if (sloganEl) {
                    const slogan = this.cleanSloganText(sloganEl.textContent);
                    if (slogan) { this.setAutoSlogan(slogan); return; }
                }
            }
        } catch (error) { console.error('[Placeholder] 检测最新消息时出错:', error); }
    },

    renderSettingsHtml() {
        const s = this.getSettings();
        return `
            <div id="placeholder_options_wrapper"><h3 class="sub-header">${t('placeholder.title')}</h3><p class="sub-label">${t('placeholder.subtitle')}</p>
                <div class="form-group placeholder-radio-group">
                    <label><input type="radio" name="placeholder_source_radio" value="custom" ${s.placeholderSource === 'custom' ? 'checked' : ''}><span>${t('placeholder.sourceCustom')}</span></label>
                    <label><input type="radio" name="placeholder_source_radio" value="auto" ${s.placeholderSource === 'auto' ? 'checked' : ''}><span>${t('placeholder.sourceAuto')}</span></label>
                    <label><input type="radio" name="placeholder_source_radio" value="worldbook" ${s.placeholderSource === 'worldbook' ? 'checked' : ''}><span>${t('placeholder.sourceWorldbook')}</span></label>
                </div>
                <div id="placeholder_panel_custom" class="placeholder-panel" style="${s.placeholderSource === 'custom' ? '' : 'display: none;'}"><input type="text" id="custom_placeholder_input" class="text_pole" placeholder="${t('placeholder.customPlaceholder')}" value="${escapeHtml(s.customPlaceholder)}"></div>
                <div id="placeholder_panel_auto" class="placeholder-panel" style="${s.placeholderSource === 'auto' ? '' : 'display: none;'}">
                    <p class="sub-label">${t('placeholder.positionLabel')}</p>
                    <select id="slogan_position_select" class="text_pole" style="margin-bottom: 10px;">
                        <option value="append_last_user" ${s.sloganPosition === 'append_last_user' ? 'selected' : ''}>${t('placeholder.positionAppendLastUser')}</option>
                        <option value="push_end" ${s.sloganPosition === 'push_end' ? 'selected' : ''}>${t('placeholder.positionPushEnd')}</option>
                        <option value="system_start" ${s.sloganPosition === 'system_start' ? 'selected' : ''}>${t('placeholder.positionSystemStart')}</option>
                    </select>
                    <p class="sub-label">${t('placeholder.promptLabel')}</p>
                    <textarea id="slogan_prompt_input" class="text_pole" rows="4">${escapeHtml(s.sloganPrompt)}</textarea>
                    <label class="checkbox_label" title="${t('placeholder.stripSloganPrefixTitle')}">
                        <input type="checkbox" id="slogan_strip_prefix" ${s.stripSloganPrefix !== false ? 'checked' : ''}>
                        <span>${t('placeholder.stripSloganPrefix')}</span>
                    </label>
                    <p class="sub-label" title="${t('placeholder.sloganFontSizeTitle')}">${t('placeholder.sloganFontSizeLabel')}
                        <input type="number" id="slogan_font_size_input" class="text_pole" min="6" max="96" step="1"
                            value="${Number(s.sloganFontSize) > 0 ? Number(s.sloganFontSize) : ''}"
                            placeholder="${t('placeholder.sloganFontSizePlaceholder')}" style="width:7.5em;">
                    </p>
                </div>
                <div id="placeholder_panel_worldbook" class="placeholder-panel" style="${s.placeholderSource === 'worldbook' ? '' : 'display: none;'}"><p class="sub-label">${t('placeholder.worldbookEntryLabel')}</p><textarea id="worldbook_placeholder_input" class="text_pole" rows="3" placeholder="${t('placeholder.worldbookLoading')}"></textarea></div>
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
        $(document).on('change', '#slogan_strip_prefix', e => {
            this.getSettings().stripSloganPrefix = e.currentTarget.checked;
            script.saveSettingsDebounced();
            if (this.getSettings().placeholderSource === 'auto') this.tryExtractSloganFromLatestMessage();
        });
        $(document).on('input', '#slogan_font_size_input', e => {
            const raw = e.currentTarget.value.trim();
            const n = Number(raw);
            this.getSettings().sloganFontSize = raw !== '' && Number.isFinite(n) && n > 0
                ? Math.min(96, Math.max(6, Math.round(n)))
                : 0;
            script.saveSettingsDebounced();
            clearTimeout(this._sloganFontSizeTimer);
            this._sloganFontSizeTimer = setTimeout(() => {
                this._sloganFontSizeTimer = null;
                if (this.getSettings().enabled && this.getSettings().placeholderSource === 'auto') this.applyLogic();
            }, 200);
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
        textarea.val('').attr('placeholder', t('placeholder.loadingWorldbook'));
        try {
            const name = this.getCurrentCharacterLorebookName();
            const entry = await this.findWorldBookEntry(name);
            if (entry?.content?.trim()) {
                textarea.val(entry.content).attr('placeholder', t('placeholder.worldbookEditPlaceholder'));
            } else {
                textarea.val('').attr('placeholder', name
                    ? t('placeholder.worldbookNotFound')
                    : t('placeholder.noWorldbook'));
            }
        } catch (error) {
            console.error('[模块-输入框] 读取世界书失败:', error);
            textarea.attr('placeholder', t('placeholder.loadFailed'));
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
            const entryLabel = t('placeholder.worldbookEntryName');
            let entry = Object.values(data.entries)
                .find(item => item?.comment === entryLabel || PLACEHOLDER_WORLDBOOK_LEGACY_LABELS.includes(item?.comment));
            if (!entry) {
                if (!text.trim()) return;
                entry = createWorldInfoEntry(name, data);
                if (!entry) return;
                entry.comment = entryLabel;
                entry.key = [entryLabel];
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
    get PROMPT_PREFIX() {
        return t('placeholder.sloganPromptPrefix');
    },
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
                const sloganEl = messages[i].querySelector('.mes_text .slogan-container') || messages[i].querySelector('.mes_text div[hidden]');
                if (sloganEl) {
                    const slogan = PlaceholderModule.cleanSloganText(sloganEl.textContent);
                    if (slogan) return slogan;
                }
            }
        } catch (error) { console.error('[Slogan] DOM查询失败:', error); }
        return null;
    },
};
