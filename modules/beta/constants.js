/** 测试中用到的静态文案与数值：状态文案、安装指引、超时与轮询参数。 */
import { t } from '../shared/messages.js';

/** 安装指令当前阶段是否遮盖。调好后把这里改成 false 就开放。 */
export const INSTALL_COMMAND_MASKED = false;

/** 云酒馆 / Linux 服务器（有 systemd）：假设当前已在酒馆根目录。 */
export const INSTALL_COMMAND = [
    'sudo git clone https://github.com/GlacierCifer/stmd-server.git /opt/stmd-server',
    'sudo bash /opt/stmd-server/install.sh',
].join('\n');

/** 安卓 Termux：假设当前已在酒馆根目录。 */
export function installCommandAndroid() {
    return t('betaConstants.installCommandAndroid');
}

/** Windows PowerShell：假设当前已在酒馆根目录。 */
export const INSTALL_COMMAND_WINDOWS = [
    'git clone https://github.com/GlacierCifer/stmd-server.git',
    'node stmd-server/install.mjs',
].join('\n');

/** macOS / 无 systemd 的 Linux 手动模式，不用 sudo；同样假设已在酒馆根目录。 */
export const INSTALL_COMMAND_MANUAL = [
    'git clone https://github.com/GlacierCifer/stmd-server.git',
    'node stmd-server/install.mjs',
].join('\n');

/** 一键脚本（推荐）：云酒馆 / Linux 服务器（有 systemd）。 */
export const INSTALL_ONECLICK_COMMAND =
    'curl -fsSL https://raw.githubusercontent.com/GlacierCifer/stmd-server/main/scripts/oneclick-install.sh | sudo bash';

/** 一键脚本（推荐）：安卓 Termux / 兼容安卓鸿蒙；4 个下载地址自动轮换。 */
export function installOneclickCommandAndroid() {
    return t('betaConstants.installOneclickCommandAndroid');
}

/** 一键脚本（推荐）：Windows PowerShell；用 WebClient 按 UTF-8 读取后执行。 */
export const INSTALL_ONECLICK_COMMAND_WINDOWS =
    '$wc=New-Object Net.WebClient;$wc.Encoding=[Text.Encoding]::UTF8;$wc.DownloadString(\'https://raw.githubusercontent.com/GlacierCifer/stmd-server/main/scripts/oneclick-install.ps1\')|iex';

export const INSTALL_GUIDE = [
    {
        get title() { return t('betaConstants.guide.prereqTitle'); },
        get lines() {
            return [
                t('betaConstants.guide.prereq1'),
                t('betaConstants.guide.prereq2'),
                t('betaConstants.guide.prereq3'),
                t('betaConstants.guide.prereq4'),
            ];
        },
    },
    {
        get title() { return t('betaConstants.guide.copyTitle'); },
        get lines() {
            return [
                t('betaConstants.guide.copy1'),
                t('betaConstants.guide.copy2'),
                t('betaConstants.guide.copy3'),
                t('betaConstants.guide.copy4'),
            ];
        },
    },
    {
        get title() { return t('betaConstants.guide.installTitle'); },
        get lines() {
            return [
                t('betaConstants.guide.install1'),
                t('betaConstants.guide.install2'),
                t('betaConstants.guide.install3'),
                t('betaConstants.guide.install4'),
                t('betaConstants.guide.install5'),
                t('betaConstants.guide.install6'),
                t('betaConstants.guide.install7'),
                t('betaConstants.guide.install8'),
                t('betaConstants.guide.install9'),
            ];
        },
    },
    {
        get title() { return t('betaConstants.guide.notesTitle'); },
        get lines() {
            return [
                t('betaConstants.guide.notes1'),
                t('betaConstants.guide.notes2'),
                t('betaConstants.guide.notes3'),
            ];
        },
    },
];

/** 状态 → 界面上的文字与颜色档位。文字用 getter，切换语言后读取时再取。 */
export const STATE_TEXT = {
    unknown: { get text() { return t('betaConstants.state.unknown'); }, tone: 'idle' },
    checking: { get text() { return t('betaConstants.state.checking'); }, tone: 'idle' },
    ready: { get text() { return t('betaConstants.state.ready'); }, tone: 'ok' },
    missing: { get text() { return t('betaConstants.state.missing'); }, tone: 'off' },
    offline: { get text() { return t('betaConstants.state.offline'); }, tone: 'off' },
    auth: { get text() { return t('betaConstants.state.auth'); }, tone: 'off' },
    error: { get text() { return t('betaConstants.state.error'); }, tone: 'warn' },
    unavailable: { get text() { return t('betaConstants.state.unavailable'); }, tone: 'off' },
    old: { get text() { return t('betaConstants.state.old'); }, tone: 'warn' },
    bad: { get text() { return t('betaConstants.state.bad'); }, tone: 'warn' },
};

/** 后端更新后等它重启：先给 3 秒宽限，再每 1.5 秒探一次，最多等约 60 秒。 */
export const RESTART_GRACE_MS = 3000;
export const RESTART_POLL_MS = 1500;
export const RESTART_MAX_POLLS = 40;
