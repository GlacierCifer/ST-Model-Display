/**
 * 用户头像优化：列表里的头像懒加载 + 缩图。
 *
 * 背景（实测一次冷启动）：`/User Avatars/` 有 16 张 512px 的 PNG 原图，一共 **9 MB**，
 * 而它们全部放在「用户设置」里那个**当前不可见**的人设列表里 —— 也就是说首屏一个像素都看不到，
 * 却把 9 MB 全下完了，每张 240–910 KB。
 *
 * 这里做两件事（都不改酒馆源码）：
 *   1. **懒加载**：给列表里的头像加 `loading=lazy`。容器不可见时浏览器不会加载，
 *      等用户真的打开人设列表才下 —— 首屏直接省掉这 9 MB。
 *   2. **缩图**：把列表头像的 src 换成插件的 `/avatar-thumb?w=768`（长边 768 · WebP q86，
 *      和角色卡头像的展示图同档；保留透明，单张约 10–80 KB）。
 *      默认**手机开、电脑关**（电脑上带宽不紧张，原图更清楚）；面板里可以手动开。
 *
 * 原图路径、导出流程、聊天里的大头像都不动：只换「列表里的小图」，失败了自动退回原图。
 */
const ENABLED_KEY = 'stmd.avatar.enabled';
const THUMB_BASE = '/api/plugins/tavern-tools/avatar-thumb';
const WIDTH = 768;
// 旧版后端把 /avatar-thumb 回成 immutable（一年不回源）；URL 没版本号，头像换了也刷新不了。
// 加一个固定版本参数换 URL，甩掉旧的浏览器缓存；之后由后端的 no-cache + ETag 负责每次校验。
const THUMB_REV = '2';
const AVATAR_SRC_RE = /User(?:%20| )Avatars\//;
// 1.19.1 起人设列表用的是酒馆自己的缩略图接口（/thumbnail?type=persona&file=…），
// 默认只有 96×144，高分屏上很糊。我们把 file 取出来换成我们 768 长边的缩图。
const PERSONA_THUMB_RE = /\/thumbnail\?type=persona\b/;
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';

// 每个容器都要单独带 img（CSS 选择器列表不会把最后一个 img 应用到前面的项）。
// 1.19.123：不光人设列表 —— 酒馆里任何用 /thumbnail?type=persona 的地方（聊天消息的 User 头像、
// 当前人设预览、连接的人设列表等）都换成 768 长边 WebP；.zoomed_avatar 大图层仍然跳过。
const AVATAR_IMGS = '#user_avatar_block img, #persona_management img, #persona_management_list img, #user_avatar img, img[src*="/thumbnail?type=persona"]';

let installed = false;
let observer = null;
let scanTimer = null;

function isMobileLike() {
    try {
        if (matchMedia('(pointer: coarse)').matches) return true;
        return window.innerWidth <= 768;
    } catch {
        return false;
    }
}

function storedValue() {
    try {
        return localStorage.getItem(ENABLED_KEY);
    } catch {
        return null;
    }
}

function fileNameOf(src) {
    try {
        const raw = src.split('?')[0].split('/').pop() || '';
        return decodeURIComponent(raw);
    } catch {
        return '';
    }
}

/** 从酒馆的人设缩略图 URL（/thumbnail?type=persona&file=xxx.png）里取出原图文件名。 */
function personaFileOf(src) {
    try {
        const url = new URL(src, location.href);
        if (url.searchParams.get('type') !== 'persona') return '';
        return url.searchParams.get('file') || '';
    } catch {
        return '';
    }
}

function applyToImage(img) {
    if (!(img instanceof HTMLImageElement)) return;
    // 点开的大图（原生 .zoomed_avatar）不缩、不接管：它由酒馆自己用 getUserAvatar 的原图路径 +
    // izoomify 放大；这里再换成缩图会和放大器的 src 互换打架，表现为 user 头像大图剧烈闪动。
    if (img.closest?.('.zoomed_avatar')) return;
    const src = img.getAttribute('src') || '';
    const isAvatar = AVATAR_SRC_RE.test(src);
    const isPersonaThumb = PERSONA_THUMB_RE.test(src);
    if (!isAvatar && !isPersonaThumb) return;
    if (img.dataset.stmdAvatar === '1') return;
    img.dataset.stmdAvatar = '1';
    // 懒加载：容器不可见时浏览器干脆不加载
    if (!img.getAttribute('loading')) img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    if (img.dataset.stmdThumb === '1') return; // 已经是缩图地址，别二次改写

    if (!AvatarOptimize.enabled()) return;
    // 没确认过后端就别把 src 换到 /avatar-thumb：没装后端时那是一个 404 图片请求
    if (!Backend.available('0.8.11')) return;
    const name = isAvatar ? fileNameOf(img.getAttribute('src') || '') : personaFileOf(img.getAttribute('src') || '');
    if (!name || !/\.png$/i.test(name)) return;

    const original = img.getAttribute('src');
    img.dataset.stmdOrigin = original;
    img.dataset.stmdThumb = '1';
    img.dataset.stmdTried = '0';
    // 缩图拿不到（后端没装/转换失败）就退回原图，绝不把头像变成空白
    img.addEventListener('error', () => {
        if (img.dataset.stmdTried === '1') return;
        img.dataset.stmdTried = '1';
        img.setAttribute('src', img.dataset.stmdOrigin || original);
    }, { once: true });
    // 酒馆点击头像放大时用 src.substring(src.lastIndexOf('=') + 1) 当文件名（1.20.1 script.js 的
    // .mes .avatar click）；file 必须是最后一个查询参数，否则它会把 w 的值（768）当成人设名，
    // 判不出 user 头像对应的人设，放大图会异常闪动。这个顺序同时也让 /avatar-thumb 正常工作。
    img.setAttribute('src', `${THUMB_BASE}?w=${WIDTH}&v=${THUMB_REV}&file=${encodeURIComponent(name)}`);
}

/** 这次 DOM 变动里有没有新增 <img>（头像只可能是图片）：没有就不必排一次全页扫描。 */
function addedHasImage(records) {
    const has = (node) => node.nodeType === 1
        && (node.tagName === 'IMG' || Boolean(node.querySelector?.('img')));
    for (const record of records) {
        for (const node of record.addedNodes) {
            if (has(node)) return true;
        }
    }
    return false;
}

function scan(root = document) {
    const list = root.querySelectorAll
        ? root.querySelectorAll(AVATAR_IMGS)
        : [];
    for (const img of list) applyToImage(img);
    if (root.querySelectorAll) {
        // 有些地方会直接塞进 <img src="…/User Avatars/…">：兜底再扫一遍（数量很少）
        for (const img of root.querySelectorAll('img[src*="User%20Avatars"], img[src*="User Avatars"]')) applyToImage(img);
    }
}

function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
        scanTimer = null;
        try { scan(document); } catch { /* ignore */ }
    }, 120);
}

/**
 * 1.19.128：ST 的 getThumbnailUrl 补丁（persona 分支）会「默认就引用 avatar-thumb」，
 * 这类 img 没经过 applyToImage（没有 stmdThumb='1' / stmdOrigin）。关掉头像优化时把它们改回原生缩略图。
 */
function revertDirectAvatarThumbs() {
    try {
        for (const img of document.querySelectorAll('img[src*="/api/plugins/tavern-tools/avatar-thumb"]')) {
            if (img.dataset.stmdThumb === '1') continue; // 老路径（applyToImage 换的）由调用方的 stmdOrigin 还原
            try {
                const u = new URL(img.getAttribute('src') || '', location.href);
                const file = u.searchParams.get('file') || '';
                if (file) img.setAttribute('src', `/thumbnail?type=persona&file=${encodeURIComponent(file)}`);
            } catch { /* ignore */ }
        }
    } catch { /* ignore */ }
}

export const AvatarOptimize = {
    /** 1.19.123：默认开（所有设备；只要后端可用就全部显示优化缩图）；用户手动关过才按用户的。 */
    enabled() {
        const stored = storedValue();
        if (stored === '0') return false;
        if (stored === '1') return true;
        return true;
    },

    /**
     * 让别人新造出来的头像 <img> 立刻走同一套缩图/懒加载处理（不等 120ms 的 scan）。
     * 例：角色搜索结果里的头像卡 —— 若先插入原图、120ms 后 scan 再把 src 换成缩图，
     * 浏览器要重新加载这张图，肉眼就是「头像先出现 → 空白一下 → 又出现」。
     */
    applyTo(img) {
        try { applyToImage(img); } catch { /* ignore */ }
    },

    /** 手动设置；传 null 表示恢复默认（跟随设备）。 */
    setEnabled(on) {
        try {
            if (on === null) localStorage.removeItem(ENABLED_KEY);
            else localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
        } catch { /* ignore */ }
    },

    /** 用户有没有手动选过（面板显示「跟随设备」时要区分）。 */
    hasChoice() {
        const stored = storedValue();
        return stored === '0' || stored === '1';
    },

    isMobile: isMobileLike,

    init() {
        if (installed) return;
        installed = true;
        try { scan(document); } catch { /* ignore */ }
        try {
            observer = new MutationObserver((records) => {
                // 聊天流式输出时 body 每秒变很多次，但几乎不含 <img>；以前每次都会排队
                // 做两次全页查询（CONTAINERS 里的头像 + 全页 User Avatars 兜底）。
                if (addedHasImage(records)) scheduleScan();
            });
            observer.observe(document.body, { childList: true, subtree: true });
        } catch { /* 没有 MutationObserver 就只在启动时扫一次 */ }
    },

    /** 摘掉：停观察器 + 把缩图换回原图（后端不可用 / 用户关掉时由 FeatureHost 调用）。 */
    cleanup() {
        try { observer?.disconnect(); } catch { /* ignore */ }
        observer = null;
        if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
        try {
            for (const img of document.querySelectorAll('img[data-stmd-thumb="1"]')) {
                const original = img.dataset.stmdOrigin;
                img.dataset.stmdThumb = "0";
                img.dataset.stmdAvatar = "0";
                img.dataset.stmdTried = "0";
                if (original) img.setAttribute("src", original);
            }
            revertDirectAvatarThumbs();
        } catch { /* ignore */ }
        installed = false;
    },

    /** 开关变化后重新扫一遍（已经换成缩图的会保持缩图，关掉时把原图换回去）。 */
    refresh() {
        try {
            if (!AvatarOptimize.enabled()) {
                for (const img of document.querySelectorAll('img[data-stmd-thumb="1"]')) {
                    const original = img.dataset.stmdOrigin;
                    img.dataset.stmdThumb = '0';
                    img.dataset.stmdAvatar = '0';
                    img.dataset.stmdTried = '0';
                    if (original) img.setAttribute('src', original);
                }
                revertDirectAvatarThumbs();
            } else {
                // 关掉时把 stmdAvatar 置成了 '1'，再开时 applyToImage 会直接早退 →
                // 清掉标记才能真的重新套缩图（不然用户会觉得「开关亮了但没变化」）
                for (const img of document.querySelectorAll(AVATAR_IMGS)) {
                    if (img.dataset.stmdThumb !== '1') delete img.dataset.stmdAvatar;
                }
            }
            scan(document);
        } catch { /* ignore */ }
    },
};

// 有后端（>=0.8.11，提供 /avatar-thumb）且用户开启时才接管图片地址。
FeatureHost.registerFeature({
    id: 'avatarOptimize',
    needs: { minVersion: '0.8.11', cap: 'avatar' },
    isEnabled: () => AvatarOptimize.enabled(),
    mount: () => AvatarOptimize.init(),
    unmount: () => AvatarOptimize.cleanup(),
});
