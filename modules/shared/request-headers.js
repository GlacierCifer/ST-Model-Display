/**
 * 酒馆写接口的请求头（含 CSRF 令牌）。
 *
 * 酒馆从 1.12 起给所有写接口加了 CSRF 校验：请求头里没有 `X-CSRF-Token` 一律 403，
 * 而且响应体是一整页 HTML 错误页。以前这里赌 `globalThis.getRequestHeaders`——
 * 酒馆从没把那个函数挂到全局（它是 `/script.js` 的模块导出），于是令牌永远缺席。
 * 令牌改从酒馆自己的 `/csrf-token` 取：和前端首屏初始化用的是同一个接口。
 *
 * 1.10.2 之前在 `Updater.js` 里，测试中分组也要用，于是挪到这里共用一份。
 */
export async function requestHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    try {
        const response = await fetch('/csrf-token', { cache: 'no-store' });
        if (response.ok) {
            const { token } = await response.json();
            if (token) headers['X-CSRF-Token'] = token;
        }
    } catch { /* 取不到就照旧发，让服务端说明原因 */ }
    return headers;
}
