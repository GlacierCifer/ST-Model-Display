/**
 * 云酒馆验收/测速脚本的共用小工具（只在开发机跑，不进扩展 bundle）。
 * 凭据从环境变量或 D:/ZhuSun/资源/77.txt 现读，绝不打印/写日志。
 */
import { readFileSync } from 'node:fs';

export const DEFAULT_BASE_URL = 'https://zhusunnode.com';
export const DEFAULT_CREDS_FILE = 'D:/ZhuSun/资源/77.txt';

export function baseUrl() {
    return String(process.env.STMD_SMOKE_BASE_URL || process.env.STMD_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

export function readCredentials() {
    let user = process.env.STMD_SMOKE_USER || process.env.STMD_USER || '';
    let pass = process.env.STMD_SMOKE_PASS || process.env.STMD_PASS || '';
    if (!user || !pass) {
        const file = process.env.STMD_CREDS_FILE || DEFAULT_CREDS_FILE;
        let text;
        try {
            text = readFileSync(file, 'utf8');
        } catch (error) {
            throw new Error(`读不到云酒馆凭据：请设 STMD_SMOKE_USER / STMD_SMOKE_PASS，或用 STMD_CREDS_FILE 指向凭据文件（${error.message}）`);
        }
        const section = text.match(/## 1\.2\.1 服务器酒馆([\s\S]*?)\n## /)?.[1] || text;
        user = user || section.match(/账号：([^\s（(]+)/)?.[1] || '';
        pass = pass || section.match(/密码：([^\r\n]+)/)?.[1]?.trim() || '';
    }
    if (!user || !pass) throw new Error('凭据里找不到「账号 / 密码」；可以用 STMD_SMOKE_USER / STMD_SMOKE_PASS 覆盖');
    return { user, pass };
}

/** 与 test/ui 相同的取舍：优先显式路径，其次本机 chrome/edge，再退回 Playwright 自带。 */
export async function launchBrowser() {
    const { loadChromium } = await import(new URL('../test/playwright-loader.mjs', import.meta.url).href);
    const chromium = await loadChromium();
    const options = { headless: true, args: ['--no-proxy-server'] };
    const explicit = process.env.STMD_CHROME_PATH || (process.platform === 'win32' ? 'D:/chrome-win/chrome.exe' : '');
    if (explicit) options.executablePath = explicit;
    else if (process.platform === 'win32') options.channel = 'msedge';
    else if (process.env.STMD_BROWSER_CHANNEL) options.channel = process.env.STMD_BROWSER_CHANNEL;
    return chromium.launch(options);
}

/** 登录一次并返回 storageState（cookie + localStorage）；后面的 locale/测速 context 复用它。 */
export async function loginAndGetState(browser, creds) {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.setDefaultTimeout(180000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e.message || e)));
    try {
        await page.goto(`${baseUrl()}/login`, { waitUntil: 'domcontentloaded', timeout: 90000 });
        await page.fill('#userHandle', creds.user);
        await page.fill('#userPassword', creds.pass);
        await page.click('#loginButton');
        await page.waitForSelector('#persona-management-button', { timeout: 180000 });
        return await context.storageState();
    } finally {
        await context.close();
    }
}

/**
 * 每个 locale / 每次测速都开新 context：缓存、计时和 Boot 历史互不影响。
 * 不把用户凭据写进页面，只有一个登录 cookie。
 */
export async function newAppContext(browser, storageState, { language = 'en-us', clearBoot = false, viewport = { width: 1440, height: 1000 } } = {}) {
    const context = await browser.newContext({ storageState, viewport });
    await context.addInitScript(({ language: lang, clearBoot: clear }) => {
        try {
            localStorage.setItem('language', lang);
            localStorage.setItem('stmd.backend.mode', 'installed');
            if (clear) {
                localStorage.removeItem('stmd.boot.runs');
                localStorage.removeItem('stmd.boot.timeline');
            }
        } catch { /* 页面还没给出同源 localStorage 时忽略 */ }
    }, { language, clearBoot });
    return context;
}

/** 只读本地 manifest 版本：云上版本应该和我们要验的源码一致。 */
export function localVersion() {
    return JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8')).version;
}

/** 提取页面里看到的扩展资源请求（去掉域名，保留 path+query）。 */
export function extensionRequests(requests, base) {
    return [...new Set(requests.filter((u) => u.includes('/ST-Model-Display/')).map((u) => u.replace(base, '')))];
}
