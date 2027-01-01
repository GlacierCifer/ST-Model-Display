/**
 * 「测试中」：依赖自建后端的功能。
 *
 * 本文件只做编排：探测、挂载、动作执行、重启等待。具体内容分在 beta/ 下：
 *   constants.js  状态文案、安装指引、超时/轮询参数
 *   classify.js   HTTP/响应体 → 界面状态（纯函数，可单测）
 *   features.js   功能清单（每条自带 interpret / effect / formatResult）
 *   panels.js     需要自定义 UI 的三个面板（去重 / 扩展清理 / iOS 修复）
 *   render.js     面板 HTML 生成（纯函数，不碰 DOM）
 *
 * 行为约定（新增后端功能照这个来）：
 *   1. 只有用户展开「测试中」时才发探测请求，一次会话最多一次（除非点「重新检测」）；
 *   2. 探测失败只写 debug 日志：不 toast、不 console.error、不自动重试；
 *   3. 没通过探测：开关 disabled、面板不渲染、不发任何业务请求；
 *   4. 通过探测也只是「可用」，功能默认关闭，用户勾选后才挂载；
 *   5. 运行中一旦后端消失（404/网络错），立刻退回「不可用」，不反复重试。
 */
import { debug, escapeHtml } from './util.js';
import { requestHeaders } from './shared/request-headers.js';
import { t } from './shared/messages.js';
import {
    INSTALL_COMMAND, installCommandAndroid, INSTALL_COMMAND_WINDOWS, INSTALL_COMMAND_MANUAL, STATE_TEXT,
    INSTALL_ONECLICK_COMMAND, installOneclickCommandAndroid, INSTALL_ONECLICK_COMMAND_WINDOWS,
    RESTART_GRACE_MS, RESTART_MAX_POLLS, RESTART_POLL_MS,
} from './beta/constants.js';
import { PROBE_TIMEOUT_MS, classifyHttp, classifyProbe } from './beta/classify.js';
import { BETA_FEATURES } from './beta/features.js';
import { featureRowHtml, tabsHtml, guideHtml, panelHtml } from './beta/render.js';
import { patchText } from './beta/patch-text.js';
import { BootModule } from './Boot.js';
import { PerfLog } from './PerfLog.js';
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';
import { reloadWithCacheRefresh } from './CacheRefresh.js';

export { versionAtLeast, classifyHttp, classifyProbe, PROBE_TIMEOUT_MS, parseVersion } from './beta/classify.js';
export { BETA_FEATURES } from './beta/features.js';
export { PATCH_STATUS, EXT_ACTIONS } from './beta/panels.js';

/** 弱网/手机上一次性打十几个探测会互相挤到超时：3 条一批。 */
const PROBE_CONCURRENCY = 3;
/** 更新检查要走 git 网络，放最后，别和首屏探测抢链路。 */
const SLOW_PROBE_IDS = new Set(['selfUpdate', 'tavernUpdate']);

async function probeInBatches(items, limit, worker) {
    const queue = [...items];
    const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
        while (queue.length) {
            const item = queue.shift();
            await worker(item);
        }
    });
    await Promise.all(workers);
}

/**
 * 功能是否被运行环境挡住。
 * - requiresProxy：只有经过本项目的 nginx 反代才生效（比如反代里加的缓存/改写规则）；
 * - requiresDirect：只有直连才有意义（目前没有，留位置）。
 * env 为 null 表示还没检测到，先不拦（检测完会重新判定）。
 */
export function blockedByEnv(feature, env) {
    if (!feature || !env) return '';
    if (feature.requiresProxy && env.viaProxy === false) return t('beta.blockedProxyOnly');
    if (feature.requiresDirect && env.viaProxy === true) return t('beta.blockedDirectOnly');
    return '';
}

/** 更新说明里的 CHANGELOG 小段转排版：只认 ### 小标题、- 列表、粗体和行内代码。 */
function changelogBodyHtml(text) {
    const inline = (value) => escapeHtml(value)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/`([^`\n]+)`/g, '<code>$1</code>');
    return String(text || '').split(/\r?\n/).map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '';
        const heading = trimmed.match(/^#{2,4}\s+(.+)$/);
        if (heading) return `<div class="stmd-beta-update-change-head">${inline(heading[1])}</div>`;
        const item = trimmed.match(/^[-*]\s+(.+)$/);
        if (item) return `<div class="stmd-beta-update-change-item">${inline(item[1])}</div>`;
        return `<div class="stmd-beta-update-change-line">${inline(trimmed)}</div>`;
    }).join('');
}

function updateChanges(value) {
    return Array.isArray(value)
        ? value.filter((item) => item && typeof item === 'object' && item.body)
            .map((item) => ({ title: String(item.title || ''), body: String(item.body) }))
        : [];
}

/**
 * 「显示优化」分组的文案 key。以前直接拿 feature.title 按中文冒号切前缀，
 * 标题本地化后会失效；这里按稳定的功能 id 归类，中文输出保持原来的分组名。
 */
function displayGroupKeyOf(feature) {
    const id = String(feature?.id || '');
    if (id === 'iosPatches') return 'betaRender.groupFix';
    if (id === 'logoPatches') return 'betaRender.groupLogo';
    if (id.startsWith('wi') || id === 'deleteCharWorldbook') return 'betaRender.groupWorldInfo';
    if (id.startsWith('preset')) return 'betaRender.groupPreset';
    if (id.startsWith('regex')) return 'betaRender.groupRegex';
    if (id.startsWith('chat')) return 'betaRender.groupRendering';
    return 'betaRender.groupOther';
}

/** 显示优化的二级分组顺序：修复（iOS）用到的少，放在最后；其余保持原来的分组顺序。 */
const DISPLAY_GROUP_ORDER = [
    'betaRender.groupLogo',
    'betaRender.groupWorldInfo',
    'betaRender.groupPreset',
    'betaRender.groupRegex',
    'betaRender.groupRendering',
    'betaRender.groupOther',
    'betaRender.groupFix',
];
function displayGroupOrderOf(key) {
    const index = DISPLAY_GROUP_ORDER.indexOf(key);
    return index === -1 ? DISPLAY_GROUP_ORDER.length : index;
}

/** 酒馆本体升级的步骤名由后端给中文；按稳定的 step id 取当前语言的文案。 */
function upgradeStepLabel(step) {
    switch (step?.step) {
        case 'withdraw': return t('beta.upgradeStep.withdraw');
        case 'resolve': return t('beta.upgradeStep.resolve');
        case 'fetch': return t('beta.upgradeStep.fetch');
        case 'checkout': return t('beta.upgradeStep.checkout');
        case 'deps': return t('beta.upgradeStep.deps');
        case 'rematerialize': return t('beta.upgradeStep.rematerialize');
        case 'restart': return t('beta.upgradeStep.restart');
        case 'done': return t('beta.upgradeStep.done');
        default: return String(step?.label || '');
    }
}

export const BetaModule = {
    name: 'stmd_beta',

    /**
     * 由 script.js 注入。酒馆把 `extension_settings` / `saveSettingsDebounced`
     * 当模块导出，**不是全局**（1.10.2 之前 Updater 就栽在这上面），
     * 所以这里不能裸用；注入后才能在真实页面里读写设置。
     */
    deps: { extensionSettings: null, saveSettings: null },

    /** 运行时状态：不落盘（每次会话重新探测），避免把「上次能连」当成现在能连。 */
    _state: {},
    _bodies: {},
    _probed: false,
    /** 运行环境：{ viaProxy }；null = 还没探测 */
    _env: null,
    _envPromise: null,
    /** 本轮探测里「同一路径只请求一次」的缓存；只在 probeAll 期间存在，避免动作刷新读到旧响应 */
    _probeRound: null,
    _devtoolsEnabled: false,
    _devtoolsModule: null,
    _devtoolsLoading: null,
    /** 酒馆本体 tag 在后台刷新时，前端自动再查几次，别让用户反复点「重新检查」。 */
    _tavernRecheckTimer: 0,
    _tavernRecheckTries: 0,

    getSettings() {
        const ext = this.deps.extensionSettings;
        if (!ext) return {};
        ext.misc_beautify ||= {};
        ext.misc_beautify.beta ||= {};
        for (const feature of BETA_FEATURES) {
            ext.misc_beautify.beta[feature.id] ||= { enabled: false };
        }
        return ext.misc_beautify.beta;
    },

    saveSettings() {
        try { this.deps.saveSettings?.(); } catch (e) { debug('保存测试中设置失败', e); }
    },

    stateOf(id) {
        return this._state[id] || { state: 'unknown' };
    },

    // ── 渲染 ──────────────────────────────────────────────

    renderSettingsHtml() {
        // 「后端更新」不单列：更新检查跟后端模式一起，有新版时由 renderUpdateUi() 在标题下弹横条。
        // 其余固定行与页签内容按声明顺序生成。
        const pinnedRows = BETA_FEATURES
            .filter((feature) => feature.page === 'pinned' && feature.id !== 'selfUpdate')
            .map((feature) => featureRowHtml(feature))
            .join('');

        // 启动测速：本面板渲染完，script.js 还会同步跑完各模块 init，
        // Boot 用一个 0ms 定时器把「结束时刻」定在那之后，不需要改 script.js 的流程。
        BootModule.init();

        // 三个 page 一次性生成、常驻 DOM，之后只切 hidden/active。
        // 不能切页时重建 innerHTML：那样展开的「?」、开关状态、已挂载的面板都会丢。
        return `
                    <div class="stmd-group" data-group="beta">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span class="stmd-beta-title">
                                <span>${t('beta.name')}</span>
                                <em class="stmd-beta-tag">${t('beta.tag')}</em>
                            </span>
                            <span class="stmd-group-state" id="stmd_beta_group_state"></span>
                            <i class="fa-solid fa-flask stmd-beta-chevron" aria-hidden="true"></i>
                        </div>
                        <div class="stmd-group-body">
                            <div class="stmd-beta-intro">
                                ${t('beta.intro')}
                                <a href="#" id="stmd_beta_recheck">${t('beta.recheck')}</a>
                            </div>
                            <div class="stmd-banner" id="stmd_backend_pure_banner" style="display: none;">
                                <span>${t('beta.pureBanner')}</span>
                                <button type="button" class="menu_button stmd-backend-detect" id="stmd_backend_detect">${t('beta.detectLocal')}</button>
                            </div>
                            <div class="stmd-beta-row" data-beta="backendMode">
                                <div class="stmd-beta-head">
                                    <label class="checkbox_label" title="${t('beta.tickIfInstalled')}">
                                        <input type="checkbox" id="stmd_backend_mode_toggle">
                                        <span>${t('beta.hasBackend')}</span>
                                    </label>
                                    <span class="stmd-beta-chip stmd-beta-version" id="stmd_backend_mode_state" data-tone="off">${t('beta.chipPureFrontend')}</span>
                                </div>
                                <div class="stmd-beta-update-available" id="stmd_backend_update_banner" style="display: none;">
                                    <span class="stmd-beta-update-available-text">${t('beta.newVersion')}</span>
                                    <button type="button" class="stmd-beta-update-btn" id="stmd_backend_update_btn" title="${t('beta.viewUpdateNotes')}" aria-label="${t('beta.viewUpdateNotes')}">
                                        <i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i><span>${t('beta.updateWord')}</span>
                                    </button>
                                </div>
                <div class="stmd-beta-note" id="stmd_backend_mode_note">${t('beta.modeNoteOff')}</div>
                                <div class="stmd-beta-update-progress" id="stmd_beta_selfUpdate_panel" style="display: none;">
                                    <div class="stmd-beta-line" id="stmd_beta_selfUpdate_line"></div>
                                    <div class="stmd-beta-actions">
                                        <button type="button" id="stmd_beta_selfUpdate_reload" style="display: none;">${t('beta.reloadPage')}</button>
                                    </div>
                                </div>
                            </div>
                            <details class="stmd-beta-maint" id="stmd_beta_maint"${Backend.mode() === 'installed' ? '' : ' open'}>
                                <summary class="stmd-beta-maint-summary">${t('beta.runtimeAndUpdates')}</summary>
                                <div class="stmd-beta-maint-body">
                            <div class="stmd-beta-line" id="stmd_beta_env" data-tone="idle">${t('beta.runtimeDetecting')}</div>
                            <div class="stmd-beta-warn" style="margin: 4px 0 8px;">
                                <b>${t('beta.compatTitle')}</b>${t('beta.compatBody1')}
                                ${t('beta.compatBody2')}
                            </div>
                            <div class="stmd-beta-warn" id="stmd_backend_uninstall_box" style="display: none;">
                                <b>${t('beta.uninstallTitle')}</b>${t('beta.uninstallBody1')}
                                ${t('beta.uninstallBody2')}<b>${t('beta.uninstallDefaultKeep')}</b>${t('beta.uninstallAfterKeep')}
                                <b>${t('beta.uninstallNoTouch')}</b>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_backend_uninstall">${t('beta.uninstallButton')}</button>
                                </div>
                                <div class="stmd-beta-line" id="stmd_backend_uninstall_note"></div>
                            </div>
                            <div class="stmd-devtools-toggle" id="stmd_devtools_toggle_box" style="display: none;">
                                <label class="checkbox_label">
                                    <input type="checkbox" id="stmd_devtools_enable">
                                    <span>${t('beta.devtoolsEnable')}</span>
                                </label>
                            </div>
                            <div id="stmd_devtools_slot"></div>
                            <div class="stmd-beta-pinned">
${pinnedRows}
                                <!-- ${t('beta.guideComment')} -->
                                <details class="stmd-beta-guide" id="stmd_beta_guide" style="display: none;">
                                    <summary class="stmd-beta-guide-title">${t('beta.guideTitle')}</summary>
                                    ${guideHtml()}
                                </details>
                            </div>
                                </div>
                            </details>
                            ${tabsHtml()}
                            ${this.pageHtml('memory')}
                            ${this.pageHtml('perf')}
                            ${this.pageHtml('display')}
                        </div>
                    </div>`;
    },

    /**
     * 一个页签的内容。memory 放后端功能；perf 是启动测速（独立模块）；
     * display 暂时只有一句占位——不写点东西会让人以为页签坏了。
     *
     * 这条留在 Beta.js 而不是 render.js：perf 页要拼 Boot / PerfLog 两个模块的 HTML，
     * 而那两个模块 import 了酒馆本体；render.js 保持「只依赖常量」才有资格进离线夹具。
     */
    pageHtml(page) {
        if (page === 'perf') {
            // 性能优化页：启动速度固定在顶端（默认只露完全稳定时间一行，其余与卡顿排行折叠）；
            // 下面是主打「后台生成恢复」与启动加速补丁
            const perfFeatures = BETA_FEATURES
                .filter((feature) => feature.page === 'perf' && !feature.inFold);
            const recoveryFeature = perfFeatures.find((feature) => feature.id === 'resumeGen');
            const perfRows = perfFeatures
                .filter((feature) => feature.id !== 'resumeGen')
                .map((feature) => featureRowHtml(feature))
                .join('');
            return `
                            <div class="stmd-tab-panel" data-page="perf" hidden>
                                ${BootModule.renderHtml(PerfLog.renderHtml())}
                                ${recoveryFeature ? featureRowHtml(recoveryFeature) : ''}
${perfRows}
                            </div>`;
        }
        if (page === 'display') {
            const displayGroups = new Map();
            for (const feature of BETA_FEATURES) {
                if (feature.page !== 'display' || feature.inFold) continue;
                const groupKey = displayGroupKeyOf(feature);
                if (!displayGroups.has(groupKey)) displayGroups.set(groupKey, []);
                displayGroups.get(groupKey).push(feature);
            }
            const displayGroupsHtml = [...displayGroups]
                .sort(([a], [b]) => displayGroupOrderOf(a) - displayGroupOrderOf(b))
                .map(([groupKey, features]) => {
                const panel = t(groupKey);
                return `
                            <details class="stmd-display-group" data-display-group="${escapeHtml(panel)}">
                                <summary class="stmd-display-group-head"><span>${escapeHtml(panel)}</span><small>${t('betaRender.groupCount', { count: features.length })}</small></summary>
                                <div class="stmd-display-group-body">
${features.map((feature) => featureRowHtml(feature)).join('')}
                                </div>
                            </details>`;
                }).join('');
            return `
                            <div class="stmd-tab-panel" data-page="display" hidden>
                                <div class="stmd-beta-line stmd-display-intro">${t('beta.displayIntro')}</div>
${displayGroupsHtml}
                            </div>`;
        }
        const memoryFeatures = BETA_FEATURES
            .filter((feature) => feature.page === 'memory' && !feature.inFold);
        const rows = memoryFeatures
            .filter((feature) => !feature.memoryGroup)
            .map((feature) => featureRowHtml(feature))
            .join('');
        const groupsHtml = [
            { key: 'image', title: t('beta.memoryGroup.image') },
            { key: 'storage', title: t('beta.memoryGroup.storage') },
        ].map(({ key, title }) => {
            const list = memoryFeatures.filter((feature) => feature.memoryGroup === key);
            if (!list.length) return '';
            const enabled = list.filter((feature) => this.featureEnabled(feature)).length;
            return `
                            <details class="stmd-memory-group" data-memory-group="${key}">
                                <summary class="stmd-memory-group-head"><span>${escapeHtml(title)}</span><small id="stmd_memory_group_${key}_count">${t('beta.memoryGroup.count', { enabled, total: list.length })}</small></summary>
                                <div class="stmd-memory-group-body">
${list.map((feature) => featureRowHtml(feature)).join('')}
                                </div>
                            </details>`;
        }).join('');
        return `
                            <div class="stmd-tab-panel" data-page="memory">
${rows}${groupsHtml}
                            </div>`;
    },

    /** 顶部「装了后端吗」这一行的状态回显。 */
    renderBackendMode() {
        const toggle = document.getElementById('stmd_backend_mode_toggle');
        const note = document.getElementById('stmd_backend_mode_note');
        if (!toggle) return;
        const installed = Backend.mode() === 'installed';
        toggle.checked = installed;
        this.renderBackendVersions();
        if (note) {
            const state = Backend.state();
            const detected = !installed && state.result === 'ok' && state.version;
            note.textContent = installed
                ? t('beta.probingEnabled')
                : detected
                    ? t('beta.detectedLocalNote', { version: state.version })
                    : t('beta.modeNoteOff2');
        }
        const detectButton = document.getElementById('stmd_backend_detect');
        if (detectButton) {
            const state = Backend.state();
            const detected = !installed && state.result === 'ok' && state.version;
            detectButton.style.display = installed ? 'none' : '';
            detectButton.dataset.ready = detected ? '1' : '';
            detectButton.textContent = detected ? t('beta.detectedEnable', { version: state.version }) : t('beta.detectLocal');
        }
        const recheck = document.getElementById('stmd_beta_recheck');
        if (recheck) recheck.style.display = installed ? '' : 'none';
        const banner = document.getElementById('stmd_backend_pure_banner');
        if (banner) banner.style.display = installed ? 'none' : '';
        const env = document.getElementById('stmd_beta_env');
        if (env && !installed) {
            const state = Backend.state();
            const detected = state.result === 'ok' && state.version;
            env.textContent = detected
                ? t('beta.runtimeDetectedNotEnabled', { version: state.version })
                : t('beta.runtimePureFrontend');
            env.dataset.tone = 'idle';
        }
        this.renderUpdateUi();
    },

    /** 「这台机器装了…后端扩展」右上角的版本号（纯前端时只显示前端版本）。 */
    renderBackendVersions() {
        const chip = document.getElementById('stmd_backend_mode_state');
        if (!chip) return;
        const installed = Backend.mode() === 'installed';
        const parts = [];
        if (globalThis.__STMD_VERSION__) parts.push(t('beta.frontendVersion', { version: globalThis.__STMD_VERSION__ }));
        if (installed && Backend.version()) parts.push(t('beta.backendVersion', { version: Backend.version() }));
        chip.textContent = installed ? (parts.join(' · ') || t('beta.installed')) : `${parts.join(' · ')}${parts.length ? ' · ' : ''}${t('beta.closedSuffix')}`;
        chip.title = parts.length ? t('beta.currentVersion', { parts: parts.join(t('beta.versionSeparator')) }) : '';
        chip.dataset.tone = installed ? 'ok' : 'off';
    },

    /** 从 selfUpdate 的探测结果里读出：是否有新版、哪一端有、各自版本。 */
    backendUpdateInfo() {
        const state = this.stateOf('selfUpdate');
        const body = state.state === 'ready' ? (state.body || {}) : {};
        const frontends = Array.isArray(body.frontends) ? body.frontends : [];
        return {
            available: state.state === 'ready' && (Boolean(body.needsUpdate) || frontends.some((item) => item?.needsUpdate)),
            backend: {
                local: String(body.local || ''),
                remote: String(body.remoteVersion || ''),
                needsUpdate: Boolean(body.needsUpdate),
                changes: updateChanges(body.changes),
            },
            frontends: frontends
                .filter((item) => item && typeof item === 'object')
                .map((item) => ({
                    local: String(item.localVersion || ''),
                    remote: String(item.remoteVersion || ''),
                    needsUpdate: Boolean(item.needsUpdate),
                    changes: updateChanges(item.changes),
                })),
        };
    },

    /** 只有真检测到前端 / 后端任一新版本才显示横条；纯前端模式 / 更新中不显示。 */
    renderUpdateUi() {
        const banner = document.getElementById('stmd_backend_update_banner');
        if (!banner) return;
        const info = this.backendUpdateInfo();
        const show = Backend.mode() === 'installed' && info.available && !this._backendUpdating;
        banner.style.display = show ? '' : 'none';
        const button = document.getElementById('stmd_backend_update_btn');
        if (button) button.disabled = !show;
    },

    /** 点「更新」：弹更新说明（版本变化 + 会做什么），更新 / 取消都在这里。 */
    showBackendUpdateDialog() {
        if (this._backendUpdating) return;
        const feature = BETA_FEATURES.find((item) => item.id === 'selfUpdate');
        const info = this.backendUpdateInfo();
        if (!feature || !info.available) return;
        const action = feature.actions?.find((item) => item.method === 'POST');
        if (!action) return;
        document.getElementById('stmd_backend_update_modal')?.remove();

        const changes = [];
        if (info.backend.needsUpdate) {
            changes.push(t('beta.backendUpdateLine', {
                local: info.backend.local || '?',
                remote: info.backend.remote || t('beta.newVersionLabel'),
            }));
        }
        for (const frontend of info.frontends.filter((item) => item.needsUpdate)) {
            changes.push(t('beta.frontendUpdateLine', {
                local: frontend.local || '?',
                remote: frontend.remote || t('beta.newVersionLabel'),
            }));
        }
        const changeBlocks = [];
        const addChanges = (label, entries) => {
            if (!entries.length) return;
            changeBlocks.push(`<div class="stmd-beta-update-changes-group">${escapeHtml(label)}</div>`);
            for (const change of entries) {
                changeBlocks.push(`<div class="stmd-beta-update-change"><div class="stmd-beta-update-change-title">${escapeHtml(change.title || '')}</div>${changelogBodyHtml(change.body)}</div>`);
            }
        };
        if (info.backend.needsUpdate) addChanges(t('beta.backendUpdateNotes'), info.backend.changes);
        for (const frontend of info.frontends.filter((item) => item.needsUpdate)) addChanges(t('beta.frontendUpdateNotes'), frontend.changes);
        const changelog = changeBlocks.length
            ? `<div class="stmd-beta-update-changelog"><div class="stmd-beta-update-changelog-title">${t('beta.whatsNew')}</div>${changeBlocks.join('')}</div>`
            : '';
        const description = action.confirm
            ? String(action.confirm).replace(/^[^\n]*\n+/, '')
            : String(feature.note || '');
        const modal = document.createElement('div');
        modal.id = 'stmd_backend_update_modal';
        modal.className = 'stmd-beta-update-modal';
        modal.innerHTML = `
            <div class="stmd-beta-update-dialog" role="dialog" aria-modal="true" aria-labelledby="stmd_backend_update_title">
                <h3 id="stmd_backend_update_title">${t('beta.newVersion')}</h3>
                <div class="stmd-beta-update-versions">${changes.map((line) => `<div>${escapeHtml(line)}</div>`).join('')}</div>
                ${changelog}
                <div class="stmd-beta-update-desc-title">${t('beta.updateWhatHappens')}</div>
                <div class="stmd-beta-update-description">${escapeHtml(description)}</div>
                <div class="stmd-beta-update-dialog-actions">
                    <button type="button" data-stmd-update-cancel>${t('beta.cancel')}</button>
                    <button type="button" data-stmd-update-confirm>${t('beta.updateWord')}</button>
                </div>
            </div>`;
        const close = () => {
            document.removeEventListener('keydown', onKey, true);
            modal.remove();
        };
        const onKey = (event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
        };
        modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
        // 弹框挂在 body：阻止这层内的 mousedown 冒泡到酒馆的「点外面就收起抽屉」监听，
        // 否则点「取消」或弹框内任意位置会把后面的设置抽屉一起关掉。
        modal.addEventListener('mousedown', (event) => event.stopPropagation());
        modal.addEventListener('touchstart', (event) => event.stopPropagation());
        modal.querySelector('[data-stmd-update-cancel]')?.addEventListener('click', close);
        modal.querySelector('[data-stmd-update-confirm]')?.addEventListener('click', () => {
            close();
            void this.runBackendUpdate(feature, action);
        });
        // 捕获阶段先拦住 Esc：否则酒馆的全局键监听会顺手把设置抽屉也收起。
        document.addEventListener('keydown', onKey, true);
        document.body.appendChild(modal);
        modal.querySelector('[data-stmd-update-confirm]')?.focus();
    },

    /** 在弹框里点「更新」后真正跑原来的更新流程（不再二次 confirm，也不要求先勾功能开关）。 */
    async runBackendUpdate(feature, action) {
        if (this._backendUpdating) return;
        this._backendUpdating = true;
        const progress = document.getElementById('stmd_beta_selfUpdate_panel');
        const line = document.getElementById('stmd_beta_selfUpdate_line');
        const reload = document.getElementById('stmd_beta_selfUpdate_reload');
        if (progress) progress.style.display = '';
        if (line) line.textContent = '';
        if (reload) reload.style.display = 'none';
        this.renderUpdateUi();
        try {
            await this.runAction(feature, { ...action, confirm: '' });
        } finally {
            const after = this.stateOf(feature.id);
            if (line && after.state !== 'ready' && line.textContent === `${action.label}…`) {
                line.textContent = t('beta.updateDidNotComplete', { detail: after.detail || t('beta.noBackendReason') });
            }
            this._backendUpdating = false;
            this.renderUpdateUi();
            this.renderBackendVersions();
        }
    },

    /** 后端在不在决定安装指引的显隐：没装 -> 显示教程；装好 -> 收起。 */
    updateGuide() {
        const guide = document.getElementById('stmd_beta_guide');
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        const backendUp = Backend.mode() === 'installed' && Boolean(Backend.version());
        // 只按「后端到底在不在」决定整块要不要压暗：探测还没回来时不压暗；
        // 全部探测完、一个可用的都没有，才说明没有后端 → 灰显。
        const settled = BETA_FEATURES.every((f) => this.stateOf(f.id).state !== 'checking');
        if (group) group.classList.toggle('stmd-group-offline', settled && !backendUp);
        const backendSeen = Backend.state().result === 'ok' && Boolean(Backend.version());
        const uninstallBox = document.getElementById('stmd_backend_uninstall_box');
        if (uninstallBox) {
            // /status、/health 等全部在管理员闸门后面；能探测到后端就说明当前账户是管理员。
            uninstallBox.style.display = backendSeen ? '' : 'none';
        }
        const toggleBox = document.getElementById('stmd_devtools_toggle_box');
        const toggle = /** @type {HTMLInputElement | null} */ (document.getElementById('stmd_devtools_enable'));
        if (toggleBox) toggleBox.style.display = backendSeen ? '' : 'none';
        if (toggle) toggle.checked = Boolean(this._devtoolsEnabled);
        const slot = document.getElementById('stmd_devtools_slot');
        if (slot) {
            const showDevtools = backendSeen && this._devtoolsEnabled;
            slot.style.display = showDevtools ? '' : 'none';
            if (showDevtools) void this.loadDevtools();
        }
        this.renderBackendVersions();
        this.renderUpdateUi();
        if (!guide) return;
        // 没装后端的人看到安装指引；已经装好的收起来，别占着功能列表的位置。
        guide.style.display = backendUp ? 'none' : '';
    },

    /**
     * 开发工具懒加载：勾选「启用开发工具」后才动态 import；它和 Beta 同属按需 chunk，
     * 共用主包的 messages 实例（不再单独打包 devtools.js，避免两份文案状态）。
     */
    async loadDevtools() {
        if (this._devtoolsModule) return this._devtoolsModule;
        if (this._devtoolsLoading) return this._devtoolsLoading;
        this._devtoolsLoading = (async () => {
            try {
                const mod = await import('./beta/Devtools.js');
                if (typeof mod?.Devtools?.mount !== 'function') throw new Error('devtools chunk missing');
                this._devtoolsModule = mod.Devtools;
                this._devtoolsModule.mount({
                    fetchJson: (path, options) => this.fetchJson(path, options),
                    probeAll: (options) => this.probeAll(options),
                    backendVersion: () => Backend.version(),
                });
                return this._devtoolsModule;
            } catch (error) {
                console.warn('[stmd] 开发工具加载失败，已恢复默认关闭', error);
                this._devtoolsEnabled = false;
                const toggle = /** @type {HTMLInputElement | null} */ (document.getElementById('stmd_devtools_enable'));
                if (toggle) toggle.checked = false;
                this.updateGuide();
                return null;
            } finally {
                this._devtoolsLoading = null;
            }
        })();
        return this._devtoolsLoading;
    },

    // ── 内部页签 ──────────────────────────────────────────

    /**
     * 页签栏用事件委托只挂一次；按 DOM 节点上的标记防重复绑定
     * （热重载会重新生成整块 HTML，新节点没有标记就会重新绑）。
     */
    bindTabs() {
        const bar = document.querySelector('.stmd-group[data-group="beta"] .stmd-tabs');
        if (!bar || bar.dataset.bound === '1') return;
        bar.dataset.bound = '1';
        bar.addEventListener('click', (event) => {
            const tab = /** @type {Element} */ (event.target).closest('.stmd-tab');
            if (tab) this.setTab(tab.dataset.tab);
        });
        let saved = 'memory';
        try { saved = localStorage.getItem('stmd.beta.tab') || 'memory'; } catch { /* 隐私模式 */ }
        this.setTab(saved);
    },

    /** 只切 active/hidden，绝不重建 innerHTML；记住用户上次看的页。 */
    setTab(name) {
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (!group) return;
        const valid = ['memory', 'perf', 'display'].includes(name) ? name : 'memory';
        group.querySelectorAll('.stmd-tab').forEach((tab) => {
            const on = tab.dataset.tab === valid;
            tab.classList.toggle('active', on);
            tab.setAttribute('aria-selected', String(on));
        });
        group.querySelectorAll('.stmd-tab-panel').forEach((panel) => {
            panel.hidden = panel.dataset.page !== valid;
        });
        try { localStorage.setItem('stmd.beta.tab', valid); } catch { /* 隐私模式 */ }
        // 原有约定：只有展开「测试中」才探测。启动时页面可能还收着，别在这时发请求。
        if (group.classList.contains('open')) this.ensureProbed();
    },

    /** 重新计算并刷新「逐项开关（x/15 已启用）」：不可用的子项不算启用。 */
    updateFoldSummary(parentId) {
        const el = document.getElementById(`stmd_patch_summary_${parentId}`);
        if (!el) return;
        const body = this.stateOf(parentId).body || {};
        const patches = body.patches || [];
        const applied = patches.filter((item) => item.status === 'applied').length;
        const fixedByUpstream = patches.filter((item) => item.status === 'official-fixed').length;
        const unsupportedCount = patches.filter((item) => item.status === 'unsupported').length;
        const children = this.foldChildren(parentId);
        const enabledChildren = children.filter((child) => {
            if (this.stateOf(child.id).state !== 'ready') return false;
            try {
                return typeof child.isEnabled === 'function'
                    ? Boolean(child.isEnabled())
                    : Boolean(this.getSettings()[child.id]?.enabled);
            } catch {
                return false;
            }
        }).length;
        el.innerHTML = '';
        el.append(t('beta.foldSummary', {
            enabled: applied + enabledChildren,
            total: patches.length - fixedByUpstream - unsupportedCount + children.length,
        }));
        if (fixedByUpstream) el.append(t('beta.foldFixed', { count: fixedByUpstream }));
        if (unsupportedCount) {
            el.append(t('beta.foldUnsupported', { count: unsupportedCount })
                + (body.stVersion ? t('beta.foldUnsupportedVersion', { version: body.stVersion }) : ''));
        }
        const offNames = [
            ...patches.filter((item) => !['applied', 'official-fixed', 'unsupported'].includes(item.status)).map((item) => patchText(item, 'title')),
            ...children.filter((child) => !(
                this.stateOf(child.id).state === 'ready'
                && (typeof child.isEnabled === 'function' ? child.isEnabled() : Boolean(this.getSettings()[child.id]?.enabled))
            )).map((child) => child.title),
        ];
        if (offNames.length) {
            const span = document.createElement('span');
            span.className = 'stmd-beta-summary-off';
            span.textContent = t('beta.foldOff', { names: offNames.join(t('beta.listSeparator')) });
            el.append(span);
        }
    },

    /**
     * 折叠里的子项（父功能的 id → 子功能列表）。
     * @param {string} parentId
     * @returns {Array<{id:string, title:string, isEnabled?:()=>boolean, onToggle?:Function, inFold?:string}>}
     *   BETA_FEATURES 是对象字面量数组，filter 谓词会被推断成 never[]；这里按用法显式声明字段。
     */
    foldChildren(parentId) {
        return BETA_FEATURES.filter((feature) => feature.inFold === parentId);
    },

    /** 刚挂载的面板里如果有折叠子项：同步状态、绑开关和问号。 */
    syncFoldChildren(feature, panel) {
        for (const child of this.foldChildren(feature.id)) {
            this.setState(child, this.stateOf(child.id));
            this.bindFeatureToggle(child);
            const button = panel.querySelector(`.stmd-beta-helpbtn[data-help="${child.id}"]`);
            if (button && button.dataset.bound !== '1') {
                button.dataset.bound = '1';
                button.addEventListener('click', (event) => {
                    event.preventDefault();
                    const note = panel.querySelector(`#stmd_beta_${child.id}_note`);
                    if (!note) return;
                    const open = note.style.display !== 'none';
                    note.style.display = open ? 'none' : '';
                    button.dataset.open = open ? '' : '1';
                });
            }
        }
    },

    /** 单条功能开关的绑定（幂等）：初始渲染和后来动态插入的折叠子项共用。 */
    bindFeatureToggle(feature) {
        const input = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        if (!input || input.dataset.bound === '1') return;
        input.dataset.bound = '1';
        // 折叠子项（保存压缩 / 设置复用 / 世界书移动端防溢出）用和源码补丁一样的「两按钮」样式：
        // 背后仍是同一个 checkbox + change 处理，这里只把按钮的点击转给它，既有状态逻辑不动。
        for (const button of document.querySelectorAll?.(`[data-fold-toggle-id="${feature.id}"]`) || []) {
            if (button.dataset.bound === '1') continue;
            button.dataset.bound = '1';
            button.addEventListener('click', () => {
                const want = button.dataset.foldToggle === 'on';
                if (input.disabled || input.checked === want) return;
                input.checked = want;
                input.dispatchEvent(new Event('change', { bubbles: true }));
            });
        }
        input.addEventListener('change', async (event) => {
            const target = /** @type {HTMLInputElement} */ (event.target);
            const current = Boolean(target.checked);
            const toggleAction = typeof feature.toggleAction === 'function' ? feature.toggleAction(current) : null;
            // 确认要在改任何设置 / 切后端模式之前问。浏览器点复选框时已经把它翻过去了，
            // 用户点「取消 / 否」必须把勾翻回去，并且一个状态都不改（之前这里照旧执行了后面的关闭逻辑）。
            if (toggleAction?.confirm && !window.confirm(toggleAction.confirm)) {
                target.checked = !current;
                return;
            }
            if (typeof feature.onToggle === 'function') {
                // 只有这一个开关，不再套一层面板
                feature.onToggle(current);
                if (feature.inFold) this.updateFoldSummary(feature.inFold);
                this.setState(feature, this.stateOf(feature.id));
            } else {
                const store = this.getSettings();
                if (!store[feature.id]) return;
                store[feature.id].enabled = current;
                this.saveSettings();
                if (current) this.mount(feature);
                else this.unmount(feature);
            }
            if (feature.memoryGroup) this.updateMemoryGroupCounts();
            // 开关直接驱动后端的功能（比如补丁总开关）：点开关就执行，执行完再按服务端实际状态回正
            if (toggleAction) {
                const done = await this.runAction(feature, { ...toggleAction, confirm: '' });
                if (!done) {
                    // 动作没成功（冲突中止 / 请求失败）：把勾和偏好翻回去，并重新探测服务端真实状态。
                    const store = this.getSettings();
                    if (store[feature.id]) {
                        store[feature.id].enabled = !current;
                        this.saveSettings();
                    }
                    const now = /** @type {HTMLInputElement | null} */ (document.getElementById(`stmd_beta_${feature.id}_toggle`));
                    if (now) now.checked = !current;
                    await this.probe(feature);
                    return;
                }
                // runAction 里 refresh:true 已经探过；这里不再重复打一轮
                // 刚开/关总开关会改变 iOS / 性能补丁的 applied 状态，它们的面板也要一起重探，
                // 否则会停在旧的「应用 / 已关闭」样子，看起来像应用不了。
                if (feature.id === 'patchMode') await this.refreshPatchViews('patchMode');
            }
        });
    },

    bindSettingsEvents() {
        const recheck = document.getElementById('stmd_beta_recheck');
        if (recheck) {
            recheck.addEventListener('click', (event) => {
                event.preventDefault();
                this._probed = false;
                Backend.clear();
                this.probeAll({ force: true });
            });
        }
        const updateButton = document.getElementById('stmd_backend_update_btn');
        if (updateButton) updateButton.addEventListener('click', () => this.showBackendUpdateDialog());
        // 更新完成后的「刷新页面」走缓存刷新：重新验证 script.js 等，别被 max-age=60 的旧副本卡住
        document.getElementById('stmd_beta_selfUpdate_reload')?.addEventListener('click', () => { void reloadWithCacheRefresh(); });

        // 复制安装指令：文本本身不可编辑，只能整段复制。
        const bindCopy = (buttonId, command, labelKey) => {
            const button = document.getElementById(buttonId);
            if (!button) return;
            button.addEventListener('click', async () => {
                try {
                    const text = typeof command === 'function' ? command() : command;
                    await navigator.clipboard.writeText(text);
                    button.textContent = t('beta.copied');
                    setTimeout(() => { button.textContent = t(labelKey); }, 1500);
                } catch (error) {
                    debug('复制失败', error?.message);
                    button.textContent = t('beta.copyFailedManual');
                }
            });
        };
        bindCopy('stmd_beta_oneclick_copy_cloud', INSTALL_ONECLICK_COMMAND, 'beta.copyCloudOneclick');
        bindCopy('stmd_beta_oneclick_copy_android', installOneclickCommandAndroid, 'beta.copyAndroidOneclick');
        bindCopy('stmd_beta_oneclick_copy_windows', INSTALL_ONECLICK_COMMAND_WINDOWS, 'beta.copyWindowsOneclick');
        bindCopy('stmd_beta_copy', INSTALL_COMMAND, 'beta.copyCloudManual');
        bindCopy('stmd_beta_copy_android', installCommandAndroid, 'beta.copyAndroidManual');
        bindCopy('stmd_beta_copy_windows', INSTALL_COMMAND_WINDOWS, 'beta.copyWindowsManual');
        bindCopy('stmd_beta_copy_manual', INSTALL_COMMAND_MANUAL, 'beta.copyManualMode');
        const uninstallButton = document.getElementById('stmd_backend_uninstall');
        if (uninstallButton && uninstallButton.dataset.bound !== '1') {
            uninstallButton.dataset.bound = '1';
            uninstallButton.addEventListener('click', () => { void this.uninstallBackend(); });
        }
        const devtoolsToggle = /** @type {HTMLInputElement | null} */ (document.getElementById('stmd_devtools_enable'));
        if (devtoolsToggle && devtoolsToggle.dataset.bound !== '1') {
            devtoolsToggle.dataset.bound = '1';
            devtoolsToggle.addEventListener('change', () => {
                this._devtoolsEnabled = devtoolsToggle.checked;
                this.updateGuide();
                if (this._devtoolsEnabled) void this.loadDevtools();
            });
        }

        // 标题旁的「?」：展开/收起这一条自己的说明（不占独立一行）
        document.querySelectorAll('.stmd-beta-helpbtn').forEach((button) => {
            button.addEventListener('click', (event) => {
                event.preventDefault();
                const note = document.getElementById(`stmd_beta_${button.dataset.help}_note`);
                if (!note) return;
                const open = note.style.display !== 'none';
                note.style.display = open ? 'none' : '';
                button.dataset.open = open ? '' : '1';
            });
        });

        // 总选择：装了后端才允许探测/挂载；取消勾选 = 纯前端 + 摘掉全部接管
        const modeToggle = document.getElementById('stmd_backend_mode_toggle');
        modeToggle?.addEventListener('change', async () => {
            const installed = Boolean(modeToggle.checked);
            if (installed) {
                // 可能上次是「封存」状态：先显式开机（没装后端时这个请求 404，忽略即可）
                await this.fetchJson('/api/plugins/tavern-tools/patches/unpark', { method: 'POST', body: '{}' });
            }
            Backend.setMode(installed ? 'installed' : 'none');
            if (installed) {
                Backend.clear();                 // 丢掉旧缓存：下一次发现会真的发请求
                this._probed = false;
                this._retry = 0;
                // setMode 的事件已经让挂载表开始发现；这里等它写完缓存，再让面板复用同一份结果，
                // 避免「挂载表 + 面板」各打一次 /status。
                await FeatureHost.applyFeatures();
                await this.probeAll();
            } else {
                this._probed = false;
                await FeatureHost.applyFeatures();
                for (const feature of BETA_FEATURES) {
                    this.setState(feature, feature.backend === false
                        ? { state: 'ready', detail: t('beta.frontendFeature') }
                        : { state: 'unknown', label: t('beta.stateOff'), detail: t('beta.frontendOffDetail') });
                }
            }
            this.renderBackendMode();
            this.updateGuide();
        });
        this.renderBackendMode();

        // 纯前端模式下不主动探测；点「检测本机后端」才发一次请求。
        const detectButton = document.getElementById('stmd_backend_detect');
        if (detectButton && detectButton.dataset.bound !== '1') {
            detectButton.dataset.bound = '1';
            detectButton.addEventListener('click', () => {
            if (document.getElementById('stmd_backend_detect')?.dataset.ready === '1') {
                const modeToggle = document.getElementById('stmd_backend_mode_toggle');
                if (modeToggle) {
                    modeToggle.checked = true;
                    modeToggle.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return;
            }
                void this.suggestBackend();
            });
        }

        // 展开「测试中」时才探测：不展开就不发任何请求。
        const group = document.querySelector('.stmd-group[data-group="beta"]');
        if (group) {
            const head = group.querySelector('.stmd-group-head');
            head?.addEventListener('click', () => this.ensureProbed());
            if (group.classList.contains('open')) this.ensureProbed();
        }

        for (const feature of BETA_FEATURES) this.bindFeatureToggle(feature);
        this.bindTabs();
        // 启动测速（性能优化页）：测量在 Boot 内部完成，这里只挂「详情 / 清空记录」。
        BootModule.bind(document.getElementById('stmd_boot_panel'));
    },

    /** 纯前端模式下，点按钮才发一次探测；找到后端只提示，不自动改用户选择。 */
    async suggestBackend() {
        if (this._suggesting) return;
        const button = document.getElementById('stmd_backend_detect');
        if (Backend.mode() === 'installed') return;
        // 关键：把「纯前端」显式钉住。否则 discover 写入 result=ok 后，
        // Backend.mode() 会因为「没有显式选择 + 有 ok 记录」自动变成 installed。
        try {
            if (localStorage.getItem('stmd.backend.mode') !== 'none') Backend.setMode('none');
        } catch { /* 隐私模式 */ }
        this._suggesting = true;
        if (button) {
            button.disabled = true;
            button.textContent = t('beta.detecting');
        }
        try {
            const result = await Backend.discover({ force: true });
            if (result?.result === 'ok' && result.version && Backend.mode() !== 'installed') {
                this.renderBackendMode();
            } else if (button) {
                button.dataset.ready = '';
                button.textContent = t('beta.detectFailedRetry');
            }
        } finally {
            this._suggesting = false;
            if (button) button.disabled = false;
            this.renderBackendMode();
        }
    },

    /** 一次会话只探测一次；面板重新展开不会重复发请求。 */
    ensureProbed() {
        if (this._probed) return;
        this._probed = true;
        if (Backend.mode() !== 'installed') {
            // 纯前端模式不会走 probeAll；显示优化这些 backend:false 的功能要在这里标 ready，
            // 否则开关一直停在「未检测」、复选框全灰。
            for (const feature of BETA_FEATURES) {
                if (feature.backend === false) {
                    this.setState(feature, { state: 'ready', detail: t('beta.frontendFeature') });
                }
            }
            void this.suggestBackend();
            // 纯前端模式下也要让「怎么装后端」安装指引显形（否则它一直是 HTML 里的 display:none）。
            this.updateGuide();
            return;
        }
        this.probeAll();
        // 回到前台/切回来时再探一次，避免“刚打开显示连不上、点重新检测才好”
        if (!this._visBound) {
            this._visBound = true;
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState !== 'visible') return;
                // 已经连上就保持结论：切前台不再重查后端，只有从没连上过才自愈重试。
                // （用户要的是「登录时查一次，查到就一直保持」，不是每次切回来都刷一遍状态）
                if (BETA_FEATURES.some((feature) => this.stateOf(feature.id).state === 'ready')) return;
                this._retry = 0;
                void this.probeAll({ force: true });
            });
            // 浏览器从断网/代理恢复（online 事件）时也补探一次：游戏更新、VPN 重连后不用等慢重试。
            window.addEventListener('online', () => {
                if (BETA_FEATURES.some((feature) => this.stateOf(feature.id).state === 'ready')) return;
                this._retry = 0;
                void this.probeAll({ force: true });
            });
        }
    },

    async probeAll({ force = false } = {}) {
        // 页面在后台时（iOS 会冻结网络请求）探测必然是超时：别白白花掉重试次数，
        // 等回到前台由 visibilitychange 再探。
        if (document.hidden) {
            for (const feature of BETA_FEATURES) this.setState(feature, { state: 'unknown' });
            return;
        }
        // 同一轮里多个功能共用同一个探测接口（例如 avatar / avatarOptimize 都用 /status）：
        // 只发一次，别让首开面板把同一个重接口打两遍
        this._probeRound = new Map();
        for (const feature of BETA_FEATURES) this.setState(feature, { state: 'checking' });
        // 用户声明「没装后端」：不探测、不发请求，整组按「未检测到后端」显示
        if (Backend.mode() !== 'installed') {
            for (const feature of BETA_FEATURES) {
                this.setState(feature, feature.backend === false
                    ? { state: 'ready', detail: t('beta.frontendFeature') }
                    : { state: 'unknown', detail: t('beta.pureNoProbeDetail') });
            }
            this.renderBackendMode();
            this.updateGuide();
            this._probeRound = null;
            return;
        }
        // 先用最便宜的 /status 确认后端在不在：不在就停下，别让每一条功能各撞一个 404
        const backendState = await this.probeBackend(force);
        if (backendState !== 'ok') {
            for (const feature of BETA_FEATURES) {
                this.setState(feature, backendState === 'missing'
                    ? { state: 'missing', detail: t('beta.pluginNotMounted') }
                    : { state: 'offline', detail: t('beta.backendUnreachable') });
            }
            // 不能把运行环境行留在「检测中…」：后端没连上时它也得有个结论
            this._env = null;
            this.renderEnvLine();
            this.updateGuide();
            this._probeRound = null;
            // 启动时插件可能比页面晚挂载：这里必须继续强制重试，否则「不存在」缓存会压 5 分钟
            this.scheduleProbeRetry();
            return;
        }
        // 后端在：顺手补一次能力表（/env、/health 只回版本），后面每行探测可以按能力直接判死
        Backend.wantCapabilities();
        await this.ensureEnv();
        // 先探轻的，git 网络类放最后；并发压到 3，别让弱网把整轮探测挤超时
        const ordered = [...BETA_FEATURES].sort(
            (a, b) => Number(SLOW_PROBE_IDS.has(a.id)) - Number(SLOW_PROBE_IDS.has(b.id)),
        );
        try {
            await probeInBatches(ordered, PROBE_CONCURRENCY, (feature) => this.probe(feature));
        } finally {
            this._probeRound = null;
        }
        this.updateGuide();
        this.scheduleProbeRetry();
    },

    /**
     * 首次探测可能赶在会话/CSRF 就绪之前（表现为“连不上后端”），自动补几次。
     * 重试必须 `force`：否则 Backend 会直接返回「不存在」的 5 分钟缓存，重试等于空转。
     */
    scheduleProbeRetry() {
        const anyReady = BETA_FEATURES.some((f) => this.stateOf(f.id).state === 'ready');
        if (anyReady) {
            this._retry = 0;
            return;
        }
        // 首次探测赶在会话/CSRF 就绪之前，或网络正被大流量占着（游戏更新/下载）时，
        // 原先重试 4 次（2+4+6+8 秒退避 + 每轮 12 秒超时）后就放弃了，要等用户点「重新检测」。
        // 现在前 4 次沿用快退避，之后每 15 秒慢速重试一次，网络/后端一恢复就自愈。
        this._retry = (this._retry || 0) + 1;
        const delay = this._retry <= 4 ? 2000 * this._retry : 15000;
        clearTimeout(this._probeRetryTimer);
        this._probeRetryTimer = setTimeout(() => {
            this._probeRetryTimer = 0;
            if (document.hidden) {
                // 回到前台时 visibilitychange 会把 _retry 清零并重新探测
                this._retry = 0;
                return;
            }
            void this.probeAll({ force: true });
        }, delay);
    },

    /**
     * 先确认「后端在不在」：一次 GET /status。
     * - 200：记下版本（其它模块靠它决定要不要发请求），返回 true；
     * - 404：插件路由不存在 → 记「不存在」，返回 false（不标成网络错误，避免误导）；
     * - 0/5xx：网络或后端异常 → 返回 false，但**不**记「不存在」（可能只是抖了一下）。
     */
    /**
     * 确认后端在不在：统一走 Backend.discover（带缓存；force 才会真发请求）。
     * 返回 'ok' / 'missing' / 'offline'，只用于面板文案，不决定任何挂载。
     */
    async probeBackend(force = false) {
        const state = await Backend.discover({ force });
        if (state.result === 'ok' && state.version) return 'ok';
        if (state.result === 'missing') return 'missing';
        return 'offline';
    },

    /**
     * 只探一次运行环境（反代/直连），失败就按 null 处理（不拦功能）。
     * 15 个功能会并发调到这里：没有 in-flight 去重时首轮会同时打十几个 /env。
     */
    async ensureEnv() {
        if (this._env !== null) return this._env;
        if (!this._envPromise) {
            this._envPromise = (async () => {
                try {
                    const result = await this.fetchJson('/api/plugins/tavern-tools/env', { method: 'GET' });
                    if (result.status === 200 && result.body) this._env = result.body;
                } catch { /* 没后端就保持 null */ }
                this.renderEnvLine();
                return this._env;
            })().finally(() => { this._envPromise = null; });
        }
        return this._envPromise;
    },

    renderEnvLine() {
        const el = document.getElementById('stmd_beta_env');
        if (!el) return;
        if (!this._env) {
            el.textContent = t('beta.runtimeUnknown');
            el.dataset.tone = 'idle';
            return;
        }
        el.textContent = this._env.viaProxy
            ? t('beta.runtimeProxy')
            : t('beta.runtimeDirect');
        el.dataset.tone = this._env.viaProxy ? 'ok' : 'warn';
    },

    async probe(feature) {
        // 纯前端功能没有 probePath：不跳过后会请求 /undefined 拿到 404，
        // 于是「显示优化」整页显示「找不到后端」，还会把结论写进后端缓存。
        if (feature.backend === false) {
            this.setState(feature, { state: 'ready', detail: t('beta.frontendFeature') });
            return;
        }
        // 后端在 /status 里已经明确说「这台机器没有这项能力」：别再打这个接口，
        // 直接把原因写上（省一次请求，也不用等超时才知道）。
        if (feature.capability) {
            const reported = Backend.capability(feature.capability);
            if (reported && reported.available === false) {
                this.setState(feature, {
                    state: 'unavailable',
                    detail: String(reported.reason || t('beta.capabilityMissing')),
                });
                return;
            }
        }
        await this.ensureEnv();
        const blocked = blockedByEnv(feature, this._env);
        if (blocked) {
            this.setState(feature, { state: 'unavailable', detail: blocked });
            return;
        }
        // 有的功能需要真跑一次才能判断能不能用（比如保存压缩：要确认服务端收不收 gzip）
        let result;
        try {
            if (typeof feature.probe === 'function') {
                result = await feature.probe(this);
            } else {
                const round = this._probeRound;
                const key = feature.probePath;
                if (round && key) {
                    if (!round.has(key)) round.set(key, this.fetchJson(key, { method: 'GET' }));
                    result = await round.get(key);
                } else {
                    result = await this.fetchJson(key, { method: 'GET' });
                }
            }
        } catch (error) {
            result = { status: 0, body: { error: error?.message || String(error) } };
        }
        // 记住「后端在不在 / 什么版本」：其它模块（SW 注册、卡顿上报、头像缩图）只在这里确认后才发请求。
        // 404 = 插件路由不存在（没装后端）；但「能力接口自己返回的 JSON 404」不算——
        // 例如没有备份目录时 /backups/status 就是 404 + {ok:false}，不能把整个后端拉黑 5 分钟。
        const capability404 = result.status === 404 && result.body && result.body.ok === false;
        // 只有「插件自己的探测路径」404 才算没装后端；自定义 probe（例如保存压缩打 /api/ping）
        // 拿到 404 不能把整个后端标成不存在。
        const pluginProbe = !feature.probe && String(feature.probePath || '').startsWith('/api/plugins/tavern-tools/');
        if (result.status === 404 && !capability404 && pluginProbe) Backend.noteAbsent();
        else if (result.status === 200 && result.body?.version) {
            // 保留已发现的能力表：以前只传版本会把 caps 清空，cap() 门控就形同虚设
            Backend.note(result.body.version, result.body.capabilities || Backend.state().caps || {});
        }
        const http = classifyHttp(result.status);
        /** @type {{state: string, status?: any, detail?: string, body?: any}} */
        let classified = result.status === 0
            ? { ...http, detail: t('beta.requestTimeout', { seconds: Math.round(PROBE_TIMEOUT_MS / 1000) }) }
            : http;
        if (http.state !== 'ok') {
            // 5xx 但后端说明了原因（脚本跑不起来 / 目录不存在）：这是「不可用」，
            // 不是「报错」。原因塞进 title，鼠标停留能看到，界面上不制造红色警报感。
            if (result.body && result.body.reason) {
                classified = { state: 'unavailable', detail: String(result.body.reason) };
            }
        } else if (!result.body) {
            // 200 但没有任何可用 body：按「没连上」处理，别吓用户
            classified = { state: 'offline' };
        } else {
            const interpreted = feature.interpret?.(result.body);
            classified = {
                ...(interpreted || {
                    state: 'bad',
                    detail: t('beta.http200Body', { body: JSON.stringify(result.body).slice(0, 160) }),
                }),
                body: result.body,
            };
        }
        debug(`探测 ${feature.id}:`, classified.state);
        this.setState(feature, classified);
        // 官方 tag 的长查询走后台（ls-remote 最多 15 秒）：本次响应可能只是「查询中…」或旧缓存。
        // 只要后端还说在刷新，就隔一会儿自动再查一次；拿到结果就停。
        if (feature.id === 'tavernUpdate') this.scheduleTavernRecheck(classified);
        // 有些开关的状态由后端说了算（补丁总开关）：刷新页面/换设备后以服务端为准，别信 localStorage
        if (feature.syncToggleFromBackend && classified.body) {
            const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
            const fromServer = typeof feature.toggleFromBody === 'function'
                ? Boolean(feature.toggleFromBody(classified.body))
                : classified.body.mode === 'materialized';
            if (toggle) toggle.checked = fromServer;
            // Logo 这种「后端开了、本地设置还没同步」的情况：把本地开关偏好也回正，
            // 再 setState 一次，否则徽章仍按旧 enabled=false 算成「可用」。
            if (typeof feature.toggleFromBody === 'function') {
                const store = this.getSettings()[feature.id];
                if (store && store.enabled !== fromServer) {
                    store.enabled = fromServer;
                    this.saveSettings();
                    this.setState(feature, classified);
                }
            }
        }
    },

    scheduleTavernRecheck(classified) {
        const body = classified?.body || {};
        const busy = classified?.state === 'ready' && (body.tagsPending || body.tagsRefreshing);
        if (!busy) {
            this._tavernRecheckTries = 0;
            return;
        }
        if (this._tavernRecheckTimer || (this._tavernRecheckTries || 0) >= 12) return;
        this._tavernRecheckTimer = setTimeout(() => {
            this._tavernRecheckTimer = 0;
            this._tavernRecheckTries = (this._tavernRecheckTries || 0) + 1;
            if (Backend.mode() !== 'installed') return;
            const feature = BETA_FEATURES.find((item) => item.id === 'tavernUpdate');
            if (feature) void this.probe(feature);
        }, 1500);
    },

    /** 物化总开关或单个补丁变动后，一起刷新看「当前是否已物化」的三个面板。 */
    async refreshPatchViews(skipId = '') {
        for (const id of ['patchMode', 'iosPatches', 'perfPatches']) {
            if (id === skipId) continue;
            const feature = BETA_FEATURES.find((item) => item.id === id);
            if (feature) await this.probe(feature);
        }
    },

    /**
     * 同源请求。任何失败都折成 { status: 0 }，不抛、不打印——
     * 后端不存在时这是最常见的情况，不该在控制台留下红字。
     */
    async fetchJson(path, options = {}) {
        const init = /** @type {any} */ (options);
        const timeoutMs = Number.isFinite(init.timeoutMs) ? init.timeoutMs : PROBE_TIMEOUT_MS;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const headers = await requestHeaders();
            const response = await fetch(path, {
                ...init,
                headers: { ...headers, ...(init.headers || {}) },
                signal: controller.signal,
                cache: 'no-store',
            });
            let body = null;
            try {
                body = await response.json();
            } catch (e) {
                // 200 但 body 读不完 / 不是 JSON（弱网被 abort、反代返回错误页）：
                // 这属于「没连上/没读到」，不是「后端响应不认识」。
                debug(`响应解析失败 ${path}`, e?.message);
                // 但非 2xx 的 HTML 页面（例如没装后端时的酒馆 404 页）要保留真实状态码，
                // 否则面板会把「没装后端」显示成「连不上后端」——这正是用户看到「请检查服务器连接」的来源。
                return { status: response.ok ? 0 : response.status, body: null };
            }
            return { status: response.ok ? 200 : response.status, body };
        } catch (error) {
            debug(`请求 ${path} 失败`, error?.message);
            return { status: 0, body: null };
        } finally {
            clearTimeout(timer);
        }
    },

    /** 一个功能当前是否算「已启用」（和后端可用性、直接开关型模块保持一致）。 */
    featureEnabled(feature) {
        if (!feature) return false;
        try {
            if (this.stateOf(feature.id).state !== 'ready') return false;
            return typeof feature.isEnabled === 'function'
                ? Boolean(feature.isEnabled())
                : Boolean(this.getSettings()[feature.id]?.enabled);
        } catch {
            return false;
        }
    },

    /** 内存优化页的分组折叠摘要：外面显示当前开了几个。 */
    updateMemoryGroupCounts() {
        for (const group of ['image', 'storage']) {
            const el = document.getElementById(`stmd_memory_group_${group}_count`);
            if (!el) continue;
            const list = BETA_FEATURES.filter((feature) => feature.page === 'memory' && !feature.inFold && feature.memoryGroup === group);
            const enabled = list.filter((feature) => this.featureEnabled(feature)).length;
            el.textContent = t('beta.memoryGroup.count', { enabled, total: list.length });
        }
    },

    /** 更新一行：标签档位 + 开关可用性 + 已开功能的挂载状态。 */
    setState(feature, state) {
        const prev = this._state[feature.id];
        const prevBody = JSON.stringify(prev?.body ?? null);
        this._state[feature.id] = state;
        if (state.body) this._bodies[feature.id] = state.body;

        // 行状态挂到 DOM：样式据此决定「可用时不灰、不可用才灰」
        const row = document.querySelector(`.stmd-beta-row[data-beta="${feature.id}"], .stmd-patch[data-beta="${feature.id}"]`);
        if (row) row.dataset.state = state.state;
        if (feature.memoryGroup) this.updateMemoryGroupCounts();

        // 更新没有自己的开关 / 卡片了：探测结果直接决定「这台机器装了后端」标题下的新版本横条。
        if (feature.id === 'selfUpdate') {
            this.renderUpdateUi();
            return;
        }

        const reason = document.getElementById(`stmd_beta_${feature.id}_reason`);
        if (reason) {
            // 「用不了」的时候把原因直接写出来（不是只放在 chip 的 title 里让人猜）
            const show = ['unavailable', 'bad', 'error', 'offline'].includes(state.state);
            reason.style.display = show ? '' : 'none';
            reason.textContent = show ? String(state.detail || '') : '';
        }
        // 有真实统计就替换掉写死的收益文案（比如人设头像：几张 / 多少 MB）
        const benefitEl = document.getElementById(`stmd_beta_${feature.id}_benefit`);
        if (benefitEl && state.effect) benefitEl.textContent = state.effect;
        const chip = document.getElementById(`stmd_beta_${feature.id}_state`);
        if (chip) {
            const info = STATE_TEXT[state.state] || STATE_TEXT.error;
            // 有的 feature 的「不可用」不是后端的问题（例如 Service Worker 在 iOS App 的 WebView 里没有）。
            // interpret() 可以给一个 label 覆盖默认的「后端不可用」字样，原因仍写在 detail 里。
            chip.textContent = state.label || info.text;
            chip.dataset.tone = state.tone || info.tone;
            chip.title = state.detail || '';
        }

        const toggle = document.getElementById(`stmd_beta_${feature.id}_toggle`);
        const settings = this.getSettings()[feature.id];
        // 「直接开关型」功能（保存压缩、设置复用）的真实状态在模块自己的设置里
        const enabled = typeof feature.isEnabled === 'function' ? Boolean(feature.isEnabled()) : Boolean(settings?.enabled);
        const ready = state.state === 'ready';
        // 「可用」只表示后端能力在；开关已经打开的功能一律显示「已启用」。
        // 有自定义状态（如补丁总开关的 已物化 / 已还原）或 interpret 自带 label 的不覆盖。
        if (ready && chip && !state.label) {
            if (typeof feature.enabledStateLabel === 'function') {
                chip.textContent = feature.enabledStateLabel(enabled);
                chip.dataset.tone = enabled ? 'ok' : 'off';
            } else if (enabled) {
                chip.textContent = t('beta.enabledState');
                chip.dataset.tone = 'ok';
            }
        }

        if (toggle) {
            // 纯前端模式：所有后端功能一律显示「未勾选 + 不可用」——它们就是关着的，
            // 不因为 localStorage 里还留着上次的偏好而看起来「开着」。
            const pureFrontend = feature.backend !== false && Backend.mode() !== 'installed';
            // 只有「可用」才允许勾选；其余一律置灰，界面上不给操作入口。
            toggle.disabled = pureFrontend || !ready;
            toggle.checked = !pureFrontend && ready && enabled;
            // 折叠里的子项和补丁条目一样，用「已启用 / 已关闭」而不是「开启」
            const label = toggle.closest('.stmd-patch-toggle')?.querySelector('span');
            if (label) label.textContent = toggle.checked ? t('beta.enabledState') : t('beta.stateOff');
            // 两按钮与当前状态互斥：已启用时「启用」置灰、已关闭时「关闭」置灰；不可用时两个都置灰。
            for (const button of document.querySelectorAll?.(`[data-fold-toggle-id="${feature.id}"]`) || []) {
                const want = button.dataset.foldToggle === 'on';
                button.disabled = toggle.disabled || toggle.checked === want;
            }
        }

        if (!ready) {
            // 后端不在了：就地收起来，别让面板停在一个不工作的状态。
            this.unmount(feature);
            return;
        }

        // 个别功能（酒馆 Logo 替换）即使开关关着也要把上传面板挂出来，方便先传图再启用。
        if ((enabled || feature.alwaysMount === true) && !feature.directToggle) {
            // 酒馆本体升级是自定义面板：状态变了要重画，否则「重新检查」拿到新 tag / 新版本了界面也不动。
            // 内容没变时不重画（自动复查期间保住下拉框里用户选好的版本）。
            const bodyChanged = JSON.stringify(state.body ?? null) !== prevBody;
            // 自定义面板（iOS 修复 / 性能补丁 / 清理等）内容全由 body 渲染：探测回来数据变了
            // 必须重画，不然会停在旧状态（典型：开了物化总开关，面板还显示全部已关闭/可应用）。
            const changed = feature.id === 'tavernUpdate'
                ? (prev?.state !== state.state || bodyChanged)
                : (typeof feature.renderPanel === 'function' && bodyChanged);
            this.mount(feature, changed);
            this.renderDetail(feature, state.detail || '');
        }
        if (feature.inFold) this.updateFoldSummary(feature.inFold);
        // 配套的「后台生成恢复」面板依赖 perfPatches 的探测结果：它回来后重画一次
        if (feature.id === 'perfPatches') {
            const recovery = BETA_FEATURES.find((item) => item.id === 'resumeGen');
            if (recovery && this.stateOf(recovery.id).state === 'ready') this.mount(recovery, true);
        }
    },

    // ── 功能面板（只在探测通过且用户开启后渲染）────────────

    mount(feature, rerender = false) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel || (panel.dataset.mounted === '1' && !rerender)) {
            if (feature.id === 'resumeGen') PerfLog.syncRecoveryFallback();
            return;
        }
        panel.dataset.mounted = '1';
        panel.style.display = '';
        panel.innerHTML = panelHtml(feature, this);
        this.bindPanel(feature);
        this.syncFoldChildren(feature, panel);
        this.renderDetail(feature, this.stateOf(feature.id).detail || '');
        if (feature.id === 'resumeGen') PerfLog.syncRecoveryFallback();
    },

    unmount(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel) return;
        panel.dataset.mounted = '';
        panel.style.display = 'none';
        panel.innerHTML = '';
        if (feature.id === 'resumeGen') PerfLog.syncRecoveryFallback();
    },

    panelHtml(feature) {
        // 有自定义面板的功能（比如扩展体积清理）自己负责渲染
        if (typeof feature.renderPanel === 'function') return feature.renderPanel(feature, this);
        const buttons = (feature.actions || []).map((action, index) => (
            `<button type="button" data-beta-action="${index}">${action.label}</button>`
        )).join('');
        // 两行：上面是「现在什么情况」，下面是「上一次操作的结果」。
        // 以前只有一行，动作执行完把回执画上去，状态数字就被覆盖成 0 了。
        return `<div class="stmd-beta-line" id="stmd_beta_${feature.id}_detail"></div>
                            <div class="stmd-beta-line stmd-beta-effect" id="stmd_beta_${feature.id}_effect"></div>
                            <div class="stmd-beta-line stmd-beta-action-line" id="stmd_beta_${feature.id}_line"></div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">${t('beta.reloadPage')}</button>
                                ${buttons}
                            </div>`;
    },

    renderDetail(feature, text) {
        const el = document.getElementById(`stmd_beta_${feature.id}_detail`);
        if (el) el.textContent = text || '';

        // 「效果」行：告诉用户这个功能到底改善了什么（数字来自后端返回的体积累加）
        const effectEl = document.getElementById(`stmd_beta_${feature.id}_effect`);
        if (effectEl) {
            let line = '';
            if (typeof feature.effect === 'function') {
                try {
                    line = feature.effect(this.stateOf(feature.id).body || {}) || '';
                } catch {
                    line = '';
                }
            }
            effectEl.textContent = line;
            effectEl.style.display = line ? '' : 'none';
        }
    },

    renderLine(feature, text) {
        const line = document.getElementById(`stmd_beta_${feature.id}_line`);
        if (line) line.textContent = text || '';
    },

    bindPanel(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        if (!panel) return;
        if (typeof feature.bindPanel === 'function') {
            feature.bindPanel(feature, this, panel);
            return;
        }
        panel.querySelectorAll('[data-beta-action]').forEach((button) => {
            button.addEventListener('click', () => {
                const action = feature.actions[Number(button.dataset.betaAction)];
                if (action) this.runAction(feature, action);
            });
        });
        panel.querySelector(`#stmd_beta_${feature.id}_reload`)?.addEventListener('click', () => { void reloadWithCacheRefresh(); });
    },

    /**
     * 冲突文件逐项询问（网页版同样使用 1/2/3，不再用只有“确定/取消”的确认框）。
     * 返回 null 表示用户选了 2 否：停止本次补丁应用，本轮不写补丁源码。
     */
    async askConflictDecisions(targets) {
        const replaceTargets = [];
        const skipTargets = [];
        for (let index = 0; index < targets.length; index += 1) {
            const target = targets[index];
            const answer = window.prompt(
            t('beta.conflictPrompt', { index: index + 1, total: targets.length, count: targets.length, target }),
                '2',
            );
            if (answer === null || answer === undefined) return null;
            const choice = String(answer).trim();
            if (choice === '1') replaceTargets.push(target);
            else if (choice === '3') skipTargets.push(target);
            else if (choice === '2') return null;
            else index -= 1;
        }
        return { replaceTargets, skipTargets };
    },

    skippedConflictText(items) {
        return (Array.isArray(items) ? items : []).map((item) => {
            const target = item?.target || String(item);
            const reason = item?.source === 'upstream-original' ? t('beta.skipReasonUpstream') : t('beta.skipReasonExternal');
            return t('beta.skippedItem', { target, reason });
        }).join('\n');
    },

    /**
     * 更新并重启之后，按当前补丁开关重新对账；冲突时逐文件询问 1/2/3。
     * 补丁对账走新后端 /patches/reconcile；若用户选 2，更新本身已生效但本轮不写补丁。
     */
    async reconcilePatchesAfterUpdate(feature, extraNote = '') {
        this.renderLine(feature, t('beta.reconcilingReadOnly'));
        let result = await this.fetchJson('/api/plugins/tavern-tools/patches/reconcile', {
            method: 'POST', body: JSON.stringify({}), timeoutMs: 120000,
        });
        for (let round = 0; round < 3; round += 1) {
            if (result.status === 200 && result.body?.ok) {
                const changed = Array.isArray(result.body.changed) ? result.body.changed : [];
                const skipped = Array.isArray(result.body.skippedExternal) ? result.body.skippedExternal : [];
                const serverChanged = changed.some((target) => /^src[\\/]/.test(String(target)));
                const message = t('beta.reconcileDone', {
                    changed: changed.length ? t('beta.reconcileDoneChanged', { count: changed.length }) : '',
                    scope: serverChanged ? t('beta.reconcileDoneServerScope') : t('beta.reconcileDoneClientScope'),
                    skipped: skipped.length ? t('beta.reconcileDoneSkipped', { count: skipped.length }) : '',
                    extra: extraNote ? ` ${extraNote}` : '',
                });
                await this.probe(feature);
                this.renderLine(feature, message);
                return true;
            }
            const conflicts = Array.isArray(result.body?.conflicts)
                ? result.body.conflicts.map((item) => item?.target).filter(Boolean) : [];
            if (conflicts.length) {
                const decisions = await this.askConflictDecisions(conflicts);
                if (!decisions) {
                    await this.probe(feature);
                    this.renderLine(feature, t('beta.reconcileStopped', { extra: extraNote ? ` ${extraNote}` : '' }));
                    return false;
                }
                this.renderLine(feature, t('beta.reconcileChoices', {
                    replace: decisions.replaceTargets.length,
                    skip: decisions.skipTargets.length,
                }));
                result = await this.fetchJson('/api/plugins/tavern-tools/patches/reconcile', {
                    method: 'POST',
                    body: JSON.stringify({ replaceExternal: decisions.replaceTargets, skipExternal: decisions.skipTargets }),
                    timeoutMs: 120000,
                });
                continue;
            }
            const detail = result.body?.hint || result.body?.reason || (result.status ? `HTTP ${result.status}` : t('beta.backendNoResponse'));
            await this.probe(feature);
            this.renderLine(feature, t('beta.reconcileFailed', { detail, extra: extraNote ? ` ${extraNote}` : '' }));
            return false;
        }
        await this.probe(feature);
        this.renderLine(feature, t('beta.reconcileStillIncomplete'));
        return false;
    },

    /** 一键卸载后端：先只读预检并展示将保留的文件，用户确认后默认保留备份。 */
    async uninstallBackend() {
        const button = document.getElementById('stmd_backend_uninstall');
        const note = document.getElementById('stmd_backend_uninstall_note');
        if (button?.disabled) return;
        if (note) note.textContent = t('beta.preflightRunning');
        const pre = await this.fetchJson('/api/plugins/tavern-tools/uninstall/preflight', {
            method: 'POST', body: JSON.stringify({}), timeoutMs: 60000,
        });
        if (pre.status === 404) {
            if (note) note.textContent = t('beta.preflightNoEndpoint');
            return;
        }
        if (pre.status !== 200 || !pre.body?.ok) {
            if (note) {
                const reason = pre.body?.hint || pre.body?.reason || (pre.status ? `HTTP ${pre.status}` : t('beta.backendNoResponse'));
                const firstError = Array.isArray(pre.body?.errors) && pre.body.errors[0] ? pre.body.errors[0] : null;
                const first = firstError
                    ? (firstError.target
                        ? t('beta.errorWithTarget', { target: firstError.target, reason: firstError.reason || '' })
                        : (firstError.reason || ''))
                    : '';
                note.textContent = t('beta.preflightFailed', {
                    reason,
                    error: first ? t('beta.errorParenthetical', { error: first }) : '',
                });
            }
            return;
        }
        const restored = Array.isArray(pre.body.restored) ? pre.body.restored : [];
        const skipped = Array.isArray(pre.body.skippedExternal) ? pre.body.skippedExternal : [];
        const sync = pre.body.controlSync || {};
        const syncLine = sync.offline
            ? t('beta.uninstallerOffline', { version: sync.localVersion ? ` ${sync.localVersion}` : '' })
            : sync.updated ? t('beta.uninstallerUpdated', { version: sync.localVersion || t('beta.latest') }) : '';
        let summary = t('beta.preflightPassed', { count: restored.length });
        if (skipped.length) {
            summary += t('beta.preflightSkipped', {
                count: skipped.length,
                list: this.skippedConflictText(skipped.slice(0, 8)),
                more: skipped.length > 8 ? t('beta.preflightMoreSkipped', { count: skipped.length }) : '',
            });
        }
        if (syncLine) summary += `\n\n${syncLine}`;
        if (!window.confirm(t('beta.uninstallConfirm', { summary }))) {
            if (note) note.textContent = t('beta.uninstallCancelled');
            return;
        }
        const purge = window.confirm(t('beta.purgeConfirm'));
        if (button) button.disabled = true;
        if (note) {
            note.textContent = t('beta.uninstalling', {
                mode: purge ? t('beta.uninstallPurgeMode') : t('beta.uninstallKeepMode'),
            });
        }
        // 还原补丁 + 跑清理脚本可能超过探测用的 12 秒超时，这里单独放宽。
        const result = await this.fetchJson('/api/plugins/tavern-tools/uninstall', {
            method: 'POST', body: JSON.stringify({ purge }), timeoutMs: 120000,
        });
        const http = classifyHttp(result.status);
        if (http.state !== 'ok' || !result.body?.ok) {
            if (button) button.disabled = false;
            if (note) {
                const detail = result.body?.reason || (result.status ? `HTTP ${result.status}` : t('beta.backendNoResponse'));
                const tail = result.body?.output ? t('beta.outputSuffix', { output: String(result.body.output).slice(-300) }) : '';
                const skippedTail = result.body?.skippedExternal?.length
                    ? t('beta.uninstallSkipped', { count: result.body.skippedExternal.length }) : '';
                note.textContent = t('beta.uninstallFailed', { detail, tail, skipped: skippedTail });
            }
            return;
        }
        const backupNote = result.body?.purged ? t('beta.backupPurged') : t('beta.backupKept');
        if (result.body?.restarting) {
            if (note) note.textContent = t('beta.uninstalledRestarting', { backup: backupNote });
            await new Promise((resolve) => setTimeout(resolve, RESTART_GRACE_MS));
            let gone = false;
            for (let i = 0; i < RESTART_MAX_POLLS; i += 1) {
                try {
                    const response = await fetch('/api/plugins/tavern-tools/health', { cache: 'no-store' });
                    if (response.status === 404) { gone = true; break; }
                } catch { /* 重启过程中连接会断，继续等 */ }
                await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
            }
            if (gone) {
                if (note) note.textContent = t('beta.uninstalledReloading');
                try {
                    Backend.setMode('none');
                    Backend.clear();
                } catch { /* 隐私模式 */ }
                await new Promise((resolve) => setTimeout(resolve, 800));
                location.reload();
                return;
            }
            if (note) note.textContent = t('beta.uninstalledNoRestart', { backup: backupNote });
            if (button) button.disabled = false;
            return;
        }
        // Windows 手动模式没有自动重启通道：安装器已经清理完，用户重启一次酒馆即可。
        if (note) note.textContent = t('beta.uninstalledManualRestart', { backup: backupNote });
    },

    /**
     * 后端更新会重启酒馆：这段时间接口是断的。
     * 不要立刻 probe（那只会显示「后端报错」），而是轮询等它起来，再提示刷新。
     */
    async waitForRestart(feature) {
        const panel = document.getElementById(`stmd_beta_${feature.id}_panel`);
        const reload = panel?.querySelector(`#stmd_beta_${feature.id}_reload`);
        const started = Date.now();
        const elapsed = () => Math.max(1, Math.round((Date.now() - started) / 1000));
        this.renderLine(feature, t('beta.updatingWaiting'));

        let lastProbe = 'unknown';
        const alive = async () => {
            // 用不需要联网的本地健康检查判断“新进程回来了”。
            // update/check 会 git fetch，网络抖动时即使后端已重启也会被误判为没回来。
            const result = await this.fetchJson('/api/plugins/tavern-tools/health', { method: 'GET' });
            if (result.status !== 200) { lastProbe = 'down'; return false; }
            const uptime = Number(result.body?.uptime);
            // 「酒馆本体升级」的脚本要跑几十秒，这期间旧进程还会回 200 —— 只看 200 会在 3 秒时
            // 误报「重启完成」。新进程的 uptime 一定小于从开始等待到现在经过的时间；
            // 旧进程的 uptime 早就大于它。没有 uptime 字段的老后端退回只看 200。
            if (!Number.isFinite(uptime)) { lastProbe = 'ok'; return true; }
            if (uptime * 1000 <= Date.now() - started + 2000) { lastProbe = 'restarted'; return true; }
            lastProbe = 'old';
            return false;
        };

        // 等 3 秒再开始探：重启命令本身有 0.9 秒延迟，太快探到的是旧进程
        await new Promise((resolve) => setTimeout(resolve, RESTART_GRACE_MS));
        for (let i = 0; i < RESTART_MAX_POLLS; i += 1) {
            if (await alive()) {
                this.renderLine(feature, t('beta.restartComplete', { seconds: elapsed() }));
                if (reload) reload.style.display = '';
                await this.probe(feature);
                return true;
            }
            let detail = t('beta.updatingWaitingElapsed', { seconds: elapsed() });
            if (feature.id === 'tavernUpdate') {
                // 酒馆本体升级是 install.sh 在后台跑：读它写的进度文件，显示抓取 / 检出 / 装依赖 / 物化 / 重启到哪了。
                const stepResult = await this.fetchJson('/api/plugins/tavern-tools/update/tavern/progress', {
                    method: 'GET', timeoutMs: 1500,
                });
                const step = stepResult.status === 200 ? stepResult.body : null;
                if (step?.label) {
                    detail = t('beta.upgradeStepProgress', {
                        index: step.index,
                        total: step.total,
                        label: upgradeStepLabel(step),
                        seconds: elapsed(),
                    });
                }
            }
            this.renderLine(feature, detail);
            await new Promise((resolve) => setTimeout(resolve, RESTART_POLL_MS));
        }
        this.renderLine(feature, t(lastProbe === 'old' ? 'beta.updateRestartNotHappened' : 'beta.updateTimeout'));
        if (reload) reload.style.display = '';
        return false;
    },

    async runAction(feature, action) {
        // 危险动作先问一句（比如「立即更新」会重跑安装脚本）
        if (action.confirm && !window.confirm(action.confirm)) return false;
        // 更新会让酒馆重启；先记住更新前补丁是否处于物化状态，重启后再对账。
        let hadMaterializedPatches = false;
        if (action.reconcilePatchesAfterRestart) {
            const pre = await this.fetchJson('/api/plugins/tavern-tools/patches/mode', { method: 'GET' });
            hadMaterializedPatches = pre.status === 200 && Boolean(pre.body?.ok)
                && Number(pre.body?.summary?.patched || 0) > 0;
        }
        const updateAction = action.method === 'POST'
            && /\/api\/plugins\/tavern-tools\/update(?:\/tavern)?$/.test(String(action.path || ''));
        this.renderLine(feature, updateAction
            ? t('beta.withdrawing')
            : `${action.label}…`);
        let ticker = null;
        if (updateAction) {
            const requestStarted = Date.now();
            ticker = setInterval(() => {
                this.renderLine(feature, t('beta.updatingElapsed', {
                    seconds: Math.max(1, Math.round((Date.now() - requestStarted) / 1000)),
                }));
            }, 1000);
        }
        let result;
        try {
            result = await this.fetchJson(action.path, {
                method: action.method,
                body: action.method === 'GET' ? undefined : JSON.stringify(action.body || {}),
                ...(Number.isFinite(action.timeoutMs) ? { timeoutMs: action.timeoutMs } : {}),
            });
        } finally {
            if (ticker) clearInterval(ticker);
        }
        // 安装/物化遇到其他插件或手工改过的文件：后端预检零写入并把清单带回来。
        // 逐文件询问：1 是→备份替换；2 否→停止本次补丁应用；3→这个文件原样保留继续其它。
        if (result.status !== 200 && Array.isArray(result.body?.conflicts) && result.body.conflicts.length) {
            const targets = result.body.conflicts.map((item) => item.target).filter(Boolean);
            const decisions = await this.askConflictDecisions(targets);
            if (!decisions) {
                await this.probe(feature);
                this.renderLine(feature, t('beta.patchesStoppedInstallUpdate'));
                return false;
            }
            this.renderLine(feature, t('beta.reconcileChoicesRetry', {
                replace: decisions.replaceTargets.length,
                skip: decisions.skipTargets.length,
            }));
            result = await this.fetchJson(action.path, {
                method: action.method,
                body: JSON.stringify({
                    ...(action.body || {}),
                    replaceExternal: decisions.replaceTargets,
                    skipExternal: decisions.skipTargets,
                }),
                ...(Number.isFinite(action.timeoutMs) ? { timeoutMs: action.timeoutMs } : {}),
            });
        }
        const http = classifyHttp(result.status);
        if (http.state !== 'ok') {
            // 5xx 且后端说明了原因（比如脚本跑不起来）：当成「不可用」，把原因显示出来。
            if (result.body && result.body.reason) {
                const tail = result.body.output ? t('beta.outputSuffix', { output: String(result.body.output).slice(-500) }) : '';
                this.setState(feature, { state: 'unavailable', detail: `${String(result.body.hint || result.body.reason)}${tail}` });
                return false;
            }
            this.setState(feature, http);
            return false;
        }
        // 先显示这次动作的回执，再重新拉一次状态，避免「可清几份」停在旧数字。
        const custom = typeof feature.formatResult === 'function' ? feature.formatResult(result.body, action) : '';
        const message = custom || this.formatActionMessage(action, result.body);
        if (result.body && result.body.ok === false) {
            this.renderLine(feature, message);
            return false;
        }
        // 后端要重启时不能立刻 probe：那段时间接口是断的，只会显示"后端报错"
        if (result.body?.restarting) {
            const frontends = result.body?.frontends;
            let frontNote = '';
            if (frontends?.failed > 0) frontNote = t('beta.frontendsFailed', { failed: frontends.failed });
            else if (frontends && frontends.found === 0) frontNote = t('beta.frontEndNotGit');
            const restarted = await this.waitForRestart(feature);
            if (restarted && result.body?.withdraw?.withdrawn) {
                // 更新前自动还原源码时把辅助服务停了（撤离）；新进程回来了就让它们恢复。
                this.renderLine(feature, t('beta.restartRestoringServices'));
                await this.fetchJson('/api/plugins/tavern-tools/patches/unpark', { method: 'POST', body: '{}' });
            }
            let reconciled = false;
            if (restarted && action.reconcilePatchesAfterRestart && hadMaterializedPatches) {
                reconciled = true;
                await this.reconcilePatchesAfterUpdate(feature, frontNote);
            }
            if (restarted) {
                // 更新前源码被自动还原 / 更新后可能重新物化：补丁总开关的显示要跟着刷新。
                if (!reconciled) this.renderLine(feature, t('beta.refreshingPatchSwitch'));
                const patchMode = BETA_FEATURES.find((item) => item.id === 'patchMode');
                if (patchMode) await this.probe(patchMode);
            }
            if (restarted && !reconciled) {
                this.renderLine(feature, t('beta.updateCompleteReload', { frontNote: frontNote ? ` ${frontNote}` : '' }));
            }
            return restarted;
        }
        if (action.skipAfterAction) {
            // 比如「封存」：后端马上要重启/装死，这时候 probe 只会显示「后端报错」
            this.renderLine(feature, message);
            return true;
        }
        if (action.refresh) await this.probe(feature);
        this.renderLine(feature, message);
        return true;
    },

    /** 通用回执兜底：功能自己没给 formatResult 时才走这里。 */
    formatActionMessage(action, body) {
        if (!body) return action.method === 'GET' ? t('beta.statusRefreshed') : t('beta.done');
        if (body.restarting) return t('beta.updatedRestarting');
        if (body.hint) return String(body.hint);
        if (Array.isArray(body.deleted)) {
            return body.dryRun
                ? t('beta.previewDelete', { count: body.wouldDelete ?? 0, mb: body.savedMB ?? 0 })
                : t('beta.deletedStats', { count: body.deleted.length, mb: body.savedMB ?? 0 });
        }
        if (body.dryRun === true) return t('beta.previewComplete');
        return action.method === 'GET' ? t('beta.statusRefreshed') : t('beta.done');
    },
};
