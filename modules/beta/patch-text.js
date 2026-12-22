import { MESSAGES, t } from '../shared/messages.js';

/**
 * 后端补丁目录（patches/<group>/<id>/meta.json）只给中文；前端按稳定 id 取当前语言的 title / why / fix。
 * 没有翻译时退回后端原文，未知的新补丁不会变成空行。
 */
export function patchText(item, field) {
    if (!item) return '';
    const key = `betaPatches.${item.id}.${field}`;
    if (Object.prototype.hasOwnProperty.call(MESSAGES, key)) return t(key);
    const value = item[field];
    return value == null ? '' : String(value);
}
