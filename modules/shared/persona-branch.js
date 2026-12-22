/**
 * 人设分支：纯逻辑部分（不碰 DOM / 不碰酒馆 API），方便在 node 单测。
 *
 * 数据模型（存在扩展自己的 settings 里，不动酒馆原生字段）：
 *   settings.avatars[头像文件名] = { parent: 父头像, index: 分支序号, root: 根头像 }
 *   - 没有记录的 = 根人设（自己就是一棵树的根）
 *   - root 冗余存一份：链断了（父被删）也还能找到同一家，不必递归
 *
 * 约定：
 *   - 「同位异构体 N」的 N 按「当前父人设下已有几个直接分支」+1 算
 *   - 同一棵树 = 根 + 所有后代的集合，切换分支就在这个集合里跳
 */

import { t as tr } from './messages.js';

export const BRANCH_TITLE = (n) => tr('sharedPersonaBranch.branchTitle', { n });

/** 头像 → 根头像；没记录就是自己；父链最长走 20 步，防环。 */
export function rootOf(records, avatar, depth = 0) {
    if (!avatar) return '';
    const rec = records?.[avatar];
    if (!rec) return avatar;
    if (rec.root) return rec.root;
    if (depth > 20) return avatar;
    return rootOf(records, rec.parent, depth + 1);
}

/** 父人设下已有的分支数 + 1（用来生成「同位异构体 N」）。 */
export function nextIndex(records, parentAvatar) {
    let count = 0;
    for (const rec of Object.values(records || {})) {
        if (rec && rec.parent === parentAvatar) count += 1;
    }
    return count + 1;
}

/**
 * 同一棵树里的下一个编号：取整棵树现有最大 index + 1。
 * 在分支上继续建分支时不要回到 1；不同角色树仍各自从 1 开始。
 */
export function nextTreeIndex(records, avatar) {
    const root = rootOf(records, avatar);
    let max = 0;
    for (const [key, rec] of Object.entries(records || {})) {
        if (!rec || rootOf(records, key) !== root) continue;
        max = Math.max(max, Number(rec.index) || 0);
    }
    return max + 1;
}

/** 某个头像下面的所有后代（不含自己），递归；防环。 */
export function descendantsOf(records, avatar) {
    const result = [];
    const seen = new Set([avatar]);
    const queue = [avatar];
    while (queue.length) {
        const parent = queue.shift();
        for (const [key, rec] of Object.entries(records || {})) {
            if (!rec || rec.parent !== parent || seen.has(key)) continue;
            seen.add(key);
            result.push(key);
            queue.push(key);
        }
    }
    return result;
}

/**
 * 移除某棵子树：删掉自己（如果自己是分支）和全部后代的分支记录。
 * 剩下的人设自动变回独立根；根角色调用时只删后代，根自己保留。
 */
export function withoutSubtree(records, avatar) {
    const next = { ...(records || {}) };
    delete next[avatar];
    for (const id of descendantsOf(records, avatar)) delete next[id];
    return next;
}

/**
 * 原生分页用的可见人设顺序：
 * - 分支卡一律移除，不参与分页；
 * - 默认排序保留原生顺序；
 * - 衍生优先把有分支的主干按 treeOrder 提到前面，其余保持原生顺序。
 */
export function sortPersonaIds(ids, records, mode, treeOrder) {
    const visible = (ids || []).filter((id) => !records?.[id]?.parent);
    if (mode !== 'derived') return visible;
    const roots = [];
    for (const key of Object.keys(records || {})) {
        const root = rootOf(records, key);
        if (root && !roots.includes(root)) roots.push(root);
    }
    const rootSet = new Set(roots);
    const orderedRoots = [];
    for (const root of treeOrder || []) {
        if (rootSet.has(root) && visible.includes(root) && !orderedRoots.includes(root)) {
            orderedRoots.push(root);
        }
    }
    for (const root of roots) {
        if (visible.includes(root) && !orderedRoots.includes(root)) orderedRoots.push(root);
    }
    const picked = new Set(orderedRoots);
    return [...orderedRoots, ...visible.filter((id) => !picked.has(id) && !rootSet.has(id))];
}

/**
 * 同一棵树里的所有人设（根排最前，其余按分支序号，再按名字排）。
 * @param {Record<string, {parent:string,index:number,root:string}>} records
 * @param {string[]} avatars 全部头像文件名
 * @param {string} current 当前头像（决定是哪棵树）
 */
export function siblingsOf(records, avatars, current) {
    const root = rootOf(records, current);
    if (!root) return [];
    const list = (avatars || []).filter((avatar) => rootOf(records, avatar) === root);
    const indexOf = (avatar) => records?.[avatar]?.index ?? 0;
    return list.sort((a, b) => {
        // 树形顺序：根 → 直接分支 → 孙辈，同层内按序号
        return depthOf(records, a) - depthOf(records, b)
            || indexOf(a) - indexOf(b)
            || String(a).localeCompare(String(b));
    });
}

/** 离根几层：0 = 根，1 = 直接分支，2 = 分支的分支（最长走 20 步防环）。 */
export function depthOf(records, avatar) {
    let depth = 0;
    let cursor = avatar;
    while (records?.[cursor]?.parent && depth < 20) {
        cursor = records[cursor].parent;
        depth += 1;
    }
    return depth;
}

/** 某个头像是否已经是分支（有父）。 */
export function isBranch(records, avatar) {
    return Boolean(records?.[avatar]?.parent);
}

/** 写一条分支记录（返回新对象，不改入参）。 */
export function withBranch(records, avatar, parentAvatar, index) {
    const next = { ...(records || {}) };
    next[avatar] = {
        parent: parentAvatar,
        index,
        root: rootOf(next, parentAvatar),
    };
    return next;
}

/** 人设被删除后清理孤儿记录：父已不在、或自己已不在 → 丢掉。 */
export function pruneRecords(records, existingAvatars) {
    const alive = new Set(existingAvatars || []);
    const next = {};
    for (const [avatar, rec] of Object.entries(records || {})) {
        if (!alive.has(avatar)) continue;
        if (rec?.parent && !alive.has(rec.parent)) continue;
        next[avatar] = rec;
    }
    return next;
}

/** 下拉里显示的文字：`姓名 · 备注`，没备注就只显示姓名。 */
export function branchLabel(name, title) {
    const n = String(name || '').trim();
    const t = String(title || '').trim();
    if (n && t) return `${n} · ${t}`;
    return n || t || tr('sharedPersonaBranch.unnamed');
}
