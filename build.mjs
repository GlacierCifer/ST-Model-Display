/**
 * 打包：把入口 script.js 与它 import 的 32 个模块合成一个 bundle.js。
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

await build({
    entryPoints: [path.join(root, 'script.js')],
    outfile: path.join(root, 'bundle.js'),
    bundle: true,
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
            `globalThis.__STMD_VERSION__ = ${JSON.stringify(manifest.version)};`,
            `globalThis.__STMD_EXT_ROOT__ = new URL('.', import.meta.url).href;`,
        ].join('\n'),
    },
});

const bytes = fs.statSync(path.join(root, 'bundle.js')).size;
console.log(`bundle.js 已生成：${(bytes / 1024).toFixed(1)} KB（v${manifest.version}）`);

// 开发工具（黑框 + 实时后端）单独成一个 chunk：只有勾选「启用开发工具」时才动态 import。
await build({
    entryPoints: [path.join(root, 'modules', 'beta', 'Devtools.js')],
    outfile: path.join(root, 'devtools.js'),
    bundle: true,
    format: 'esm',
    target: ['es2020'],
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    charset: 'utf8',
});
const devBytes = fs.statSync(path.join(root, 'devtools.js')).size;
console.log(`devtools.js 已生成：${(devBytes / 1024).toFixed(1)} KB（懒加载）`);
