/** 手动浏览器回归入口：node test/regression/run.mjs（npm run test:regression） */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(HERE).filter((f) => f.endsWith('.mjs') && f !== 'run.mjs').sort();
let failed = 0;
for (const file of files) {
    console.log(`\n── ${file} ──`);
    const r = spawnSync(process.execPath, [path.join(HERE, file)], { stdio: 'inherit', env: process.env });
    if (r.status !== 0) failed += 1;
}
if (failed) {
    console.error(`\n浏览器回归失败：${failed} 个文件`);
    process.exit(1);
}
console.log('\n浏览器回归全部通过（需要本地酒馆沙箱）。');
