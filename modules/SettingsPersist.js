/**
 * 设置跨会话复用（Service Worker 缓存 /api/settings/get 的整份响应）。
 *
 * 背景：酒馆每次冷启动都 POST /api/settings/get 拉整包设置（线上实测 gzip 后约 0.92 MB），
 * 内容没变时这份下载是白花的。这里把一个 Service Worker 注册到站点根，
 * 由它在酒馆发请求之前接手：
 *   1. 先向后端要「内容指纹」（/api/plugins/tavern-tools/settings/hash，小请求）；
 *   2. 指纹和上一次缓存的一致 → 直接把缓存响应还给酒馆，一个字节都不下载；
 *   3. 不一致 / 后端不可达 / 任何异常 → 照常走网络，并把新响应存下来。
 *
 * 为什么不在扩展里包 fetch：实测酒馆 1.19.1 的第一次 settings/get 发生在 ~992 ms，
 * 而第三方扩展的模块到 ~1742 ms 才求值（酒馆是在设置加载之后才装载第三方扩展的），
 * 所以扩展里的 fetch 钩子永远接不到这一次，只有 Service Worker 能提前接手。
 *
 * 安全边界：
 * - 只有装了后端的机器才有这条路由；没有后端时注册会被 404 拒绝，所以先探一次 hash 接口。
 * - 只在安全上下文（https / localhost）注册；http 直连时整个功能自动不启用。
 * - 一致性的唯一判据是后端指纹（内容变了就重下），本地缓存还有 7 天兜底过期。
 * - 关掉开关 = 注销这个 Service Worker + 删缓存，酒馆立刻回到「每次真下载」。
 */
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';

const SW_PATH = '/api/plugins/tavern-tools/sw.js';
const HASH_PATH = '/api/plugins/tavern-tools/settings/hash';
const ENABLED_KEY = 'stmd.settingsPersist.enabled';
const CACHE_PREFIX = 'stmd-settings-';
const CACHE_KEY = '/__stmd/settings-payload__';
const PROBE_TIMEOUT_MS = 4000;
/** 这个功能依赖后端 0.8.14 起的 /settings/hash 与 /sw.js；旧后端不探测、不注册。 */
export const MIN_BACKEND = '0.8.14';

let registering = null;

function supported() {
    try {
        return Boolean(globalThis.navigator?.serviceWorker) && Boolean(globalThis.isSecureContext);
    } catch {
        return false;
    }
}

function enabled() {
    try {
        return localStorage.getItem(ENABLED_KEY) !== '0';
    } catch {
        return true;
    }
}

async function hashProbe() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
        const response = await fetch(HASH_PATH, {
            method: 'GET',
            cache: 'no-store',
            credentials: 'same-origin',
            signal: controller.signal,
        });
        if (!response.ok) return false;
        const body = await response.json();
        return Boolean(body && body.ok === true && body.hash);
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/** 取注册对应的脚本地址：浏览器里在 active/waiting/installing 上，测试桩可能直接给 scriptURL。 */
function scriptUrlOf(registration) {
    return String(registration?.active?.scriptURL || registration?.waiting?.scriptURL
        || registration?.installing?.scriptURL || registration?.scriptURL || '');
}

function isOurs(registration) {
    return scriptUrlOf(registration).includes('/tavern-tools/sw.js');
}

async function findRegistration() {
    try {
        const list = await navigator.serviceWorker.getRegistrations();
        return list.find(isOurs) || null;
    } catch {
        return null;
    }
}

async function removeAll() {
    try {
        const list = await navigator.serviceWorker.getRegistrations();
        await Promise.all(list.filter(isOurs).map((registration) => registration.unregister()));
    } catch { /* 注销失败也不影响本次会话 */ }
    try {
        const names = await caches.keys();
        await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)));
    } catch { /* 清不掉就算了 */ }
}

/** 注册（幂等）：没有后端 / 不是 https / 浏览器不支持时静默跳过。 */
async function ensureRegistered() {
    if (registering) return registering;
    registering = (async () => {
        if (!supported() || !enabled()) return null;
        // 没探测到后端就一个请求都不发：没装后端的人每次冷启动都会在控制台看到一个 404
        if (!Backend.available(MIN_BACKEND)) return null;
        const existing = await findRegistration();
        if (existing) return existing;
        // 先确认后端在：老版本后端没有这条路由，直接 register 会在控制台留下 404 报错
        if (!(await hashProbe())) return null;
        try {
            return await navigator.serviceWorker.register(SW_PATH, { scope: '/', updateViaCache: 'none' });
        } catch (error) {
            console.warn('[stmd-settings] Service Worker 注册失败（不影响正常使用）', error?.message || error);
            return null;
        }
    })().finally(() => { registering = null; });
    return registering;
}

/** 面板用：读缓存元信息（存的是哪一份、多少字节、什么时候存的）。 */
async function cacheInfo() {
    try {
        const names = await caches.keys();
        const name = names.find((item) => item.startsWith(CACHE_PREFIX));
        if (!name) return null;
        const cache = await caches.open(name);
        const response = await cache.match(CACHE_KEY);
        if (!response) return null;
        return {
            at: Number(response.headers.get('x-stmd-at')) || 0,
            bytes: Number(response.headers.get('x-stmd-bytes')) || 0,
            hash: response.headers.get('x-stmd-hash') || '',
        };
    } catch {
        return null;
    }
}

export const SettingsPersist = {
    enabled,
    setEnabled,
    status,
    init,
    isSupported: supported,
};

function setEnabled(on) {
    try {
        localStorage.setItem(ENABLED_KEY, on ? '1' : '0');
    } catch { /* 隐私模式 */ }
    // 开关只改「用户意愿」，真正挂载/卸载由 FeatureHost 统一决定（没后端就不注册）
    return FeatureHost.applyFeatures();
}

async function status() {
    const result = {
        supported: supported(),
        enabled: enabled(),
        registered: false,
        cached: null,
        backend: Backend.available(MIN_BACKEND),
        backendVersion: Backend.version(),
    };
    if (result.supported) {
        const registration = await findRegistration();
        result.registered = Boolean(registration);
        result.cached = await cacheInfo();
    }
    return result;
}

function init() {
    if (!enabled()) return removeAll();
    if (!Backend.available(MIN_BACKEND)) return null;
    return ensureRegistered();
}


// 有后端（>=0.8.14，提供 /settings/hash 与 /sw.js）且用户开启时，才注册 Service Worker。
FeatureHost.registerFeature({
    id: 'settingsPersist',
    needs: { minVersion: MIN_BACKEND, cap: 'settingsCache' },
    isEnabled: () => enabled(),
    mount: () => ensureRegistered(),
    unmount: () => removeAll(),
});
