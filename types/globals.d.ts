/**
 * 类型检查用的「现实补丁」。
 *
 * 为什么要有这个文件：这个扩展的 DOM 代码（和酒馆自己一样）习惯写
 * `document.querySelector('.x').dataset.foo`，把 querySelector 的结果直接当 HTMLElement 用。
 * 严格来说 `querySelector` 返回 `Element`，上面没有 dataset / style / value / checked……
 * 于是 checkJs 一开就是 300 多条「属性不存在」，而它们全不是 bug。
 *
 * 两个选择：
 *   1. 在 300 多处逐一 `/** @type {HTMLElement} *\/ (...)` —— 改动面巨大，还容易漏；
 *   2. 统一把 Element 放宽（就是这里），把类型检查的力气留给真正会出错的：
 *      拼错的字段名、传错的参数、自己模块之间对不上的返回值。
 * 这里选 2。新代码还是建议在边界处写 JSDoc 标注，别把 any 一路传下去。
 */

interface Element {
    dataset: DOMStringMap;
    style: CSSStyleDeclaration;
    classList: DOMTokenList;
    // 新版 lib.dom 把 hidden 写成 `boolean | "until-found"`（可访问性用的三态）。
    // 这里必须跟着放宽：否则 `HTMLElement` 不能赋给 `Element`，
    // 所有 `getComputedStyle(某元素)` / `insertAdjacentElement(..., 某元素)` 都会报错——
    // 那种错是「定义和库对不上」，不是代码有问题。
    hidden: boolean | string;
    id: string;
    value: any;
    checked: boolean;
    disabled: boolean;
    tabIndex: number;
    title: string;
    type: string;
    innerHTML: string;
    // 下面几个严格说也在 HTMLElement 上，但「querySelector 拿到的元素」在这个代码库里
    // 到处直接点/聚焦/测宽高，逐个断言只会让断言淹没真正的类型问题。
    offsetWidth: number;
    offsetHeight: number;
    offsetParent: Element | null;
    click(): void;
    focus(options?: { preventScroll?: boolean }): void;
    blur(): void;
}

/**
 * 本扩展挂在 window 上的调试/自测出口。
 * 约定：`window.__stmdXxx` 一律是给控制台/自测脚本用的入口，业务代码不读它们。
 */
interface Window {
    /** 构建时注入的版本号（见 build.mjs / manifest.json） */
    __STMD_VERSION__: string;
    /** 调试日志总开关（设置面板里的「调试日志」） */
    __stmdDebug?: boolean;
    hljs?: any;
    // ── 各模块的调试出口（script.js 初始化时挂） ──
    __stmdGlobalFont?: any;
    __stmdRenderer?: any;
    __stmdUpdater?: any;
    __stmdPrivacy?: any;
    __stmdModelDisplay?: any;
    __stmdDayNight?: any;
    __stmdPersonaBranch?: any;
    __stmdPhoneContacts?: any;
    __stmdChatRecords?: any;
    __stmdFolders?: any;
    // ── 自测脚本用的状态探针 ──
    __stmdTestMode?: boolean;
    __stmdTestConfirm?: (text: string) => any;
    __stmdLastPrompt?: string;
    __stmdGenProxyMounted?: boolean;
    __stmdResumeGen?: boolean;
    __stmdGenProxyEnabled?: boolean;
    __stmdSaveGzipActive?: boolean;
    __stmdSaveStats?: any;
    __stmdLastSave?: any;
}

// 酒馆页面上由 index.html / script.js 挂出来的全局
declare var toastr: any;
declare var jQuery: any;
declare var $: any;
declare var SillyTavern: any;
declare var STModelDisplay: any;
declare var _stmdHideTimer: any;
declare var wallpaperResult: any;
declare var hand_info: any;
