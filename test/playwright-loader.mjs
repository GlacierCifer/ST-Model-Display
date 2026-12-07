// Playwright 加载器：给 DOM 夹具共用。
// 顺序：STMD_PLAYWRIGHT → 当前环境能解析的 playwright → 本机工具目录（存在才试）。
// 全都失败时把「试过什么」打出来，换机器也不会只丢一个看不懂的模块错误。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function loadChromium() {
    const tried = [];
    const specs = [];
    if (process.env.STMD_PLAYWRIGHT) specs.push(process.env.STMD_PLAYWRIGHT);
    specs.push('playwright');
    for (const abs of [
        'D:/AI/Work/ssh/node_modules/playwright/index.js',
        '../ssh/node_modules/playwright/index.js',
    ]) {
        if (fs.existsSync(abs)) specs.push(abs);
    }

    for (const raw of specs) {
        // Windows 绝对路径要转成 file:// URL，ESM 的动态 import 才认
        const spec = (path.isAbsolute(raw) || /^[a-zA-Z]:[\\/]/.test(raw))
            ? pathToFileURL(raw).href
            : raw;
        try {
            const mod = await import(spec);
            const chromium = (mod.default ?? mod).chromium;
            if (chromium) return chromium;
            tried.push(spec + ' → 模块里没有 chromium');
        } catch (error) {
            tried.push(spec + ' → ' + String(error?.message || error).split('\n')[0]);
        }
    }

    console.error('找不到 playwright，试过：');
    for (const line of tried) console.error('  - ' + line);
    console.error('可以 npm i -D playwright，或把环境变量 STMD_PLAYWRIGHT 指向它的入口文件。');
    process.exit(3);
}
