/** 判断 hostname 是不是本机/内网：这些环境下不该做「省流量」类的改写（本地/局域网带宽本来就不值钱）。 */
export function isLocalOrPrivateHost(hostname) {
    const host = String(hostname || '').trim().toLowerCase();
    if (!host) return false;
    if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
    if (/(^|\.)local$/.test(host) || /(^|\.)lan$/.test(host)) return true;
    if (/^127\./.test(host)) return true;
    if (/^10\./.test(host)) return true;
    if (/^192\.168\./.test(host)) return true;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
    if (/^169\.254\./.test(host)) return true;
    return false;
}

/** 当前页面的 hostname 是不是内网/本机（Node 测试环境没有 location → false）。 */
export function isLocalPage() {
    try {
        return isLocalOrPrivateHost(globalThis.location?.hostname);
    } catch {
        return false;
    }
}
