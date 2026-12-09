/**
 * 小美化集 · 角色卡头像优化（前端显示部分）
 *
 * 后端插件 tavern-avatar 已经把派生图生成到 /avatar-display/：
 *   /avatar-display/<名字>.jpg        展示图（长边 ≤768）
 *   /avatar-display/big/<名字>.webp   大图（长边 ≤1024，WebP 无损）
 *
 * 这里只做两件「显示」的事：
 *   1. 页面里直接指向角色卡原图（/characters/<名字>.png，0.4–2.4MB）的 <img>
 *      换成展示图；失败自动回退原图。
 *   2. 酒馆点消息头像弹出的 .zoomed_avatar 大图，改指 big/*.webp，
 *      缺失时逐级回退（展示图 → 原卡）。酒馆自己会把大图 URL 拼错（/characters//avatar-display/…），
 *      所以我们不看它拼出来的地址，直接从图片 src 里认出卡名再改写。
 *
 * 不依赖后端插件也能跑：接口 404 时全部回退原图，行为和没装一样。
 *
 * 1.9.24 起收编为「标准模块」：可在设置里关掉；观察目标从 documentElement 收窄到
 * #chat + 顶层 body，并且 cleanup 时会真正解绑（之前是一个永不撤下的全页观察器，
 * 每次 DOM 变化都会扫整棵树的 <img>，在忙的聊天里是纯浪费）。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const DISPLAY = '/avatar-display/';
const CARD_RE = /\/characters\/([^/?#]+\.png)(?:[?#].*)?$/i;
const SHOWN_RE = /\/avatar-display\/(?:big\/)?([^/?#]+?)\.(?:jpg|jpeg|webp|png)(?:[?#].*)?$/i;

/** 从 /characters/<name>.png 取出文件名（只认这一种形态） */
function cardName(src) {
    if (!src) return '';
    const i = src.indexOf('characters/');
    if (i < 0) return '';
    if (i > 0 && src[i - 1] !== '/') return '';              // 只认 characters/ 或 /characters/
    const rest = src.slice(i + 'characters/'.length).split('?')[0].split('#')[0];
    if (!/\.png$/i.test(rest) || rest.indexOf('/') >= 0) return '';
    return rest;
}

function shownName(src) {
    const m = SHOWN_RE.exec(src || '');
    return m ? m[1] : '';
}

export const AvatarOptModule = {
    name: 'stmd_avatar_opt',
    defaultSettings: Object.freeze({
        enabled: true,   // 默认开：后端没装时所有请求都会回退，行为等同于没开
    }),

    _chatObserver: null,
    _bodyObserver: null,
    _resizeHandler: null,
    _resizeTimer: null,
    _eventHandlers: null,
    _started: false,
    _backendOk: null,   // null=还没试过 / true=后端在 / false=后端不存在（本会话停手）
    _queue: [],         // 待转换的头像：第一次先串行探测，成功后才放开
    _probing: false,
    _failStreak: 0,     // 连续失败数：单张缺图不该判定「后端不存在」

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
        return settings;
    },

    saveSettings() {
        script.saveSettingsDebounced();
    },

    /* ---------- 设置面板（暂不挂到主面板） ----------
       这是自建后端的配套功能：没有 tavern-avatar 的普通用户不该看到这个开关，
       等以后做「后端注入式插件」时再把它挂出来。
       方法先留着，挂上去只需在 script.js 里加一行。 */

    renderSettingsHtml() {
        const s = this.getSettings();
        return `
            <label class="checkbox_label" title="需要后端插件 tavern-avatar；没装时自动回退原图">
                <input type="checkbox" id="stmd_avataropt_enabled" ${s.enabled ? 'checked' : ''}>
                <span>启用头像优化</span>
            </label>
            <div class="stmd-hint">
                聊天里的角色头像改指后端生成的展示图（长边 ≤768），点开的大图用 big/*.webp。
                后端没装时接口 404，会自动回退成原图，不会破图。
            </div>`;
    },

    bindSettingsEvents() {
        if (this._settingsBound) return;
        this._settingsBound = true;
        $(document).off('change.stmdAvatarOpt').on('change.stmdAvatarOpt', '#stmd_avataropt_enabled', (event) => {
            const enabled = $(event.currentTarget).is(':checked');
            this.getSettings().enabled = enabled;
            this.saveSettings();
            if (enabled) this.init();
            else this.cleanup();
        });
    },

    /* ---------- 显示逻辑（保持原行为） ---------- */

    /** 1) 角色卡原图 → 展示图（只入队；后端未确认前一张一张试） */
    convert(img) {
        if (!img || img.tagName !== 'IMG') return;
        if (this._backendOk === false) return;   // 后端不在：一张都不改
        if (img.dataset.stmdAvatar) return;
        if (img.closest('.mes_text') || img.closest('.zoomed_avatar')) return;   // 正文图 / 大图层不动
        if (img.closest('a[download]')) return;                                  // 下载卡片的链接不动
        const src = img.getAttribute('src') || '';
        const name = cardName(src);
        if (!name) return;

        img.dataset.stmdAvatar = 'queued';
        this._queue.push({ img, src, name });
        this._pump();
    },

    /**
     * 后端状态未知时，一次只试一张：成功即确认后端口存在，放开整批；
     * 连续 3 张失败才判定后端不存在。这样既不会一上来发一串 404，
     * 也不会因为某一张派生图缺失就把整个功能停掉。
     */
    _pump() {
        if (this._backendOk === false) { this._queue.length = 0; return; }
        if (this._backendOk === true) {
            while (this._queue.length) this._convertOne(this._queue.shift());
            return;
        }
        if (this._probing || !this._queue.length) return;
        const entry = this._queue.shift();
        this._probing = true;
        this._convertOne(entry, () => {
            this._probing = false;
            if (this._backendOk !== false) this._pump();
        });
    },

    _convertOne({ img, src, name }, done = null) {
        if (!img || !img.isConnected) { done?.(); return; }
        img.dataset.stmdAvatar = 'done';
        img.addEventListener('load', () => {
            if ((img.getAttribute('src') || '').startsWith(DISPLAY)) {
                this._backendOk = true;
                this._failStreak = 0;
            }
            done?.();
        }, { once: true });
        img.addEventListener('error', () => {
            // 先回原图：坏图无论后端在不在都要还原
            img.dataset.stmdAvatar = 'failed';
            img.setAttribute('src', src);
            if (this._backendOk === null) {
                this._failStreak += 1;
                if (this._failStreak >= 3) {
                    this._backendOk = false;
                    this.cleanup();
                    debug('连续 3 张 /avatar-display/ 失败，判定后端未安装，本次会话停用头像优化');
                }
            }
            done?.();
        }, { once: true });
        img.setAttribute('src', DISPLAY + name.replace(/\.png$/i, '.jpg'));
    },

    /** 2) 大图层 → 1024 无损档（缺失逐级回退） */
    fixZoom(img) {
        if (!img || img.tagName !== 'IMG' || img.dataset.stmdZoom) return;
        if (this._backendOk === false) return;   // 后端不在：大图也不动
        if (!img.closest('.zoomed_avatar')) return;
        const src = img.getAttribute('src') || '';
        const name = shownName(src) || cardName(src);
        if (!name) return;

        img.dataset.stmdZoom = 'done';
        img.addEventListener('load', () => {
            if ((img.getAttribute('src') || '').includes(DISPLAY)) this._backendOk = true;
        }, { once: true });
        const base = name.replace(/\.(?:png|jpe?g|webp)$/i, '');
        const chain = [DISPLAY + 'big/' + base + '.webp',
            DISPLAY + base + '.jpg',
            '/characters/' + base + '.png'];
        let i = 0;
        const set = (next) => { img.setAttribute('src', next); img.setAttribute('data-izoomify-url', next); };
        img.addEventListener('error', () => {
            i += 1;
            if (i < chain.length) set(chain[i]);
        });
        set(chain[0]);
    },

    scan(root) {
        if (!root || root.nodeType !== 1) return;
        // 流式正文每段都会重写：这里直接跳过整棵 .mes_text 子树，省掉逐张 img 的检查
        if (root.closest?.('.mes_text')) return;
        if (root.tagName === 'IMG') { this.convert(root); this.fixZoom(root); return; }
        if (!root.querySelectorAll) return;
        const imgs = root.querySelectorAll('img');
        for (const img of imgs) { this.convert(img); this.fixZoom(img); }
        if (root.classList && root.classList.contains('zoomed_avatar')) {
            const inner = root.querySelector('img');
            if (inner) this.fixZoom(inner);
        }
    },

    /** 只扫聊天区：原来扫的是 document.body（整棵树） */
    _scanChat() {
        const chat = document.getElementById('chat');
        if (chat) this.scan(chat);
    },

    /* ---------- 生命周期 ---------- */

    init() {
        if (!this.getSettings().enabled) return false;
        if (this._backendOk === false) return false;   // 本会话已判定后端不存在，别再装观察器
        if (this._started) return true;
        this._started = true;
        this._failStreak = 0;

        const chat = document.getElementById('chat');

        // 聊天区：新消息里带出来的头像
        if (chat) {
            this._chatObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    for (const node of m.addedNodes) this.scan(node);
                }
            });
            this._chatObserver.observe(chat, { childList: true, subtree: true });
        }

        // 顶层 body：只盯「大图层」被插进页面这件事（不递归，成本极低）
        this._bodyObserver = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node.nodeType !== 1) continue;
                    if (node.classList && node.classList.contains('zoomed_avatar')) this.scan(node);
                }
            }
        });
        this._bodyObserver.observe(document.body, { childList: true });

        // 酒馆自己的渲染事件：只扫刚渲染的那一层，不再每条新消息都把整个聊天扫一遍
        if (script.eventSource && script.event_types) {
            const onRendered = (messageId) => {
                const id = Number(messageId);
                if (Number.isFinite(id)) {
                    const mes = document.querySelector(`#chat .mes[mesid="${id}"]`);
                    if (mes) this.scan(mes);
                    return;
                }
                this._scanChat();
            };
            this._eventHandlers = {
                rendered: onRendered,
                types: [script.event_types.MESSAGE_RENDERED, script.event_types.CHARACTER_MESSAGE_RENDERED,
                    script.event_types.USER_MESSAGE_RENDERED].filter(Boolean),
            };
            for (const type of this._eventHandlers.types) script.eventSource.on(type, onRendered);
        }

        // 尺寸变化（iOS 地址栏/键盘）：只重扫聊天区，且合并到 400ms
        this._resizeHandler = () => {
            if (this._resizeTimer) clearTimeout(this._resizeTimer);
            this._resizeTimer = setTimeout(() => { this._resizeTimer = null; this._scanChat(); }, 400);
        };
        window.addEventListener('resize', this._resizeHandler, { passive: true });

        this._scanChat();
        debug('头像优化已启动（只观察 #chat + 顶层 body）');
        return true;
    },

    cleanup() {
        this._started = false;
        this._chatObserver?.disconnect();
        this._bodyObserver?.disconnect();
        this._chatObserver = null;
        this._bodyObserver = null;
        this._queue.length = 0;
        this._probing = false;

        if (this._eventHandlers && script.eventSource) {
            for (const type of this._eventHandlers.types) {
                script.eventSource.removeListener?.(type, this._eventHandlers.rendered);
            }
            this._eventHandlers = null;
        }

        if (this._resizeTimer) { clearTimeout(this._resizeTimer); this._resizeTimer = null; }
        if (this._resizeHandler) {
            window.removeEventListener('resize', this._resizeHandler);
            this._resizeHandler = null;
        }
        debug('头像优化已停止');
    },
};

// 调试出口（控制台可手动重扫）
window.__stmdAvatarOpt = window.__stmdAvatarOpt || {};
window.__stmdAvatarOpt.module = AvatarOptModule;
window.__stmdAvatarOpt.rescan = () => AvatarOptModule._scanChat();
