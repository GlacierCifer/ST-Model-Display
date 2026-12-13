/**
 * 显示优化 · 世界书移动端防横向溢出（纯前端）
 *
 * 酒馆原生的「Active World(s)」是一个 Select2 多选，世界书一多，chips 会按 no-wrap
 * 横着排；#world_popup 和整个 #WorldInfo 抽屉都可能被撑出屏幕。
 *
 * 这里只做窄屏样式，不改世界书数据：
 *   - #WorldInfo / #world_popup 固定不超过视口；
 *   - Select2 多选容器允许换行，chip 长名字可以在内部折行；
 *   - 我们自己 wiQuickPick 的 chips 也从横向滚动改为换行。
 * 桌面端完全不生效；关掉开关立即移除。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';

const DEFAULTS = { wiMobileFit: true };
const CLASS = 'stmd-wi-mobile-fit';
const STYLE_ID = 'stmd-wi-mobile-fit-style';

const STYLE_TEXT = `
@media (max-width: 600px) {
    #WorldInfo.${CLASS} {
        max-width: calc(100vw - 4px) !important;
        max-width: calc(100dvw - 4px) !important;
        box-sizing: border-box !important;
        overflow-x: hidden !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector,
    #WorldInfo.${CLASS} #WIMultiSelector .range-block-range,
    #WorldInfo.${CLASS} #WIMultiSelector .select2-container {
        min-width: 0 !important;
        max-width: 100% !important;
        width: 100% !important;
        box-sizing: border-box !important;
    }

    /* 多选块在 flex 行里会被压成 0 宽，chips 跟着只剩十几像素；强制它单独占一行 */
    #WorldInfo.${CLASS} #WIMultiSelector .range-block-range {
        flex: 1 1 100% !important;
        align-self: stretch !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .select2-selection--multiple {
        overflow-x: hidden !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .select2-selection--multiple .select2-selection__rendered {
        display: flex !important;
        flex-wrap: wrap !important;
        white-space: normal !important;
        max-width: 100% !important;
        box-sizing: border-box !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .select2-selection__choice {
        max-width: 100% !important;
        min-width: 0 !important;
        white-space: normal !important;
        overflow-wrap: anywhere !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .select2-selection__choice__display {
        white-space: normal !important;
        overflow-wrap: anywhere !important;
    }

    /* 柏宝箱的「全局世界书」选择器（不在 ST 原生 DOM 里）也要吃同一套窄屏约束 */
    #WorldInfo.${CLASS} #wi-holder {
        max-width: 100% !important;
        box-sizing: border-box !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .bai-bai-wi-global-selector-display {
        width: 100% !important;
        max-width: 100% !important;
        min-width: 0 !important;
        box-sizing: border-box !important;
        overflow-x: hidden !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .bai-bai-wi-global-selector-chip {
        max-width: 100% !important;
        min-width: 0 !important;
    }

    #WorldInfo.${CLASS} #WIMultiSelector .bai-bai-wi-global-selector-chip-label {
        white-space: normal !important;
        overflow: visible !important;
        text-overflow: clip !important;
        overflow-wrap: anywhere !important;
    }

    .bai-bai-wi-global-selector-dropdown {
        left: 8px !important;
        right: 8px !important;
        width: auto !important;
        max-width: calc(100vw - 16px) !important;
        box-sizing: border-box !important;
    }

    .bai-bai-wi-global-selector-dropdown .bai-bai-wi-global-selector-option {
        white-space: normal !important;
        overflow-wrap: anywhere !important;
    }

    #WorldInfo.${CLASS} .stmd-wi-chips {
        flex-wrap: wrap !important;
        overflow-x: visible !important;
    }

    #WorldInfo.${CLASS} .stmd-wi-chip {
        max-width: 100% !important;
        flex: 0 1 auto !important;
    }

    #world_popup.${CLASS} {
        max-width: calc(100vw - 4px) !important;
        max-width: calc(100dvw - 4px) !important;
        box-sizing: border-box !important;
        overflow-x: hidden !important;
    }
}
`;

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
        const panel = document.getElementById('WorldInfo');
        const popup = document.getElementById('world_popup');
        if (this.isEnabled()) {
            this.ensureStyle();
            panel?.classList.add(CLASS);
            if (popup) {
                popup.classList.add(CLASS);
                this._observer?.disconnect();
                this._observer = null;
            } else if (!this._observer) {
                // 弹窗是后插入的：先给整个面板加，等弹窗出现再补
                this._observer = new MutationObserver(() => {
                    const found = document.getElementById('world_popup');
                    if (!found) return;
                    this._observer.disconnect();
                    this._observer = null;
                    if (this.isEnabled()) found.classList.add(CLASS);
                });
                this._observer.observe(panel || document.body, { childList: true, subtree: true });
            }
            return;
        }

        this._observer?.disconnect();
        this._observer = null;
        panel?.classList.remove(CLASS);
        popup?.classList.remove(CLASS);
    },

    ensureStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = STYLE_TEXT;
        (document.head || document.documentElement).appendChild(style);
    },
};
