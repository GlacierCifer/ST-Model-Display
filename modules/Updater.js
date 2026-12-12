// Update helper for this extension.
//
// SillyTavern already exposes the git plumbing the extension manager uses, so
// the button only has to compare versions and call it. When the normal update
// fails (usually because the folder has local edits), "clean reinstall" deletes
// the folder and clones it again, which also throws away any accumulated junk.

import { escapeHtml, debug } from './util.js';
import { requestHeaders } from './shared/request-headers.js';

const OWNER = 'GlacierCifer';
const REPO = 'ST-Model-Display';
const BRANCH = 'main';

const parse = (value) => String(value || '')
    .split('.')
    .map(part => parseInt(part, 10) || 0);

const isNewer = (candidate, current) => {
    const a = parse(candidate);
    const b = parse(current);
    const length = Math.max(a.length, b.length);
    for (let i = 0; i < length; i += 1) {
        const diff = (a[i] || 0) - (b[i] || 0);
        if (diff !== 0) return diff > 0;
    }
    return false;
};

/**
 * 多个镜像报的版本号里取最高的。
 * 镜像都有 CDN 缓存，刚发版时常见的状态是「一个已经是新版、另一个还停在上一版」；
 * 按「第一个拿到响应的就用」会在旧的那个上误判成已是最新。
 */
export const pickHighestVersion = (versions) => {
    let best = null;
    for (const version of versions || []) {
        if (!version) continue;
        if (!best || isNewer(version, best)) best = version;
    }
    return best;
};

function directoryName() {
    try {
        const parts = new URL(import.meta.url).pathname.split('/').filter(Boolean);
        const index = parts.indexOf('third-party');
        if (index !== -1 && parts[index + 1]) return parts[index + 1];
    } catch { /* fall through */ }
    return REPO;
}


/**
 * 把服务端的失败翻译成人话。酒馆回 HTML 错误页时，别把整页塞进 toast。
 */
async function describeFailure(path, response) {
    if (response.status === 403) {
        return '酒馆的安全校验没通过（CSRF），请刷新页面后再试；仍然失败就到「扩展」页手动更新。';
    }
    const text = await response.text().catch(() => '');
    if (text.trimStart().startsWith('<')) {
        return `酒馆返回了错误页（HTTP ${response.status}），请刷新页面后再试。`;
    }
    return text.trim().slice(0, 200) || `HTTP ${response.status}（${path}）`;
}

export const UpdaterModule = {
    name: 'stmd_updater',
    owner: OWNER,
    repo: REPO,
    branch: BRANCH,

    get extensionName() {
        return directoryName();
    },

    get localManifestUrl() {
        return new URL('../manifest.json', import.meta.url).href;
    },

    /**
     * Mirrors used for the version check (read-only, no account needed).
     * jsDelivr 的各个域名是各自独立的缓存，刷新时间能差出好几个版本（实测同一时刻
     * gcore 1.9.25 / cdn 1.9.26 / fastly 1.9.27、raw 1.9.27），所以多问几个域名；
     * raw 没有 CDN 缓存，放在最后当兜底。
     */
    get manifestSources() {
        const { owner, repo, branch } = this;
        return [
            `https://gcore.jsdelivr.net/gh/${owner}/${repo}@${branch}/manifest.json`,
            `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/manifest.json`,
            `https://fastly.jsdelivr.net/gh/${owner}/${repo}@${branch}/manifest.json`,
            `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/manifest.json`,
        ];
    },

    /**
     * GitHub API 源：不走 CDN，内容永远是最新的。
     * 实测 jsDelivr 的 gcore 域名会对 `@main` 缓存很久，而且 `?t=时间戳` 击不穿
     * （换 commit 路径才会换缓存条目），所以当 CDN 全被缓存/被墙时，
     * 靠这个源才能拿到真实版本。
     * 未登录 API 每小时 60 次，按钮点一下的用量完全够。
     */
    get apiSource() {
        const { owner, repo, branch } = this;
        return `https://api.github.com/repos/${owner}/${repo}/contents/manifest.json?ref=${branch}`;
    },

    get remoteManifestUrl() {
        return this.manifestSources[this.manifestSources.length - 1];
    },

    get repoUrl() {
        return `https://github.com/${this.owner}/${this.repo}`;
    },

    async localVersion() {
        try {
            const response = await fetch(this.localManifestUrl, { cache: 'no-store' });
            if (!response.ok) return null;
            const manifest = await response.json();
            return manifest.version || null;
        } catch {
            return null;
        }
    },

    /** 一个 URL 取 manifest：普通镜像直接是 JSON，GitHub API 是 base64 包了一层。 */
    async fetchManifest(url) {
        const response = await fetch(url, { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const body = await response.json();
        if (body && body.encoding === 'base64' && typeof body.content === 'string') {
            const binary = atob(body.content.replace(/\s/g, ''));
            const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
            return JSON.parse(new TextDecoder().decode(bytes));
        }
        return body;
    },

    /**
     * 所有源并行问一遍，取最高的版本号，并且**把每个源的结果都带出来**。
     * 带上明细是为了排障：下次再出现「说已是最新」，能直接看出是缓存旧了还是全没通，
     * 不用猜。
     */
    async remoteVersions() {
        const urls = [...this.manifestSources, this.apiSource];
        const results = await Promise.all(urls.map(async (url) => {
            try {
                const manifest = await this.fetchManifest(url);
                return { url, version: manifest?.version || null };
            } catch (error) {
                return { url, version: null, error: String(error?.message || error) };
            }
        }));
        const okVersions = results.filter((item) => item.version).map((item) => item.version);
        return {
            best: pickHighestVersion(okVersions),
            results,
            okCount: okVersions.length,
            total: urls.length,
        };
    },

    async remoteVersion() {
        return (await this.remoteVersions()).best;
    },

    async check() {
        const [local, remoteInfo] = await Promise.all([this.localVersion(), this.remoteVersions()]);
        const remote = remoteInfo.best;
        return {
            local,
            remote,
            hasUpdate: Boolean(local && remote && isNewer(remote, local)),
            unknown: !local || !remote,
            sources: remoteInfo.results,
            okCount: remoteInfo.okCount,
            total: remoteInfo.total,
        };
    },

    async post(path, body) {
        const response = await fetch(`/api/extensions/${path}`, {
            method: 'POST',
            headers: await requestHeaders(),
            body: JSON.stringify(body),
        });
        if (!response.ok) throw new Error(await describeFailure(path, response));
        return true;
    },

    /** Normal git pull, the same call the extension manager makes. */
    update() {
        return this.post('update', { extensionName: this.extensionName, global: false });
    },

    /** Delete + clone again: clears local edits and any accumulated leftovers. */
    async reinstall() {
        try {
            await this.post('delete', { extensionName: this.extensionName, global: false });
        } catch (error) {
            // 删除失败时目录还在，直接说清楚，别把原始错误甩到最外层
            throw new Error(`删除扩展目录失败：${error.message}`);
        }
        // 目录已经被删掉了：克隆失败不能让扩展就那么消失，重试一次再明确报错
        try {
            await this.post('install', { url: this.repoUrl, global: false });
        } catch (first) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            try {
                await this.post('install', { url: this.repoUrl, global: false });
            } catch (second) {
                throw new Error(
                    `扩展目录已删除，重新克隆失败：${second.message || first.message}
` +
                    `请到「扩展」页手动安装：${this.repoUrl}`
                );
            }
        }
        return true;
    },

    /**
     * After a successful update: optionally ask the user whether to reload now.
     * The manifest decides — releases that need a refresh set `postUpdate`.
     */
    async promptAfterUpdate() {
        let manifest = null;
        try {
            const response = await fetch(this.localManifestUrl, { cache: 'no-store' });
            manifest = await response.json();
        } catch {
            // no manifest: just reload like before
        }
        const version = manifest?.version || '';
        const info = manifest?.postUpdate;

        if (!info || info.notify === false) {
            location.reload();
            return;
        }

        const seenKey = `stmd.updateNotice.${version}`;
        if (version && localStorage.getItem(seenKey) === '1') {
            location.reload();
            return;
        }

        const lines = [
            info.message || '更新已完成。',
            info.reload === false ? '' : '刷新页面后新功能才会生效。',
            '如果刷新后界面仍是旧的，请强制刷新页面，或在 App 里点「清缓存」再试。',
        ].filter(Boolean);
        const html = `<h3>已更新到 v${version}</h3><p>${lines.map(line => escapeHtml(line)).join('<br>')}</p>`;

        let result = null;
        try {
            const popup = await import('../../../../popup.js');
            result = await popup.callGenericPopup(html, popup.POPUP_TYPE.CONFIRM, '', {
                okButton: '立即刷新',
                cancelButton: '稍后',
            });
        } catch {
            result = window.confirm(`已更新到 v${version}\n\n${lines.join('\n')}\n\n现在刷新吗？`) ? 1 : 0;
        }

        if (version) {
            localStorage.setItem(seenKey, '1');
            // 已经在这里看过说明了：刷新后别再让 notifyIfUpdated 弹一遍同样的内容
            localStorage.setItem('stmd.seenVersion', version);
        }
        if (result === 1) location.reload();
    },

    /** Removes small per-session leftovers this extension keeps. */
    cleanupLocalState() {
        try {
            Object.keys(sessionStorage)
                .filter(key => key.startsWith('stmd.'))
                .forEach(key => sessionStorage.removeItem(key));
        } catch { /* ignore */ }
    },

    /**
     * 更新提示的兜底。
     * manifest 里的 postUpdate 不是酒馆的标准字段：从「扩展管理器」更新时酒馆不会读它，
     * 于是面板里那段更新说明就没人看了。这里用「记住上次看到的版本」补一次轻提示；
     * 首次安装只记版本、不打扰。
     */
    async notifyIfUpdated() {
        try {
            const response = await fetch(this.localManifestUrl, { cache: 'no-store' });
            if (!response.ok) return;
            const manifest = await response.json();
            const version = manifest?.version;
            if (!version) return;
            const key = 'stmd.seenVersion';
            const seen = localStorage.getItem(key);
            if (!seen) { localStorage.setItem(key, version); return; }   // 首次安装
            if (seen === version) return;
            localStorage.setItem(key, version);
            const text = manifest?.postUpdate?.message || `已更新到 v${version}`;
            const toast = window.toastr;
            if (toast && typeof toast.info === 'function') {
                toast.info(text, '小美化集已更新', { timeOut: 8000, extendedTimeOut: 4000 });
            } else {
                debug('', text);
            }
        } catch { /* 拿不到 manifest 就算了，不打扰 */ }
    },
};
