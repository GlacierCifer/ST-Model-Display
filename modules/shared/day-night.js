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

/** 去掉扩展名（只看最后一个点），大小写不敏感。 */
export const wallpaperStem = (value) => String(value || '').replace(/\.[^.\\/]+$/, '').toLowerCase();

/** 页面底色：默认关闭、主色优先、默认自定义色取一个中性深色。 */
export const PAGE_BG_DEFAULT_COLOR = '#1f2428';
const PAGE_BG_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizePageBgColor(value, fallback = PAGE_BG_DEFAULT_COLOR) {
    const raw = String(value || '').trim();
    if (!PAGE_BG_HEX.test(raw)) return fallback;
    if (raw.length === 4) return '#' + [...raw.slice(1)].map((c) => c + c).join('').toLowerCase();
    return raw.toLowerCase();
}

/**
 * 页面底色的设置（settings.pageBg 的结构）：
 *   enabled  要不要给 html 补底色
 *   mode     'main' = 用页面主色（壁纸取色的主色 → 重点色 → 酒馆主题 tint 的兜底链）
 *            'custom' = 用 color
 *   color    自定义颜色（#rrggbb）
 */
export function normalizePageBg(value) {
    const src = value && typeof value === 'object' ? value : {};
    return {
        enabled: Boolean(src.enabled),
        mode: src.mode === 'custom' ? 'custom' : 'main',
        color: normalizePageBgColor(src.color),
    };
}

/**
 * 算出这次要刷到 html 上的底色；关着 / 没有可用色时返回空串。
 * 顺序：自定义 → 主色（壁纸主色）→ 重点色 → 酒馆主题的 blur tint。
 */
export function resolvePageBgColor(pageBg, { dominant = '', accent = '', tint = '' } = {}) {
    const bg = normalizePageBg(pageBg);
    if (!bg.enabled) return '';
    if (bg.mode === 'custom') return bg.color;
    for (const candidate of [dominant, accent, tint]) {
        const value = String(candidate || '').trim();
        if (value) return value;
    }
    return '';
}

/**
 * 把预设里记下的壁纸名，解析成背景列表里「真实存在」的那个文件名。
 *
 * 为什么需要：背景图被压缩/转过格式之后，同一张图的文件名会变（`xxx.png` → `xxx.webp`），
 * 预设里存的是旧名字，直接 `/bg xxx.png` 就换不上，界面上表现为「壁纸找不到」。
 *
 * 顺序（命中即返回）：
 *   ① 完整名字一致 → 原样返回（没被压缩影响时的正常路径）；
 *   ② 主名一致、后缀不同 → 用列表里那张（同一张图的另一种格式）；
 *   ③ 都没有 → null（调用方报「找不到」）。
 *
 * 只按主名匹配，不做前缀/模糊匹配：宁可报缺失，也不能悄悄换成另一张壁纸。
 *
 * @param {string} name 预设里记的名字
 * @param {string[]} list  `/api/backgrounds/all` 返回的文件名列表
 * @returns {string|null}
 */
export function resolveWallpaperName(name, list) {
    const wanted = String(name || '').trim();
    if (!wanted) return null;
    const files = Array.isArray(list) ? list.filter(Boolean) : [];
    if (files.includes(wanted)) return wanted;

    const target = wallpaperStem(wanted);
    if (!target) return null;
    const matches = files.filter((file) => wallpaperStem(file) === target);
    if (!matches.length) return null;

    // 同一主名有多个后缀时给固定优先级：优先原图（信息更全），再按名字排。
    // 必须确定：否则每次可能挑到不同格式，表现为壁纸忽大忽小。
    const priority = { png: 0, jpg: 1, jpeg: 2, webp: 3, gif: 4 };
    const extOf = (file) => (String(file).match(/\.([^.\\/]+)$/) || [, ''])[1].toLowerCase();
    matches.sort((a, b) => (priority[extOf(a)] ?? 9) - (priority[extOf(b)] ?? 9) || a.localeCompare(b));
    return matches[0];
}
