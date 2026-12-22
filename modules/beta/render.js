/**
 * 「测试中」面板的 HTML 生成（纯函数，不碰 DOM、不碰状态）。
 *
 * 从 Beta.js 里搬出来的：这些函数只负责拼字符串，和探测/挂载/动作执行无关。
 * 搬开之后 Beta.js 只剩编排，改面板结构时不用在一千行里找。
 *
 * 约定：函数只读 feature 声明与常量，不读 this / 全局状态；需要模块实例的地方
 * （自定义面板 renderPanel）显式传进来。
 */
import { t } from '../shared/messages.js';
import {
    INSTALL_COMMAND, installCommandAndroid, INSTALL_COMMAND_WINDOWS, INSTALL_COMMAND_MANUAL,
    INSTALL_ONECLICK_COMMAND, installOneclickCommandAndroid, INSTALL_ONECLICK_COMMAND_WINDOWS,
    INSTALL_COMMAND_MASKED, INSTALL_GUIDE,
} from './constants.js';

/** 单条功能的 HTML；顶部固定行与三个页签共用，避免把同一段模板复制两遍。 */
export function featureRowHtml(feature) {
    // 收进「逐项开关」折叠里的子项：外观对齐补丁条目（stmd-patch 卡片），不要另起一种行样式
    if (feature.inFold) {
        return `
                                <div class="stmd-patch" data-beta="${feature.id}">
                                    <div class="stmd-patch-head">
                                        <span class="stmd-patch-title">${feature.title}</span>
                                        <button type="button" class="stmd-beta-helpbtn" data-help="${feature.id}"
                                            title="${t('betaRender.help')}" aria-label="${t('betaRender.help')}">?</button>
                                        <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">${t('betaRender.stateUnknown')}</span>
                                    </div>
                                    ${feature.benefit ? `<div class="stmd-beta-line stmd-beta-effect" id="stmd_beta_${feature.id}_benefit">${t('betaRender.effect', { benefit: feature.benefit })}</div>` : ''}
                                    <div class="stmd-beta-line stmd-beta-reason" id="stmd_beta_${feature.id}_reason" style="display: none;"></div>
                                    <div class="stmd-beta-note" id="stmd_beta_${feature.id}_note" style="display: none;">${feature.note || ''}</div>
                                    <div class="stmd-beta-actions">
                                        <input type="checkbox" id="stmd_beta_${feature.id}_toggle" hidden>
                                        <button type="button" data-fold-toggle-id="${feature.id}" data-fold-toggle="on">${t('betaRender.enable')}</button>
                                        <button type="button" data-fold-toggle-id="${feature.id}" data-fold-toggle="off">${t('betaRender.disable')}</button>
                                    </div>
                                </div>`;
    }
    return `
                                <div class="stmd-beta-row" data-beta="${feature.id}">
                                    <div class="stmd-beta-head">
                                        <label class="checkbox_label" title="${t('betaRender.needBackendTitle')}">
                                            <input type="checkbox" id="stmd_beta_${feature.id}_toggle" disabled>
                                            <span>${feature.title}</span>
                                        </label>
                                        <button type="button" class="stmd-beta-helpbtn" data-help="${feature.id}"
                                            title="${t('betaRender.help')}" aria-label="${t('betaRender.help')}">?</button>
                                        <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">${t('betaRender.stateUnknown')}</span>
                                    </div>
                                    ${feature.warning ? `<div class="stmd-beta-warn">${feature.warning}</div>` : ''}
                                    ${feature.benefit ? `<div class="stmd-beta-line stmd-beta-effect">${t('betaRender.effect', { benefit: feature.benefit })}</div>` : ''}
                                    <div class="stmd-beta-line stmd-beta-reason" id="stmd_beta_${feature.id}_reason" style="display: none;"></div>
                                    <div class="stmd-beta-note" id="stmd_beta_${feature.id}_note" style="display: none;">${feature.note || ''}</div>
                                    <div class="stmd-beta-panel" id="stmd_beta_${feature.id}_panel" style="display: none;"></div>
                                </div>`;
}

export function tabsHtml() {
    const tabs = [['memory', 'betaRender.tabMemory'], ['perf', 'betaRender.tabPerf'], ['display', 'betaRender.tabDisplay']];
    return `
                            <div class="stmd-tabs" role="tablist">
                                ${tabs.map(([id, label]) => `<button type="button" class="stmd-tab" role="tab" data-tab="${id}" aria-selected="false">${t(label)}</button>`).join('')}
                            </div>`;
}

export function guideHtml() {
    const sections = INSTALL_GUIDE.map((section) => `
                                <div class="stmd-beta-guide-block">
                                    <b>${section.title}</b>
                                    ${section.lines.map((line) => `<div class="stmd-beta-guide-line">${line}</div>`).join('')}
                                </div>`).join('');
    const masked = INSTALL_COMMAND_MASKED;
    return `
                                ${sections}
                                <div class="stmd-beta-guide-line">${t('betaRender.guideOneclickTitleLine')}</div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideCloudAnywhere')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_oneclick_cloud">${INSTALL_ONECLICK_COMMAND}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_oneclick_copy_cloud">${t('betaRender.copyCloudOneclick')}</button>
                                </div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideAndroidTermux')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_oneclick_android">${installOneclickCommandAndroid()}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_oneclick_copy_android">${t('betaRender.copyAndroidOneclick')}</button>
                                </div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideWindowsPowershell')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_oneclick_windows">${INSTALL_ONECLICK_COMMAND_WINDOWS}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_oneclick_copy_windows">${t('betaRender.copyWindowsOneclick')}</button>
                                </div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideRestartRecheck')}</div>
                                <details class="stmd-beta-guide">
                                    <summary class="stmd-beta-guide-title">${t('betaRender.manualInstallTitle')}</summary>
                                    <div class="stmd-beta-guide-line">${t('betaRender.manualInstallIntro')}</div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideCloudRoot')}</div>
                                <div class="stmd-beta-cmd-wrap${masked ? ' is-masked' : ''}">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd">${INSTALL_COMMAND}</pre>
                                    ${masked ? `<div class="stmd-beta-mask">${t('betaRender.masked')}</div>` : ''}
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy"${masked ? ` disabled title="${t('betaRender.masked')}"` : ''}>${t('betaRender.copyCloudManual')}</button>
                                </div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideAndroidRoot')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd_android">${installCommandAndroid()}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy_android">${t('betaRender.copyAndroidManual')}</button>
                                </div>
                                <div class="stmd-beta-guide-line">${t('betaRender.guideWindowsRoot')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd_windows">${INSTALL_COMMAND_WINDOWS}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy_windows">${t('betaRender.copyWindowsManual')}</button>
                                </div>
                                <details class="stmd-beta-guide">
                                    <summary class="stmd-beta-guide-title">${t('betaRender.manualOtherTitle')}</summary>
                                    <div class="stmd-beta-guide-line">${t('betaRender.guideManualSameRoot')}</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd_manual">${INSTALL_COMMAND_MANUAL}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy_manual">${t('betaRender.copyManualMode')}</button>
                                </div>
                                </details>
                                </details>`;
}

/**
 * 一条功能的面板外壳。自定义面板（比如扩展体积清理）自己负责渲染，
 * 所以它需要模块实例 —— 显式传 module，不靠 this。
 */
export function panelHtml(feature, module) {
    // 有自定义面板的功能（比如扩展体积清理）自己负责渲染
    if (typeof feature.renderPanel === 'function') return feature.renderPanel(feature, module);
    const buttons = (feature.actions || []).map((action, index) => (
        `<button type="button" data-beta-action="${index}">${action.label}</button>`
    )).join('');
    // 两行：上面是「现在什么情况」，下面是「上一次操作的结果」。
    // 以前只有一行，动作执行完把回执画上去，状态数字就被覆盖成 0 了。
    return `<div class="stmd-beta-line" id="stmd_beta_${feature.id}_detail"></div>
                            <div class="stmd-beta-line stmd-beta-effect" id="stmd_beta_${feature.id}_effect"></div>
                            <div class="stmd-beta-line stmd-beta-action-line" id="stmd_beta_${feature.id}_line"></div>
                            <div class="stmd-beta-actions">
                                <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">${t('betaRender.reloadPage')}</button>
                                ${buttons}
                            </div>`;
}
