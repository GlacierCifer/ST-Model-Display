/**
 * 已废弃的「完全自定义 CSS」模块（1.8.2 起移除功能）。
 * 保留这个空壳是为了兼容：浏览器可能缓存了 1.8.1 的 script.js，
 * 那份脚本仍会 import 本文件；直接删文件会让整个扩展加载失败、插件从列表里消失。
 * 这里的实现全是空操作，不会注入任何样式。
 */
export const CustomCssModule = {
    name: 'stmd_custom_css',
    STYLE_ID: 'stmd-custom-css',
    defaultSettings: Object.freeze({ enabled: false, css: '' }),
    init() { /* 已废弃：不注入 */ },
    getSettings() { return { ...this.defaultSettings }; },
    saveSettings() { },
    apply() { },
    clear() { },
    refreshUi() { },
    renderSettingsHtml() { return ''; },
    bindSettingsEvents() { },
};
