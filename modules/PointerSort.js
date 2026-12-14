/**
 * 共享指针拖拽内核（PointerSort）
 *
 * 只做“按住手柄/条目 → 移动 → 落点排序”的机械部分：
 *   - 指针捕获、阈值、幽灵、落点虚线、自动滚动、FLIP、拖完抑制一次 click；
 *   - 不碰业务数据；松手后调用 onDrop(item)，由各列表适配器自己保存顺序。
 *
 * 用法：
 *   const sort = createPointerSort({
 *     container, itemSelector, handleSelector,
 *     onDrop: (item) => saveOrder(),
 *   });
 *   sort.destroy();
 *
 * 列表重渲染后，如果 container 不变，DOM 变了也不用重绑（事件委托）；
 * 如果 container 被替换，需要 destroy 后重新 create。
 */

const DRAGGING = 'stmd-ps-dragging';
const GHOST = 'stmd-ps-ghost';
const GAP = 'stmd-ps-gap';
const HANDLE = 'stmd-ps-handle';

function findScrollParent(element) {
    let node = element?.parentElement;
    while (node && node !== document.body && node !== document.documentElement) {
        const style = getComputedStyle(node);
        const canScroll = /(auto|scroll|overlay)/.test(style.overflowY);
        if (canScroll && node.scrollHeight > node.clientHeight + 2) return node;
        node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
}

function isInteractive(target) {
    return Boolean(target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], .menu_button, .prompt-manager-inspect-action, .prompt-manager-edit-action, .prompt-manager-toggle-action, .prompt-manager-detach-action'));
}

/**
 * @param {{container?: Element, itemSelector?: string, handleSelector?: string|null,
 *          onDrop?: ((item: Element) => any)|null, canStart?: ((item: Element, event: any) => boolean)|null,
 *          threshold?: number, ghostClass?: string, gapClass?: string,
 *          scrollElement?: Element|null, ghostHtml?: ((item: Element) => string)|null}} options
 */
export function createPointerSort({
    container,
    itemSelector,
    handleSelector = null,
    onDrop = null,
    canStart = null,
    threshold = 4,
    ghostClass = GHOST,
    gapClass = GAP,
    scrollElement = null,
    ghostHtml = null,
} = {}) {
    if (!(container instanceof HTMLElement) || !itemSelector) {
        return { destroy() {}, cancel() {}, get dragging() { return false; } };
    }

    const state = {
        pending: null,
        drag: null,
        raf: 0,
        suppressClickUntil: 0,
        destroyed: false,
    };

    const doc = container.ownerDocument || document;
    const win = doc.defaultView || window;

    function items() {
        return [...container.querySelectorAll(itemSelector)].filter((item) => item.parentElement === container);
    }

    function onPointerDown(event) {
        if (state.destroyed || state.drag) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (event.defaultPrevented) return;

        const handle = handleSelector ? event.target.closest(handleSelector) : null;
        if (handleSelector && !handle) return;
        if (!handleSelector && isInteractive(event.target)) return;

        const item = (handle || event.target).closest(itemSelector);
        if (!item || item.parentElement !== container) return;
        if (canStart && !canStart(item, event)) return;

        // 手柄才阻止默认行为；条目本身保留文字选择/按钮点击
        if (handle) event.preventDefault();
        event.stopPropagation();

        state.pending = {
            item,
            handle: handle || item,
            startX: event.clientX,
            startY: event.clientY,
            pointerId: event.pointerId,
        };
        try { (handle || item).setPointerCapture?.(event.pointerId); } catch { /* ignore */ }
        doc.addEventListener('pointermove', onPointerMove, true);
        doc.addEventListener('pointerup', onPointerUp, true);
        doc.addEventListener('pointercancel', onPointerCancel, true);
        doc.addEventListener('keydown', onKeyDown, true);
    }

    function onPointerMove(event) {
        if (state.pending && !state.drag) {
            const dx = Math.abs(event.clientX - state.pending.startX);
            const dy = Math.abs(event.clientY - state.pending.startY);
            if (dx < threshold && dy < threshold) return;
            beginDrag(event);
        }
        if (!state.drag) return;
        event.preventDefault();
        state.drag.lastY = event.clientY;
        state.drag.lastX = event.clientX;
        const dx = event.clientX - state.drag.startX;
        const dy = event.clientY - state.drag.startY;
        state.drag.ghost.style.transform = `translate(${dx}px, ${dy}px)`;
        placeGap(event.clientY);
    }

    function beginDrag(event) {
        const pending = state.pending;
        if (!pending) return;
        const item = pending.item;
        const rect = item.getBoundingClientRect();
        const ghost = doc.createElement('div');
        ghost.className = `${ghostClass} ${GHOST}`;
        ghost.style.left = `${rect.left}px`;
        ghost.style.top = `${rect.top}px`;
        ghost.style.width = `${rect.width}px`;
        ghost.style.height = `${rect.height}px`;
        ghost.innerHTML = ghostHtml ? ghostHtml(item) : item.innerHTML;
        ghost.querySelectorAll?.('[id]').forEach((el) => el.removeAttribute('id'));
        doc.body.append(ghost);

        const gap = doc.createElement(item.tagName === 'LI' ? 'li' : 'div');
        gap.className = `${gapClass} ${GAP}`;
        gap.style.height = `${Math.max(24, rect.height - 2)}px`;
        item.after(gap);
        item.style.display = 'none';

        const handle = pending.handle;
        handle.classList?.add(HANDLE);
        const oldTouchAction = handle.style.touchAction;
        handle.style.touchAction = 'none';

        state.pending = null;
        state.drag = {
            item,
            handle,
            ghost,
            gap,
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            pointerId: pending.pointerId,
            scroll: scrollElement || findScrollParent(container),
            scrollTop0: (scrollElement || findScrollParent(container))?.scrollTop || 0,
            rects: [],
            oldTouchAction,
        };
        state.drag.rects = items()
            .filter((row) => row !== item)
            .map((row) => {
                const r = row.getBoundingClientRect();
                return { el: row, top: r.top, height: r.height };
            });
        autoScroll();
    }

    function placeGap(clientY) {
        const drag = state.drag;
        if (!drag) return;
        const scroll = drag.scroll;
        const shift = (drag.scrollTop0 - (scroll?.scrollTop || 0));
        let target = null;
        let before = false;
        let distance = Infinity;
        for (const row of drag.rects) {
            const mid = row.top + row.height / 2 + shift;
            const d = Math.abs(clientY - mid);
            if (d < distance) {
                distance = d;
                target = row;
                before = clientY < mid;
            }
        }
        if (!target) return;
        const key = `${before ? 'b' : 'a'}:${target.el.dataset.pmIdentifier || target.el.id || target.el.getAttribute('uid') || ''}`;
        if (drag.gap.dataset.anchor === key) return;
        if (before) target.el.before(drag.gap);
        else target.el.after(drag.gap);
        drag.gap.dataset.anchor = key;
    }

    function autoScroll() {
        const drag = state.drag;
        if (!drag) return;
        const scroll = drag.scroll;
        if (scroll) {
            const box = scroll.getBoundingClientRect();
            const edge = 48;
            let speed = 0;
            if (drag.lastY < box.top + edge) speed = -Math.ceil((box.top + edge - drag.lastY) / 5);
            else if (drag.lastY > box.bottom - edge) speed = Math.ceil((drag.lastY - (box.bottom - edge)) / 5);
            if (speed) {
                scroll.scrollTop += speed;
                placeGap(drag.lastY);
            }
        }
        state.raf = win.requestAnimationFrame(autoScroll);
    }

    function onPointerUp() {
        finish(true);
    }

    function onPointerCancel() {
        finish(false);
    }

    function onKeyDown(event) {
        if (event.key === 'Escape') finish(false);
    }

    function finish(commit) {
        if (state.pending && !state.drag) {
            state.pending = null;
            removeListeners();
            return;
        }
        const drag = state.drag;
        if (!drag) return;
        state.drag = null;
        cancelAnimationFrame(state.raf);
        removeListeners();
        try { drag.handle.releasePointerCapture?.(drag.pointerId); } catch { /* ignore */ }
        drag.handle.classList?.remove(HANDLE);
        drag.handle.style.touchAction = drag.oldTouchAction || '';
        drag.ghost.remove();
        drag.item.style.display = '';

        if (!commit || !drag.gap?.parentElement) {
            drag.gap?.remove();
            return;
        }

        const before = new Map();
        for (const row of items()) before.set(row, row.getBoundingClientRect().top);
        drag.gap.replaceWith(drag.item);

        for (const row of items()) {
            const oldTop = before.get(row);
            if (oldTop === undefined) continue;
            const dy = oldTop - row.getBoundingClientRect().top;
            if (Math.abs(dy) < 1.5) continue;
            row.style.transition = 'none';
            row.style.transform = `translateY(${dy}px)`;
            win.requestAnimationFrame(() => {
                row.style.transition = 'transform .2s cubic-bezier(.2,.8,.2,1)';
                row.style.transform = '';
                win.setTimeout(() => { row.style.transition = ''; row.style.transform = ''; }, 240);
            });
        }

        state.suppressClickUntil = Date.now() + 400;
        try {
            Promise.resolve(onDrop?.(drag.item)).catch(() => {});
        } catch { /* ignore */ }
    }

    function onCaptureClick(event) {
        if (Date.now() >= state.suppressClickUntil) return;
        event.preventDefault();
        event.stopPropagation();
    }

    function removeListeners() {
        doc.removeEventListener('pointermove', onPointerMove, true);
        doc.removeEventListener('pointerup', onPointerUp, true);
        doc.removeEventListener('pointercancel', onPointerCancel, true);
        doc.removeEventListener('keydown', onKeyDown, true);
    }

    function cancel() {
        if (state.pending) {
            state.pending = null;
            removeListeners();
        }
        if (state.drag) finish(false);
    }

    function destroy() {
        cancel();
        state.destroyed = true;
        container.removeEventListener('pointerdown', onPointerDown);
        doc.removeEventListener('click', onCaptureClick, true);
    }

    container.addEventListener('pointerdown', onPointerDown);
    doc.addEventListener('click', onCaptureClick, true);

    return {
        destroy,
        cancel,
        get dragging() { return Boolean(state.drag); },
    };
}
