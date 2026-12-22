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
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../../../../popup.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';
import {
    BRANCH_TITLE,
    rootOf,
    nextTreeIndex,
    descendantsOf,
    withoutSubtree,
    sortPersonaIds,
    siblingsOf,
    depthOf,
    withBranch,
    pruneRecords,
    branchLabel,
} from './shared/persona-branch.js';

const SETTINGS_KEY = 'stmd_persona_branch';
const MARK = 'data-stmd-branch';
const HIDDEN_CLASS = 'stmd-branch-hidden';
const STACK_HOST_CLASS = 'stmd-stack-host';
const STACK_LAYER_CLASS = 'stmd-stack-layer';

function toast(kind, text) {
    try {
        const fn = window.toastr?.[kind];
        if (typeof fn === 'function') fn(text);
    } catch { /* 没有 toastr 就静默 */ }
}

/** 人设分支的小按钮：图标 + 文字。 */
function makeButton(text, icon, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stmd-branch-btn';
    if (icon) {
        const glyph = document.createElement('i');
        glyph.className = `fa-solid ${icon}`;
        glyph.setAttribute('aria-hidden', 'true');
        button.appendChild(glyph);
    }
    const label = document.createElement('span');
    label.textContent = text;
    button.appendChild(label);
    button.addEventListener('click', handler);
    return button;
}

export const PersonaBranchModule = {
    name: 'stmd_persona_branch',
    _observer: null,
    _timer: 0,
    _lorebookBefore: null,   // 注入选项前记下当前人设真正的世界书，切分支后要还原
    _bound: false,
    _busy: false,
    _onChange: null,
    _onClick: null,
    _onStackAvatarClick: null,
    _stackSig: '',
    _popupOpen: false,
    _branchPopup: null,
    _nativePersonas: null,
    _suppressStackClick: false,
    _sortedIds: null,
    _perPage: 0,
    _paginationOriginal: null,
    _paginationWrapped: null,

    defaultSettings() {
        return { enabled: true, avatars: {}, sortMode: 'native', treeOrder: [] };
    },

    settings() {
        if (!extension_settings[SETTINGS_KEY]) extension_settings[SETTINGS_KEY] = this.defaultSettings();
        const s = extension_settings[SETTINGS_KEY];
        if (typeof s.avatars !== 'object' || !s.avatars) s.avatars = {};
        if (s.enabled === undefined) s.enabled = true;
        if (s.sortMode !== 'derived') s.sortMode = 'native';
        if (!Array.isArray(s.treeOrder)) s.treeOrder = [];
        return s;
    },

    getSettings() {
        return this.settings();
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

    /** 原生人设搜索框有内容时，临时按原生搜索结果展示（分支卡也要能被搜到）。 */
    isSearchActive() {
        const input = document.querySelector('#persona_search_bar');
        return Boolean(input && String(input.value || '').trim());
    },

    currentAvatar() {
        const ctx = this.ctx();
        const pu = ctx?.powerUserSettings || {};
        // 原生 personas 模块的 user_avatar 是切人设的真正来源；翻页/搜索时选中的卡可能不在 DOM。
        const native = this._nativePersonas?.user_avatar;
        if (native) return String(native);
        // 人设面板开着时，原生「选中的卡」才是当前人设；user_avatar 可能还停在旧值。
        const panel = document.getElementById('PersonaManagement');
        const panelOpen = Boolean(panel)
            && panel.offsetParent !== null
            && !panel.classList.contains('closedDrawer');
        if (panelOpen) {
            const selected = document.querySelector('#user_avatar_block .avatar-container.selected');
            const selectedId = selected?.getAttribute('data-avatar-id');
            if (selectedId) return String(selectedId);
        }
        // ① 常规来源
        if (pu.user_avatar) return String(pu.user_avatar);
        // ①b 1.19 部分版本只在 context 顶层挂 user_avatar
        if (ctx?.user_avatar) return String(ctx.user_avatar);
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

    /**
     * 上传头像用的请求头：酒馆的 getRequestHeaders() 带 `Content-Type: application/json`，
     * 原样传给 fetch 的 FormData 会覆盖 multipart 的 boundary，后端直接 400。
     * CSRF 等其它头要保留，只删 Content-Type。
     */
    uploadHeaders() {
        const headers = { ...(this.ctx()?.getRequestHeaders?.() ?? {}) };
        for (const key of Object.keys(headers)) {
            if (/^content-type$/i.test(key)) delete headers[key];
        }
        return headers;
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
        if (!res.ok) throw new Error(t('personaBranch.readAvatarFailed', { status: res.status }));
        const blob = await res.blob();
        const ext = (String(avatar).match(/\.([a-z0-9]+)$/i) || [, 'png'])[1].toLowerCase();
        const name = `${Date.now()}.${ext}`;
        const form = new FormData();
        form.append('avatar', new File([blob], name, { type: blob.type || 'image/png' }));
        form.append('overwrite_name', name);
        // 注意：不能带 application/json，multipart 的 boundary 交给浏览器
        const up = await fetch('/api/avatars/upload', { method: 'POST', headers: this.uploadHeaders(), body: form });
        if (!up.ok) throw new Error(t('personaBranch.uploadNewAvatarFailed', { status: up.status }));
        const data = await up.json().catch(() => ({}));
        return String(data?.path || name);
    },

    async createBranch() {
        if (this._busy) return '';
        const avatar = this.currentAvatar();
        if (!avatar) return toast('warning', t('personaBranch.needPersonaForBranch'));
        this._busy = true;
        try {
            const s = this.settings();
            const parent = this.personas()[avatar] ?? '';
            const desc = this.descriptions()[avatar] ?? {};
            const index = nextTreeIndex(s.avatars, avatar);

            // 先问头像：沿用原图（复制一份）还是自己传一张
            const picked = await this.pickAvatarMode();
            if (!picked) return '';
            const newAvatar = picked.file ? await this.uploadAvatar(picked.file) : await this.copyAvatar(avatar);
            if (this.personas()[newAvatar]) throw new Error(t('personaBranch.avatarNameExists'));

            // 和酒馆 initPersona 写的是同一处：姓名照抄、描述/位置/世界书全继承、只改备注
            const pu = this.ctx().powerUserSettings;
            pu.personas[newAvatar] = parent;
            pu.persona_descriptions[newAvatar] = { ...desc, title: BRANCH_TITLE(index) };
            s.avatars = withBranch(s.avatars, newAvatar, avatar, index);
            this.save();
            this.ensureTreeOrder();

            // 让酒馆的人设列表自己刷新（不同版本监听的事件名不完全一样，两个都发一次，发错了也没副作用）
            try {
                const es = this.ctx()?.eventSource;
                const payload = { avatarId: newAvatar, name: parent, title: BRANCH_TITLE(index) };
                es?.emit?.('persona_created', payload);
                es?.emit?.('persona_updated', payload);
            } catch { /* ignore */ }

            toast('success', t('personaBranch.created', { label: branchLabel(parent, BRANCH_TITLE(index)) }));
            this.scheduleInject();
            await this.refreshVisiblePage();
            return newAvatar;
        } catch (error) {
            debug('[人设分支] 建立分支失败:', error);
            toast('error', t('personaBranch.createFailed', { error: error?.message || error }));
            return '';
        } finally {
            this._busy = false;
        }
    },

    /** 上传一张自定义头像，返回落盘后的文件名。 */
    async uploadAvatar(file) {
        const ext = (String(file?.name || '').match(/\.([a-z0-9]+)$/i) || [, 'png'])[1].toLowerCase();
        const safeExt = ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext) ? ext : 'png';
        const name = `${Date.now()}.${safeExt}`;
        const form = new FormData();
        form.append('avatar', new File([file], name, { type: file.type || 'image/png' }));
        form.append('overwrite_name', name);
        const up = await fetch('/api/avatars/upload', { method: 'POST', headers: this.uploadHeaders(), body: form });
        if (!up.ok) throw new Error(t('personaBranch.uploadAvatarFailed', { status: up.status }));
        const data = await up.json().catch(() => ({}));
        return String(data?.path || name);
    },

    /**
     * 建分支前选头像：沿用 / 上传。用酒馆自己的弹窗，不另造一层遮罩：
     * 原生弹窗自带层级、Esc、手机视口处理，也不会触发「点外面关抽屉」。
     * @returns {Promise<{file?: File}|null>} null = 用户取消
     */
    async pickAvatarMode() {
        const content = document.createElement('div');
        content.className = 'stmd-native-picker';
        const title = document.createElement('div');
        title.className = 'stmd-picker-title';
        title.textContent = t('personaBranch.pickAvatarTitle');
        const note = document.createElement('div');
        note.className = 'stmd-picker-note';
        note.textContent = t('personaBranch.pickAvatarNote');
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/png,image/jpeg,image/webp,image/gif';
        input.style.display = 'none';
        content.append(title, note, input);

        let file = null;
        let popup = null;
        input.addEventListener('change', () => {
            file = input.files?.[0] || null;
            if (file) void popup?.complete?.(POPUP_RESULT.CUSTOM2);
        });

        const result = await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
            okButton: false,
            cancelButton: t('personaBranch.cancel'),
            defaultResult: POPUP_RESULT.NEGATIVE,
            customButtons: [
                { text: t('personaBranch.reuseAvatar'), icon: 'fa-clone', result: POPUP_RESULT.CUSTOM1 },
                { text: t('personaBranch.uploadNewAvatar'), icon: 'fa-upload', action: () => input.click() },
            ],
            onOpen: (instance) => { popup = instance; },
        });

        if (result === POPUP_RESULT.CUSTOM1) return {};
        if (result === POPUP_RESULT.CUSTOM2 && file) return { file };
        return null;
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

    /** 选择父人设：同样用酒馆自己的弹窗（原生层级 + 手机视口都对）。 */
    async pickParent(list) {
        const content = document.createElement('div');
        content.className = 'stmd-native-picker';
        const title = document.createElement('div');
        title.className = 'stmd-picker-title';
        title.textContent = t('personaBranch.pickParentTitle');
        const select = document.createElement('select');
        select.className = 'text_pole';
        for (const item of list) {
            const option = document.createElement('option');
            option.value = item.avatar;
            option.textContent = branchLabel(item.name, item.title);
            select.appendChild(option);
        }
        content.append(title, select);

        const result = await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
            okButton: false,
            cancelButton: t('personaBranch.cancel'),
            defaultResult: POPUP_RESULT.CUSTOM1,
            customButtons: [
                { text: t('personaBranch.becomeBranch'), icon: 'fa-sitemap', result: POPUP_RESULT.CUSTOM1 },
            ],
        });

        return result === POPUP_RESULT.CUSTOM1 ? (select.value || '') : '';
    },

    async becomeBranch() {
        if (this._busy) return '';
        const avatar = this.currentAvatar();
        if (!avatar) return toast('warning', t('personaBranch.needPersona'));
        const list = this.candidates();
        if (!list.length) return toast('warning', t('personaBranch.noParentCandidates'));

        const parent = await this.pickParent(list);
        if (!parent) return '';

        this._busy = true;
        try {
            const s = this.settings();
            const index = nextTreeIndex(s.avatars, parent);
            s.avatars = withBranch(s.avatars, avatar, parent, index);
            const ctx = this.ctx();
            if (ctx?.powerUserSettings && !ctx.powerUserSettings.persona_descriptions) {
                ctx.powerUserSettings.persona_descriptions = {};
            }
            const desc = this.descriptions()[avatar];
            // 已有备注是用户自己写的，不覆盖；只有没备注才补默认的「同位异构体 N」。
            if (!desc) {
                this.descriptions()[avatar] = { title: BRANCH_TITLE(index) };
            } else if (!String(desc.title || '').trim()) {
                desc.title = BRANCH_TITLE(index);
            }
            this.save();
            this.ensureTreeOrder();

            const title = this.descriptions()[avatar]?.title || '';
            const parentName = this.personas()[parent] || parent;
            toast('success', title
                ? t('personaBranch.becameWithTitle', { parent: parentName, title })
                : t('personaBranch.became', { parent: parentName }));
            this.scheduleInject();
            await this.refreshVisiblePage();
            return parent;
        } catch (error) {
            debug('[人设分支] 成为分支失败:', error);
            toast('error', t('personaBranch.becomeFailed', { error: error?.message || error }));
            return '';
        } finally {
            this._busy = false;
        }
    },

    // ── 动作 3：移除分支 ────────────────────────────────────
    /** 把当前人设从分支树里抽出来；有下级或自己是主角色时先确认会解组哪些人。 */
    async removeBranch() {
        if (!this.settings().enabled || this._busy) return;
        const avatar = this.currentAvatar();
        if (!avatar) return;
        this._busy = true;
        try {
            const records = this.syncRecords();
            const record = records[avatar];
            const children = descendantsOf(records, avatar);
            if (!record && children.length === 0) return;

            const label = branchLabel(
                this.personas()[avatar] || avatar,
                this.descriptions()[avatar]?.title || '',
            );
            // 叶子分支直接抽出来，不打扰；主角色或还有下级的节点才确认。
            if (!record || children.length > 0) {
                const content = document.createElement('div');
                content.className = 'stmd-branch-confirm';
                const heading = document.createElement('strong');
                heading.textContent = t('personaBranch.removeTitle');
                const text = document.createElement('p');
                if (!record) {
                    text.textContent = t('personaBranch.removeRootConfirm', { label, count: children.length });
                } else {
                    text.textContent = t('personaBranch.removeNodeConfirm', { label, count: children.length });
                }
                content.append(heading, text);
                const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', {
                    okButton: t('personaBranch.remove'),
                    cancelButton: t('personaBranch.cancel'),
                });
                if (result !== POPUP_RESULT.AFFIRMATIVE) return;
            }

            const s = this.settings();
            s.avatars = withoutSubtree(records, avatar);
            this.save();
            this.ensureTreeOrder();
            this._stackSig = '';
            this.scheduleInject();
            this.decorateList();
            await this.refreshVisiblePage();
            if (record) {
                toast('success', children.length
                    ? t('personaBranch.removedWithChildren', { label, count: children.length })
                    : t('personaBranch.removedIndependent', { label }));
            } else {
                toast('success', t('personaBranch.removedChildrenOnly', { count: children.length }));
            }
        } catch (error) {
            debug('[人设分支] 移除分支失败:', error);
            toast('error', t('personaBranch.removeFailed', { error: error?.message || error }));
        } finally {
            this._busy = false;
        }
    },

    // ── 动作 4：切换 ────────────────────────────────────────
    /** 点酒馆自己的人设卡，走它原生的切换逻辑（聊天锁、头像、事件都跟着）。 */
    switchTo(avatar) {
        const cards = document.querySelectorAll('#user_avatar_block .avatar-container');
        for (const card of cards) {
            if (card.getAttribute('data-avatar-id') !== avatar) continue;
            const target = card.querySelector('.avatar') || card;
            // 这是程序化切换：别让下面的「点堆叠头像开分支列表」拦截它。
            this._suppressStackClick = true;
            try { target.click(); } finally { this._suppressStackClick = false; }
            // 原生切换后可能立刻重绘列表；先补一次，rAF 再补一次，尽量不露白。
            this.decorateList();
            requestAnimationFrame(() => this.decorateList());
            this.scheduleInject();
            // 文件夹固定在主干位：如果切到的分支和主干不在同一页，回到主干页。
            const root = rootOf(this.syncRecords(), avatar);
            if (root && root !== avatar) {
                const rootCardPresent = [...document.querySelectorAll('#user_avatar_block .avatar-container')]
                    .some((item) => (item.dataset.stmdFolderRoot || item.getAttribute('data-avatar-id')) === root);
                if (!rootCardPresent) void this.focusFolder(root);
            }
            return true;
        }
        // 目标不在当前页/被搜索过滤/正被原生重绘：别报“没找到”，
        // 直接调酒馆自己的 setUserAvatar，它会切当前人设并翻到目标所在页。
        void this.switchToNative(avatar);
        return true;
    },

    async switchToNative(avatar) {
        try {
            const mod = await this.nativePersonas();
            if (typeof mod?.setUserAvatar !== 'function') {
                throw new Error(t('personaBranch.nativeSwitchUnavailable'));
            }
            // 分支的文件夹锚在主干位：切完后翻到主干所在页，不是分支自己的页。
            const root = rootOf(this.syncRecords(), avatar);
            const anchor = root && root !== avatar ? root : avatar;
            await mod.setUserAvatar(avatar, { navigateToCurrent: false });
            // 文件夹已经在当前页：只换封面/姓名，不重画整个原生列表，避免闪一下。
            if (this.hasRootCard(anchor)) {
                this.decorateList();
                requestAnimationFrame(() => this.decorateList());
                this.scheduleInject();
                return true;
            }
            // 列表可能是旧的一页（刚建的分支还没进数据源）：让原生重画并翻到主干页。
            await this.showPage(anchor);
            return true;
        } catch (error) {
            debug('[人设分支] 目标卡未渲染，原生切换失败:', error);
            toast('warning', t('personaBranch.switchFailed'));
            return false;
        }
    },

    async focusFolder(root) {
        await this.showPage(root);
    },

    hasRootCard(root) {
        if (!root) return false;
        return [...document.querySelectorAll('#user_avatar_block .avatar-container')]
            .some((card) => (card.dataset.stmdFolderRoot || card.getAttribute('data-avatar-id')) === root);
    },

    async nativePersonas() {
        if (this._nativePersonas) return this._nativePersonas;
        const loaded = performance.getEntriesByType('resource')
            .map((entry) => entry.name)
            .find((name) => /\/scripts\/personas\.js(?:\?|$)/.test(name));
        const url = loaded || new URL('scripts/personas.js', document.baseURI).href;
        this._nativePersonas = await import(url);
        return this._nativePersonas;
    },

    /** 分支树的顺序：新树按第一次出现追加；旧数据按分支记录顺序迁移。 */
    ensureTreeOrder() {
        const s = this.settings();
        const records = s.avatars || {};
        const roots = [];
        for (const key of Object.keys(records)) {
            const root = rootOf(records, key);
            if (root && !roots.includes(root)) roots.push(root);
        }
        const current = Array.isArray(s.treeOrder) ? s.treeOrder : [];
        const next = current.filter((root) => roots.includes(root));
        for (const root of roots) {
            if (!next.includes(root)) next.push(root);
        }
        const changed = next.length !== current.length
            || next.some((root, index) => root !== current[index]);
        if (changed) {
            s.treeOrder = next;
            this.save();
        }
        return next;
    },

    /** 交给原生分页的数据：过滤掉分支卡；衍生优先时把有分支的主干按自定义顺序提到前面。 */
    sortPersonaIds(ids) {
        // 搜索时保留原生搜索结果，分支角色也要能被搜到。
        if (this.isSearchActive()) return ids || [];
        const records = this.syncRecords();
        return sortPersonaIds(ids, records, this.settings().sortMode, this.ensureTreeOrder());
    },

    /** 接管原生分页插件的 dataSource：分支不参与分页，骨干顺序由我们决定。 */
    installSortHook() {
        const $ = window.jQuery;
        if (!$?.fn?.pagination) return;
        if (this._paginationOriginal) return;
        const original = $.fn.pagination;
        if (!original) return;
        const mod = this;
        const wrapped = function (options, ...args) {
            if (this?.length && this[0]?.id === 'persona_pagination_container'
                && options && typeof options === 'object'
                && Array.isArray(options.dataSource)) {
                try {
                    if (mod.settings().enabled) {
                        const sorted = mod.sortPersonaIds(options.dataSource);
                        mod._sortedIds = sorted;
                        mod._perPage = Number(options.pageSize) || 5;
                        options = { ...options, dataSource: sorted };
                    }
                } catch (error) {
                    debug('[人设分支] 列表排序失败:', error);
                }
            }
            return original.call(this, options, ...args);
        };
        Object.assign(wrapped, original);
        $.fn.pagination = wrapped;
        this._paginationOriginal = original;
        this._paginationWrapped = wrapped;
    },

    /** 调原生列表重画；可见分支已过滤，再按我们的顺序翻到指定人设所在页。 */
    async showPage(avatar) {
        try {
            const mod = await this.nativePersonas();
            if (typeof mod?.getUserAvatars !== 'function') return false;
            await mod.getUserAvatars(true);
            const ids = this._sortedIds;
            if (Array.isArray(ids) && avatar) {
                const index = ids.indexOf(avatar);
                if (index >= 0) {
                    const perPage = Number(document.querySelector('.J-paginationjs-size-select')?.value)
                        || Number(this._perPage) || 5;
                    const page = Math.floor(index / perPage) + 1;
                    window.jQuery?.('#persona_pagination_container').pagination('go', page);
                }
            }
            this.decorateList();
            requestAnimationFrame(() => this.decorateList());
            this.scheduleInject();
            return true;
        } catch (error) {
            debug('[人设分支] 刷新列表失败:', error);
            return false;
        }
    },

    /** 改完分支关系或排序后，刷新列表并停在当前树的主干位置。 */
    async refreshVisiblePage(preferred) {
        const current = this.currentAvatar();
        const records = this.syncRecords();
        const root = rootOf(records, current);
        const anchor = preferred || (root && root !== current ? root : current);
        await this.showPage(anchor);
    },

    async setSortMode(mode) {
        if (mode !== 'native' && mode !== 'derived') return;
        const s = this.settings();
        if (s.sortMode === mode) return;
        s.sortMode = mode;
        this.save();
        await this.refreshVisiblePage();
    },

    /** 在「衍生优先」里把当前分支树移到第 X 位（只在有分支的树之间）。 */
    async moveTreeTo(root, rawPosition) {
        const order = this.ensureTreeOrder();
        if (!root || !order.includes(root)) return;
        const parsed = Math.round(Number(rawPosition));
        if (!Number.isFinite(parsed)) {
            toast('warning', t('personaBranch.enterPosition'));
            return;
        }
        const position = Math.max(1, Math.min(order.length, parsed));
        const next = order.filter((id) => id !== root);
        next.splice(position - 1, 0, root);
        if (next.join('|') === order.join('|')) {
            toast('info', t('personaBranch.alreadyAtPosition', { position }));
            return;
        }
        this.settings().treeOrder = next;
        this.save();
        toast('success', t('personaBranch.movedToPosition', { position }));
        await this.showPage(root);
    },

    async refreshNativeList() {
        try {
            const mod = await this.nativePersonas();
            if (typeof mod?.getUserAvatars === 'function') {
                await mod.getUserAvatars(true, '');
            }
        } catch (error) {
            debug('[人设分支] 刷新原生列表失败:', error);
        }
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
        const records = this.syncRecords();
        const personas = this.personas();
        const descs = this.descriptions();
        const group = avatar ? siblingsOf(records, Object.keys(personas), avatar) : [];
        const others = group.filter((item) => item !== avatar);
        const record = avatar ? records[avatar] : null;
        const children = avatar ? descendantsOf(records, avatar) : [];
        const canRemove = Boolean(avatar && (record || children.length > 0));
        const sortMode = this.settings().sortMode;
        const treeRoot = avatar ? rootOf(records, avatar) : '';
        const treeOrder = treeRoot ? this.ensureTreeOrder() : [];
        const rank = treeRoot ? treeOrder.indexOf(treeRoot) + 1 : 0;
        const optionText = (item) => {
            const depth = Math.min(depthOf(records, item), 4);
            const indent = depth > 0 ? `${'\u00A0\u00A0'.repeat(depth)}↳ ` : '';
            return `${indent}${branchLabel(personas[item], descs[item]?.title || '')}`;
        };

        // 幂等：内容没变就直接返回。否则 inject 自己造成的 DOM 变化会再次触发
        // MutationObserver → 无限重建（流式生成时 body 每帧都在变，会变成每 120ms 重建一次）
        const sig = [
            avatar,
            others.map((item) => `${item}:${descs[item]?.title || ''}`).join(','),
            group.length,
            canRemove ? '1' : '0',
            children.length,
            sortMode,
            treeRoot,
            rank,
            treeOrder.join(','),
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
            og.label = t('personaBranch.switchBranch');
            for (const item of others) {
                const option = document.createElement('option');
                option.setAttribute(MARK, '1');
                option.value = `stmd-branch:${item}`;
                option.textContent = optionText(item);
                og.appendChild(option);
            }
            select.appendChild(og);
        });

        // 1) 主入口：标题 + 自己的下拉 + 动作按钮
        block.querySelectorAll(`.stmd-branch-bar[${MARK}]`).forEach((el) => el.remove());
        const bar = document.createElement('div');
        bar.className = 'stmd-branch-bar';
        bar.setAttribute(MARK, '1');
        const mainRow = document.createElement('div');
        mainRow.className = 'stmd-branch-row stmd-branch-row-main';
        const hasSwitch = others.length > 0;
        const selectRow = hasSwitch ? document.createElement('div') : null;
        if (selectRow) selectRow.className = 'stmd-branch-row stmd-branch-row-selects';
        bar.appendChild(mainRow);
        if (selectRow) bar.appendChild(selectRow);

        const lead = document.createElement('span');
        lead.className = 'stmd-branch-lead';
        const leadIcon = document.createElement('i');
        leadIcon.className = 'fa-solid fa-code-branch';
        leadIcon.setAttribute('aria-hidden', 'true');
        lead.append(leadIcon, document.createTextNode(t('personaBranch.title')));
        mainRow.appendChild(lead);

        if (others.length) {
            const select = document.createElement('select');
            select.className = 'text_pole stmd-branch-select';
            select.setAttribute(MARK, '1');
            const head = document.createElement('option');
            head.value = '';
            head.textContent = t('personaBranch.switchBranch');
            select.appendChild(head);
            for (const item of others) {
                const option = document.createElement('option');
                option.value = item;
                option.textContent = optionText(item);
                select.appendChild(option);
            }
            select.addEventListener('change', () => {
            const target = select.value;
            select.value = '';
            if (!target) return;
            this.switchTo(target);
            });
            selectRow.appendChild(select);
        }

        mainRow.append(
            makeButton(t('personaBranch.createBranch'), 'fa-plus', (event) => { event.preventDefault(); void this.createBranch(); }),
            makeButton(t('personaBranch.becomeBranch'), 'fa-sitemap', (event) => { event.preventDefault(); void this.becomeBranch(); }),
        );
        if (canRemove) {
            mainRow.append(makeButton(t('personaBranch.removeBranch'), 'fa-unlink', (event) => {
                event.preventDefault();
                void this.removeBranch();
            }));
        }
        let hint = null;
        if (this.group(avatar).length > 1) {
            hint = document.createElement('span');
            hint.className = 'stmd-branch-hint';
            hint.textContent = t('personaBranch.groupCount', { count: this.group(avatar).length });
            mainRow.appendChild(hint);
        }

        const sortWrap = document.createElement('label');
        sortWrap.className = 'stmd-sort-wrap';
        sortWrap.title = t('personaBranch.sortTip');
        const sortLabel = document.createElement('span');
        sortLabel.textContent = t('personaBranch.sort');
        const sortSelect = document.createElement('select');
        sortSelect.className = 'text_pole stmd-sort-select';
        for (const [value, label] of [[ 'native', t('personaBranch.sortNative') ], [ 'derived', t('personaBranch.sortDerived') ]]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            sortSelect.appendChild(option);
        }
        sortSelect.value = sortMode;
        sortSelect.addEventListener('change', () => { void this.setSortMode(sortSelect.value); });
        sortWrap.append(sortLabel, sortSelect);
        if (selectRow) selectRow.prepend(sortWrap);
        else mainRow.insertBefore(sortWrap, hint || null);

        if (sortMode === 'derived' && treeRoot && group.length > 1) {
            const moveWrap = document.createElement('span');
            moveWrap.className = 'stmd-move-wrap';
            moveWrap.title = t('personaBranch.rankTip');
            const before = document.createElement('span');
            before.textContent = t('personaBranch.moveFrom', { rank: Math.max(1, rank) });
            const input = document.createElement('input');
            input.type = 'number';
            input.min = '1';
            input.max = String(Math.max(1, treeOrder.length));
            input.value = String(Math.max(1, rank));
            input.className = 'text_pole stmd-move-input';
            const after = document.createElement('span');
            after.textContent = t('personaBranch.moveSuffix');
            const moveBtn = makeButton(t('personaBranch.move'), 'fa-arrows-up-down', (event) => {
                event.preventDefault();
                void this.moveTreeTo(treeRoot, input.value);
            });
            moveWrap.append(before, input, after, moveBtn);
            const moveRow = document.createElement('div');
            moveRow.className = 'stmd-branch-row stmd-branch-row-move';
            moveRow.appendChild(moveWrap);
            bar.appendChild(moveRow);
        }

        // 放在「当前人设」名字/图标那一行的下面（不是整个当前人设块的下面），
        // 进面板第一屏就能看见；手机上也一样，不用滚过描述和链接。
        const anchor = block.querySelector('#persona_controls')
            || block.querySelector('.persona_management_current_persona');
        if (anchor) anchor.insertAdjacentElement('afterend', bar);
        else block.prepend(bar);
    },

    /** 合并多次触发，避免 MutationObserver 风暴时反复重建。 */
    scheduleInject() {
        if (this._timer) return;
        this._timer = setTimeout(() => {
            this._timer = 0;
            try { this.inject(); } catch (error) { debug('[人设分支] 注入失败:', error); }
            try { this.decorateList(); } catch (error) { debug('[人设分支] 列表堆叠失败:', error); }
        }, 120);
    },

    bindEvents() {
        // 先拿住酒馆的 personas 模块，后面切页外分支/读当前人设都靠它。
        void this.nativePersonas().catch(() => { /* 拿不到就退回看卡片的旧路径 */ });
        if (this._bound) return;
        this._bound = true;
        this.installSortHook();

        // 下拉被选中：切分支，然后把下拉复原成「当前人设的世界书」
        this._onChange = (event) => {
            const select = event.target?.closest?.('.persona_world_info_selector');
            if (!select) return;
            const value = String(select.value || '');
            if (!value.startsWith('stmd-branch:')) return;
            const target = value.slice('stmd-branch:'.length);
            const before = this._lorebookBefore;
            this.switchTo(target);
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
        };
        document.addEventListener('change', this._onChange);

        // 点人设抽屉 / 人设卡时，原生可能只改 class 不重绘；补一次重算。
        this._onClick = (event) => {
            const target = event.target;
            if (!target?.closest?.('#persona-management-button, #user_avatar_block')) return;
            // 原生只改 selected class 时没有 childList 快路径，下一帧补一次，避免整表先展开再收拢。
            requestAnimationFrame(() => this.decorateList());
            setTimeout(() => this.scheduleInject(), 250);
        };
        document.addEventListener('click', this._onClick);

        // 点堆叠卡的头像：弹开这棵树的头像列表，在列表里点谁就切谁。
        // 用 capture 抢在酒馆原生「点头像 = 选这张卡」之前，避免根/分支被错误选中。
        this._onStackAvatarClick = (event) => {
            if (this._suppressStackClick) return;
            const avatar = event.target?.closest?.(
                '#user_avatar_block .avatar-container.stmd-stack-host .avatar',
            );
            if (!avatar) return;
            const card = avatar.closest('.avatar-container');
            const records = this.syncRecords();
            const currentRoot = rootOf(records, this.currentAvatar());
            const folderRoot = card?.dataset.stmdFolderRoot
                || rootOf(records, card?.getAttribute('data-avatar-id'));
            // 不在这个分支树里：头像跟点名称/标签一样，先切到该树当前角色；
            // 已经在树里，才让头像展开分支选择。
            if (!folderRoot || folderRoot !== currentRoot) return;
            event.preventDefault();
            event.stopPropagation();
            this.openBranchPopup(card);
        };
        document.addEventListener('click', this._onStackAvatarClick, true);

        // 人设面板会整块重建：盯 body 的子节点变化，重建后补一次注入。
        // 人设列表本身的重绘要用「快路径」同步补堆叠，否则会有一帧整表展开的闪烁。
        try {
            this._observer = new MutationObserver((mutations) => {
                // 面板关着时整页任何 DOM 变化都与人设分支无关：不排队、不扫子树。
                // 聊天流式输出时 DOM 每秒变很多次，以前每次都会排一次 inject + 扫 addedNodes。
                if (!this.isPanelOpen()) return;
                this.scheduleInject();
                if (!this.listTouched(mutations)) return;
                try { this.decorateList(); } catch (error) { debug('[人设分支] 列表堆叠失败:', error); }
            });
            this._observer.observe(document.body, { childList: true, subtree: true });
        } catch { /* 没有 MutationObserver 就只靠打开面板时注入 */ }
    },

    /** 人设面板（抽屉）是否真的打开着。decorateList 也用 offsetParent 判断可见性。 */
    isPanelOpen() {
        const panel = document.getElementById('PersonaManagement');
        return Boolean(panel && panel.offsetParent !== null);
    },

    /** 这次 childList 变化有没有碰到人设列表（或被整块替换）。 */
    listTouched(mutations) {
        const block = document.querySelector('#user_avatar_block');
        if (!block) return false;
        return mutations.some((mutation) => {
            if (mutation.target === block || block.contains(mutation.target)) return true;
            return [...mutation.addedNodes, ...mutation.removedNodes].some((node) => {
                if (node.nodeType !== 1 && node.nodeType !== 11) return false;
                if (node === block) return true;
                if (node.matches?.('#user_avatar_block, .avatar-container')) return true;
                return Boolean(node.querySelector?.('#user_avatar_block, .avatar-container'));
            });
        });
    },

    async openBranchPopup(card) {
        if (!this.settings().enabled || !card || this._popupOpen) return;
        const current = this.currentAvatar();
        const anchor = card.getAttribute('data-avatar-id') || current;
        const group = anchor ? this.group(anchor) : [];
        if (group.length <= 1) return;

        const personas = this.personas();
        const descs = this.descriptions();

        const content = document.createElement('div');
        content.className = 'stmd-branch-picker';
        const head = document.createElement('div');
        head.className = 'stmd-branch-picker-head';
        const title = document.createElement('span');
        title.textContent = t('personaBranch.switchBranch');
        const count = document.createElement('span');
        count.className = 'stmd-branch-picker-count';
        count.textContent = t('personaBranch.groupCount', { count: group.length });
        head.append(title, count);

        const grid = document.createElement('div');
        grid.className = 'stmd-branch-picker-grid';
        let selected = '';
        let popup = null;
        let pendingChoose = '';
        const choose = (id) => {
            selected = id;
            if (popup) void popup.complete(POPUP_RESULT.CUSTOM1);
            else pendingChoose = id;
        };

        group.forEach((id) => {
            const item = document.createElement('div');
            item.className = `stmd-branch-picker-item${id === current ? ' is-current' : ''}`;
            item.setAttribute('role', 'button');
            item.tabIndex = 0;
            item.dataset.avatar = id;

            const img = document.createElement('img');
            img.src = this.personaThumbnail(id);
            img.alt = '';
            img.loading = 'lazy';
            img.draggable = false;

            const name = document.createElement('span');
            name.className = 'stmd-branch-picker-name';
            name.textContent = personas[id] || id;
            const note = document.createElement('span');
            note.className = 'stmd-branch-picker-note';
            note.textContent = descs[id]?.title || '';

            item.append(img, name);
            if (note.textContent) item.append(note);
            item.addEventListener('click', (event) => {
                event.stopPropagation();
                choose(id);
            });
            item.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                event.stopPropagation();
                choose(id);
            });
            grid.appendChild(item);
        });

        content.append(head, grid);
        this._popupOpen = true;
        let result = null;
        try {
            result = await callGenericPopup(content, POPUP_TYPE.TEXT, '', {
                okButton: false,
                cancelButton: t('common.close'),
                defaultResult: POPUP_RESULT.NEGATIVE,
                allowVerticalScrolling: true,
                onOpen: (instance) => {
                    this._branchPopup = instance;
                    popup = instance;
                    if (pendingChoose) void instance.complete(POPUP_RESULT.CUSTOM1);
                },
            });
        } finally {
            this._popupOpen = false;
            this._branchPopup = null;
        }
        if (result === POPUP_RESULT.CUSTOM1 && selected && selected !== current) {
            this.switchTo(selected);
        }
    },
    avatarSrc(card) {
        const img = card?.querySelector('.avatar img');
        return img?.currentSrc || img?.src || '';
    },

    clearStackDecoration() {
        const block = document.querySelector('#user_avatar_block');
        if (block) {
            block.querySelectorAll('.avatar-container[data-stmd-folder-root]').forEach((card) => {
                this.restoreFolderCard(card, card.dataset.stmdFolderRoot);
            });
            block.querySelectorAll(`.${HIDDEN_CLASS}`)
                .forEach((el) => el.classList.remove(HIDDEN_CLASS));
            block.querySelectorAll(`.${STACK_HOST_CLASS}`).forEach((card) => {
                card.classList.remove(STACK_HOST_CLASS);
                card.querySelectorAll(`.${STACK_LAYER_CLASS}`)
                    .forEach((layer) => layer.remove());
                card.querySelectorAll('.stmd-stack-count').forEach((badge) => badge.remove());
            });
        }
        this._stackSig = '';
    },

    /** 人设卡片的头像地址（直链；缩略图会被 AvatarDeblur 之类的扩展改写）。 */
    personaThumbnail(avatar) {
        return `/User%20Avatars/${encodeURIComponent(avatar)}`;
    },

    /** 把一张原生人设卡的内容换成指定人设（不改列表位置）。 */
    paintCardContent(card, avatar, current) {
        const personas = this.personas();
        const descs = this.descriptions();
        const block = document.querySelector('#user_avatar_block');
        card.setAttribute('data-avatar-id', avatar);
        const avatarEl = card.querySelector('.avatar');
        if (avatarEl) {
            avatarEl.setAttribute('data-avatar-id', avatar);
            avatarEl.setAttribute('title', avatar);
        }
        const name = card.querySelector('.ch_name');
        if (name) name.textContent = personas[avatar] || '[Unnamed Persona]';
        const info = card.querySelector('.ch_additional_info');
        if (info) info.textContent = descs[avatar]?.title || '';
        const desc = card.querySelector('.ch_description');
        if (desc) desc.textContent = descs[avatar]?.description || block?.getAttribute('no_desc_text') || '';
        card.classList.toggle('selected', avatar === current);
    },

    /** 把被当作文件夹用的主干卡恢复成主干自己的内容。 */
    restoreFolderCard(card, root) {
        delete card.dataset.stmdFolderRoot;
        this.paintCardContent(card, root, this.currentAvatar());
        card.classList.remove(STACK_HOST_CLASS, HIDDEN_CLASS);
        card.querySelectorAll('.stmd-folder-cover').forEach((cover) => cover.remove());
        card.querySelectorAll(`.${STACK_LAYER_CLASS}`).forEach((layer) => layer.remove());
        card.querySelectorAll('.stmd-stack-count').forEach((badge) => badge.remove());
    },

    /**
     * 主干卡固定当文件夹位：位置/排序仍由主干决定，
     * 但卡片内容显示当前分支（当前不在树里时显示主干）。
     */
    paintFolderCard(card, tree, current, srcMap) {
        this.paintCardContent(card, tree.display, current);
        card.dataset.stmdFolderRoot = tree.root;
        card.classList.remove(HIDDEN_CLASS);
        card.classList.add(STACK_HOST_CLASS);
        const avatarEl = card.querySelector('.avatar');
        if (!avatarEl) return;
        avatarEl.querySelectorAll('.stmd-folder-cover').forEach((cover) => cover.remove());
        avatarEl.querySelectorAll(`.${STACK_LAYER_CLASS}`).forEach((layer) => layer.remove());
        avatarEl.querySelectorAll('.stmd-stack-count').forEach((badge) => badge.remove());

        const others = tree.members.filter((id) => id !== tree.display).slice(0, 2);
        others.forEach((id, index) => {
            const src = srcMap.get(id)
                || `/User%20Avatars/${encodeURIComponent(id)}`;
            const layer = document.createElement('span');
            layer.className = STACK_LAYER_CLASS;
            layer.setAttribute('aria-hidden', 'true');
            layer.dataset.stmdStackIndex = String(index + 1);
            layer.style.backgroundImage = `url("${String(src).replace(/"/g, '%22')}")`;
            avatarEl.insertBefore(layer, avatarEl.firstChild);
        });

        // 原生 img 可能被懒加载/头像扩展改写；封面用我们自己的层盖在上面，最稳。
        const cover = document.createElement('span');
        cover.className = 'stmd-folder-cover';
        cover.setAttribute('aria-hidden', 'true');
        cover.style.backgroundImage = `url("${this.personaThumbnail(tree.display)}")`;
        avatarEl.appendChild(cover);

        const badge = document.createElement('span');
        badge.className = 'stmd-stack-count';
        badge.setAttribute('aria-hidden', 'true');
        badge.textContent = String(tree.members.length);
        badge.title = t('personaBranch.treeCount', { count: tree.members.length });
        avatarEl.appendChild(badge);
    },

    /**
     * 人设列表里的树：位置永远锚在主干卡，所有分支卡（不管在第几页）都隐藏；
     * 主干卡内容显示当前分支，叠 1–2 张其它成员。只改显示，不动酒馆数据。
     */
    decorateList() {
        if (!this.settings().enabled) return;
        const panel = document.getElementById('PersonaManagement');
        if (!panel || panel.offsetParent === null) return;
        const block = document.querySelector('#user_avatar_block');
        if (!block) {
            this._stackSig = '';
            return;
        }
        // 搜索时分支要按普通原生卡出现；清掉收拢，不拦搜索结果。
        if (this.isSearchActive()) {
            this.clearStackDecoration();
            return;
        }

        const current = this.currentAvatar();
        const records = this.syncRecords();
        const personas = this.personas();
        const cards = [...block.querySelectorAll('.avatar-container')];

        const byRoot = new Map();
        for (const avatar of Object.keys(personas)) {
            const root = rootOf(records, avatar);
            if (!byRoot.has(root)) byRoot.set(root, []);
            byRoot.get(root).push(avatar);
        }
        const allTrees = [];
        for (const [root, members] of byRoot) {
            if (members.length <= 1) continue;
            allTrees.push({
                root,
                members,
                display: members.includes(current) ? current : root,
            });
        }
        const rootSet = new Set(allTrees.map((tree) => tree.root));
        const branchIds = new Set();
        for (const tree of allTrees) {
            for (const id of tree.members) {
                if (id !== tree.root) branchIds.add(id);
            }
        }
        const treeByRoot = new Map(allTrees.map((tree) => [tree.root, tree]));

        const folderRootByCard = new Map();
        const folderByRoot = new Map();
        for (const card of cards) {
            const attrRoot = card.dataset.stmdFolderRoot || '';
            const id = card.getAttribute('data-avatar-id') || '';
            let root = attrRoot;
            if (!root && rootSet.has(id)) root = id;
            if (!root || !rootSet.has(root)) continue;
            folderRootByCard.set(card, root);
            if (!folderByRoot.has(root)) folderByRoot.set(root, card);
        }
        const trees = allTrees.map((tree) => ({
            ...tree,
            card: folderByRoot.get(tree.root) || null,
        }));
        const srcMap = new Map();
        for (const card of cards) {
            const id = card.getAttribute('data-avatar-id') || '';
            if (id && !srcMap.has(id)) srcMap.set(id, this.avatarSrc(card));
        }

        const sig = [
            current,
            cards.map((card) => `${card.dataset.stmdFolderRoot || ''}:${card.getAttribute('data-avatar-id') || ''}`).join(','),
            allTrees.map((tree) => `${tree.root}:${tree.display}:${tree.members.join(',')}`).join(';'),
        ].join('|');
        const hiddenOk = cards.every((card) => {
            if (folderRootByCard.has(card)) return !card.classList.contains(HIDDEN_CLASS);
            return card.classList.contains(HIDDEN_CLASS)
                === branchIds.has(card.getAttribute('data-avatar-id'));
        });
        const hostOk = cards.every((card) => (
            card.classList.contains(STACK_HOST_CLASS) === folderRootByCard.has(card)
        ));
        const folderOk = cards.every((card) => {
            const root = folderRootByCard.get(card);
            if (!root) return !card.dataset.stmdFolderRoot;
            const tree = treeByRoot.get(root);
            return card.dataset.stmdFolderRoot === root
                && card.getAttribute('data-avatar-id') === tree.display
                && card.querySelectorAll(`.${STACK_LAYER_CLASS}`).length === Math.min(2, tree.members.length - 1)
                && card.querySelector('.stmd-stack-count')?.textContent === String(tree.members.length);
        });
        if (this._stackSig === sig && hiddenOk && hostOk && folderOk) return;
        this._stackSig = sig;

        // 先恢复已经不属于任何树的旧文件夹卡。
        for (const card of cards) {
            if (card.dataset.stmdFolderRoot && !folderRootByCard.has(card)) {
                this.restoreFolderCard(card, card.dataset.stmdFolderRoot);
            }
        }
        for (const card of cards) {
            if (folderRootByCard.has(card)) continue;
            card.classList.remove(STACK_HOST_CLASS);
            card.querySelectorAll(`.${STACK_LAYER_CLASS}`).forEach((layer) => layer.remove());
            card.querySelectorAll('.stmd-stack-count').forEach((badge) => badge.remove());
            card.classList.toggle(HIDDEN_CLASS, branchIds.has(card.getAttribute('data-avatar-id')));
        }
        for (const tree of trees) {
            if (!tree.card) continue;
            this.paintFolderCard(tree.card, tree, current, srcMap);
        }
    },

    /** 关掉开关时把注入物、观察器、还没关的弹窗一起收干净。 */
    cleanup() {
        if (this._timer) {
            clearTimeout(this._timer);
            this._timer = 0;
        }
        this._observer?.disconnect();
        this._observer = null;
        if (this._bound && this._onChange) {
            document.removeEventListener('change', this._onChange);
        }
        if (this._bound && this._onClick) {
            document.removeEventListener('click', this._onClick);
        }
        if (this._bound && this._onStackAvatarClick) {
            document.removeEventListener('click', this._onStackAvatarClick, true);
        }
        this._onChange = null;
        this._onClick = null;
        this._onStackAvatarClick = null;
        this._bound = false;
        document.querySelectorAll(`.stmd-branch-bar[${MARK}]`).forEach((el) => el.remove());
        document.querySelectorAll(`optgroup[${MARK}]`).forEach((el) => el.remove());
        document.querySelectorAll('.stmd-picker-mask').forEach((el) => el.remove());
        document.querySelectorAll('.persona_management_right_column[data-stmd-sig]')
            .forEach((el) => el.removeAttribute('data-stmd-sig'));
        this._lorebookBefore = null;
        try { void this._branchPopup?.complete?.(POPUP_RESULT.NEGATIVE); } catch { /* ignore */ }
        this.clearStackDecoration();
        if (this._paginationWrapped && window.jQuery?.fn?.pagination === this._paginationWrapped) {
            window.jQuery.fn.pagination = this._paginationOriginal;
        }
        this._paginationOriginal = null;
        this._paginationWrapped = null;
        this._sortedIds = null;
        this._perPage = 0;
    },

    /** 设置面板的总开关。关掉后控件消失，但分支关系仍留在设置里。 */
    setEnabled(enabled) {
        const on = Boolean(enabled);
        this.settings().enabled = on;
        this.save();
        if (on) this.init();
        else {
            this.cleanup();
            void this.refreshNativeList();
        }
    },

    init() {
        if (!this.settings().enabled) {
            this.cleanup();
            return;
        }
        this.syncRecords();
        this.bindEvents();
        this.scheduleInject();
        this.ensureTreeOrder();
        if (this.settings().sortMode === 'derived'
            || Object.keys(this.settings().avatars || {}).length > 0) {
            void this.refreshVisiblePage();
        }
        debug('[人设分支] 初始化完成');
    },
};
