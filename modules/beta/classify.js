/** 探测结果分类：把 HTTP 状态码 / 响应体翻译成界面状态。纯函数，可单测。 */
/** 探测请求的超时：后端第一次 /status 要跑一次脚本（1–2 秒），弱网下再叠加往返，
 *  3 秒太紧（会「响应头到了、body 没读完」被 abort，看起来像后端不认）。手机弱网/首屏
 *  还在下载时 8 秒也会误杀，改成 12 秒；探测本身已经限流，不会一次堆十几个。 */
export const PROBE_TIMEOUT_MS = 12000;

/** 把 "1.2.3" 拆成数字数组，非数字段按 0。 */
export const parseVersion = (value) => String(value ?? '')
    .split('.')
    .map((part) => parseInt(part, 10) || 0);

/** 纯函数：candidate 是否 >= 要求版本。导出给自测用。 */
export function versionAtLeast(candidate, required) {
    const a = parseVersion(candidate);
    const b = parseVersion(required);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
        const diff = (a[i] || 0) - (b[i] || 0);
        if (diff !== 0) return diff > 0;
    }
    return true;
}

/**
 * 纯函数：只看 HTTP 层。把「后端根本不在」和「后端坏了」分开——
 * 前者是绝大多数用户的情况，界面上不该出现任何红色/报错感。
 */
export function classifyHttp(status) {
    if (status === 0) return { state: 'offline' };
    if (status === 404) return { state: 'missing' };
    if (status === 401 || status === 403) return { state: 'auth', status };
    if (status >= 500) return { state: 'error', status };
    if (status !== 200) return { state: 'error', status };
    return { state: 'ok', status };
}

/**
 * 兼容旧自测：酒馆插件约定 200 + { ok:true, version } 的探测体。
 * 只对声明了 minVersion 的功能生效；没有 version 的功能由各自的 interpret 判断。
 */
export function classifyProbe(status, body, minVersion = '1.0.0') {
    const http = classifyHttp(status);
    if (http.state !== 'ok') return http;
    if (!body || body.ok !== true) return { state: 'bad', status };
    if (minVersion) {
        const version = String(body.version || '');
        if (!versionAtLeast(version, minVersion)) return { state: 'old', version };
        return { state: 'ready', version };
    }
    return { state: 'ready' };
}
