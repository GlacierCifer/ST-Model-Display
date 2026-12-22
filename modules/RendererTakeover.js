/**
 * 渲染器接管 / 恢复
 *
 * 设计原则（为什么这么做）：
 * 1) **只碰「渲染开关」这一个字段**，不动酒馆助手的脚本、变量、API、宏——它其余能力照常。
 * 2) 优先走对方自己的 UI 开关（点它的 toggle），因为它的设置是 store 驱动的：
 *    直接改 extension_settings 会被它的 store 在下一次保存时覆盖回去。
 *    UI 不可用（面板没挂载/版本变了）才退化成写设置，并标记「需要刷新页面生效」。
 * 3) 接管时**记下原值**（`prev`），恢复时只还原我们真正关掉过的、且原本是开着的那些。
 *    这样用户手动关掉的东西不会被我们顺手打开。
 */

import { extension_settings } from '../../../../extensions.js';
import { saveSettingsDebounced } from '../../../../../script.js';
import { t as tr, MESSAGES } from './shared/messages.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const getPath = (obj, path) => path.reduce((o, k) => (o && k in o ? o[k] : undefined), obj);
const setPath = (obj, path, value) => {
    let o = obj;
    for (let i = 0; i < path.length - 1; i++) {
        if (typeof o[path[i]] !== 'object' || o[path[i]] === null) o[path[i]] = {};
        o = o[path[i]];
    }
    o[path[path.length - 1]] = value;
};

/**
 * 已知的「前端卡渲染器」。新增一个就加一条。
 * - settingsPath：它在 extension_settings 里的开关字段
 * - toggleSelector：它页面上的开关控件（有就优先点它）
 */
export const RENDERER_TARGETS = [
    {
        id: 'jsr',
        nameKey: 'rendererTakeover.target.jsr',
        get name() { return tr('rendererTakeover.target.jsr'); },
        settingsPath: ['tavern_helper', 'render', 'enabled'],
        toggleSelector: '#TH-render-enabled',
        domSelector: '.TH-render iframe',
    },
    {
        id: 'lwb',
        nameKey: 'rendererTakeover.target.lwb',
        get name() { return tr('rendererTakeover.target.lwb'); },
        settingsPath: ['LittleWhiteBox', 'renderEnabled'],
        // 小白X 的「代码块渲染」开关：点它自己的 change 会清掉已渲染的网页（直接改设置不会马上清）。
        toggleSelector: '#xiaobaix_render_enabled',
        domSelector: 'iframe.xiaobaix-iframe, .xiaobaix-iframe-wrapper',
        // 小白X 的判断是 renderEnabled !== false：这个键没保存时默认就是「开」。
        // 旧设置里没有这个键时，不能按 === true 当成关闭，否则重启后不会把它算进待接管名单。
        isActive: () => {
            const box = extension_settings?.LittleWhiteBox;
            if (!box || typeof box !== 'object') return false;
            if (box.enabled === false) return false; // 小白X 总开关关着时不算在工作
            return box.renderEnabled !== false;
        },
    },
];

/** 记录里存的 name 沿用旧数据口径（中文固定串），只用于兼容旧设置；显示时按 id 取当前语言。 */
function storedTargetName(target) {
    return target.nameKey && MESSAGES[target.nameKey] ? MESSAGES[target.nameKey].zh : target.name;
}

export function rendererTargetName(record) {
    if (!record) return '';
    const target = RENDERER_TARGETS.find((item) => item.id === record.id);
    return target ? target.name : (record.name || '');
}

function readEnabled(target) {
    if (typeof target.isActive === 'function') return target.isActive();
    const v = getPath(extension_settings, target.settingsPath);
    return v === true;
}

/**
 * DOM 佐证：页面上真的有渲染出来的 iframe。有些版本设置字段名变了，
 * 但界面确实在渲染，这时靠这条兜底识别。
 */
function domEvidence(target) {
    try {
        return typeof target.domSelector === 'string'
            && Boolean(document.querySelector(target.domSelector));
    } catch (e) {
        return false;
    }
}

/** 当前正在工作的渲染器列表（设置层 + DOM 佐证） */
export function listActiveRenderers() {
    const out = [];
    for (const t of RENDERER_TARGETS) {
        const bySetting = readEnabled(t);
        const byDom = domEvidence(t);
        if (bySetting || byDom) {
            out.push({ ...t, prev: true, detectedBy: bySetting ? 'setting' : 'dom' });
        }
    }
    return out;
}

/**
 * 把某个渲染器打开/关闭。
 * @returns {Promise<{ok:boolean, needsReload:boolean, via:string}>}
 */
async function setTargetEnabled(target, enabled) {
    // 1) 优先点它自己的开关
    if (target.toggleSelector) {
        const el = document.querySelector(target.toggleSelector);
        if (el && typeof el.checked === 'boolean') {
            try {
                if (el.checked !== enabled) {
                    el.checked = enabled;
                    el.dispatchEvent(new Event('change', { bubbles: true }));
                    await sleep(250);
                }
                if (readEnabled(target) === enabled) return { ok: true, needsReload: false, via: 'ui' };
            } catch (e) { /* 落到下面兜底 */ }
        }
    }

    // 2) 兜底：写设置
    try {
        setPath(extension_settings, target.settingsPath, enabled);
        saveSettingsDebounced();
        await sleep(120);
        return { ok: readEnabled(target) === enabled, needsReload: true, via: 'settings' };
    } catch (e) {
        return { ok: false, needsReload: false, via: 'failed' };
    }
}

/**
 * 接管：关闭给定渲染器，并返回可持久化的接管记录。
 * @param {Array} targets listActiveRenderers() 的结果
 */
export async function takeoverRenderers(targets) {
    const records = [];
    let needsReload = false;
    for (const t of targets) {
        const res = await setTargetEnabled(t, false);
        if (res.ok) {
            records.push({ id: t.id, name: storedTargetName(t), prev: t.prev === true, via: res.via });
            if (res.needsReload) needsReload = true;
        }
    }
    return { records, needsReload };
}

/** 恢复：只打开「我们关掉过、且原本开着」的渲染器 */
export async function restoreRenderers(records) {
    const restored = [];
    let needsReload = false;
    for (const rec of records || []) {
        if (!rec || rec.prev !== true) continue;
        const target = RENDERER_TARGETS.find(t => t.id === rec.id);
        if (!target) continue;
        if (readEnabled(target)) { restored.push(target.name); continue; } // 用户自己又开了，别重复动
        const res = await setTargetEnabled(target, true);
        if (res.ok) {
            restored.push(target.name);
            if (res.needsReload) needsReload = true;
        }
    }
    return { restored, needsReload };
}
