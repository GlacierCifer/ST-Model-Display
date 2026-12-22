// Update helper for this extension.
//
// SillyTavern already exposes the git plumbing the extension manager uses, so
// the button only has to compare versions and call it. When the normal update
// fails (usually because the folder has local edits), "clean reinstall" deletes
// the folder and clones it again, which also throws away any accumulated junk.

import { debug } from './util.js';
import { requestHeaders } from './shared/request-headers.js';
import { extensionRoot } from './shared/extension-root.js';
import { t } from './shared/messages.js';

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
        return t('updater.csrfError');
    }
    const text = await response.text().catch(() => '');
    if (text.trimStart().startsWith('<')) {
        return t('updater.errorPage', { status: response.status });
    }
    return text.trim().slice(0, 200) || t('updater.httpError', { status: response.status, path });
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
        return new URL('manifest.json', extensionRoot()).href;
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

    /**
     * 拉仓库里的纯文本文件（CHANGELOG 等）：先 GitHub API（无 CDN、永远新鲜），
     * 失败再退回 raw。抄酒馆助手的思路——它用 GitLab 的仓库接口拿 manifest/CHANGELOG，
     * 所以我们用 GitHub 对应的接口。
     */
    async fetchText(path) {
        const { owner, repo, branch } = this;
        try {
            const response = await fetch(
                `https://api.github.com/repos/${owner}/${repo}/contents/${path}?ref=${branch}`,
                { cache: 'no-store' },
            );
            if (response.ok) {
                const body = await response.json();
                if (body && body.encoding === 'base64' && typeof body.content === 'string') {
                    const binary = atob(body.content.replace(/\s/g, ''));
                    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
                    return new TextDecoder().decode(bytes);
                }
            }
        } catch { /* 落 raw */ }
        const response = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${path}`, { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.text();
    },

    /**
     * 从 CHANGELOG 里切出「本地版本 → 最新版本」之间的段落。
     * 约定：每个版本标题是 `## x.y.z`。切不出来就返回空串，由调用方退回兜底话术。
     */
    parseChangelog(text, local, remote) {
        if (!text) return '';
        const marks = [...String(text).matchAll(/^##\s+(\d+\.\d+\.\d+)/gm)]
            .map((match) => ({ version: match[1], index: match.index }));
        if (!marks.length) return '';
        const startIdx = marks.findIndex((item) => item.version === remote);
        if (startIdx < 0) return '';
        const endIdx = marks.findIndex((item) => item.version === local);
        // 本地就是最新：没有「之间」的段落可展示
        if (endIdx === startIdx) return '';
        const start = marks[startIdx].index;
        const end = endIdx > startIdx ? marks[endIdx].index : text.length;
        return String(text).slice(start, end).trim();
    },

    /** 更新前展示用：切出来的段落，太长就截断。 */
    async changelogPreview(local, remote, maxChars = 1400) {
        const text = await this.fetchText('CHANGELOG.md');
        const section = this.parseChangelog(text, local, remote);
        if (!section) return '';
        return section.length > maxChars ? section.slice(0, maxChars) + t('updater.changelogMore') : section;
    },

    /**
     * 用酒馆自己的「检查扩展版本」接口：扩展页面显示哪些能更新，就是这个接口算的。
     * POST /api/extensions/version → { isUpToDate, remoteUrl, currentCommitHash, currentBranchName }
     *
     * 好处：判断在**服务端**做（git fetch origin + 比对），不经过任何 CDN，
     * 也不受浏览器网络影响；我们不用自己维护镜像/缓存逻辑。
     * 老版本酒馆没有这个接口时会抛错，调用方退回浏览器侧的探测。
     */
    async serverVersionCheck() {
        const response = await fetch('/api/extensions/version', {
            method: 'POST',
            headers: await requestHeaders(),
            body: JSON.stringify({ extensionName: this.extensionName, global: false }),
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
    },

    /** CHANGELOG 里最新的版本号（第一个 `## x.y.z`）。 */
    latestVersionFromChangelog(text) {
        const match = /^##\s+(\d+\.\d+\.\d+)/m.exec(String(text || ''));
        return match ? match[1] : null;
    },

    /** 拉一次 CHANGELOG，同时给出「最新版本号」和「本地 → 最新 的段落」。 */
    async changelogFor(local) {
        const text = await this.fetchText('CHANGELOG.md');
        const latest = this.latestVersionFromChangelog(text);
        const preview = latest ? this.parseChangelog(text, local, latest) : '';
        return { latest, preview, text };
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
            throw new Error(t('updater.deleteFailed', { message: error.message }));
        }
        // 目录已经被删掉了：克隆失败不能让扩展就那么消失，重试一次再明确报错
        try {
            await this.post('install', { url: this.repoUrl, global: false });
        } catch (first) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            try {
                await this.post('install', { url: this.repoUrl, global: false });
            } catch (second) {
                throw new Error(t('updater.reinstallFailed', {
                    message: second.message || first.message,
                    url: this.repoUrl,
                }));
            }
        }
        return true;
    },


    /** Removes small per-session leftovers this extension keeps. */
    cleanupLocalState() {
        try {
            Object.keys(sessionStorage)
                .filter(key => key.startsWith('stmd.'))
                .forEach(key => sessionStorage.removeItem(key));
        } catch { /* ignore */ }
    },
};
