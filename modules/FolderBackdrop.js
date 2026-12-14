/**
 * 自建文件夹（预设 / 世界书 / 正则）共用的底色层。
 *
 * 不用 DOM 包裹条目：那会破坏酒馆/拖拽按“列表直接子元素”读取顺序与保存。
 * 改成在列表容器里放一个绝对定位的背景块，覆盖该组连续成员的纵向范围；
 * 条目行本身仍按原样显示，只是盖在背景块上面。
 */

const BG_CLASS = 'stmd-folder-bg';
const HOST_CLASS = 'stmd-folder-bg-host';
/** list → { groups, observer }（面板从隐藏变显示时靠 ResizeObserver 补一次） */
const listStates = new WeakMap();

function renderBackdrops(list, groups) {
    list.querySelectorAll(`:scope > .${BG_CLASS}`).forEach((el) => el.remove());
    list.classList.remove(HOST_CLASS);
    if (!Array.isArray(groups) || !groups.length) return;

    // 背景块相对列表绝对定位；列表本身是 static 时才补 position: relative
    if (getComputedStyle(list).position === 'static') list.classList.add(HOST_CLASS);

    let added = 0;
    for (const { key, rows, head } of groups) {
        if (!rows?.length) continue;
        if (rows.some((row) => !row.isConnected)) continue;

        // 同一组的条目可能被拖散，按 DOM 相邻关系拆成连续的几段，每段一块背景
        const runs = [];
        let run = [];
        for (const row of rows) {
            if (run.length && run[run.length - 1].nextElementSibling !== row) {
                runs.push(run);
                run = [];
            }
            run.push(row);
        }
        if (run.length) runs.push(run);

        runs.forEach((runRows, index) => {
            const visible = runRows.filter((row) => row.getClientRects().length > 0);
            if (!visible.length) return;
            const first = visible[0];
            const last = visible[visible.length - 1];
            const attachHead = index === 0
                && head
                && head.isConnected
                && head.getClientRects().length > 0;
            // 贴着文件夹头往下延伸；没有头（同一组被拖散后的后续段）就在条目上方留一点边
            const top = attachHead ? head.offsetTop + head.offsetHeight : first.offsetTop - 4;
            const bottom = last.offsetTop + last.offsetHeight + 4;
            const bg = document.createElement('div');
            bg.className = attachHead ? `${BG_CLASS} ${BG_CLASS}-attached` : BG_CLASS;
            bg.dataset.stmdFolderBg = String(key);
            bg.setAttribute('aria-hidden', 'true');
            bg.style.top = `${top}px`;
            bg.style.height = `${Math.max(0, bottom - top)}px`;
            list.appendChild(bg);
            added += 1;
        });
    }

    if (!added) list.classList.remove(HOST_CLASS);
}

export function clearFolderBackdrops(list) {
    if (!list) return;
    const state = listStates.get(list);
    try { state?.observer?.disconnect(); } catch { /* ignore */ }
    listStates.delete(list);
    list.querySelectorAll(`:scope > .${BG_CLASS}`).forEach((el) => el.remove());
    list.classList.remove(HOST_CLASS);
}

/**
 * @param {Element} list 列表容器
 * @param {{ key: string, rows: HTMLElement[], head?: HTMLElement|null }[]} groups
 */
export function syncFolderBackdrops(list, groups) {
    if (!list) return;
    if (!Array.isArray(groups) || !groups.length) {
        clearFolderBackdrops(list);
        return;
    }
    let state = listStates.get(list);
    if (!state) {
        state = { groups, observer: null };
        listStates.set(list, state);
    }
    state.groups = groups;
    renderBackdrops(list, groups);

    // 面板打开动画/懒加载时列表可能暂时没有尺寸，行量不出位置。
    // 等列表真正显示（尺寸变化）时用同一批行再铺一次，避免背景缺席。
    if (!state.observer && typeof ResizeObserver === 'function') {
        state.observer = new ResizeObserver(() => {
            if (!list.isConnected) {
                clearFolderBackdrops(list);
                return;
            }
            if (state.groups) renderBackdrops(list, state.groups);
        });
        state.observer.observe(list);
    }
}
