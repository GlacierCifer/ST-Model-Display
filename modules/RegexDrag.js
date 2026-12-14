/**
 * 显示优化 · 正则列表指针拖拽
 *
 * 正则扩展有三个可排序列表：全局 / 角色 / 预设。
 * 各自原生 sortable 的 stop 回调负责“按 DOM 顺序保存 scripts + reload”，
 * 这里保留它，只把拖拽换成共享 PointerSort。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { createPointerSort } from './PointerSort.js';
import { debug } from './util.js';

const DEFAULTS = { regexDrag: true };
const SELECTORS = ['#saved_regex_scripts', '#saved_scoped_scripts', '#saved_preset_scripts'];

function getSettings() {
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
        debug('[显示优化] 正则拖拽设置保存失败', error);
    }
}

export const RegexDrag = {
    name: 'regex_drag',

    _container: null,
    _sorts: new Map(),
    _stops: new Map(),
    _observer: null,
    _timer: null,

    init() {
        this.apply();
        globalThis.__stmdRegexDrag = this;
    },

    isEnabled() {
        return Boolean(getSettings().regexDrag);
    },

    setEnabled(enabled) {
        const settings = getSettings();
        settings.regexDrag = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        this.mount();
    },

    mount() {
        const container = document.getElementById('regex_container');
        if (!container) {
            if (this._observer) return;
            this._observer = new MutationObserver(() => {
                if (!this.isEnabled()) return;
                const found = document.getElementById('regex_container');
                if (!found) return;
                this._observer.disconnect();
                this._observer = null;
                this.mount();
            });
            this._observer.observe(document.getElementById('left-nav-panel') || document.body, { childList: true, subtree: true });
            return;
        }
        if (this._container === container) {
            this.attach();
            return;
        }
        this.unmount();
        this._container = container;
        this._observer = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            clearTimeout(this._timer);
            this._timer = setTimeout(() => this.attach(), 80);
        });
        this._observer.observe(container, { childList: true, subtree: true });
        this.attach();
    },

    attach() {
        const $ = globalThis.jQuery;
        for (const selector of SELECTORS) {
            const list = document.querySelector(selector);
            if (!list) continue;

            let entry = this._sorts.get(list);
            if (!entry) {
                const state = { list, sort: null, stop: null };
                state.sort = createPointerSort({
                    container: list,
                    // 正则行是 div.regex-script-label（带 id），不是 li：
                    // 以前写的 'li[id]' 在 1.19.x 一条都匹配不上，所以拖拽完全没生效
                    itemSelector: '.regex-script-label[id]',
                    handleSelector: '.drag-handle',
                    canStart: () => {
                        this.prepare(list);
                        return true;
                    },
                    onDrop: () => {
                        const stop = this._stops.get(list);
                        try { stop?.call(list); } catch (error) { debug('[显示优化] 保存正则顺序失败', error); }
                    },
                });
                this._sorts.set(list, state);
                entry = state;
            }
            this.prepare(list);
        }
        // 清掉已经不在 DOM 里的列表
        for (const [list, state] of this._sorts) {
            if (!list.isConnected) {
                try { state.sort.destroy(); } catch { /* ignore */ }
                this._sorts.delete(list);
                this._stops.delete(list);
            }
        }
    },

    /** 当前是否正在拖（分组那边要避开拖拽中的 DOM 重建）。 */
    isDragging() {
        for (const state of this._sorts.values()) {
            if (state.sort?.dragging) return true;
        }
        return false;
    },

    prepare(list) {
        const $ = globalThis.jQuery;
        if (!$) return;
        try {
            const instance = $(list).sortable('instance');
            if (instance?.options?.stop) this._stops.set(list, instance.options.stop);
            if (instance) $(list).sortable('disable');
        } catch (error) {
            debug('[显示优化] 接管正则拖拽失败', error);
        }
    },

    unmount({ keepContainer = false } = {}) {
        clearTimeout(this._timer);
        if (!keepContainer && this._observer) {
            try { this._observer.disconnect(); } catch { /* ignore */ }
            this._observer = null;
        }
        for (const [list, state] of this._sorts) {
            try { state.sort.destroy(); } catch { /* ignore */ }
            try { globalThis.jQuery?.(list).sortable('enable'); } catch { /* ignore */ }
        }
        this._sorts.clear();
        this._stops.clear();
        this._container = null;
    },
};
