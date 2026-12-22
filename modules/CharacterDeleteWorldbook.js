/**
 * 显示优化 · 删除角色时提示是否一起删除它关联的世界书。
 *
 * 流程：
 *   - 监听 CHARACTER_DELETED（角色已经从服务端删掉、酒馆还没来得及刷列表时触发）；
 *   - 读角色卡的主世界书：character.data.extensions.world；
 *   - 弹一个确认框：「一起删除」（删世界书）/「保留世界书」（什么都不做）；
 *   - 如果还有别的角色卡也关联同一本世界书，框里列出它们的名字提醒；
 *   - 「一起删除」走酒馆自己的 deleteWorldInfo()，列表、当前世界书选择、缓存的清理
 *     都按酒馆原有逻辑来，不自己直接调接口。
 *
 * 只处理角色卡自己的主世界书字段（角色编辑里的「世界书」下拉）；不碰
 * world_info.charLore 的「额外世界书」。关掉开关会直接摘掉监听器。
 */

import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../../../../popup.js';
import { deleteWorldInfo, world_names } from '../../../../../scripts/world-info.js';
import { otherCardsLinkedToWorld, worldBookOf } from './shared/worldbook-links.js';
import { showToast } from './Toast.js';
import { debug } from './util.js';
import { t } from './shared/messages.js';

const DEFAULTS = { deleteCharWorldbook: true };

function getDisplaySettings() {
    const root = extension_settings.misc_beautify || (extension_settings.misc_beautify = {});
    root.display ||= {};
    if (root.display.deleteCharWorldbook === undefined) root.display.deleteCharWorldbook = DEFAULTS.deleteCharWorldbook;
    return root.display;
}

function saveSettings() {
    try {
        script.saveSettingsDebounced?.();
    } catch (error) {
        debug('[显示优化] 删除角色提示世界书设置保存失败', error);
    }
}

function context() {
    try { return globalThis.SillyTavern?.getContext?.() || null; } catch { return null; }
}

function characterList() {
    const ctx = context();
    return Array.isArray(ctx?.characters) ? ctx.characters : (script.characters || []);
}

/** 构造确认框（只用 textContent，不把角色名/世界书名当 HTML 拼）。 */
function buildPopup(characterName, worldName, others) {
    const wrapper = document.createElement('div');
    wrapper.className = 'stmd-delete-worldbook-popup';

    const head = document.createElement('strong');
    head.textContent = t('characterDeleteWorldbook.head', { name: worldName });
    wrapper.appendChild(head);

    const lead = document.createElement('p');
    lead.textContent = t('characterDeleteWorldbook.deletedLead', { name: characterName });
    wrapper.appendChild(lead);

    if (others.length > 0) {
        const note = document.createElement('p');
        const label = document.createElement('strong');
        label.textContent = t('characterDeleteWorldbook.noteLabel');
        note.appendChild(label);
        note.appendChild(document.createTextNode(
            t('characterDeleteWorldbook.note', {
                count: others.length,
                names: others.map((item) => item.name).join(t('characterDeleteWorldbook.listSeparator')),
            }),
        ));
        wrapper.appendChild(note);
    }

    return wrapper;
}

export const CharacterDeleteWorldbook = {
    name: 'delete_char_worldbook',

    _bound: false,
    _deletedHandler: null,
    _chatHandler: null,
    _eventSource: null,
    _event: '',
    _chatEvent: '',
    _deletedAvatars: new Set(),

    init() {
        globalThis.__stmdCharacterDeleteWorldbook = this;
        this.apply();
    },

    isEnabled() {
        return Boolean(getDisplaySettings().deleteCharWorldbook);
    },

    setEnabled(enabled) {
        getDisplaySettings().deleteCharWorldbook = Boolean(enabled);
        saveSettings();
        this.apply();
    },

    apply() {
        if (this.isEnabled()) this.bind();
        else this.unbind();
    },

    bind() {
        if (this._bound) return;
        const ctx = context();
        const es = ctx?.eventSource || script.eventSource;
        const types = ctx?.eventTypes || script.event_types || {};
        const event = types.CHARACTER_DELETED || 'characterDeleted';
        const chatEvent = types.CHAT_CHANGED || 'chat_id_changed';
        if (!es?.on) return;

        this._deletedHandler = (payload) => this.handleDeleted(payload);
        this._chatHandler = () => { this._deletedAvatars.clear(); };
        es.on(event, this._deletedHandler);
        es.on(chatEvent, this._chatHandler);
        this._eventSource = es;
        this._event = event;
        this._chatEvent = chatEvent;
        this._bound = true;
    },

    /** 关掉开关时会连监听器一起摘掉；再打开重新挂。 */
    unbind() {
        if (!this._bound) return;
        try {
            this._eventSource?.removeListener?.(this._event, this._deletedHandler);
            this._eventSource?.removeListener?.(this._chatEvent, this._chatHandler);
        } catch (error) {
            debug('[显示优化] 删除角色提示监听器解绑失败', error);
        }
        this._bound = false;
        this._deletedHandler = null;
        this._chatHandler = null;
        this._eventSource = null;
    },

    async handleDeleted(payload) {
        try {
            const character = payload?.character;
            if (!character) return;
            if (!this.isEnabled()) return;

            const avatar = String(character.avatar || '');
            if (avatar) this._deletedAvatars.add(avatar);

            const worldName = worldBookOf(character);
            if (!worldName) return;
            // 世界书已经不在了（例如同批的多张卡共用同一本，上一张已经删了）→ 不再问。
            if (Array.isArray(world_names) && !world_names.includes(worldName)) return;

            const others = otherCardsLinkedToWorld(characterList(), worldName, Array.from(this._deletedAvatars));
            const content = buildPopup(String(character.name || avatar || t('characterDeleteWorldbook.unnamedCharacter')), worldName, others);
            const result = await callGenericPopup(content, POPUP_TYPE.CONFIRM, '', {
                okButton: t('characterDeleteWorldbook.deleteTogether'),
                cancelButton: t('characterDeleteWorldbook.keepWorldbook'),
            });
            if (result !== POPUP_RESULT.AFFIRMATIVE) return;

            const deleted = await deleteWorldInfo(worldName);
            if (deleted) showToast(t('characterDeleteWorldbook.deletedToast', { name: worldName }));
            else showToast(t('characterDeleteWorldbook.deleteFailedToast', { name: worldName }), 'error');
        } catch (error) {
            debug('[显示优化] 删除角色提示世界书失败', error);
        }
    },
};
