import * as script from '../../../../script.js';
import { extension_settings } from '../../../extensions.js';

import { ModelDisplayModule } from './modules/ModelDisplay.js';
import { PlaceholderModule, SloganInjectionModule } from './modules/Placeholder.js';
import { DetailsFoldModule } from './modules/DetailsFold.js';
import { GlobalFontModule } from './modules/GlobalFont.js';
import { QuickRefreshModule } from './modules/QuickRefresh.js';
import { RecentFoldersModule } from './modules/RecentFolders.js';
import { UpdaterModule } from './modules/Updater.js';
import { PrivacyMaskModule } from './modules/PrivacyMask.js';
import { ThemeColorModule } from './modules/ThemeColor.js';
import { ScrollbarModule } from './modules/Scrollbar.js';
import { RendererModule } from './modules/Renderer.js';

const DETAILS_FOLD_SETTINGS_KEY = 'details_fold_enabled';
const DEFAULT_DETAILS_FOLD_ENABLED = true;

let combinedExtensionInitialized = false;
let settingsEventsBound = false;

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
    try {
        const result = fn();
        if (result && typeof result.catch === 'function') {
            result.catch((error) => console.error(`[小美化集] ${name} 初始化失败:`, error));
        }
        return true;
    } catch (error) {
        console.error(`[小美化集] ${name} 初始化失败:`, error);
        return false;
    }
}

function initializeCombinedExtension() {
    if (combinedExtensionInitialized) return;
    combinedExtensionInitialized = true;

    try {
        window.__stmdGlobalFont = GlobalFontModule;
        window.__stmdRenderer = RendererModule;
        window.__stmdUpdater = UpdaterModule;
        window.__stmdPrivacy = PrivacyMaskModule;

        const detailsFoldEnabled = getDetailsFoldEnabled();

        const combinedSettingsHtml = `
            <div id="misc_beautify_settings" class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>小美化集</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>

                <div class="inline-drawer-content" style="display: none;">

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

                    <div class="stmd-group" data-group="chat">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>聊天显示</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <!-- 模型名称显示 -->
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_model_display_toggle"
                            ${ModelDisplayModule.getSettings().enabled ? 'checked' : ''}
                        >
                        <span>模型名称显示</span>
                    </label>

                    <div
                        id="model_display_settings_panel"
                        class="sub-setting-container"
                        style="${ModelDisplayModule.getSettings().enabled ? '' : 'display: none;'}"
                    >
                        <div class="sub-setting-toggle">
                            <b>详细设置</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>

                        <div class="sub-setting-content" style="display: none;">
                            ${ModelDisplayModule.renderSettingsHtml()}
                        </div>
                    </div>

                    <!-- 输入框文字替换 -->
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_placeholder_toggle"
                            ${PlaceholderModule.getSettings().enabled ? 'checked' : ''}
                        >
                        <span>输入框文字替换</span>
                    </label>

                    <div
                        id="placeholder_settings_panel"
                        class="sub-setting-container"
                        style="${PlaceholderModule.getSettings().enabled ? '' : 'display: none;'}"
                    >
                        <div class="sub-setting-toggle">
                            <b>详细设置</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>

                        <div class="sub-setting-content" style="display: none;">
                            ${PlaceholderModule.renderSettingsHtml()}
                        </div>
                    </div>

                    <!-- 折叠框底部收起 -->
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_details_fold_toggle"
                            ${detailsFoldEnabled ? 'checked' : ''}
                        >
                        <span>折叠框底部收起</span>
                    </label>

                    <div
                        id="details_fold_settings_panel"
                        class="sub-setting-container details-fold-settings-panel"
                        style="${detailsFoldEnabled ? '' : 'display: none;'}"
                    >
                        <div class="sub-setting-description">
                            为聊天消息中的折叠框添加底部收起按钮，并为可安全处理的折叠框提供开合动画。
                        </div>
                    </div>

                    <!-- 滚动条美化（带总开关） -->
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_scrollbar_toggle"
                            ${ScrollbarModule.getSettings().featureEnabled ? 'checked' : ''}
                        >
                        <span>滚动条美化</span>
                    </label>

                    <div
                        id="scrollbar_settings_panel"
                        class="sub-setting-container"
                        style="${ScrollbarModule.getSettings().featureEnabled ? '' : 'display: none;'}"
                    >
                        <div class="sub-setting-toggle">
                            <b>详细设置</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>
                        <div class="sub-setting-content" style="display: none;">
                            ${ScrollbarModule.renderSettingsHtml()}
                        </div>
                    </div>

                        </div>
                    </div>

                    <div class="stmd-group" data-group="appearance">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>外观</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <!-- 全局字体替换 -->
                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_global_font_toggle"
                            ${GlobalFontModule.getSettings().enabled ? 'checked' : ''}
                        >
                        <span>全局字体替换</span>
                    </label>

                    <div
                        id="global_font_settings_panel"
                        class="sub-setting-container"
                        style="${GlobalFontModule.getSettings().enabled ? '' : 'display: none;'}"
                    >
                        <div class="sub-setting-toggle">
                            <b>详细设置</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>

                        <div class="sub-setting-content" style="display: none;">
                            ${GlobalFontModule.renderSettingsHtml()}
                        </div>
                    </div>

                    <div class="sub-setting-container">
                        <div class="sub-setting-toggle">
                            <b>壁纸取色</b>
                            <div class="sub-setting-icon fa-solid fa-chevron-down"></div>
                        </div>
                        <div class="sub-setting-content" style="display: none;">
                            ${ThemeColorModule.renderSettingsHtml()}
                        </div>
                    </div>


                        </div>
                    </div>

                    <div class="stmd-group" data-group="privacy">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>隐私</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_privacy_mask_toggle"
                            ${PrivacyMaskModule.getSettings().enabled ? 'checked' : ''}
                        >
                        <span>打码模式</span>
                    </label>

                    <div
                        id="privacy_mask_settings_panel"
                        class="sub-setting-container"
                        style="${PrivacyMaskModule.getSettings().enabled ? '' : 'display: none;'}"
                    >
                        ${PrivacyMaskModule.renderSettingsHtml()}
                    </div>

                        </div>
                    </div>

                    <div class="stmd-group" data-group="home">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>主页</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">

                    <label class="checkbox_label">
                        <input
                            type="checkbox"
                            id="misc_recent_folders_toggle"
                            ${RecentFoldersModule.getSettings().enabled ? 'checked' : ''}
                        >
                        <span>主页按角色分组</span>
                    </label>

                    <div
                        id="recent_folders_settings_panel"
                        class="sub-setting-container"
                        style="${RecentFoldersModule.getSettings().enabled ? '' : 'display: none;'}"
                    >
                        ${RecentFoldersModule.renderSettingsHtml()}
                    </div>

                        </div>
                    </div>

                    <div class="stmd-group" data-group="render">
                        <div class="stmd-group-head" role="button" tabindex="0">
                            <span>苹果专研渲染器</span>
                            <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                        </div>
                        <div class="stmd-group-body">
                            ${RendererModule.renderSettingsHtml()}
                        </div>
                    </div>


                </div>
            </div>
        `;

        // 防止热重载或重复初始化时重复插入设置面板。
        $('#misc_beautify_settings').remove();
        $('#extensions_settings').append(combinedSettingsHtml);

        if (!settingsEventsBound) {
            bindMainSettingsEvents();
            settingsEventsBound = true;
        }

        runModule('模型显示设置', () => ModelDisplayModule.bindSettingsEvents());
        runModule('输入框设置', () => PlaceholderModule.bindSettingsEvents());
        runModule('全局字体设置', () => GlobalFontModule.bindSettingsEvents());
        runModule('壁纸取色设置', () => ThemeColorModule.bindSettingsEvents());
        runModule('滚动条设置', () => ScrollbarModule.bindSettingsEvents());
        runModule('渲染器设置', () => RendererModule.bindSettingsEvents());

        runModule('快捷刷新', () => QuickRefreshModule.init());

        // 面板已经插好，再跑各模块的 init：这样某个模块炸了，用户仍有入口把它关掉
        runModule('全局字体', () => GlobalFontModule.init());
        runModule('主页分组', () => RecentFoldersModule.init());
        runModule('打码模式', () => PrivacyMaskModule.init());
        runModule('模型显示', () => ModelDisplayModule.init());
        runModule('输入框', () => PlaceholderModule.init());
        runModule('标语注入', () => SloganInjectionModule.init());

        // 壁纸取色要尽早跑：滚动条想用「壁纸重点色」时依赖它
        runModule('壁纸取色', () => ThemeColorModule.init());
        runModule('滚动条', () => ScrollbarModule.init());
        runModule('苹果渲染器', () => RendererModule.init());

        if (getDetailsFoldEnabled()) {
            runModule('折叠框收起', () => DetailsFoldModule.init());
        }

        console.log('[小美化集] 初始化完成。');
    } catch (error) {
        console.error('[小美化集] 初始化时发生致命错误:', error);
    }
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
        RecentFoldersModule.refresh();
    });

    RecentFoldersModule.bindSettingsEvents();
    PrivacyMaskModule.bindSettingsEvents();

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

    $(document).on('click.miscBeautify', '#misc_update_btn', async () => {
        const button = document.getElementById('misc_update_btn');
        const toast = window.toastr || { success() {}, warning() {}, error() {} };
        button?.classList.add('fa-spin');
        try {
            const result = await UpdaterModule.check();
            if (result.unknown) {
                toast.warning('无法获取版本信息（网络或仓库不可达）');
                return;
            }
            if (!result.hasUpdate) {
                toast.success(`已是最新版本 v${result.local}`);
                return;
            }
            const confirmed = confirm(
                `发现新版本：${result.local} → ${result.remote}\n\n是否更新？\n（更新会丢弃扩展目录内的本地改动，扩展设置不受影响）`
            );
            if (!confirmed) return;
            try {
                await UpdaterModule.update();
            } catch (error) {
                const clean = confirm(
                    `直接更新失败：\n${error.message}\n\n要彻底重装吗？\n（删除扩展目录后重新克隆，会清除本地改动和残留文件）`
                );
                if (!clean) return;
                await UpdaterModule.reinstall();
            }
            UpdaterModule.cleanupLocalState();
            toast.success('更新完成');
            await UpdaterModule.promptAfterUpdate();
        } catch (error) {
            toast.error(`检查更新失败：${error.message}`);
        } finally {
            button?.classList.remove('fa-spin');
        }
    });

    // Groups follow activity: anything still enabled stays on top; more than
    // two idle groups collapse into a single "停用功能" drawer at the bottom.
    const groupToggles = {
        chat: ['#misc_model_display_toggle', '#misc_placeholder_toggle', '#misc_details_fold_toggle'],
        appearance: ['#misc_global_font_toggle'],
        privacy: ['#misc_privacy_mask_toggle'],
        home: ['#misc_recent_folders_toggle'],
    };
    const groupOrder = ['chat', 'appearance', 'privacy', 'home'];

    const isGroupActive = (name) => (groupToggles[name] || []).some(selector => {
        const input = document.querySelector(selector);
        return input && input.checked;
    });

    const layoutGroups = () => {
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
        [...active, ...idle].forEach(group => content.appendChild(group));

        // Dim what is switched off, so the enabled rows stand out.
        content.querySelectorAll('.checkbox_label input[type="checkbox"]').forEach(input => {
            input.closest('.checkbox_label')?.classList.toggle('stmd-off', !input.checked);
        });
        content.querySelectorAll(':scope > .stmd-group').forEach(group => {
            if (group.dataset.group === 'disabled') return;
            group.classList.toggle('stmd-group-idle', !isGroupActive(group.dataset.group));
        });

        if (idle.length > 2) {
            const wrapper = document.createElement('div');
            wrapper.className = 'stmd-group stmd-group-disabled';
            wrapper.dataset.group = 'disabled';
            wrapper.innerHTML = `
                <div class="stmd-group-head" role="button" tabindex="0">
                    <span>停用功能 (${idle.length})</span>
                    <i class="fa-solid fa-chevron-down stmd-group-chevron"></i>
                </div>
                <div class="stmd-group-body"></div>`;
            const body = wrapper.querySelector('.stmd-group-body');
            idle.forEach(group => body.appendChild(group));
            content.appendChild(wrapper);
        }
    };

    // Accordion: only one group stays open, state remembered per browser.
    const groupKey = 'stmd.settings.group';
    const openGroup = (name) => {
        document.querySelectorAll('.stmd-group').forEach(group => {
            group.classList.toggle('open', group.dataset.group === name);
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
    });
}

function waitForExtensionSettings() {
    const tryInitialize = () => {
        if (
            $('#extensions_settings').length &&
            typeof script !== 'undefined'
        ) {
            initializeCombinedExtension();
            return true;
        }

        return false;
    };

    if (tryInitialize()) return;

    const observer = new MutationObserver(() => {
        if (tryInitialize()) {
            observer.disconnect();
        }
    });

    observer.observe(document.documentElement, {
        childList: true,
        subtree: true
    });
}

$(document).ready(() => {
    setTimeout(waitForExtensionSettings, 1000);
});







