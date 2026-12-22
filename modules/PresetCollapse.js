/**
 * 显示优化 · 预设界面折叠（纯前端）
 *
 * AI 回复配置里，采样/上下文/Logit 这些设置块和「提示词」列表挤在同一列。
 * 这里把前三块收进一个默认折叠的「预设设置」里，提示词列表保持展开。
 *
 * 只搬 DOM、不删事件；关掉开关按占位点原样放回。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { presetCollapse: true };
const FOLD_CLASS = 'stmd-preset-fold';
const BODY_CLASS = 'stmd-preset-fold-body';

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
        debug('[显示优化] 预设折叠设置保存失败', error);
    }
}

export const PresetCollapse = {
    name: 'preset_collapse',

    _state: null,

    init() {
        this.apply();
        globalThis.__stmdPresetCollapse = this;
    },

    isEnabled() {
        return Boolean(getDisplaySettings().presetCollapse);
    },

    setEnabled(enabled) {
        const settings = getDisplaySettings();
        settings.presetCollapse = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        this.ensureMounted();
    },

    ensureMounted() {
        if (this._state?.details?.isConnected) return;
        const settings = document.getElementById('openai_settings');
        if (!settings) {
            if (this._waitObserver) return;
            const panel = document.getElementById('left-nav-panel') || document.body;
            this._waitObserver = new MutationObserver(() => {
                const found = document.getElementById('openai_settings');
                if (!found) return;
                this._waitObserver.disconnect();
                this._waitObserver = null;
                if (this.isEnabled()) this.mount(found);
            });
            this._waitObserver.observe(panel, { childList: true, subtree: true });
            return;
        }
        this.mount(settings);
    },

    mount(settings) {
        this.unmount({ keepObserver: true });
        if (!settings?.isConnected) return;

        const blocks = [];
        const add = (el) => {
            if (!(el instanceof HTMLElement)) return;
            if (el.closest(`.${FOLD_CLASS}`)) return;
            if (blocks.some((item) => item === el || item.contains(el) || el.contains(item))) return;
            blocks.push(el);
        };

        add(document.getElementById('range_block_openai'));
        add(settings.querySelector(':scope > div:first-child'));
        settings.querySelectorAll(':scope > div.range-block.m-t-1').forEach(add);

        if (!blocks.length) return;

        const details = document.createElement('details');
        details.className = FOLD_CLASS;
        details.innerHTML = `
            <summary>
                <span class="stmd-preset-fold-title">${t('presetCollapse.title')}</span>
                <small>${t('presetCollapse.subtitle')}</small>
                <span class="stmd-preset-fold-hint">${t('presetCollapse.hint')}</span>
            </summary>
            <div class="${BODY_CLASS}"></div>`;
        const body = details.querySelector(`.${BODY_CLASS}`);

        const records = [];
        for (const block of blocks) {
            const placeholder = document.createComment('stmd-preset-fold');
            block.before(placeholder);
            body.append(block);
            records.push({ block, placeholder });
        }

        // 放在预设面板最前面；原来的提示词列表仍在下面
        settings.prepend(details);
        this._state = { settings, details, records, waitObserver: this._waitObserver };
    },

    unmount({ keepObserver = false } = {}) {
        const state = this._state;
        if (!state) {
            if (!keepObserver && this._waitObserver) {
                try { this._waitObserver.disconnect(); } catch { /* ignore */ }
                this._waitObserver = null;
            }
            this._state = null;
            return;
        }
        this._state = null;

        for (const { block, placeholder } of state.records) {
            try {
                if (placeholder?.parentNode) placeholder.replaceWith(block);
                else state.settings.append(block);
            } catch (error) {
                debug('[显示优化] 恢复预设设置块失败', error);
            }
        }
        state.details.remove();
    },
};
