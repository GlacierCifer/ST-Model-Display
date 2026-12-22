import { t } from '../shared/messages.js';

/**
 * 补丁文案只在前端维护：按后端补丁的稳定 id 取当前语言的 title / why / fix。
 * 缺译文时 t() 会原样返回 key 并在控制台警告一次（界面缺字看得见，不会回退成后端中文）。
 */
export function patchText(item, field) {
    if (!item) return '';
    const key = `betaPatches.${item.id}.${field}`;
    return t(key);
}
