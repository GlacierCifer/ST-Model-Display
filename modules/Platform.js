/**
 * 平台检测（苹果专研渲染器用）
 *
 * 为什么不用 UA 里 "Safari" 这种判断：
 * - iOS 上所有浏览器（Chrome/Firefox/Edge/微信/自研壳）都是 WebKit 内核，UA 里也可能带 Chrome 字样；
 * - iPadOS 13+ 默认把自己报成 "Macintosh"，只能靠「Mac 的 UA + 多点触控」反推；
 * - 真正决定渲染特性的是**引擎**（WebKit vs Blink），不是品牌。
 * 所以这里同时给「设备(apple)」和「引擎(webkit)」两个结论，UI 与优化各取所需。
 */

import { t } from './shared/messages.js';

const APPLE_UA = /iPad|iPhone|iPod/;
const ANDROID_UA = /Android/;
const MAC_UA = /Macintosh|Mac OS X/;
const BLINK_UA = /Chrome\/|Chromium\/|Edg\/|OPR\//;
const IOS_OTHER_ENGINE = /CriOS|FxiOS|EdgiOS|OPiOS/; // iOS 上这些是壳，底子还是 WebKit

/**
 * 特性探测（比版本号可靠：WebKit 官方也建议按特性而不是设备/版本写分支）
 * - contentVisibility：Safari 18+ 才有 → 有就用在未挂载的占位容器上
 * - overflowAnchor：Safari 27 才有 → 没有时动态改高度会跳滚动位置
 * - containment：`contain` 是否可用（老的 iOS Safari 需要 -webkit- 前缀场景已很少）
 */
export function detectFeatures() {
    const supports = (prop, value) => {
        try { return typeof CSS !== 'undefined' && CSS.supports && CSS.supports(prop, value); } catch (e) { return false; }
    };
    return {
        contentVisibility: supports('content-visibility', 'auto'),
        overflowAnchor: supports('overflow-anchor', 'auto'),
        containment: supports('contain', 'layout'),
    };
}

/**
 * @returns {{apple:boolean, os:string, engine:string, webkit:boolean, ios:boolean,
 *            mac:boolean, iosShell:boolean, label:string, reason:string, ua:string,
 *            features:{contentVisibility:boolean, overflowAnchor:boolean, containment:boolean}}}
 */
export function detectPlatform() {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    const platform = (typeof navigator !== 'undefined' && navigator.platform) || '';
    const maxTouch = (typeof navigator !== 'undefined' && navigator.maxTouchPoints) || 0;

    const ipadosFakingMac = MAC_UA.test(ua) && maxTouch > 1 && !/Chrome|Chromium|Edg|OPR/.test(ua);
    const ios = APPLE_UA.test(ua) || ipadosFakingMac;
    const mac = !ipadosFakingMac && MAC_UA.test(ua);
    const android = ANDROID_UA.test(ua);
    const apple = ios || mac;

    const iosShell = ios && IOS_OTHER_ENGINE.test(ua);
    // iOS/Android 上的第三方浏览器壳不是 Blink；桌面上带 Chrome 标记的才是 Blink
    const blink = !ios && BLINK_UA.test(ua);
    const webkit = !blink && /AppleWebKit/.test(ua);
    const engine = blink ? 'blink' : webkit ? 'webkit' : /Gecko\/|Firefox\//.test(ua) ? 'gecko' : 'unknown';

    let os = 'other';
    if (ipadosFakingMac) os = 'ipados';
    else if (/iPhone/.test(ua)) os = 'ios';
    else if (/iPad|iPod/.test(ua)) os = 'ipados';
    else if (mac) os = 'macos';
    else if (android) os = 'android';
    else if (/Windows/.test(ua)) os = 'windows';
    else if (/Linux/.test(ua)) os = 'linux';

    const osLabel = { ios: 'iOS', ipados: 'iPadOS', macos: 'macOS', android: 'Android', windows: 'Windows', linux: 'Linux', other: t('platform.osUnknown') }[os];
    const engineLabel = { webkit: 'WebKit', blink: 'Blink', gecko: 'Gecko', unknown: t('platform.engineUnknown') }[engine];
    const label = t('platform.label', { os: osLabel, engine: engineLabel, shell: iosShell ? t('platform.iosShellSuffix') : '' });

    const reason = ipadosFakingMac
        ? t('platform.reason.ipados')
        : ios ? t('platform.reason.iosUa') : mac ? t('platform.reason.macUa') : android ? t('platform.reason.androidUa') : t('platform.reason.unknown');

    return { apple, os, engine, webkit, ios, mac, iosShell, label, reason, ua, features: detectFeatures() };
}

/**
 * 是否值得启用「苹果专研」优化：
 * 苹果设备且 WebKit 引擎（iOS 全系、macOS Safari）——这份优化主要针对 WebKit 的合成/内存/视口行为。
 */
export function isAppleWebKit(plat = detectPlatform()) {
    return plat.apple && plat.webkit;
}

/** 一句话说明当前平台对渲染器的意义（给设置面板用） */
export function describePlatform(plat = detectPlatform()) {
    const f = plat.features || detectFeatures();
    const feat = t('platform.features', {
        contain: f.containment ? '✓' : '✗',
        offscreen: f.contentVisibility ? '✓' : '✗',
        anchor: f.overflowAnchor ? '✓' : '✗',
    });
    if (isAppleWebKit(plat)) return t('platform.describe.ready', { label: plat.label, features: feat });
    if (plat.apple) return t('platform.describe.partial', { label: plat.label, features: feat });
    return t('platform.describe.other', { label: plat.label, features: feat });
}


// 缓存：detectPlatform / detectFeatures 会在每个渲染事件、每次高度回调里被调用。
// UA 与 CSS 特性在页面生命周期内不会变，缓存到刷新为止即可。
let cachedPlatform = null;
let cachedFeatures = null;

export function getPlatform() {
    if (!cachedPlatform) cachedPlatform = detectPlatform();
    return cachedPlatform;
}

export function getFeatures() {
    if (!cachedFeatures) cachedFeatures = detectFeatures();
    return cachedFeatures;
}
