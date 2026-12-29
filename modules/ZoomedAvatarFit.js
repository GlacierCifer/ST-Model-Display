import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
/**
 * 放大头像（.zoomed_avatar）小屏 / 方屏适配。
 *
 * 酒馆原生只按宽度限制：max-width: 90dvw + 高大的 max-height: 90vh。
 * 方屏 / 矮屏（加上浏览器自己的顶栏底栏之后更矮）时，90vh 会让大图顶部钻到 #top-bar 的按钮后面，
 * 右上角的 X（.panelControlBar / .dragClose）被顶栏盖住 → 看不见也点不到。
 *
 * 这里在头像放大时算「#top-bar 底部 → 输入框顶部」（再和 visualViewport 的可见高度取小）之间的可用高度，
 * 同时按图片比例限制最大宽度，让大图整个落在中间，不再顶到顶栏 / 输入框。
 */

const MARGIN = 8;

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    return root.display;
}

/** 只取正在显示的大图（.template_element 里的是模板，恒为 0 尺寸）。 */
function liveZoomedAvatars() {
    return [...document.querySelectorAll('.zoomed_avatar')].filter((el) => !el.closest('.template_element'));
}

/** 中间可用区域：顶栏底 ~ 输入框顶；浏览器顶/底栏用 visualViewport 的高度再收一次。 */
function measure() {
    const topBar = document.querySelector('#top-bar')?.getBoundingClientRect();
    const form = (document.querySelector('#form_sheld') || document.querySelector('#send_form'))?.getBoundingClientRect();
    let vv = null;
    try { vv = window.visualViewport; } catch { /* ignore */ }
    const visH = vv && Number.isFinite(vv.height) ? vv.height : window.innerHeight;
    const visW = vv && Number.isFinite(vv.width) ? vv.width : window.innerWidth;
    const visBottom = vv && Number.isFinite(vv.height) ? (vv.offsetTop || 0) + visH : window.innerHeight;
    const top = topBar ? topBar.bottom : 0;
    const bottom = Math.min(form ? form.top : visBottom, visBottom);
    const avail = Math.max(120, bottom - top - MARGIN * 2);
    // 别比原来的 90vh 还大（桌面也生效；只是更保险）
    return { avail: Math.min(avail, window.innerHeight * 0.9, visH * 0.9), visW };
}

function fit(el) {
    if (!el || el.closest('.template_element')) return;
    if (!ZoomedAvatarFit.isEnabled()) return;
    const img = el.querySelector('img');
    if (!img) return;
    let { avail, visW } = measure();
    let ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : 0;
    if (!ratio) {
        const r = img.getBoundingClientRect();
        ratio = r.width && r.height ? r.width / r.height : 2 / 3;
    }
    // 酒馆原生这些值是 !important 的，所以这里也要用 important 才能盖过
    el.style.setProperty('max-height', `${Math.round(avail)}px`, 'important');
    el.style.setProperty('max-width', `${Math.round(Math.min(avail * ratio, visW * 0.9))}px`, 'important');
    el.dataset.stmdZoomFit = '1';
    if ((!img.complete || !img.naturalWidth) && !img.dataset.stmdZoomFitLoad) {
        // 图片还没 decode 完 → 用它的加载事件再算一次（拿正确的自然宽高比）
        img.dataset.stmdZoomFitLoad = '1';
        img.addEventListener('load', () => fit(el), { once: true });
    }
}

let raf = 0;

function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
        raf = 0;
        for (const el of liveZoomedAvatars()) fit(el);
    });
}

let observer = null;
let bound = false;

export const ZoomedAvatarFit = {
    /** 默认开；关掉 = 不碰放大头像尺寸（恢复酒馆原生 90vh/90dvw 行为）。 */
    isEnabled() {
        try { return getDisplaySettings().zoomedAvatarFit !== false; } catch { return true; }
    },

    setEnabled(enabled) {
        const next = Boolean(enabled);
        try {
            getDisplaySettings().zoomedAvatarFit = next;
            script.saveSettingsDebounced?.();
        } catch { /* ignore */ }
        if (next) {
            schedule();
            return;
        }
        // 关掉：把 inline 的 max-height/max-width 去掉，回到酒馆原生的尺寸限制
        try {
            for (const el of liveZoomedAvatars()) {
                el.style.removeProperty('max-height');
                el.style.removeProperty('max-width');
                delete el.dataset.stmdZoomFit;
                const img = el.querySelector('img');
                if (img) delete img.dataset.stmdZoomFitLoad;
            }
        } catch { /* ignore */ }
    },

    init() {
        if (!observer) {
            observer = new MutationObserver((records) => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (!(node instanceof Element)) continue;
                        if (node.classList.contains('zoomed_avatar') || node.querySelector('.zoomed_avatar')) {
                            schedule();
                            return;
                        }
                    }
                }
            });
            observer.observe(document.body, { childList: true, subtree: true });
        }
        if (!bound) {
            bound = true;
            window.addEventListener('resize', schedule);
            window.addEventListener('orientationchange', schedule);
            try { window.visualViewport?.addEventListener('resize', schedule); } catch { /* ignore */ }
        }
        schedule();
    },
};
