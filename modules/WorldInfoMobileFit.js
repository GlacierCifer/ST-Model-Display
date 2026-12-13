/**
 * 显示优化 · 世界书移动端防横向溢出（纯前端）
 *
 * 酒馆原生 #world_popup 在窄屏下会按父级宽度定宽，内容比视口宽时整页可以左右划。
 * iOS 玻璃主题里已经有一条修法：窄屏把 #world_popup 固定成 92vw 并 border-box。
 * 这里只做同样的事，不复制主题其它样式；桌面端不生效。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const DEFAULTS = { wiMobileFit: true };
const CLASS = 'stmd-wi-mobile-fit';

function getDisplaySettings() {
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
        debug('[显示优化] 移动端防溢出设置保存失败', error);
    }
}

export const WorldInfoMobileFit = {
    name: 'world_info_mobile_fit',

    _observer: null,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoMobileFit = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().wiMobileFit);
    },

    setEnabled(enabled) {
        getDisplaySettings().wiMobileFit = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        const popup = document.getElementById('world_popup');
        if (this.isEnabled()) {
            if (popup) {
                popup.classList.add(CLASS);
                this._observer?.disconnect();
                this._observer = null;
            } else if (!this._observer) {
                this._observer = new MutationObserver(() => {
                    const found = document.getElementById('world_popup');
                    if (!found) return;
                    this._observer.disconnect();
                    this._observer = null;
                    if (this.isEnabled()) found.classList.add(CLASS);
                });
                this._observer.observe(document.getElementById('WorldInfo') || document.body, { childList: true, subtree: true });
            }
            return;
        }

        this._observer?.disconnect();
        this._observer = null;
        popup?.classList.remove(CLASS);
    },
};
