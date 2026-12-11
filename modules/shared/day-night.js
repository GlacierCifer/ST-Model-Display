/**
 * 昼夜模式：把「模式 + 用户预设」解析成这次要执行的动作。
 *
 * 纯逻辑，不碰 DOM、不碰酒馆 API，方便在 node test/run.mjs 里单测。
 *
 * 设计前提（2026-12-11 与竺笋定稿）：
 *   - 昼夜只是一个「状态」，不改变酒馆自身的配色认知：
 *     不去改主题 CSS、不碰 color-scheme、不假装设备是亮/暗（CSS 规范里也做不到）；
 *   - 唯一动作是：按预设换壁纸、换主题；
 *   - 「跟随设备」= 读设备当前昼夜，设备变了再按预设换一次；
 *     两个动作都没配时不装任何监听（跟随就不做多余的事）。
 *
 * 术语：
 *   mode      follow(跟随设备) | day(固定日间) | night(固定夜间)
 *   effective 这一次实际按日间还是夜间执行
 */

export const DN_MODES = Object.freeze(['follow', 'day', 'night']);

export const normalizeMode = (value) => (DN_MODES.includes(value) ? value : 'follow');

const cleanName = (value) => (typeof value === 'string' ? value.trim() : '');

const pickFor = (feature, effective) => {
    if (!feature || !feature.enabled) return null;
    return cleanName(effective === 'day' ? feature.day : feature.night) || null;
};

/**
 * @param {{mode?: string, systemIsDark?: boolean,
 *          wallpaper?: {enabled?: boolean, day?: string, night?: string},
 *          theme?: {enabled?: boolean, day?: string, night?: string}}} input
 * @returns {{mode: string, effective: 'day'|'night', wallpaper: string|null, theme: string|null}}
 */
export function resolveActions(input = {}) {
    const mode = normalizeMode(input.mode);
    const systemIsDark = Boolean(input.systemIsDark);
    const effective = mode === 'follow' ? (systemIsDark ? 'night' : 'day') : mode;

    return {
        mode,
        effective,
        wallpaper: pickFor(input.wallpaper, effective),
        theme: pickFor(input.theme, effective),
    };
}

/** 有没有配任何动作（壁纸 / 主题）——决定要不要装设备昼夜监听 */
export function hasAnyAction(input = {}) {
    return Boolean(input.wallpaper?.enabled || input.theme?.enabled);
}

export function needsSystemWatch(input = {}) {
    return normalizeMode(input.mode) === 'follow' && hasAnyAction(input);
}

/**
 * 这次要执行的目标，和「本机上次已经执行过的」是不是同一件事。
 * 是 → 自动路径（载入/设备昼夜变化/回前台）不必再跑一遍，避免刷新就把主题拉回去。
 *
 * @param {{effective?: string, theme?: string, wallpaper?: string}|null} record
 * @param {{effective?: string, theme?: string, wallpaper?: string}} wanted
 */
export function sameAsRecord(record, wanted = {}) {
    if (!record || typeof record !== 'object') return false;
    return record.effective === wanted.effective
        && String(record.theme || '') === String(wanted.theme || '')
        && String(record.wallpaper || '') === String(wanted.wallpaper || '');
}
