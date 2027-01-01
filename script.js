import * as script from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';

import { ModelDisplayModule } from './modules/ModelDisplay.js';
import { PlaceholderModule, SloganInjectionModule } from './modules/Placeholder.js';
import { DetailsFoldModule } from './modules/DetailsFold.js';
import { LongChat } from './modules/LongChat.js';
import { ChatImages } from './modules/ChatImages.js';
import { PhoneContactsModule } from './modules/PhoneContacts.js';
import { ChatRecordsModule } from './modules/ChatRecords.js';
import { GlobalFontModule } from './modules/GlobalFont.js';
import { RecentFoldersModule } from './modules/RecentFolders.js';
import { UpdaterModule } from './modules/Updater.js';
import { PrivacyMaskModule } from './modules/PrivacyMask.js';
import { ThemeColorModule } from './modules/ThemeColor.js';
import { DayNightModule } from './modules/DayNight.js';
import { PersonaBranchModule } from './modules/PersonaBranch.js';
import { RoleSearch } from './modules/RoleSearchLite.js';
import { ZoomedAvatarFit } from './modules/ZoomedAvatarFit.js';
import { reloadWithCacheRefresh } from './modules/CacheRefresh.js';
import { ScrollbarModule } from './modules/Scrollbar.js';
import { RendererModule } from './modules/Renderer.js';
import { BootModule } from './modules/Boot.js';
import { PerfLog } from './modules/PerfLog.js';
import { ResumeGen } from './modules/ResumeGen.js';
import { SaveGzip } from './modules/SaveGzip.js';
import { AvatarOptimize } from './modules/AvatarOptimize.js';
import { SettingsCache } from './modules/SettingsCache.js';
import { SettingsPersist } from './modules/SettingsPersist.js';
import { FeatureHost } from './modules/FeatureHost.js';
import { WorldInfoUI } from './modules/WorldInfoUI.js';
import { WorldInfoDrag } from './modules/WorldInfoDrag.js';
import { WorldInfoFold } from './modules/WorldInfoFold.js';
import { WorldInfoFolders } from './modules/WorldInfoFolders.js';
import { WorldInfoMobileFit } from './modules/WorldInfoMobileFit.js';
import { WorldInfoToolbar } from './modules/WorldInfoToolbar.js';
import { WorldInfoGroups } from './modules/WorldInfoGroups.js';
import { PresetGroups } from './modules/PresetGroups.js';
import { PresetSafety } from './modules/PresetSafety.js';
import { TavernOptimize } from './modules/TavernOptimize.js';
import { CharacterDeleteWorldbook } from './modules/CharacterDeleteWorldbook.js';
import { GlobalChatSearch } from './modules/GlobalChatSearch.js';
import { ChatTopBar } from './modules/ChatTopBar.js';
import { StartupDiag } from './modules/StartupDiag.js';
import { PromptViewer } from './modules/PromptViewer.js';
import { TavernAudio } from './modules/TavernAudio.js';
import { SPresetExtras } from './modules/SPresetExtras.js';
import { PresetCollapse } from './modules/PresetCollapse.js';
import { PresetDrag } from './modules/PresetDrag.js';
import { RegexDrag } from './modules/RegexDrag.js';
import { RegexGroups } from './modules/RegexGroups.js';
import { RegexBatch } from './modules/RegexBatch.js';
import { EditBatch } from './modules/EditBatch.js';
import { WorldInfoBatch } from './modules/WorldInfoBatch.js';
import { t, loadLocaleMessages } from './modules/shared/messages.js';
import { searchTokens, matchesSearchTokens, buildSearchExcerpt } from './modules/shared/settings-search.js';
import { debug, escapeHtml } from './modules/util.js';

const DETAILS_FOLD_SETTINGS_KEY = 'details_fold_enabled';
const DEFAULT_DETAILS_FOLD_ENABLED = true;
const HEADER_ICON_DEFS = [
    { key: 'feedback', id: 'stmd_qq_group_copy', labelKey: 'script.headerIcons.feedback' },
    { key: 'refresh', id: 'misc_quick_refresh_btn', labelKey: 'script.headerIcons.refresh' },
    { key: 'search', id: 'stmd_global_search_open', labelKey: 'script.headerIcons.search' },
    { key: 'update', id: 'misc_update_btn', labelKey: 'script.headerIcons.update' },
];
const HEADER_ICON_EDITOR_ORDER = ['refresh', 'update', 'search', 'feedback'];

const SURFACE_TINT_VAR = '--stmd-solid-blur-tint';
let lastAdaptiveSurface = '';

function readRgbTriplet(value) {
    const match = String(value || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance(rgb) {
    const linear = rgb.map((channel) => {
        const value = channel / 255;
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(a, b) {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * 把主题里的“底色 tint”变成实色。有的主题（iOS 玻璃·夜）把 ChatTint 也写成 alpha 0，
 * 只取 RGB 就得到正确的深色。再用正文色的对比度验一次：底和字对比不够就按正文亮度
 * 反推一块中性底板（浅字→深底，深字→浅底）。最后写到 :root 同一变量上，所有用到
 * --stmd-solid-blur-tint 的菜单/选择条/更新弹窗一起生效。
 */
function syncAdaptiveSolidTint() {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    const rootStyle = getComputedStyle(root);
    const body = readRgbTriplet(getComputedStyle(document.body).color)
        || readRgbTriplet(rootStyle.getPropertyValue('--SmartThemeBodyColor'));
    if (!body) return;
    const chat = readRgbTriplet(rootStyle.getPropertyValue('--SmartThemeChatTintColor'));
    let surface = '';
    if (chat && contrastRatio(chat, body) >= 4.5) {
        surface = `rgb(${chat.map((channel) => Math.round(channel)).join(', ')})`;
    } else {
        const lightText = relativeLuminance(body) > 0.4;
        const base = lightText ? [14, 18, 17] : [250, 250, 248];
        const weight = 0.08;
        surface = `rgb(${base.map((channel, index) => Math.round(channel * (1 - weight) + body[index] * weight)).join(', ')})`;
    }
    if (surface === lastAdaptiveSurface && root.style.getPropertyValue(SURFACE_TINT_VAR) === surface) return;
    lastAdaptiveSurface = surface;
    root.style.setProperty(SURFACE_TINT_VAR, surface);
}

function watchAdaptiveSolidTint() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    let queued = false;
    const refresh = () => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => {
            queued = false;
            syncAdaptiveSolidTint();
        });
    };
    syncAdaptiveSolidTint();
    new MutationObserver(refresh).observe(document.documentElement, { attributes: true });
    if (document.body) new MutationObserver(refresh).observe(document.body, { attributes: true });
    // ST 换主题时不是改 :root 的 inline style，而是重写 <style id="custom-style"> 的内容。
    if (document.head) {
        new MutationObserver((mutations) => {
            if (mutations.some((mutation) => {
                const target = mutation.target;
                return target.parentElement?.id === 'custom-style'
                    || (target instanceof Element && target.id === 'custom-style');
            })) refresh();
        }).observe(document.head, { childList: true, subtree: true, characterData: true });
    }
    window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', refresh);
    document.addEventListener('stmd:day-night', refresh);
}

watchAdaptiveSolidTint();

// Safari/WebKit 会忽略嵌套在 #chat backdrop-filter 下的子模糊；iOS 上选择条用主题重点色的实色兜底。
if (typeof navigator !== 'undefined' && typeof document !== 'undefined'
    && (/iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))) {
    document.documentElement.classList.add('stmd-ios');
}

/** 面板外观的用户偏好：自定义模块分类 + 右上角图标显隐。默认保持现在的版式。 */
function getUiPrefs() {
    const root = (extension_settings.misc_beautify ||= {});
    let prefs = root.uiPrefs;
    if (!prefs || typeof prefs !== 'object') prefs = root.uiPrefs = {};
    if (!Array.isArray(prefs.customGroups)) prefs.customGroups = [];
    if (typeof prefs.useCustomGroups !== 'boolean') prefs.useCustomGroups = false;
    if (!prefs.headerIcons || typeof prefs.headerIcons !== 'object') prefs.headerIcons = {};
    for (const def of HEADER_ICON_DEFS) {
        if (typeof prefs.headerIcons[def.key] !== 'boolean') prefs.headerIcons[def.key] = false;
    }
    let seq = 0;
    prefs.customGroups = prefs.customGroups
        .filter((group) => group && typeof group === 'object')
        .map((group) => {
            if (!Array.isArray(group.modules)) group.modules = [];
            if (typeof group.name !== 'string') group.name = '';
            if (!group.id) group.id = `g${Date.now().toString(36)}${seq++}`;
            return group;
        });
    return prefs;
}

let combinedExtensionInitialized = false;
let settingsEventsBound = false;
let panelBuilt = false;
let betaModulePromise = null;

/**
 * 「测试中」整套（Beta.js + 面板/功能清单）只在设置面板真正要渲染时加载。
 * 它是首屏完全用不到的 ~400KB 源码，放主 bundle 会拖慢启动；这里动态 import 成一个独立 chunk。
 * deps 在加载完成后才注入（酒馆的 extension_settings / saveSettingsDebounced 只有入口文件拿得到）。
 */
async function loadBetaModule() {
    if (!betaModulePromise) {
        betaModulePromise = import('./modules/Beta.js').then(({ BetaModule }) => {
            BetaModule.deps = {
                extensionSettings: extension_settings,
                saveSettings: () => script.saveSettingsDebounced(),
            };
            return BetaModule;
        }).catch((error) => {
            betaModulePromise = null;
            throw error;
        });
    }
    return betaModulePromise;
}

function getDetailsFoldEnabled() {
    const settings = extension_settings.misc_beautify || {};

    if (settings[DETAILS_FOLD_SETTINGS_KEY] === undefined) {
        settings[DETAILS_FOLD_SETTINGS_KEY] = DEFAULT_DETAILS_FOLD_ENABLED;
        extension_settings.misc_beautify = settings;
    }

    return settings[DETAILS_FOLD_SETTINGS_KEY] === true;
}

function setDetailsFoldEnabled(enabled) {
    if (!extension_settings.misc_beautify) {
        extension_settings.misc_beautify = {};
    }

    extension_settings.misc_beautify[DETAILS_FOLD_SETTINGS_KEY] = Boolean(enabled);
}

/**
 * 单个模块出错不能拖着别的模块和设置面板一起死：
 * 以前所有 init 包在一层 try/catch 里，任意一个同步抛错 → 面板不插入、后面全部不跑，
 * 而防重入标志已经置位，用户连「关掉坏模块」的入口都没有。
 */
function runModule(name, fn) {
    const startedAt = performance.now();
    try {
        const result = fn();
        if (result && typeof result.catch === 'function') {
            result.catch((error) => console.error(`[小美化集] ${name} 初始化失败:`, error));
        }
        return true;
    } catch (error) {
        console.error(`[小美化集] ${name} 初始化失败:`, error);
        // 启动诊断包要能看到是哪个模块、什么错误；不改变原有失败行为。
        try {
            const boot = (globalThis.__stmdBoot ||= {});
            const errors = (boot.errors ||= []);
            errors.push({
                name,
                at: Date.now(),
                message: String(error?.message || error).slice(0, 400),
                stack: String(error?.stack || '').slice(0, 1000),
            });
            if (errors.length > 50) errors.shift();
        } catch { /* 记账失败不影响原有流程 */ }
        return false;
    } finally {
        // 启动测速（性能优化页）从这里取每个模块的耗时。异步模块只算同步那一段，
        // 记账本身出错绝不拖累初始化，所以还是包一层 try。
        try {
            const boot = (globalThis.__stmdBoot ||= {});
            (boot.modules ||= []).push({ name, ms: performance.now() - startedAt });
        } catch { /* 计时失败不影响原有流程 */ }
    }
}

/**
 * 单页卡片：右侧开关只负责开/关，点卡片其它地方展开详情。
 * 详情容器保留原来的 id（模块会往里面 render / bind），但不再用「详细设置」再折一层。
 */
function renderFeatureCard({ key, title, search, tabs, checked, toggleId, panelId, panelHtml = '', note = '' }) {
    const bodyHtml = panelHtml || (note
        ? `<div class="sub-setting-description">${note}</div>`
        : '');
    const hasBody = Boolean(bodyHtml);
    return `
                    <div class="stmd-card${hasBody ? ' stmd-card-expandable' : ''}${checked ? '' : ' stmd-card-off'}" data-stmd-card="${key}" data-stmd-tabs="${tabs}" data-stmd-search="${search}">
                        <div class="stmd-card-head"${hasBody ? ' role="button" tabindex="0" aria-expanded="false"' : ''}>
                            <span class="stmd-card-dot${checked ? ' on' : ''}" aria-hidden="true"></span>
                            <div class="stmd-card-main">
                                <div class="stmd-card-title">${title}</div>
                                <div class="stmd-card-sub" data-stmd-sub="${key}">${checked ? t('script.state.on') : t('script.state.off')}</div>
                            </div>
                            <label class="stmd-switch" title="${t('script.card.toggleTitle', { title })}">
                                <input type="checkbox" id="${toggleId}" ${checked ? 'checked' : ''} aria-label="${title}">
                                <span class="stmd-switch-track" aria-hidden="true"><span class="stmd-switch-knob"></span></span>
                            </label>
                            ${hasBody ? '<i class="fa-solid fa-chevron-down stmd-card-chev" aria-hidden="true"></i>' : ''}
                        </div>
                        ${hasBody ? `<div class="stmd-card-body" id="${panelId}" style="display: none;">${bodyHtml}</div>` : ''}
                    </div>`;
}


function initializeCombinedExtension() {
    if (combinedExtensionInitialized) return;
    combinedExtensionInitialized = true;

    try {
        globalThis.__stmdDebug = !!extension_settings.misc_beautify?.debug;
        window.__stmdGlobalFont = GlobalFontModule;
        window.__stmdRenderer = RendererModule;
        window.__stmdUpdater = UpdaterModule;
        window.__stmdPrivacy = PrivacyMaskModule;
        window.__stmdModelDisplay = ModelDisplayModule;   // 调试/自测出口
        window.__stmdDayNight = DayNightModule;           // 调试/自测出口
        window.__stmdPersonaBranch = PersonaBranchModule; // 调试/自测出口
        window.__stmdPhoneContacts = PhoneContactsModule; // 调试/自测出口
        window.__stmdChatRecords = ChatRecordsModule;     // 调试/自测出口

        // 面板内容很贵（10 个模块的 HTML），但它要等用户打开设置才用得上：
        // 这里只插抽屉外壳，内容交给 buildPanel() 在「首次可见 / 用户点开 / 空闲」时建。
        mountPanelShell();
        runIncidentInits();
        schedulePanelBuild();

        debug('初始化完成。');
    } catch (error) {
        console.error('[小美化集] 初始化时发生致命错误:', error);
    }
}

/**
 * 各模块的 init：不依赖设置面板，必须在激活时就跑（皮肤、打码、模型名都在这里）。
 * 顺序按「谁影响第一屏」排：渲染器接管卡片 → 打码（渲染前钩子）→ 其余。
 * 以前渲染器排在壁纸取色/滚动条之后，而壁纸采样要 ~94ms、滚动条 ~79ms，
 * 等于卡片多裸奔 170ms。
 */
function runIncidentInits() {
    runModule('启动诊断', () => StartupDiag.init());
    runModule('启动测速', () => BootModule.init());
    runModule('卡顿日志', () => PerfLog.init());
    runModule('后台生成恢复', () => ResumeGen.init());   // 只挂事件监听；fetch 接管由 FeatureHost 决定
    runModule('保存压缩', () => SaveGzip.init());
    // 必须在 SaveGzip 之后装：套成最外层，被去重跳过的保存根本不会进压缩那一层
    runModule('设置复用', () => SettingsCache.init());
    // 设置跨会话复用 / 头像缩图 / 生成代理的 fetch 接管：统一由 FeatureHost 在「查到后端 + 用户开着」时挂载
    runModule('后端能力发现', () => {
        const run = () => void FeatureHost.applyFeatures();
        if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 3000 });
        else setTimeout(run, 1200);
    });
    runModule('苹果渲染器', () => RendererModule.init());
    runModule('打码模式', () => PrivacyMaskModule.init());
    runModule('模型显示', () => ModelDisplayModule.init());
    runModule('输入框', () => PlaceholderModule.init());
    // 显示优化：世界书 chips / 紧凑条目 / 拖拽。纯前端，不依赖后端。
    runModule('世界书显示优化', () => WorldInfoUI.init());
    runModule('世界书拖拽', () => WorldInfoDrag.init());
    runModule('世界书工具栏', () => WorldInfoToolbar.init());
    runModule('世界书折叠', () => WorldInfoFold.init());
    runModule('世界书分组', () => WorldInfoGroups.init());
    runModule('世界书文件夹', () => WorldInfoFolders.init());
    runModule('世界书移动端防溢出', () => WorldInfoMobileFit.init());
    runModule('预设分组', () => PresetGroups.init());
    runModule('预设安全', () => PresetSafety.init());
    runModule('酒馆助手优化迁移', () => TavernOptimize.init());
    runModule('删除角色提示世界书', () => CharacterDeleteWorldbook.init());
    runModule('预设附加能力', () => {
        SPresetExtras.init();
        // 默认开关 / 预设附加能力的默认值首次补进 display 后落盘，卸载酒馆助手也还在
        script.saveSettingsDebounced?.();
    });
    runModule('全局查找', () => GlobalChatSearch.init());
    runModule('聊天顶栏', () => ChatTopBar.init());
    runModule('查看提示词', () => PromptViewer.init());
    runModule('音频播放器', () => {
        TavernAudio.init();
        TavernAudio.bindSettingsEvents(document);
        // 从 tavern_helper.audio 克隆过来的新配置落盘，以后不再依赖旧扩展的字段
        script.saveSettingsDebounced?.();
    });
    runModule('预设折叠', () => PresetCollapse.init());
    runModule('预设拖拽', () => PresetDrag.init());
    runModule('正则拖拽', () => RegexDrag.init());
    runModule('正则分组', () => RegexGroups.init());
    runModule('正则开关批量生效', () => RegexBatch.init());
    runModule('人设编辑批量保存', () => EditBatch.init());
    runModule('世界书编辑批量保存', () => WorldInfoBatch.init());
    runModule('长聊天离屏渲染', () => LongChat.init());
    runModule('聊天图片离屏卸载', () => ChatImages.init());
    runModule('翻设备·玩家设备内容', () => PhoneContactsModule.init());
    runModule('翻聊天记录', () => ChatRecordsModule.init());
    // 头像优化要后端缩图接口：启动时不接管，等 FeatureHost 查到后端再挂（见上）
    runModule('全局字体', () => GlobalFontModule.init());
    runModule('标语注入', () => SloganInjectionModule.init());
    runModule('主页分组', () => RecentFoldersModule.init());
    // 壁纸取色要尽早跑：滚动条想用「壁纸重点色」时依赖它
    runModule('壁纸取色', () => ThemeColorModule.init());
    runModule('滚动条', () => ScrollbarModule.init());
    // 昼夜模式要能换壁纸/换主题：等酒馆把主题下拉和壁纸列表准备好之后再跑，
    // 同时排在上面几个之后——换壁纸会让壁纸取色重算，先让它们都就位。
    runModule('昼夜模式', () => DayNightModule.init());
    // 人设分支：只往人设面板里注入下拉组和两个按钮，面板没开时什么都不做
    runModule('人设分支', () => PersonaBranchModule.init());
    // 角色/人设搜索：结果单独展示，不重建原生分页列表（失败会自动退回原生搜索）
    runModule('角色搜索轻量结果', () => RoleSearch.init());
    // 放大头像（.zoomed_avatar）按「顶栏底 ~ 输入框顶」限制高度，小屏/方屏下不再盖住右上角 X
    runModule('放大头像适配', () => ZoomedAvatarFit.init());
    if (getDetailsFoldEnabled()) {
        runModule('折叠框收起', () => DetailsFoldModule.init());
    }
}

/** 设置面板的内容（除抽屉外壳以外的全部 HTML）。只在 buildPanel() 里调用一次。 */
async function renderPanelContent() {
    const detailsFoldEnabled = getDetailsFoldEnabled();
    const beta = await loadBetaModule();
    return `
                    <div class="stmd-panel-head">
                        <div class="version-row">
                            <span class="stmd-header-icon-group" id="stmd_header_icon_group">
                                <i
                                    id="stmd_icon_overflow_btn"
                                    class="fa-solid fa-ellipsis"
                                    title="${t('script.headerIcons.moreTitle')}"
                                    aria-label="${t('script.headerIcons.moreTitle')}"
                                    aria-controls="stmd_header_icons"
                                    role="button"
                                    tabindex="0"
                                    aria-expanded="false"
                                ></i>
                                <span class="stmd-header-icons" id="stmd_header_icons">
                                    <i
                                        id="stmd_qq_group_copy"
                                        class="fa-brands fa-qq"
                                        title="${t('script.feedback.copyTitle')}"
                                        aria-label="${t('script.feedback.copyTitle')}"
                                        role="button"
                                        tabindex="0"
                                    ></i>
                                    <i
                                        id="misc_quick_refresh_btn"
                                        class="fa-solid fa-arrows-rotate"
                                        title="${t('script.panel.reloadTitle')}"
                                        role="button"
                                        tabindex="0"
                                    ></i>
                                    <i
                                        id="stmd_global_search_open"
                                        class="fa-solid fa-magnifying-glass"
                                        title="${t('script.panel.globalSearchTitle')}"
                                        role="button"
                                        tabindex="0"
                                    ></i>
                                    <i
                                        id="misc_update_btn"
                                        class="fa-solid fa-cloud-arrow-down"
                                        title="${t('script.panel.checkUpdatesTitle')}"
                                        role="button"
                                        tabindex="0"
                                    ></i>
                                </span>
                            </span>
                            <span
                                class="version-indicator"
                                id="model_display_version_indicator"
                            ></span>
                        </div>

                        <div class="stmd-panel-tabs" role="tablist" aria-label="${t('script.panel.categoryLabel')}">
                            <div class="stmd-panel-tab on" data-stmd-tab="common" role="tab" tabindex="0" aria-selected="true">${t('script.tab.common')}</div>
                            <div class="stmd-panel-tab" data-stmd-tab="chat" role="tab" tabindex="0" aria-selected="false">${t('script.tab.chat')}</div>
                            <div class="stmd-panel-tab" data-stmd-tab="roles" role="tab" tabindex="0" aria-selected="false">${t('script.tab.roles')}</div>
                            <div class="stmd-panel-tab" data-stmd-tab="appearance" role="tab" tabindex="0" aria-selected="false">${t('script.tab.appearance')}</div>
                            <div class="stmd-panel-tab" data-stmd-tab="privacy" role="tab" tabindex="0" aria-selected="false">${t('script.tab.privacy')}</div>
                            <div class="stmd-panel-tab" data-stmd-tab="advanced" role="tab" tabindex="0" aria-selected="false">${t('script.tab.advanced')}</div>
                        </div>

                        <div class="stmd-search-row">
                            <input
                                type="search"
                                id="stmd_settings_search"
                                class="text_pole"
                                placeholder="${t('script.panel.searchPlaceholder')}"
                                autocomplete="off"
                            >
                            <label class="stmd-only-on" title="${t('script.panel.onlyEnabledTitle')}">
                                <input type="checkbox" id="stmd_only_enabled">
                                <span>${t('script.panel.onlyEnabled')}</span>
                            </label>
                        </div>
                    </div>

                    <div id="stmd_search_hits" class="stmd-search-hits" hidden></div>

                    <!-- 渲染器保留原来的分组头：它是主打功能，运行状态有专门的视觉 -->
                    <div class="stmd-group" data-group="render" data-stmd-tabs="common advanced" data-stmd-search="渲染器 apple ios webkit 前端卡 html renderer">
                        <div class="stmd-group-head" role="button" tabindex="0" aria-expanded="false">
                            <span>${t('script.renderer.groupTitle')}</span>
                            <span class="stmd-group-state" id="stmd_render_group_state"></span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">
                            ${RendererModule.renderSettingsHtml()}
                        </div>
                    </div>

                    ${renderFeatureCard({
                        key: 'chatTopBar',
                        title: t('script.card.chatTopBar.title'),
                        search: '聊天 顶栏 记录 搜索 翻页 refresh top bar chat history',
                        tabs: 'chat',
                        checked: ChatTopBar.getSettings().enabled,
                        toggleId: 'misc_chat_topbar_toggle',
                        panelId: 'chat_topbar_settings_panel',
                        panelHtml: ChatTopBar.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'model',
                        title: t('script.card.model.title'),
                        search: '模型 名称 显示 model name 图标 映射',
                        tabs: 'common chat',
                        checked: ModelDisplayModule.getSettings().enabled,
                        toggleId: 'misc_model_display_toggle',
                        panelId: 'model_display_settings_panel',
                        panelHtml: ModelDisplayModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'placeholder',
                        title: t('script.card.placeholder.title'),
                        search: '输入框 文字 替换 标语 占位 placeholder 文案',
                        tabs: 'common chat',
                        checked: PlaceholderModule.getSettings().enabled,
                        toggleId: 'misc_placeholder_toggle',
                        panelId: 'placeholder_settings_panel',
                        panelHtml: PlaceholderModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'tavernAudio',
                        title: t('script.card.tavernAudio.title'),
                        search: '音频 bgm 环境音 音乐 播放 播放列表 ambient music playlist audio',
                        tabs: 'common chat',
                        checked: TavernAudio.isEnabled(),
                        toggleId: 'misc_tavern_audio_toggle',
                        panelId: 'tavern_audio_settings_panel',
                        panelHtml: TavernAudio.renderSettingsHtml({ showGlobal: false }),
                    })}

                    ${renderFeatureCard({
                        key: 'detailsFold',
                        title: t('script.card.detailsFold.title'),
                        search: '折叠框 收起 折叠 消息 details fold',
                        tabs: 'chat',
                        checked: detailsFoldEnabled,
                        toggleId: 'misc_details_fold_toggle',
                        panelId: 'details_fold_settings_panel',
                        note: t('script.card.detailsFold.note'),
                    })}

                    ${renderFeatureCard({
                        key: 'phoneContacts',
                        title: t('script.card.phoneContacts.title'),
                        search: '翻设备 设备 手机 终端 通讯器 通讯录 联系人 应用 助手 模拟器 工具 社交 角色卡 聊天记录 聊天历史 翻聊天记录 查看记录 偷看 偷窥 查记录 chat history records log device terminal content tool',
                        tabs: 'chat',
                        checked: PhoneContactsModule.getSettings().enabled,
                        toggleId: 'misc_phone_contacts_toggle',
                        panelId: 'phone_contacts_settings_panel',
                        panelHtml: PhoneContactsModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'personaBranch',
                        title: t('script.card.personaBranch.title'),
                        search: '人设 分支 同位异构体 persona branch 角色',
                        tabs: 'common roles',
                        checked: PersonaBranchModule.getSettings().enabled,
                        toggleId: 'misc_persona_branch_toggle',
                        panelId: 'persona_branch_settings_panel',
                        note: t('script.card.personaBranch.note'),
                    })}

                    ${renderFeatureCard({
                        key: 'roleSearch',
                        title: t('script.card.roleSearch.title'),
                        search: '搜索 角色 人设 虚拟角色 用户角色 结果 轻量 不重建 重排 role search persona',
                        tabs: 'common roles',
                        checked: RoleSearch.isEnabled(),
                        toggleId: 'misc_role_search_lite_toggle',
                        panelId: 'role_search_settings_panel',
                        panelHtml: `<label class="checkbox_label" title="${t('script.roleSearch.nameOnlyTitle')}"><input type="checkbox" id="misc_persona_search_name_only_toggle" ${RoleSearch.isNameOnlyEnabled() ? 'checked' : ''}><span>${t('script.roleSearch.nameOnly')}</span></label><div class="sub-setting-description">${t('script.roleSearch.note')}</div>`,
                    })}

                    ${renderFeatureCard({
                        key: 'scrollbar',
                        title: t('script.card.scrollbar.title'),
                        search: '滚动条 美化 scrollbar 色条 图片 svg',
                        tabs: 'appearance',
                        checked: ScrollbarModule.getSettings().featureEnabled,
                        toggleId: 'misc_scrollbar_toggle',
                        panelId: 'scrollbar_settings_panel',
                        panelHtml: ScrollbarModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'font',
                        title: t('script.card.font.title'),
                        search: '字体 全局 font 字体文件',
                        tabs: 'appearance',
                        checked: GlobalFontModule.getSettings().enabled,
                        toggleId: 'misc_global_font_toggle',
                        panelId: 'global_font_settings_panel',
                        panelHtml: GlobalFontModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'themeColor',
                        title: t('script.card.themeColor.title'),
                        search: '壁纸 取色 主色 重点色 theme color 颜色',
                        tabs: 'appearance',
                        checked: ThemeColorModule.getSettings().enabled !== false,
                        toggleId: 'misc_theme_color_toggle',
                        panelId: 'theme_color_settings_panel',
                        panelHtml: ThemeColorModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'zoomedAvatarFit',
                        title: t('script.card.zoomedAvatarFit.title'),
                        search: '放大头像 大头像 关闭 X 顶栏 遮挡 方屏 小屏 矮屏 zoomed avatar close top bar height',
                        tabs: 'common appearance',
                        checked: ZoomedAvatarFit.isEnabled(),
                        toggleId: 'misc_zoomed_avatar_fit_toggle',
                        panelId: 'zoomed_avatar_fit_settings_panel',
                        note: t('script.card.zoomedAvatarFit.note'),
                    })}

                    ${renderFeatureCard({
                        key: 'dayNight',
                        title: t('script.card.dayNight.title'),
                        search: '昼夜 模式 日夜 壁纸 主题 day night',
                        tabs: 'common appearance',
                        checked: DayNightModule.getSettings().enabled,
                        toggleId: 'misc_day_night_toggle',
                        panelId: 'day_night_settings_panel',
                        panelHtml: DayNightModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'privacy',
                        title: t('script.card.privacy.title'),
                        search: '打码 隐私 名字 头像 屏蔽 privacy mask',
                        tabs: 'common privacy',
                        checked: PrivacyMaskModule.getSettings().enabled,
                        toggleId: 'misc_privacy_mask_toggle',
                        panelId: 'privacy_mask_settings_panel',
                        panelHtml: PrivacyMaskModule.renderSettingsHtml(),
                    })}

                    ${renderFeatureCard({
                        key: 'recent',
                        title: t('script.card.recent.title'),
                        search: '主页 最近聊天 分组 文件夹 recent',
                        tabs: 'roles',
                        checked: RecentFoldersModule.getSettings().enabled,
                        toggleId: 'misc_recent_folders_toggle',
                        panelId: 'recent_folders_settings_panel',
                        panelHtml: RecentFoldersModule.renderSettingsHtml(),
                    })}

                    <!-- 测试中：依赖自建后端。没有后端的用户看到的是一整块灰的说明，
                         不发请求、不报错；展开这一组才会探测一次。 -->
                    <div class="stmd-beta-wrap" data-stmd-tabs="advanced" data-stmd-search="测试 后端 小优化集 去重 头像优化 背景压缩 beta backend">
                        ${beta.renderSettingsHtml()}
                    </div>

                    <div class="stmd-advanced" data-stmd-tabs="advanced" data-stmd-search="调试 日志 debug 模块 分组 分类 图标 角标 反馈 设置">
                        <div class="stmd-group stmd-group-settings" data-group="settings">
                            <div class="stmd-group-head" role="button" tabindex="0" aria-expanded="false">
                                <span>${t('script.advanced.foldSummary')}</span>
                                <i class="fa-solid fa-gear stmd-group-settings-gear" aria-hidden="true"></i>
                            </div>
                            <div class="stmd-group-body">
                                <label class="checkbox_label" title="${t('script.advanced.debugLogTitle')}">
                                    <input type="checkbox" id="misc_debug_log" ${extension_settings.misc_beautify?.debug ? 'checked' : ''}>
                                    <span>${t('script.advanced.debugLog')}</span>
                                </label>
                                <div class="stmd-layout-blocks">
                                    <div class="stmd-layout-block">
                                        <div class="stmd-section-label">${t('script.layout.sectionLabel')}</div>
                                        <label class="checkbox_label" title="${t('script.layout.useCustomTitle')}">
                                            <input type="checkbox" id="stmd_custom_groups_toggle">
                                            <span>${t('script.layout.useCustom')}</span>
                                        </label>
                                        <div class="stmd-beta-note">${t('script.layout.note')}</div>
                                        <div id="stmd_module_groups_editor" class="stmd-layout-groups"></div>
                                        <div class="stmd-layout-actions">
                                            <button type="button" id="stmd_module_group_add">${t('script.layout.addGroup')}</button>
                                            <button type="button" id="stmd_module_layout_reset">${t('script.layout.reset')}</button>
                                        </div>
                                    </div>
                                    <div class="stmd-layout-block">
                                        <div class="stmd-section-label">${t('script.headerIcons.sectionLabel')}</div>
                                        <div class="stmd-beta-note">${t('script.headerIcons.note')}</div>
                                        <div id="stmd_header_icons_editor" class="stmd-header-icons-editor"></div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div id="stmd_search_empty" class="stmd-search-empty" style="display: none;">${t('script.search.empty')}</div>
    `;
}


/** 抽屉外壳：先让「小美化集」出现在设置区里，内容稍后再填。 */
function mountPanelShell() {
    // 防止热重载或重复初始化时重复插入设置面板。
    $('#misc_beautify_settings').remove();
    $('#extensions_settings').append(`
            <div id="misc_beautify_settings" class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>${t('script.panel.title')}</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>

                <div class="inline-drawer-content" style="display: none;"></div>
            </div>`);
}

/**
 * 让出一次主线程，把后面的工作放到下一个任务里。
 * 面板的绑定/刷新加起来约 100ms（4x 节流下实测），一口气做完会顶出一个长任务；
 * 拆成「一步一个任务」后每步只有几毫秒，用户此时点击/滚动能立刻响应。
 * Chrome 支持 scheduler.yield 时优先用它（比 setTimeout(0) 更不容易被后台任务挤后）。
 */
function yieldToMain() {
    return new Promise((resolve) => {
        try {
            if (typeof globalThis.scheduler?.yield === 'function') {
                globalThis.scheduler.yield().then(resolve, resolve);
                return;
            }
        } catch { /* 走 setTimeout 兜底 */ }
        setTimeout(resolve, 0);
    });
}

/** 建好内容之后要做的一串初始化：拆成单步，每步之间让出主线程。 */
function panelBindSteps() {
    return [
        ['模型显示设置', () => ModelDisplayModule.bindSettingsEvents()],
        ['输入框设置', () => PlaceholderModule.bindSettingsEvents()],
        ['全局字体设置', () => GlobalFontModule.bindSettingsEvents()],
        ['壁纸取色设置', () => ThemeColorModule.bindSettingsEvents()],
        ['昼夜模式设置', () => DayNightModule.bindSettingsEvents()],
        ['滚动条设置', () => ScrollbarModule.bindSettingsEvents()],
        ['渲染器设置', () => RendererModule.bindSettingsEvents()],
        ['测试中设置', () => loadBetaModule().then((mod) => mod.bindSettingsEvents())],
        ['打码设置', () => PrivacyMaskModule.bindSettingsEvents()],
        ['主页分组设置', () => RecentFoldersModule.bindSettingsEvents()],
        ['翻设备设置', () => PhoneContactsModule.bindSettingsEvents()],
        ['翻聊天记录设置', () => ChatRecordsModule.bindSettingsEvents()],
        ['聊天顶栏设置', () => ChatTopBar.bindSettingsEvents()],
    ];
}

/** 构建面板内容并绑定事件；重复调用安全（失败会允许下次重试）。异步：绑定分帧做。 */
async function buildPanel() {
    if (panelBuilt) return;
    const content = document.querySelector('#misc_beautify_settings .inline-drawer-content');
    if (!content) return;
    panelBuilt = true;
    try {
        const t0 = performance.now();
        const html = await renderPanelContent();
        const t1 = performance.now();
        content.innerHTML = html;
        const t2 = performance.now();

        if (!settingsEventsBound) {
            bindMainSettingsEvents();
            settingsEventsBound = true;
        }

        // 先建好 HTML，再把每个模块的绑定拆到单独的任务里（见 yieldToMain 的注释）
        for (const [name, fn] of panelBindSteps()) {
            await yieldToMain();
            runModule(name, fn);
        }
        const t3 = performance.now();

        await afterPanelBuild();
        const t4 = performance.now();
        // 面板构建各段耗时：写进启动测速的 __stmdBoot（和 runModule 的模块耗时同一处）
        try {
            const boot = (globalThis.__stmdBoot ||= {});
            boot.panel = {
                content: Math.round(t1 - t0), parse: Math.round(t2 - t1),
                bind: Math.round(t3 - t2), after: Math.round(t4 - t3), htmlLen: html.length,
            };
        } catch { /* ignore */ }
        debug('设置面板已构建。');
    } catch (error) {
        // 构建失败要允许下次重试，否则用户就永远没有设置入口了
        panelBuilt = false;
        console.error('[小美化集] 设置面板构建失败:', error);
    }
}

/** 面板建好之后，把 init 阶段填不进去的「从设置读出来的界面状态」补一遍。异步：逐步让出主线程。 */
async function afterPanelBuild() {
    const steps = [
        ['模型版本号', () => ModelDisplayModule.checkForUpdates()],
        ['昼夜模式面板', () => {
            DayNightModule.refreshUi();
            DayNightModule.watchPanel();
            // 面板上的两个下拉要选项：列表只在面板建好时拉一次（以前是启动时就拉，白等）
            void DayNightModule.refreshLists();
        }],
        ['滚动条面板', () => ScrollbarModule.refreshUi()],
        ['渲染器面板', () => RendererModule.refreshStatusUi()],
        ['卡顿日志面板', () => PerfLog.bind()],
    ];
    for (const [name, fn] of steps) {
        await yieldToMain();
        runModule(name, fn);
    }
}

/**
 * 什么时候建面板：
 *   ① 设置区第一次可见（打开任意设置抽屉）；
 *   ② 用户直接点「小美化集」标题（capture 阶段先建，避免展开时空白）；
 *   ③ 空闲兜底（设置搜索 / 程序化展开也要能看到内容）。
 * 三个入口都调 buildPanel()，它自己是幂等的。
 */
function schedulePanelBuild() {
    const build = () => buildPanel();

    const settings = document.getElementById('extensions_settings');
    if (settings && 'IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            io.disconnect();
            build();
        });
        io.observe(settings);
    }

    document.addEventListener('pointerdown', (event) => {
        if (/** @type {Element} */ (event.target)?.closest?.('#misc_beautify_settings .inline-drawer-toggle')) build();
    }, { capture: true, passive: true });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (/** @type {Element} */ (event.target)?.closest?.('#misc_beautify_settings .inline-drawer-toggle')) build();
    }, true);

    // 空闲兜底放到 15s：3s 空闲就建面板会把 Beta 懒加载块在启动阶段提前拉起来，
    // 既抵消了懒加载，又让 Boot 的「完全稳定」包含这块 parse；用户点开设置区
    // （上面的 pointerdown / keydown / IntersectionObserver）仍然会立刻 build。
    setTimeout(build, 15000);
}

function bindMainSettingsEvents() {
    $(document).on('change.miscBeautify', '#misc_model_display_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = ModelDisplayModule.getSettings();

        settings.enabled = enabled;

        ModelDisplayModule.rerenderAllModelNames(!enabled);

        if (enabled) {
            ModelDisplayModule.startObservers();
        } else {
            ModelDisplayModule.stopObservers();
        }

        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_placeholder_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = PlaceholderModule.getSettings();

        settings.enabled = enabled;

        if (enabled) {
            PlaceholderModule.init();
        } else {
            PlaceholderModule.cleanup?.();
            PlaceholderModule.stopPlaceholderObserver?.();

            const textarea = document.getElementById(
                PlaceholderModule.TEXTAREA_ID
            );

            if (textarea) {
                /** @type {HTMLTextAreaElement} */ (textarea).placeholder =
                    PlaceholderModule.resolveFallbackPlaceholder(textarea);
            }
        }

        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_tavern_audio_toggle', (event) => {
        TavernAudio.setEnabled(!!event.currentTarget.checked);
        // 酒馆助手还开着时用户取消冲突确认 → 把勾选框拉回真实状态
        event.currentTarget.checked = TavernAudio.isEnabled();
    });

    $(document).on('change.miscBeautify', '#misc_chat_topbar_toggle', (event) => {
        ChatTopBar.setEnabled(!!event.currentTarget.checked);
    });

    $(document).on('change.miscBeautify', '#misc_details_fold_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');

        setDetailsFoldEnabled(enabled);

        if (enabled) {
            DetailsFoldModule.init();
        } else {
            DetailsFoldModule.cleanup();
        }

        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_persona_branch_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        PersonaBranchModule.setEnabled(enabled);
        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_role_search_lite_toggle', (event) => {
        RoleSearch.setEnabled(!!event.currentTarget.checked);
        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_persona_search_name_only_toggle', (event) => {
        RoleSearch.setNameOnlyEnabled(!!event.currentTarget.checked);
        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_zoomed_avatar_fit_toggle', (event) => {
        ZoomedAvatarFit.setEnabled(!!event.currentTarget.checked);
    });

    $(document).on('change.miscBeautify', '#misc_phone_contacts_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        PhoneContactsModule.setEnabled(enabled);
    });

    $(document).on('change.miscBeautify', '#misc_scrollbar_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        ScrollbarModule.setFeatureEnabled(enabled);
        script.saveSettingsDebounced();
    });
    $(document).on('change.miscBeautify', '#misc_global_font_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = GlobalFontModule.getSettings();

        settings.enabled = enabled;

        // 关掉时要真的清掉注入的字体样式，光停观察器不够
        try {
            if (enabled) GlobalFontModule.init();
            else GlobalFontModule.cleanup();
        } catch (error) {
            console.error('[小美化集] 全局字体切换失败:', error);
        }

        GlobalFontModule.saveSettings();
    });

    $(document).on('change.miscBeautify', '#misc_recent_folders_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        RecentFoldersModule.getSettings().enabled = enabled;
        RecentFoldersModule.save();
        if (enabled) RecentFoldersModule.refresh();
        else RecentFoldersModule.stop();
    });


    $(document).on('change.miscBeautify', '#misc_privacy_mask_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        PrivacyMaskModule.getSettings().enabled = enabled;
        PrivacyMaskModule.save();
        if (!enabled) {
            PrivacyMaskModule._applied = null;
            PrivacyMaskModule.unwatch?.();     // 观察器与滚动/尺寸监听都要解绑
            PrivacyMaskModule.restore();
            // 「替换词」模式的正文是渲染前替换的：不重渲，已显示的消息还停在打码状态
            PrivacyMaskModule.rerenderNow?.();
        } else {
            PrivacyMaskModule.init();          // 重新打开：把观察器装回去
        }
    });

    // 调试日志：只影响 console 输出，不影响功能行为
    $(document).on('change.miscBeautify', '#misc_debug_log', (event) => {
        const on = $(event.currentTarget).is(':checked');
        extension_settings.misc_beautify = extension_settings.misc_beautify || {};
        extension_settings.misc_beautify.debug = on;
        globalThis.__stmdDebug = on;
        script.saveSettingsDebounced();
        debug('调试日志：' + (on ? '开' : '关'));
    });
    // 快捷刷新：问「普通刷新 / 刷新页面缓存」；后者先强制重新验证脚本、样式再 reload
    $(document).on('click.quickRefresh', '#misc_quick_refresh_btn', async () => {
        let choice = '';
        try {
            const popup = await import('../../../../scripts/popup.js');
            const result = await popup.callGenericPopup(t('script.quickRefresh.chooseHtml'), popup.POPUP_TYPE.CONFIRM, '', {
                okButton: false,
                cancelButton: false,
                allowEscapeClose: true,
                customButtons: [
                    { text: t('script.quickRefresh.normal'), result: popup.POPUP_RESULT.CUSTOM1 },
                    { text: t('script.quickRefresh.cache'), result: popup.POPUP_RESULT.CUSTOM2 },
                ],
            });
            if (result === popup.POPUP_RESULT.CUSTOM1) choice = 'normal';
            else if (result === popup.POPUP_RESULT.CUSTOM2) choice = 'cache';
            else return;
        } catch {
            if (!confirm(t('script.quickRefresh.confirm'))) return;
            choice = 'cache';
        }
        if (choice === 'normal') {
            window.location.reload();
            return;
        }
        await reloadWithCacheRefresh({
            onStart: () => { try { globalThis.toastr?.info?.(t('script.quickRefresh.refreshing')); } catch { /* ignore */ } },
        });
    });

    // ── 更新 ──────────────────────────────────────────────
    // 优先用酒馆自己的版本接口（扩展页显示「可更新」就是它算的：服务端 git fetch + 比对），
    // 这样不经过任何 CDN，也不受浏览器网络影响。老版本酒馆没有这个接口时，
    // 才退回浏览器侧的多镜像探测。
    const askReload = async () => {
        const html = t('script.update.reloadHtml');
        try {
            const popup = await import('../../../../scripts/popup.js');
            const result = await popup.callGenericPopup(html, popup.POPUP_TYPE.CONFIRM, '', {
                okButton: t('script.update.reloadNow'),
                cancelButton: t('script.update.later'),
            });
            return result === 1;
        } catch {
            return window.confirm(t('script.update.reloadConfirm'));
        }
    };

    const runUpdate = async (toast) => {
        try {
            await UpdaterModule.update();
        } catch (error) {
            const clean = confirm(t('script.update.directFailed', { message: error.message }));
            if (!clean) return;
            try {
                await UpdaterModule.reinstall();
            } catch (reinstallError) {
                toast.error(t('script.update.reinstallFailed', { message: reinstallError.message }));
                return;
            }
        }
        UpdaterModule.cleanupLocalState();
        if (await askReload()) {
            // 更新后的刷新走「刷新页面缓存」：刚拉下来的新脚本别被 max-age=60 的旧缓存顶掉
            await reloadWithCacheRefresh({
                onStart: () => { try { globalThis.toastr?.info?.(t('script.quickRefresh.refreshing')); } catch { /* ignore */ } },
            });
        }
    };

    const changelogText = async (local, remote) => {
        try {
            const preview = remote
                ? await UpdaterModule.changelogPreview(local, remote)
                : (await UpdaterModule.changelogFor(local)).preview;
            return preview || t('script.update.changelogUnavailable');
        } catch (error) {
            debug('取更新说明失败', error?.message);
            return t('script.update.changelogUnavailable');
        }
    };

    $(document).on('click.miscBeautify', '#misc_update_btn', async () => {
        const button = document.getElementById('misc_update_btn');
        const toast = window.toastr || { success() {}, warning() {}, error() {} };
        button?.classList.add('fa-spin');
        try {
            const local = await UpdaterModule.localVersion();

            // ① 酒馆服务端判断有没有更新（和扩展页面同一套逻辑）
            let server = null;
            try {
                server = await UpdaterModule.serverVersionCheck();
            } catch (error) {
                debug('酒馆版本接口不可用，退回浏览器侧探测：' + (error?.message || error));
            }

            if (server) {
                if (server.isUpToDate) {
                    toast.success(t('script.update.latestOnServer', { version: local }));
                    return;
                }
                let remote = '';
                try { remote = (await UpdaterModule.changelogFor(local)).latest || ''; } catch { /* 用兜底话术 */ }
                const summary = await changelogText(local, remote);
                const confirmed = confirm(t('script.update.foundServer', {
                    local,
                    remote: remote || t('script.update.remoteHasUpdate'),
                    summary,
                }));
                if (!confirmed) return;
                await runUpdate(toast);
                return;
            }

            // ② 老酒馆：退回浏览器侧多镜像探测
            const result = await UpdaterModule.check();
            if (globalThis.__stmdDebug) {
                for (const item of result.sources || []) {
                    debug(`更新源 ${item.version || '失败'} ← ${item.url}${item.error ? ' ：' + item.error : ''}`);
                }
            }
            const seen = t('script.update.probeSummary', {
                okCount: result.okCount ?? 0,
                total: result.total ?? 0,
                remote: result.remote || t('script.update.unknown'),
                local: result.local || t('script.update.unknown'),
            });

            if (result.unknown) {
                const forced = confirm(t('script.update.cannotConfirm', { seen }));
                if (!forced) return;
                await runUpdate(toast);
                return;
            }
            if (!result.hasUpdate) {
                const forced = confirm(t('script.update.looksUpToDate', { seen }));
                if (forced) await runUpdate(toast);
                return;
            }
            const confirmed = confirm(t('script.update.foundBrowser', {
                local: result.local,
                remote: result.remote,
                summary: await changelogText(result.local, result.remote),
            }));
            if (!confirmed) return;
            await runUpdate(toast);
        } catch (error) {
            toast.error(t('script.update.failed', { message: error.message }));
        } finally {
            button?.classList.remove('fa-spin');
        }
    });

    // 键盘可达性：分组头与两个图标按钮写的是 role="button" tabindex="0"，
    // 只有 click 的话键盘根本按不动（RecentFolders / Scrollbar 里早有现成写法，主面板漏了）
    $(document).on('keydown.miscBeautify', '.stmd-group-head, .stmd-card-head, .stmd-panel-tab, #misc_quick_refresh_btn, #misc_update_btn, #stmd_global_search_open, #stmd_qq_group_copy, #stmd_icon_overflow_btn', function (event) {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
        if ($(event.target).is('input, select, button, textarea, label')) return;
        event.preventDefault();
        this.click();
    });

    // ── 单页卡片：点卡片展开详情，点开关只切换；一次只开一张，页面不会越撑越长 ──
    const cardSummary = (key) => {
        const on = (id) => !!document.getElementById(id)?.checked;
        switch (key) {
            case 'model':
                return on('misc_model_display_toggle') ? t('script.summary.modelOn') : t('script.state.off');
            case 'placeholder':
                return on('misc_placeholder_toggle') ? t('script.summary.placeholderOn') : t('script.state.off');
            case 'tavernAudio':
                return on('misc_tavern_audio_toggle') ? t('script.summary.tavernAudioOn') : t('script.state.off');
            case 'detailsFold':
                return on('misc_details_fold_toggle') ? t('script.summary.detailsFoldOn') : t('script.state.off');
            case 'chatTopBar':
                return on('misc_chat_topbar_toggle') ? t('script.state.on') : t('script.state.off');
            case 'phoneContacts':
                return on('misc_phone_contacts_toggle') ? t('script.summary.phoneContactsOn') : t('script.state.off');
            case 'personaBranch':
                return on('misc_persona_branch_toggle') ? t('script.summary.personaBranchOn') : t('script.state.off');
            case 'roleSearch':
                return on('misc_role_search_lite_toggle') ? t('script.summary.roleSearchOn') : t('script.state.off');
            case 'scrollbar': {
                if (!on('misc_scrollbar_toggle')) return t('script.state.off');
                const settings = ScrollbarModule.getSettings();
                return t(settings.mode === 'overlay' ? 'script.summary.scrollbarOverlayOn' : 'script.summary.scrollbarNativeOn');
            }
            case 'font': {
                if (!on('misc_global_font_toggle')) return t('script.state.off');
                const name = GlobalFontModule.getActiveFontName?.();
                return name ? t('script.summary.fontWithName', { name }) : t('script.summary.fontOn');
            }
            case 'themeColor':
                return on('misc_theme_color_toggle') ? t('script.summary.themeColorOn') : t('script.state.off');
            case 'zoomedAvatarFit':
                return on('misc_zoomed_avatar_fit_toggle') ? t('script.state.on') : t('script.state.off');
            case 'dayNight': {
                if (!on('misc_day_night_toggle')) return t('script.state.off');
                const settings = DayNightModule.getSettings();
                const mode = settings.mode === 'follow' ? t('script.dayNight.follow')
                    : settings.mode === 'day' ? t('script.dayNight.day')
                    : settings.mode === 'night' ? t('script.dayNight.night')
                    : settings.mode || t('script.dayNight.custom');
                const acts = [];
                if (settings.wallpaper?.enabled) acts.push(t('script.dayNight.wallpaper'));
                if (settings.theme?.enabled) acts.push(t('script.dayNight.theme'));
                return acts.length
                    ? t('script.summary.dayNightWithActs', { mode, acts: acts.join(' + ') })
                    : t('script.summary.dayNightOnlyMode', { mode });
            }
            case 'privacy': {
                if (!on('misc_privacy_mask_toggle')) return t('script.state.off');
                const count = PrivacyMaskModule.getSettings().rules?.length || 0;
                return t('script.summary.privacyRules', { count });
            }
            case 'recent':
                return on('misc_recent_folders_toggle') ? t('script.summary.recentOn') : t('script.state.off');
            default:
                return '';
        }
    };

    // 渲染器分组保留原来的「运行中」标题条，只把旧的排序/停用抽屉逻辑去掉。
    const syncRendererGroup = (animate = false) => {
        const group = document.querySelector('#misc_beautify_settings .stmd-group[data-group="render"]');
        if (!group) return;
        const on = !!RendererModule.getSettings().enabled;
        const wasLive = group.classList.contains('stmd-group-live');
        const stateEl = document.getElementById('stmd_render_group_state');
        // 关闭后状态位改成「未启用」并保持显示：外形仍是同一条玻璃条，只是把光熄灭。
        if (stateEl) stateEl.textContent = on ? t('script.renderer.running') : t('script.renderer.off');
        if (animate && on !== wasLive) void group.offsetWidth;
        group.classList.toggle('stmd-group-live', on);
        group.classList.toggle('stmd-group-idle', !on);
    };

    const TAB_KEY = 'stmd.settings.tab';
    const TABS = ['common', 'chat', 'roles', 'appearance', 'privacy', 'advanced'];
    let activeTab = 'common';
    try {
        const savedTab = localStorage.getItem(TAB_KEY);
        if (savedTab) activeTab = savedTab;
    } catch { /* ignore */ }

    const topLevelModuleDefs = () => {
        const defs = [];
        document.querySelectorAll('#misc_beautify_settings .inline-drawer-content > .stmd-card[data-stmd-card]').forEach((card) => {
            const id = `card:${card.dataset.stmdCard}`;
            defs.push({ id, title: card.querySelector(':scope > .stmd-card-head .stmd-card-title')?.textContent?.trim() || id });
        });
        const renderGroup = document.querySelector('#misc_beautify_settings .inline-drawer-content > .stmd-group[data-group="render"]');
        if (renderGroup) {
            defs.push({
                id: 'group:render',
                title: renderGroup.querySelector(':scope > .stmd-group-head > span')?.textContent?.trim() || t('script.renderer.groupTitle'),
            });
        }
        const betaWrap = document.querySelector('#misc_beautify_settings .stmd-beta-wrap');
        if (betaWrap) {
            defs.push({
                id: 'group:beta',
                title: betaWrap.querySelector('.stmd-beta-title > span')?.textContent?.trim() || t('beta.name'),
            });
        }
        return defs;
    };
    const moduleIdOf = (el) => {
        if (!el) return '';
        if (el.matches('.stmd-card[data-stmd-card]')) return `card:${el.dataset.stmdCard}`;
        if (el.matches('.stmd-group[data-group="render"]')) return 'group:render';
        if (el.matches('.stmd-beta-wrap')) return 'group:beta';
        if (el.matches('.stmd-advanced')) return 'advanced';
        return '';
    };
    const customGroupTab = (group) => `custom:${group.id}`;
    const hasUnassignedModules = (prefs = getUiPrefs()) => {
        if (!prefs.useCustomGroups) return false;
        const assigned = new Set(prefs.customGroups.flatMap((group) => group.modules));
        return topLevelModuleDefs().some((item) => !assigned.has(item.id));
    };
    const validTabIds = (prefs = getUiPrefs()) => {
        if (!prefs.useCustomGroups) return TABS;
        return [
            ...prefs.customGroups.map(customGroupTab),
            ...(hasUnassignedModules(prefs) ? ['custom:unassigned'] : []),
            'advanced',
        ];
    };
    const tabForModule = (el) => {
        const prefs = getUiPrefs();
        if (el?.matches?.('.stmd-advanced')) return 'advanced';
        if (!prefs.useCustomGroups) return String(el?.dataset?.stmdTabs || '').split(/\s+/).filter(Boolean)[0] || 'common';
        const id = moduleIdOf(el);
        const group = prefs.customGroups.find((item) => item.modules.includes(id));
        return group ? customGroupTab(group) : 'custom:unassigned';
    };
    const normalizeActiveTab = () => {
        const valid = validTabIds();
        if (!valid.includes(activeTab)) activeTab = valid[0] || 'advanced';
        return valid;
    };

    const setTabUi = (tab) => {
        document.querySelectorAll('#misc_beautify_settings .stmd-panel-tab').forEach((button) => {
            const on = button.dataset.stmdTab === tab;
            button.classList.toggle('on', on);
            button.setAttribute('aria-selected', String(on));
        });
    };

    const renderPanelTabs = () => {
        const tabs = document.querySelector('#misc_beautify_settings .stmd-panel-tabs');
        if (!tabs) return;
        const prefs = getUiPrefs();
        let labels = [
            ['common', t('script.tab.common')],
            ['chat', t('script.tab.chat')],
            ['roles', t('script.tab.roles')],
            ['appearance', t('script.tab.appearance')],
            ['privacy', t('script.tab.privacy')],
            ['advanced', t('script.tab.advanced')],
        ];
        if (prefs.useCustomGroups) {
            labels = prefs.customGroups.map((group) => [customGroupTab(group), group.name || t('script.layout.unnamed')]);
            if (hasUnassignedModules(prefs)) labels.push(['custom:unassigned', t('script.layout.unassigned')]);
            labels.push(['advanced', t('script.tab.advanced')]);
        }
        tabs.innerHTML = labels.map(([id, label]) => `<div class="stmd-panel-tab" data-stmd-tab="${escapeHtml(id)}" role="tab" tabindex="0" aria-selected="false">${escapeHtml(label)}</div>`).join('');
        setTabUi(activeTab);
    };

    const renderHeaderIconEditor = () => {
        const host = document.getElementById('stmd_header_icons_editor');
        if (!host) return;
        const prefs = getUiPrefs();
        const editorDefs = HEADER_ICON_EDITOR_ORDER
            .map((key) => HEADER_ICON_DEFS.find((def) => def.key === key))
            .filter(Boolean);
        host.innerHTML = editorDefs.map((def) => `<label class="checkbox_label stmd-header-icon-option">
            <input type="checkbox" data-header-icon="${def.key}" ${prefs.headerIcons[def.key] ? 'checked' : ''}>
            <span>${t(def.labelKey)}</span>
        </label>`).join('');
    };

    let headerIconsOpen = false;
    const applyHeaderIconPrefs = () => {
        const prefs = getUiPrefs();
        const hiddenDefs = HEADER_ICON_DEFS.filter((def) => !prefs.headerIcons[def.key]);
        if (!hiddenDefs.length) headerIconsOpen = false;
        const btn = document.getElementById('stmd_icon_overflow_btn');
        const group = document.getElementById('stmd_header_icon_group');
        if (group) group.classList.toggle('is-open', headerIconsOpen);
        if (btn) {
            btn.hidden = hiddenDefs.length === 0;
            btn.setAttribute('aria-expanded', String(headerIconsOpen));
            btn.title = t(headerIconsOpen ? 'script.headerIcons.collapseTitle' : 'script.headerIcons.moreTitle');
            btn.setAttribute('aria-label', btn.title);
            btn.tabIndex = headerIconsOpen ? -1 : 0;
        }
        for (const def of HEADER_ICON_DEFS) {
            const el = document.getElementById(def.id);
            if (!el) continue;
            const collapsible = !prefs.headerIcons[def.key];
            el.classList.toggle('stmd-header-icon-collapsible', collapsible);
            const index = hiddenDefs.indexOf(def);
            if (index >= 0) el.style.setProperty('--stmd-reveal-delay', `${(hiddenDefs.length - 1 - index) * 30}ms`);
            else el.style.removeProperty('--stmd-reveal-delay');
            const concealed = collapsible && !headerIconsOpen;
            el.tabIndex = concealed ? -1 : 0;
            if (concealed) el.setAttribute('aria-hidden', 'true');
            else el.removeAttribute('aria-hidden');
        }
    };

    const setHeaderIconsOpen = (open) => {
        if (headerIconsOpen === open) return;
        headerIconsOpen = open;
        applyHeaderIconPrefs();
    };

    const renderModuleLayoutEditor = () => {
        const host = document.getElementById('stmd_module_groups_editor');
        const toggle = document.getElementById('stmd_custom_groups_toggle');
        if (!host) return;
        const prefs = getUiPrefs();
        if (toggle) toggle.checked = prefs.useCustomGroups;
        const defs = topLevelModuleDefs();
        if (!prefs.customGroups.length) {
            host.innerHTML = `<div class="stmd-beta-note">${t('script.layout.empty')}</div>`;
            return;
        }
        host.innerHTML = prefs.customGroups.map((group, index) => `
            <div class="stmd-layout-group" data-layout-group="${escapeHtml(group.id)}">
                <div class="stmd-layout-group-head">
                    <input type="text" class="text_pole" data-layout-name="${escapeHtml(group.id)}" maxlength="40"
                        value="${escapeHtml(group.name)}" placeholder="${t('script.layout.groupNamePlaceholder')}">
                    <button type="button" data-layout-action="up" data-layout-group="${escapeHtml(group.id)}"
                        title="${t('script.layout.moveUp')}" ${index === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" data-layout-action="down" data-layout-group="${escapeHtml(group.id)}"
                        title="${t('script.layout.moveDown')}" ${index === prefs.customGroups.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" data-layout-action="delete" data-layout-group="${escapeHtml(group.id)}"
                        title="${t('script.layout.deleteGroup')}">×</button>
                </div>
                <div class="stmd-beta-note">${t('script.layout.groupModules')}</div>
                <div class="stmd-layout-modules">
                    ${defs.map((item) => `<label class="checkbox_label stmd-layout-module">
                        <input type="checkbox" data-layout-module="${escapeHtml(item.id)}" data-layout-group="${escapeHtml(group.id)}" ${group.modules.includes(item.id) ? 'checked' : ''}>
                        <span>${escapeHtml(item.title)}</span>
                    </label>`).join('')}
                </div>
            </div>`).join('');
    };

    const searchHitsEl = document.getElementById('stmd_search_hits');
    let searchHitList = [];
    const searchTabLabel = (id) => document.querySelector(`#misc_beautify_settings .stmd-panel-tab[data-stmd-tab="${id}"]`)?.textContent?.trim() || id;
    const searchCrumbForTabs = (tabs) => String(tabs || '').split(/\s+/).filter(Boolean).map(searchTabLabel).join(' / ');
    const searchCrumbForModule = (el, defaultTabs) => {
        const prefs = getUiPrefs();
        if (!prefs.useCustomGroups) return searchCrumbForTabs(defaultTabs);
        const id = moduleIdOf(el);
        const names = prefs.customGroups.filter((group) => group.modules.includes(id)).map((group) => group.name || t('script.layout.unnamed'));
        if (!names.length) names.push(t('script.layout.unassigned'));
        return names.join(' / ');
    };

    // 搜索结果要落到「具体功能」：顶层卡片、测试中的每个功能行各自是一条结果。
    const collectSearchHits = (query) => {
        const tokens = searchTokens(query);
        const out = [];
        const add = (hit) => {
            if (matchesSearchTokens(hit.text, tokens)) out.push(hit);
        };

        document.querySelectorAll('#misc_beautify_settings .inline-drawer-content > .stmd-card[data-stmd-card]').forEach((card) => {
            const title = card.querySelector(':scope > .stmd-card-head .stmd-card-title')?.textContent?.trim() || '';
            const tabs = String(card.dataset.stmdTabs || '').split(/\s+/).filter(Boolean);
            add({
                root: card, kind: 'card', title,
                crumb: searchCrumbForModule(card, tabs.join(' ')),
                snippet: buildSearchExcerpt(card.textContent || '', tokens),
                tab: tabForModule(card),
                enabled: !!card.querySelector(':scope > .stmd-card-head .stmd-switch input')?.checked,
                text: `${card.dataset.stmdSearch || ''} ${card.textContent || ''}`,
            });
        });

        const renderGroup = document.querySelector('#misc_beautify_settings .inline-drawer-content > .stmd-group[data-group="render"]');
        if (renderGroup) {
            const tabs = String(renderGroup.dataset.stmdTabs || '').split(/\s+/).filter(Boolean);
            add({
                root: renderGroup, kind: 'renderGroup',
                title: renderGroup.querySelector(':scope > .stmd-group-head > span')?.textContent?.trim() || '',
                crumb: searchCrumbForModule(renderGroup, tabs.join(' ')),
                snippet: buildSearchExcerpt(renderGroup.textContent || '', tokens),
                tab: tabForModule(renderGroup),
                enabled: !!RendererModule.getSettings().enabled,
                text: `${renderGroup.dataset.stmdSearch || ''} ${renderGroup.textContent || ''}`,
            });
        }

        const betaWrap = document.querySelector('#misc_beautify_settings .stmd-beta-wrap');
        if (betaWrap) {
            const betaGroup = betaWrap.querySelector('.stmd-group[data-group="beta"]') || betaWrap;
            const betaTab = tabForModule(betaWrap);
            const pageLabels = {};
            for (const tab of betaWrap.querySelectorAll('.stmd-tabs .stmd-tab[data-tab]')) {
                pageLabels[tab.dataset.tab] = tab.textContent.trim();
            }
            const betaName = betaWrap.querySelector('.stmd-beta-title > span')?.textContent?.trim() || t('beta.name');
            let featureHits = 0;
            betaWrap.querySelectorAll('.stmd-beta-row[data-beta], .stmd-patch[data-beta]').forEach((row) => {
                const title = row.classList.contains('stmd-patch')
                    ? row.querySelector('.stmd-patch-title')?.textContent?.trim() || ''
                    : row.querySelector('.stmd-beta-head .checkbox_label span')?.textContent?.trim() || '';
                if (!title) return;
                const page = row.closest('.stmd-tab-panel')?.dataset.page || '';
                const groupTitle = row.closest('.stmd-display-group')?.querySelector(':scope > summary > span')?.textContent?.trim() || '';
                const text = `${title} ${row.textContent || ''}`;
                if (!matchesSearchTokens(text, tokens)) return;
                featureHits += 1;
                out.push({
                    root: row, kind: 'beta', title,
                    crumb: [betaName, pageLabels[page] || '', groupTitle].filter(Boolean).join(' › '),
                    snippet: buildSearchExcerpt(row.textContent || '', tokens),
                    tab: betaTab, page: page || undefined,
                    enabled: !!row.querySelector('input[type="checkbox"]')?.checked,
                    text,
                });
            });

            // 启动测速、日志等不属于任何 data-beta 行的「测试中」通用内容：
            // 有具体功能行命中时就不再重复显示整个组，避免把结果淹掉。
            if (!featureHits) {
                let matchedPage = '';
                for (const panel of betaWrap.querySelectorAll('.stmd-tab-panel')) {
                    if (matchesSearchTokens(panel.textContent || '', tokens)) { matchedPage = panel.dataset.page || ''; break; }
                }
                if (matchedPage || matchesSearchTokens(betaWrap.textContent || '', tokens)) {
                    out.push({
                        root: betaGroup, kind: 'betaGeneral',
                        title: matchedPage ? `${betaName} · ${pageLabels[matchedPage] || matchedPage}` : betaName,
                        crumb: matchedPage ? `${betaName} › ${pageLabels[matchedPage] || matchedPage}` : searchCrumbForModule(betaWrap, betaWrap.dataset.stmdTabs || ''),
                        snippet: buildSearchExcerpt(
                            matchedPage ? betaWrap.querySelector(`.stmd-tab-panel[data-page="${matchedPage}"]`)?.textContent || '' : betaWrap.textContent || '',
                            tokens,
                        ),
                        tab: betaTab, page: matchedPage || undefined, enabled: true,
                        text: betaWrap.textContent || '',
                    });
                }
            }
        }

        const advanced = document.querySelector('#misc_beautify_settings .inline-drawer-content > .stmd-advanced');
        if (advanced) {
            // 模块设置里有全量模块清单，不能把整块 textContent 当搜索词，否则搜任何模块名都会多出一条「高级」。
            const advancedSearchText = [
                advanced.dataset.stmdSearch || '',
                t('script.advanced.label'),
                t('script.advanced.debugLog'),
                t('script.layout.sectionLabel'),
                t('script.headerIcons.sectionLabel'),
            ].join(' ');
            add({
                root: advanced, kind: 'advanced', title: t('script.tab.advanced'), crumb: t('script.tab.advanced'),
                snippet: buildSearchExcerpt(advancedSearchText, tokens),
                tab: 'advanced', enabled: !!document.getElementById('misc_debug_log')?.checked,
                text: advancedSearchText,
            });
        }
        return out;
    };

    const renderSearchHits = (hits) => {
        searchHitList = hits;
        if (!searchHitsEl) return;
        if (!hits.length) {
            searchHitsEl.hidden = true;
            searchHitsEl.innerHTML = '';
            return;
        }
        searchHitsEl.innerHTML = `<div class="stmd-search-hit-count">${escapeHtml(t('script.search.found', { count: hits.length }))}</div>`
            + hits.map((hit, index) => `<button type="button" class="stmd-search-hit" data-stmd-hit="${index}">
                    <span class="stmd-search-hit-crumb">${escapeHtml(hit.crumb)}</span>
                    <span class="stmd-search-hit-title">${escapeHtml(hit.title)}</span>
                    ${hit.snippet ? `<span class="stmd-search-hit-snippet">${hit.snippet}</span>` : ''}
                </button>`).join('');
        searchHitsEl.hidden = false;
    };

    const applyVisibility = () => {
        const rawQuery = String(document.getElementById('stmd_settings_search')?.value || '').trim();
        const query = rawQuery.toLowerCase();
        const onlyOn = !!document.getElementById('stmd_only_enabled')?.checked;
        const searching = Boolean(query);
        const prefs = getUiPrefs();
        const inTab = (el) => {
            if (!prefs.useCustomGroups) return String(el.dataset.stmdTabs || '').split(/\s+/).includes(activeTab);
            if (activeTab === 'advanced') return el.matches('.stmd-advanced');
            const id = moduleIdOf(el);
            if (activeTab === 'custom:unassigned') return !prefs.customGroups.some((group) => group.modules.includes(id));
            const group = prefs.customGroups.find((item) => customGroupTab(item) === activeTab);
            return Boolean(group?.modules.includes(id));
        };
        let visible = 0;

        if (searching) {
            const allHits = collectSearchHits(query);
            renderSearchHits(onlyOn ? allHits.filter((hit) => hit.enabled) : allHits);
            document.querySelectorAll('#misc_beautify_settings .inline-drawer-content > .stmd-card[data-stmd-card], #misc_beautify_settings .inline-drawer-content > .stmd-group, #misc_beautify_settings .inline-drawer-content > .stmd-beta-wrap, #misc_beautify_settings .inline-drawer-content > .stmd-advanced').forEach((el) => { el.hidden = true; });
            document.querySelector('.stmd-panel-tabs')?.classList.toggle('stmd-searching', true);
            const empty = document.getElementById('stmd_search_empty');
            if (empty) empty.style.display = searchHitList.length ? 'none' : '';
            return;
        }

        if (searchHitsEl) {
            searchHitsEl.hidden = true;
            searchHitsEl.innerHTML = '';
            searchHitList = [];
        }
        document.querySelectorAll('#misc_beautify_settings .stmd-card[data-stmd-card]').forEach((card) => {
            const on = !!card.querySelector('.stmd-switch input')?.checked;
            const haystack = `${card.dataset.stmdSearch || ''} ${card.textContent || ''}`.toLowerCase();
            const show = inTab(card) && (!onlyOn || on);
            card.hidden = !show;
            if (show) visible += 1;
        });

        const renderGroup = document.querySelector('#misc_beautify_settings .stmd-group[data-group="render"]');
        if (renderGroup) {
            const on = !!RendererModule.getSettings().enabled;
            const show = inTab(renderGroup) && (!onlyOn || on);
            renderGroup.hidden = !show;
            if (show) visible += 1;
        }

        const betaWrap = document.querySelector('#misc_beautify_settings .stmd-beta-wrap');
        if (betaWrap) {
            const show = inTab(betaWrap) && !onlyOn;
            betaWrap.hidden = !show;
            if (show) visible += 1;
        }

        const advanced = document.querySelector('#misc_beautify_settings .stmd-advanced');
        if (advanced) {
            const show = inTab(advanced) && !onlyOn;
            advanced.hidden = !show;
            if (show) visible += 1;
        }

        document.querySelector('.stmd-panel-tabs')?.classList.toggle('stmd-searching', false);
        const empty = document.getElementById('stmd_search_empty');
        if (empty) empty.style.display = visible ? 'none' : '';
    };

    const syncCardState = () => {
        document.querySelectorAll('#misc_beautify_settings .stmd-card[data-stmd-card]').forEach((card) => {
            const key = card.dataset.stmdCard;
            const on = !!card.querySelector('.stmd-switch input')?.checked;
            card.classList.toggle('stmd-card-off', !on);
            card.querySelector('.stmd-card-dot')?.classList.toggle('on', on);
            const sub = card.querySelector(`[data-stmd-sub="${key}"]`);
            if (sub) sub.textContent = cardSummary(key);
        });
        syncRendererGroup();
        applyVisibility();
    };

    const closeCards = (except) => {
        document.querySelectorAll('#misc_beautify_settings .stmd-card.stmd-card-open').forEach((card) => {
            if (card === except) return;
            card.classList.remove('stmd-card-open');
            card.querySelector('.stmd-card-head')?.setAttribute('aria-expanded', 'false');
            $(card).children('.stmd-card-body').stop(true, true).slideUp(120);
        });
    };

    $(document).on('click.miscBeautify', '.stmd-card-head', function (event) {
        // 点开关只切换，不展开卡片；点标题/空白/箭头才展开。
        if ($(event.target).closest('.stmd-switch').length) return;
        const card = this.closest('.stmd-card');
        const body = card?.querySelector(':scope > .stmd-card-body');
        if (!card || !body) return;

        const open = !card.classList.contains('stmd-card-open');
        // 只在「展开」时收起别的卡片；折叠自己时不能再走 closeCards，
        // 否则它会先把当前卡片 slideUp，后面的 slideToggle 又把它展开，表现为要点两次才收。
        if (open) closeCards(card);
        card.classList.toggle('stmd-card-open', open);
        this.setAttribute('aria-expanded', String(open));
        if (open) $(body).stop(true, true).slideDown(180);
        else $(body).stop(true, true).slideUp(120);
    });

    // 展开「翻设备」卡片时重读一次角色库：面板建好后新导入 / 删除的角色不用刷新整页。
    $(document).on('click.miscBeautify', '[data-stmd-card="phoneContacts"] .stmd-card-head', () => {
        PhoneContactsModule.refreshHideList();
    });

    // 分组只保留渲染器和「测试中」两个，各自独立开合，不再一次只开一个。
    $(document).on('click.miscBeautify', '.stmd-group-head', function () {
        const group = this.closest('.stmd-group');
        if (!group) return;
        group.classList.toggle('open');
        this.setAttribute('aria-expanded', String(group.classList.contains('open')));
    });

    $(document).on('click.miscBeautify', '.stmd-panel-tab', function () {
        const next = this.dataset.stmdTab;
        if (!validTabIds().includes(next)) return;
        activeTab = next;
        closeCards(null);
        const search = document.getElementById('stmd_settings_search');
        if (search?.value) search.value = '';
        setTabUi(activeTab);
        try { localStorage.setItem(TAB_KEY, activeTab); } catch { /* ignore */ }
        applyVisibility();
    });

    $(document).on('input.miscBeautify', '#stmd_settings_search', applyVisibility);
    $(document).on('change.miscBeautify', '#stmd_only_enabled', applyVisibility);
    $(document).on('click.miscBeautify', '#stmd_qq_group_copy', async () => {
        const number = '1076467416';
        let copied = false;
        try {
            await navigator.clipboard.writeText(number);
            copied = true;
        } catch { /* 非安全上下文 / 无权限时走下面的兜底 */ }
        if (!copied) {
            try {
                const helper = document.createElement('textarea');
                helper.value = number;
                helper.setAttribute('readonly', '');
                helper.style.position = 'fixed';
                helper.style.opacity = '0';
                document.body.appendChild(helper);
                helper.select();
                copied = document.execCommand('copy');
                helper.remove();
            } catch { copied = false; }
        }
        if (copied) window.toastr?.success?.(t('script.feedback.copied'));
        else window.toastr?.warning?.(t('script.feedback.copyFailed'));
    });

    $(document).on('change.miscBeautify', '#stmd_custom_groups_toggle', (event) => {
        getUiPrefs().useCustomGroups = !!event.currentTarget.checked;
        script.saveSettingsDebounced();
        normalizeActiveTab();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('input.miscBeautify', '#stmd_module_groups_editor [data-layout-name]', (event) => {
        const group = getUiPrefs().customGroups.find((item) => item.id === event.currentTarget.dataset.layoutName);
        if (!group) return;
        group.name = String(event.currentTarget.value || '').slice(0, 40);
        script.saveSettingsDebounced();
        normalizeActiveTab();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('change.miscBeautify', '#stmd_module_groups_editor [data-layout-module]', (event) => {
        const group = getUiPrefs().customGroups.find((item) => item.id === event.currentTarget.dataset.layoutGroup);
        if (!group) return;
        const id = event.currentTarget.dataset.layoutModule;
        const set = new Set(group.modules);
        if (event.currentTarget.checked) set.add(id); else set.delete(id);
        group.modules = [...set];
        script.saveSettingsDebounced();
        normalizeActiveTab();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('click.miscBeautify', '#stmd_module_groups_editor [data-layout-action]', (event) => {
        const btn = event.currentTarget;
        const prefs = getUiPrefs();
        const index = prefs.customGroups.findIndex((item) => item.id === btn.dataset.layoutGroup);
        if (index < 0) return;
        const action = btn.dataset.layoutAction;
        if (action === 'delete') {
            prefs.customGroups.splice(index, 1);
        } else if ((action === 'up' && index > 0) || (action === 'down' && index < prefs.customGroups.length - 1)) {
            const swap = action === 'up' ? index - 1 : index + 1;
            [prefs.customGroups[index], prefs.customGroups[swap]] = [prefs.customGroups[swap], prefs.customGroups[index]];
        }
        script.saveSettingsDebounced();
        normalizeActiveTab();
        renderModuleLayoutEditor();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('click.miscBeautify', '#stmd_module_group_add', () => {
        const prefs = getUiPrefs();
        prefs.customGroups.push({
            id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
            name: t('script.layout.newGroupName', { n: prefs.customGroups.length + 1 }),
            modules: [],
        });
        script.saveSettingsDebounced();
        renderModuleLayoutEditor();
        normalizeActiveTab();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('click.miscBeautify', '#stmd_module_layout_reset', () => {
        if (!window.confirm(t('script.layout.resetConfirm'))) return;
        const prefs = getUiPrefs();
        prefs.useCustomGroups = false;
        prefs.customGroups = [];
        script.saveSettingsDebounced();
        activeTab = 'common';
        try { localStorage.setItem(TAB_KEY, activeTab); } catch { /* ignore */ }
        renderModuleLayoutEditor();
        renderPanelTabs();
        applyVisibility();
    });

    $(document).on('change.miscBeautify', '#stmd_header_icons_editor [data-header-icon]', (event) => {
        getUiPrefs().headerIcons[event.currentTarget.dataset.headerIcon] = !!event.currentTarget.checked;
        script.saveSettingsDebounced();
        applyHeaderIconPrefs();
    });

    $(document).on('click.miscBeautify', '#stmd_icon_overflow_btn', function () {
        const next = !headerIconsOpen;
        setHeaderIconsOpen(next);
        if (next) document.querySelector('#stmd_header_icons .stmd-header-icon-collapsible')?.focus({ preventScroll: true });
        else this.focus({ preventScroll: true });
    });

    $(document).on('focusout.miscBeautify', '#stmd_header_icon_group', () => {
        if (!headerIconsOpen) return;
        window.setTimeout(() => {
            const group = document.getElementById('stmd_header_icon_group');
            if (headerIconsOpen && (!group || !group.contains(document.activeElement))) setHeaderIconsOpen(false);
        }, 0);
    });

    $(document).on('pointerdown.miscBeautify', (event) => {
        if (headerIconsOpen && !event.target.closest?.('#stmd_header_icon_group')) setHeaderIconsOpen(false);
    });

    window.addEventListener('blur', () => {
        if (headerIconsOpen) setHeaderIconsOpen(false);
    });

    $(document).on('keydown.miscBeautify', '#stmd_header_icon_group', (event) => {
        if (event.key !== 'Escape' || !headerIconsOpen) return;
        event.preventDefault();
        setHeaderIconsOpen(false);
        document.getElementById('stmd_icon_overflow_btn')?.focus({ preventScroll: true });
    });

    $(document).on('click.miscBeautify', '[data-stmd-hit]', function () {
        const hit = searchHitList[Number(this.dataset.stmdHit)];
        if (!hit?.root?.isConnected) return;
        const search = document.getElementById('stmd_settings_search');
        if (search) search.value = '';
        if (hit.tab && validTabIds().includes(hit.tab)) {
            activeTab = hit.tab;
            closeCards(null);
            setTabUi(activeTab);
            try { localStorage.setItem(TAB_KEY, activeTab); } catch { /* ignore */ }
        }
        applyVisibility();

        const root = hit.root;
        if (hit.kind === 'card') {
            if (!root.classList.contains('stmd-card-open')) root.querySelector(':scope > .stmd-card-head')?.click();
        } else if (hit.kind === 'renderGroup') {
            if (!root.classList.contains('open')) root.querySelector(':scope > .stmd-group-head')?.click();
        } else if (hit.kind === 'beta' || hit.kind === 'betaGeneral') {
            const betaGroup = root.closest('.stmd-group[data-group="beta"]');
            if (betaGroup) {
                if (!betaGroup.classList.contains('open')) betaGroup.querySelector(':scope > .stmd-group-head')?.click();
                if (hit.page) betaGroup.querySelector(`.stmd-tabs .stmd-tab[data-tab="${hit.page}"]`)?.click();
                for (let details = root.closest('details'); details; details = details.parentElement?.closest('details')) {
                    details.open = true;
                }
            }
        } else if (hit.kind === 'advanced') {
            const fold = root.querySelector(':scope > .stmd-group-settings');
            if (fold && !fold.classList.contains('open')) fold.querySelector(':scope > .stmd-group-head')?.click();
        }

        setTimeout(() => {
            root.scrollIntoView({ block: 'center', behavior: 'smooth' });
            root.classList.add('stmd-search-flash');
            setTimeout(() => root.classList.remove('stmd-search-flash'), 1600);
        }, 240);
    });

    $(document).on('keydown.miscBeautify', '#stmd_settings_search', (event) => {
        if (event.key !== 'Enter' || !searchHitList.length) return;
        event.preventDefault();
        searchHitsEl?.querySelector('[data-stmd-hit="0"]')?.click();
    });

    // 任意设置变化后重算卡片摘要（延时到模块自己的 change 处理之后）
    $(document).on('change.miscBeautify', '#misc_beautify_settings input, #misc_beautify_settings select', () => {
        setTimeout(syncCardState, 0);
    });

    // 渲染器开关要过接管确认，是异步的；完成后按真实设置再上色一次（这次才播过渡）
    document.addEventListener('stmd:render-state', () => {
        syncRendererGroup(true);
        syncCardState();
    });

    normalizeActiveTab();
    renderPanelTabs();
    renderModuleLayoutEditor();
    renderHeaderIconEditor();
    applyHeaderIconPrefs();
    syncRendererGroup();
    syncCardState();

    $(document).on('click.miscBeautify', '.sub-setting-toggle', function () {
        $(this)
            .next('.sub-setting-content')
            .stop(true, true)
            .slideToggle(200);

        $(this)
            .find('.sub-setting-icon')
            .toggleClass('up');

        // 键盘/读屏用户需要知道这块现在开没开
        $(this).attr('aria-expanded', $(this).attr('aria-expanded') === 'true' ? 'false' : 'true');
    });
}

/**
 * 扩展设置容器（#extensions_settings）是酒馆 index.html 里的静态节点，脚本执行时通常已经在。
 * 以前这里盲等 1000ms：那条 setTimeout 加上 loading_order=999（排在所有扩展最后执行），
 * 让初始化被推到 ~4.7s，而聊天在 ~2.1s 就已经用原生渲染画出来了 —— 会看到一次「先原生、再被接管」的重排。
 * 现在立刻尝试，缺容器就按帧重试（最多约 2 秒）。
 */
function waitForExtensionSettings() {
    if ($('#extensions_settings').length && typeof script !== 'undefined') {
        initializeCombinedExtension();
        return true;
    }
    return false;
}

$(document).ready(async () => {
    try {
        await loadLocaleMessages();
    } catch (error) {
        console.error('[小美化集] 语言包加载失败:', error);
    }
    if (waitForExtensionSettings()) return;
    let frames = 0;
    const tick = () => {
        if (waitForExtensionSettings()) return;
        frames += 1;
        if (frames < 120) requestAnimationFrame(tick);
        else {
            // 以前这里只有一条 console.warn：手机上根本没有控制台，用户看到的就是
            // 「装好了但没有面板」，也没有任何提示。改成日志 + 一条可见的 toast。
            const message = '[小美化集] 找不到 #extensions_settings，设置面板未插入';
            console.error(message);
            try {
                if (window.toastr?.error) {
                    window.toastr.error(
                        t('script.panel.insertFailed'),
                        t('script.panel.title'),
                    );
                }
            } catch (e) { /* toastr 不可用就算了，控制台那条还在 */ }
        }
    };
    requestAnimationFrame(tick);
});
