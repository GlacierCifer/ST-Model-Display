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


/**
 * 「能力优先、版本兜底」。
 *
 * 以前只比版本号：后端拆了/换了一个功能实现，前端就得跟着改版本判断。
 * 现在后端在 /status 里报 capabilities（每项带 available + reason）：
 *   - 后端**报了**这条能力 → 以它为准（它说没有就是没有，跟版本无关）；
 *   - 后端**没报** → 退回版本判断，别误伤老版本（capabilities 是 0.8.20 之后才有的）。
 */
function wantsBackend(feature) {
    try {
        const { minVersion = "0.0.0", cap } = feature.needs;
        if (cap) {
            const reported = Backend.capability(cap);
            if (reported) return reported.available !== false;
        }
        return Backend.available(minVersion);
    } catch {
        return false;
    }
}

/**
 * 按当前「后端状态 + 用户开关」统一挂载/卸载。
 * 没有需要后端的模块开启时，**不会去探测后端**（省掉那一个请求）。
 * @param {{forceDiscover?: boolean, discover?: boolean}} options
 */
export async function applyFeatures({ forceDiscover = false, discover = true } = {}) {
    if (applying) return applying;
    applying = (async () => {
        const features = [...registry.values()];
        const installed = Backend.mode() === 'installed';
        const enabledBackend = features.filter((feature) => feature.needs && (() => { try { return feature.isEnabled(); } catch { return false; } })());
        const applyState = async (feature, want) => {
            try {
                if (want && !feature.mounted) {
                    let failure = null;
                    const outcome = feature.mount();
                    if (outcome && typeof outcome.catch === "function") {
                        await outcome.catch((error) => { failure = error; });
                    }
                    if (failure) {
                        // 挂到一半失败：资源可能已经装上了（fetch 包装 / 监听 / SW），
                        // 不拆干净的话，下次 applyFeatures 会再挂一层。
                        feature.lastError = String(failure?.message || failure);
                        try { feature.unmount(); } catch { /* ignore */ }
                        feature.mounted = false;
                        console.warn("[stmd] 模块挂载失败", feature.id, feature.lastError);
                    } else {
                        // 只有真成功才算挂上：以前 catch 完就置 true，失败后永不重试
                        feature.lastError = null;
                        feature.mounted = true;
                    }
                } else if (!want && feature.mounted) {
                    feature.unmount();
                    feature.mounted = false;
                }
            } catch (error) {
                // 同步抛错：mount 可能已经改了一半，同样先拆再报
                feature.lastError = String(error?.message || error);
                try { feature.unmount(); } catch { /* ignore */ }
                feature.mounted = false;
                console.warn("[stmd] 模块切换失败", feature.id, feature.lastError);
            }
        };
        // 纯前端模式：不探测、不挂任何后端模块；前端模块（不声明 needs）不受影响。
        // discover=false：只按已有结论重算挂载（切回前台用），不再为一次前台切换去打后端。
        if (discover && installed && enabledBackend.length) await Backend.discover({ force: forceDiscover });
        // 有按「能力」挂载的模块时，顺手把能力表补齐（只补一次；补到会 emit → 这里重算）
        if (installed && enabledBackend.some((feature) => feature.needs?.cap)) Backend.wantCapabilities();

        for (const feature of features) {
            let want = false;
            try {
                want = feature.isEnabled()
                    && (!feature.needs || (installed && wantsBackend(feature)));
            } catch (error) {
                // isEnabled 自己抛（比如隐私模式下 localStorage 不可用）：按「不要」处理，不拖累别的模块
                feature.lastError = String(error?.message || error);
            }
            await applyState(feature, want);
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

/** 启动诊断用：列出所有已注册后端功能的挂载状态与最近的挂载错误（不含设置/用户数据）。 */
export function snapshot() {
    return [...registry.values()].map((feature) => ({
        id: feature.id,
        needs: feature.needs || '',
        mounted: Boolean(feature.mounted),
        lastError: feature.lastError ? String(feature.lastError).replace(/\s+/g, ' ').slice(0, 300) : null,
    }));
}

/** 仅测试用：清空注册表。 */
export function resetFeatures() {
    registry.clear();
    applying = null;
}

export const FeatureHost = { registerFeature, applyFeatures, mountedIds, featureState, snapshot, resetFeatures };

// 面板探测 / 「重新检测」拿到新状态后，自动按新状态重挂一次（discover 有缓存，不会打请求循环）。
try {
    document.addEventListener('stmd:backend', () => { void applyFeatures(); });
} catch { /* 测试环境没有 document */ }

// 切回前台只按已有结论重算挂载，不再重新发现后端：
// 「登录时查一次、之后保持」比「每次前台都确认一遍」更符合使用习惯；后端真挂了由面板「重新检测」或刷新处理。
try {
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void applyFeatures({ discover: false });
    });
} catch { /* 测试环境没有 document */ }
