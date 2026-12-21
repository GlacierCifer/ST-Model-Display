/**
 * 轻提示（toast）
 * - 优先用酒馆自带的 toastr（观感和酒馆一致、自己会淡出）
 * - 没有 toastr 时退回自绘的一个小浮层，同样自动淡出
 */
import { translateText } from './shared/i18n.js';

export function showToast(message, type = 'success') {
    const text = translateText(String(message || ''));
    if (!text) return;

    if (window.toastr && typeof window.toastr[type] === 'function') {
        window.toastr[type](text, '', {
            progressBar: false,
            closeButton: false,
            timeOut: 1800,
            extendedTimeOut: 1200,
            positionClass: 'toast-bottom-center',
        });
        return;
    }

    let host = document.getElementById('stmd-toast-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'stmd-toast-host';
        host.style.cssText = 'position:fixed;left:0;right:0;bottom:24px;display:flex;flex-direction:column;align-items:center;gap:6px;z-index:4000;pointer-events:none';
        document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = 'stmd-toast ' + (type === 'error' ? 'stmd-toast-error' : '');
    el.textContent = text;
    host.appendChild(el);
    // 进场
    requestAnimationFrame(() => el.classList.add('stmd-toast-in'));
    // 自动淡出并移除
    setTimeout(() => {
        el.classList.remove('stmd-toast-in');
        setTimeout(() => el.remove(), 260);
    }, 1600);
}
