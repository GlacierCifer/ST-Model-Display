/**
 * TavernAudio —— 酒馆助手（JS-Slash-Runner 4.12.3）音频功能的独立移植。
 *
 * 数据位置：
 *   全局设置：extension_settings.misc_beautify.audio
 *     { enabled, bgm: { enabled, mode, muted, volume }, ambient: { enabled, mode, muted, volume } }
 *   聊天播放列表：chat_metadata.misc_beautify_audio
 *     { bgm: [{ title, url }], ambient: [{ title, url }] }
 *
 * 兼容迁移：上面的新 key 不存在时，从酒馆助手旧数据克隆一次（旧数据原样保留，不修改）：
 *   - extension_settings.tavern_helper.audio
 *   - chat_metadata.tavern_helper.{ bgm, ambient }
 *
 * 不依赖酒馆助手运行时；只使用 ST 1.20.1 导出的 script.js / extensions.js
 * 和 slash-commands 下的 SlashCommand* 类。
 *
 * 注意：模块顶层不读写任何从 ST 导入的绑定或 DOM（避免 script.js 反向 import 本文件时
 * 出现循环依赖 TDZ），所有读写都在函数调用时进行。
 */

import * as script from '../../../../../script.js';
import { extension_settings, saveMetadataDebounced } from '../../../../extensions.js';
// 酒馆的 slash-commands 模块没有随仓库提供 TS 声明，tsc 不需要解析它们。
// @ts-expect-error -- ST runtime module has no type declarations
import { SlashCommandParser } from '../../../../slash-commands/SlashCommandParser.js';
// @ts-expect-error -- ST runtime module has no type declarations
import { SlashCommand } from '../../../../slash-commands/SlashCommand.js';
// @ts-expect-error -- ST runtime module has no type declarations
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from '../../../../slash-commands/SlashCommandArgument.js';
// @ts-expect-error -- ST runtime module has no type declarations
import { SlashCommandEnumValue } from '../../../../slash-commands/SlashCommandEnumValue.js';
import { confirmTavernHelperConflict } from './shared/tavern-helper.js';
import { t } from './shared/messages.js';

const AUDIO_TYPES = ['bgm', 'ambient'];
const AUDIO_MODES = ['repeat_one', 'repeat_all', 'shuffle', 'play_one_and_stop'];
const CHANNEL_DEFAULTS = {
    bgm: { enabled: true, mode: 'repeat_all', muted: false, volume: 50 },
    ambient: { enabled: true, mode: 'play_one_and_stop', muted: false, volume: 50 },
};
const CHANNEL_LABEL_KEYS = { bgm: 'tavernAudio.channel.bgm', ambient: 'tavernAudio.channel.ambient' };
const MODE_LABEL_KEYS = {
    repeat_one: 'tavernAudio.mode.repeat_one',
    repeat_all: 'tavernAudio.mode.repeat_all',
    shuffle: 'tavernAudio.mode.shuffle',
    play_one_and_stop: 'tavernAudio.mode.play_one_and_stop',
};
const MEDIA_ERROR_KEYS = {
    1: 'tavernAudio.error.aborted',
    2: 'tavernAudio.error.network',
    3: 'tavernAudio.error.decode',
    4: 'tavernAudio.error.unsupported',
};
const ARIA_KEYS = {
    bgm: {
        progress: 'tavernAudio.aria.bgmProgress',
        current: 'tavernAudio.aria.bgmCurrent',
        mode: 'tavernAudio.aria.bgmMode',
        volume: 'tavernAudio.aria.bgmVolume',
    },
    ambient: {
        progress: 'tavernAudio.aria.ambientProgress',
        current: 'tavernAudio.aria.ambientCurrent',
        mode: 'tavernAudio.aria.ambientMode',
        volume: 'tavernAudio.aria.ambientVolume',
    },
};

const MISC_KEY = 'misc_beautify';
const AUDIO_SETTINGS_KEY = 'audio';
const LEGACY_GLOBAL_KEY = 'tavern_helper';
const CHAT_AUDIO_KEY = 'misc_beautify_audio';
const LEGACY_CHAT_KEY = 'tavern_helper';

/** @typedef {'bgm' | 'ambient'} AudioType */
/** @typedef {{ title: string, url: string }} AudioItem */

function makeAudioState() {
    return {
        src: '',
        playing: false,
        progress: 0,
        currentTime: 0,
        duration: 0,
        error: null,
        actualPlaying: false,
        playToken: 0,
    };
}

const runtime = {
    /** 设置 + 当前聊天播放列表是否已读入 */
    chatLoaded: false,
    /** CHAT_CHANGED 监听是否已挂上 */
    runtimeAttached: false,
    chatHandler: null,
    chatMetaRef: null,
    playlists: { bgm: [], ambient: [] },
    states: { bgm: makeAudioState(), ambient: makeAudioState() },
    audio: { bgm: null, ambient: null },
    /** [{ root, handler }, ...] 已经绑过 DOM 事件的根节点 */
    boundRoots: [],
    /** 本模块注册（或覆盖）的 slash command；dispose 时按需还原 */
    commands: new Map(),
    commandBackups: new Map(),
};

// ---------------------------------------------------------------------------
// 基础小工具
// ---------------------------------------------------------------------------

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isAudioType(type) {
    return AUDIO_TYPES.includes(type);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
}

function clonePlaylist(list) {
    return (Array.isArray(list) ? list : []).map((item) => ({ title: item.title, url: item.url }));
}

/** 与酒馆助手 handle_url_to_title 一致：取 URL 最后一段去扩展名，取不到就退回 URL 本身。 */
function handleUrlToTitle(url) {
    const text = String(url ?? '');
    const segments = text.split('/');
    const last = segments[segments.length - 1] || '';
    const stem = last.split('.')[0];
    return stem || text;
}

function warn(...args) {
    try {
        console.warn('[TavernAudio]', ...args);
    } catch {
        /* ignore */
    }
}

function formatTime(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return '0:00';
    const total = Math.floor(n);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const ss = String(s).padStart(2, '0');
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
    return `${m}:${ss}`;
}

// ---------------------------------------------------------------------------
// 全局设置：读取 / 归一化 / 迁移 / 保存
// ---------------------------------------------------------------------------

function normalizeChannelSettings(raw, type) {
    const def = CHANNEL_DEFAULTS[type];
    const source = isObject(raw) ? raw : {};
    const volume = Number(source.volume);
    return {
        enabled: typeof source.enabled === 'boolean' ? source.enabled : def.enabled,
        mode: AUDIO_MODES.includes(source.mode) ? source.mode : def.mode,
        muted: typeof source.muted === 'boolean' ? source.muted : def.muted,
        volume: Number.isFinite(volume) ? clamp(volume, 0, 100) : def.volume,
    };
}

function normalizeAudioConfig(raw) {
    const source = isObject(raw) ? raw : {};
    return {
        enabled: typeof source.enabled === 'boolean' ? source.enabled : false,
        bgm: normalizeChannelSettings(source.bgm, 'bgm'),
        ambient: normalizeChannelSettings(source.ambient, 'ambient'),
    };
}

function persistSettings() {
    try {
        // 项目约定：全局设置读写 extension_settings / script.saveSettingsDebounced()
        script.saveSettingsDebounced();
    } catch (error) {
        warn('保存音频设置失败', error);
    }
}

/**
 * 取全局音频设置。新 key 不存在时从 extension_settings.tavern_helper.audio 克隆，
 * 再补齐默认值；写回后触发 ST 的防抖保存。
 */
function ensureGlobalConfig() {
    if (!isObject(extension_settings[MISC_KEY])) extension_settings[MISC_KEY] = {};
    const misc = extension_settings[MISC_KEY];
    const existing = misc[AUDIO_SETTINGS_KEY];
    const legacyContainer = extension_settings[LEGACY_GLOBAL_KEY];
    const legacy = isObject(legacyContainer) && isObject(legacyContainer[AUDIO_SETTINGS_KEY])
        ? legacyContainer[AUDIO_SETTINGS_KEY]
        : null;
    const normalized = normalizeAudioConfig(isObject(existing) ? existing : (legacy || {}));
    // 迁移不继承旧扩展的「开着」；新功能一律先关，用户明确打开才播。
    if (!isObject(existing)) normalized.enabled = false;
    if (!isObject(existing) || JSON.stringify(existing) !== JSON.stringify(normalized)) {
        misc[AUDIO_SETTINGS_KEY] = normalized;
        persistSettings();
    }
    return misc[AUDIO_SETTINGS_KEY];
}

// ---------------------------------------------------------------------------
// 聊天播放列表：读取 / 归一化 / 迁移 / 保存
// ---------------------------------------------------------------------------

/** 存储里的旧数据保持原样：标题即使为空也保留（与酒馆助手 z.string() 一致）。 */
function normalizeStoredPlaylist(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    for (const item of raw) {
        if (!isObject(item)) continue;
        const url = typeof item.url === 'string' ? item.url : '';
        if (!url.trim()) continue;
        out.push({ title: String(item.title ?? ''), url });
    }
    return out;
}

/** 导入/新增的列表：URL 必填，标题留空时按 URL 自动生成。 */
function normalizeIncomingItems(items) {
    if (!Array.isArray(items)) return [];
    const out = [];
    for (const item of items) {
        if (!isObject(item)) continue;
        const url = typeof item.url === 'string' ? item.url.trim() : '';
        if (!url) continue;
        const title = item.title === undefined || item.title === null ? '' : String(item.title).trim();
        out.push({ title: title || handleUrlToTitle(url), url });
    }
    return out;
}

function persistMetadata() {
    try {
        saveMetadataDebounced();
    } catch (error) {
        warn('保存聊天音频播放列表失败', error);
    }
}

/**
 * 读取当前 chat_metadata 里的播放列表。新 key 不存在且旧 key（tavern_helper）存在时，
 * 克隆旧 bgm/ambient 数组并写进新 key（并触发保存）。
 */
function readChatPlaylists() {
    const meta = isObject(script.chat_metadata) ? script.chat_metadata : {};
    const current = meta[CHAT_AUDIO_KEY];
    if (isObject(current)) {
        return {
            bgm: normalizeStoredPlaylist(current.bgm),
            ambient: normalizeStoredPlaylist(current.ambient),
        };
    }
    const legacy = isObject(meta[LEGACY_CHAT_KEY]) ? meta[LEGACY_CHAT_KEY] : null;
    const playlists = {
        bgm: normalizeStoredPlaylist(legacy?.bgm),
        ambient: normalizeStoredPlaylist(legacy?.ambient),
    };
    if (legacy) {
        meta[CHAT_AUDIO_KEY] = { bgm: clonePlaylist(playlists.bgm), ambient: clonePlaylist(playlists.ambient) };
        persistMetadata();
    }
    return playlists;
}

/** 把当前内存里的两条播放列表写回 chat_metadata 并触发 ST 的防抖保存。 */
function persistChatPlaylists() {
    const meta = script.chat_metadata;
    if (!isObject(meta)) return;
    meta[CHAT_AUDIO_KEY] = {
        bgm: clonePlaylist(runtime.playlists.bgm),
        ambient: clonePlaylist(runtime.playlists.ambient),
    };
    persistMetadata();
}

// ---------------------------------------------------------------------------
// 播放引擎
// ---------------------------------------------------------------------------

function canPlay(type) {
    const config = ensureGlobalConfig();
    return Boolean(config.enabled && config[type].enabled);
}

function applyAudioProperties(type, audio) {
    if (!audio) return;
    const channel = ensureGlobalConfig()[type];
    audio.volume = clamp(Number(channel.volume), 0, 100) / 100;
    audio.muted = Boolean(channel.muted);
}

function pauseTransport(type) {
    const state = runtime.states[type];
    state.playing = false;
    state.playToken++;
    const audio = runtime.audio[type];
    if (audio) {
        try {
            audio.pause();
        } catch {
            /* ignore */
        }
    }
}

/** 把 audio 元素的 source 摘掉（切聊天 / 当前曲从列表消失时用），同时停掉旧播放。 */
function detachAudioSource(type) {
    const audio = runtime.audio[type];
    if (!audio) return;
    try {
        audio.pause();
    } catch {
        /* ignore */
    }
    try {
        audio.removeAttribute('src');
        audio.load();
    } catch {
        /* ignore */
    }
}

function clearStateTimes(type) {
    const state = runtime.states[type];
    state.progress = 0;
    state.currentTime = 0;
    state.duration = 0;
    state.error = null;
}

/** 切聊天时调用：停掉旧播放、清掉当前曲目/进度，然后读取新聊天的播放列表。 */
function switchToCurrentChat() {
    for (const type of AUDIO_TYPES) {
        pauseTransport(type);
        const state = runtime.states[type];
        state.src = '';
        state.actualPlaying = false;
        clearStateTimes(type);
        detachAudioSource(type);
    }
    runtime.chatMetaRef = script.chat_metadata;
    runtime.chatLoaded = true;
    const playlists = readChatPlaylists();
    runtime.playlists = {
        bgm: playlists.bgm,
        ambient: playlists.ambient,
    };
    for (const type of AUDIO_TYPES) {
        autoSelectFirst(type);
    }
    refreshUiStructure();
    emitStateChanged();
}

function autoSelectFirst(type) {
    const state = runtime.states[type];
    const playlist = runtime.playlists[type];
    if (!playlist.length) {
        state.src = '';
        return;
    }
    if (!state.src || !playlist.some((item) => item.url === state.src)) {
        state.src = playlist[0].url;
        state.progress = 0;
        state.currentTime = 0;
        state.duration = 0;
    }
}

/**
 * 播放列表结构变化后，保证 state.src 合法：
 *   - 列表空了：清空 src、停止并摘掉旧 source；
 *   - src 不在列表里：自动选第一首，停止当前播放（不自动播下一首）。
 */
function reconcileSource(type) {
    const state = runtime.states[type];
    const playlist = runtime.playlists[type];
    if (!playlist.length) {
        state.src = '';
        pauseTransport(type);
        clearStateTimes(type);
        detachAudioSource(type);
        return;
    }
    if (!state.src || !playlist.some((item) => item.url === state.src)) {
        state.src = playlist[0].url;
        pauseTransport(type);
        clearStateTimes(type);
        detachAudioSource(type);
    }
}

function syncAudioState(type) {
    const state = runtime.states[type];
    const audio = runtime.audio[type];
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    state.duration = duration;
    state.currentTime = currentTime;
    state.progress = duration > 0 ? clamp((currentTime / duration) * 100, 0, 100) : 0;
}

function onAudioTimeUpdate(type) {
    const state = runtime.states[type];
    if (!state.src) return;
    syncAudioState(type);
    syncUiState();
}

function onAudioError(type) {
    const audio = runtime.audio[type];
    const state = runtime.states[type];
    if (!audio || !state.src || !audio.error) return;
    const mediaError = audio.error;
    const text = t(MEDIA_ERROR_KEYS[mediaError.code] || 'tavernAudio.error.loadFailed');
    state.error = text;
    state.playing = false;
    state.actualPlaying = false;
    state.playToken++;
    warn(`${t(CHANNEL_LABEL_KEYS[type])}加载失败：${text}`, state.src, mediaError.message || '');
    syncUiState();
}

function handlePlayRejection(type, error, token) {
    const state = runtime.states[type];
    if (token !== state.playToken) return; // 已经被暂停 / 切歌 / 新一轮 play 覆盖
    if (error && error.name === 'AbortError') return; // 很常见：load() 打断了上一次 play()
    let message = error && error.message ? String(error.message) : t('tavernAudio.playbackFailed');
    if (error && error.name === 'NotAllowedError') {
        message = t('tavernAudio.autoplayBlocked');
    }
    state.playing = false;
    state.actualPlaying = false;
    state.error = message;
    warn(`${t(CHANNEL_LABEL_KEYS[type])}播放失败：${message}`);
    syncUiState();
}

function attemptPlay(type) {
    const state = runtime.states[type];
    const audio = ensureAudio(type);
    if (!audio) {
        state.playing = false;
        return;
    }
    const token = ++state.playToken;
    let promise;
    try {
        promise = audio.play();
    } catch (error) {
        handlePlayRejection(type, error, token);
        return;
    }
    if (promise && typeof promise.then === 'function') {
        promise.then(
            () => {
                if (token === state.playToken) {
                    state.actualPlaying = !audio.paused;
                    syncUiState();
                }
            },
            (error) => handlePlayRejection(type, error, token),
        );
    }
}

function onAudioEnded(type) {
    const state = runtime.states[type];
    const channel = ensureGlobalConfig()[type];
    const playlist = runtime.playlists[type];
    state.progress = 0;
    state.currentTime = 0;
    state.actualPlaying = false;
    const audio = runtime.audio[type];

    if (!playlist.length) {
        // 播放列表已经空了：别访问 playlist[0]，安静停下。
        state.src = '';
        state.playing = false;
        state.playToken++;
        clearStateTimes(type);
        detachAudioSource(type);
        refreshUiStructure();
        emitStateChanged();
        return;
    }

    switch (channel.mode) {
        case 'repeat_one': {
            const url = state.src && playlist.some((item) => item.url === state.src) ? state.src : playlist[0].url;
            replayTrack(type, url);
            return;
        }
        case 'repeat_all': {
            const currentIndex = playlist.findIndex((item) => item.url === state.src);
            const nextIndex = (currentIndex + 1) % playlist.length;
            replayTrack(type, playlist[nextIndex].url);
            return;
        }
        case 'shuffle': {
            const next = playlist[Math.floor(Math.random() * playlist.length)];
            replayTrack(type, next.url);
            return;
        }
        case 'play_one_and_stop':
        default: {
            state.playing = false;
            state.playToken++;
            if (audio) {
                try {
                    audio.currentTime = 0;
                } catch {
                    /* ignore */
                }
            }
            syncUiState();
            emitStateChanged();
        }
    }
}

/** 一首放完后按模式接着播同一首或下一首；从 0 开始。 */
function replayTrack(type, url) {
    const state = runtime.states[type];
    state.src = url;
    state.progress = 0;
    state.currentTime = 0;
    state.error = null;
    if (!canPlay(type)) {
        state.playing = false;
        syncUiState();
        return;
    }
    const audio = ensureAudio(type);
    if (!audio) {
        state.playing = false;
        return;
    }
    state.playToken++;
    if (audio.getAttribute('src') !== url) {
        state.duration = 0;
        audio.src = url;
    } else {
        try {
            audio.currentTime = 0;
        } catch {
            /* ignore */
        }
    }
    state.playing = true;
    applyAudioProperties(type, audio);
    attemptPlay(type);
    syncUiState();
    emitStateChanged();
}

function ensureAudio(type) {
    if (!isAudioType(type)) return null;
    if (runtime.audio[type]) return runtime.audio[type];
    if (typeof Audio !== 'function') return null;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.addEventListener('timeupdate', () => onAudioTimeUpdate(type));
    audio.addEventListener('durationchange', () => onAudioTimeUpdate(type));
    audio.addEventListener('loadedmetadata', () => onAudioTimeUpdate(type));
    audio.addEventListener('ended', () => onAudioEnded(type));
    audio.addEventListener('error', () => onAudioError(type));
    audio.addEventListener('play', () => {
        runtime.states[type].actualPlaying = true;
        syncUiState();
    });
    audio.addEventListener('playing', () => {
        runtime.states[type].actualPlaying = true;
        syncUiState();
    });
    audio.addEventListener('pause', () => {
        runtime.states[type].actualPlaying = false;
        syncUiState();
    });
    runtime.audio[type] = audio;
    applyAudioProperties(type, audio);
    return audio;
}

/**
 * 确保设置 + 当前聊天播放列表已读入。若发现 script.chat_metadata 被 ST 换成了新对象
 * （漏掉 CHAT_CHANGED 的兜底），也会按切聊天处理：停止旧播放 + 读新列表。
 */
function ensureData() {
    ensureGlobalConfig();
    if (!runtime.chatLoaded || runtime.chatMetaRef !== script.chat_metadata) {
        switchToCurrentChat();
    }
    for (const type of AUDIO_TYPES) {
        const audio = runtime.audio[type];
        if (audio) applyAudioProperties(type, audio);
    }
}

// ---------------------------------------------------------------------------
// 对外状态读取（helper 的 getAudioSettings / getCurrentAudio / getAudioList 等价物）
// ---------------------------------------------------------------------------

function getAudioSettings(type) {
    if (!isAudioType(type)) return null;
    ensureData();
    return { ...ensureGlobalConfig()[type] };
}

function getCurrentAudio(type) {
    if (!isAudioType(type)) return null;
    ensureData();
    const state = runtime.states[type];
    const current = runtime.playlists[type].find((item) => item.url === state.src);
    return {
        src: state.src,
        title: current ? current.title : '',
        playing: state.playing,
        progress: state.progress,
    };
}

function getAudioList(type) {
    if (!isAudioType(type)) return [];
    ensureData();
    return clonePlaylist(runtime.playlists[type]);
}

function getState(type) {
    if (!isAudioType(type)) return null;
    ensureData();
    const config = ensureGlobalConfig();
    const channel = config[type];
    const state = runtime.states[type];
    const audio = runtime.audio[type];
    const current = runtime.playlists[type].find((item) => item.url === state.src);
    return {
        type,
        /** 总开关 */
        enabled: config.enabled,
        globalEnabled: config.enabled,
        /** 本通道的 enabled / mode / muted / volume */
        channel: { enabled: channel.enabled, mode: channel.mode, muted: channel.muted, volume: channel.volume },
        src: state.src,
        title: current ? current.title : '',
        playing: state.playing,
        actualPlaying: audio ? !audio.paused : false,
        progress: state.progress,
        currentTime: state.currentTime,
        duration: state.duration,
        error: state.error,
        playlist: clonePlaylist(runtime.playlists[type]),
    };
}

function getAllState() {
    return {
        enabled: ensureGlobalConfig().enabled,
        bgm: getState('bgm'),
        ambient: getState('ambient'),
    };
}

/** 调试/测试用：拿到模块自己创建的隐藏 audio 元素（还没播过时返回 null）。 */
function getAudioElement(type) {
    if (!isAudioType(type)) return null;
    ensureData();
    return runtime.audio[type];
}

// ---------------------------------------------------------------------------
// 对外操作（设置 / 播放 / 进度 / 播放列表）
// ---------------------------------------------------------------------------

function isEnabled() {
    return Boolean(ensureGlobalConfig().enabled);
}

function setEnabled(enabled) {
    if (enabled && !confirmTavernHelperConflict(t('tavernAudio.title'))) return false;
    const config = ensureGlobalConfig();
    const next = Boolean(enabled);
    if (config.enabled !== next) {
        config.enabled = next;
        persistSettings();
    }
    if (!next) {
        for (const type of AUDIO_TYPES) pauseTransport(type);
    }
    syncUiState();
    emitStateChanged();
    return next;
}

function setChannelEnabled(type, enabled) {
    if (!isAudioType(type)) return false;
    ensureData();
    const channel = ensureGlobalConfig()[type];
    const next = Boolean(enabled);
    if (channel.enabled !== next) {
        channel.enabled = next;
        persistSettings();
    }
    if (!next) pauseTransport(type);
    syncUiState();
    emitStateChanged();
    return next;
}

function setMode(type, mode) {
    if (!isAudioType(type) || !AUDIO_MODES.includes(mode)) return false;
    ensureData();
    const channel = ensureGlobalConfig()[type];
    if (channel.mode !== mode) {
        channel.mode = mode;
        persistSettings();
    }
    syncUiState();
    emitStateChanged();
    return true;
}

function setMuted(type, muted) {
    if (!isAudioType(type)) return false;
    ensureData();
    const channel = ensureGlobalConfig()[type];
    const next = Boolean(muted);
    channel.muted = next;
    const audio = runtime.audio[type];
    if (audio) audio.muted = next;
    persistSettings();
    syncUiState();
    return next;
}

function setVolume(type, volume) {
    if (!isAudioType(type)) return false;
    ensureData();
    const number = Number(volume);
    if (!Number.isFinite(number)) return false;
    const channel = ensureGlobalConfig()[type];
    channel.volume = clamp(number, 0, 100);
    // 与酒馆助手 store 的 watcher 对齐：调到 0 自动静音，从 0 往上调自动取消静音
    if (channel.volume > 0 && channel.muted) channel.muted = false;
    else if (channel.volume === 0 && !channel.muted) channel.muted = true;
    const audio = runtime.audio[type];
    if (audio) applyAudioProperties(type, audio);
    persistSettings();
    syncUiState();
    return true;
}

/**
 * 播放或暂停指定通道。暂停保留进度（下次播放从当前位置继续）。
 * 列表为空 / 总开关或通道关闭时不会假装播放，返回 false。
 */
function setPlaying(type, want) {
    if (!isAudioType(type)) return false;
    ensureData();
    const state = runtime.states[type];
    const config = ensureGlobalConfig();
    const channel = config[type];

    if (!want) {
        pauseTransport(type);
        syncUiState();
        return true;
    }
    if (!config.enabled || !channel.enabled) {
        syncUiState();
        return false;
    }
    const playlist = runtime.playlists[type];
    if (!playlist.length) {
        state.playing = false;
        syncUiState();
        return false;
    }
    if (!state.src || !playlist.some((item) => item.url === state.src)) {
        state.src = playlist[0].url;
        state.progress = 0;
        state.currentTime = 0;
        state.duration = 0;
    }
    const audio = ensureAudio(type);
    if (!audio) {
        state.playing = false;
        return false;
    }
    state.playing = true;
    state.error = null;
    if (audio.getAttribute('src') !== state.src) {
        state.progress = 0;
        state.currentTime = 0;
        state.duration = 0;
        audio.src = state.src;
    }
    applyAudioProperties(type, audio);
    attemptPlay(type);
    syncUiState();
    emitStateChanged();
    return true;
}

function pauseAudio(type) {
    if (!isAudioType(type)) return false;
    return setPlaying(type, false);
}

/** 在下拉里换一首：保留“正在播放”的意图；暂停状态换歌不会自动开始。 */
function selectTrack(type, url) {
    if (!isAudioType(type)) return false;
    ensureData();
    const target = typeof url === 'string' ? url : '';
    const playlist = runtime.playlists[type];
    if (!target || !playlist.some((item) => item.url === target)) return false;
    const state = runtime.states[type];
    if (target === state.src) return true;
    const wasPlaying = state.playing && canPlay(type);
    state.playToken++;
    const audio = runtime.audio[type];
    if (audio) {
        try {
            audio.pause();
        } catch {
            /* ignore */
        }
    }
    state.src = target;
    state.progress = 0;
    state.currentTime = 0;
    state.duration = 0;
    state.error = null;
    if (audio) {
        audio.src = target;
        applyAudioProperties(type, audio);
    }
    state.playing = wasPlaying;
    if (wasPlaying) attemptPlay(type);
    syncUiState();
    emitStateChanged();
    return true;
}

/** 拖动进度条：percent 为 0-100。duration 尚未加载时返回 false。 */
function seek(type, percent) {
    if (!isAudioType(type)) return false;
    ensureData();
    const value = Number(percent);
    if (!Number.isFinite(value)) return false;
    const state = runtime.states[type];
    const audio = runtime.audio[type];
    if (!audio) return false;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (!duration) return false;
    const next = clamp(value, 0, 100);
    try {
        audio.currentTime = (next / 100) * duration;
    } catch (error) {
        warn('设置播放进度失败', error);
        return false;
    }
    state.duration = duration;
    state.currentTime = audio.currentTime;
    state.progress = next;
    syncUiState();
    return true;
}

/** helper playAudio：按 title 或 url 找已有曲目（找到就改它），否则追加；然后立刻播这首。 */
function playAudio(type, audio) {
    if (!isAudioType(type) || !isObject(audio)) return false;
    ensureData();
    const url = typeof audio.url === 'string' ? audio.url.trim() : '';
    if (!url) return false;
    const title = audio.title === undefined || audio.title === null || String(audio.title).trim() === ''
        ? handleUrlToTitle(url)
        : String(audio.title).trim();
    const playlist = runtime.playlists[type];
    const existing = playlist.find((item) => item.title === title || item.url === url);
    if (existing) {
        existing.title = title;
        existing.url = url;
    } else {
        playlist.push({ title, url });
    }
    runtime.states[type].src = url;
    runtime.states[type].progress = 0;
    runtime.states[type].currentTime = 0;
    runtime.states[type].duration = 0;
    runtime.states[type].error = null;
    runtime.states[type].playing = false;
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return setPlaying(type, true);
}

function replaceAudioList(type, items) {
    if (!isAudioType(type)) return false;
    ensureData();
    runtime.playlists[type] = normalizeIncomingItems(items);
    reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return true;
}

function appendAudioList(type, items) {
    if (!isAudioType(type)) return 0;
    ensureData();
    const incoming = normalizeIncomingItems(items);
    if (!incoming.length) return 0;
    runtime.playlists[type].push(...incoming);
    reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return incoming.length;
}

/** 播放列表编辑器用的“添加一首”（已存在的 URL 不重复添加；成功会清空输入框所在的重绘）。 */
function addPlaylistItem(type, item) {
    if (!isAudioType(type) || !isObject(item)) return false;
    ensureData();
    const list = runtime.playlists[type];
    const incoming = normalizeIncomingItems([item]);
    if (!incoming.length) return false;
    const next = incoming[0];
    if (list.some((entry) => entry.url === next.url)) return false;
    list.push(next);
    reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return true;
}

function removePlaylistItem(type, index) {
    if (!isAudioType(type)) return false;
    ensureData();
    const list = runtime.playlists[type];
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return false;
    list.splice(index, 1);
    reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return true;
}

function updatePlaylistItem(type, index, patch) {
    if (!isAudioType(type) || !isObject(patch)) return false;
    ensureData();
    const list = runtime.playlists[type];
    if (!Number.isInteger(index) || index < 0 || index >= list.length) return false;
    const item = list[index];
    const nextUrl = patch.url !== undefined ? String(patch.url).trim() : item.url;
    if (!nextUrl) return false; // URL 不能清空；想删就点删除
    let nextTitle = patch.title !== undefined ? String(patch.title).trim() : item.title;
    if (!nextTitle) nextTitle = handleUrlToTitle(nextUrl);
    const urlChanged = nextUrl !== item.url;
    item.title = nextTitle;
    item.url = nextUrl;
    if (urlChanged) reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return true;
}

function movePlaylistItem(type, from, to) {
    if (!isAudioType(type)) return false;
    ensureData();
    const list = runtime.playlists[type];
    if (!Number.isInteger(from) || !Number.isInteger(to)) return false;
    if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return false;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return true;
}

/**
 * 界面“批量导入”的解析：每行 `URL` 或 `URL,标题`（与酒馆助手 PlayListImporter 的批量格式一致）。
 * 已在列表里的 URL、同一批里重复的 URL 会跳过。
 */
function importPlaylistText(type, text) {
    if (!isAudioType(type)) return 0;
    ensureData();
    const list = runtime.playlists[type];
    const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const items = [];
    for (const line of lines) {
        const comma = line.indexOf(',');
        const url = (comma >= 0 ? line.slice(0, comma) : line).trim();
        if (!url) continue;
        if (list.some((entry) => entry.url === url) || items.some((entry) => entry.url === url)) continue;
        const title = comma >= 0 ? line.slice(comma + 1).trim() : '';
        items.push({ title: title || handleUrlToTitle(url), url });
    }
    if (!items.length) return 0;
    list.push(...items);
    reconcileSource(type);
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return items.length;
}

/**
 * /audioimport 的实现：URL 字符串按英文逗号拆开，去重并跳过已在列表里的 URL；
 * play=true 时从第一个新导入的 URL 开始播放（全部重复/为空时什么都不做）。
 */
function importAudioUrls(type, rawUrls, play = true) {
    if (!isAudioType(type)) return 0;
    ensureData();
    const list = runtime.playlists[type];
    const seen = new Set();
    const urls = String(rawUrls ?? '')
        .split(',')
        .map((value) => value.trim())
        .filter((value) => {
            if (!value || seen.has(value)) return false;
            seen.add(value);
            return true;
        })
        .filter((value) => !list.some((item) => item.url === value));
    if (!urls.length) return 0;
    for (const url of urls) list.push({ title: handleUrlToTitle(url), url });
    const state = runtime.states[type];
    if (play) {
        state.src = urls[0];
        state.progress = 0;
        state.currentTime = 0;
        state.duration = 0;
        state.error = null;
        state.playing = false;
    } else {
        reconcileSource(type);
    }
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    if (play) setPlaying(type, true);
    return urls.length;
}

/** /audioselect 的实现：列表里没有就追加，然后选中并播放。 */
function selectAudio(type, url) {
    if (!isAudioType(type)) return false;
    ensureData();
    const target = typeof url === 'string' ? url.trim() : '';
    if (!target) return false;
    const list = runtime.playlists[type];
    if (!list.some((item) => item.url === target)) {
        list.push({ title: handleUrlToTitle(target), url: target });
    }
    const state = runtime.states[type];
    state.src = target;
    state.progress = 0;
    state.currentTime = 0;
    state.duration = 0;
    state.error = null;
    state.playing = false;
    persistChatPlaylists();
    refreshUiStructure();
    emitStateChanged();
    return setPlaying(type, true);
}

/** helper setAudioSettings：部分字段写入；交给 setter 走同样的开关/自动静音逻辑。 */
function setAudioSettings(type, settings) {
    if (!isAudioType(type) || !isObject(settings)) return false;
    ensureData();
    if (settings.enabled !== undefined) setChannelEnabled(type, Boolean(settings.enabled));
    if (settings.mode !== undefined) setMode(type, settings.mode);
    if (settings.muted !== undefined) setMuted(type, Boolean(settings.muted));
    if (settings.volume !== undefined) setVolume(type, settings.volume);
    return true;
}

// ---------------------------------------------------------------------------
// 设置面板 UI（原生 DOM；renderSettingsHtml 返回可插入的 HTML，bindSettingsEvents 做事件委托）
// ---------------------------------------------------------------------------

const AUDIO_STYLE = `
.stmd-audio-root{display:flex;flex-direction:column;gap:10px;font-size:.95em}
.stmd-audio-root .menu_button{flex:none;width:auto;white-space:nowrap}
.stmd-audio-global{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.stmd-audio-global label{display:flex;align-items:center;gap:6px;margin:0}
.stmd-audio-hint{opacity:.65;font-size:.85em}
.stmd-audio-channel{border:1px solid var(--SmartThemeBorderColor);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:6px}
.stmd-audio-channel-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.stmd-audio-name{display:flex;align-items:center;gap:6px;margin:0}
.stmd-audio-status{opacity:.75;font-size:.88em;max-width:65%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.stmd-audio-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.stmd-audio-row input[type=range]{flex:1;min-width:110px;margin:0;width:auto}
.stmd-audio-time{min-width:92px;text-align:right;font-variant-numeric:tabular-nums;opacity:.8;font-size:.88em;white-space:nowrap}
.stmd-audio-src{flex:1;min-width:140px;margin:0}
.stmd-audio-mode{width:auto;min-width:120px;margin:0}
.stmd-audio-mute{display:flex;align-items:center;gap:4px;margin:0;white-space:nowrap}
.stmd-audio-volume-label{min-width:2.4em;text-align:right;font-variant-numeric:tabular-nums;opacity:.8}
.stmd-audio-playlist{display:flex;flex-direction:column;gap:5px}
.stmd-audio-playlist-head{font-size:.9em;display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.stmd-audio-items{display:flex;flex-direction:column;gap:4px;max-height:240px;overflow:auto}
.stmd-audio-item{display:flex;gap:4px;align-items:center}
.stmd-audio-item input.text_pole{margin:0;flex:1;min-width:0;width:auto}
.stmd-audio-item input.stmd-audio-item-url{flex:2}
.stmd-audio-mini{flex:none;padding:2px 6px;margin:0;min-height:0;line-height:1.35}
.stmd-audio-empty{opacity:.6;font-size:.9em;padding:3px 0}
.stmd-audio-add{display:flex;gap:4px;flex-wrap:wrap}
.stmd-audio-add input{flex:1;min-width:110px;margin:0}
.stmd-audio-batch summary{cursor:pointer;font-size:.88em;opacity:.85}
.stmd-audio-batch textarea{width:100%;min-height:56px;margin:4px 0;box-sizing:border-box}
@media (max-width:600px){
  .stmd-audio-time{min-width:0}
  .stmd-audio-status{max-width:100%}
  .stmd-audio-item{flex-wrap:wrap}
  .stmd-audio-item input.text_pole{flex-basis:100%}
}
`;

function statusText(type) {
    const config = ensureGlobalConfig();
    const channel = config[type];
    const state = runtime.states[type];
    if (!config.enabled) return t('tavernAudio.status.masterOff');
    if (!channel.enabled) return t('tavernAudio.status.channelOff');
    if (state.error) return t('tavernAudio.status.error', { error: state.error });
    if (!runtime.playlists[type].length) return t('tavernAudio.status.emptyPlaylist');
    if (!state.src) return t('tavernAudio.status.noTrack');
    if (state.playing) return state.actualPlaying ? t('tavernAudio.status.playing') : t('tavernAudio.status.loading');
    return t('tavernAudio.status.paused');
}

function actionAttr(type) {
    return `data-stmd-audio-channel="${type}"`;
}

function renderChannelHtml(type) {
    const config = ensureGlobalConfig();
    const channel = config[type];
    const state = runtime.states[type];
    const playlist = runtime.playlists[type];
    const usable = Boolean(config.enabled && channel.enabled);
    const disabled = usable ? '' : ' disabled';

    const srcOptions = playlist.length
        ? playlist.map((item) => `<option value="${escapeHtml(item.url)}"${item.url === state.src ? ' selected' : ''}>${escapeHtml(item.title || item.url)}</option>`).join('')
        : `<option value="">${t('tavernAudio.playlist.emptyOption')}</option>`;
    const modeOptions = AUDIO_MODES.map((mode) => `<option value="${mode}"${mode === channel.mode ? ' selected' : ''}>${t(MODE_LABEL_KEYS[mode])}</option>`).join('');
    const itemRows = playlist.length
        ? playlist.map((item, index) => `
            <div class="stmd-audio-item" data-stmd-audio-item="${index}">
              <input type="text" class="text_pole stmd-audio-item-title" data-stmd-audio-action="item-title" data-stmd-audio-index="${index}" value="${escapeHtml(item.title)}" placeholder="${t('tavernAudio.item.titlePlaceholder')}" aria-label="${t('tavernAudio.item.titleAria')}" title="${t('tavernAudio.item.titlePlaceholder')}">
              <input type="text" class="text_pole stmd-audio-item-url" data-stmd-audio-action="item-url" data-stmd-audio-index="${index}" value="${escapeHtml(item.url)}" placeholder="${t('tavernAudio.item.urlPlaceholder')}" aria-label="${t('tavernAudio.item.urlAria')}" title="${t('tavernAudio.item.urlTitle')}">
              <button type="button" class="menu_button stmd-audio-mini" data-stmd-audio-action="item-up" data-stmd-audio-index="${index}"${index === 0 ? ' disabled' : ''} title="${t('tavernAudio.item.moveUp')}" aria-label="${t('tavernAudio.item.moveUp')}">↑</button>
              <button type="button" class="menu_button stmd-audio-mini" data-stmd-audio-action="item-down" data-stmd-audio-index="${index}"${index === playlist.length - 1 ? ' disabled' : ''} title="${t('tavernAudio.item.moveDown')}" aria-label="${t('tavernAudio.item.moveDown')}">↓</button>
              <button type="button" class="menu_button stmd-audio-mini" data-stmd-audio-action="item-play" data-stmd-audio-index="${index}" title="${t('tavernAudio.item.playThis')}" aria-label="${t('tavernAudio.item.playThis')}">▶</button>
              <button type="button" class="menu_button stmd-audio-mini" data-stmd-audio-action="item-delete" data-stmd-audio-index="${index}" title="${t('tavernAudio.item.delete')}" aria-label="${t('tavernAudio.item.delete')}">✕</button>
            </div>`).join('')
        : `<div class="stmd-audio-empty">${t('tavernAudio.emptyPlaylist')}</div>`;

    return `<section class="stmd-audio-channel" ${actionAttr(type)}>
      <div class="stmd-audio-channel-head">
        <label class="stmd-audio-name"><input type="checkbox" data-stmd-audio-action="channel-enabled"${channel.enabled ? ' checked' : ''}> <strong>${t(CHANNEL_LABEL_KEYS[type])}</strong></label>
        <span class="stmd-audio-status" data-stmd-audio-status>${escapeHtml(statusText(type))}</span>
      </div>
      <div class="stmd-audio-row">
        <button type="button" class="menu_button stmd-audio-play" data-stmd-audio-action="toggle-play"${disabled}>${state.playing ? t('tavernAudio.pauseButton') : t('tavernAudio.playButton')}</button>
        <input type="range" class="stmd-audio-progress" data-stmd-audio-action="progress" min="0" max="100" step="0.1" value="${Math.round(state.progress * 10) / 10}" aria-label="${t(ARIA_KEYS[type].progress)}"${disabled}>
        <span class="stmd-audio-time" data-stmd-audio-time>${formatTime(state.currentTime)} / ${formatTime(state.duration)}</span>
      </div>
      <div class="stmd-audio-row">
        <select class="text_pole stmd-audio-src" data-stmd-audio-action="src" aria-label="${t(ARIA_KEYS[type].current)}"${disabled}>${srcOptions}</select>
        <select class="text_pole stmd-audio-mode" data-stmd-audio-action="mode" aria-label="${t(ARIA_KEYS[type].mode)}"${disabled}>${modeOptions}</select>
      </div>
      <div class="stmd-audio-row">
        <label class="stmd-audio-mute"><input type="checkbox" data-stmd-audio-action="muted"${channel.muted ? ' checked' : ''}${disabled}> ${t('tavernAudio.mute')}</label>
        <input type="range" class="stmd-audio-volume" data-stmd-audio-action="volume" min="0" max="100" step="1" value="${Math.round(channel.volume)}" aria-label="${t(ARIA_KEYS[type].volume)}"${disabled}>
        <span class="stmd-audio-volume-label" data-stmd-audio-volume-label>${Math.round(channel.volume)}</span>
      </div>
      <div class="stmd-audio-playlist" data-stmd-audio-playlist>
        <div class="stmd-audio-playlist-head">${t('tavernAudio.playlistHeader', { count: `<span data-stmd-audio-count>${playlist.length}</span>` })} <span class="stmd-audio-hint">${t('tavernAudio.playlistEditHint')}</span></div>
        <div class="stmd-audio-items">${itemRows}</div>
        <div class="stmd-audio-add">
          <input type="text" class="text_pole" data-stmd-audio-new="title" placeholder="${t('tavernAudio.newTitlePlaceholder')}" aria-label="${t('tavernAudio.newTitleAria')}">
          <input type="text" class="text_pole" data-stmd-audio-new="url" placeholder="${t('tavernAudio.item.urlPlaceholder')}" aria-label="${t('tavernAudio.newUrlAria')}">
          <button type="button" class="menu_button" data-stmd-audio-action="item-add">${t('tavernAudio.add')}</button>
        </div>
        <details class="stmd-audio-batch">
          <summary>${t('tavernAudio.bulkImport')}</summary>
          <textarea class="text_pole" data-stmd-audio-batch rows="3" placeholder="${t('tavernAudio.batchPlaceholder')}"></textarea>
          <button type="button" class="menu_button" data-stmd-audio-action="batch-import">${t('tavernAudio.import')}</button>
        </details>
      </div>
    </section>`;
}

/** 返回可插入「小美化集」设置面板的 HTML 字符串（含一段尽量小的 scoped 样式）。 */
function renderSettingsHtml(options = {}) {
    ensureData();
    const totalChecked = isEnabled() ? ' checked' : '';
    const showGlobal = options.showGlobal !== false;
    return `<div class="stmd-audio-root" data-stmd-audio-root>
      <style>${AUDIO_STYLE}</style>
      ${showGlobal ? `
      <div class="stmd-audio-global">
        <label><input type="checkbox" data-stmd-audio-action="toggle-enabled"${totalChecked}> <strong>${t('tavernAudio.masterSwitch')}</strong></label>
        <span class="stmd-audio-hint">${t('tavernAudio.masterHint')}</span>
      </div>
      ` : ''}
      ${renderChannelHtml('bgm')}
      ${renderChannelHtml('ambient')}
    </div>`;
}

function refreshUiStructure() {
    if (typeof document === 'undefined') return;
    const sections = document.querySelectorAll('[data-stmd-audio-channel]');
    for (const section of sections) {
        const type = section.getAttribute('data-stmd-audio-channel');
        if (!isAudioType(type)) continue;
        try {
            section.outerHTML = renderChannelHtml(type);
        } catch {
            /* 面板 DOM 被移除/更换时忽略 */
        }
    }
    syncUiState();
}

function syncUiState() {
    if (typeof document === 'undefined') return;
    const config = ensureGlobalConfig();
    const roots = document.querySelectorAll('[data-stmd-audio-root]');
    for (const root of roots) {
        const total = root.querySelector('[data-stmd-audio-action="toggle-enabled"]');
        if (total) total.checked = Boolean(config.enabled);
        for (const type of AUDIO_TYPES) {
            const section = root.querySelector(`[data-stmd-audio-channel="${type}"]`);
            if (!section) continue;
            const channel = config[type];
            const state = runtime.states[type];
            const usable = Boolean(config.enabled && channel.enabled);
            const find = (selector) => section.querySelector(selector);

            const channelToggle = find('[data-stmd-audio-action="channel-enabled"]');
            if (channelToggle) channelToggle.checked = Boolean(channel.enabled);

            const status = find('[data-stmd-audio-status]');
            if (status) status.textContent = statusText(type);

            const playButton = find('[data-stmd-audio-action="toggle-play"]');
            if (playButton) {
                playButton.disabled = !usable;
                playButton.textContent = state.playing ? t('tavernAudio.pauseButton') : t('tavernAudio.playButton');
            }
            const progress = find('[data-stmd-audio-action="progress"]');
            if (progress) {
                progress.disabled = !usable;
                if (document.activeElement !== progress || !(Number(progress.value) === Number(progress.value) && Math.abs(Number(progress.value) - state.progress) < 0.05)) {
                    progress.value = String(Math.round(state.progress * 10) / 10);
                }
            }
            const time = find('[data-stmd-audio-time]');
            if (time) time.textContent = `${formatTime(state.currentTime)} / ${formatTime(state.duration)}`;

            const srcSelect = find('[data-stmd-audio-action="src"]');
            if (srcSelect) {
                srcSelect.disabled = !usable;
                if (srcSelect.value !== state.src) srcSelect.value = state.src;
            }
            const modeSelect = find('[data-stmd-audio-action="mode"]');
            if (modeSelect) {
                modeSelect.disabled = !usable;
                if (modeSelect.value !== channel.mode) modeSelect.value = channel.mode;
            }
            const mute = find('[data-stmd-audio-action="muted"]');
            if (mute) {
                mute.disabled = !usable;
                mute.checked = Boolean(channel.muted);
            }
            const volume = find('[data-stmd-audio-action="volume"]');
            if (volume) {
                volume.disabled = !usable;
                if (document.activeElement !== volume) volume.value = String(Math.round(channel.volume));
            }
            const volumeLabel = find('[data-stmd-audio-volume-label]');
            if (volumeLabel) volumeLabel.textContent = String(Math.round(channel.volume));
            const count = find('[data-stmd-audio-count]');
            if (count) count.textContent = String(runtime.playlists[type].length);
        }
    }
}

function emitStateChanged() {
    if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
    try {
        document.dispatchEvent(new CustomEvent('stmd:audio-state', { detail: { bgm: getState('bgm'), ambient: getState('ambient') } }));
    } catch {
        /* ignore */
    }
}

function handleActionClick(element) {
    const action = element.getAttribute('data-stmd-audio-action');
    const type = element.closest('[data-stmd-audio-channel]')?.getAttribute('data-stmd-audio-channel');
    if (!isAudioType(type)) return;
    switch (action) {
        case 'toggle-play': {
            setPlaying(type, !runtime.states[type].playing);
            break;
        }
        case 'item-add': {
            const section = element.closest('[data-stmd-audio-channel]');
            const titleInput = section?.querySelector('[data-stmd-audio-new="title"]');
            const urlInput = section?.querySelector('[data-stmd-audio-new="url"]');
            const url = (urlInput?.value || '').trim();
            if (!url) {
                urlInput?.focus();
                return;
            }
            const title = (titleInput?.value || '').trim();
            addPlaylistItem(type, { title, url });
            break;
        }
        case 'batch-import': {
            const section = element.closest('[data-stmd-audio-channel]');
            const textarea = section?.querySelector('[data-stmd-audio-batch]');
            if (textarea) importPlaylistText(type, textarea.value);
            break;
        }
        case 'item-delete': {
            removePlaylistItem(type, Number(element.getAttribute('data-stmd-audio-index')));
            break;
        }
        case 'item-up': {
            const index = Number(element.getAttribute('data-stmd-audio-index'));
            movePlaylistItem(type, index, index - 1);
            break;
        }
        case 'item-down': {
            const index = Number(element.getAttribute('data-stmd-audio-index'));
            movePlaylistItem(type, index, index + 1);
            break;
        }
        case 'item-play': {
            const index = Number(element.getAttribute('data-stmd-audio-index'));
            const item = runtime.playlists[type][index];
            if (item) {
                if (runtime.states[type].src !== item.url) selectTrack(type, item.url);
                setPlaying(type, true);
            }
            break;
        }
        default:
            break;
    }
}

function handleRangeInput(element) {
    const action = element.getAttribute('data-stmd-audio-action');
    const type = element.closest('[data-stmd-audio-channel]')?.getAttribute('data-stmd-audio-channel');
    if (!isAudioType(type)) return;
    if (action === 'volume') setVolume(type, Number(element.value));
    else if (action === 'progress') seek(type, Number(element.value));
}

function handleActionChange(element) {
    const action = element.getAttribute('data-stmd-audio-action');
    const type = element.closest('[data-stmd-audio-channel]')?.getAttribute('data-stmd-audio-channel');
    switch (action) {
        case 'toggle-enabled': {
            setEnabled(Boolean(element.checked));
            break;
        }
        case 'channel-enabled': {
            if (isAudioType(type)) setChannelEnabled(type, Boolean(element.checked));
            break;
        }
        case 'muted': {
            if (isAudioType(type)) setMuted(type, Boolean(element.checked));
            break;
        }
        case 'mode': {
            if (isAudioType(type)) setMode(type, element.value);
            break;
        }
        case 'src': {
            if (isAudioType(type)) selectTrack(type, element.value);
            break;
        }
        case 'volume':
        case 'progress': {
            handleRangeInput(element);
            break;
        }
        case 'item-title': {
            if (!isAudioType(type)) break;
            const index = Number(element.getAttribute('data-stmd-audio-index'));
            const ok = updatePlaylistItem(type, index, { title: element.value });
            if (!ok) refreshUiStructure();
            break;
        }
        case 'item-url': {
            if (!isAudioType(type)) break;
            const index = Number(element.getAttribute('data-stmd-audio-index'));
            const ok = updatePlaylistItem(type, index, { url: element.value });
            if (!ok) refreshUiStructure();
            break;
        }
        default:
            break;
    }
}

function onSettingsEvent(event) {
    const rawTarget = event.target;
    const target = rawTarget && typeof rawTarget.closest === 'function'
        ? rawTarget
        : rawTarget?.parentElement && typeof rawTarget.parentElement.closest === 'function'
            ? rawTarget.parentElement
            : null;
    if (!target) return;
    const element = target.closest('[data-stmd-audio-action]');
    if (!element) return;
    if (event.type === 'click') handleActionClick(element);
    else if (event.type === 'input') {
        const action = element.getAttribute('data-stmd-audio-action');
        if (action === 'volume' || action === 'progress') handleRangeInput(element);
    } else if (event.type === 'change') handleActionChange(element);
}

/**
 * 绑定设置面板事件（事件委托，一个根节点只绑一次）。关闭/卸载时调用 unbindSettingsEvents 或 dispose。
 * 多次调用安全；传入的 root 可以是 document 或某个容器元素。
 */
function bindSettingsEvents(root = document) {
    if (!root || typeof root.addEventListener !== 'function') return false;
    if (runtime.boundRoots.some((entry) => entry.root === root)) return false;
    root.addEventListener('click', onSettingsEvent);
    root.addEventListener('input', onSettingsEvent);
    root.addEventListener('change', onSettingsEvent);
    runtime.boundRoots.push({ root, handler: onSettingsEvent });
    return true;
}

function unbindSettingsEvents(root) {
    const entries = runtime.boundRoots;
    for (let i = entries.length - 1; i >= 0; i--) {
        if (root !== undefined && entries[i].root !== root) continue;
        const { root: target, handler } = entries[i];
        try {
            target.removeEventListener('click', handler);
            target.removeEventListener('input', handler);
            target.removeEventListener('change', handler);
        } catch {
            /* ignore */
        }
        entries.splice(i, 1);
    }
}

// ---------------------------------------------------------------------------
// 斜杠命令：/audioenable /audioplay /audioselect /audioimport /audiomode
// ---------------------------------------------------------------------------

function parseBool(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    const text = String(value).trim().toLowerCase();
    if (['true', '1', 'on', 'yes', 'y'].includes(text)) return true;
    if (['false', '0', 'off', 'no', 'n'].includes(text)) return false;
    return fallback;
}

function parseTypeArg(args) {
    const value = args && args.type;
    const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return AUDIO_TYPES.includes(text) ? text : null;
}

/** 未命名的 URL 参数，或（酒馆助手帮助里示例误用的）命名参数 url=... 都接受。 */
function getUrlArgument(args, url) {
    if (typeof url === 'string' && url.trim()) return url.trim();
    if (args && typeof args.url === 'string' && args.url.trim()) return args.url.trim();
    return '';
}

function slashAudioEnable(args = {}) {
    const type = parseTypeArg(args);
    if (!type) {
        warn('Invalid arguments for /audioenable command');
        return '';
    }
    setChannelEnabled(type, parseBool(args.state, true));
    return '';
}

function slashAudioPlay(args = {}) {
    const type = parseTypeArg(args);
    if (!type) {
        warn('Invalid arguments for /audioplay command');
        return '';
    }
    setPlaying(type, parseBool(args.play, true));
    return '';
}

function slashAudioMode(args = {}) {
    const type = parseTypeArg(args);
    const mode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : '';
    const map = {
        single: 'repeat_one',
        repeat: 'repeat_all',
        random: 'shuffle',
        stop: 'play_one_and_stop',
    };
    if (!type || !map[mode]) {
        warn('Invalid arguments for /audiomode command');
        return '';
    }
    setMode(type, map[mode]);
    return '';
}

function slashAudioImport(args = {}, url = '') {
    const type = parseTypeArg(args);
    if (!type) {
        warn('Invalid arguments for /audioimport command');
        return '';
    }
    const rawUrls = getUrlArgument(args, url);
    if (!rawUrls) {
        warn('Invalid or empty URLs provided for /audioimport command');
        return '';
    }
    const count = importAudioUrls(type, rawUrls, parseBool(args.play, true));
    if (!count) {
        warn('Invalid or empty URLs provided for /audioimport command');
    }
    return '';
}

function slashAudioSelect(args = {}, url = '') {
    const type = parseTypeArg(args);
    const target = getUrlArgument(args, url);
    if (!type) {
        warn('Invalid arguments for /audioselect command');
        return '';
    }
    if (!target) {
        warn('Missing URL for /audioselect command');
        return '';
    }
    selectAudio(type, target);
    return '';
}

function makeTypeArgument(description) {
    return SlashCommandNamedArgument.fromProps({
        name: 'type',
        description,
        typeList: [ARGUMENT_TYPE.STRING],
        isRequired: true,
        enumList: [
            new SlashCommandEnumValue('bgm', t('tavernAudio.channel.bgm'), 'enum'),
            new SlashCommandEnumValue('ambient', t('tavernAudio.channel.ambient'), 'enum'),
        ],
    });
}

function buildSlashCommands() {
    return [
        SlashCommand.fromProps({
            name: 'audioenable',
            callback: slashAudioEnable,
            namedArgumentList: [
                makeTypeArgument(t('tavernAudio.slash.typeToggleDesc')),
                SlashCommandNamedArgument.fromProps({
                    name: 'state',
                    description: t('tavernAudio.slash.stateDesc'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                    defaultValue: 'true',
                    enumList: [
                        new SlashCommandEnumValue('true', t('tavernAudio.slash.on'), 'enum'),
                        new SlashCommandEnumValue('false', t('tavernAudio.slash.off'), 'enum'),
                    ],
                }),
            ],
            helpString: t('tavernAudio.slash.helpEnable'),
            returns: t('tavernAudio.slash.returnsEmpty'),
        }),
        SlashCommand.fromProps({
            name: 'audioplay',
            callback: slashAudioPlay,
            namedArgumentList: [
                makeTypeArgument(t('tavernAudio.slash.typeControlDesc')),
                SlashCommandNamedArgument.fromProps({
                    name: 'play',
                    description: t('tavernAudio.slash.playDesc'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                    defaultValue: 'true',
                    enumList: [
                        new SlashCommandEnumValue('true', t('tavernAudio.slash.enumPlay'), 'enum'),
                        new SlashCommandEnumValue('false', t('tavernAudio.slash.enumPause'), 'enum'),
                    ],
                }),
            ],
            helpString: t('tavernAudio.slash.helpPlay'),
            returns: t('tavernAudio.slash.returnsEmpty'),
        }),
        SlashCommand.fromProps({
            name: 'audioselect',
            callback: slashAudioSelect,
            namedArgumentList: [makeTypeArgument(t('tavernAudio.slash.typeSelectDesc'))],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: t('tavernAudio.item.urlPlaceholder'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                }),
            ],
            helpString: t('tavernAudio.slash.helpSelect'),
            returns: t('tavernAudio.slash.returnsEmpty'),
        }),
        SlashCommand.fromProps({
            name: 'audioimport',
            callback: slashAudioImport,
            namedArgumentList: [
                makeTypeArgument(t('tavernAudio.slash.typeImportDesc')),
                SlashCommandNamedArgument.fromProps({
                    name: 'play',
                    description: t('tavernAudio.slash.importPlayDesc'),
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    isRequired: false,
                    defaultValue: 'true',
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: t('tavernAudio.slash.importUrlsDesc'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                }),
            ],
            helpString: t('tavernAudio.slash.helpImport'),
            returns: t('tavernAudio.slash.returnsEmpty'),
        }),
        SlashCommand.fromProps({
            name: 'audiomode',
            callback: slashAudioMode,
            namedArgumentList: [
                makeTypeArgument(t('tavernAudio.slash.typeControlDesc')),
                SlashCommandNamedArgument.fromProps({
                    name: 'mode',
                    description: t('tavernAudio.slash.modeDesc'),
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                    enumList: [
                        new SlashCommandEnumValue('repeat', t('tavernAudio.slash.modeRepeat'), 'enum'),
                        new SlashCommandEnumValue('random', t('tavernAudio.slash.modeRandom'), 'enum'),
                        new SlashCommandEnumValue('single', t('tavernAudio.slash.modeSingle'), 'enum'),
                        new SlashCommandEnumValue('stop', t('tavernAudio.slash.modeStop'), 'enum'),
                    ],
                }),
            ],
            helpString: t('tavernAudio.slash.helpMode'),
            returns: t('tavernAudio.slash.returnsEmpty'),
        }),
    ];
}

function installSlashCommands() {
    for (const command of buildSlashCommands()) {
        const current = SlashCommandParser.commands?.[command.name];
        if (current && current === runtime.commands.get(command.name)) continue; // 已经是本模块这一版
        // 记住被我们覆盖的旧命令（可能是酒馆助手注册的），dispose 时还原，方便共存/测试
        runtime.commandBackups.set(command.name, current ?? null);
        SlashCommandParser.addCommandObject(command);
        runtime.commands.set(command.name, command);
    }
    return runtime.commands.size;
}

function removeSlashCommands() {
    const commands = SlashCommandParser.commands || {};
    for (const [name, command] of Array.from(runtime.commands.entries())) {
        if (commands[name] === command) {
            const previous = runtime.commandBackups.get(name);
            if (previous) commands[name] = previous;
            else delete commands[name];
        }
    }
    runtime.commands.clear();
    runtime.commandBackups.clear();
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------

function attachRuntimeListeners() {
    if (runtime.runtimeAttached) return;
    const eventSource = script.eventSource;
    const eventTypes = script.event_types;
    if (!eventSource || typeof eventSource.on !== 'function' || !eventTypes || !eventTypes.CHAT_CHANGED) return;
    runtime.chatHandler = () => {
        switchToCurrentChat();
    };
    eventSource.on(eventTypes.CHAT_CHANGED, runtime.chatHandler);
    runtime.runtimeAttached = true;
}

function detachRuntimeListeners() {
    if (!runtime.chatHandler) return;
    const eventSource = script.eventSource;
    try {
        if (eventSource && typeof eventSource.off === 'function') eventSource.off(script.event_types.CHAT_CHANGED, runtime.chatHandler);
        else if (eventSource && typeof eventSource.removeListener === 'function') eventSource.removeListener(script.event_types.CHAT_CHANGED, runtime.chatHandler);
    } catch (error) {
        warn('解绑 CHAT_CHANGED 失败', error);
    }
    runtime.chatHandler = null;
    runtime.runtimeAttached = false;
}

/**
 * 初始化入口：读取/迁移设置与当前聊天播放列表、监听切聊天、注册 5 条斜杠命令。
 * 幂等；在 script.js 顶层/初始化阶段调用都行（内部不会在 import 时碰 DOM 或 ST 导入）。
 */
function init() {
    ensureData();
    attachRuntimeListeners();
    installSlashCommands();
    return true;
}

/**
 * 关闭/卸载：暂停并释放两个 audio 元素、解绑 CHAT_CHANGED、解绑所有设置面板事件、
 * 撤销本模块注册的斜杠命令（若被本模块覆盖的是别的命令则还原它）。不改动已保存的设置/列表。
 */
function dispose() {
    for (const type of AUDIO_TYPES) {
        pauseTransport(type);
        detachAudioSource(type);
        runtime.audio[type] = null;
        runtime.states[type] = makeAudioState();
    }
    detachRuntimeListeners();
    unbindSettingsEvents();
    removeSlashCommands();
    runtime.chatLoaded = false;
    runtime.chatMetaRef = null;
    runtime.playlists = { bgm: [], ambient: [] };
    return true;
}

export const TavernAudio = {
    init,
    dispose,

    isEnabled,
    setEnabled,

    getState,
    getAllState,
    getAudioSettings,
    getCurrentAudio,
    getAudioList,
    getAudioElement,

    setChannelEnabled,
    setMode,
    setMuted,
    setVolume,
    setPlaying,
    seek,
    selectTrack,
    pauseAudio,
    playAudio,
    selectAudio,
    importAudioUrls,
    replaceAudioList,
    appendAudioList,
    addPlaylistItem,
    removePlaylistItem,
    updatePlaylistItem,
    movePlaylistItem,
    importPlaylistText,
    setAudioSettings,

    renderSettingsHtml,
    bindSettingsEvents,
    unbindSettingsEvents,

    installSlashCommands,
    removeSlashCommands,

    /** 供测试/其他模块引用的常量 */
    TYPES: AUDIO_TYPES.slice(),
    MODES: AUDIO_MODES.slice(),
};

export default TavernAudio;
