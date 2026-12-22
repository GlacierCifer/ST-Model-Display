/**
 * 显示优化 · 世界书拖拽（纯前端）
 *
 * 酒馆原本用 jQuery UI sortable 拖条目：
 *   - 手柄只在「自定义排序」时存在；
 *   - 移动端要长按 750ms；
 *   - 拖动时 jQuery UI 让整片重型表单反复重排。
 *
 * 这里把 sortable 实例拆掉，换成 pointer 拖拽：手柄常显、按下即拖、
 * 只移动 ghost + 一条落点虚线；松手后把 DOM 行挪到落点，再调用酒馆
 * sortable 原来的 stop 回调（它持有当前书的数据对象），由酒馆自己写
 * displayIndex 并保存——不碰数据层，不会和原生编辑器打架。
 *
 * 限制（和方案一致）：只支持当前页内拖动；跨页仍然不支持。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { wiDrag: true };
const GRIP_CLASS = 'stmd-wi-grip';
const DRAG_CLASS = 'stmd-wi-drag';
const ROW_DRAGGING = 'stmd-wi-row-dragging';
const GAP_CLASS = 'stmd-wi-gap';
const GHOST_CLASS = 'stmd-wi-ghost';
const CUSTOM_SORT_VALUE = '13';
const SORT_SELECT_ID = 'world_info_sort_order';

function getSettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (root.display[key] === undefined) root.display[key] = value;
    }
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 拖拽设置保存失败', error);
    }
}

function toast(message) {
    try {
        if (globalThis.toastr?.info) globalThis.toastr.info(message);
        else debug('[显示优化]', message);
    } catch {
        // 没 toastr 就只记日志
    }
}

function getList() {
    return document.getElementById('world_popup_entries_list');
}

function getRows(list = getList()) {
    return list ? Array.from(list.querySelectorAll('.world_entry')) : [];
}

function getSortSelect() {
    return document.getElementById(SORT_SELECT_ID);
}

function selectedBookName() {
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('world_editor_select'));
    return String(select?.selectedOptions?.[0]?.textContent || '').trim();
}


export const WorldInfoDrag = {
    name: 'world_info_drag',

    _list: null,
    _wi: null,
    _observer: null,
    _refreshTimer: null,
    _stop: null,
    _drag: null,
    _suppressClickUntil: 0,

    init() {
        this.apply();
        globalThis.__stmdWorldInfoDrag = this;
    },

    isEnabled() {
        return Boolean(getSettings().wiDrag);
    },

    setEnabled(enabled) {
        const settings = getSettings();
        settings.wiDrag = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (!this.isEnabled()) {
            this.unmount();
            return;
        }
        this.mount();
    },

    mount() {
        const list = getList();
        const wi = document.getElementById('WorldInfo');
        if (!list || !wi) return;

        if (this._list === list && this._wi === wi) {
            this.refresh();
            return;
        }

        this.unmount({ keepNative: true });
        this._list = list;
        this._wi = wi;

        wi.classList.add(DRAG_CLASS);

        this._onPointerDown = this._onPointerDown.bind(this);
        this._onPointerMove = this._onPointerMove.bind(this);
        this._onPointerUp = this._onPointerUp.bind(this);
        this._onPointerCancel = this._onPointerCancel.bind(this);

        list.addEventListener('pointerdown', this._onPointerDown);

        if (typeof MutationObserver === 'function') {
            this._observer = new MutationObserver(() => {
                if (!this.isEnabled()) return;
                clearTimeout(this._refreshTimer);
                this._refreshTimer = setTimeout(() => this.refresh(), 80);
            });
            this._observer.observe(list, { childList: true });
        }

        this.refresh();
    },

    unmount({ keepNative = false } = {}) {
        this.cancelDrag();
        if (this._observer) {
            try { this._observer.disconnect(); } catch { /* ignore */ }
        }
        this._observer = null;
        clearTimeout(this._refreshTimer);
        this._refreshTimer = null;

        if (this._list) {
            try { this._list.removeEventListener('pointerdown', this._onPointerDown); } catch { /* ignore */ }
        }
        if (this._wi) this._wi.classList.remove(DRAG_CLASS);

        document.querySelectorAll(`.${GRIP_CLASS}`).forEach((grip) => grip.remove());
        this._list = null;
        this._wi = null;
        this._stop = null;

        // 拆掉了原生 sortable，关掉开关时触发一次重渲染，让酒馆自己重新装回去
        if (!keepNative) {
            const select = getSortSelect();
            if (select) {
                try {
                    if (globalThis.jQuery) globalThis.jQuery(select).trigger('change');
                    else select.dispatchEvent(new Event('change', { bubbles: true }));
                } catch { /* ignore */ }
            }
        }
    },

    refresh() {
        const list = this._list || getList();
        if (!list || !this.isEnabled()) return;
        if (this._drag) return;

        // 每次酒馆重渲染都会重新建一个 sortable；先把它的 stop 回调抓下来，
        // 再把 sortable 拆掉——stop 的回调闭包里有当前书的 data/name。
        const $ = globalThis.jQuery;
        if ($) {
            try {
                const instance = $(list).sortable('instance');
                if (instance?.options?.stop) this._stop = instance.options.stop;
                if (instance) $(list).sortable('destroy');
            } catch (error) {
                debug('[显示优化] 接管世界书拖拽失败', error);
            }
        }

        this._bookAtRefresh = selectedBookName();
        for (const row of getRows(list)) this.ensureGrip(row);
    },


    ensureGrip(row) {
        if (!(row instanceof HTMLElement)) return;
        if (row.querySelector(`:scope .${GRIP_CLASS}`)) return;

        const header = row.querySelector('.inline-drawer-header') || row;
        const grip = document.createElement('span');
        grip.className = GRIP_CLASS;
        grip.textContent = '⠿';
        grip.title = t('worldInfoDrag.dragToSort');
        grip.setAttribute('role', 'button');
        grip.setAttribute('aria-label', t('worldInfoDrag.dragToSort'));
        header.prepend(grip);
    },

    // ── pointer 拖拽 ───────────────────────────────────────

    _onPointerDown(event) {
        const grip = event.target.closest(`.${GRIP_CLASS}`);
        if (!grip) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (!this.isEnabled()) return;

        const list = getList();
        if (!list) return;

        event.preventDefault();
        event.stopPropagation();
        this._suppressClickUntil = Date.now() + 500;

        if (this._bookAtRefresh && this._bookAtRefresh !== selectedBookName()) {
            this.refresh();
            toast(t('worldInfoDrag.bookChanged'));
            return;
        }

        if (getSortSelect()?.value !== CUSTOM_SORT_VALUE) {
            // 不自动切：从优先级切到自定义会把「其他页」的 displayIndex 一起翻出来，
            // 列表会突然重排。让用户自己选「自定义」，再拖。
            toast(t('worldInfoDrag.needCustomSort'));
            return;
        }

        // 切排序后列表会重渲染；抓到最新一次 render 的 stop
        const $ = globalThis.jQuery;
        if ($) {
            const instance = $(list).sortable('instance');
            if (instance?.options?.stop) this._stop = instance.options.stop;
        }

        if (typeof this._stop !== 'function') {
            toast(t('worldInfoDrag.notReady'));
            return;
        }

        this.startDrag(grip, event);
    },

    startDrag(grip, event) {
        const row = grip.closest('.world_entry');
        const list = getList();
        if (!row || !list) return;

        const rect = row.getBoundingClientRect();
        const ghost = document.createElement('div');
        ghost.className = GHOST_CLASS;
        ghost.style.left = rect.left + 'px';
        ghost.style.top = rect.top + 'px';
        ghost.style.width = rect.width + 'px';
        ghost.innerHTML = `<span class="stmd-wi-ghost-grip">⠿</span>
            <span class="stmd-wi-ghost-title">${this.titleOf(row)}</span>`;

        const gap = document.createElement('div');
        gap.className = GAP_CLASS;
        gap.style.height = Math.max(30, rect.height - 4) + 'px';

        document.body.appendChild(ghost);
        row.after(gap);
        row.classList.add(ROW_DRAGGING);

        const others = getRows(list).filter((item) => item !== row);
        const rects = others.map((item) => {
            const r = item.getBoundingClientRect();
            return { el: item, top: r.top, height: r.height };
        });

        this._drag = {
            list,
            row,
            grip,
            ghost,
            gap,
            startY: event.clientY,
            scrollTop0: list.scrollTop,
            rects,
            pointerId: event.pointerId,
            raf: 0,
            lastY: event.clientY,
        };

        try { grip.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        document.addEventListener('pointermove', this._onPointerMove, true);
        document.addEventListener('pointerup', this._onPointerUp, true);
        document.addEventListener('pointercancel', this._onPointerCancel, true);
        this.autoScroll();
    },

    titleOf(row) {
        const value = row.querySelector('textarea[name="comment"]')?.value
            || row.querySelector('input[name="comment"]')?.value
            || row.getAttribute('uid')
            || t('worldInfoDrag.fallbackTitle');
        const text = String(value).trim();
        return text.length > 80 ? text.slice(0, 80) + '…' : text;
    },

    _onPointerMove(event) {
        const drag = this._drag;
        if (!drag) return;
        event.preventDefault();
        drag.lastY = event.clientY;
        drag.ghost.style.transform = `translateY(${event.clientY - drag.startY}px)`;
        this.placeGap(event.clientY);
    },

    placeGap(clientY) {
        const drag = this._drag;
        if (!drag) return;
        const shift = drag.scrollTop0 - drag.list.scrollTop;
        let target = null;
        let before = false;
        let distance = Infinity;

        for (const item of drag.rects) {
            const mid = item.top + item.height / 2 + shift;
            const d = Math.abs(clientY - mid);
            if (d < distance) {
                distance = d;
                target = item;
                before = clientY < mid;
            }
        }
        if (!target) return;

        const key = (before ? 'b:' : 'a:') + (target.el.getAttribute('uid') || '');
        if (drag.gap.dataset.anchor === key) return;

        if (before) target.el.before(drag.gap);
        else target.el.after(drag.gap);
        drag.gap.dataset.anchor = key;
    },

    autoScroll() {
        const drag = this._drag;
        if (!drag) return;
        const box = drag.list.getBoundingClientRect();
        const edge = 56;
        let speed = 0;
        if (drag.lastY < box.top + edge) speed = -Math.ceil((box.top + edge - drag.lastY) / 5);
        else if (drag.lastY > box.bottom - edge) speed = Math.ceil((drag.lastY - (box.bottom - edge)) / 5);
        if (speed) {
            drag.list.scrollTop += speed;
            this.placeGap(drag.lastY);
        }
        drag.raf = requestAnimationFrame(() => this.autoScroll());
    },

    _onPointerUp() {
        this.finishDrag(true);
    },

    _onPointerCancel() {
        this.finishDrag(false);
    },

    finishDrag(commit) {
        const drag = this._drag;
        if (!drag) return;
        this._drag = null;

        cancelAnimationFrame(drag.raf);
        document.removeEventListener('pointermove', this._onPointerMove, true);
        document.removeEventListener('pointerup', this._onPointerUp, true);
        document.removeEventListener('pointercancel', this._onPointerCancel, true);
        try { drag.grip.releasePointerCapture(drag.pointerId); } catch { /* ignore */ }
        drag.ghost?.remove();
        drag.row.classList.remove(ROW_DRAGGING);

        if (!commit || !drag.gap?.parentElement) {
            drag.gap?.remove();
            return;
        }

        // FLIP：先记旧位置，挪完再动画回 0
        const before = new Map();
        for (const row of getRows(drag.list)) before.set(row, row.getBoundingClientRect().top);

        drag.gap.replaceWith(drag.row);
        drag.gap = null;

        for (const row of getRows(drag.list)) {
            const oldTop = before.get(row);
            if (oldTop === undefined) continue;
            const dy = oldTop - row.getBoundingClientRect().top;
            if (Math.abs(dy) < 1.5) continue;
            row.style.transition = 'none';
            row.style.transform = `translateY(${dy}px)`;
            requestAnimationFrame(() => {
                row.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
                row.style.transform = '';
                setTimeout(() => { row.style.transition = ''; row.style.transform = ''; }, 240);
            });
        }

        this._suppressClickUntil = Date.now() + 400;
        const stop = this._stop;
        Promise.resolve()
            .then(() => (typeof stop === 'function' ? stop(null, null) : null))
            .catch((error) => debug('[显示优化] 保存拖拽顺序失败', error));
        toast(t('worldInfoDrag.orderUpdated'));
    },

    cancelDrag() {
        if (this._drag) this.finishDrag(false);
    },
};


