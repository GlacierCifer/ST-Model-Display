/** 文案来源：modules/Platform.js；key 前缀：platform。只维护这个模块的中英文。 */

export default {
    "platform.describe.other": { "zh": "已识别：{label} · 非苹果平台，本渲染器为苹果平台专精，仍可试用 ｜ {features}", "en": "Detected: {label} · Not an Apple platform; this renderer is tuned for Apple platforms but can still be tried | {features}" },
    "platform.describe.partial": { "zh": "已识别：{label} · 苹果设备，但引擎不是 WebKit，专研优化仅部分生效 ｜ {features}", "en": "Detected: {label} · Apple device, but the engine is not WebKit; Apple optimizations only partly apply | {features}" },
    "platform.describe.ready": { "zh": "已识别：{label} · 苹果专研优化可用 ｜ {features}", "en": "Detected: {label} · Apple optimizations available | {features}" },
    "platform.engineUnknown": { "zh": "未知引擎", "en": "Unknown engine" },
    "platform.features": { "zh": "contain {contain} · 离屏跳过 {offscreen} · 滚动锚定 {anchor}", "en": "contain {contain} · offscreen skip {offscreen} · scroll anchoring {anchor}" },
    "platform.iosShellSuffix": { "zh": "（iOS 三方壳）", "en": " (third-party iOS shell)" },
    "platform.label": { "zh": "{os} · {engine}{shell}", "en": "{os} · {engine}{shell}" },
    "platform.osUnknown": { "zh": "未知系统", "en": "Unknown OS" },
    "platform.reason.androidUa": { "zh": "UA 含 Android", "en": "UA contains Android" },
    "platform.reason.iosUa": { "zh": "UA 含 iPhone/iPad/iPod", "en": "UA contains iPhone/iPad/iPod" },
    "platform.reason.ipados": { "zh": "iPadOS 伪装成 Mac（Mac UA + 多点触控）", "en": "iPadOS posing as Mac (Mac UA + multitouch)" },
    "platform.reason.macUa": { "zh": "UA 含 Macintosh", "en": "UA contains Macintosh" },
    "platform.reason.unknown": { "zh": "未匹配苹果设备特征", "en": "No Apple device signature matched" },
};
