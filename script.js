import * as script from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';

import { ModelDisplayModule } from './modules/ModelDisplay.js';
import { PlaceholderModule, SloganInjectionModule } from './modules/Placeholder.js';
import { DetailsFoldModule } from './modules/DetailsFold.js';
import { LongChat } from './modules/LongChat.js';
import { GlobalFontModule } from './modules/GlobalFont.js';
import { RecentFoldersModule } from './modules/RecentFolders.js';
import { UpdaterModule } from './modules/Updater.js';
import { PrivacyMaskModule } from './modules/PrivacyMask.js';
import { ThemeColorModule } from './modules/ThemeColor.js';
import { DayNightModule } from './modules/DayNight.js';
import { PersonaBranchModule } from './modules/PersonaBranch.js';
import { ScrollbarModule } from './modules/Scrollbar.js';
import { RendererModule } from './modules/Renderer.js';
import { BetaModule } from './modules/Beta.js';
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
import { PresetCollapse } from './modules/PresetCollapse.js';
import { PresetDrag } from './modules/PresetDrag.js';
import { RegexDrag } from './modules/RegexDrag.js';
import { debug } from './modules/util.js';

const DETAILS_FOLD_SETTINGS_KEY = 'details_fold_enabled';
const DEFAULT_DETAILS_FOLD_ENABLED = true;

let combinedExtensionInitialized = false;
let settingsEventsBound = false;
let panelBuilt = false;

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
 * 标准设置行：勾选框 + （可选）详细设置子面板。
 * 这几段 HTML 原本复制了 7 份，改一个 ID 要同步改三处，很容易走样。
 */
function renderToggleRow({ id, label, checked, panelId, panelHtml = '', panelClass = '', note = '', withToggle = true }) {
    const body = withToggle
        ? `<div class="sub-setting-toggle">
                            <b>详细设置</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>

                        <div class="sub-setting-content" style="display: none;">
                            ${panelHtml}
                        </div>`
        : (note
            ? `<div class="sub-setting-description">
                            ${note}
                        </div>`
            : panelHtml);
    return `
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="${id}"
                            ${checked ? 'checked' : ''}
                        >
                        <span>${label}</span>
                    </label>

                    <div
                        id="${panelId}"
                        class="sub-setting-container${panelClass ? ' ' + panelClass : ''}"
                        style="${checked ? '' : 'display: none;'}"
                    >
                        ${body}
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

        // 「测试中」要读写设置：酒馆只把 extension_settings / saveSettingsDebounced
        // 当模块导出、不是全局，所以在这里注入（裸用会在真实页面里抛 ReferenceError）。
        BetaModule.deps = {
            extensionSettings: extension_settings,
            saveSettings: () => script.saveSettingsDebounced(),
        };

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
    runModule('预设折叠', () => PresetCollapse.init());
    runModule('预设拖拽', () => PresetDrag.init());
    runModule('正则拖拽', () => RegexDrag.init());
    runModule('长聊天离屏渲染', () => LongChat.init());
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
    if (getDetailsFoldEnabled()) {
        runModule('折叠框收起', () => DetailsFoldModule.init());
    }
}

/** 设置面板的内容（除抽屉外壳以外的全部 HTML）。只在 buildPanel() 里调用一次。 */
function renderPanelContent() {
    const detailsFoldEnabled = getDetailsFoldEnabled();
    return `
                    <div class="version-row">
                        <i
                            id="misc_quick_refresh_btn"
                            class="fa-solid fa-arrows-rotate"
                            title="刷新页面 (F5)"
                            role="button"
                            tabindex="0"
                        ></i>

                        <span
                            class="version-indicator"
                            id="model_display_version_indicator"
                        ></span>

                        <i
                            id="misc_update_btn"
                            class="fa-solid fa-cloud-arrow-down"
                            title="检查更新"
                            role="button"
                            tabindex="0"
                        ></i>
                    </div>

                    <label class="checkbox_label" title="输出各模块状态日志；排查问题时再打开，平时保持关闭">
                        <input type="checkbox" id="misc_debug_log" ${extension_settings.misc_beautify?.debug ? 'checked' : ''}>
                        <span>调试日志</span>
                    </label>

                    <div class="stmd-group" data-group="chat">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>聊天显示</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <!-- 模型名称显示 -->
                    ${renderToggleRow({
                        id: 'misc_model_display_toggle',
                        label: '模型名称显示',
                        checked: ModelDisplayModule.getSettings().enabled,
                        panelId: 'model_display_settings_panel',
                        panelHtml: ModelDisplayModule.renderSettingsHtml(),
                    })}

                    <!-- 输入框文字替换 -->
                    ${renderToggleRow({
                        id: 'misc_placeholder_toggle',
                        label: '输入框文字替换',
                        checked: PlaceholderModule.getSettings().enabled,
                        panelId: 'placeholder_settings_panel',
                        panelHtml: PlaceholderModule.renderSettingsHtml(),
                    })}

                    <!-- 折叠框底部收起 -->
                    ${renderToggleRow({
                        id: 'misc_details_fold_toggle',
                        label: '折叠框底部收起',
                        checked: detailsFoldEnabled,
                        panelId: 'details_fold_settings_panel',
                        panelClass: 'details-fold-settings-panel',
                        withToggle: false,
                        note: '为聊天消息中的折叠框添加底部收起按钮，并为可安全处理的折叠框提供开合动画。',
                    })}

                    <!-- 人设分支（人设面板里的控件） -->
                    ${renderToggleRow({
                        id: 'misc_persona_branch_toggle',
                        label: '人设分支',
                        checked: PersonaBranchModule.getSettings().enabled,
                        panelId: 'persona_branch_settings_panel',
                        withToggle: false,
                        note: '打开后，人设面板的「当前人设」下面会多一排控件：建立分支、成为分支，以及同一棵树里的切换下拉。关掉只隐藏控件，已有的分支关系仍保留。',
                    })}

                    <!-- 滚动条美化（带总开关） -->
                    ${renderToggleRow({
                        id: 'misc_scrollbar_toggle',
                        label: '滚动条美化',
                        checked: ScrollbarModule.getSettings().featureEnabled,
                        panelId: 'scrollbar_settings_panel',
                        panelHtml: ScrollbarModule.renderSettingsHtml(),
                    })}

                        </div>
                    </div>

                    <div class="stmd-group" data-group="appearance">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>外观</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <!-- 全局字体替换 -->
                    ${renderToggleRow({
                        id: 'misc_global_font_toggle',
                        label: '全局字体替换',
                        checked: GlobalFontModule.getSettings().enabled,
                        panelId: 'global_font_settings_panel',
                        panelHtml: GlobalFontModule.renderSettingsHtml(),
                    })}

                    <!-- 壁纸取色 -->
                    ${renderToggleRow({
                        id: 'misc_theme_color_toggle',
                        label: '壁纸取色',
                        checked: ThemeColorModule.getSettings().enabled !== false,
                        panelId: 'theme_color_settings_panel',
                        panelHtml: ThemeColorModule.renderSettingsHtml(),
                    })}

                    <!-- 昼夜模式 -->
                    ${renderToggleRow({
                        id: 'misc_day_night_toggle',
                        label: '昼夜模式',
                        checked: DayNightModule.getSettings().enabled,
                        panelId: 'day_night_settings_panel',
                        panelHtml: DayNightModule.renderSettingsHtml(),
                    })}

                    <!-- 角色卡头像优化已移走：它依赖自建后端 tavern-avatar，普通用户没有那套后端会偶发失败请求；
                         现在由云酒馆的服务端插件 tavern-avatar 自己往前端注入脚本，不再随本扩展发布。 -->


                        </div>
                    </div>

                    <div class="stmd-group" data-group="privacy">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>隐私</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    ${renderToggleRow({
                        id: 'misc_privacy_mask_toggle',
                        label: '打码模式',
                        checked: PrivacyMaskModule.getSettings().enabled,
                        panelId: 'privacy_mask_settings_panel',
                        panelHtml: PrivacyMaskModule.renderSettingsHtml(),
                        withToggle: false,
                    })}

                        </div>
                    </div>

                    <div class="stmd-group" data-group="home">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>主页</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    ${renderToggleRow({
                        id: 'misc_recent_folders_toggle',
                        label: '主页按角色分组',
                        checked: RecentFoldersModule.getSettings().enabled,
                        panelId: 'recent_folders_settings_panel',
                        panelHtml: RecentFoldersModule.renderSettingsHtml(),
                        withToggle: false,
                    })}

                        </div>
                    </div>

                    <div class="stmd-group" data-group="render">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>Apple 专研渲染器</span>
                            <span class="stmd-group-state" id="stmd_render_group_state"></span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">
                            ${RendererModule.renderSettingsHtml()}
                        </div>
                    </div>

                    <!-- 测试中：依赖自建后端。没有后端的用户看到的是一整块灰的说明，
                         不发请求、不报错；展开这一组才会探测一次。 -->
                    ${BetaModule.renderSettingsHtml()}
    `;
}

/** 抽屉外壳：先让「小美化集」出现在设置区里，内容稍后再填。 */
function mountPanelShell() {
    // 防止热重载或重复初始化时重复插入设置面板。
    $('#misc_beautify_settings').remove();
    $('#extensions_settings').append(`
            <div id="misc_beautify_settings" class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>小美化集</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>

                <div class="inline-drawer-content" style="display: none;"></div>
            </div>`);
}

/** 构建面板内容并绑定事件；重复调用安全（失败会允许下次重试）。 */
function buildPanel() {
    if (panelBuilt) return;
    const content = document.querySelector('#misc_beautify_settings .inline-drawer-content');
    if (!content) return;
    panelBuilt = true;
    try {
        content.innerHTML = renderPanelContent();

        if (!settingsEventsBound) {
            bindMainSettingsEvents();
            settingsEventsBound = true;
        }

        runModule('模型显示设置', () => ModelDisplayModule.bindSettingsEvents());
        runModule('输入框设置', () => PlaceholderModule.bindSettingsEvents());
        runModule('全局字体设置', () => GlobalFontModule.bindSettingsEvents());
        runModule('壁纸取色设置', () => ThemeColorModule.bindSettingsEvents());
        runModule('昼夜模式设置', () => DayNightModule.bindSettingsEvents());
        runModule('滚动条设置', () => ScrollbarModule.bindSettingsEvents());
        runModule('渲染器设置', () => RendererModule.bindSettingsEvents());
        runModule('测试中设置', () => BetaModule.bindSettingsEvents());
        runModule('打码设置', () => PrivacyMaskModule.bindSettingsEvents());
        runModule('主页分组设置', () => RecentFoldersModule.bindSettingsEvents());

        afterPanelBuild();
        debug('设置面板已构建。');
    } catch (error) {
        // 构建失败要允许下次重试，否则用户就永远没有设置入口了
        panelBuilt = false;
        console.error('[小美化集] 设置面板构建失败:', error);
    }
}

/** 面板建好之后，把 init 阶段填不进去的「从设置读出来的界面状态」补一遍。 */
function afterPanelBuild() {
    runModule('模型版本号', () => ModelDisplayModule.checkForUpdates());
    runModule('昼夜模式面板', () => {
        DayNightModule.refreshUi();
        DayNightModule.watchPanel();
        // 面板上的两个下拉要选项：列表只在面板建好时拉一次（以前是启动时就拉，白等）
        void DayNightModule.refreshLists();
    });
    runModule('滚动条面板', () => ScrollbarModule.refreshUi());
    runModule('渲染器面板', () => RendererModule.refreshStatusUi());
    runModule('卡顿日志面板', () => PerfLog.bind());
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
        if (event.target?.closest?.('#misc_beautify_settings .inline-drawer-toggle')) build();
    }, { capture: true, passive: true });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        if (event.target?.closest?.('#misc_beautify_settings .inline-drawer-toggle')) build();
    }, true);

    if (typeof requestIdleCallback === 'function') requestIdleCallback(build, { timeout: 3000 });
    else setTimeout(build, 3000);
}

function bindMainSettingsEvents() {
    $(document).on('change.miscBeautify', '#misc_model_display_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = ModelDisplayModule.getSettings();

        settings.enabled = enabled;
        $('#model_display_settings_panel').toggle(enabled);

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
        $('#placeholder_settings_panel').toggle(enabled);

        if (enabled) {
            PlaceholderModule.init();
        } else {
            PlaceholderModule.cleanup?.();
            PlaceholderModule.stopPlaceholderObserver?.();

            const textarea = document.getElementById(
                PlaceholderModule.TEXTAREA_ID
            );

            if (textarea) {
                textarea.placeholder =
                    PlaceholderModule.resolveFallbackPlaceholder(textarea);
            }
        }

        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_details_fold_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');

        setDetailsFoldEnabled(enabled);
        $('#details_fold_settings_panel').toggle(enabled);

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
        $('#persona_branch_settings_panel').toggle(enabled);
        script.saveSettingsDebounced();
    });

    $(document).on('change.miscBeautify', '#misc_scrollbar_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        ScrollbarModule.setFeatureEnabled(enabled);
        $('#scrollbar_settings_panel').toggle(enabled);
        script.saveSettingsDebounced();
    });
    $(document).on('change.miscBeautify', '#misc_global_font_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        const settings = GlobalFontModule.getSettings();

        settings.enabled = enabled;
        $('#global_font_settings_panel').toggle(enabled);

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
        $('#recent_folders_settings_panel').toggle(enabled);
        RecentFoldersModule.save();
        if (enabled) RecentFoldersModule.refresh();
        else RecentFoldersModule.stop();
    });


    $(document).on('change.miscBeautify', '#misc_privacy_mask_toggle', (event) => {
        const enabled = $(event.currentTarget).is(':checked');
        PrivacyMaskModule.getSettings().enabled = enabled;
        $('#privacy_mask_settings_panel').toggle(enabled);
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
    // 快捷刷新（原来是一个 14 行的小模块，只有一个确认 + reload）
    $(document).on('click.quickRefresh', '#misc_quick_refresh_btn', () => {
        if (confirm('确定要重新载入(刷新)整个页面吗？\n\n注意：如果有未保存的文本或设置可能会丢失。')) {
            window.location.reload();
        }
    });

    // ── 更新 ──────────────────────────────────────────────
    // 优先用酒馆自己的版本接口（扩展页显示「可更新」就是它算的：服务端 git fetch + 比对），
    // 这样不经过任何 CDN，也不受浏览器网络影响。老版本酒馆没有这个接口时，
    // 才退回浏览器侧的多镜像探测。
    const askReload = async () => {
        const html = '<h3>更新完成</h3><p>刷新页面后新版本才会生效。</p>';
        try {
            const popup = await import('../../../../popup.js');
            const result = await popup.callGenericPopup(html, popup.POPUP_TYPE.CONFIRM, '', {
                okButton: '立即刷新',
                cancelButton: '稍后',
            });
            return result === 1;
        } catch {
            return window.confirm('更新完成，现在刷新页面吗？');
        }
    };

    const runUpdate = async (toast) => {
        try {
            await UpdaterModule.update();
        } catch (error) {
            const clean = confirm(
                `直接更新失败：\n${error.message}\n\n要彻底重装吗？\n（删除扩展目录后重新克隆，会清除本地改动和残留文件）`
            );
            if (!clean) return;
            try {
                await UpdaterModule.reinstall();
            } catch (reinstallError) {
                toast.error(`重装失败：${reinstallError.message}`);
                return;
            }
        }
        UpdaterModule.cleanupLocalState();
        if (await askReload()) location.reload();
    };

    const changelogText = async (local, remote) => {
        try {
            const preview = remote
                ? await UpdaterModule.changelogPreview(local, remote)
                : (await UpdaterModule.changelogFor(local)).preview;
            return preview || '（没能取到更新说明，可在仓库 CHANGELOG.md 里看）';
        } catch (error) {
            debug('取更新说明失败', error?.message);
            return '（没能取到更新说明，可在仓库 CHANGELOG.md 里看）';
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
                    toast.success(`已是最新版本 v${local}（酒馆服务器已确认）`);
                    return;
                }
                let remote = '';
                try { remote = (await UpdaterModule.changelogFor(local)).latest || ''; } catch { /* 用兜底话术 */ }
                const summary = await changelogText(local, remote);
                const confirmed = confirm(
                    `发现新版本：${local} → ${remote || '远端有更新'}\n\n${summary}\n\n` +
                    `是否更新？\n（走酒馆自己的扩展更新通道：服务器端 git pull；会丢弃扩展目录内的本地改动）`,
                );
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
            const seen = `探测 ${result.okCount ?? 0}/${result.total ?? 0} 个源，最高 v${result.remote || '未知'}，本地 v${result.local || '未知'}`;

            if (result.unknown) {
                const forced = confirm(`无法确认远端版本（${seen}）。\n\n要直接从仓库更新一次吗？\n（跳过版本比对，由服务器 git pull；有本地改动会失败，到时可以选重装）`);
                if (!forced) return;
                await runUpdate(toast);
                return;
            }
            if (!result.hasUpdate) {
                const forced = confirm(`显示已是最新（${seen}）。\n\n要强制更新一次吗？\n（跳过版本比对，由服务器 git pull）`);
                if (forced) await runUpdate(toast);
                return;
            }
            const confirmed = confirm(
                `发现新版本：${result.local} → ${result.remote}\n\n` +
                `${await changelogText(result.local, result.remote)}\n\n` +
                `是否更新？\n（更新会丢弃扩展目录内的本地改动，扩展设置不受影响）`,
            );
            if (!confirmed) return;
            await runUpdate(toast);
        } catch (error) {
            toast.error(`更新失败：${error.message}`);
        } finally {
            button?.classList.remove('fa-spin');
        }
    });

    // 键盘可达性：分组头与两个图标按钮写的是 role="button" tabindex="0"，
    // 只有 click 的话键盘根本按不动（RecentFolders / Scrollbar 里早有现成写法，主面板漏了）
    $(document).on('keydown.miscBeautify', '.stmd-group-head, #misc_quick_refresh_btn, #misc_update_btn', function (event) {
        if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
        event.preventDefault();
        this.click();
    });

    // Groups follow activity: anything still enabled stays on top; more than
    // two idle groups collapse into a single "停用功能" drawer at the bottom.
    const groupToggles = {
        chat: ['#misc_model_display_toggle', '#misc_placeholder_toggle', '#misc_details_fold_toggle', '#misc_persona_branch_toggle'],
        appearance: ['#misc_global_font_toggle', '#misc_theme_color_toggle', '#misc_day_night_toggle'],
        privacy: ['#misc_privacy_mask_toggle'],
        home: ['#misc_recent_folders_toggle'],
    };
    // 渲染器是主打功能：它不参与「启用/停用」排序和停用抽屉，永远固定在第一组
    const groupOrder = ['chat', 'appearance', 'privacy', 'home'];

    const isGroupActive = (name) => {
        // 渲染器开关要经过接管确认：不能按复选框的「点击意图」算，
        // 要以真正写进设置里的 enabled 为准，否则确认框还没点就先把标题条点亮了。
        if (name === 'render') return !!RendererModule.getSettings().enabled;
        // 「测试中」永远算活跃：它的开关默认就是灰的（没有后端时），
        // 不该因为「没开任何功能」被压暗或塞进停用抽屉——那样用户根本找不到它。
        if (name === 'beta') return true;
        return (groupToggles[name] || []).some(selector => {
            const input = document.querySelector(selector);
            return input && input.checked;
        });
    };

    const layoutGroups = (animate = false) => {
        const content = document.querySelector('#misc_beautify_settings .inline-drawer-content');
        if (!content) return;

        const existing = content.querySelector(':scope > .stmd-group[data-group="disabled"]');
        if (existing) {
            existing.querySelectorAll('.stmd-group').forEach(group => {
                group.classList.remove('open');
                content.insertBefore(group, existing);
            });
            existing.remove();
        }

        const groups = new Map();
        content.querySelectorAll(':scope > .stmd-group').forEach(group => groups.set(group.dataset.group, group));

        const active = [];
        const idle = [];
        for (const name of groupOrder) {
            const group = groups.get(name);
            if (!group) continue;
            (isGroupActive(name) ? active : idle).push(group);
        }
        const renderGroup = groups.get('render');
        // 「测试中」永远算活跃，不参与启用/停用排序，也不进停用抽屉；
        // 但它目前多数条目还用不了，所以固定排到最后，不挡在常用功能前面。
        const betaGroup = groups.get('beta');
        // 渲染器固定第一组，不参与启用/停用排序，也不进停用抽屉
        const desired = [
            ...(renderGroup ? [renderGroup] : []),
            ...active, ...idle,
            ...(betaGroup ? [betaGroup] : []),
        ];
        const current = [...content.children].filter(el => el.classList.contains('stmd-group') && el.dataset.group !== 'disabled');
        const sameOrder = desired.length === current.length && desired.every((el, i) => el === current[i]);
        // 顺序没变就别 append：appendChild 会先把节点摘下来，正在跑的过渡会被重置。
        if (!sameOrder) desired.forEach(group => content.appendChild(group));

        // Dim what is switched off, so the enabled rows stand out.
        content.querySelectorAll('.checkbox_label input[type="checkbox"]').forEach(input => {
            // 「测试中」的行例外：可用但没勾选 ≠ 不可用，那里由探测结果决定压不压暗，
            // 否则后端明明在线、功能也能用，标题却一直灰着，像坏了一样。
            if (input.closest('.stmd-group[data-group="beta"]')) return;
            input.closest('.checkbox_label')?.classList.toggle('stmd-off', !input.checked);
        });
        content.querySelectorAll(':scope > .stmd-group').forEach(group => {
            if (group.dataset.group === 'disabled') return;
            group.classList.toggle('stmd-group-idle', !isGroupActive(group.dataset.group));
        });

        // 渲染器分组：开启时不只是取消灰显，标题条会有「运行中」的质感 + 角标。
        // 渲染器开关要经过接管确认，异步完成后 Renderer 会发 stmd:render-state 事件再跑一次。
        if (renderGroup) {
            const renderOn = isGroupActive('render');
            const wasLive = renderGroup.classList.contains('stmd-group-live');
            const stateEl = document.getElementById('stmd_render_group_state');
            if (stateEl && renderOn) {
                clearTimeout(stateEl._stmdHideTimer);
                stateEl.textContent = '运行中';
            }
            // 分组刚刚被重新 append 过，直接加 class 不会触发过渡；
            // 先强制一次样式计算，让「灰条 → 运行中」从当前状态开始动画。
            // 只在由用户操作触发的那一次（animate=true）这样做，刷新页面不播动画。
            if (animate && renderOn !== wasLive) void renderGroup.offsetWidth;
            renderGroup.classList.toggle('stmd-group-live', renderOn);
            if (stateEl && !renderOn) {
                // 关闭时让角标先跟着收窄/淡出，文字晚一点再清，避免「字先没了、壳还在缩」
                clearTimeout(stateEl._stmdHideTimer);
                stateEl._stmdHideTimer = setTimeout(() => {
                    if (!renderGroup.classList.contains('stmd-group-live')) stateEl.textContent = '';
                }, 520);
            }
            if (renderOn) renderGroup.classList.remove('stmd-group-idle');
        }

        // 渲染器是主功能，停用时也不塞进「停用功能」抽屉，免得找不到入口
        const wrappableIdle = idle.filter(group => group.dataset.group !== 'render');
        if (wrappableIdle.length > 2) {
            const wrapper = document.createElement('div');
            wrapper.className = 'stmd-group stmd-group-disabled';
            wrapper.dataset.group = 'disabled';
            wrapper.innerHTML = `
                <div class="stmd-group-head" role="button" tabindex="0">
                    <span>停用功能 (${wrappableIdle.length})</span>
                    <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                </div>
                <div class="stmd-group-body"></div>`;
            const body = wrapper.querySelector('.stmd-group-body');
            wrappableIdle.forEach(group => body.appendChild(group));
            content.appendChild(wrapper);
        }
    };

    // Accordion: only one group stays open, state remembered per browser.
    const groupKey = 'stmd.settings.group';
    const openGroup = (name) => {
        document.querySelectorAll('.stmd-group').forEach(group => {
            const open = !!name && group.dataset.group === name;
            group.classList.toggle('open', open);
            group.querySelector('.stmd-group-head')?.setAttribute('aria-expanded', String(open));
        });
        try { localStorage.setItem(groupKey, name || ''); } catch { /* ignore */ }
    };
    $(document).on('click.miscBeautify', '.stmd-group-head', function () {
        const group = this.closest('.stmd-group');
        if (!group) return;
        const name = group.dataset.group;
        if (name === 'disabled') {
            group.classList.toggle('open');
            return;
        }
        openGroup(group.classList.contains('open') ? '' : name);
    });
    let savedGroup = '';
    try { savedGroup = localStorage.getItem(groupKey) || ''; } catch { /* ignore */ }
    openGroup(savedGroup || 'chat');
    layoutGroups();

    // 渲染器开关要过接管确认，是异步的；完成后按真实设置再上色一次（这次才播过渡）
    document.addEventListener('stmd:render-state', () => layoutGroups(true));

    $(document).on('change.miscBeautify', '#misc_beautify_settings .checkbox_label input', () => {
        layoutGroups();
    });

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

$(document).ready(() => {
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
                        '设置面板没能插入页面。通常是酒馆前端版本变了，或设置区被别的扩展卡住；刷新页面重试一次，仍然不行就到「扩展」页确认本扩展已启用。',
                        '小美化集',
                    );
                }
            } catch (e) { /* toastr 不可用就算了，控制台那条还在 */ }
        }
    };
    requestAnimationFrame(tick);
});





