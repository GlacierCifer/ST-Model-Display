/**
 * 人设分支（同位异构体）。
 *
 * 解决什么：酒馆的人设是一张张平铺的卡片，同一个角色的多个版本（不同世界线/不同称呼）
 * 混在一堆人设里，靠名字区分。这个模块给它们加一层「关系」：
 *   - 建立分支：复制当前人设（头像另存一份），备注写成「同位异构体 N」
 *   - 成为分支：把当前人设挂到另一个人设下面
 *   - 切换分支：在人设面板那个「世界书」下拉里多出一组「切换分支」，点一下直接切
 *
 * 全部纯前端：
 *   - 复制头像走酒馆自己的 POST /api/avatars/upload（带 overwrite_name 指定新文件名）
 *   - 人设数据就是 power_user.personas / persona_descriptions，改完 saveSettingsDebounced()
 *   - 切换 = 点酒馆自己的那张人设卡（走它原生的切换逻辑，锁人设/聊天记录都跟着走）
 *
 * 分支关系存在扩展自己的 settings（stmd_persona_branch），不动酒馆原生字段，
 * 酒馆升级也不会把这些关系冲掉。
 */
import { extension_settings } from '../../../../extensions.js';
import { debug } from './util.js';
import {
    BRANCH_TITLE,
    rootOf,
    nextIndex,
    siblingsOf,
    withBranch,
    pruneRecords,
    branchLabel,
} from './shared/persona-branch.js';

const SETTINGS_KEY = 'stmd_persona_branch';
const MARK = 'data-stmd-branch';

function toast(kind, text) {
    try {
        const fn = window.toastr?.[kind];
        if (typeof fn === 'function') fn(text);
    } catch { /* 没有 toastr 就静默 */ }
}

export const PersonaBranchModule = {
    name: 'stmd_persona_branch',
    _observer: null,
    _timer: 0,
    _lorebookBefore: null,   // 注入选项前记下当前人设真正的世界书，切分支后要还原

    defaultSettings() {
        return { enabled: true, avatars: {} };
    },

    settings() {
        if (!extension_settings[SETTINGS_KEY]) extension_settings[SETTINGS_KEY] = this.defaultSettings();
        const s = extension_settings[SETTINGS_KEY];
        if (typeof s.avatars !== 'object' || !s.avatars) s.avatars = {};
        if (s.enabled === undefined) s.enabled = true;
        return s;
    },

    ctx() {
        return window.SillyTavern?.getContext?.() ?? null;
    },

    personas() {
        return this.ctx()?.powerUserSettings?.personas ?? {};
    },

    descriptions() {
        return this.ctx()?.powerUserSettings?.persona_descriptions ?? {};
    },

    currentAvatar() {
        const ctx = this.ctx();
        const pu = ctx?.powerUserSettings || {};
        // ① 常规来源
        if (pu.user_avatar) return String(pu.user_avatar);
        // ② 面板里被选中的那张卡（手机端点进人设面板时最可靠）
        const card = document.querySelector('#user_avatar_block .avatar-container.selected');
        if (card?.getAttribute('data-avatar-id')) return String(card.getAttribute('data-avatar-id'));
        // ③ 聊天上锁的临时人设
        const chatPersona = String(ctx?.chatMetadata?.persona || '');
        if (chatPersona) return chatPersona;
        // ④ 面板上显示的名字 → 反查头像
        const shown = String(
            document.querySelector('.persona_management_current_persona .persona_name')?.textContent
            || document.querySelector('#persona_name')?.textContent
            || '',
        ).trim();
        if (shown) {
            for (const [avatar, name] of Object.entries(this.personas())) {
                if (String(name).trim() === shown) return avatar;
            }
        }
        return '';
    },

    save() {
        try { this.ctx()?.saveSettingsDebounced?.(); } catch { /* ignore */ }
    },

    // ── 数据整理 ────────────────────────────────────────────
    /** 按磁盘上真实存在的人设清理孤儿记录（人设被原生删掉后留下的）。 */
    syncRecords() {
        const s = this.settings();
        const alive = Object.keys(this.personas());
        const pruned = pruneRecords(s.avatars, alive);
        if (Object.keys(pruned).length !== Object.keys(s.avatars).length) {
            s.avatars = pruned;
            this.save();
        }
        return s.avatars;
    },

    /** 同一棵树里的所有人设（含自己）。 */
    group(avatar = this.currentAvatar()) {
        return siblingsOf(this.syncRecords(), Object.keys(this.personas()), avatar);
    },

    // ── 动作 1：建立分支 ────────────────────────────────────
    /**
     * 复制当前人设的头像文件。用酒馆自己的上传接口，`overwrite_name` 指定新文件名，
     * 这样文件名风格和酒馆自己生成的一致（时间戳-.png）。
     */
    async copyAvatar(avatar) {
        const ctx = this.ctx();
        const headers = ctx?.getRequestHeaders?.() ?? {};
        const res = await fetch(`/User Avatars/${encodeURIComponent(avatar)}`, { headers });
        if (!res.ok) throw new Error(`读取原头像失败（HTTP ${res.status}）`);
        const blob = await res.blob();
        const ext = (String(avatar).match(/\.([a-z0-9]+)$/i) || [, 'png'])[1].toLowerCase();
        const name = `${Date.now()}.${ext}`;
        const form = new FormData();
        form.append('avatar', new File([blob], name, { type: blob.type || 'image/png' }));
        form.append('overwrite_name', name);
        // 注意：不要手动设 content-type，multipart 的 boundary 交给浏览器
        const up = await fetch('/api/avatars/upload', { method: 'POST', headers, body: form });
        if (!up.ok) throw new Error(`上传新头像失败（HTTP ${up.status}）`);
        const data = await up.json().catch(() => ({}));
        return String(data?.path || name);
    },

    async createBranch() {
        const avatar = this.currentAvatar();
        if (!avatar) return toast('warning', '先选一个当前人设再建立分支');
        try {
            const s = this.settings();
            const parent = this.personas()[avatar] ?? '';
            const desc = this.descriptions()[avatar] ?? {};
            const index = nextIndex(s.avatars, avatar);

            // 先问头像：沿用原图（复制一份）还是自己传一张
            const picked = await this.pickAvatarMode();
            if (!picked) return '';
            const newAvatar = picked.file ? await this.uploadAvatar(picked.file) : await this.copyAvatar(avatar);
            if (this.personas()[newAvatar]) throw new Error('新头像名已存在');

            // 和酒馆 initPersona 写的是同一处：姓名照抄、描述/位置/世界书全继承、只改备注
            const pu = this.ctx().powerUserSettings;
            pu.personas[newAvatar] = parent;
            pu.persona_descriptions[newAvatar] = { ...desc, title: BRANCH_TITLE(index) };
            s.avatars = withBranch(s.avatars, newAvatar, avatar, index);
            this.save();

            // 让酒馆的人设列表自己刷新（不同版本监听的事件名不完全一样，两个都发一次，发错了也没副作用）
            try {
                const es = this.ctx()?.eventSource;
                const payload = { avatarId: newAvatar, name: parent, title: BRANCH_TITLE(index) };
                es?.emit?.('persona_created', payload);
                es?.emit?.('persona_updated', payload);
            } catch { /* ignore */ }

            toast('success', `已建立分支：${branchLabel(parent, BRANCH_TITLE(index))}`);
            this.scheduleInject();
            return newAvatar;
        } catch (error) {
            debug('[人设分支] 建立分支失败:', error);
            toast('error', `建立分支失败：${error?.message || error}`);
            return '';
        }
    },

    /** 上传一张自定义头像，返回落盘后的文件名。 */
    async uploadAvatar(file) {
        const ctx = this.ctx();
        const headers = ctx?.getRequestHeaders?.() ?? {};
        const ext = (String(file?.name || '').match(/\.([a-z0-9]+)$/i) || [, 'png'])[1].toLowerCase();
        const safeExt = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) ? ext : 'png';
        const name = `${Date.now()}.${safeExt}`;
        const form = new FormData();
        form.append('avatar', new File([file], name, { type: file.type || 'image/png' }));
        form.append('overwrite_name', name);
        const up = await fetch('/api/avatars/upload', { method: 'POST', headers, body: form });
        if (!up.ok) throw new Error(`上传头像失败（HTTP ${up.status}）`);
        const data = await up.json().catch(() => ({}));
        return String(data?.path || name);
    },

    /**
     * 建分支前选头像：沿用 / 上传。
     * @returns {Promise<{file?: File}|null>} null = 用户取消
     */
    pickAvatarMode() {
        return new Promise((resolve) => {
            const mask = document.createElement('div');
            mask.className = 'stmd-picker-mask';
            const box = document.createElement('div');
            box.className = 'stmd-picker';
            box.innerHTML = '<div class="stmd-picker-title">新分支用什么头像？</div>';
            const bar = document.createElement('div');
            bar.className = 'stmd-picker-bar';
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/png,image/jpeg,image/webp,image/gif';
            input.style.display = 'none';

            const make = (text, handler) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'menu_button';
                button.textContent = text;
                button.addEventListener('click', handler);
                return button;
            };

            const close = (value) => { mask.remove(); resolve(value); };
            bar.append(
                make('沿用原头像', () => close({})),
                make('上传新头像', () => input.click()),
                make('取消', () => close(null)),
            );
            input.addEventListener('change', () => {
                const file = input.files?.[0] || null;
                if (file) close({ file });
            });
            box.append(bar, input);
            mask.appendChild(box);
            mask.addEventListener('click', (event) => { if (event.target === mask) close(null); });
            document.body.appendChild(mask);
        });
    },

    // ── 动作 2：成为分支 ────────────────────────────────────
    /** 候选父人设：排除自己、排除自己的后代（否则成环）。 */
    candidates() {
        const avatar = this.currentAvatar();
        const records = this.syncRecords();
        const personas = this.personas();
        const isDescendantOfMe = (candidate) => {
            let cursor = candidate;
            for (let i = 0; i < 20 && cursor; i += 1) {
                const rec = records[cursor];
                if (!rec) return false;
                if (rec.parent === avatar) return true;
                cursor = rec.parent;
            }
            return false;
        };
        return Object.keys(personas)
            .filter((item) => item !== avatar && !isDescendantOfMe(item))
            .map((item) => ({ avatar: item, name: personas[item], title: this.descriptions()[item]?.title || '' }));
    },

    /** 简易选择框（酒馆的弹窗 API 没暴露在 context 里，自己画一个，够用且手机能点）。 */
    pickParent(list) {
        return new Promise((resolve) => {
            const mask = document.createElement('div');
            mask.className = 'stmd-picker-mask';
            const box = document.createElement('div');
            box.className = 'stmd-picker';
            box.innerHTML = '<div class="stmd-picker-title">把这个人设挂到谁下面？</div>';
            const select = document.createElement('select');
            select.className = 'text_pole';
            for (const item of list) {
                const option = document.createElement('option');
                option.value = item.avatar;
                option.textContent = branchLabel(item.name, item.title);
                select.appendChild(option);
            }
            const bar = document.createElement('div');
            bar.className = 'stmd-picker-bar';
            const ok = document.createElement('button');
            ok.type = 'button';
            ok.className = 'menu_button';
            ok.textContent = '成为分支';
            const cancel = document.createElement('button');
            cancel.type = 'button';
            cancel.className = 'menu_button';
            cancel.textContent = '取消';
            bar.append(ok, cancel);
            box.append(select, bar);
            mask.appendChild(box);
            document.body.appendChild(mask);

            const close = (value) => {
                mask.remove();
                resolve(value);
            };
            ok.addEventListener('click', () => close(select.value || ''));
            cancel.addEventListener('click', () => close(''));
            mask.addEventListener('click', (event) => { if (event.target === mask) close(''); });
        });
    },

    async becomeBranch() {
        const avatar = this.currentAvatar();
        if (!avatar) return toast('warning', '先选一个当前人设再操作');
        const list = this.candidates();
        if (!list.length) return toast('warning', '没有可以挂靠的其它人设');

        const parent = await this.pickParent(list);
        if (!parent) return '';

        try {
            const s = this.settings();
            const index = nextIndex(s.avatars, parent);
            s.avatars = withBranch(s.avatars, avatar, parent, index);
            const desc = this.descriptions()[avatar];
            if (desc) desc.title = BRANCH_TITLE(index);
            this.save();

            toast('success', `已成为「${this.personas()[parent] || parent}」的分支：${BRANCH_TITLE(index)}`);
            this.scheduleInject();
            return parent;
        } catch (error) {
            debug('[人设分支] 成为分支失败:', error);
            toast('error', `成为分支失败：${error?.message || error}`);
            return '';
        }
    },

    // ── 动作 3：切换 ────────────────────────────────────────
    /** 点酒馆自己的人设卡，走它原生的切换逻辑（聊天锁、头像、事件都跟着）。 */
    switchTo(avatar) {
        const cards = document.querySelectorAll('#user_avatar_block .avatar-container');
        for (const card of cards) {
            if (card.getAttribute('data-avatar-id') !== avatar) continue;
            const target = card.querySelector('.avatar') || card;
            target.click();
            return true;
        }
        return false;
    },

    // ── 界面注入 ────────────────────────────────────────────
    /** 在世界书下拉里加一组「切换分支」，并在它下面加两个动作按钮。 */
    inject() {
        if (!this.settings().enabled) return;
        // 1.19 起「世界书」收进了那个地球按钮的弹窗里（#persona_lore_button），主面板里没有
        // .persona_world 块。所以主入口放在「当前人设」那一列的顶部，自己的下拉 + 两个按钮；
        // 弹窗里如果存在原生下拉，仍然顺手加一组「切换分支」。
        // 1.19.1 的 DOM 里**没有** id="persona_management"（只有 .persona_management_* 这些类），
        // 所以按类找右栏；找不到再退到整个 .persona_management 容器。
        const block = document.querySelector('.persona_management_right_column')
            || document.querySelector('.persona_management')
            || document.querySelector('#persona_management');
        if (!block) return;

        const avatar = this.currentAvatar();
        const group = avatar ? this.group(avatar) : [];
        const others = group.filter((item) => item !== avatar);
        const personas = this.personas();
        const descs = this.descriptions();

        // 幂等：内容没变就直接返回。否则 inject 自己造成的 DOM 变化会再次触发
        // MutationObserver → 无限重建（流式生成时 body 每帧都在变，会变成每 120ms 重建一次）
        const sig = [
            avatar,
            others.map((item) => `${item}:${descs[item]?.title || ''}`).join(','),
            group.length,
        ].join('|');
        const barExists = Boolean(block.querySelector(`.stmd-branch-bar[${MARK}]`));
        if (block.getAttribute('data-stmd-sig') === sig && barExists) return;
        block.setAttribute('data-stmd-sig', sig);
        this._lorebookBefore = avatar ? { avatar, lorebook: descs[avatar]?.lorebook || '' } : null;

        // 0) 兼容：那个弹窗里的原生世界书下拉如果存在，也加一组「切换分支」
        document.querySelectorAll('.persona_world_info_selector').forEach((select) => {
            select.querySelectorAll(`optgroup[${MARK}]`).forEach((el) => el.remove());
            if (!others.length) return;
            const og = document.createElement('optgroup');
            og.setAttribute(MARK, '1');
            og.label = '切换分支';
            for (const item of others) {
                const option = document.createElement('option');
                option.setAttribute(MARK, '1');
                option.value = `stmd-branch:${item}`;
                option.textContent = branchLabel(personas[item], descs[item]?.title || '');
                og.appendChild(option);
            }
            select.appendChild(og);
        });

        // 1) 主入口：自己的下拉 + 两个按钮
        block.querySelectorAll(`.stmd-branch-bar[${MARK}]`).forEach((el) => el.remove());
        const bar = document.createElement('div');
        bar.className = 'stmd-branch-bar';
        bar.setAttribute(MARK, '1');
        const make = (text, handler) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu_button stmd-branch-btn';
            button.textContent = text;
            button.addEventListener('click', handler);
            return button;
        };

        if (others.length) {
            const select = document.createElement('select');
            select.className = 'text_pole stmd-branch-select';
            select.setAttribute(MARK, '1');
            const head = document.createElement('option');
            head.value = '';
            head.textContent = `切换分支（同一家 ${group.length} 个）`;
            select.appendChild(head);
            for (const item of others) {
                const option = document.createElement('option');
                option.value = item;
                option.textContent = branchLabel(personas[item], descs[item]?.title || '');
                select.appendChild(option);
            }
            select.addEventListener('change', () => {
                const target = select.value;
                select.value = '';
                if (!target) return;
                if (!this.switchTo(target)) toast('warning', '没找到这张人设卡，先在人设列表里翻到它');
            });
            bar.appendChild(select);
        }

        bar.append(
            make('建立分支', (event) => { event.preventDefault(); void this.createBranch(); }),
            make('成为分支', (event) => { event.preventDefault(); void this.becomeBranch(); }),
        );
        if (this.group(avatar).length > 1) {
            const hint = document.createElement('span');
            hint.className = 'stmd-branch-hint';
            hint.textContent = `同一家 ${this.group(avatar).length} 个`;
            bar.appendChild(hint);
        }

        // 放在「当前人设」名字/图标那一行的下面，进面板就能看见（手机上也一样）
        const anchor = block.querySelector('.persona_management_current_persona');
        if (anchor && anchor.parentNode === block) anchor.insertAdjacentElement('afterend', bar);
        else block.prepend(bar);
    },

    /** 合并多次触发，避免 MutationObserver 风暴时反复重建。 */
    scheduleInject() {
        if (this._timer) return;
        this._timer = setTimeout(() => {
            this._timer = 0;
            try { this.inject(); } catch (error) { debug('[人设分支] 注入失败:', error); }
        }, 120);
    },

    bindEvents() {
        // 下拉被选中：切分支，然后把下拉复原成「当前人设的世界书」
        document.addEventListener('change', (event) => {
            const select = event.target?.closest?.('.persona_world_info_selector');
            if (!select) return;
            const value = String(select.value || '');
            if (!value.startsWith('stmd-branch:')) return;
            const target = value.slice('stmd-branch:'.length);
            const before = this._lorebookBefore;
            const ok = this.switchTo(target);
            // 酒馆自己的 change 处理器可能已经把 stmd-branch:xxx 写进世界的字段了，
            // 这里把原值写回去（设置里绝不能留下这个假世界书名）
            if (before) {
                const desc = this.descriptions()[before.avatar];
                if (desc && desc.lorebook !== before.lorebook) {
                    desc.lorebook = before.lorebook;
                    this.save();
                }
            }
            // 下拉显示回「当前人设真正的世界书」；面板若被重建，这个引用已经失效，赋值无害
            select.value = this.descriptions()[this.currentAvatar()]?.lorebook || '';
            this.scheduleInject();
            if (!ok) toast('warning', '没找到这张人设卡，先在人设面板里翻到它');
        });

        // 人设面板会整块重建：盯 body 的子节点变化，重建后补一次注入
        try {
            this._observer = new MutationObserver(() => this.scheduleInject());
            this._observer.observe(document.body, { childList: true, subtree: true });
        } catch { /* 没有 MutationObserver 就只靠打开面板时注入 */ }
    },

    init() {
        this.syncRecords();
        this.bindEvents();
        this.scheduleInject();
        debug('[人设分支] 初始化完成');
    },
};
