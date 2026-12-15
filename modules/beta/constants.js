/** 测试中用到的静态文案与数值：状态文案、安装指引、超时与轮询参数。 */
/** 安装指令当前阶段是否遮盖。调好后把这里改成 false 就开放。 */
export const INSTALL_COMMAND_MASKED = false;

/** 云酒馆 / Linux 服务器（有 systemd）：假设当前已在酒馆根目录。 */
export const INSTALL_COMMAND = [
    'sudo git clone https://github.com/GlacierCifer/stmd-server.git /opt/stmd-server',
    'sudo bash /opt/stmd-server/install.sh',
].join('\n');

/** 安卓 Termux：假设当前已在酒馆根目录。 */
export const INSTALL_COMMAND_ANDROID = [
    '# 必须先 cd 到酒馆根目录（能看到 server.js 和 data/）',
    'pkg update && pkg upgrade -y',
    'pkg install -y nodejs-lts git python python-pillow',
    'node -v',
    'git clone https://github.com/GlacierCifer/stmd-server.git && node stmd-server/install.mjs',
].join('\n');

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

export const INSTALL_GUIDE = [
    {
        title: '① 前提：已经在酒馆根目录',
        lines: [
            '<b>安装前请先阅读上方兼容性提醒。</b>',
            '下面所有命令都假设你<b>已经在酒馆根目录</b>（能看到 server.js 和 data/）。名字、版本都无所谓。',
            'Termux 常见路径是 <code>~/SillyTavern</code>：先 <code>cd ~/SillyTavern</code>，再用 <code>ls server.js data</code> 确认；Windows 用 <code>dir server.js</code> 确认，可在资源管理器地址栏输入 powershell 打开终端。',
            '安卓 Termux 路线仅适用于能装安卓 APK 的 Android / 兼容安卓的鸿蒙（HarmonyOS 4.x 及以下等）。纯血 HarmonyOS NEXT / HarmonyOS 5+ 不支持。',
        ],
    },
    {
        title: '② 按设备选一段命令',
        lines: [
            '云酒馆（Linux + systemd）看「云酒馆」；安卓手机 Termux 看「安卓 Termux」；Windows（PowerShell）看「Windows」。',
            '安卓 / Windows 手动模式不要加 sudo。安卓先 <code>pkg update &amp;&amp; pkg upgrade -y</code>，再装 <code>nodejs-lts</code> 等依赖；看 <code>node -v</code> 正常后才执行 clone/安装。不要用 <code>pip install pillow</code>，用 <code>python-pillow</code>。',
        ],
    },
    {
        title: '③ 装完 & 旧版升级',
        lines: [
            '安装器会把 <code>config.yaml</code> 的 <code>enableServerPlugins</code> 设为 <code>true</code>（ST 1.19.1 默认 false；改前备份 config）。重启酒馆后回来点「重新检测」。',
            '需要去重 / 预模糊时再运行 <code>bash ~/.tavern-tools/services.sh start</code>；Termux 重启或被回收后要重新 start。',
            '旧版升级必须前后端一起：在酒馆根目录 <code>git -C stmd-server pull --ff-only</code>（云是 <code>sudo git -C /opt/stmd-server pull --ff-only</code>），重跑对应安装器；然后到酒馆「扩展 → 管理扩展 → 小美化集 → 更新」，刷新页面。Windows / 安卓重跑 <code>node stmd-server/install.mjs</code>，云重跑 <code>sudo bash /opt/stmd-server/install.sh --update --no-nginx --no-config</code>。',
        ],
    },
    {
        title: '④ 注意',
        lines: [
            'Python / Pillow 是可选依赖：去重只需要 Python；头像缩图、背景压缩、预模糊还需要 Pillow。没有它们也能装，只是这些能力会灰着。',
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
