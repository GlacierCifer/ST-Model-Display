/**
 * 保存设置压缩：/api/settings/save 每次都是 ~4.5 MB 整包上传，跨境链路上一次 4~30 秒。
 * 这份 JSON 压缩率极高（实测 ~10:1），gzip 后只剩几百 KB。
 *
 * 酒馆的 express.json() 默认 inflate:true，能直接收 Content-Encoding: gzip 的请求体，
 * 所以服务端一行都不用改；压缩失败 / 服务端不认 / 返回非 2xx 都自动退回明文重发一次。
 *
 * 开关：localStorage['stmd.savegzip.enabled']（默认开，设成 '0' 关）。
 */
import { isLocalPage } from './shared/net.js';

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
        if (on) this.init();
    },

    init() {
        if (installed) return;
        installed = true;
        // 没有 CompressionStream（老 Safari / 非安全上下文）就什么都不做
        if (typeof CompressionStream !== 'function') return;
        // 本机 / 内网地址：带宽不值钱，而且本地服务的中间层不一定认请求体 gzip。
        // 参考插件（ST-BaiBai-Tools）也是这么做的：内网一律不压缩保存，保持原生请求。
        if (isLocalPage()) {
            try { window.__stmdSaveGzipActive = false; } catch { /* ignore */ }
            console.debug('[stmd-save] 本机/内网地址：不接管保存请求（保持原生）');
            return;
        }

        const original = window.fetch.bind(window);
        // 压缩过一次失败就不再尝试：避免每次保存都「先 gzip 再明文」双发一遍
        let gzipBroken = false;
        window.fetch = async (input, init = {}) => {
            try {
                const url = typeof input === 'string' ? input : /** @type {Request} */ (input)?.url;
                const method = String(init?.method || /** @type {Request} */ (input)?.method || 'GET').toUpperCase();
                const body = init?.body;
                if (!this.enabled() || gzipBroken || method !== 'POST' || !url || !SAVE_RE.test(url)) return original(input, init);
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
                    gzipBroken = true;
                    recordSave({ status: response.status, gzip: true, bytes: body.length, error: 'gzip-not-ok' });
                    // 「用不了就自动关」：服务端不认 gzip，就把这个开关落回关闭，别让它一直假装开着
                    this.setEnabled(false);
                    console.warn('[stmd-save] gzip 保存失败（' + response.status + '），改用明文重发，并自动关闭「保存设置压缩」');
                    return original(input, init);
                }
                recordSave({ status: response.status, gzip: true, bytes: body.length, error: '' });
                console.debug('[stmd-save] ' + Math.round(body.length / 1024) + ' KB → '
                    + Math.round(compressed.byteLength / 1024) + ' KB，' + (Date.now() - started) + ' ms');
                return response;
            } catch (error) {
                // 压缩或发送异常：一定退回原始请求
                gzipBroken = true;
                recordSave({ status: 0, gzip: true, bytes: 0, error: String(error?.message || error) });
                try {
                    console.warn('[stmd-save] gzip 保存异常，回退明文：' + (error?.message || error));
                } catch { /* ignore */ }
                return original(input, init);
            }
        };
    },
};

/** 最近一次保存诊断：出问题时让用户贴这一行就够（不包含设置内容）。 */
function recordSave(info) {
    try {
        window.__stmdLastSave = { at: new Date().toISOString(), ...info };
    } catch { /* ignore */ }
}

async function gzip(text) {
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
