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

function formatBytes(bytes) {
    if (!bytes) return '0 B';
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
    return `${Math.round(bytes / 1024)} KB`;
}

function formatAge(at) {
    if (!at) return '未知';
    const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
    if (minutes < 1) return '刚刚';
    if (minutes < 60) return `${minutes} 分钟前`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.round(hours / 24)} 天前`;
}

export const SettingsPersist = {
    enabled,
    setEnabled,
    status,
    init,
    renderHtml,
    bind,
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

function renderHtml() {
    return `
                            <div class="stmd-patch" id="stmd_settings_persist" style="margin-top: 10px;">
                                <div class="stmd-patch-head">
                                    <span class="stmd-patch-title">设置跨会话复用</span>
                                    <span class="stmd-beta-chip" data-tone="idle" id="stmd_settings_persist_state">检测中…</span>
                                </div>
                                <div class="stmd-beta-line">酒馆每次冷启动都整包拉一次设置（线上 gzip 后约 0.92 MB）。开启后由后台核对「内容指纹」：没变就直接用上次的缓存，变了才重新下载。指纹按 settings.json + 各预设目录 + 酒馆源码算，多设备/升级酒馆都会自动失效。</div>
                                <label class="checkbox_label"><input type="checkbox" id="stmd_settings_persist_toggle"><span>开启（需要 https 或 localhost）</span></label>
                                <div class="stmd-beta-line" id="stmd_settings_persist_note"></div>
                            </div>`;
}

function bind() {
    const root = document.getElementById('stmd_settings_persist');
    if (!root || root.dataset.bound === '1') return;
    root.dataset.bound = '1';

    const toggle = root.querySelector('#stmd_settings_persist_toggle');
    const chip = root.querySelector('#stmd_settings_persist_state');
    const note = root.querySelector('#stmd_settings_persist_note');
    let attempts = 0;

    const sync = async () => {
        const info = await status();
        const backendOk = info.backend;
        const pureFrontend = Backend.mode() !== 'installed';
        if (toggle) {
            toggle.checked = (pureFrontend || !backendOk) ? false : info.enabled;
            toggle.disabled = pureFrontend || !info.supported || !backendOk;
        }
        if (chip) {
            const text = !info.supported ? '不可用'
                : (pureFrontend ? '未安装（纯前端）'
                    : (!backendOk ? '后端不可用'
                        : (!info.enabled ? '已关闭'
                            : (info.registered ? '已开启' : '注册中…'))));
            chip.textContent = text;
            chip.dataset.tone = (!info.supported || !backendOk) ? 'off'
                : (info.enabled && info.registered ? 'ok' : (info.enabled ? 'warn' : 'off'));
        }
        // 注册是异步的（面板可能比 SW 先就绪）：没就绪就隔一会儿再看几次，别让卡片一直显示「未就绪」
        if (backendOk && info.enabled && info.supported && !info.registered && attempts < 6) {
            // 面板探测事件可能发生在 bind 之前：这里自己补一次注册（幂等）
            if (attempts === 0) void ensureRegistered();
            attempts += 1;
            setTimeout(() => void sync(), 1500);
        }
        if (!note) return;
        if (pureFrontend) {
            note.textContent = '后端功能已全部关闭：不探测、不发请求、不注册 SW。要启用它，先勾选「测试中 → 这台机器装了后端扩展」。';
            return;
        }
        if (!info.supported) {
            note.textContent = '当前不是安全上下文（需要 https 或 localhost），浏览器不允许注册 Service Worker，这个功能在本页不可用。';
        } else if (!backendOk) {
            const state = Backend.state();
            if (info.backendVersion) {
                note.textContent = `后端版本过旧（${info.backendVersion}）：这个功能需要 0.8.14 起。更新后端后刷新一次即可。`;
            } else if (state.result === 'missing') {
                note.textContent = '后端不可用（没装，或插件没挂载）。这个功能需要后端 0.8.14 起：装好后打开「测试中」点一次「重新检测」即可（不点的话最多一天后自动发现）。';
            } else if (state.result === 'error') {
                note.textContent = '后端暂时不可达（网络或服务没起来）：不影响前端使用，恢复后刷新一次即可。';
            } else {
                note.textContent = '还没查过后端：稍等或打开「测试中」点一次「重新检测」。';
            }
        } else if (!info.enabled) {
            note.textContent = '已关闭：每次启动都会真下载整份设置。';
        } else if (!info.registered) {
            note.textContent = '正在注册 Service Worker…（首次或更新后需要一次页面加载才完全生效）';
        } else if (info.cached) {
            note.textContent = `已开启：缓存了 ${formatBytes(info.cached.bytes)}（${formatAge(info.cached.at)}存的）。下次启动指纹一致就直接用它。`;
        } else {
            note.textContent = '已开启：还没有缓存，本页这次启动会正常下载并顺手存下来。';
        }
    };

    if (toggle) {
        toggle.addEventListener('change', async () => {
            setEnabled(toggle.checked);
            await sync();
        });
    }
    // 面板探测到后端（或标记为不存在）时，卡片要跟着变，而不是停在「检测中/未就绪」
    document.addEventListener('stmd:backend', () => {
        void sync();
        if (Backend.available(MIN_BACKEND)) void ensureRegistered();
    });
    void sync();
}

// 有后端（>=0.8.14，提供 /settings/hash 与 /sw.js）且用户开启时，才注册 Service Worker。
FeatureHost.registerFeature({
    id: 'settingsPersist',
    needs: { minVersion: MIN_BACKEND, cap: 'settingsCache' },
    isEnabled: () => enabled(),
    mount: () => ensureRegistered(),
    unmount: () => removeAll(),
});
