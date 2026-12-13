/**
 * 保存设置压缩：/api/settings/save 每次都是 ~4.5 MB 整包上传，跨境链路上一次 4~30 秒。
 * 这份 JSON 压缩率极高（实测 ~10:1），gzip 后只剩几百 KB。
 *
 * 酒馆的 express.json() 默认 inflate:true，能直接收 Content-Encoding: gzip 的请求体，
 * 所以服务端一行都不用改；压缩失败 / 服务端不认 / 返回非 2xx 都自动退回明文重发一次。
 *
 * 开关：localStorage['stmd.savegzip.enabled']（默认开，设成 '0' 关）。
 */
const ENABLED_KEY = 'stmd.savegzip.enabled';
const MIN_BYTES = 256 * 1024; // 小包不值得压（压缩本身也要 CPU）
const SAVE_RE = /\/api\/settings\/save(\?|$)/;

let installed = false;

export const SaveGzip = {
    enabled() {
        try {
            return localStorage.getItem(ENABLED_KEY) !== '0';
        } catch {
            return true;
        }
    },

    setEnabled(on) {
        try { localStorage.setItem(ENABLED_KEY, on ? '1' : '0'); } catch { /* ignore */ }
    },

    init() {
        if (installed) return;
        installed = true;
        // 没有 CompressionStream（老 Safari / 非安全上下文）就什么都不做
        if (typeof CompressionStream !== 'function') return;

        const original = window.fetch.bind(window);
        window.fetch = async (input, init = {}) => {
            try {
                const url = typeof input === 'string' ? input : input?.url;
                const method = String(init?.method || (input?.method) || 'GET').toUpperCase();
                const body = init?.body;
                if (!this.enabled() || method !== 'POST' || !url || !SAVE_RE.test(url)) return original(input, init);
                if (typeof body !== 'string' || body.length < MIN_BYTES) return original(input, init);

                const compressed = await gzip(body);
                // 压缩率不好就别发（例如内容里有大段 base64）
                if (compressed.byteLength > body.length * 0.8) return original(input, init);

                const headers = new Headers(init.headers || {});
                headers.set('Content-Encoding', 'gzip');
                const started = Date.now();
                const response = await original(url, { ...init, headers, body: compressed });
                if (!response.ok) {
                    // 服务端不认 gzip / 写入失败：退回明文再发一次，宁可慢也不能丢保存
                    console.warn('[stmd-save] gzip 保存失败（' + response.status + '），改用明文重发');
                    return original(input, init);
                }
                console.debug('[stmd-save] ' + Math.round(body.length / 1024) + ' KB → '
                    + Math.round(compressed.byteLength / 1024) + ' KB，' + (Date.now() - started) + ' ms');
                return response;
            } catch (error) {
                // 压缩或发送异常：一定退回原始请求
                try {
                    console.warn('[stmd-save] gzip 保存异常，回退明文：' + (error?.message || error));
                } catch { /* ignore */ }
                return original(input, init);
            }
        };
    },
};

async function gzip(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
