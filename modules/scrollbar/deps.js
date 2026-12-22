// 从 ST 侧拿到的依赖，集中在这里，免得每个部件都数一遍相对层级
// （modules/scrollbar/* → public/script.js 是 6 层，extensions.js 是 5 层）
export * as script from '../../../../../../script.js';
export { extension_settings } from '../../../../../extensions.js';
export { ThemeColorModule } from '../ThemeColor.js';
export { showToast } from '../Toast.js';
export { escapeHtml, debug, sanitizeSvgMarkup } from '../util.js';
