/**
 * 显示优化 · 预设提示词指针拖拽
 *
 * 酒馆提示词列表原本是 jQuery UI sortable：移动端长按 750ms、拖整行重型 DOM。
 * 这里保留酒馆自己的 update 回调（它负责写 prompt_order 和 saveServiceSettings），
 * 只把“怎么拖”换成共享 PointerSort；松手后：
 *   1. 调酒馆 update 保存顺序；
 *   2. 调 PresetGroups.assignDroppedItem 按落点前面的组头更新归属；
 *   3. 让 PresetGroups 重新装饰组头/成员高亮。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { createPointerSort } from './PointerSort.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { presetDrag: true };
const LIST_ID = 'completion_prompt_manager_list';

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
        debug('[显示优化] 预设拖拽设置保存失败', error);
    }
}

export const PresetDrag = {
    name: 'preset_drag',

    _container: null,
    _list: null,
    _sort: null,
    _update: null,
    _observer: null,
    _listObserver: null,
    _timer: null,
    _suppressUntil: 0,

    init() {
        this.apply();
        globalThis.__stmdPresetDrag = this;
    },

    isEnabled() {
        return Boolean(getSettings().presetDrag);
    },

    setEnabled(enabled) {
        const settings = getSettings();
        settings.presetDrag = Boolean(enabled);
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
        const container = document.getElementById('completion_prompt_manager');
        if (!container) {
            if (this._observer) return;
            this._observer = new MutationObserver(() => {
                if (!this.isEnabled()) return;
                const found = document.getElementById('completion_prompt_manager');
                if (!found) return;
                this._observer.disconnect();
                this._observer = null;
                this.mount();
            });
            this._observer.observe(document.getElementById('left-nav-panel') || document.body, { childList: true, subtree: true });
            return;
        }
        if (this._container === container && this._sort) {
            this.attach();
            return;
        }
        this.unmount();
        this._container = container;

        this._containerObserver?.disconnect();
        this._containerObserver = new MutationObserver(() => {
            if (!this.isEnabled()) return;
            clearTimeout(this._timer);
            this._timer = setTimeout(() => this.attach(), 60);
        });
        this._containerObserver.observe(container, { childList: true });
        this.attach();
    },

    attach() {
        const list = document.getElementById(LIST_ID);
        if (!list) return;
        const changed = this._list !== list;
        if (changed) {
            this._sort?.destroy();
            this._sort = null;
            this._list = list;
            this._listObserver?.disconnect();
            this._listObserver = new MutationObserver(() => {
                if (!this.isEnabled()) return;
                if (Date.now() < this._suppressUntil) return;
                clearTimeout(this._timer);
                this._timer = setTimeout(() => this.attach(), 60);
            });
            this._listObserver.observe(list, { childList: true });
        }
        this._suppressUntil = Date.now() + 120;

        // 抓酒馆的 update 回调（闭包里是 promptManager / activeCharacter），然后把原生 sortable 停掉
        const $ = globalThis.jQuery;
        if ($) {
            try {
                const instance = $(list).sortable('instance');
                if (instance?.options?.update) this._update = instance.options.update;
                if (instance) $(list).sortable('disable');
            } catch (error) {
                debug('[显示优化] 接管预设拖拽失败', error);
            }
        }

        this.ensureHandles(list);
        if (!this._sort) {
            this._sort = createPointerSort({
                container: list,
                itemSelector: 'li.completion_prompt_manager_prompt',
                handleSelector: '.stmd-pm-drag-handle',
                canStart: () => {
                    // 每次开始前再确认一次原生 sortable 是停用状态
                    try {
                        const $now = globalThis.jQuery;
                        const instance = $now?.(list).sortable('instance');
                        if (instance?.options?.update) this._update = instance.options.update;
                        if (instance) $now(list).sortable('disable');
                    } catch { /* ignore */ }
                    return true;
                },
                onDrop: (item) => this.drop(item),
            });
        }
    },

    ensureHandles(list = this._list) {
        if (!list) return;
        for (const row of list.querySelectorAll(':scope > li.completion_prompt_manager_prompt')) {
            const name = row.querySelector('.completion_prompt_manager_prompt_name');
            if (!name || name.querySelector(':scope > .stmd-pm-drag-handle')) continue;
            const handle = document.createElement('span');
            handle.className = 'stmd-pm-drag-handle';
            handle.textContent = '⠿';
            handle.title = t('presetDrag.handle');
            handle.setAttribute('role', 'button');
            handle.setAttribute('aria-label', t('presetDrag.handle'));
            name.prepend(handle);
        }
    },

    drop(item) {
        const list = this._list;
        if (!list || !item) return;
        try {
            if (typeof this._update === 'function') {
                this._update.call(list, null, { item });
            }
        } catch (error) {
            debug('[显示优化] 保存预设拖拽顺序失败', error);
        }
        try {
            globalThis.__stmdPresetGroups?.assignDroppedItem?.(item);
            globalThis.__stmdPresetGroups?.decorate?.();
        } catch (error) {
            debug('[显示优化] 更新预设分组失败', error);
        }
    },

    unmount({ keepContainer = false } = {}) {
        clearTimeout(this._timer);
        this._containerObserver?.disconnect();
        this._containerObserver = null;
        if (!keepContainer && this._observer) {
            try { this._observer.disconnect(); } catch { /* ignore */ }
            this._observer = null;
        }
        this._sort?.destroy();
        this._sort = null;
        this._listObserver?.disconnect();
        this._listObserver = null;
        document.querySelectorAll('.stmd-pm-drag-handle').forEach((handle) => handle.remove());
        if (this._list && globalThis.jQuery) {
            try { globalThis.jQuery(this._list).sortable('enable'); } catch { /* ignore */ }
        }
        this._list = null;
        this._container = null;
        this._update = null;
    },
};


