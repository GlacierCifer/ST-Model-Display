/**
 * 「刷新页面缓存」：把页面引用的同源脚本 / 样式强制重新验证一遍，再 reload。
 *
 * 背景：酒馆静态文件带 `Cache-Control: public, max-age=60, stale-while-revalidate=86400`
 * （实测 /script.js）。被物化的补丁更新完，如果 60 秒内只是普通刷新，浏览器可能还在用
 * 旧 script.js —— 就是「更新了但看不到效果」。JS 没有清空浏览器 HTTP 缓存的 API，
 * 但可以用 fetch(url, { cache: 'reload' }) 让浏览器立刻回源校验（ETag / Last-Modified），
 * 随后的 reload 就会用新文件。
 */

/** 就算这次页面里没加载到，也值得强制校验的入口文件。 */
const ALWAYS = ['/index.html', '/script.js', '/style.css', '/login.html'];

/**
 * 重新验证当前页面的静态资源（同源 js/css/html）。全部失败也继续（最差等于普通刷新）。
 * @returns {Promise<void>}
 */
export async function revalidatePageCache() {
    const urls = new Set();
    try {
        for (const path of ALWAYS) urls.add(new URL(path, location.href).href);
    } catch { /* ignore */ }
    try {
        for (const entry of performance.getEntriesByType('resource')) {
            let url;
            try { url = new URL(entry.name); } catch { continue; }
            if (url.origin !== location.origin) continue;
            if (url.pathname.startsWith('/api/')) continue; // 插件 API 不受 HTTP 静态缓存影响
            if (!/\.(?:m?js|css|html?)$/i.test(url.pathname)) continue;
            urls.add(url.origin + url.pathname + url.search);
        }
    } catch { /* ignore */ }

    // 一次最多 6 个并发（浏览器同域连接数上限），避免把弱网挤爆
    const list = [...urls];
    for (let i = 0; i < list.length; i += 6) {
        await Promise.all(list.slice(i, i + 6).map(async (url) => {
            try {
                await fetch(url, { cache: 'reload', credentials: 'same-origin' });
            } catch { /* 单个失败不影响其它 */ }
        }));
    }

    // Cache Storage 是另一套（设置持久化 SW 用的 stmd-settings-*），按 hash 判断一般不会打架；
    // 让用户点「刷新缓存」时一起清掉，下次重新校验。其它名字的缓存不是我们建的，不动。
    try {
        if (globalThis.caches) {
            for (const name of await caches.keys()) {
                if (name.startsWith('stmd-settings-')) await caches.delete(name);
            }
        }
    } catch { /* ignore */ }
    try {
        const registrations = await navigator.serviceWorker?.getRegistrations?.() || [];
        await Promise.all(registrations.map((reg) => reg.update().catch(() => {})));
    } catch { /* ignore */ }
}

/**
 * 刷新页面缓存并重新加载（用于更新完成后的「立即刷新」、版本号旁的刷新按钮选了缓存刷新）。
 * @param {{onStart?: () => void}} [options]
 */
export async function reloadWithCacheRefresh(options = {}) {
    try { options.onStart?.(); } catch { /* ignore */ }
    await revalidatePageCache();
    location.reload();
}
