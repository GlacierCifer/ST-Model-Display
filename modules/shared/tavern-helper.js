/**
 * 酒馆助手（JS-Slash-Runner）是否还开着，以及同开时的冲突确认。
 *
 * 这些从酒馆助手迁来的功能默认关闭。用户想在酒馆助手仍启用时开启时，弹一次确认，
 * 说明会重复接管 / 可能互相覆盖；先停用酒馆助手就不会再弹。
 */

import { extension_settings } from '../../../../../extensions.js';

const EXTENSION_ID = 'third-party/JS-Slash-Runner';

/** 只看运行时是否真的还加载着酒馆助手，不看它的设置值。 */
export function isTavernHelperEnabled() {
    try {
        const disabled = extension_settings?.disabledExtensions;
        if (Array.isArray(disabled) && disabled.includes(EXTENSION_ID)) return false;
        if (globalThis.TavernHelper) return true;
        return Boolean(document.querySelector(
            'link[href*="JS-Slash-Runner"], script[src*="JS-Slash-Runner"]',
        ));
    } catch {
        return false;
    }
}

/**
 * 用户要把某个迁来的功能从关打开时调用。
 * 返回 true = 可以开（酒馆助手没开，或用户确认要同开）；false = 取消。
 */
export function confirmTavernHelperConflict(featureTitle = '这个功能') {
    if (!isTavernHelperEnabled()) return true;
    const message = `酒馆助手还处于启用状态，它自带同类能力。\n\n`
        + `现在再开「${featureTitle}」会和酒馆助手冲突：可能重复保存、重复触发，或两套代码互相覆盖。\n\n`
        + `建议先在扩展里停用酒馆助手。\n\n仍要现在开启「${featureTitle}」吗？`;
    try {
        return globalThis.confirm(message);
    } catch {
        return false;
    }
}
