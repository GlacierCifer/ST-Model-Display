/**
 * 扩展根目录 / 版本号的统一来源。
 *
 * 两种运行方式都要正确：
 *   打包后   —— bundle.js 就在扩展根目录，build.mjs 用 banner 注入 __STMD_EXT_ROOT__ / __STMD_VERSION__；
 *   源码模式 —— 本文件在 modules/shared/，按 import.meta.url 往上两级就是扩展根目录。
 */
export function extensionRoot() {
    const injected = globalThis.__STMD_EXT_ROOT__;
    if (typeof injected === 'string' && injected) return new URL(injected);
    return new URL('../../', import.meta.url);
}

/** 打包时写死的版本号；源码模式下为空，由调用方退回读 manifest.json。 */
export function extensionVersion() {
    const injected = globalThis.__STMD_VERSION__;
    return typeof injected === 'string' && injected ? injected : '';
}
