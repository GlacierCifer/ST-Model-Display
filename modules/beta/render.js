/**
 * 「测试中」面板的 HTML 生成（纯函数，不碰 DOM、不碰状态）。
 *
 * 从 Beta.js 里搬出来的：这些函数只负责拼字符串，和探测/挂载/动作执行无关。
 * 搬开之后 Beta.js 只剩编排，改面板结构时不用在一千行里找。
 *
 * 约定：函数只读 feature 声明与常量，不读 this / 全局状态；需要模块实例的地方
 * （自定义面板 renderPanel）显式传进来。
 */
import { INSTALL_COMMAND, INSTALL_COMMAND_MANUAL, INSTALL_COMMAND_MASKED, INSTALL_GUIDE } from './constants.js';
import { BETA_FEATURES } from './features.js';
import { BootModule } from '../Boot.js';
import { PerfLog } from '../PerfLog.js';

/** 单条功能的 HTML；顶部固定行与三个页签共用，避免把同一段模板复制两遍。 */
export function featureRowHtml(feature) {
    // 收进「逐项开关」折叠里的子项：外观对齐补丁条目（stmd-patch 卡片），不要另起一种行样式
    if (feature.inFold) {
        return `
                                <div class="stmd-patch" data-beta="${feature.id}">
                                    <div class="stmd-patch-head">
                                        <span class="stmd-patch-title">${feature.title}</span>
                                        <button type="button" class="stmd-beta-helpbtn" data-help="${feature.id}"
                                            title="查看说明" aria-label="查看说明">?</button>
                                        <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">未检测</span>
                                    </div>
                                    ${feature.benefit ? `<div class="stmd-beta-line stmd-beta-effect" id="stmd_beta_${feature.id}_benefit">效果：${feature.benefit}</div>` : ''}
                                    <div class="stmd-beta-line stmd-beta-reason" id="stmd_beta_${feature.id}_reason" style="display: none;"></div>
                                    <div class="stmd-beta-note" id="stmd_beta_${feature.id}_note" style="display: none;">${feature.note || ''}</div>
                                    <div class="stmd-beta-actions">
                                        <label class="checkbox_label stmd-patch-toggle">
                                            <input type="checkbox" id="stmd_beta_${feature.id}_toggle">
                                            <span>开启</span>
                                        </label>
                                    </div>
                                </div>`;
    }
    return `
                                <div class="stmd-beta-row" data-beta="${feature.id}">
                                    <div class="stmd-beta-head">
                                        <label class="checkbox_label" title="未检测到后端时不可用">
                                            <input type="checkbox" id="stmd_beta_${feature.id}_toggle" disabled>
                                            <span>${feature.title}</span>
                                        </label>
                                        <button type="button" class="stmd-beta-helpbtn" data-help="${feature.id}"
                                            title="查看说明" aria-label="查看说明">?</button>
                                        <span class="stmd-beta-chip" id="stmd_beta_${feature.id}_state" data-tone="idle">未检测</span>
                                    </div>
                                    ${feature.warning ? `<div class="stmd-beta-warn">${feature.warning}</div>` : ''}
                                    ${feature.benefit ? `<div class="stmd-beta-line stmd-beta-effect">效果：${feature.benefit}</div>` : ''}
                                    <div class="stmd-beta-line stmd-beta-reason" id="stmd_beta_${feature.id}_reason" style="display: none;"></div>
                                    <div class="stmd-beta-note" id="stmd_beta_${feature.id}_note" style="display: none;">${feature.note || ''}</div>
                                    <div class="stmd-beta-panel" id="stmd_beta_${feature.id}_panel" style="display: none;"></div>
                                </div>`;
}

export function tabsHtml() {
    const tabs = [['memory', '内存优化'], ['perf', '性能优化'], ['display', '显示优化']];
    return `
                            <div class="stmd-tabs" role="tablist">
                                ${tabs.map(([id, label]) => `<button type="button" class="stmd-tab" role="tab" data-tab="${id}" aria-selected="false">${label}</button>`).join('')}
                            </div>`;
}

/**
 * 一个页签的内容。memory 放后端功能；perf 是启动测速（独立模块）；
 * display 暂时只有一句占位——不写点东西会让人以为页签坏了。
 */
export function pageHtml(page) {
    if (page === 'perf') {
        // 性能优化页：先看启动测速，下面是启动加速补丁（按需应用/还原）
        const perfRows = BETA_FEATURES
            .filter((feature) => feature.page === 'perf' && !feature.inFold)
            .map((feature) => featureRowHtml(feature))
            .join('');
        return `
                            <div class="stmd-tab-panel" data-page="perf" hidden>
                                ${BootModule.renderHtml()}
${PerfLog.renderHtml()}
${PerfLog.renderRecoverHtml()}
${perfRows}
                            </div>`;
    }
    if (page === 'display') {
        const displayRows = BETA_FEATURES
            .filter((feature) => feature.page === 'display' && !feature.inFold)
            .map((feature) => featureRowHtml(feature))
            .join('');
        return `
                            <div class="stmd-tab-panel" data-page="display" hidden>
                                <div class="stmd-beta-line stmd-display-intro">纯前端显示优化，不依赖后端；纯前端模式下也能用。关掉开关会恢复酒馆原样。</div>
${displayRows}
                            </div>`;
    }
    const rows = BETA_FEATURES
        .filter((feature) => feature.page === 'memory')
        .map((feature) => featureRowHtml(feature))
        .join('');
    return `
                            <div class="stmd-tab-panel" data-page="memory">
${rows}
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
                                <div class="stmd-beta-guide-line"><b>Linux 服务器</b>（有 systemd，推荐）：</div>
                                <div class="stmd-beta-cmd-wrap${masked ? ' is-masked' : ''}">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd">${INSTALL_COMMAND}</pre>
                                    ${masked ? '<div class="stmd-beta-mask">调试中，暂未开放</div>' : ''}
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy"${masked ? ' disabled title="调试中，暂未开放"' : ''}>复制 Linux 指令</button>
                                </div>
                                <div class="stmd-beta-guide-line"><b>Windows / macOS / 安卓 Termux</b>（手动模式，不要 sudo）：</div>
                                <div class="stmd-beta-cmd-wrap">
                                    <pre class="stmd-beta-cmd" id="stmd_beta_cmd_manual">${INSTALL_COMMAND_MANUAL}</pre>
                                </div>
                                <div class="stmd-beta-actions">
                                    <button type="button" id="stmd_beta_copy_manual">复制手动模式指令</button>
                                </div>
                                <div class="stmd-beta-guide-line">装完重启一次酒馆，回来点上面的「重新检测」。</div>`;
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
                                <button type="button" id="stmd_beta_${feature.id}_reload" style="display: none;">刷新页面</button>
                                ${buttons}
                            </div>`;
}
