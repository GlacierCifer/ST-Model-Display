/**
 * 显示优化 · 人设编辑批量保存（纯前端）
 *
 * 角色编辑：酒馆的 saveCharacterDebounced 在停手 1 秒后 `$('#create_button').trigger('click')`
 * → 整张角色卡 POST edit + getOneCharacter + CHARACTER_EDITED（各扩展还会接着重算）→ 长卡/多扩展时卡。
 * 用户人设：onPersonaDescriptionInput 每次 input 都 saveSettingsDebounced()（1s 防抖后整份设置保存）。
 *
 * 这里：
 *   - 角色编辑：拦下 saveCharacterDebounced 触发的 #create_button click（只拦 jQuery trigger，
 *     用户自己点 Save 仍立即生效），记 dirty；离开角色表单/页面隐藏时补一次保存。
 *   - 用户人设描述：捕获阶段暂存 #persona_description 的 input（不走酒馆每次输入的处理）；
 *     失焦时补发一次 input，让酒馆自己更新模型、token 数和 PERSONA_UPDATED。
 * 开关见 extension_settings.misc_beautify.display.editBatch（默认开），成功提示同 batchNotify 控。
 */
import * as script from '../../../../../script.js';
import { extension_settings } from '../../../../extensions.js';
import { t } from './shared/messages.js';
import { debug } from './util.js';

const DEFAULTS = { editBatch: true };
let installed = false;
let dirtyCharacter = false;
let dirtyPersona = false;
let allowingCharacterTrigger = false;
let allowingPersonaInput = false;
let originalTrigger = null;
let pendingCharacterToast = false;
let pendingPersonaToast = false;
let characterToastTimer = 0;
let personaToastTimer = 0;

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
        debug('[显示优化] 人设编辑批量保存设置失败', error);
    }
}

function isEnabled() {
    return getSettings().editBatch !== false;
}

function notifyEnabled() {
    return getSettings().batchNotify !== false;
}

function toastApplied(key) {
    if (!notifyEnabled()) return;
    try {
        window.toastr?.success(t(key));
    } catch { /* 没有 toastr 就安静 */ }
}

/** 用户自己点 Save（native）不算，只拦 saveCharacterDebounced 发起的 jQuery trigger('click')。 */
function installCharacterTriggerWrapper() {
    const jq = globalThis.jQuery;
    if (!jq?.fn || originalTrigger) return;
    originalTrigger = jq.fn.trigger;
    jq.fn.trigger = function (type, ...rest) {
        if (type === 'click' && !allowingCharacterTrigger && isEnabled() && this?.is?.('#create_button')) {
            dirtyCharacter = true;
            return this;
        }
        return originalTrigger.apply(this, arguments);
    };
}

function flushCharacter() {
    if (!dirtyCharacter || !isEnabled()) return;
    dirtyCharacter = false;
    allowingCharacterTrigger = true;
    pendingCharacterToast = true;
    try {
        globalThis.jQuery?.('#create_button').trigger('click');
    } catch (error) {
        debug('[显示优化] 角色人设批量保存失败', error);
        pendingCharacterToast = false;
    } finally {
        allowingCharacterTrigger = false;
    }
    clearTimeout(characterToastTimer);
    characterToastTimer = setTimeout(() => { pendingCharacterToast = false; }, 6000);
}

function flushPersona() {
    if (!dirtyPersona || !isEnabled()) return;
    dirtyPersona = false;
    const textarea = document.getElementById('persona_description');
    if (!textarea) return;
    allowingPersonaInput = true;
    pendingPersonaToast = true;
    try {
        // 让酒馆自己的 onPersonaDescriptionInput 跑一次：模型、token 数、列表文本、PERSONA_UPDATED 一起正常。
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
    } catch (error) {
        debug('[显示优化] 用户人设批量保存失败', error);
        pendingPersonaToast = false;
    } finally {
        allowingPersonaInput = false;
    }
    clearTimeout(personaToastTimer);
    personaToastTimer = setTimeout(() => { pendingPersonaToast = false; }, 6000);
}

function flushAll() {
    flushCharacter();
    flushPersona();
}

function onPersonaInput(event) {
    if (!installed || !isEnabled() || allowingPersonaInput) return;
    const target = event.target;
    if (!(target instanceof HTMLTextAreaElement) || target.id !== 'persona_description') return;
    // 输入框的值已经变了（默认动作发生在 input 之前）；只是先不让酒馆做整份设置保存。
    event.stopImmediatePropagation();
    dirtyPersona = true;
}

function onFocusOut(event) {
    if (!dirtyCharacter && !dirtyPersona) return;
    const target = event.target;
    // 用 setTimeout(0) 看焦点有没有还留在表单/输入框里（例如点到同表单的另一个字段不该触发）。
    setTimeout(() => {
        try {
            const active = document.activeElement;
            if (dirtyCharacter && !active?.closest?.('#form_create')) flushCharacter();
            if (dirtyPersona && active?.id !== 'persona_description') flushPersona();
        } catch (error) { debug('[显示优化] 人设批量保存失焦检查失败', error); }
    }, 0);
}

function onCharacterEdited() {
    if (!pendingCharacterToast) return;
    pendingCharacterToast = false;
    clearTimeout(characterToastTimer);
    toastApplied('editBatch.characterApplied');
}

function onPersonaUpdated() {
    if (!pendingPersonaToast) return;
    pendingPersonaToast = false;
    clearTimeout(personaToastTimer);
    toastApplied('editBatch.personaApplied');
}

export const EditBatch = {
    name: 'edit_batch',

    init() {
        if (installed) return;
        installed = true;
        try { getSettings(); } catch { /* ignore */ }
        globalThis.__stmdEditBatch = this;
        installCharacterTriggerWrapper();
        document.addEventListener('input', onPersonaInput, true);
        document.addEventListener('focusout', onFocusOut, true);
        document.addEventListener('submit', onFormSubmit, true);
        document.addEventListener('visibilitychange', () => { if (document.hidden) flushAll(); });
        window.addEventListener('pagehide', flushAll);
        try {
            const ctx = window.SillyTavern?.getContext?.();
            ctx?.eventSource?.on?.(ctx.eventTypes.CHARACTER_EDITED, onCharacterEdited);
            ctx?.eventSource?.on?.(ctx.eventTypes.PERSONA_UPDATED, onPersonaUpdated);
        } catch { /* 事件挂不上不妨碍基本拦截 */ }
    },

    isEnabled,
    setEnabled(enabled) {
        getSettings().editBatch = Boolean(enabled);
        saveSettings();
        if (!enabled) {
            dirtyCharacter = false;
            dirtyPersona = false;
        }
    },

    isNotifyEnabled: notifyEnabled,
    setNotifyEnabled(enabled) {
        getSettings().batchNotify = Boolean(enabled);
        saveSettings();
    },

    /** 仅供调试/验收：立即把尚未生效的编辑交回酒馆。 */
    flush() {
        flushAll();
    },

    debugState() {
        return { installed, dirtyCharacter, dirtyPersona, enabled: isEnabled() };
    },
};

function onFormSubmit(event) {
    if (event.target instanceof HTMLFormElement && event.target.id === 'form_create') {
        // 表单已经带着当前值去保存了（用户手点 Save 或我们 flush 的 trigger）。
        dirtyCharacter = false;
    }
}

export default EditBatch;
