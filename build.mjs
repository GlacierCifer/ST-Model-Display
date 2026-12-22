/**
 * 打包：入口 script.js + 首屏必需模块合成 bundle.js；「测试中」/开发工具按需拆成 chunks/。
 * 文案按 locale 合成 locales/<locale>.json，运行时只 fetch 当前语言的那一份。
 *
 * 为什么打包：每个模块都是一个独立请求。直连酒馆（没有反代 / 没有 HTTP/2）时同源只有
 * 6 个连接，34 个文件要排 5–6 轮；再叠加 script → modules → shared/scrollbar → 子模块
 * 四层依赖，手机弱网冷启动会多等好几秒。合成一个文件后只剩 bundle.js + style.css 两个请求。
 *
 * 用法：npm run build（需要 devDependencies 里的 esbuild；生成物要提交进仓库）
 * 约定：只打包扩展自己的模块；酒馆的 script.js / extensions.js / scripts/* 保持外部引用，
 *       并把它们的相对路径统一成「从扩展根目录出发」的写法（深度无关）。
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
// 扩展装在 <st>/public/scripts/extensions/third-party/<扩展名>/，往上 4 层就是 public/
const publicRoot = path.resolve(root, '..', '..', '..', '..');

/** 扩展目录内的相对引用继续参与打包；目录外的（酒馆本体）保持外部引用。 */
const outsidePlugin = {
    name: 'st-outside-imports',
    setup(context) {
        context.onResolve({ filter: /^\.\.\// }, (args) => {
            const absolute = path.resolve(args.resolveDir, args.path);
            // 扩展目录内、且文件存在 → 正常打包（Scrollbar → ThemeColor、beta/* 这类）
            if (absolute.startsWith(root + path.sep) && fs.existsSync(absolute)) return null;

            // 目录外：酒馆的 script.js / scripts/* 等。统一改写成「从扩展根目录往上数」的路径，
            // 这样打包后（bundle.js 在扩展根目录）仍然指向同一个文件。
            const depth = 4 + path.relative(root, path.dirname(args.importer)).split(path.sep).filter(Boolean).length;
            const ups = args.path.split('/').filter((segment) => segment === '..').length;
            const rest = args.path.replace(/^(?:\.\.\/)+/, '');
            const remaining = depth - ups;
            if (remaining < 0 || remaining > 3) {
                throw new Error(`无法归一化外部引用（${args.importer} → ${args.path}）`);
            }
            // public/ 下面知道的三段：scripts / extensions / third-party（剩下 4 段就是扩展目录自己）
            const above = ['scripts', 'extensions', 'third-party'].slice(0, remaining);
            const target = [...above, rest].filter(Boolean).join('/');
            return { path: `../../../../${target}`, external: true };
        });
    },
};

const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
// ST 的扩展加载器给 css / js 的 URL 不带版本参数；style.css 被浏览器缓存住后，
// 更新扩展会出现「新 bundle / 旧样式」的错位。把版本号放进 manifest 的资源地址里。
manifest.js = `${String(manifest.js).split('?')[0]}?v=${encodeURIComponent(manifest.version)}`;
manifest.css = `${String(manifest.css).split('?')[0]}?v=${encodeURIComponent(manifest.version)}`;
const manifestNext = `${JSON.stringify(manifest, null, 4)}\n`;
if (fs.readFileSync(manifestPath, 'utf8') !== manifestNext) fs.writeFileSync(manifestPath, manifestNext);

// 每种语言合并成一个运行时包；同时校验 zh 和所有目标语言的模块文件、key 集合完全一致。
const messagesRoot = path.join(root, 'modules', 'messages');
const localeDirs = fs.readdirSync(messagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
const zhNamespaceFiles = fs.readdirSync(path.join(messagesRoot, 'zh'))
    .filter((name) => name.endsWith('.json')).sort();
if (!localeDirs.includes('zh') || zhNamespaceFiles.length === 0) throw new Error('modules/messages/zh 文案缺失');
const localesDir = path.join(root, 'locales');
fs.mkdirSync(localesDir, { recursive: true });
const localeCodes = [];
for (const locale of localeDirs) {
    const dir = path.join(messagesRoot, locale);
    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
    if (JSON.stringify(files) !== JSON.stringify(zhNamespaceFiles)) {
        throw new Error(`modules/messages/${locale}/ 的模块文件和 zh 不一致：${files.join(', ')}`);
    }
    const merged = {};
    for (const file of files) {
        const body = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        for (const [key, text] of Object.entries(body)) {
            if (typeof text !== 'string') throw new Error(`${locale}/${file}: ${key} 不是字符串`);
            if (Object.prototype.hasOwnProperty.call(merged, key)) throw new Error(`${locale}: ${key} 重复`);
            merged[key] = text;
        }
    }
    const sorted = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(path.join(localesDir, `${locale}.json`), JSON.stringify(sorted) + '\n');
    localeCodes.push(locale);
    console.log(`locales/${locale}.json 已生成：${Object.keys(sorted).length} 条（${files.length} 个模块）`);
}
for (const file of fs.readdirSync(localesDir)) {
    if (file.endsWith('.json') && !localeCodes.includes(file.replace(/\.json$/, ''))) fs.unlinkSync(path.join(localesDir, file));
}

// 入口 + 动态 import 的按需块：esbuild 需要 splitting + outdir。
// chunk 必须放在扩展根目录（不能进子目录）：源码里酒馆外部模块的相对路径按扩展根目录归一化
// （../../../../script.js），放进 chunks/ 会多一层目录而 404。每次清掉旧哈希文件防止堆积。
for (const file of fs.readdirSync(root)) {
    if (/^stmd-.*\.js$/.test(file)) fs.unlinkSync(path.join(root, file));
}
await build({
    entryPoints: [path.join(root, 'script.js')],
    outdir: root,
    entryNames: 'bundle',
    chunkNames: 'stmd-[name]-[hash]',
    bundle: true,
    splitting: true,
    format: 'esm',
    target: ['es2020'],
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    charset: 'utf8',
    plugins: [outsidePlugin],
    // 版本号与扩展根目录在打包时定死：运行时不再为面板上的版本号多发一次 manifest.json 请求。
    banner: {
        js: [
            `globalThis.__STMD_VERSION__ ??= ${JSON.stringify(manifest.version)};`,
            // chunk 也在 chunks/ 下，banner 里的 import.meta.url 会指向 chunks/；
            // 入口 bundle 的根目录在下面 post-process 里无条件覆盖一次，chunk 用 ??= 不覆盖正确值。
            `globalThis.__STMD_EXT_ROOT__ ??= new URL('.', import.meta.url).href;`,
            `globalThis.__STMD_LOCALES__ ??= ${JSON.stringify(localeCodes)};`,
        ].join('\n'),
    },
});

const bundlePath = path.join(root, 'bundle.js');
// ESM 静态 import 先求值：共享 chunk 可能先把 __STMD_EXT_ROOT__ 设成 chunks/；
// 入口 body 第一句无条件重置成扩展根目录。动态 chunk 的 ??= 之后就不会再改它。
fs.writeFileSync(bundlePath, `globalThis.__STMD_EXT_ROOT__ = new URL('.', import.meta.url).href;\n` + fs.readFileSync(bundlePath, 'utf8'));
const bytes = fs.statSync(bundlePath).size;
console.log(`bundle.js 已生成：${(bytes / 1024).toFixed(1)} KB（v${manifest.version}）`);
for (const file of fs.readdirSync(root).filter((name) => /^stmd-.*\.js$/.test(name)).sort()) {
    const size = fs.statSync(path.join(root, file)).size;
    console.log(`${file} 已生成：${(size / 1024).toFixed(1)} KB（按需加载）`);
}
