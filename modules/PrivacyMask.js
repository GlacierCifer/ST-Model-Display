import { redisplayChat, saveSettingsDebounced } from '../../../../../script.js';
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { power_user } from '../../../../../scripts/power-user.js';
import { escapeHtml } from './util.js';

// Screenshot privacy: mask sensitive names/avatars.
//
// Rules are explicit rows (pattern + replacement) and only run when the user
// presses 应用 — typing a half-finished pattern must never repaint the page.
//
// 分三层干活（2026-12-07）：
// 1. 正文（「替换词」模式）走酒馆渲染前的文本钩子 messageFormatter.addHook：
//    在文本变成 DOM 之前替换，零 DOM 操作、零重排；存档不受影响（只改显示副本）。
// 2. 名字/楼层这类 UI 文字走 DOM，但只在「内容变了」时处理变化的节点，不再看视口、不跟滚动。
// 3. 头像跟着名字走：名字命中才把同一张卡里的头像一起打码。
//
// 替换词与黑框都是纯文本替换（黑框把每个非空白字符换成 █），所以这两条走渲染前钩子、零 DOM；
// 只有模糊必须落在元素上（filter），仍走 DOM。

const STYLE_CLASS = {
    blur: 'stmd-mask-blur',
};

const AVATAR_CLASS = 'stmd-mask-avatar';
const CONTAINER_SELECTOR = '.recentChat, .mes, .character-card, .stmd-folder-head, #chat .mes';

const originalText = new Map();
const wrappedNodes = new Map();
const maskedImages = new Set();
const maskedAttrs = new Map();      // el -> Map(attr -> 原值)，title/alt/aria-label 里的真名
let attrScanned = new WeakSet();    // 已经检查过属性的容器（避免每次命中都扫一遍）

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function buildRegex(pattern) {
    const raw = String(pattern || '').trim();
    if (!raw) return null;
    try {
        if (raw.startsWith('/') && raw.lastIndexOf('/') > 0) {
            const body = raw.slice(1, raw.lastIndexOf('/'));
            const flags = raw.slice(raw.lastIndexOf('/') + 1) || 'g';
            return new RegExp(body, flags.includes('g') ? flags : `${flags}g`);
        }
        return new RegExp(raw, 'g');
    } catch {
        return new RegExp(escapeRegExp(raw), 'g');
    }
}

export const PrivacyMaskModule = {
    name: 'privacy_mask',

    defaultSettings: Object.freeze({
        enabled: false,
        rules: [],
        style: 'replace',
        avatarMode: 'rule',
        token: '***',
    }),

    _observer: null,
    _timer: null,
    _running: false,
    _applied: null,
    _pending: new Set(),     // 待处理的新增节点（增量扫描用）
    _needFull: false,        // 下一次要不要全量扫（启用 / 改规则 / 切聊天）
    _chatHandler: null,
    _textHook: null,         // 渲染前钩子（正文替换走它）
    _rules: null,            // 规则缓存：钩子每条消息都会调用，不能每次重建

    getSettings() {
        if (!extension_settings[this.name]) {
            extension_settings[this.name] = { ...this.defaultSettings, rules: [] };
        }
        const settings = extension_settings[this.name];
        for (const key of Object.keys(this.defaultSettings)) {
            if (settings[key] === undefined) settings[key] = this.defaultSettings[key];
        }
        // Migrate the old free-text format once.
        if (typeof settings.rules === 'string') {
            settings.rules = settings.rules
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean)
                .map(line => {
                    const arrow = line.indexOf('=>');
                    return arrow === -1
                        ? { match: line, replace: '' }
                        : { match: line.slice(0, arrow).trim(), replace: line.slice(arrow + 2).trim() };
                });
        }
        if (!Array.isArray(settings.rules)) settings.rules = [];
        return settings;
    },

    save() {
        saveSettingsDebounced();
    },

    init() {
        this.watch();
        this.bindChatEvents();
        this.registerTextHook();
        // 开关开着就自动应用上次的规则：刷新/重开开关后不再需要重新点「应用」
        if (!this._applied) {
            const settings = this.getSettings();
            if (settings.enabled && Array.isArray(settings.rules) && settings.rules.length) {
                this._applied = JSON.parse(JSON.stringify(settings));
            }
        }
        this.schedule(0, true);
    },

    /**
     * 正文打码注册到酒馆的渲染前钩子（只有「替换词」模式用）。
     * 拿到的是要渲染的文本副本，改成什么样都只影响显示，存档不动。
     */
    registerTextHook() {
        if (this._textHook) return;
        let mf = null;
        try { mf = window.SillyTavern?.getContext?.()?.messageFormatter; } catch (e) { mf = null; }
        if (!mf || typeof mf.addHook !== 'function') return;   // 老版本酒馆：正文退回 DOM 扫描
        this._textHook = (mes) => this.maskRenderedText(mes);
        try {
            mf.addHook(this._textHook, { stage: mf.stage?.AFTER_REGEX });
        } catch (e) {
            this._textHook = null;
        }
    },

    /** 正文是否已经交给渲染前钩子（replace / bar 都是纯文本替换；blur 必须要节点） */
    bodyByHook() {
        return !!this._textHook && this._applied?.style !== 'blur';
    },

    /** 黑框：把每个非空白字符换成 █，空格与换行保留（行内断行位置不变） */
    blockFor(text) {
        return String(text).replace(/[^\s]/g, '█');
    },

    /**
     * 替换词用于正文时会被 Markdown 处理（钩子在 markdown 之前），
     * 默认的 `***` 会变成强调/分隔线；这里按 Markdown 规则转义成字面量。
     */
    maskedToken(settings) {
        return String(settings.token || '***').replace(/([\\`*_{}\[\]()#+\-.!|>~])/g, '\\$1');
    },

    /** 渲染前替换：纯字符串处理，不碰 DOM */
    maskRenderedText(text) {
        const settings = this._applied;
        if (!settings || !settings.enabled) return text;
        if (settings.style === 'blur') return text;
        const rules = this._rules || (this._rules = this.buildRules(settings));
        if (!rules.length) return text;
        const asBar = settings.style === 'bar';
        const token = this.maskedToken(settings);
        let out = text;
        for (const rule of rules) {
            rule.regex.lastIndex = 0;
            if (!rule.regex.test(out)) continue;
            rule.regex.lastIndex = 0;
            out = out.replace(rule.regex, (match) =>
                asBar ? this.blockFor(match) : (rule.replacement || token));
        }
        return out;
    },

    watch() {
        if (this._observer) return;
        this._observer = new MutationObserver((mutations) => {
            // 没确认过打码就什么都不做（和以前一致）
            if (!this._applied) return;
            let changed = false;
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    for (const node of mutation.addedNodes) {
                        if (node.nodeType !== Node.ELEMENT_NODE) continue;
                        // 正文由渲染前钩子处理：.mes_text 里的变化一律不看
                        if (this.bodyByHook() && node.closest?.('.mes_text')) continue;
                        this._pending.add(node);
                        changed = true;
                    }
                } else if (mutation.type === 'characterData') {
                    const parent = mutation.target?.parentElement;
                    if (!parent) continue;
                    if (this.bodyByHook() && parent.closest?.('.mes_text')) continue;
                    this._pending.add(parent);
                    changed = true;
                }
            }
            if (changed || this._pending.size) this.schedule(200);
        });
        this._observer.observe(document.body, {
            childList: true,
            subtree: true,
            characterData: true,
        });
    },

    /** 切聊天时清掉逐节点记录（否则旧聊天的文本节点会一直留在 Map 里） */
    bindChatEvents() {
        if (this._chatHandler) return;
        const es = script.eventSource;
        const et = script.event_types;
        if (!es || !et || !et.CHAT_CHANGED) return;
        this._chatHandler = () => {
            this._pending.clear();
            originalText.clear();
            wrappedNodes.clear();
            maskedImages.clear();
            maskedAttrs.clear();
            attrScanned = new WeakSet();
            if (this._applied) this.schedule(300, true);
        };
        try { es.on(et.CHAT_CHANGED, this._chatHandler); } catch (e) { /* ignore */ }
    },

    /** 关掉开关时彻底停手：观察器、事件、待处理队列都要清掉 */
    unwatch() {
        if (this._observer) { this._observer.disconnect(); this._observer = null; }
        if (this._chatHandler && script.eventSource && script.event_types) {
            try { script.eventSource.off(script.event_types.CHAT_CHANGED, this._chatHandler); } catch (e) { /* ignore */ }
        }
        this._chatHandler = null;
        clearTimeout(this._timer);
        this._timer = null;
        this._pending.clear();
        this._needFull = false;
    },

    /** 防抖：full=true 表示这一轮要全量重扫（启用 / 改规则 / 切聊天） */
    schedule(delay = 300, full = false) {
        if (full) this._needFull = true;
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.flush(), delay);
    },

    /** 处理上一轮攒下来的变化：只扫新增的那几块，不做全页扫描 */
    flush() {
        this._timer = null;
        const settings = this._applied;
        if (!settings || !settings.enabled) { this._pending.clear(); this._needFull = false; return; }

        const full = this._needFull;
        this._needFull = false;
        if (full || this._pending.size > 300) {
            this._pending.clear();
            this.apply();
            return;
        }

        const roots = [...this._pending];
        this._pending.clear();
        const rules = this.buildRules(settings);
        if (!rules.length) return;
        for (const root of roots) {
            if (!root || !root.isConnected) continue;
            if (root.closest?.('.stmd-mask-blur')) continue;
            this.maskText(settings, rules, root);
        }
    },

    /** 规则 → 正则（宏展开在这里做，每次构造都是新的 lastIndex） */
    buildRules(settings) {
        return (settings.rules || [])
            .map(rule => ({ regex: buildRegex(this.expandMacros(rule.match)), replacement: rule.replace }))
            .filter(rule => rule.regex);
    },

    /** Applies the last confirmed snapshot; editing rules alone changes nothing. */
    apply() {
        const settings = this._applied;
        if (!settings || !settings.enabled) return;
        if (this._running) return;
        this._running = true;
        try {
            const rules = this.buildRules(settings);
            this._rules = rules;   // 钩子复用这份缓存（每条消息都会调用，不能每次重建）
            if (rules.length > 0) this.maskText(settings, rules, document.body);
            if (settings.avatarMode === 'all') this.maskAllAvatars();
            this._pending.clear();
        } catch (error) {
            console.warn('[模块-打码] 执行失败:', error);
        } finally {
            this._running = false;
        }
    },

    /** Expands {{char}} / {{user}} into the real names before matching. */
    expandMacros(pattern) {
        const source = String(pattern || '');
        if (!source.includes('{{char}}') && !source.includes('{{user}}')) return source;
        const context = window.SillyTavern?.getContext?.() || {};
        const names = (context.characters || []).map(item => item?.name).filter(Boolean);
        const isMacro = (value) => !value || /^\{\{.*\}\}$/.test(String(value));
        const personaNames = Object.values(power_user?.personas || {})
            .map(value => String(value).trim())
            .filter(value => value && !isMacro(value));
        const userName = isMacro(context.name1) ? '' : String(context.name1).trim();
        const userNames = [...new Set([userName, ...personaNames].filter(Boolean))];

        let output = source;
        if (output.includes('{{char}}')) {
            const alternatives = names.length
                ? names.map(name => escapeRegExp(name)).sort((a, b) => b.length - a.length).join('|')
                : escapeRegExp('{{char}}');
            output = output.split('{{char}}').join(`(?:${alternatives})`);
        }
        if (output.includes('{{user}}')) {
            const alternatives = userNames.length
                ? userNames.map(name => escapeRegExp(name)).sort((a, b) => b.length - a.length).join('|')
                : escapeRegExp('{{user}}');
            output = output.split('{{user}}').join(`(?:${alternatives})`);
        }
        return output;
    },

    maskText(settings, rules, root = document.body) {
        if (!root || !root.isConnected) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: (node) => {
                const parent = node.parentElement;
                if (!parent) return NodeFilter.FILTER_REJECT;
                const tag = parent.tagName;
                if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEXTAREA' || tag === 'INPUT') return NodeFilter.FILTER_REJECT;
                if (parent.closest('.stmd-mask-blur')) return NodeFilter.FILTER_REJECT;
                // 正文已经由渲染前钩子替换过，这里只处理名字/楼层这类 UI 文字
                if (this.bodyByHook() && parent.closest('.mes_text')) return NodeFilter.FILTER_REJECT;
                // 不再判断「是否在视口内」：打码改的是内容，看不见的地方改了也不影响观感，
                // 而逐节点 getBoundingClientRect 是整页扫描里最贵的一步。
                return NodeFilter.FILTER_ACCEPT;
            },
        });

        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);

        const token = this.maskedToken(settings);
        for (const node of nodes) {
            if (originalText.has(node)) continue; // already masked once
            const text = node.nodeValue;
            if (!text || !text.trim()) continue;

            let replaced = text;
            let hit = false;
            const asBar = settings.style === 'bar';
            for (const rule of rules) {
                rule.regex.lastIndex = 0;
                if (!rule.regex.test(replaced)) continue;
                rule.regex.lastIndex = 0;
                hit = true;
                replaced = replaced.replace(rule.regex, (match) =>
                    asBar ? this.blockFor(match) : (rule.replacement || token));
            }
            if (!hit) continue;

            const parentEl = node.parentElement;
            if (settings.style !== 'blur') {
                // 替换词 / 黑框：直接改写文本，不产生任何包装节点
                originalText.set(node, text);
                node.nodeValue = replaced;
                if (settings.avatarMode === 'rule') this.maskAvatarsNear(parentEl);
            } else {
                // 只有模糊需要节点（filter 必须落在元素上）
                this.wrapRanges(node, text, rules, settings);
            }
            // title/alt 里也常带真名（头像 tooltip、文件夹标题），一起打码
            this.maskAttributesNear(parentEl, settings, rules);
        }
    },

    /** Wraps only the matched slices, leaving the rest of the text readable. */
    wrapRanges(node, text, rules, settings) {
        const parent = node.parentElement;
        if (!parent) return;

        const ranges = [];
        for (const rule of rules) {
            rule.regex.lastIndex = 0;
            let match;
            while ((match = rule.regex.exec(text)) !== null) {
                if (match[0].length === 0) break;
                ranges.push([match.index, match.index + match[0].length]);
                if (!rule.regex.global) break;
            }
        }
        if (ranges.length === 0) return;

        ranges.sort((a, b) => a[0] - b[0]);
        const merged = [];
        for (const [start, end] of ranges) {
            const last = merged[merged.length - 1];
            if (last && start <= last[1]) last[1] = Math.max(last[1], end);
            else merged.push([start, end]);
        }

        // 只有模糊会走到这里（替换词 / 黑框都是直接改文本）
        const className = STYLE_CLASS.blur;
        const fragment = document.createDocumentFragment();
        let cursor = 0;
        for (const [start, end] of merged) {
            if (start > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, start)));
            const wrapper = document.createElement('span');
            wrapper.className = className;
            wrapper.textContent = text.slice(start, end);
            wrappedNodes.set(wrapper, text.slice(start, end));
            fragment.appendChild(wrapper);
            cursor = end;
        }
        if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
        parent.replaceChild(fragment, node);

        // The spans only get a usable closest() once they are in the document.
        if (settings.avatarMode === 'rule') this.maskAvatarsNear(parent);
    },

    /** Blurs avatars inside the same card as a masked name. */
    maskAvatarsNear(element) {
        const container = element?.closest?.(CONTAINER_SELECTOR);
        if (!container) return;
        container.querySelectorAll('img').forEach(img => {
            if (!/\/characters\/|\/thumbnail\?type=avatar|\/avatar-display\//.test(img.getAttribute('src') || '')) return;
            img.classList.add(AVATAR_CLASS);
            maskedImages.add(img);
        });
    },

    /** 同一张卡里 title / alt / aria-label 的真名也一起打码（tooltip 截屏同样会泄露） */
    maskAttributesNear(element, settings, rules) {
        const container = element?.closest?.(CONTAINER_SELECTOR);
        if (!container || attrScanned.has(container)) return;
        attrScanned.add(container);

        const token = settings.token || '***';
        const asBar = settings.style === 'bar';

        for (const el of [container, ...container.querySelectorAll('[title], [alt], [aria-label]')]) {
            for (const attr of ['title', 'alt', 'aria-label']) {
                const value = el.getAttribute(attr);
                if (!value) continue;
                let out = value;
                let hit = false;
                for (const rule of rules) {
                    rule.regex.lastIndex = 0;
                    if (!rule.regex.test(out)) continue;
                    rule.regex.lastIndex = 0;
                    hit = true;
                    out = out.replace(rule.regex, (match) =>
                        asBar ? this.blockFor(match) : (rule.replacement || token));
                }
                if (!hit) continue;
                if (!maskedAttrs.has(el)) maskedAttrs.set(el, new Map());
                const saved = maskedAttrs.get(el);
                if (!saved.has(attr)) saved.set(attr, value);
                el.setAttribute(attr, out);
            }
        }
    },

    maskAllAvatars() {
        document.querySelectorAll('img').forEach(img => {
            if (maskedImages.has(img)) return;
            if (!/\/characters\/|\/thumbnail\?type=avatar|\/avatar-display\//.test(img.getAttribute('src') || '')) return;
            img.classList.add(AVATAR_CLASS);
            maskedImages.add(img);
        });
    },

    restore() {
        for (const [node, text] of originalText) {
            if (node.isConnected) node.nodeValue = text;
        }
        originalText.clear();
        for (const [wrapper, text] of wrappedNodes) {
            if (wrapper.isConnected && wrapper.parentElement) {
                wrapper.replaceWith(document.createTextNode(text));
            }
        }
        wrappedNodes.clear();
        for (const img of maskedImages) img.classList.remove(AVATAR_CLASS);
        maskedImages.clear();
        for (const [el, attrs] of maskedAttrs) {
            if (!el.isConnected) continue;
            for (const [attr, value] of attrs) el.setAttribute(attr, value);
        }
        maskedAttrs.clear();
        attrScanned = new WeakSet();
    },

    renderSeg(field, options, current) {
        return `<div class="stmd-seg" data-field="${field}">` + options.map(([value, label]) =>
            `<button type="button" class="stmd-seg-btn ${value === current ? 'active' : ''}" data-field="${field}" data-value="${value}">${label}</button>`
        ).join('') + '</div>';
    },

    renderRuleRow(rule = { match: '', replace: '' }, index = 0) {
        return `
            <div class="stmd-mask-rule-row" data-index="${index}" style="display: flex; gap: 6px; align-items: center; margin-bottom: 6px;">
                <input class="text_pole stmd-mask-match" placeholder="要打码的内容 / 正则" value="${escapeHtml(rule.match)}" style="flex: 1 1 auto; min-width: 0;">
                <span style="opacity: 0.6;">→</span>
                <input class="text_pole stmd-mask-replace" placeholder="替换为（留空=***）" value="${escapeHtml(rule.replace)}" style="flex: 0 0 38%; min-width: 0;">
                <button class="menu_button menu_button_icon stmd-mask-del" title="删除这条规则" type="button">
                    <i class="fa-solid fa-trash fa-fw"></i>
                </button>
            </div>`;
    },

    renderSettingsHtml() {
        const settings = this.getSettings();
        const rows = settings.rules.map((rule, index) => this.renderRuleRow(rule, index)).join('');
        const styleSeg = this.renderSeg('style', [
            ['replace', '替换 ***'],
            ['bar', '黑框 █'],
            ['blur', '模糊'],
        ], settings.style);
        const avatarSeg = this.renderSeg('avatarMode', [
            ['rule', '跟随规则'],
            ['all', '全局'],
            ['none', '不打码'],
        ], settings.avatarMode);

        return `
            <div class="stmd-mask-settings">
                <div class="sub-setting-description">
                    规则写完后点「应用」才会生效；开关开着时，下次打开会自动沿用上次应用的规则。
                </div>

                <div id="stmd_mask_rules_container">${rows}</div>
                <button id="stmd_mask_add_rule" class="menu_button" type="button" style="width: 100%; margin-bottom: 10px;">
                    <i class="fa-solid fa-plus fa-fw"></i> 添加规则
                </button>

                <div class="form-group">
                    <label>打码方式</label>
                    ${styleSeg}
                </div>

                <div class="form-group">
                    <label>头像处理</label>
                    ${avatarSeg}
                    <div class="sub-setting-description">跟随规则：只有名字被屏蔽的角色头像才模糊。</div>
                </div>

                <div class="stmd-row stmd-actions">
                    <button id="stmd_mask_apply" class="menu_button menu_button_icon" type="button">
                        <i class="fa-solid fa-check"></i><span>应用</span>
                    </button>
                    <button id="stmd_mask_clear" class="menu_button menu_button_icon" type="button">
                        <i class="fa-solid fa-rotate-left"></i><span>还原</span>
                    </button>
                </div>
            </div>`;
    },

    updateRulesFromUI() {
        const rules = [];
        document.querySelectorAll('.stmd-mask-rule-row').forEach(row => {
            const match = row.querySelector('.stmd-mask-match')?.value?.trim() || '';
            const replace = row.querySelector('.stmd-mask-replace')?.value ?? '';
            if (match) rules.push({ match, replace });
        });
        this.getSettings().rules = rules;
        this.save();
    },

    bindSettingsEvents() {
        $(document)
            .off('click.stmdMask')
            .on('click.stmdMask', '#stmd_mask_add_rule', () => {
                const container = document.getElementById('stmd_mask_rules_container');
                if (!container) return;
                const index = container.querySelectorAll('.stmd-mask-rule-row').length;
                container.insertAdjacentHTML('beforeend', this.renderRuleRow({ match: '', replace: '' }, index));
            })
            .on('click.stmdMask', '.stmd-mask-del', (event) => {
                $(event.currentTarget).closest('.stmd-mask-rule-row').remove();
                this.updateRulesFromUI();
                this.restore();
                this.schedule(50, true);
            })
            .on('input.stmdMask', '.stmd-mask-rule-row input', () => {
                this.updateRulesFromUI();
            })
            .on('click.stmdMask', '.stmd-seg-btn', (event) => {
                const button = event.currentTarget;
                const field = button.dataset.field;
                if (field !== 'style' && field !== 'avatarMode') return;
                const styleChanged = field === 'style' && Boolean(this._applied);
                this.getSettings()[field] = button.dataset.value;
                if (this._applied) this._applied[field] = button.dataset.value;
                button.closest('.stmd-seg')?.querySelectorAll('.stmd-seg-btn').forEach(item => {
                    item.classList.toggle('active', item === button);
                });
                this.save();
                this.restore();
                this._rules = null;
                this.schedule(50, true);
                if (styleChanged) {
                    // 换样式必须重渲一次：已显示的正文可能还停在旧样式（如 *** / 模糊 span）
                    this.rerenderNow();
                } else {
                    this.rerenderIfMaskedByHook();
                }
            })
            .on('click.stmdMask', '#stmd_mask_apply', () => {
                this.updateRulesFromUI();
                this._applied = JSON.parse(JSON.stringify(this.getSettings()));
                this._rules = null;
                this.restore();
                this.apply();
                // 正文由钩子在渲染时替换：已有消息要重渲一次才看得到（DOM 方案本来就是即时的）
                this.rerenderIfMaskedByHook();
                const toast = window.toastr || { success() {} };
                toast.success('打码已应用');
            })
            .on('click.stmdMask', '#stmd_mask_clear', () => {
                this._applied = null;
                this._rules = null;
                this.restore();
                this.rerenderIfMaskedByHook();
            });
    },

    /** 「替换词」模式下正文不经 DOM，改动后要重渲当前聊天才会生效 */
    rerenderIfMaskedByHook() {
        if (!this.bodyByHook()) return;
        this.rerenderNow();
    },

    /**
     * 重渲当前聊天（钩子改的是「渲染结果」，不重渲看不到变化 / 也看不到还原）。
     * 用 redisplayChat 而不是 printMessages：后者会强制滚到底部，
     * 打码是「滚到某条消息再点应用」的流程，被甩到底部会很难受。
     * 生成中不敢重渲：酒馆的流式处理器缓存了 .mes_text 节点，换掉会把后续 token 写进废节点。
     */
    rerenderNow() {
        if (typeof script.isGenerating === 'function' && script.isGenerating()) {
            const toast = window.toastr;
            if (toast && typeof toast.info === 'function') {
                toast.info('正在生成回复，等生成结束再应用打码');
            }
            return;
        }
        const chatEl = document.getElementById('chat');
        const top = chatEl ? chatEl.scrollTop : null;
        const restore = () => {
            if (chatEl && top !== null && chatEl.scrollTop !== top) chatEl.scrollTop = top;
        };
        try {
            Promise.resolve(redisplayChat({ startIndex: 0, fade: false }))
                .then(() => {
                    restore();
                    requestAnimationFrame(restore);
                    // 重渲会把 DOM 版的模糊/头像覆盖掉，补一次应用
                    if (this._applied) this.schedule(100, true);
                })
                .catch(() => {});
        } catch (e) { /* ignore */ }
    },
};

