import { coreMethods, coreFields } from './scrollbar/core.js';
import { styleMethods } from './scrollbar/style.js';
import { overlayMethods } from './scrollbar/overlay.js';
import { debugMethods } from './scrollbar/debug.js';
import { settingsMethods } from './scrollbar/settings.js';

/**
 * 滚动条美化（门面）
 *
 * 原先是 2200 行的单文件，三块职责混在一起。1.9.25 起按职责拆到 ./scrollbar/：
 *   core.js      状态、设置读写、apply/clear、主题色同步
 *   style.js     注入用的 CSS 生成（系统条上色 / 自绘浮层样式）
 *   overlay.js   自绘引擎：几何、帧循环、时间线探测、拖拽与淡出
 *   debug.js     设备自检与调试 HUD（只在排查时用）
 *   settings.js  设置面板：渲染、事件绑定、预览
 *
 * 拆法：每个部件导出一个「方法字典」，这里合并成同一个对象 —— 方法里的 this 仍然指向
 * 这个门面对象，所以行为与单文件时完全一致（有 buildCss/_shadowCss 输出快照做回归）。
 *
 * 两种模式：
 *   fade    → 系统原生条，只用 scrollbar-color 上色
 *   overlay → 藏掉原生条，自己在浮层里画
 *
 * 注入 = 往 <head> 里写一个 <style id="stmd-scrollbar-style">；清除 = 删掉它。
 */
export const ScrollbarModule = Object.assign({}, coreFields, coreMethods, styleMethods, overlayMethods, debugMethods, settingsMethods);
