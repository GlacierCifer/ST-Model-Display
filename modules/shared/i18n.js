/**
 * 小美化集 · 英文 i18n 的显示层小帮手。
 *
 * 翻译运行时、词条装载都用酒馆自己的：
 *   - manifest.json 的 i18n 映射 → 酒馆 addExtensionLocale() 自动 fetch + addLocaleData()；
 *   - getContext().translate(中文原文) → 当前 locale 的译文（没有就原样返回）。
 * 我们只负责把「自己设置面板里」的文本节点 / title / placeholder / aria-label 过一遍翻译；
 * 不扫聊天、角色名、世界书名等用户数据（它们不在词典里，自然原样）。
 *
 * 中文原文就是词典的 key；i18n/en.json 是英文译文。
 * 关掉 / 非英文 locale：translate() 原样返回中文，等于没装。
 */

const ATTRS = ['title', 'placeholder', 'aria-label', 'label'];
const ATTR_SELECTOR = ATTRS.map((name) => `[${name}]`).join(', ');
// 注意：textarea / contenteditable 的初始文本也是我们界面的一部分（滚动条示例、占位词）；
// 词典只含我们自己的固定文案，用户输入的数据不会撞上，所以这里只跳过脚本与代码块。
const SKIP_TAGS = 'script, style, noscript, code, pre';
// 我们自己的 UI：设置面板、弹窗，以及所有 stmd- 前缀元素（例如人设面板里的分支条、世界书工具条）。
const OWNED_SELECTOR = '#misc_beautify_settings, dialog.popup, [class*="stmd-"], [id^="stmd_"]';

let observer = null;
let translateFn = null;
let translateMap = new Map();

function getTranslate() {
    if (translateFn) return translateFn;
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        if (typeof ctx?.translate === 'function') translateFn = ctx.translate;
    } catch { /* test / early boot */ }
    return translateFn;
}

/** 各种带数字/进度的动态句子：英文 locale 下用正则替换，原文是中文、输出的英文。
 * @type {Array<[RegExp, string | ((...args: any[]) => string)]>}
 */
const PATTERN_RULES = [
    [/^已隐藏 (\d+) \/ 共 (\d+) 个$/, 'Hidden $1 / $2'],
    [/^前端 ([\d.]+)$/, 'Front-end $1'],
    [/^前端 ([\d.]+) · 后端 ([\d.]+)$/, 'Front-end $1 · Backend $2'],
    [/^已开启：(\d+) 个文件已物化（酒馆 (.+)）$/, 'On: $1 files materialized (SillyTavern $2)'],
    [/^当前 ([\d.]+)（((?:分支|tag) [^·]+?) · ([0-9a-f]+)）· 官方最新 (.*?)( · 有新版本)?( · 上次升级 .+)?$/, (...m) => {
        const where = String(m[2]).replace(/^分支 /, 'branch ').replace(/^tag /, 'tag ');
        let out = `Current ${m[1]} (${where} · ${m[3]}) · Official latest ${translateText(m[4]).trim().replace(/（刷新中…）/g, ' (refreshing…)')}`;
        if (m[5]) out += ' · Update available';
        if (m[6]) out += ' · Last upgrade ' + String(m[6]).replace(/^ · 上次升级 /, '');
        return out;
    }],
    [/^([\d.]+)（最新）$/, '$1 (latest)'],
    [/^逐项开关（(\d+)\/(\d+) 已启用）( · (\d+) 项官方修复)?$/, (m, a, b, _all, c) => `Individual switches (${a}/${b} enabled)` + (c ? ` · ${c} fixed upstream` : '')],
    [/^完全稳定：等它安静下来…（已经 ([\d.]+) 秒）$/, 'Fully settled: waiting for it to go quiet… (already $1 s)'],
    [/^完全稳定：([\d.]+) 秒$/, 'Fully settled: $1 s'],
    [/^欢迎页稳定 ([\d.]+) 秒 · 扩展就绪 ([\d.]+) 秒$/, 'Welcome stable $1 s · Extensions ready $2 s'],
    [/^导航 → 遮罩解除 · ([\d.]+) 秒$/, 'Navigation → splash gone · $1 s'],
    [/^导航 → 输入框可用 · ([\d.]+) 秒$/, 'Navigation → input ready · $1 s'],
    [/^导航 → 主页渲染 · ([\d.]+) 秒$/, 'Navigation → home rendered · $1 s'],
    [/^设置请求完成 · ([\d.]+) 秒$/, 'Settings request done · $1 s'],
    [/^角色列表完成 · ([\d.]+) 秒$/, 'Character list done · $1 s'],
    [/^最近聊天完成 · ([\d.]+) 秒$/, 'Recent chats done · $1 s'],
    [/^背景列表完成 · ([\d.]+) 秒$/, 'Background list done · $1 s'],
    [/^扩展脚本 · (\d+) 个$/, 'Extension scripts · $1'],
    [/^长任务 · (\d+) 个 \/ ([\d.]+) 秒（最长 ([\d.]+) 秒）$/, 'Long tasks · $1 / $2 s (longest $3 s)'],
    [/^记录时间 · (.+)$/, 'Recorded · $1'],
    [/^(\d+) 项$/, '$1 items'],
    [/^(\d+) 个扩展$/, '$1 extensions'],
    [/^(\d+) 张卡 · ([\d.]+) MB$/, '$1 cards · $2 MB'],
    [/^(\d+) 张派生图 · 卡 (\d+) 张 · 派生 ([\d.]+) MB（大图 ([\d.]+) MB）$/, '$1 derived images · $2 cards · derived $3 MB (originals $4 MB)'],
    [/^(\d+) 张超过上限 · 共 (\d+) 张 · ([\d.]+) MB$/, '$1 over limit · $2 total · $3 MB'],
    [/^(\d+) 份备份 · 可清 (\d+) 份 · 省 ([\d.]+) MB$/, '$1 backups · $2 can be cleaned · save $3 MB'],
    [/^效果：打开角色列表 \/ 进入角色 \/ 群聊头像这些位置，头像从卡内原图（均 ([\d.]+) MB）换成派生图（均 ([\d.]+) MB）；首屏 (\d+) 张大约少加载 ([\d.]+) MB，滚动时也更跟手。$/, 'Effect: in the character list, when entering a character and in group chat avatars, avatars switch from the in-card original (avg. $1 MB) to the derived image (avg. $2 MB); the first $3 avatars load about $4 MB less, and scrolling is smoother.'],
    [/^效果：(\d+) 张全部 ≤ 1 MB（均 ([\d.]+) MB），换背景已经是最快的状态，压缩帮不上忙。$/, 'Effect: all $1 images are ≤ 1 MB (avg. $2 MB) — background switching is already as fast as it gets; compression cannot help.'],
    [/^共 (\d+) 项；按总耗时排序（最近 (\d+) 天）。$/, '$1 items; sorted by total time (last $2 days).'],
    [/^贴右 · 偏移 (-?\d+)$/, 'Right · offset $1'],
    [/^贴左 · 偏移 (-?\d+)$/, 'Left · offset $1'],
    [/^现在生效：(#[0-9a-fA-F]+)（页面主色）$/, 'Now applied: $1 (page dominant color)'],
    [/^当前版本：前端 ([\d.]+)(?:，后端 ([\d.]+))?$/, (...m) => `Current version: front-end ${m[1]}` + (m[2] ? `, backend ${m[2]}` : '')],
    [/^当前 ([\d.]+)（分支 (.+?) · ([0-9a-f]+)）· 官方最新 (.*?)（刷新中…）$/, 'Current $1 (branch $2 · $3) · Official latest $4 (refreshing…)'],
    [/^Current (.+) · Official latest (.+)（刷新中…）$/, 'Current $1 · Official latest $2 (refreshing…)'],
    [/^跟随设备 · 当前设备是(日间|夜间) · 壁纸已是「(.+)」 · 页面底色 → (#[0-9a-fA-F]+)$/, (...m) => `Follow device · currently ${m[1] === '日间' ? 'day' : 'night'} · wallpaper is "${m[2]}" · page background → ${m[3]}`],
    [/^要一起删除关联的世界书「(.+)」吗？$/, 'Delete the linked World Info "$1" too?'],
    [/^角色「(.+)」已删除。$/, 'Character "$1" has been deleted.'],
    [/^另有 (\d+) 张卡也关联这本世界书：(.+?)。删除后它们会失去这个关联。$/, 'Note: $1 more card(s) also link this World Info: $2. They will lose that link after deletion.'],
    [/^已删除世界书「(.+)」$/, 'Deleted World Info "$1"'],
    [/^删除世界书「(.+)」失败$/, 'Failed to delete World Info "$1"'],
    [/^确定要删除字体“(.+)”吗？$/, 'Delete the font "$1"?'],
    [/^名为 "(.+)" 的字体已存在！$/, 'A font named "$1" already exists!'],
    [/^未能从CSS中提取到字体名称，已自动命名为: "(.+)"$/, 'Could not extract a font name from the CSS; named it "$1" automatically.'],
    [/^删除分组「(.+)」？组内条目会回到未分组，不会删提示词。$/, 'Delete group "$1"? Its entries return to ungrouped; prompts are not deleted.'],
    [/^删除分组「(.+)」？组内脚本会回到未分组，不会删脚本。$/, 'Delete group "$1"? Its scripts return to ungrouped; scripts are not deleted.'],
    [/^删除分组「(.+)」？组内条目会回到「未分组」，不会删条目。$/, 'Delete group "$1"? Its entries return to "Ungrouped"; entries are not deleted.'],
    [/^确定要删除聊天「(.+)」吗？$/, 'Delete chat "$1"?'],
    [/^确定删除选中的 (\d+) 个聊天吗？删除后无法恢复。$/, 'Delete the $1 selected chats? This cannot be undone.'],
    [/^无法确认远端版本（(.+)）。 要直接从仓库更新一次吗？ （跳过版本比对，由服务器 git pull；有本地改动会失败，到时可以选重装）$/, 'Could not confirm the remote version ($1). Update directly from the repository once? (Skips version comparison and runs git pull on the server; local changes will fail — you can choose reinstall then.)'],
    [/^显示已是最新（(.+)）。 要强制更新一次吗？ （跳过版本比对，由服务器 git pull）$/, 'Looks up to date ($1). Force an update once? (Skips version comparison and runs git pull on the server)'],
    [/^(.+) · 专研可用$/, '$1 · Apple optimizations available'],
    [/^读取原头像失败（HTTP (\d+)）$/, 'Failed to read the original avatar (HTTP $1)'],
    [/^上传新头像失败（HTTP (\d+)）$/, 'Failed to upload the new avatar (HTTP $1)'],
    [/^上传头像失败（HTTP (\d+)）$/, 'Avatar upload failed (HTTP $1)'],
    [/^已建立分支：(.+)$/, 'Branch created: $1'],
    [/^建立分支失败：(.+)$/, 'Failed to create branch: $1'],
    [/^已成为「(.+?)」的分支(.*)$/, 'Now a branch under "$1"$2'],
    [/^成为分支失败：(.+)$/, 'Failed to join branch: $1'],
    [/^「(.+?)」是这棵分支树的主角色。移除后，其下的 (\d+) 个角色会全部解组为独立人设；主角色本身保留。$/, '"$1" is the root of this branch tree. Removing it ungroups all $2 personas below as independent personas; the root itself remains.'],
    [/^「(.+?)」下面还有 (\d+) 个角色。移除后，它和其下的角色都会解组为独立人设。$/, '"$1" has $2 personas below it. Removing it ungroups it and the personas beneath it as independent personas.'],
    [/^已移除分支：(.+?)，其下 (\d+) 个角色已解组$/, 'Branch removed: $1; $2 personas below were ungrouped'],
    [/^已移除分支：(.+?)（现在是独立人设）$/, 'Branch removed: $1 (now an independent persona)'],
    [/^已移除分支：其下 (\d+) 个角色已解组$/, 'Branch removed: $1 personas below were ungrouped'],
    [/^移除分支失败：(.+)$/, 'Failed to remove branch: $1'],
    [/^已经在第 (\d+) 位$/, 'Already at position $1'],
    [/^已移动到第 (\d+) 位$/, 'Moved to position $1'],
    [/^共 (\d+) 个$/, '$1 total'],
    [/^同一棵树共 (\d+) 个$/, '$1 in this tree'],
    [/^当前第 (\d+) 位，移动到第$/, 'Currently #$1, move to #'],
    [/^(.+) · 未缓存$/, '$1 · not cached'],
    [/^当前设备是(日间|夜间)$/, (...m) => `Device is ${m[1] === '日间' ? 'day' : 'night'}`],
    [/^已固定为(日间|夜间)$/, (...m) => `Fixed to ${m[1] === '日间' ? 'day' : 'night'}`],
    [/^主题 →「(.+)」$/, 'Theme → "$1"'],
    [/^主题已是「(.+)」$/, 'Theme is already "$1"'],
    [/^主题「(.+)」找不到$/, 'Theme "$1" not found'],
    [/^主题：(日间|夜间)这一档还没选$/, (...m) => `Theme: the ${m[1] === '日间' ? 'day' : 'night'} option is not selected`],
    [/^壁纸 →「(.+)」（原名 (.+)）$/, 'Wallpaper → "$1" (original name $2)'],
    [/^壁纸 →「(.+)」$/, 'Wallpaper → "$1"'],
    [/^壁纸已是「(.+)」$/, 'Wallpaper is already "$1"'],
    [/^壁纸「(.+)」找不到$/, 'Wallpaper "$1" not found'],
    [/^壁纸：(日间|夜间)这一档还没选$/, (...m) => `Wallpaper: the ${m[1] === '日间' ? 'day' : 'night'} option is not selected`],
    [/^页面底色 → (.+)$/, 'Page background → $1'],
    [/^欢迎页稳定 ([\d.]+) 秒$/, 'Welcome screen stable $1 s'],
    [/^扩展就绪 ([\d.]+) 秒$/, 'Extensions ready $1 s'],
    [/^欢迎页稳定 等待中$/, 'Welcome screen stable: waiting'],
    [/^完全稳定 ([\d.]+) 秒$/, 'Fully settled $1 s'],
    [/^完全稳定 —$/, 'Fully settled —'],
    [/^欢迎页 ([\d.]+) 秒$/, 'Welcome screen $1 s'],
    [/^欢迎页 —$/, 'Welcome screen —'],
    [/^长任务 · 0 个 \/ —（最长 —）$/, 'Long tasks · 0 / — (longest —)'],
    [/^长任务 · (\d+) 个 \/ ([\d.]+ 秒|—)（最长 ([\d.]+ 秒|—)）$/, 'Long tasks · $1 / $2 (longest $3)'],
    [/^导航 → 遮罩解除 · ≤ ([\d.]+) 秒（扩展加载时已解除）$/, 'Navigation → splash gone · ≤ $1 s (already gone when extensions loaded)'],
    [/^· 未启用：(.+)$/, (...m) => ' · Off: ' + m[1].split('、').map((name) => lookupFixed(name)).join(', ')],
    [/^· (\d+) 项官方修复$/, ' · $1 fixed upstream'],
    [/^· (\d+) 项未兼容（酒馆 (.+) 不在已审计区间）$/, ' · $1 unsupported (SillyTavern $2 is outside the audited range)'],
    [/^· (\d+) 项未兼容$/, ' · $1 unsupported'],
    [/^后端版本 (.+)，低于 0\.8\.14：没有设置指纹 \/ SW 接口$/, 'Backend version $1 is below 0.8.14: no settings fingerprint / SW API'],
    [/^不是后端问题：(.+)。Service Worker 需要 https 或 localhost；iOS App 的 WebView 不支持（请用 Safari 打开同一地址）$/, (...m) => 'Not a backend problem: ' + m[1].split('；').map((reason) => {
        if (reason === '浏览器没有 Service Worker（或已被禁用）') return 'The browser has no Service Worker (or it is disabled)';
        if (reason === '浏览器条件不满足') return 'Browser requirements not met';
        const ctxMatch = /^页面不是安全上下文（当前地址 (.+)）$/.exec(reason);
        if (ctxMatch) return `This page is not a secure context (current address ${ctxMatch[1]})`;
        return reason;
    }).join('; ') + '. Service Worker requires https or localhost; the iOS App\'s WebView does not support it (open the same address in Safari).'],
    [/^当前显示：自定义齿轮（(\d+) KB）$/, 'Currently showing: custom gear ($1 KB)'],
    [/^当前显示：自定义 Logo（(\d+) KB）$/, 'Currently showing: custom Logo ($1 KB)'],
    [/^上传失败：(.+)$/, 'Upload failed: $1'],
    [/^恢复失败：(.+)$/, 'Restore failed: $1'],
    [/^保存失败：(.+)$/, 'Save failed: $1'],
    [/^后端 ([\d.]+)$/, 'Backend $1'],
    [/^后端 (.+?) → (.+)$/, 'Backend $1 → $2'],
    [/^前端 (.+?) → (.+)$/, 'Front-end $1 → $2'],
    [/^已是最新（(.+)）$/, 'Up to date ($1)'],
    [/^重启完成（约 (\d+) 秒），正在刷新状态…$/, 'Restart complete (~$1 s), refreshing status…'],
    [/^正在更新并等待酒馆重启回来…已等 (\d+) 秒$/, 'Updating and waiting for SillyTavern to restart… waited $1 s'],
    [/^升级第 (\d+)\/(\d+) 步：(.+?)…已等 (\d+) 秒$/, (...m) => `Upgrade step ${m[1]}/${m[2]}: ${lookupFixed(m[3])}… (waited ${m[4]} s)`],
    [/^正在更新：自动撤离并更新代码…已等 (\d+) 秒$/, 'Updating: withdrawing and fetching code… waited $1 s'],
    [/^已选择：替换 (\d+) 个、跳过 (\d+) 个，正在重试…$/, 'Selected: replace $1, skip $2; retrying…'],
    [/^已选择：替换 (\d+) 个、跳过 (\d+) 个，正在重新对账…$/, 'Selected: replace $1, skip $2; reconciling again…'],
    [/^注意：有 (\d+) 份前端扩展没更新成功，请到酒馆扩展管理器更新。$/, 'Note: $1 front-end extension copies failed to update; please update them in the extension manager.'],
    [/^更新完成，点「刷新页面」加载新版本。 ?(.*)$/, (...m) => 'Update complete. Click "Reload page" to load the new version.' + (m[1] ? ' ' + translateText(m[1]).trim() : '')],
    [/^更新完成(?:，更新了 (\d+) 个补丁文件)?(；包含服务端补丁，需要重启酒馆后刷新页面才生效|，刷新页面即可生效)?(?:；跳过 (\d+) 个冲突文件（原样保留）)?。(?: (.+))?$/, (...m) => {
        let out = 'Update complete';
        if (m[1]) out += `, updated ${m[1]} patch file(s)`;
        if (m[2]) out += m[2].startsWith('；包含') ? '; includes server-side patches — restart SillyTavern and refresh the page to apply' : '; refresh the page to apply';
        if (m[3]) out += `; skipped ${m[3]} conflicting file(s) (left as is)`;
        out += '.';
        if (m[4]) out += ' ' + translateText(m[4]).trim();
        return out;
    }],
    [/^已停止本次补丁应用：没有写入任何补丁源码；已完成的(?:安装\/更新|更新)保留。 ?(.*)$/, (...m) => 'Stopped applying patches this time: no patch source was written; completed installs/updates are kept.' + (m[1] ? ' ' + translateText(m[1]).trim() : '')],
    [/^更新已完成，但补丁对账没有成功：(.+?)。可刷新页面后在「补丁总开关」里重试，或运行终端向导。 ?(.*)$/, (...m) => `Update completed, but patch reconciliation failed: ${translateText(m[1]).trim()}. After refreshing, retry in "Patch master switch" or run the terminal wizard.` + (m[2] ? ' ' + translateText(m[2]).trim() : '')],
    [/^更新没有完成：(.+)$/, (...m) => `Update did not complete: ${translateText(m[1]).trim()}`],
    [/^检测到本机后端 v(.+?)。点下面的按钮启用；不启用就保持纯前端，一个请求都不发。$/, 'Detected local backend v$1. Click the button below to enable; otherwise stay front-end-only and no requests are sent.'],
    [/^检测到后端 v(.+?)，启用$/, 'Backend v$1 detected — enable'],
    [/^运行环境：检测到后端 v(.+?)（未启用）$/, 'Runtime: backend v$1 detected (not enabled)'],
    [/^已折叠 (\d+) 项 · (收起|显示)$/, (...m) => `Collapsed ${m[1]} items · ${m[2] === '收起' ? 'Collapse' : 'Show'}`],
];

/** 把词典里已经有的词条直接查出来（用于「未启用：名称列表」这种拼接）。 */
function lookupFixed(text) {
    const tr = getTranslate();
    if (!tr) return text;
    try { return tr(text) || text; } catch { return text; }
}

function patternTranslate(key) {
    let locale = '';
    try { locale = String(globalThis.SillyTavern?.getContext?.()?.getCurrentLocale?.() || '').toLowerCase(); } catch { /* ignore */ }
    if (!locale.startsWith('en')) return '';
    for (const [re, out] of PATTERN_RULES) {
        if (!re.test(key)) continue;
        if (typeof out === 'function') return out(...re.exec(key));
        return key.replace(re, out);
    }
    return '';
}

/** 对一段文本查一次 ST 的词典；保留原文前后空白。 */
export function translateText(raw) {
    const value = String(raw ?? '');
    if (!value.trim()) return value;
    let key = value.trim();
    if (!translateMap.has(key)) {
        const pattern = patternTranslate(key);
        if (pattern) translateMap.set(key, pattern);
    }
    if (!translateMap.has(key)) {
        // 多行 HTML 模板里的文本节点带换行/缩进；词典 key 是空白压成一个空格后的样子。
        const normalized = key.replace(/\s+/g, ' ');
        if (normalized !== key) {
            const patNorm = patternTranslate(normalized);
            if (patNorm) {
                translateMap.set(normalized, patNorm);
                return patNorm;
            }
            const trTry = getTranslate();
            if (trTry) {
                let outTry = normalized;
                try { outTry = trTry(normalized) || normalized; } catch { outTry = normalized; }
                if (outTry !== normalized) {
                    translateMap.set(normalized, outTry);
                    return outTry;
                }
            }
        }
    }
    if (translateMap.has(key)) {
        const cached = translateMap.get(key);
        if (cached === key) return value;
        const at = value.indexOf(key);
        return value.slice(0, at) + cached + value.slice(at + key.length);
    }
    const tr = getTranslate();
    if (!tr) return value;
    let out = key;
    try { out = tr(key) || key; } catch { out = key; }
    translateMap.set(key, out);
    if (out === key && key.includes(' · ')) {
        const pieces = key.split(' · ');
        const mapped = pieces.map((piece) => translateText(piece).trim());
        if (mapped.some((piece, i) => piece !== pieces[i].trim())) {
            const joined = mapped.join(' · ');
            translateMap.set(key, joined);
            return joined;
        }
    }
    if (out === key) return value;
    const at = value.indexOf(key);
    return value.slice(0, at) + out + value.slice(at + key.length);
}

function skipNode(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el?.closest?.(SKIP_TAGS));
}

function localizeNode(node) {
    if (!node || node.nodeType !== 3 || skipNode(node)) return;
    const next = translateText(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
}

function localizeAttr(el, name) {
    if (!el?.getAttribute || !ATTRS.includes(name)) return;
    const old = el.getAttribute(name);
    if (!old) return;
    const next = translateText(old);
    if (next !== old) el.setAttribute(name, next);
}

/** 把一个节点/子树里我们自己的文案翻掉。 */
export function translateDom(root) {
    if (!root) return;
    if (root.nodeType === 3) { localizeNode(root); return; }
    if (root.nodeType !== 1) return;

    if (root.matches?.(ATTR_SELECTOR)) {
        for (const name of ATTRS) localizeAttr(root, name);
    }
    for (const el of root.querySelectorAll?.(ATTR_SELECTOR) || []) {
        for (const name of ATTRS) localizeAttr(el, name);
    }

    if (typeof document === 'undefined' || !document.createTreeWalker) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) localizeNode(node);
}

/**
 * 面板外壳挂到 #extensions_settings 后调用（script.js 的初始化早期）。
 * 面板内容稍后由 requestIdleCallback 建出来，所以用一个只盯这个小容器的观察器把新文案翻掉。
 */
export function setupI18nDom() {
    if (observer || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    // 酒馆的原生 confirm / alert / prompt 用我们的词典翻一下（别的扩展的文案不在词典里，自然原样）。
    try {
        if (typeof window !== 'undefined' && !globalThis.__stmdI18nDialogs) {
            const nativeConfirm = window.confirm;
            const nativeAlert = window.alert;
            const nativePrompt = window.prompt;
            window.confirm = (message) => nativeConfirm.call(window, translateText(String(message)));
            window.alert = (message) => nativeAlert.call(window, translateText(String(message)));
            window.prompt = (message, value) => nativePrompt.call(window, translateText(String(message)), value);
            globalThis.__stmdI18nDialogs = true;
        }
    } catch { /* ignore */ }
    const attach = () => {
        const root = document.getElementById('misc_beautify_settings');
        if (!root) { setTimeout(attach, 200); return; }
        translateDom(root);
        observer = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type === 'characterData') localizeNode(m.target);
                else if (m.type === 'attributes') localizeAttr(m.target, m.attributeName);
                else {
                    for (const added of m.addedNodes) {
                        if (added.nodeType === 3) localizeNode(added);
                        else if (added.nodeType === 1) translateDom(added);
                    }
                }
            }
        });
        observer.observe(root, {
            subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ATTRS,
        });
        // 设置面板之外还有我们注入的 UI（人设分支条、世界书工具条）和 callGenericPopup 的弹窗。
        // 只翻带 stmd 前缀的元素 / 我们自己的弹窗，不扫聊天正文。
        if (!observer._stmdGlobalObserved && document.body) {
            observer._stmdGlobalObserved = true;
            const ownedObserver = new MutationObserver((mutations) => {
                for (const m of mutations) {
                    if (m.type === 'characterData') {
                        if (m.target.parentElement?.closest?.(OWNED_SELECTOR)) localizeNode(m.target);
                    } else if (m.type === 'attributes') {
                        const el = /** @type {HTMLElement} */ (m.target);
                        if (el.closest?.(OWNED_SELECTOR)) localizeAttr(el, m.attributeName);
                    } else {
                        for (const added of m.addedNodes) {
                            if (added.nodeType === 3) {
                                if (added.parentElement?.closest?.(OWNED_SELECTOR)) localizeNode(added);
                            } else if (added.nodeType === 1) {
                                const el = /** @type {HTMLElement} */ (added);
                                if (el.matches?.(OWNED_SELECTOR) || el.closest?.(OWNED_SELECTOR) || el.querySelector?.(OWNED_SELECTOR)) translateDom(el);
                            }
                        }
                    }
                }
            });
            ownedObserver.observe(document.body, {
                subtree: true, childList: true, characterData: true,
                attributes: true, attributeFilter: ATTRS,
            });
            observer._stmdOwnedObserver = ownedObserver;
        }
    };
    attach();
}

/** 测试用：清掉缓存/观察器。 */
export function resetI18nForTests() {
    try { observer?.disconnect(); } catch { /* ignore */ }
    try { observer?._stmdOwnedObserver?.disconnect(); } catch { /* ignore */ }
    observer = null;
    translateFn = null;
    translateMap = new Map();
}
