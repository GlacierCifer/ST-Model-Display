/** 测试中用到的静态文案与数值：状态文案、安装指引、超时与轮询参数。 */
/** 安装指令当前阶段是否遮盖。调好后把这里改成 false 就开放。 */
export const INSTALL_COMMAND_MASKED = true;

/** 安装指令（不可编辑，只能整段复制）。 */
export const INSTALL_COMMAND = [
    'sudo git clone https://github.com/GlacierCifer/stmd-server.git /opt/stmd-server',
    'sudo bash /opt/stmd-server/install.sh',
].join('\n');

export const INSTALL_GUIDE = [
    {
        title: '① 跑酒馆的 Linux 机器',
        lines: [
            '本机 Windows / macOS 装不了：后端要 systemd 常驻服务，得在跑酒馆的那台 Linux 上装。',
            '先 cd 进酒馆目录（能看到 server.js 的那层），再粘贴下面的命令。酒馆版本不限。',
        ],
    },
    {
        title: '② 安卓手机',
        lines: [
            '装 Termux（F-Droid 版），打开后先连到你的服务器：',
            'pkg install openssh',
            'ssh root@你的服务器地址',
            '连上后先 cd 进酒馆目录，再执行下面的命令。手机本身不建议直接跑后端（要 systemd 常驻服务）。',
        ],
    },
    {
        title: '③ 云酒馆',
        lines: [
            '在云服务商控制台打开「网页终端 / VNC / SSH」，登录到跑酒馆的实例，先 cd 进酒馆目录，再执行下面的命令。',
        ],
    },
];

/** 状态 → 界面上的文字与颜色档位。 */
export const STATE_TEXT = {
    unknown: { text: '未检测', tone: 'idle' },
    checking: { text: '检测中…', tone: 'idle' },
    ready: { text: '可用', tone: 'ok' },
    missing: { text: '未检测到后端', tone: 'off' },
    offline: { text: '后端不可用', tone: 'off' },
    auth: { text: '后端无权限', tone: 'off' },
    error: { text: '后端报错', tone: 'warn' },
    unavailable: { text: '后端不可用', tone: 'off' },
    old: { text: '后端版本过旧', tone: 'warn' },
    bad: { text: '后端响应不认识', tone: 'warn' },
};

/** 后端更新后等它重启：先给 3 秒宽限，再每 1.5 秒探一次，最多等约 60 秒。 */
export const RESTART_GRACE_MS = 3000;
export const RESTART_POLL_MS = 1500;
export const RESTART_MAX_POLLS = 40;
