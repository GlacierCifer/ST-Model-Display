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

/** 一键脚本（推荐）：云酒馆 / Linux 服务器（有 systemd）。 */
export const INSTALL_ONECLICK_COMMAND =
    'curl -fsSL https://raw.githubusercontent.com/GlacierCifer/stmd-server/main/scripts/oneclick-install.sh | sudo bash';

/** 一键脚本（推荐）：安卓 Termux / 兼容安卓鸿蒙；4 个下载地址自动轮换。 */
export const INSTALL_ONECLICK_COMMAND_ANDROID =
    'f=$HOME/oneclick.sh; ok=0; for u in \'https://raw.githubusercontent.com/GlacierCifer/stmd-server/main/scripts/oneclick-install.sh\' \'https://fastly.jsdelivr.net/gh/GlacierCifer/stmd-server@main/scripts/oneclick-install.sh\' \'https://gcore.jsdelivr.net/gh/GlacierCifer/stmd-server@main/scripts/oneclick-install.sh\' \'https://gh.catmak.name/github.com/GlacierCifer/stmd-server/raw/main/scripts/oneclick-install.sh\'; do echo "尝试下载：$u"; if curl -fSL --connect-timeout 15 --max-time 60 --retry 1 -o "$f" "$u"; then bash "$f"; ok=1; break; fi; done; [ "$ok" = 1 ] || echo \'一键脚本下载失败：4 个地址都不通，请把这一行截图发给发布者\'';

/** 一键脚本（推荐）：Windows PowerShell；用 WebClient 按 UTF-8 读取后执行。 */
export const INSTALL_ONECLICK_COMMAND_WINDOWS =
    '$wc=New-Object Net.WebClient;$wc.Encoding=[Text.Encoding]::UTF8;$wc.DownloadString(\'https://raw.githubusercontent.com/GlacierCifer/stmd-server/main/scripts/oneclick-install.ps1\')|iex';

export const INSTALL_GUIDE = [
    {
        title: '① 前提：酒馆本体已经装好并启动过一次',
        lines: [
            '<b>安装前请先阅读上方兼容性提醒。</b>',
            '一键脚本只安装「小美化集」的后端和前端，不负责安装 SillyTavern 本体。酒馆要已经能运行（有 server.js、data/、config.yaml）。',
            '安卓 Termux 路线仅适用于能装安卓 APK 的 Android / 兼容安卓的鸿蒙（HarmonyOS 4.x 及以下等）。纯血 HarmonyOS NEXT / HarmonyOS 5+ 不支持。',
            '不用先 cd，也不用判断自己装没装过：脚本会自动找酒馆目录，并判断首次安装还是旧版更新。',
        ],
    },
    {
        title: '② 按设备复制一条一键命令',
        lines: [
            '云酒馆、安卓 Termux、Windows 各一条；首次安装和旧版更新都用同一条。',
            '安卓 / Windows 不要加 sudo。安卓一键命令会依次尝试 4 个下载地址（GitHub 直连 → jsDelivr → 镜像），一个不通自动换下一个，4 个都不通才提示；开了梯子也能用。',
            '脚本会自动补齐 Node / Git / Python / Pillow（Windows 缺 Python 时用 winget），拉取或更新后端和前端，启动并等待酒馆。',
            '安卓装好以后，也可以改用交互向导：进入酒馆目录运行 <code>node stmd-server/scripts/stmd-wizard.mjs</code>，主菜单 1 安装 / 2 更新 / 3 卸载 / 0 退出。',
        ],
    },
    {
        title: '③ 装完 & 旧版升级',
        lines: [
            '安装器会把 <code>config.yaml</code> 的 <code>enableServerPlugins</code> 设为 <code>true</code>（ST 1.19.1 默认 false；改前自动备份 config）。装完或重启酒馆后回来点「重新检测」。',
            '旧版升级也重跑同一条一键命令，不用手动 git pull、git clone，或自己补 stmd-server 目录。',
            '<b>后端 0.8.70 起，角色卡头像优化已并入 tavern-tools 主插件</b>，不再需要独立的 <code>plugins/tavern-avatar</code> 插件。旧版升级时安装器会把旧独立插件整目录备份到后端 ROOT 的 <code>backup/legacy-tavern-avatar/</code> 再移除，已有派生图、符号链接和页面注入会自动接续到新路径。',
            '旧版用户也可以先到酒馆扩展管理器把「小美化集」更新到 <b>1.17.214 或更新</b>，再到「测试中 → 更新后端与前端」点「立即更新」，等重启后刷新页面。旧后端（如 0.8.69）还没有新的头像接口，所以更新后端完成前，头像的「检查／重建」可能暂时不可用；更新到 0.8.70 后恢复。若面板没有更新按钮、按钮不可用或更新失败，就用上面的一键命令或终端向导。',
            '酒馆「测试中」里的更新、卸载按钮会先比较自己的 Git 仓库：落后就快进到最新提交后用最新脚本。卸载时网络不可用会用现有脚本继续；更新需要网络拉新代码，拉取失败会在超时后明确报错。面板里的更新完成后还会自动重新对账已启用的源码补丁。',
            '补丁遇到被其它插件或手工改过的文件会逐项询问：<b>1 是</b>＝先另存冲突快照再替换；<b>2 否</b>＝停止本次补丁应用（已经完成的安装/更新不回退，本轮不写补丁源码）；<b>3 跳过并继续</b>＝这个文件原样保留，继续其它文件。',
            '安装结束会自动打印「图像 / 去重能力自检」：哪项不可用、缺什么都会写出来。',
            '安装器失败并怀疑旧版插件冲突时，会询问是否允许卸载旧版插件并全量重新安装（包括图像处理 / 头像优化插件）。',
            '一键脚本会自动启动去重 / 预模糊辅助服务；如果 Termux 被系统回收，可再运行 <code>bash ~/.tavern-tools/services.sh start</code>。',
        ],
    },
    {
        title: '④ 注意',
        lines: [
            '一键脚本会尝试自动补齐 Python / Pillow：Termux 和云酒馆用系统包管理器，Windows 缺 Python 时用 winget。补装失败时核心仍可用，头像缩图 / 背景压缩 / 预模糊 / 去重会灰着。',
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
