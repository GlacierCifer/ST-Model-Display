/**
 * 模块挂载表：**有后端 + 用户开着 → 才挂载；否则不接管。**
 *
 * 每个依赖后端的功能在文件末尾 `registerFeature({...})` 一次，声明：
 *   - needs: 需要的最低后端版本 / 能力（来自 Backend 的发现结果）
 *   - isEnabled: 用户开关（localStorage 或设置里的）
 *   - mount / unmount: 真正的接管与恢复（包 fetch、改图片 src、注册 SW…）
 *
 * 只有 `applyFeatures()` 会决定挂不挂。启动时延后调一次（不挡首屏），
 * 面板探测 / 用户拨开关时再调一次。这样没装后端的人不会看到任何「接管行为」。
 */
import { Backend } from './Backend.js';

/** id -> { needs, isEnabled, mount, unmount, mounted, lastError } */
const registry = new Map();
let applying = null;

/**
 * 注册一个可挂载模块。重复注册（热重载）覆盖旧的，不报错。
 * @param {{id:string, needs?:{minVersion?:string, cap?:string}, isEnabled:()=>boolean,
 *          mount:()=>any, unmount?:()=>any}} definition
 */
export function registerFeature(definition) {
    if (!definition?.id || typeof definition.mount !== 'function') {
        console.warn('[stmd] registerFeature 参数不完整', definition?.id);
        return;
    }
    registry.set(definition.id, {
        id: definition.id,
        needs: definition.needs || null,
        isEnabled: definition.isEnabled || (() => true),
        mount: definition.mount,
        unmount: definition.unmount || (() => {}),
        mounted: false,
        lastError: null,
    });
}


function wantsBackend(feature) {
    try {
        const { minVersion = "0.0.0", cap } = feature.needs;
        if (!Backend.available(minVersion)) return false;
        if (cap && !Backend.cap(cap)) return false;
        return true;
    } catch {
        return false;
    }
}

/**
 * 按当前「后端状态 + 用户开关」统一挂载/卸载。
 * 没有需要后端的模块开启时，**不会去探测后端**（省掉那一个请求）。
 * @param {{forceDiscover?: boolean}} options
 */
export async function applyFeatures({ forceDiscover = false } = {}) {
    if (applying) return applying;
    applying = (async () => {
        const features = [...registry.values()];
        const installed = Backend.mode() === 'installed';
        const enabledBackend = features.filter((feature) => feature.needs && (() => { try { return feature.isEnabled(); } catch { return false; } })());
        // 纯前端模式：不探测、不挂任何后端模块；前端模块（不声明 needs）不受影响。
        if (installed && enabledBackend.length) await Backend.discover({ force: forceDiscover });

        for (const feature of features) {
            const want = feature.isEnabled()
                && (!feature.needs || (installed && wantsBackend(feature)));
            try {
                if (want && !feature.mounted) {
                    const outcome = feature.mount();
                    if (outcome && typeof outcome.catch === "function") {
                        await outcome.catch((error) => {
                            feature.lastError = String(error?.message || error);
                            console.warn("[stmd] 模块挂载失败", feature.id, feature.lastError);
                        });
                    }
                    feature.mounted = true;
                } else if (!want && feature.mounted) {
                    feature.unmount();
                    feature.mounted = false;
                }
            } catch (error) {
                feature.lastError = String(error?.message || error);
                feature.mounted = false;
                console.warn("[stmd] 模块切换失败", feature.id, feature.lastError);
            }
        }
        try { document.dispatchEvent(new CustomEvent("stmd:features")); } catch { /* 测试环境 */ }
        return { backend: Backend.state(), mounted: mountedIds(), mode: installed ? "installed" : "none" };
    })();
    try {
        return await applying;
    } finally {
        applying = null;
    }
}

export function mountedIds() {
    return [...registry.values()].filter((feature) => feature.mounted).map((feature) => feature.id);
}

export function featureState(id) {
    const feature = registry.get(id);
    if (!feature) return null;
    return { mounted: feature.mounted, lastError: feature.lastError, needs: feature.needs };
}

/** 仅测试用：清空注册表。 */
export function resetFeatures() {
    registry.clear();
    applying = null;
}

export const FeatureHost = { registerFeature, applyFeatures, mountedIds, featureState, resetFeatures };

// 面板探测 / 「重新检测」拿到新状态后，自动按新状态重挂一次（discover 有缓存，不会打请求循环）。
try {
    document.addEventListener('stmd:backend', () => { void applyFeatures(); });
} catch { /* 测试环境没有 document */ }

// 切回前台时重新核对一次（发现结果有 5 分钟缓存，不会打请求风暴）：
// 后端重启/卸载后，已挂载的模块能及时摘掉，不会一直挂着一个用不了的包装。
try {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void applyFeatures();
    });
} catch { /* 测试环境没有 document */ }
