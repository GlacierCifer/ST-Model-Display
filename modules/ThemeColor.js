import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

/**
 * 壁纸取色（主题色 / 重点色）
 * - 从 #bg1（酒馆挂壁纸的元素）读背景图，画进 canvas 采样，算主色与重点色
 * - 换壁纸自动重算（MutationObserver + 酒馆背景/切聊天事件，无常驻定时器）
 * - 对外接口：
 *     CSS 变量：--stmd-accent / --stmd-accent-rgb / --stmd-accent-soft / --stmd-wall-dominant
 *     JS 对象 ：window.STModelDisplay.theme = { accent, accentRgb, dominant, palette, imageUrl, updatedAt }
 *     事件    ：document 上派发 'stmd:theme-color'（detail 同上）
 * - 外链壁纸会被 CORS 拦住，此时静默降级（不报错、不提供色值）
 */
export const ThemeColorModule = {
    name: 'stmd_theme_color',
    defaultSettings: Object.freeze({
        enabled: true,
        auto: true,
        accent: '',
        dominant: '',
        imageUrl: '',   // 上次取色用的是哪张壁纸：没换壁纸就不重算
        updatedAt: 0,
    }),

    _observers: [],
    _eventUnsubscribers: [],
    _retryTimer: null,
    _bgCheckTimer: null,   // 观察器回调的延迟检查（等 background-image 过渡开始）
    _lastUrl: '',
    _running: false,
    _pollTimer: null,      // 可见时的低频兜底检查（事件漏了也能自愈）
    _onVisible: null,
    _failedUrl: '',        // 最近一次取色失败的壁纸地址（冷却期内不重复重试）
    _failedAt: 0,
    _elementListeners: [], // [元素, 事件名, handler]：unwatch 时一起摘
    _bgLateTimer: null,     // 过渡结束后的二次检查（Safari 过渡中读到的还是旧图）

    init() {
        const settings = this.getSettings();
        if (!settings.enabled) {
            this.restoreFromSettings();
            return;
        }
        // 先把上次算好的色值挂回去，避免刷新瞬间没有色值可用
        this.restoreFromSettings();
        const currentUrl = this.getWallpaperUrl();
        this._lastUrl = currentUrl;
        // 壁纸没变就沿用上次色值（不再解码整张图），只有换过壁纸才重算
        if (!currentUrl) {
            this.setStatus(t('themeColor.noWallpaper'));
        } else if (!settings.imageUrl || settings.imageUrl !== currentUrl) {
            this.extract('init');
        } else {
            this.setStatus(t('themeColor.wallpaperUnchanged'));
        }
        if (settings.auto) {
            this.watch();
        }
        debug('[模块-壁纸取色] 初始化完成。');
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
        return settings;
    },

    saveSettings() {
        script.saveSettingsDebounced();
    },

    /** 上次算出的色值直接还原（页面刷新后立即可用） */
    restoreFromSettings() {
        const settings = this.getSettings();
        if (!settings.accent || !settings.dominant) return;
        this.applyColors({
            accent: settings.accent,
            dominant: settings.dominant,
            palette: [],
            imageUrl: settings.imageUrl || '',
            updatedAt: settings.updatedAt || 0,
            fromCache: true,
        });
    },

    isIOS() {
        const ua = navigator.userAgent || '';
        if (/iPhone|iPad|iPod/i.test(ua)) return true;
        return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    },

    /** 当前壁纸地址（从 #bg1 的 computed style 里取，走浏览器解析后的绝对地址） */
    getWallpaperUrl() {
        const el = document.querySelector('#bg1') || document.querySelector('#bg_custom') || document.querySelector('.bg');
        if (!el) return '';
        const bg = getComputedStyle(el).backgroundImage || '';
        // 主题常给 #bg1 配 background-image 过渡：过渡期间浏览器返回的是
        // cross-fade(url(旧图) 40%, url(新图))，目标壁纸是「最后一个 url」。
        // 以前只取第一个 url，于是换壁纸时永远读到旧图、永远判定「壁纸未变」。
        const urls = [...String(bg).matchAll(/url\(["']?(.+?)["']?\)/g)].map(m => m[1].trim());
        const url = urls.length ? urls[urls.length - 1] : '';
        if (!url || url === 'none' || url.startsWith('linear-gradient')) return '';
        return url;
    },

    checkWallpaper(reason) {
        const settings = this.getSettings();
        if (!settings.enabled || !settings.auto) return;
        const url = this.getWallpaperUrl();
        if (!url) return;
        // 以「上次成功取色时的壁纸」为准：失败时 imageUrl 不变，下一次检查还会再试
        if (url === settings.imageUrl && settings.accent && settings.dominant) {
            this._lastUrl = url;
            return;
        }
        if (this._running) return;
        // 取色失败（外链 CORS / 图片加载失败 / 取不到色）后 60 秒内不再拿同一张图反复重试
        if (this._failedUrl === url && Date.now() - this._failedAt < 60000) return;
        this._lastUrl = url;
        void this.extract(reason);
    },

    watch() {
        this.unwatch();
        this._lastUrl = this.getWallpaperUrl();

        // 壁纸可能挂在 #bg1 / #bg_custom / .bg 上：三个都观察，只盯 style/class。
        if (window.MutationObserver) {
            for (const selector of ['#bg1', '#bg_custom', '.bg']) {
                const el = document.querySelector(selector);
                if (!el) continue;
                const observer = new MutationObserver(() => {
                    // 有 background-image 过渡时，MutationObserver 的微任务回调里读到的还是旧图；
                    // 等约一帧、过渡开始后再读，才能拿到 cross-fade 里的目标壁纸。
                    clearTimeout(this._bgCheckTimer);
                    this._bgCheckTimer = setTimeout(() => this.checkWallpaper('bg-changed'), 80);
                    // iOS Safari 在过渡期间 getComputedStyle 可能一直返回旧图 → 80ms 那次会
                    // 直接 return，然后就没有后续触发了。等过渡结束再查一次（配合下面的 transitionend）。
                    clearTimeout(this._bgLateTimer);
                    this._bgLateTimer = setTimeout(() => this.checkWallpaper('bg-late'), 800);
                });
                observer.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
                this._observers.push(observer);
                // 过渡自然结束的精确信号（主题的 --animation-duration-3x 变了也能兜住）
                const onTransitionEnd = (event) => {
                    if (event && event.propertyName && !String(event.propertyName).includes('background')) return;
                    this.checkWallpaper('transitionend');
                };
                el.addEventListener('transitionend', onTransitionEnd);
                this._elementListeners.push([el, 'transitionend', onTransitionEnd]);
            }
        }

        // 换壁纸/切聊天的事件源（酒馆自己发的）。
        // 1.17.224：加了 settings_updated —— /bg 走的是 setBackground → saveSettingsDebounced →
        // 保存成功后会 emit settings_updated。之前只盯 DOM 属性和 force_set_background，
        // 线上出现过换了壁纸（settings 已存成金色.jpg）颜色还停在旧图那次，没再触发取色。
        const eventSource = script?.eventSource;
        const eventTypes = script?.event_types || {};
        if (eventSource) {
            const events = [
                eventTypes.FORCE_SET_BACKGROUND || 'force_set_background',
                eventTypes.CHAT_CHANGED || 'chat_id_changed',
                eventTypes.SETTINGS_UPDATED || 'settings_updated',
            ].filter(Boolean);
            for (const eventName of new Set(events)) {
                const handler = () => {
                    this.checkWallpaper('event');
                    // 事件发出时背景元素可能还没更新完，补一次延迟检查（一次性，不是轮询）
                    clearTimeout(this._retryTimer);
                    this._retryTimer = setTimeout(() => this.checkWallpaper('event-delayed'), 400);
                };
                eventSource.on(eventName, handler);
                this._eventUnsubscribers.push(() => {
                    if (typeof eventSource.off === 'function') {
                        eventSource.off(eventName, handler);
                    } else if (typeof eventSource.removeListener === 'function') {
                        eventSource.removeListener(eventName, handler);
                    }
                });
            }
        }

        // 切回前台再对一次（锁屏 / 切后台期间的事件可能丢）
        this._onVisible = () => {
            if (document.visibilityState !== 'hidden') this.checkWallpaper('visible');
        };
        document.addEventListener('visibilitychange', this._onVisible);

        // 兜底：可见时每 15 秒轻量对一次（只读一次 #bg1 的 computed background-image，不发请求）。
        // 1.17.222 之前为性能去掉了 4 秒轮询；但事件漏一次颜色就会永远停在旧图（1.17.223 实测），
        // 15 秒一次的成本可以忽略。
        this._pollTimer = setInterval(() => {
            if (document.visibilityState !== 'hidden') this.checkWallpaper('poll');
        }, 15000);
    },

    unwatch() {
        for (const observer of this._observers) observer.disconnect();
        this._observers = [];
        for (const unsubscribe of this._eventUnsubscribers) unsubscribe();
        this._eventUnsubscribers = [];
        for (const [el, name, handler] of this._elementListeners) el.removeEventListener(name, handler);
        this._elementListeners = [];
        if (this._retryTimer) clearTimeout(this._retryTimer);
        this._retryTimer = null;
        if (this._bgCheckTimer) {
            clearTimeout(this._bgCheckTimer);
            this._bgCheckTimer = null;
        }
        if (this._bgLateTimer) {
            clearTimeout(this._bgLateTimer);
            this._bgLateTimer = null;
        }
        if (this._onVisible) document.removeEventListener('visibilitychange', this._onVisible);
        this._onVisible = null;
        if (this._pollTimer) clearInterval(this._pollTimer);
        this._pollTimer = null;
    },

    async extract(reason = 'manual', { force = false } = {}) {
        const settings = this.getSettings();
        if (!settings.enabled || this._running) return null;

        const url = this.getWallpaperUrl();
        if (!url) {
            this.setStatus(t('themeColor.noWallpaper'));
            return null;
        }

        // 同一张壁纸 + 已有色值：直接用缓存，不重新解码整张图（手动「立即提取」可强制）
        if (!force && settings.imageUrl === url && settings.accent && settings.dominant) {
            this._lastUrl = url;
            this.restoreFromSettings();
            this.setStatus(t('themeColor.wallpaperUnchanged'));
            return null;
        }

        this._running = true;
        this.setStatus(t('themeColor.sampling'));
        try {
            const img = await this.loadImage(url);
            const pixels = this.sampleImage(img);
            const result = this.analyze(pixels);
            if (!result) {
                this.setStatus(t('themeColor.noClearColors'));
                this._failedUrl = url;
                this._failedAt = Date.now();
                return null;
            }
            this._lastUrl = url;
            this._failedUrl = '';
            this._failedAt = 0;
            settings.accent = result.accent;
            settings.dominant = result.dominant;
            settings.imageUrl = url;   // 记住「这个色是从哪张壁纸取的」
            settings.updatedAt = Date.now();
            this.saveSettings();

            const payload = { ...result, imageUrl: url, updatedAt: settings.updatedAt, reason };
            this.applyColors(payload);
            this.setStatus(reason === 'manual' ? t('themeColor.sampledManual') : t('themeColor.sampledAuto'));
            debug('[模块-壁纸取色] 完成:', payload.accent, payload.dominant);
            return payload;
        } catch (error) {
            this._failedUrl = url;
            this._failedAt = Date.now();
            // 跨域壁纸读不到像素是正常情况，不打断使用
            const cors = String(error?.name || '').includes('Security') || String(error?.message || '').includes('tainted');
            this.setStatus(cors ? t('themeColor.corsBlocked') : t('themeColor.sampleFailed', { error: error?.message || error }));
            console.warn('[模块-壁纸取色] 失败:', error);
            return null;
        } finally {
            this._running = false;
        }
    },

    loadImage(url) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            // 同源壁纸不需要也不该设 crossOrigin：iOS Safari 上带 crossOrigin 的图片命中
            // 浏览器缓存的 304 响应时，canvas 可能被标成 tainted，getImageData 直接抛
            // SecurityError（表现就是换了壁纸后一直沿用旧色，见 1.17.223 线上）。
            // 只有跨域壁纸才需要它来拿 CORS 许可。
            try {
                if (new URL(url, location.href).origin !== location.origin) img.crossOrigin = 'anonymous';
            } catch {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(t('themeColor.imageLoadFailed')));
            img.src = url;
        });
    },

    /** 缩到小图再采样，2400 像素足够算出稳定的主色 */
    sampleImage(img, size = 48) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        return ctx.getImageData(0, 0, size, size).data;
    },

    rgbToHsl(r, g, b) {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const l = (max + min) / 2;
        if (max === min) return { h: 0, s: 0, l };
        const d = max - min;
        const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        let h;
        switch (max) {
            case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        default: h = (r - g) / d + 4;
        }
        return { h: h * 60, s, l };
    },

    hslToHex(h, s, l) {
        const f = (n) => {
            const k = (n + h / 30) % 12;
            const a = s * Math.min(l, 1 - l);
            return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
        };
        return '#' + [f(0), f(8), f(4)].map((v) => v.toString(16).padStart(2, '0')).join('');
    },

    hexToRgb(hex) {
        const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
        if (!m) return { r: 127, g: 179, b: 163 };
        const n = parseInt(m[1], 16);
        return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    },

    /**
     * 重点色 = 饱和度/明度都合适、且占比足够的色相；主色 = 出现最多的颜色。
     * 黑白/中性壁纸不伪造饱和度（否则灰会被染成粉），没有彩色时重点色回落到主色。
     */
    analyze(data) {
        const colors = [];
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3];
            if (a < 128) continue;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const hsl = this.rgbToHsl(r, g, b);
            colors.push({ r, g, b, ...hsl });
        }
        if (!colors.length) return null;

        // 主色：粗量化后按出现次数取
        const buckets = new Map();
        for (const c of colors) {
            if (c.l < 0.06 || c.l > 0.96) continue; // 纯黑纯白不要
            const key = `${c.r >> 4}-${c.g >> 4}-${c.b >> 4}`;
            const cur = buckets.get(key) || { n: 0, r: 0, g: 0, b: 0 };
            cur.n++; cur.r += c.r; cur.g += c.g; cur.b += c.b;
            buckets.set(key, cur);
        }
        let dominant = null;
        let best = 0;
        for (const v of buckets.values()) {
            if (v.n > best) { best = v.n; dominant = v; }
        }
        // 主色：中性色（r≈g≈b）不能伪造饱和度 —— hsl 对中性色给的是 hue=0(红) + s=0，
        // 一旦 Math.max(s, 0.12) 就会把灰色染成粉色。只有本来就有色彩倾向时才抬饱和度。
        const dominantHex = dominant
            ? this.hslToHex(...(() => {
                  const h = this.rgbToHsl(dominant.r / dominant.n, dominant.g / dominant.n, dominant.b / dominant.n);
                  const saturation = h.s < 0.05 ? h.s : Math.max(h.s, 0.12);
                  return [h.h, saturation, Math.min(Math.max(h.l, 0.18), 0.72)];
              })())
            : '#7fb3a3';

        // 重点色：按 30° 色相分桶，权重看饱和度与"不太黑不太白"
        const hueBuckets = new Map();
        for (const c of colors) {
            if (c.s < 0.16) continue;
            if (c.l < 0.12 || c.l > 0.88) continue;
            const bucket = Math.floor(c.h / 30) % 12;
            const w = c.s * (1 - Math.abs(c.l - 0.5) * 1.2);
            const cur = hueBuckets.get(bucket) || { w: 0, r: 0, g: 0, b: 0, sw: 0 };
            cur.w += 1; cur.r += c.r * w; cur.g += c.g * w; cur.b += c.b * w; cur.sw += w;
            hueBuckets.set(bucket, cur);
        }
        let accentHex = dominantHex;
        let accentBucket = null;
        let accentWeight = 0;
        for (const [k, v] of hueBuckets) {
            if (v.w > accentWeight) { accentWeight = v.w; accentBucket = { k, v }; }
        }
        // 噪声门槛：黑白照片经 JPEG 压缩后，个别像素的色度噪声可能“饱和度够高”，
        // 但占比极低；低于 2% 的色相不能拿来当重点色，否则黑白壁纸会随机出粉/绿。
        const minBucketPixels = Math.max(3, Math.floor(colors.length * 0.02));
        if (accentBucket && accentBucket.v.sw > 0 && accentBucket.v.w >= minBucketPixels) {
            const v = accentBucket.v;
            let hsl = this.rgbToHsl(v.r / v.sw, v.g / v.sw, v.b / v.sw);
            // 归一化到"能当强调色"的区间：别太灰、别太黑太白
            accentHex = this.hslToHex(hsl.h, Math.min(Math.max(hsl.s, 0.32), 0.85), Math.min(Math.max(hsl.l, 0.42), 0.72));
        }

        // 简易调色板（按色相分桶取代表色）
        const palette = [];
        for (const [k, v] of [...hueBuckets.entries()].sort((a, b) => b[1].w - a[1].w).slice(0, 5)) {
            if (!v.sw) continue;
            const hsl = this.rgbToHsl(v.r / v.sw, v.g / v.sw, v.b / v.sw);
            const paletteSaturation = hsl.s < 0.05 ? hsl.s : Math.max(hsl.s, 0.25);
            palette.push({ hex: this.hslToHex(hsl.h, Math.min(paletteSaturation, 0.8), Math.min(Math.max(hsl.l, 0.35), 0.75)), weight: v.w });
        }

        return { accent: accentHex, dominant: dominantHex, palette };
    },

    applyColors(payload) {
        const root = document.documentElement;
        const accentRgb = this.hexToRgb(payload.accent);
        root.style.setProperty('--stmd-accent', payload.accent);
        root.style.setProperty('--stmd-accent-rgb', `${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}`);
        root.style.setProperty('--stmd-accent-soft', `rgba(${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}, 0.18)`);
        if (payload.dominant) root.style.setProperty('--stmd-wall-dominant', payload.dominant);

        window.STModelDisplay = window.STModelDisplay || {};
        window.STModelDisplay.theme = {
            accent: payload.accent,
            accentRgb: `${accentRgb.r}, ${accentRgb.g}, ${accentRgb.b}`,
            dominant: payload.dominant,
            palette: payload.palette || [],
            imageUrl: payload.imageUrl || '',
            updatedAt: payload.updatedAt || Date.now(),
        };
        document.dispatchEvent(new CustomEvent('stmd:theme-color', { detail: window.STModelDisplay.theme }));

        this.refreshUi();
    },

    /** 给别的功能用：拿到当前强调色的 rgb 数组 */
    getAccentRgb() {
        return this.hexToRgb(this.getSettings().accent || '#7fb3a3');
    },

    setStatus(text) {
        const el = document.getElementById('stmd_tc_status');
        if (el) el.textContent = text;
    },

    refreshUi() {
        const settings = this.getSettings();
        const accent = settings.accent || '';
        const dominant = settings.dominant || '';
        const sa = document.getElementById('stmd_tc_swatch_accent');
        const sd = document.getElementById('stmd_tc_swatch_dominant');
        const ha = document.getElementById('stmd_tc_hex_accent');
        const hd = document.getElementById('stmd_tc_hex_dominant');
        if (sa) sa.style.background = accent || 'transparent';
        if (sd) sd.style.background = dominant || 'transparent';
        if (ha) ha.textContent = accent || '—';
        if (hd) hd.textContent = dominant || '—';
        const en = document.getElementById('misc_theme_color_toggle');
        if (en) en.checked = settings.enabled !== false;
        const au = document.getElementById('stmd_tc_auto');
        if (au) au.checked = settings.auto !== false;
        if (accent) this.setStatus(t('themeColor.sampledCached'));
    },

    renderSettingsHtml() {
        const settings = this.getSettings();
        return `
            <div class="stmd-tc">
                <label class="checkbox_label" title="${t('themeColor.autoTitle')}">
                    <input type="checkbox" id="stmd_tc_auto" ${settings.auto !== false ? 'checked' : ''}>
                    <span>${t('themeColor.autoLabel')}</span>
                </label>

                <div class="stmd-row">
                    <button id="stmd_tc_pick" class="menu_button menu_button_icon">
                        <i class="fa-solid fa-eye-dropper"></i><span>${t('themeColor.extractNow')}</span>
                    </button>
                    <span id="stmd_tc_status" class="stmd-hint">${t('themeColor.notExtracted')}</span>
                </div>

                <div class="stmd-swatches">
                    <div class="stmd-swatch">
                        <i id="stmd_tc_swatch_accent"></i>
                        <div><b>${t('themeColor.accentColor')}</b><code id="stmd_tc_hex_accent">—</code></div>
                    </div>
                    <div class="stmd-swatch">
                        <i id="stmd_tc_swatch_dominant"></i>
                        <div><b>${t('themeColor.dominantColor')}</b><code id="stmd_tc_hex_dominant">—</code></div>
                    </div>
                </div>

                <div class="stmd-hint">
                    ${t('themeColor.apiHintCss')}
                    ${t('themeColor.apiHintJs')}
                    ${t('themeColor.apiHintEvent')}
                </div>
            </div>
        `;
    },

    bindSettingsEvents() {

        if (this._settingsBound) return;

        this._settingsBound = true;
    $(document).on('change.miscBeautify', '#misc_theme_color_toggle', (event) => {
        const settings = this.getSettings();
        settings.enabled = $(event.currentTarget).is(':checked');
        this.saveSettings();
            if (settings.enabled) {
                this.extract('manual');
                if (settings.auto) this.watch();
            } else {
                this.unwatch();
            }
        });

        $(document).on('change.miscBeautify', '#stmd_tc_auto', (event) => {
            const settings = this.getSettings();
            settings.auto = $(event.currentTarget).is(':checked');
            this.saveSettings();
            if (settings.auto && settings.enabled) this.watch();
            else this.unwatch();
        });

        $(document).on('click.miscBeautify', '#stmd_tc_pick', async () => {
            await this.extract('manual', { force: true });
        });

        this.refreshUi();
    },
};
