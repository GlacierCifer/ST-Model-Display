/**
 * 删除角色时「关联世界书」的小工具（纯函数，可单测）。
 *
 * 「关联」只认角色卡自己的主世界书字段：character.data.extensions.world
 * （角色编辑里那个「世界书」下拉写进去的名字）。不碰世界书内容，也不碰
 * world_info.charLore 的「额外世界书」。
 */

/** 角色卡主世界书名；没关联返回 ''。 */
export function worldBookOf(character) {
    const value = character?.data?.extensions?.world;
    return typeof value === 'string' ? value : '';
}

/**
 * 也关联同一本世界书的其它角色卡。
 * @param {Array} characters 酒馆当前角色列表
 * @param {string} worldName 世界书名
 * @param {string|string[]} [excludeAvatars] 要排除的 avatar（正在删 / 本批已删的）
 * @returns {Array<{name: string, avatar: string}>}
 */
export function otherCardsLinkedToWorld(characters, worldName, excludeAvatars = []) {
    if (!worldName || !Array.isArray(characters)) return [];
    const excluded = new Set(Array.isArray(excludeAvatars) ? excludeAvatars : [excludeAvatars]);
    const out = [];
    for (const character of characters) {
        if (!character || excluded.has(character.avatar)) continue;
        if (worldBookOf(character) !== worldName) continue;
        const name = String(character.name || character.avatar || '').trim();
        if (name) out.push({ name, avatar: String(character.avatar || '') });
    }
    return out;
}
