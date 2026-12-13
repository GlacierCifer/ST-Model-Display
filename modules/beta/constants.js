/** 测试中用到的静态文案与数值：状态文案、安装指引、超时与轮询参数。 */
/** 安装指令当前阶段是否遮盖。调好后把这里改成 false 就开放。 */
export const INSTALL_COMMAND_MASKED = false;

/** 安装指令（不可编辑，只能整段复制）。 */
export const INSTALL_COMMAND = [
    'sudo git clone https://github.com/GlacierCifer/stmd-server.git /opt/stmd-server || sudo git -C /opt/stmd-server pull --ff-only',
    'sudo bash /opt/stmd-server/install.sh',
].join('\n');

export const INSTALL_GUIDE = [
    {
        title: '① 先站对地方',
        lines: [
            '在跑酒馆的那台 Linux 上，<b>进入酒馆文件夹再打开终端</b>——文件夹里有 server.js。',
            '名字无所谓：叫 st、SillyTavern、1.19.0、随便什么，脚本都不看名字，只认「当前目录里有没有 server.js 和 data/」。',
            '本机 Windows / macOS 装不了：后端要 systemd 常驻服务，得在跑酒馆的那台 Linux 上装。',
        ],
    },
    {
        title: '② 怎么在酒馆文件夹里开终端',
        lines: [
            'Linux 桌面：文件管理器里右键酒馆文件夹 →「在终端中打开」（或者双击进目录后再开终端）。',
            '1Panel / 宝塔 / 云控制台：文件管理里进入酒馆目录 → 打开终端 / SSH。',
            '已经在终端里：cd 到酒馆目录，运行 ls server.js，能看到这个文件就对了。',
        ],
    },
    {
        title: '③ 安卓手机',
        lines: [
            '装 Termux（F-Droid 版），打开后先连到你的服务器：pkg install openssh → ssh root@你的服务器地址。',
            '连上后 cd 进酒馆目录再执行下面的命令。手机本身不建议直接跑后端（要 systemd 常驻服务）。',
        ],
    },
    {
        title: '④ 注意',
        lines: [
            '和「鸡尾酒（Cocktail）」「柏宝库」等同样做后端优化 / 请求改写的插件可能冲突（重复接管设置或生成请求），建议只启用一套。',
            'TT酒馆等独立应用暂未做兼容。',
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
