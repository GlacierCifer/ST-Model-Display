/**
 * 后台生成恢复：把生成请求转到插件代理（服务端同时存一份缓存），
 * 页面被切后台/被系统冻结/连接被拆掉后，回来时按 id 取回这段时间生成的内容。
 *
 * 架构（和 AI-HUB 那类「服务端持有记录、客户端只是连接端」的做法一致）：
 *   - 服务端只负责让生成跑完并把结果缓存下来（落盘，默认 7 天）；**绝不写聊天文件**。
 *   - 聊天文件仍然只由酒馆（浏览器）写：回来时用酒馆自己的收尾流程
 *     cleanUpMessage → saveReply → MESSAGE_RECEIVED / CHARACTER_MESSAGE_RENDERED → 保存。
 *   - 前端按捕获里的「生成类型 + 锚点」（锚定的是哪一轮、哪条消息）判断能不能放回原位；
 *     放不回去就交给用户选（追加到末尾 / 以后再说 / 丢弃），不静默合并。
 *   - 写成功、或用户丢弃后才通知服务端删掉捕获（ack）；没确认前保留。
 *
 * 支持：普通回复 / 重新生成 / 滑动（swipe）/ 继续（continue），文本补全与聊天补全都走这里；
 * quiet（摘要等内部调用）与代拟（impersonate）保持原样，不接管。
 */
import { Backend } from './Backend.js';
import { FeatureHost } from './FeatureHost.js';
import {
    readPending, writePending, consumePending, markRecovered, alreadyRecovered,
    genRuntime, pendingForChat, noteGenerationStarted, noteGenerationEnded,
} from './GenState.js';
import {
    recordDiagnostic, initDiagnostics, exportDiagnostics as exportDiagnosticsFile,
} from './ResumeDiag.js';
import {
    showStage, hideStage, finishStage, unmountStage, setStageGate, getStageState,
    stageDisplayEnabled, onStageDisplayChange,
} from './ResumeStage.js';
import { t } from './shared/messages.js';

const GEN_RE = /\/api\/backends\/(chat-completions|text-completions)\/generate/;
const ENABLED_KEY = 'stmd.genproxy.enabled';
const RECOVER_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const PLUGIN_BASE = '/api/plugins/tavern-tools';
const PROXY = `${PLUGIN_BASE}/gen-proxy`;
/**
 * 0.8.131 起后端支持 `x-tt-proxy-safe-retry` 安全重试头与 `stmdGenFinal` 完成标记；
 * 更老的后端不接管（避免「代理错误就直连重发」的二次模型调用）。
 */
const MIN_BACKEND = '0.8.131';
const MAIN_TYPES = new Set(['normal', 'regenerate', 'swipe', 'continue']);
/**
 * 本页启动时刻（模块加载）。startedAt 早于它的捕获是上次页面退出/重启前遗留的后台生成，
 * 用来在冷启动时显示“正在取回结果…”并补一条“已取回”完成通知；本页内新开始的生成不算。
 */
export const BOOT_AT = Date.now();

let installed = false;
let recoverTimer = null;
/** 连续「服务端还在生成 / 忙」的轮询次数：指数退避上限 2^2 倍，成功收尾后清零。 */
let recoverMisses = 0;
const RECOVER_BASE_MS = 2000;
const RECOVER_MAX_MS = 10000;
const RECOVER_BACKOFF_CAP = 2;
const RECOVER_JITTER_MS = 500;
/** 服务端已结束、前端却还停在“生成中”超过这么久，就不再等本地流，直接停掉并写回。 */
const STUCK_AFTER_MS = 20000;
/** 本页身份：写回认领（claim）用；只在本页有效，刷新后换新。 */
const CLIENT_ID = (() => {
    try {
        if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch { /* 非安全上下文 */ }
    return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
})();
/** 用户选了「以后再说」的捕获：本次页面内不再自动追问（刷新/换设备会再问）。 */
const deferred = new Set();
/** 已经弹过冲突选择的捕获；id → 弹出时间。提示条 120 秒自动消失，之后要再给一次处理入口。 */
const conflictAsked = new Map();
const CONFLICT_REASK_MS = 120000;

/**
 * 已「正常读完」的生成 id：流式响应正常结束 / 原始字节续流读到结束哨兵时记录。
 * MESSAGE_RECEIVED 时据此给消息打 `extra.stmdGenFinal = true`（在酒馆保存前写入），
 * 后端据此把「格式化后正文变短」的消息也认成完整回复，不会误判成半截。
 * 只保留最近几条并带 TTL，避免页面长时间开着一直积累。
 */
const finalStreamIds = new Map();
const FINAL_ID_TTL_MS = 10 * 60 * 1000;
const FINAL_ID_KEEP = 20;

function noteStreamFinal(id) {
    if (!id) return;
    finalStreamIds.set(String(id), Date.now());
    while (finalStreamIds.size > FINAL_ID_KEEP) {
        const oldest = finalStreamIds.keys().next().value;
        finalStreamIds.delete(oldest);
    }
    try {
        const pending = readPending();
        const meta = pending && String(pending.id) === String(id) ? (pending.meta || {}) : {};
        recordDiagnostic('stream-final', {
            id: String(id),
            type: pending?.type || '',
            index: Number.isInteger(Number(meta.index)) ? Number(meta.index) : undefined,
            phase: 'stream',
            decision: 'final',
            reason: 'stream-complete',
            ok: true,
        });
    } catch { /* 诊断失败不影响完成标记 */ }
}

function isStreamFinal(id) {
    if (!id) return false;
    const key = String(id);
    const at = finalStreamIds.get(key);
    if (!at) return false;
    if (Date.now() - at > FINAL_ID_TTL_MS) {
        finalStreamIds.delete(key);
        return false;
    }
    return true;
}

/**
 * recover 决策诊断：同一条捕获反复走同一条等待分支（2s 轮询）时只记一次，
 * 状态/决策变化（wait → ack / conflict / write-fail 等）才再记，避免日志风暴。
 */
const recoverLogSeen = new Map();
function logRecoverDecision(item, decision, fields = {}) {
    try {
        const id = String(item?.id || '');
        const signature = [
            decision,
            fields.reason || '',
            fields.complete,
            fields.hasLocal,
            fields.generating,
            fields.backendCommitted,
            fields.ok,
        ].join('|');
        const at = Date.now();
        const prev = recoverLogSeen.get(id);
        if (prev && prev.signature === signature && at - prev.at < 60000) return;
        if (recoverLogSeen.size > 200 && !recoverLogSeen.has(id)) {
            const oldest = recoverLogSeen.keys().next().value;
            recoverLogSeen.delete(oldest);
        }
        recoverLogSeen.set(id, { signature, at });
        recordDiagnostic('recover', {
            id,
            type: item?.meta?.type || item?.type || '',
            index: Number.isInteger(Number(item?.meta?.index)) ? Number(item.meta.index) : undefined,
            backendCommitted: Boolean(item?.backendCommitted),
            ...fields,
            decision,
        });
    } catch { /* 诊断绝不能影响恢复 */ }
}

/**
 * 停止后的按钮兜底：组装提示词阶段被切后台冻结、请求从未发出时，ST 的停止只隐藏停止按钮，
 * 发送按钮要等外层 Generate Promise 的 unblockGeneration() 才恢复；请求没发出时那一刻可能迟迟不来。
 * 给 1.5 秒宽限：届时 body[data-generating] 仍为 true 且没有任何服务器捕获（pending 为空），
 * 才调用酒馆自己的 activateSendButtons() 恢复发送按钮并收起阶段条。
 * pending 存在时绝不抢：那是真实的后台生成，继续交给 stopServer/watchdog/recover。
 */
export const STOP_SAFETY_MS = 1500;
let stopSafetyTimer = 0;

function clearStopSafetyTimer() {
    if (!stopSafetyTimer) return;
    try { clearTimeout(stopSafetyTimer); } catch { /* ignore */ }
    stopSafetyTimer = 0;
}

function scheduleStopSafety() {
    clearStopSafetyTimer();
    if (!enabled()) return;
    if (typeof setTimeout !== 'function') return;
    stopSafetyTimer = setTimeout(() => {
        stopSafetyTimer = 0;
        void (async () => {
            try {
                if (!enabled()) return;
                let stillGenerating = false;
                try { stillGenerating = Boolean(document?.body?.dataset?.generating); } catch { stillGenerating = false; }
                if (!stillGenerating) return;
                // 有 pending = 有服务器捕获（真实生成/恢复中），不能抢走恢复流程。
                if (readPending()) return;
                let ctx = null;
                try { ctx = SillyTavern.getContext(); } catch { ctx = null; }
                let st = null;
                try { st = await loadSTModule(); } catch { st = null; }
                // 加载酒馆模块期间可能已经恢复/开始新一轮：再确认一次，避免误伤正常生成。
                if (!enabled()) return;
                try { stillGenerating = Boolean(document?.body?.dataset?.generating); } catch { stillGenerating = false; }
                if (!stillGenerating) return;
                if (readPending()) return;
                // 旧版 ST 的 activateSendButtons() 不清 is_send_press，先补一下；新版有就调用，没有也无妨。
                try { st?.setSendButtonState?.(false); } catch { /* ignore */ }
                try { ctx?.activateSendButtons?.(); } catch { /* ignore */ }
                hideStage();
            } catch { /* 兜底失败不能抛 */ }
        })();
    }, STOP_SAFETY_MS);
    try { /** @type {any} */ (stopSafetyTimer).unref?.(); } catch { /* ignore */ }
}

/**
 * “捕获确认”轻量轮询：代理响应头可能很慢，但后端 gen-proxy 开始就会创建捕获。
 * showStage('sending') 后每 ~500ms 问一次 /generation/get?id=&light=1，最多约 8 秒；
 * 只有 ok:true && status==='running' 才切 {{char}}正在输入…并记 generation-received。
 * 代理响应 resolve/reject、停止、卸载时立刻停止；回调里会再次确认仍处于 sending 且未 aborted。
 */
export const CAPTURE_POLL_FIRST_MS = 500;
export const CAPTURE_POLL_INTERVAL_MS = 500;
export const CAPTURE_POLL_MAX_ATTEMPTS = 16;
export const CAPTURE_POLL_MAX_MS = 9000;
let capturePoll = null;

// 面板里关掉“显示生成阶段”时立刻停掉捕获确认轮询，不等下一次定时器醒来。
// 恢复本身（代理捕获/续流/写回）不受显示开关影响。
onStageDisplayChange((on) => { if (!on) stopCapturePoll(); });

function stopCapturePoll() {
    const poll = capturePoll;
    capturePoll = null;
    if (!poll) return;
    poll.stopped = true;
    if (poll.timer) {
        try { clearTimeout(poll.timer); } catch { /* ignore */ }
        poll.timer = 0;
    }
}

function capturePollValid(poll) {
    if (!poll || poll.stopped || capturePoll !== poll) return false;
    if (poll.streamAbort?.signal?.aborted || poll.outerSignal?.aborted) return false;
    if (!enabled()) return false;
    if (!stageDisplayEnabled()) return false;
    try {
        return getStageState().phase === 'sending';
    } catch {
        return false;
    }
}

function scheduleCapturePoll(poll, delay) {
    if (!capturePollValid(poll)) {
        if (capturePoll === poll) stopCapturePoll();
        return;
    }
    if (typeof setTimeout !== 'function') return;
    if (Date.now() - poll.startedAt >= CAPTURE_POLL_MAX_MS) {
        stopCapturePoll();
        return;
    }
    poll.timer = setTimeout(() => {
        poll.timer = 0;
        void runCapturePoll(poll);
    }, delay);
    try { /** @type {any} */ (poll.timer).unref?.(); } catch { /* ignore */ }
}

async function runCapturePoll(poll) {
    if (!capturePollValid(poll)) {
        if (capturePoll === poll) stopCapturePoll();
        return;
    }
    if (Date.now() - poll.startedAt >= CAPTURE_POLL_MAX_MS) {
        stopCapturePoll();
        return;
    }
    const attempt = poll.attempts + 1;
    try {
        const headers = await getHeaders();
        if (!capturePollValid(poll)) return;
        const response = await fetchWithTimeout(
            `${PLUGIN_BASE}/generation/get?id=${encodeURIComponent(poll.id)}&light=1`,
            { headers },
            5000,
        );
        if (!capturePollValid(poll)) return;
        if (response.ok) {
            const data = await response.json().catch(() => null);
            if (!capturePollValid(poll)) return;
            if (data?.ok === true && data.status === 'running') {
                // 服务端已确认接管：记下这条捕获。客户端随后断线/酒馆外层提前收尾时，
                // 阶段条据此显示“正在取回结果…”，而不是“已结束”。
                clearRecoveringFallback();
                confirmedCapture = {
                    id: String(poll.id),
                    type: poll.type || '',
                    index: poll.index,
                    graceTried: false,
                    awaitingUser: false,
                };
                recordDiagnostic('generation-received', {
                    id: poll.id,
                    type: poll.type,
                    index: poll.index,
                    phase: 'send',
                    decision: 'capture-confirmed',
                    reason: 'capture-running',
                    attempt,
                    generating: true,
                    ok: true,
                });
                showStage('generating');
                stopCapturePoll();
                return;
            }
            // 捕获已经结束（ok/error/stopped）：不提前切“正在输入”，等真实代理响应处理。
            if (data?.ok === true && ['ok', 'error', 'stopped'].includes(data.status)) {
                stopCapturePoll();
                return;
            }
        } else if (response.status === 401 || response.status === 403) {
            stopCapturePoll();
            return;
        }
    } catch { /* 网络错误/超时：继续有限次重试 */ }
    if (!capturePollValid(poll)) return;
    poll.attempts = attempt;
    if (attempt >= CAPTURE_POLL_MAX_ATTEMPTS || Date.now() - poll.startedAt >= CAPTURE_POLL_MAX_MS) {
        stopCapturePoll();
        return;
    }
    scheduleCapturePoll(poll, CAPTURE_POLL_INTERVAL_MS);
}

function startCapturePoll({ id, type, index, streamAbort, outerSignal }) {
    stopCapturePoll();
    // 显示关闭时不启动轮询：既不会提前显示“正在输入”，也省掉无意义的 /generation/get 请求。
    if (!id || !stageDisplayEnabled()) return;
    const poll = {
        id: String(id),
        type: String(type || ''),
        index: Number.isInteger(Number(index)) ? Number(index) : undefined,
        streamAbort,
        outerSignal,
        attempts: 0,
        timer: 0,
        stopped: false,
        startedAt: Date.now(),
    };
    capturePoll = poll;
    scheduleCapturePoll(poll, CAPTURE_POLL_FIRST_MS);
}

// ---- 「服务器已确认接管」跟踪：客户端断了也要如实显示“正在取回结果…” ----
/** 已确认捕获长期没有进展时，最多再等这么久就收尾（避免一直停在“正在取回结果…”）。 */
export const RECOVERING_TIMEOUT_MS = 60000;
/** 到期后给恢复流程的最后一次机会（期间真正去跑一轮 recover）。 */
export const RECOVERING_GRACE_MS = 5000;

/**
 * 已确认被服务端接管的捕获（generation-received 时记下）。用于区分
 * “服务器有捕获但客户端断了”与“普通正常结束”，并跟踪 recovering 阶段的兜底。
 * 新一轮主生成开始、卸载、恢复成功/彻底收尾后清理。
 */
let confirmedCapture = null;
let recoveringFallbackTimer = 0;

function clearRecoveringFallback() {
    if (!recoveringFallbackTimer) return;
    try { clearTimeout(recoveringFallbackTimer); } catch { /* ignore */ }
    recoveringFallbackTimer = 0;
}

/** 清掉确认跟踪与兜底定时器；不改阶段条（调用方决定 ended / hide）。 */
function clearConfirmedRecovery() {
    confirmedCapture = null;
    clearRecoveringFallback();
}

function currentStagePhase() {
    try { return getStageState().phase; } catch { return ''; }
}

/**
 * 恢复真正把这条捕获写回/补回聊天（或这条捕获已有明确结局）后收尾：
 * 只在阶段仍停在 recovering / reconnecting 且属于同一捕获时显示“已结束”；
 * 新一轮生成已经开始（assembling/sending/generating…）绝不覆盖，只清跟踪。
 */
function completeConfirmedRecovery(id) {
    const track = confirmedCapture;
    if (!track || String(track.id) !== String(id || '')) return false;
    clearConfirmedRecovery();
    const phase = currentStagePhase();
    if (phase === 'recovering' || phase === 'reconnecting') {
        finishStage('ended');
        return true;
    }
    return false;
}

/** 用户选了「以后再说」等不再自动等这条捕获：清跟踪并收起阶段条（显示 ended 会误导）。 */
function abandonConfirmedRecovery(id) {
    const track = confirmedCapture;
    if (!track || String(track.id) !== String(id || '')) return false;
    clearConfirmedRecovery();
    const phase = currentStagePhase();
    if (phase === 'recovering' || phase === 'reconnecting') hideStage();
    return true;
}

/** 已确认的捕获是否仍是当前 pending（恢复处理中）。 */
function pendingMatchesConfirmed() {
    if (!confirmedCapture?.id) return false;
    const pending = readPending();
    return Boolean(pending?.id && String(pending.id) === String(confirmedCapture.id));
}

/** 冲突提示等用户选择期间：暂停兜底；用户做出选择后再续上。 */
function noteRecoveryAwaitingUser(id, on) {
    const track = confirmedCapture;
    if (!track || String(track.id) !== String(id || '')) return;
    track.awaitingUser = Boolean(on);
    if (on) {
        clearRecoveringFallback();
        return;
    }
    track.graceTried = false;
    const phase = currentStagePhase();
    if (phase === 'recovering' || phase === 'reconnecting') scheduleRecoveringFallback(RECOVERING_TIMEOUT_MS);
}

function scheduleRecoveringFallback(ms = RECOVERING_TIMEOUT_MS) {
    if (!confirmedCapture) return;
    clearRecoveringFallback();
    if (typeof setTimeout !== 'function') return;
    const delay = Math.max(1, Number(ms) || RECOVERING_TIMEOUT_MS);
    recoveringFallbackTimer = setTimeout(onRecoveringFallback, delay);
    try { /** @type {any} */ (recoveringFallbackTimer).unref?.(); } catch { /* ignore */ }
}

/**
 * recovering 兜底：页面不可见、恢复正在跑、冲突等用户选择时不抢着结束；
 * 到期先主动触发一轮 recover（切回前台时定时器常比 visibilitychange 先到），
 * 宽限期后仍没有进展才收尾——不能永久停在“正在取回结果…”。
 */
function onRecoveringFallback() {
    recoveringFallbackTimer = 0;
    try {
        const track = confirmedCapture;
        if (!track) return;
        const phase = currentStagePhase();
        if (phase !== 'recovering' && phase !== 'reconnecting') {
            clearConfirmedRecovery();
            return;
        }
        let hidden = false;
        try { hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden'; } catch { hidden = false; }
        if (hidden) {
            scheduleRecoveringFallback(RECOVERING_TIMEOUT_MS);
            return;
        }
        if (genRuntime.recovering || track.awaitingUser) {
            scheduleRecoveringFallback(RECOVERING_GRACE_MS);
            return;
        }
        if (!track.graceTried) {
            track.graceTried = true;
            try { void ResumeGen.recover(); } catch { /* ignore */ }
            scheduleRecoveringFallback(RECOVERING_GRACE_MS);
            return;
        }
        const { id, type, index } = track;
        clearConfirmedRecovery();
        recordDiagnostic('generation-ended', {
            id, type, index, phase: 'recover', decision: 'ended',
            reason: 'recovery-timeout', generating: false, ok: true,
        });
        finishStage('ended');
    } catch { /* 兜底失败不能影响恢复 */ }
}

/** 切回前台：恢复正在重新跑，给兜底重新计时，别拿后台时的旧截止时间抢跑。 */
function armRecoveringOnForeground() {
    const track = confirmedCapture;
    if (!track || track.awaitingUser) return;
    const phase = currentStagePhase();
    if (phase !== 'recovering' && phase !== 'reconnecting') return;
    track.graceTried = false;
    scheduleRecoveringFallback(RECOVERING_TIMEOUT_MS);
}

/**
 * GENERATION_ENDED：酒馆外层 Generate 收尾。若服务端已确认接管、客户端断线后仍在等恢复
 * （reconnecting / recovering，且 pending 就是那条确认捕获），不能显示“已结束”，
 * 改显示“正在取回结果…”；普通成功结束仍直接显示“已结束”。
 */
function handleGenerationEnded() {
    const track = confirmedCapture;
    const phase = currentStagePhase();
    if (track && (phase === 'reconnecting' || phase === 'recovering') && pendingMatchesConfirmed()) {
        showStage('recovering');
        recordDiagnostic('generation-ended', {
            id: track.id,
            type: track.type || '',
            index: track.index,
            phase: 'recover',
            decision: 'wait',
            reason: 'recovery-pending',
            generating: true,
        });
        scheduleRecoveringFallback(RECOVERING_TIMEOUT_MS);
        return true;
    }
    // 普通结束 / 没有确认捕获 / 已不在等待阶段：按原逻辑短暂显示“已结束”，并清跟踪。
    clearConfirmedRecovery();
    finishStage('ended');
    return false;
}

// ---- 冷启动取回：页面退出/重启后，把“本页加载前开始”的后台捕获认出来并通知 ----
/**
 * 冷启动 recovering 阶段条“无进展上限”：每次 sync 仍确认旧捕获在 running 时重置；
 * 到期只收阶段条、保留跟踪以便完成时仍发通知；之后若又确认 running，会重新显示并续期。
 */
export const BOOT_STAGE_MAX_MS = 120000;
const bootRecovery = {
    /** 已识别、可能仍待取回的旧捕获 id（当前聊天） */
    ids: new Set(),
    /** id → 正文长度（完成通知按正文长度显示） */
    textLen: new Map(),
    /** 本页内不再跟踪/显示的 id：冲突、手动处理、空清理、过期、已通知/已通知过的 */
    ignored: new Set(),
    /** 已弹过“已取回”通知的 id（防重复） */
    notified: new Set(),
    /** 当前 recovering 阶段条是否由冷启动逻辑显示（只隐藏自己显示的） */
    stageOwned: false,
    /** 超过最长显示时间后不再显示阶段条（跟踪仍保留） */
    stageTimedOut: false,
    timer: 0,
    chatId: '',
};

function isBootCapture(item) {
    const startedAt = Number(item?.startedAt || 0);
    return Number.isFinite(startedAt) && startedAt > 0 && startedAt < BOOT_AT;
}

function clearBootStageTimer() {
    if (!bootRecovery.timer) return;
    try { clearTimeout(bootRecovery.timer); } catch { /* ignore */ }
    bootRecovery.timer = 0;
}

function armBootStageTimeout() {
    clearBootStageTimer();
    if (typeof setTimeout !== 'function') return;
    bootRecovery.timer = setTimeout(() => {
        bootRecovery.timer = 0;
        if (!bootRecovery.stageOwned) return;
        bootRecovery.stageTimedOut = true;
        hideBootRecovering();
    }, BOOT_STAGE_MAX_MS);
    try { /** @type {any} */ (bootRecovery.timer).unref?.(); } catch { /* ignore */ }
}

/** 冷启动逻辑尝试显示“正在取回结果…”：不覆盖新生成/其它活跃阶段，也不抢别的 recovering。 */
function showBootRecovering() {
    if (bootRecovery.stageTimedOut) return false;
    let st = { visible: false, phase: '' };
    try { st = getStageState(); } catch { /* keep default */ }
    if (st.visible && st.phase !== 'recovering') return false;
    if (st.visible && st.phase === 'recovering' && !bootRecovery.stageOwned) return false;
    let shown = false;
    try { shown = showStage('recovering'); } catch { shown = false; }
    if (!shown) return false;
    if (!bootRecovery.stageOwned) {
        bootRecovery.stageOwned = true;
        armBootStageTimeout();
    }
    return true;
}

/** 只收起冷启动自己显示的 recovering；新生成的 assembling/generating 等绝不碰。 */
function hideBootRecovering() {
    clearBootStageTimer();
    if (!bootRecovery.stageOwned) return false;
    bootRecovery.stageOwned = false;
    if (currentStagePhase() === 'recovering') hideStage();
    return true;
}

/**
 * 冷启动阶段条显示权交给新一轮生成：旧跟踪保留（等新生成收尾后恢复流程才能继续），
 * 但不再把阶段条当作自己的（避免旧恢复收尾误藏新阶段）。
 */
function releaseBootStageOwnership() {
    clearBootStageTimer();
    bootRecovery.stageOwned = false;
}

/** 这条旧捕获已经由已有 toast（finalizeCapture / reformatBackendMessage）通知过：记账、防重复。 */
function finishBootRecovery(id) {
    const key = String(id || '');
    if (!key || !bootRecovery.ids.has(key)) return false;
    bootRecovery.ids.delete(key);
    bootRecovery.textLen.delete(key);
    bootRecovery.ignored.add(key);
    bootRecovery.notified.add(key);
    if (!bootRecovery.ids.size) hideBootRecovering();
    return true;
}

/** 静默完成（backendCommitted 本地完整直接 ack、chatHasCapture 保存后 ack 等）：补一次“已取回”通知。 */
function notifyBootRecovered(id) {
    const key = String(id || '');
    if (!key || !bootRecovery.ids.has(key) || bootRecovery.ignored.has(key) || bootRecovery.notified.has(key)) return false;
    const count = Number(bootRecovery.textLen.get(key) || 0);
    bootRecovery.notified.add(key);
    bootRecovery.ids.delete(key);
    bootRecovery.ignored.add(key);
    bootRecovery.textLen.delete(key);
    try { toast(t('resumeGen.restored', { count }), []); } catch { /* 通知失败不影响恢复 */ }
    if (!bootRecovery.ids.size) hideBootRecovering();
    return true;
}

/** 冲突 / 手动处理 / 空清理 / 过期 / 被别处接管等：清掉跟踪并收起自己的阶段条，不弹“已取回”。 */
function dropBootRecovery(id) {
    const key = String(id || '');
    if (!key || !bootRecovery.ids.has(key)) return false;
    bootRecovery.ids.delete(key);
    bootRecovery.textLen.delete(key);
    bootRecovery.ignored.add(key);
    if (!bootRecovery.ids.size) hideBootRecovering();
    return true;
}

/**
 * 切聊天 / 卸载 / 功能关闭 / 重探：清掉本轮冷启动跟踪（ids/textLen/阶段条/计时/chatId）并收起自己的阶段条。
 * **保留 ignored / notified**：同一页内已经通知过、或已被放弃（冲突/手动/空清理/过期）的旧捕获，
 * 切回来/重挂后也不会再显示阶段条或重复弹完成通知。
 */
function resetBootRecovery() {
    const owned = bootRecovery.stageOwned;
    bootRecovery.ids.clear();
    bootRecovery.textLen.clear();
    bootRecovery.stageOwned = false;
    bootRecovery.stageTimedOut = false;
    bootRecovery.chatId = '';
    clearBootStageTimer();
    if (owned && currentStagePhase() === 'recovering') {
        try { hideStage(); } catch { /* ignore */ }
    }
}

/**
 * 每轮 recover 的 sync 结果：识别本页加载前开始的旧捕获、更新字数、prune 已不在的；
 * 仍 running（或阶段条已由冷启动显示）时显示 recovering，没有待取回旧捕获时收起自己的条。
 */
function syncBootRecovery(items, chatId) {
    const chatKey = String(chatId || '');
    if (bootRecovery.chatId && bootRecovery.chatId !== chatKey) resetBootRecovery();
    bootRecovery.chatId = chatKey;
    const bootItems = (items || []).filter((item) => item?.id
        && isBootCapture(item)
        && !alreadyRecovered(item.id)
        && !deferred.has(String(item.id))
        && !bootRecovery.ignored.has(String(item.id))
        && !bootRecovery.notified.has(String(item.id)));
    const bootIds = new Set(bootItems.map((item) => String(item.id)));
    // 同步里已不在（被别处 ack/清理）或已恢复的旧捕获：从跟踪里 prune。
    for (const id of [...bootRecovery.ids]) {
        if (!bootIds.has(id)) bootRecovery.ids.delete(id);
    }
    for (const item of bootItems) {
        const id = String(item.id);
        bootRecovery.ids.add(id);
        bootRecovery.textLen.set(id, String(item.text || '').length);
    }
    const running = bootItems.some((item) => item.status === 'running');
    if (!bootRecovery.ids.size) {
        hideBootRecovering();
        bootRecovery.stageTimedOut = false;
    } else if (running) {
        // 服务端再次确认旧捕获仍在 running：重置“无进展上限”；即使之前超时收条，也重新显示并续期。
        bootRecovery.stageTimedOut = false;
        showBootRecovering();
        if (bootRecovery.stageOwned) armBootStageTimeout();
    } else if (bootRecovery.stageOwned) {
        // 已结束但还没补回：保持阶段条，但不续期（最近一次确认 running 之后的无进展计时仍在走）。
        showBootRecovering();
    }
    return { bootItems, running };
}

/**
 * 生成 id：必须真的唯一。`crypto.randomUUID` 只在安全上下文（https / localhost）有，
 * 以前兜底成常量 `\\` —— 那样所有生成共用一个 id，服务端捕获互相覆盖，
 * 而且 markRecovered 一次之后后台恢复就永久失效。
 */
const uuid = () => {
    try {
        if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    } catch { /* 非安全上下文 */ }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};

const enabled = () => {
    try {
        return localStorage.getItem(ENABLED_KEY) !== '0';
    } catch {
        // 隐私模式/存储被禁：默认按「开」处理，和以前的可观测行为一致，但不让异常冒出去
        return true;
    }
};

async function getHeaders() {
    return SillyTavern.getContext().getRequestHeaders();
}

/**
 * 控制类请求（sync / get / claim / ack）必须有超时：切后台回来后浏览器的 fetch 可能
 * 永远不 settle；以前这些请求一挂住，recovering / watchBusy 就永久为 true，界面永远停在“生成中”。
 */
function fetchWithTimeout(url, init = {}, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
    } catch (error) {
        clearTimeout(timer);
        throw error;
    }
}

function toast(text, actions = []) {
    if (typeof document?.createElement !== 'function' || !document.body) return false;
    document.getElementById('stmd_resume_toast')?.remove();
    const box = document.createElement('div');
    box.id = 'stmd_resume_toast';
    box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:16px;z-index:5000;padding:10px 12px;border-radius:10px;background:rgba(20,20,20,.92);color:#fff;font-size:13px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
    const label = document.createElement('span');
    label.textContent = text;
    label.style.flex = '1 1 140px';
    box.appendChild(label);
    for (const [text, handler] of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.style.cssText = 'padding:4px 10px;border-radius:8px;border:1px solid rgba(255,255,255,.4);background:transparent;color:#fff;cursor:pointer;';
        button.addEventListener('click', () => { handler(); box.remove(); });
        box.appendChild(button);
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = t('common.close');
    close.style.cssText = 'padding:4px 10px;border-radius:8px;border:0;background:rgba(255,255,255,.15);color:#fff;cursor:pointer;';
    close.addEventListener('click', () => box.remove());
    box.appendChild(close);
    document.body.appendChild(box);
    setTimeout(() => box.remove(), 120000);
    return true;
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        try {
            const area = document.createElement('textarea');
            area.value = text;
            area.style.cssText = 'position:fixed;opacity:0;';
            document.body.appendChild(area);
            area.select();
            const ok = document.execCommand('copy');
            area.remove();
            return ok;
        } catch {
            return false;
        }
    }
}

/** 酒馆正在生成时「停止」按钮是可见的；用真实布局判断，不靠类名（没开聊天时两个按钮都不可见）。 */
function isGenerating() {
    const stop = document.getElementById('mes_stop');
    if (!stop) return false;
    const style = getComputedStyle(stop);
    return style.display !== 'none' && style.visibility !== 'hidden' && stop.getClientRects().length > 0;
}

function generatingNow() {
    if (isGenerating()) return true;
    try { return Boolean(document.body?.dataset?.generating); } catch { return false; }
}

function putIntoInput(text) {
    const textarea = document.querySelector('#send_textarea');
    if (!textarea) return false;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.focus();
    return true;
}

// ---- 消息指纹：锚定「哪条消息、哪一轮」 ----
// 只包含内容相关字段（不含 swipe_id，因为 swipe 开始时酒馆会先把 swipe_id 指到新槽位）。
function hashString(text) {
    let h = 2166136261 >>> 0;
    const s = String(text || '');
    for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(36);
}

/** 一条消息的内容指纹（导出给单测）。 */
export function messageFingerprint(message) {
    if (!message || typeof message !== 'object') return '';
    const swipes = Array.isArray(message.swipes) ? message.swipes.map((x) => String(x ?? '')) : null;
    return hashString(JSON.stringify({
        u: message.is_user === true ? 1 : 0,
        d: String(message.send_date || ''),
        n: String(message.name || ''),
        m: String(message.mes || ''),
        s: swipes,
    }));
}

/**
 * 生成请求发出时，记下「这次生成锚定在哪」——只发小字段给服务端，跟着捕获落盘。
 * 之后任意设备回来都能判断：聊天有没有变、还能不能放回原位。
 */
export function buildRequestMeta(ctx, type) {
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const index = (type === 'swipe' || type === 'continue') ? chat.length - 1 : chat.length;
    const target = chat[index];
    const prev = chat[index - 1];
    const character = Array.isArray(ctx?.characters) ? ctx.characters[ctx.characterId] : null;
    const targetSwipes = target && Array.isArray(target.swipes) ? target.swipes.map((x) => String(x ?? '')) : null;
    return {
        v: 1,
        type,
        index,
        chatLen: chat.length,
        prevFp: prev ? messageFingerprint(prev) : '',
        prev2Fp: chat[index - 2] ? messageFingerprint(chat[index - 2]) : '',
        targetFp: (type === 'swipe' || type === 'continue') && target ? messageFingerprint(target) : '',
        swipeCount: type === 'swipe' && targetSwipes ? targetSwipes.length : null,
        // 半截自愈用：saved partial swipe / continue 的原始前缀校验
        swipesHash: (type === 'swipe' || type === 'continue') && targetSwipes ? hashString(JSON.stringify(targetSwipes)) : '',
        continueBaseLen: type === 'continue' && target ? String(target.mes || '').length : null,
        continueBaseFp: type === 'continue' && target ? hashString(String(target.mes || '')) : '',
        replacedFp: type === 'regenerate' ? String(genRuntime.replacedFp || '') : '',
        group: ctx?.groupId ? String(ctx.groupId) : '',
        speaker: {
            name: String(ctx?.name2 || ''),
            avatar: String(character?.avatar || ''),
            pos: Number.isInteger(ctx?.characterId) ? ctx.characterId : null,
        },
    };
}

// ---- 酒馆自己的收尾函数（cleanUpMessage / syncMesToSwipe 等不在 getContext 里，动态取） ----
let stModulePromise = null;
function loadSTModule() {
    if (!stModulePromise) {
        stModulePromise = (async () => {
            try {
                const url = new URL('../../../../script.js', import.meta.url).href;
                return await import(url);
            } catch {
                return null;
            }
        })();
    }
    return stModulePromise;
}

let regexPromise = null;
async function loadRegexModule() {
    if (!regexPromise) {
        regexPromise = (async () => {
            try {
                const url = new URL('../../regex/engine.js', import.meta.url).href;
                return await import(url);
            } catch {
                return null;
            }
        })();
    }
    return regexPromise;
}

// ---- 酒馆自己的保存确认（和以前一样：saveChat 会吞掉失败，只能看 fetch 结果） ----
const CHAT_SAVE_RE = /\/api\/chats\/(?:save|group\/save|append)(?:[?#]|$)/;
let persistTimer = 0;
let persistTries = 0;
let persistBusy = false;

function schedulePersist(delay) {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => { persistTimer = 0; void flushPersist(); }, delay);
}

function dropUnsaved() {
    genRuntime.unsaved = null;
    persistTries = 0;
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = 0; }
    stopLeaseTimer();
}

/** 记下「这份 chat（含刚补回/写回的回复）还没确认写进文件」。同一条捕获不重置起点。 */
function noteUnsaved(id, chatId) {
    const cur = genRuntime.unsaved;
    if (cur && cur.id === String(id) && cur.chatId === String(chatId)) return;
    genRuntime.unsaved = { id: String(id || ''), chatId: String(chatId || ''), at: Date.now() };
    persistTries = 0;
    schedulePersist(1200);
}

function nextPersistDelay() {
    persistTries += 1;
    return Math.min(30000, 500 * 2 ** Math.min(persistTries, 6));
}

/** 一次保存请求的结局（来自 fetch 观察器）。 */
function onChatSaveSettled(chatId, ok, startedAt) {
    const unsaved = genRuntime.unsaved;
    if (!unsaved || unsaved.chatId !== chatId) return;
    if (ok) {
        // 只认「记下未保存之后才发起的保存」：更早的旧快照成功不算数
        if (startedAt < unsaved.at) return;
        recordDiagnostic('save', { id: unsaved.id, phase: 'persist', decision: 'ok', reason: 'saved', ok: true });
        dropUnsaved();
        // pending 只用于生成中的看门狗；保存已确认，先清掉。是否标 recovered 还要等
        // 服务端核对磁盘并真的删掉捕获（ack 被拒时不能标，否则刷新后不会重试）。
        consumePending(unsaved.id);
        resetRecoverBackoff();
        // 保存成功才请求删捕获；服务端会再核对聊天文件里确实有这条完整回复。
        // ack 被拒（比如前端只是内存有、磁盘没写成功）时不标已处理，下一轮恢复再来。
        void ackCapture(unsaved.id, 'saved').then((removed) => {
            if (removed) {
                markRecovered(unsaved.id);
            } else {
                scheduleRecover(2000);
            }
        });
        return;
    }
    recordDiagnostic('save', {
        id: unsaved.id,
        phase: 'persist',
        decision: 'failed',
        reason: 'save-failed',
        attempt: persistTries + 1,
        ok: false,
    });
    if (!persistBusy) schedulePersist(nextPersistDelay());
}

/** 立刻尝试保存一次（要等酒馆自己的生成收尾结束，否则它的那次保存可能还占着 isChatSaving）。 */
async function flushPersist() {
    const unsaved = genRuntime.unsaved;
    if (!unsaved || persistBusy) return;
    let ctx;
    try { ctx = SillyTavern.getContext(); } catch { return; }
    if (String(ctx.chatId || '') !== unsaved.chatId) {
        // 切到别的聊天了：内存里已经不是这份内容，绝不能拿它去写旧文件。
        // 不标已处理、不清 pending —— 切回去时 recover() 还能再补一次。
        void releaseLease(unsaved.id);
        dropUnsaved();
        return;
    }
    let generating = false;
    try { generating = typeof document !== 'undefined' && Boolean(document.body?.dataset?.generating); } catch { /* ignore */ }
    if (generating) { schedulePersist(500); return; }
    persistBusy = true;
    let saveTimeout = 0;
    try {
        await Promise.race([
            Promise.resolve(ctx.saveChat?.()),   // 酒馆的 saveChatConditional；成败只看 fetch 观察器
            new Promise((_, reject) => { saveTimeout = setTimeout(() => reject(new Error('save-timeout')), 15000); }),
        ]);
    } catch (error) {
        // 超时/失败：下一轮再试；只记元数据（错误名/原因码），不记错误原文。
        if (String(error?.message || '') === 'save-timeout') {
            recordDiagnostic('save', {
                id: unsaved.id,
                phase: 'persist',
                decision: 'timeout',
                reason: 'save-timeout',
                attempt: persistTries + 1,
                ok: false,
            });
        }
    } finally {
        clearTimeout(saveTimeout);
        persistBusy = false;
    }
    if (genRuntime.unsaved === unsaved) schedulePersist(nextPersistDelay());
}

/** 服务端确认「这条捕获已经写进聊天 / 用户丢弃」后删除它。失败不提示：本地已记 recovered。 */
async function ackCapture(id, reason = '') {
    if (!id || !enabled() || !Backend.available(MIN_BACKEND)) return false;
    try {
        const headers = await getHeaders();
        const response = await fetchWithTimeout(`${PLUGIN_BASE}/generation/ack`, {
            method: 'POST',
            headers,
            // reason 只写进服务端日志，方便查「这条捕获为什么被删了」；不参与删除判断
            body: JSON.stringify({ id, reason: String(reason || '') }),
        }, 10000);
        if (!response.ok) {
            console.warn('[stmd-resume] ack rejected', id, reason, response.status);
            recordDiagnostic('ack', {
                id, httpStatus: response.status, phase: 'ack', decision: 'rejected',
                reason: String(reason || ''), ok: false,
            });
            return false;
        }
        const data = await response.json().catch(() => null);
        if (data?.ok === false) {
            recordDiagnostic('ack', {
                id, httpStatus: response.status, phase: 'ack', decision: 'rejected',
                reason: String(reason || ''), ok: false,
            });
            return false;
        }
        recordDiagnostic('ack', {
            id, httpStatus: response.status, phase: 'ack', decision: 'accepted',
            reason: String(reason || ''), ok: true,
        });
        // 捕获已在服务端确认删除：若这条正是 recovering 等的那条，收尾（只在阶段仍是 recovering/reconnecting 时生效）。
        completeConfirmedRecovery(id);
        // 冷启动旧捕获的静默完成路径（本地已完整直接 ack / 保存后 ack）：补一次“已取回”通知。
        notifyBootRecovered(id);
        return true;
    } catch (error) { /* 网络问题留着让 TTL 清 */
        recordDiagnostic('ack', {
            id, phase: 'ack', decision: 'error', reason: 'network', errorName: String(error?.name || ''), ok: false,
        });
        return false;
    }
}

// ---- 写回认领（租约）----
// 同一捕获同一时刻只允许一个客户端写聊天；写成功由 ack 删捕获，放弃写回显式 release，
// 客户端崩了等租约（60s）到期别的设备可接手。租约在写回期间每 20s 续一次。
let leaseTimer = 0;
let leaseId = '';

function stopLeaseTimer() {
    if (leaseTimer) clearInterval(leaseTimer);
    leaseTimer = 0;
    leaseId = '';
}

async function claimCapture(id, ttlMs = 30000) {
    if (!id || !enabled() || !Backend.available(MIN_BACKEND)) return { ok: false, reason: 'unavailable' };
    try {
        const headers = await getHeaders();
        const response = await fetchWithTimeout(`${PLUGIN_BASE}/generation/claim`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id, client: CLIENT_ID, ttlMs }),
        }, 12000);
        const data = await response.json().catch(() => null);
        if (response.ok && data?.ok) return data;
        return { ok: false, reason: data?.reason || (response.status === 409 ? 'claimed' : 'failed') };
    } catch {
        return { ok: false, reason: 'error' };
    }
}

async function releaseLease(id) {
    if (!id) return;
    try {
        const headers = await getHeaders();
        await fetchWithTimeout(`${PLUGIN_BASE}/generation/release`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ id, client: CLIENT_ID }),
        }, 10000);
    } catch { /* 租约到期自动释放 */ }
}

function startLeaseTimer(id) {
    stopLeaseTimer();
    leaseId = String(id);
    leaseTimer = setInterval(() => {
        // 已经确认落盘 / 切换到别的聊天后就不用再续：避免给已 ack 的捕获留租约
        if (String(genRuntime.unsaved?.id || '') !== leaseId) { stopLeaseTimer(); return; }
        void claimCapture(leaseId, 30000);
    }, 10000);
}

/**
 * 幂等轮询调度（借鉴 AI-HUB 的 reconnect-scheduler）：
 * - 同一时刻只保留一个待触发的定时器，多个触发源不会排成一堆；
 * - 连续等待时指数退避（2s → 4s → 8s，封顶 10s）并带随机抖动，避免多设备同一秒一起回来；
 * - 到期后清空计数由调用方（recover 收尾 / 保存成功）重置；
 * - 传 overrideMs 的是「刚补完一条，想很快再看一眼」这种固定间隔，不记入连续失败。
 */
function scheduleRecover(overrideMs) {
    if (recoverTimer !== null) return false;
    let wait;
    if (typeof overrideMs === 'number' && overrideMs >= 0) {
        wait = overrideMs;
    } else {
        const backoff = recoverMisses === 0 ? 1 : 2 ** Math.min(recoverMisses, RECOVER_BACKOFF_CAP);
        wait = Math.min(RECOVER_BASE_MS * backoff, RECOVER_MAX_MS) + Math.floor(Math.random() * RECOVER_JITTER_MS);
        recoverMisses += 1;
    }
    recoverTimer = setTimeout(() => {
        recoverTimer = null;
        if (document.visibilityState === 'hidden') return;
        void ResumeGen.recover();
    }, Math.max(200, wait));
    return true;
}

function cancelRecoverTimer() {
    if (recoverTimer === null) return;
    clearTimeout(recoverTimer);
    recoverTimer = null;
}

function resetRecoverBackoff() {
    recoverMisses = 0;
}

// ---- 「流读完」不等于「聊天落盘」 ----
function watchGenerationEnd(response, id) {
    try {
        if (!response?.body) return;
        const reader = response.clone().body.getReader();
        void (async () => {
            try {
                while (!(await reader.read()).done) { /* drain */ }
                let chatId = '';
                try { chatId = String(SillyTavern.getContext().chatId || ''); } catch { /* ignore */ }
                if (!chatId) {
                    // 没开聊天的生成（理论上没有）：维持旧行为，否则永远等不到保存确认
                    markRecovered(id);
                    consumePending(id);
                    void ackCapture(id, 'no-chat');
                    return;
                }
                noteUnsaved(id, chatId);
            } catch { /* 断流：交给 recover / watchdog */ } finally {
                try { reader.releaseLock(); } catch { /* ignore */ }
            }
        })();
    } catch { /* 没有 clone 能力：退回旧路径 */ }
}

let originalFetch = null;
/** 正在进行的可续流响应：切回前台/网络恢复时主动让它们从已交付字节续上（不等读流报错）。 */
const activeStreams = new Set();

/** 主动把当前所有「原连接还没断、但可能被系统冻结成挂起」的响应切到原始字节续流。 */
export function nudgeResumeStreams() {
    for (const entry of activeStreams) {
        try { entry.nudge(); } catch { /* ignore */ }
    }
}

// ---- 原始 SSE 字节续流：页面还活着但连接断了，把服务端缓存的剩余原始字节喂回酒馆自己的流式解析器 ----
// 二进制帧：4 字节大端长度 + 字节；长度 0 = 保活，0xFFFFFFFF = 生成结束。
function createRawFrameReader(onPayload) {
    let pending = new Uint8Array(0);
    let ended = false;
    return {
        get ended() { return ended; },
        push(chunk) {
            if (!chunk || !chunk.byteLength || ended) return;
            if (pending.length) {
                const merged = new Uint8Array(pending.length + chunk.byteLength);
                merged.set(pending);
                merged.set(chunk, pending.length);
                pending = merged;
            } else {
                pending = chunk.slice();
            }
            let offset = 0;
            while (pending.length - offset >= 4) {
                const length = ((pending[offset] << 24) | (pending[offset + 1] << 16)
                    | (pending[offset + 2] << 8) | pending[offset + 3]) >>> 0;
                if (length === 0xFFFFFFFF) {
                    ended = true;
                    offset += 4;
                    break;
                }
                if (pending.length - offset - 4 < length) break;
                if (length > 0) onPayload(pending.subarray(offset + 4, offset + 4 + length));
                offset += 4 + length;
            }
            if (offset > 0) pending = pending.slice(offset);
        },
    };
}

/**
 * 把代理响应包一层可续流的 ReadableStream：
 * - 正常时零额外解析，只按消费节奏逐块透传给酒馆；
 * - 读流报错（不是用户点停止）时，从已交付字节数打开服务端 /generation/raw 续读原始 SSE，
 *   继续喂给酒馆的流式解析器；服务端原始缓存不可用（410）才报错，交给「等结束再写回」兜底。
 * 用 pull 驱动 + highWaterMark:0：只有酒馆真正读取时才计数，避免预取字节在出错时被丢掉导致游标偏大。
 */
function createResumableResponse(response, id, signal, original, streamAbort, streamRequested = false) {
    if (!response?.body) return response;
    // 酒馆的 forwardFetchResponse 不设置 Content-Type，所以流式响应的头可能缺失 / 是 text/plain，
    // 不能只看 text/event-stream。请求体里带了 stream:true 且响应不是 JSON，就按流式处理。
    const contentType = String(response.headers?.get?.('content-type') || '');
    const isEventStream = /text\/event-stream/i.test(contentType);
    const isJson = /application\/json|\+json/i.test(contentType);
    if (!isEventStream && !(streamRequested && !isJson)) return response;
    if (typeof ReadableStream !== 'function' || typeof Response !== 'function') return response;
    let delivered = 0;
    let closed = false;
    let reader = null;
    let useFrames = false;
    let frameReader = null;
    let pendingRaw = [];
    let resumeEnded = false;
    let lastActivityAt = Date.now();
    let livenessTimer = 0;
    const streamEntry = {
        nudge() {
            // 原流还挂着（切后台被冻结）时主动放弃它：abort 让挂起的 read 立刻 reject，
            // 下面的 catch 会从 delivered 打开 /generation/raw 续上。已在原始字节模式则不用动。
            if (closed || useFrames) return;
            try { streamAbort?.abort?.(); } catch { /* ignore */ }
        },
    };
    activeStreams.add(streamEntry);
    const markClosed = () => {
        closed = true;
        activeStreams.delete(streamEntry);
        if (livenessTimer) { clearInterval(livenessTimer); livenessTimer = 0; }
    };
    // 参考 AI-HUB 的流活性判定：超过 35s 没收到任何真实字节（且页面在前台），
    // 不等旧连接报错，主动放弃它并从已交付字节续流。页面切前台时另有 nudge 立即处理。
    if (typeof setInterval === 'function') {
        livenessTimer = setInterval(() => {
            if (closed || useFrames || signal?.aborted) return;
            try { if (document.visibilityState === 'hidden') return; } catch { /* 非浏览器环境按前台处理 */ }
            if (Date.now() - lastActivityAt >= 35000) streamEntry.nudge();
        }, 5000);
        try { /** @type {any} */ (livenessTimer).unref?.(); } catch { /* ignore */ }
    }

    const openResume = async () => {
        for (let attempt = 0; attempt < 6 && !closed && !signal?.aborted; attempt += 1) {
            try {
                const headers = await getHeaders();
                const res = await original(
                    `${PLUGIN_BASE}/generation/raw?id=${encodeURIComponent(id)}&offset=${delivered}`,
                    { headers, cache: 'no-store', signal },
                );
                if (!res.ok || !res.body) {
                    if (res.status === 404 || res.status === 410) {
                        recordDiagnostic('stream-resume', {
                            id, httpStatus: res.status, delivered, attempt: attempt + 1, phase: 'resume',
                            decision: 'raw-resume', reason: res.status === 404 ? 'not-found' : 'unavailable', ok: false,
                        });
                        return false;
                    }
                    throw new Error(`raw resume HTTP ${res.status}`);
                }
                reader = res.body.getReader();
                useFrames = true;
                pendingRaw = [];
                resumeEnded = false;
                frameReader = createRawFrameReader((payload) => { pendingRaw.push(new Uint8Array(payload)); });
                recordDiagnostic('stream-resume', {
                    id, delivered, attempt: attempt + 1, phase: 'resume',
                    decision: 'raw-resume', reason: 'connected', ok: true,
                });
                return true;
            } catch (error) {
                if (closed || signal?.aborted) return false;
                await new Promise((resolve) => setTimeout(resolve, 300 * (attempt + 1)));
            }
        }
        return false;
    };

    const stream = new ReadableStream({
        async pull(controller) {
            if (signal?.aborted) {
                markClosed();
                try { controller.error(new DOMException('Aborted', 'AbortError')); } catch { /* ignore */ }
                return;
            }
            while (!closed) {
                if (pendingRaw.length) {
                    const chunk = pendingRaw.shift();
                    delivered += chunk.byteLength;
                    controller.enqueue(chunk);
                    return;
                }
                if (resumeEnded) {
                    markClosed();
                    // 原始字节续流读到结束哨兵：这次生成是正常读完的。
                    noteStreamFinal(id);
                    controller.close();
                    return;
                }
                if (!reader) reader = response.body.getReader();
                try {
                    const { done, value } = await reader.read();
                    if (useFrames) {
                        if (done) {
                            // 原始字节流没收到结束哨兵就断了：从当前游标重连
                            recordDiagnostic('stream-resume', {
                                id, delivered, phase: 'resume', decision: 'raw-resume', reason: 'raw-ended', ok: false,
                            });
                            showStage('resuming');
                            reader = null;
                            const ok = await openResume();
                            if (!ok) {
                                markClosed();
                                showStage('reconnecting');
                                controller.error(new Error('raw resume ended unexpectedly'));
                                return;
                            }
                            continue;
                        }
                        frameReader.push(value);
                        resumeEnded = frameReader.ended;
                        continue;
                    }
                    if (done) {
                        markClosed();
                        // 原流正常结束（不是中断/用户停止）：记录完成标记。
                        noteStreamFinal(id);
                        controller.close();
                        return;
                    }
                    if (value && value.byteLength) {
                        delivered += value.byteLength;
                        lastActivityAt = Date.now();
                        controller.enqueue(value);
                        return;
                    }
                } catch (error) {
                    if (closed || signal?.aborted) {
                        markClosed();
                        try { controller.error(error); } catch { /* ignore */ }
                        return;
                    }
                    console.warn('[stmd-resume] stream interrupted; trying raw resume from byte', delivered);
                    recordDiagnostic('stream-resume', {
                        id, delivered, phase: 'resume', decision: 'raw-resume', reason: 'stream-interrupted', ok: false,
                    });
                    showStage('resuming');
                    const ok = await openResume();
                    if (!ok) {
                        markClosed();
                        recordDiagnostic('stream-resume', {
                            id, delivered, phase: 'resume', decision: 'raw-resume', reason: 'failed', ok: false,
                        });
                        showStage('reconnecting');
                        controller.error(error);
                        return;
                    }
                }
            }
        },
        cancel() {
            markClosed();
            try { reader?.cancel?.(); } catch { /* ignore */ }
        },
    }, { highWaterMark: 0 });
    return new Response(stream, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) });
}

/**
 * 把生成请求转到插件代理的 fetch 包装。
 * **只有 FeatureHost 在「有后端 + 用户开启」时才会调用**；没装后端的人永远不会被接管。
 */
export function installFetchWrapper() {
    if (originalFetch) return;
    try { setStageGate(() => enabled() && stageDisplayEnabled() && Boolean(originalFetch)); } catch { /* ignore */ }
    try { window.__stmdGenProxyMounted = true; } catch { /* ignore */ }
    recordDiagnostic('wrapper', { phase: 'init', decision: 'mounted', reason: 'install', ok: true });
    const original = window.fetch.bind(window);
    originalFetch = original;
    window.fetch = async (input, init = {}) => {
        const url = typeof input === 'string' ? input : /** @type {Request} */ (input)?.url;
        if (!url || !GEN_RE.test(url)) {
            // 聊天保存：酒馆自己会吞掉失败，这里替它盯住真实结果
            if (url && CHAT_SAVE_RE.test(url)) {
                const startedAt = Date.now();
                let chatId = '';
                try { chatId = String(SillyTavern.getContext().chatId || ''); } catch { /* ignore */ }
                try {
                    const res = await original(input, init);
                    onChatSaveSettled(chatId, Boolean(res.ok), startedAt);
                    return res;
                } catch (error) {
                    onChatSaveSettled(chatId, false, startedAt);
                    throw error;
                }
            }
            return original(input, init);
        }
        // 是否主生成类型（normal/regenerate/swipe/continue）；quiet/impersonate 不显示阶段、不接管。
        const genType = MAIN_TYPES.has(genRuntime.generationType) ? genRuntime.generationType : '';
        // 仅对「确认没有后端」或「明确版本过旧」直接原生直连；临时探测失败（error/unknown）但已装后端的用户
        // 仍先尝试代理（代理返回 404 HTML 会走安全回退），避免把可用代理误判成不可用。
        let probe = {};
        try { probe = Backend.state?.() || {}; } catch { probe = {}; }
        const backendVersion = String(probe.version || '');
        const confirmedMissing = probe.result === 'missing' || Backend.knownAbsent();
        const tooOld = Boolean(backendVersion) && !Backend.atLeast(backendVersion, MIN_BACKEND);
        if (confirmedMissing) {
            if (!enabled()) {
                hideStage();
                return original(input, init);
            }
            if (genType) {
                recordDiagnostic('generation-direct', {
                    type: genType, phase: 'send', decision: 'direct', reason: 'backend-known-absent', generating: true,
                });
                showStage('direct');
            }
            return original(input, init);
        }
        // 诊断：让服务端知道「包装器真的看到了生成请求」以及当时的开关状态
        try { if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?hit=gen&enabled=' + (enabled() ? '1' : '0'), { keepalive: true }).catch(() => {}); } catch { /* ignore */ }
        if (!enabled()) {
            hideStage();
            return original(input, init);
        }
        // 低于 MIN_BACKEND 的后端没有安全重试头 / stmdGenFinal 协议：即使能力表说 generation 可用也不接管，
        // 否则旧的「504 直连重发」「格式化后正文变短被当半截」问题会回来。后端升级后这里自动放行。
        if (tooOld) {
            if (genType) {
                recordDiagnostic('generation-direct', {
                    type: genType, phase: 'send', decision: 'direct', reason: 'backend-too-old', generating: true,
                });
                showStage('direct');
            }
            return original(input, init);
        }
        // 只接管聊天主生成；quiet（摘要/扩展内部调用）、impersonate 保持原样。
        if (!genType) return original(input, init);

        const path = new URL(url, location.href).pathname;
        const id = uuid();
        const target = `${PROXY}?target=${encodeURIComponent(path)}`;
        try {
            const ctx = SillyTavern.getContext();
            const headers = { ...(init.headers || {}), 'x-tt-gen-id': id, 'x-tt-capture-type': 'chat' };
            // 必须 encodeURIComponent：HTTP 头只能是 ISO-8859-1，中文 chatId 直接塞进去
            // 会让 fetch 抛 "String contains non ISO-8859-1 code point"，整个代理静默失效
            if (ctx.chatId) headers['x-tt-chat'] = encodeURIComponent(String(ctx.chatId));
            if (ctx.name2) headers['x-tt-char'] = encodeURIComponent(String(ctx.name2));
            const meta = buildRequestMeta(ctx, genType);
            headers['x-tt-meta'] = encodeURIComponent(JSON.stringify(meta));
            // pending 记下所属聊天与锚点：恢复时发现不是当前聊天就绝不自动合并（防跨聊补内容）
            writePending({
                id, chatId: String(ctx.chatId || ''), target: path, startedAt: Date.now(), type: genType, meta,
            });
            // 给代理请求单独一个可中止的 controller：只是为了让「切回前台」能放弃挂起的旧连接，
            // 不影响酒馆自己的 stop（外部 signal 中止时同步中止它）。
            const streamAbort = new AbortController();
            const outerSignal = init?.signal;
            if (outerSignal) {
                if (outerSignal.aborted) streamAbort.abort();
                else outerSignal.addEventListener?.('abort', () => streamAbort.abort(), { once: true });
            }
            recordDiagnostic('generation-send', {
                id,
                type: genType,
                index: Number.isInteger(Number(meta?.index)) ? Number(meta.index) : undefined,
                phase: 'send',
                decision: 'proxy-request',
                generating: true,
            });
            showStage('sending');
            startCapturePoll({
                id,
                type: genType,
                index: Number.isInteger(Number(meta?.index)) ? Number(meta.index) : undefined,
                streamAbort,
                outerSignal,
            });
            let response;
            try {
                response = await original(target, { ...init, headers, signal: streamAbort.signal });
            } catch (error) {
                stopCapturePoll();
                throw error;
            }
            // 代理请求一 resolve 就立刻停轮询（在任何分支判断之前）：后续 404/直连/错误/停止都不能被晚到轮询覆盖。
            stopCapturePoll();
            // 没装后端时插件路由是 404（酒馆的 HTML 404 页）：退回原地址。
            // 不能把所有 404 都当「没后端」——上游也可能返回 JSON 的 404（比如模型名不对），那种要原样交给酒馆。
            if (response.status === 404) {
                try {
                    const text = await response.clone().text();
                    if (/^\s*<!doctype html/i.test(text) || /<html[\s>]/i.test(text.slice(0, 200))) {
                        Backend.noteAbsent();
                        recordDiagnostic('proxy', {
                            id, type: genType, httpStatus: 404, phase: 'proxy',
                            decision: 'backend-absent', reason: 'html-404', safeRetry: false, ok: false,
                        });
                        // 退回原地址是原生直连：没有后台捕获，阶段条不能显示成已被代理接管。
                        showStage('direct');
                        consumePending(id);
                        void ackCapture(id, 'fallback-absent');
                        return original(input, init);
                    }
                } catch { /* 读不到就按上游 404 处理 */ }
            }
            // 只有代理自己造的错误（后端带 x-tt-proxy-error 头）才可能回退原地址。
            // 上游模型/酒馆回的状态码（包括 502）原样交给酒馆：之前按 502 就重发，可能重复生成、重复扣费。
            // 而且代理错误只有在后端明确带 `x-tt-proxy-safe-retry: 1`（确认请求没到酒馆）时才允许直连重发；
            // 超时/504 这类可能已经在上游生成中的错误绝不能重发。
            const proxyError = response.headers?.get?.('x-tt-proxy-error') === '1';
            const safeRetry = proxyError && response.headers?.get?.('x-tt-proxy-safe-retry') === '1';
            if (safeRetry && !init?.signal?.aborted) {
                recordDiagnostic('proxy', {
                    id, type: genType, httpStatus: response.status, phase: 'proxy',
                    decision: 'safe-retry', reason: 'direct-retry', safeRetry: true, ok: true,
                });
                showStage('direct');
                consumePending(id);
                void ackCapture(id, 'fallback-proxy-error');
                return original(input, init);
            }
            if (response.status >= 400) {
                if (proxyError && !init?.signal?.aborted) {
                    // 代理错误但未确认可安全重试：不直连重发，返回错误响应让酒馆显示失败；
                    // 捕获与 pending 都保留，交给 recover 找回（或等这次生成在服务端跑完后写回）。
                    recordDiagnostic('proxy', {
                        id, type: genType, httpStatus: response.status, phase: 'proxy',
                        decision: 'no-retry', reason: 'unsafe-proxy-error', safeRetry: false, ok: false,
                    });
                    // 请求可能已经到达后端（捕获/pending 保留）：等待后台恢复，不显示成已接管。
                    showStage('reconnecting');
                    scheduleRecover(2000);
                } else {
                    // 上游自己的错误（401/429/5xx…）：没有可恢复的服务端捕获，还是原来的处理。
                    recordDiagnostic('proxy', {
                        id, type: genType, httpStatus: response.status, phase: 'proxy',
                        decision: 'return-error', reason: 'upstream-error', safeRetry: false, ok: false,
                    });
                    hideStage();
                    consumePending(id);
                }
                return response;
            }
            // 只有代理 2xx 才说明后端已收到并开始生成/捕获：此时才显示“正在输入”。
            if (response.ok) showStage('generating');
            else hideStage();
            // 酒馆的 generate_data 里 stream 是显式字段；用它判断这次响应是不是流式，而不是只看响应头。
            let streamRequested = false;
            try {
                if (typeof init.body === 'string') streamRequested = JSON.parse(init.body)?.stream === true;
            } catch { /* 请求体可能被压缩/不是 JSON：退回只看响应头 */ }
            const finalResponse = createResumableResponse(response, id, outerSignal, original, streamAbort, streamRequested);
            // 非流式（JSON）成功响应拿到即算这次生成正常完成；流式响应在 createResumableResponse 正常读完时记录。
            if (finalResponse === response) {
                const contentType = String(response.headers?.get?.('content-type') || '');
                const isJson = /application\/json|\+json/i.test(contentType);
                if (isJson || !streamRequested) noteStreamFinal(id);
            }
            watchGenerationEnd(finalResponse, id);
            return finalResponse;
        } catch (error) {
            // 用户点停止 / 页面冻结导致的 AbortError：绝不能当代理失败去重发
            stopCapturePoll();
            if (error?.name === 'AbortError' || init?.signal?.aborted) throw error;
            recordDiagnostic('net-error', {
                id, type: genType, phase: 'proxy', decision: 'net-error', reason: 'network-failure',
                errorName: String(error?.name || ''), safeRetry: false, ok: false,
            });
            // 网络层失败：请求是否到达后端不确定，不显示成已接管；等恢复/结束事件收尾。
            showStage('reconnecting');
            // 网络层失败（切后台时浏览器抛的 Load failed / Failed to fetch 就属于这种）：
            // 请求很可能已经到了服务器，捕获正在跑或已经写完。绝不能当成「代理失败」去直连重发
            // （重复扣费/重复生成），更不能在这里 ack 删除捕获——那正是「切后台后前端没消息」的原因。
            // 保留 pending 与捕获，等页面可见/网络恢复后由 recover 用 sync 找回来。
            try {
                if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?net-error=1&err=' + encodeURIComponent(String(error?.message || error)), { keepalive: true }).catch(() => {});
            } catch { /* ignore */ }
            scheduleRecover(2000);
            throw error;
        }
    };
    // 冷启动/重开页面：后端已探测通过、包装器挂好后再主动查一次旧捕获，
    // 尽快显示“正在取回结果…”并补回；注意这是挂载之后的触发，不是提前挂载。
    try {
        setTimeout(() => {
            if (!originalFetch || !enabled()) return;
            try {
                // 本页已经开始了新一轮生成（或 pending 是本页写的）：先不抢，
                // 冷启动只处理“本页加载前遗留”的旧捕获，避免对当前页正常生成误报/误触发。
                if (Number(genRuntime.generationStartedAt || 0) >= BOOT_AT) return;
                const pending = readPending();
                if (pending?.startedAt && Number(pending.startedAt) >= BOOT_AT) return;
            } catch { /* ignore */ }
            void ResumeGen.recover();
        }, 0);
    } catch { /* ignore */ }
}

/** 摘掉包装，恢复原生 fetch（关功能 / 后端消失时调用）。 */
export function unmountFetchWrapper() {
    stopCapturePoll();
    clearConfirmedRecovery();
    resetBootRecovery();
    if (!originalFetch) return;
    recordDiagnostic('wrapper', { phase: 'init', decision: 'unmounted', reason: 'uninstall', ok: true });
    try { unmountStage(); } catch { /* ignore */ }
    try { window.__stmdGenProxyMounted = false; } catch { /* ignore */ }
    try { window.fetch = originalFetch; } catch { /* ignore */ }
    originalFetch = null;
}

// ---- 判断「这条捕获是不是已经在聊天里了」 ----
/** 消息正文只是捕获正文的严格前缀（且还剩非空白内容）= 生成到一半，不能算已经写完。 */
function isPartialCaptureText(shownText, fullText) {
    const shown = String(shownText || '');
    const full = String(fullText || '');
    if (!full) return false;
    if (!shown || shown === '...') return true;
    if (shown.length >= full.length) return false;
    if (!full.startsWith(shown)) return false;
    return full.slice(shown.length).trim().length > 0;
}

/**
 * 消息 extra 上的「这条捕获已完成」标记：
 * - stmdGenFinal：前端正常读完 / 写回时打的完成标记；
 * - stmdBackend：后端把完整原文直接写进了聊天文件；
 * - stmdBackendFormatted：前端已把后端原文补跑完格式化。
 * 带这些标记的消息不能只看「正文是不是捕获原文的严格前缀」——格式化后正文可能更短。
 */
function hasCaptureFinalMark(extra) {
    return extra?.stmdGenFinal === true || extra?.stmdBackend === true || extra?.stmdBackendFormatted === true;
}

export function chatHasCapture(chat, item) {
    const text = String(item?.text || '');
    const replacedFp = item?.meta?.type === 'regenerate' ? String(item.meta.replacedFp || '') : '';
    for (const message of chat || []) {
        if (!message || message.is_user === true) continue;
        if (message.extra && message.extra.stmdGenId === item.id) {
            const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
            const swipeExtra = Array.isArray(message.swipe_info) ? message.swipe_info[swipeId]?.extra : null;
            if (hasCaptureFinalMark(message.extra)
                || (swipeExtra?.stmdGenId === item.id && hasCaptureFinalMark(swipeExtra))) return true;
            // 带着本次 id 也可能是流式中途保存的半截；半截不算写完，要让恢复补成完整版。
            if (isPartialCaptureText(message.mes, text)) continue;
            return true;
        }
        if (Array.isArray(message.swipe_info)) {
            const idIndex = message.swipe_info.findIndex((si) => si?.extra?.stmdGenId === item.id);
            if (idIndex >= 0) {
                if (hasCaptureFinalMark(message.swipe_info[idIndex]?.extra)) return true;
                const swipeText = Array.isArray(message.swipes) ? message.swipes[idIndex] : '';
                if (isPartialCaptureText(swipeText, text)) continue;
                return true;
            }
        }
        if (!text) continue;
        // 这条消息已经被另一次捕获写过：即使正文碰巧一样，也不是这一条。
        const otherId = message.extra?.stmdGenId
            || (Array.isArray(message.swipe_info) && message.swipe_info.find((si) => si?.extra?.stmdGenId)?.extra?.stmdGenId)
            || '';
        if (otherId) continue;
        // regenerate：内容与被替换的旧回复完全一样时，不能算「本次已经写进去」。
        if (replacedFp && messageFingerprint(message) === replacedFp) continue;
        if (message.mes === text) return true;
        if (Array.isArray(message.swipes) && message.swipes.includes(text)) return true;
    }
    return false;
}

/**
 * 聊天里属于这条捕获的那条消息（只认 id，不做正文兜底），并判断它是否已完成。
 * 返回 { index, swipeIndex, message, text, extra, complete } 或 null。
 * 带 stmdGenFinal / stmdBackend / stmdBackendFormatted 的按完整处理；
 * 没有完成标记的，再看正文是不是捕获原文的严格前缀（半截不算完整）。
 */
function findCaptureMessage(chat, item) {
    for (let i = 0; i < (chat || []).length; i += 1) {
        const message = chat[i];
        if (!message || message.is_user === true) continue;
        if (message.extra?.stmdGenId === item.id) {
            const extra = message.extra || {};
            const complete = hasCaptureFinalMark(extra) || !isPartialCaptureText(message.mes, item?.text);
            return { index: i, swipeIndex: null, message, text: String(message.mes || ''), extra, complete };
        }
        if (Array.isArray(message.swipe_info)) {
            const swipeIndex = message.swipe_info.findIndex((si) => si?.extra?.stmdGenId === item.id);
            if (swipeIndex >= 0) {
                const extra = message.swipe_info[swipeIndex]?.extra || {};
                const swipeText = Array.isArray(message.swipes) ? message.swipes[swipeIndex] : '';
                const complete = hasCaptureFinalMark(extra) || !isPartialCaptureText(swipeText, item?.text);
                return { index: i, swipeIndex, message, text: String(swipeText || ''), extra, complete };
            }
        }
    }
    return null;
}

/**
 * 根据当前聊天状态决定怎么把捕获放回去（导出给单测）。
 * 返回 { action: 'apply' | 'conflict' | 'manual', mode, reason?, removeOld? }
 */
export function reconcileCapture(item, ctx) {
    const meta = item?.meta;
    const conflict = (reason) => ({ action: 'conflict', mode: 'normal', reason });
    if (!meta || typeof meta !== 'object' || !meta.type) return { action: 'manual', reason: 'legacy' };
    const type = String(meta.type);
    if (!MAIN_TYPES.has(type)) return { action: 'manual', reason: 'type' };
    const chat = Array.isArray(ctx?.chat) ? ctx.chat : [];
    const index = Number(meta.index);
    if (!Number.isInteger(index) || index < 0) return { action: 'manual', reason: 'index' };
    const isPartialReply = (message) => {
        const shown = String(message?.mes || '');
        if (shown === '' || shown === '...') return true;
        return Boolean(shown) && String(item?.text || '').startsWith(shown);
    };
    if (type === 'normal' || type === 'regenerate') {
        let removeOld = false;
        const last = chat[chat.length - 1];
        if (type === 'regenerate') {
            if (!last || last.is_user === true) return conflict('no-old-reply');
            if (meta.replacedFp && messageFingerprint(last) === meta.replacedFp) removeOld = true;
            else if (isPartialReply(last)) removeOld = true;
            else return conflict('old-reply-changed');
        } else if (chat.length === index + 1) {
            // 原页面流断掉后留下了占位/半截回复（还没来得及保存完整版）：替换它，而不是报冲突。
            if (!last || last.is_user === true || !isPartialReply(last)) return conflict('chat-length-changed');
            removeOld = true;
        }
        const len = chat.length - (removeOld ? 1 : 0);
        if (len !== index) return conflict('chat-length-changed');
        const prev = chat[index - 1];
        if (!prev || prev.is_user !== true) return conflict('prev-not-user');
        if (meta.prevFp && messageFingerprint(prev) !== meta.prevFp) return conflict('prev-changed');
        return { action: 'apply', mode: 'normal', removeOld };
    }
    const target = chat[index];
    if (chat.length !== index + 1 || !target || target.is_user === true) return conflict('target-not-tail');
    if (type === 'swipe') {
        if (!Array.isArray(target.swipes)) return conflict('no-swipes');
        const count = meta.swipeCount != null ? Number(meta.swipeCount) : null;
        if (meta.targetFp && messageFingerprint(target) === meta.targetFp && (count == null || target.swipes.length === count)) {
            return { action: 'apply', mode: 'swipe' };
        }
        // 页面断流前可能已把「新滑动 + 半截文字」存了下来：前缀没变且半截是完整文本的前缀 → 替换重来。
        if (count != null && target.swipes.length === count + 1 && target.swipe_id === count && meta.swipesHash) {
            const prefix = target.swipes.slice(0, count).map((x) => String(x ?? ''));
            if (hashString(JSON.stringify(prefix)) === meta.swipesHash) {
                const partial = String(target.swipes[count] ?? target.mes ?? '');
                if (partial === '' || partial === '...' || String(item?.text || '').startsWith(partial)) {
                    return { action: 'apply', mode: 'swipe', replacePartial: true, swipeCount: count };
                }
            }
        }
        return conflict('target-changed');
    }
    if (!Array.isArray(target.swipes)) return conflict('no-swipes');
    if (meta.targetFp && messageFingerprint(target) === meta.targetFp) {
        return { action: 'apply', mode: 'continue', baseLen: String(target.mes || '').length };
    }
    // continue 可能已被存成「原文 + 半截续写」：核对原文前缀（baseFp/baseLen）再补全。
    const baseLen = Number(meta.continueBaseLen);
    if (Number.isInteger(baseLen) && baseLen >= 0 && meta.continueBaseFp
        && String(target.mes || '').length >= baseLen
        && hashString(String(target.mes || '').slice(0, baseLen)) === meta.continueBaseFp) {
        const partial = String(target.mes || '').slice(baseLen);
        if (String(item?.text || '').startsWith(partial)) {
            return { action: 'apply', mode: 'continue', baseLen };
        }
    }
    return conflict('target-changed');
}

function cloneExtra(value) {
    try { return JSON.parse(JSON.stringify(value ?? {})); } catch { return { ...(value || {}) }; }
}

/** 群聊恢复时临时切到说话的角色（和 BackgroundGen 一样，只包住 saveReply）。 */
async function withSpeaker(meta, ctx, st) {
    if (!meta?.group || !meta?.speaker?.avatar || !st?.setCharacterId || !st?.setCharacterName) return () => {};
    const characters = Array.isArray(ctx?.characters) ? ctx.characters : [];
    const index = characters.findIndex((c) => c && c.avatar === meta.speaker.avatar);
    if (index < 0) return () => {};
    const prevId = ctx.characterId;
    const prevName = ctx.name2;
    try {
        st.setCharacterId(index);
        st.setCharacterName(meta.speaker.name || characters[index].name || '');
    } catch {
        return () => {};
    }
    return () => {
        try {
            st.setCharacterId(prevId);
            st.setCharacterName(prevName);
        } catch { /* ignore */ }
    };
}

/**
 * 把一条已完成的捕获写回聊天：严格走酒馆自己的收尾流程，保存仍由浏览器发。
 * forceNormal=true 用于冲突时用户选择「追加到末尾」。
 */
async function finalizeCapture(item, ctx, chatId, plan, { forceNormal = false } = {}) {
    if (typeof ctx?.saveReply !== 'function') return { applied: false, reason: 'no-saveReply' };
    const meta = item.meta || {};
    const mode = forceNormal ? 'normal' : (plan?.mode || 'normal');
    const st = await loadSTModule();
    const cleanUpMessage = typeof ctx.cleanUpMessage === 'function'
        ? ctx.cleanUpMessage
        : (typeof st?.cleanUpMessage === 'function' ? st.cleanUpMessage : null);
    let rawText = String(item.text || '');
    let reasoning = String(item.reasoning || '');
    try {
        const rx = await loadRegexModule();
        if (typeof rx?.getRegexedString === 'function' && rx?.regex_placement) {
            reasoning = rx.getRegexedString(reasoning, rx.regex_placement.REASONING);
        }
    } catch { /* 正则引擎不可用就不套 */ }
    if (ctx.powerUserSettings?.trim_spaces) reasoning = reasoning.trim();
    if (mode === 'continue') {
        const last = ctx.chat[ctx.chat.length - 1];
        const current = String(last?.mes || '');
        const baseLen = Number.isInteger(Number(plan?.baseLen))
            ? Math.max(0, Math.min(current.length, Number(plan.baseLen)))
            : current.length;
        rawText = current.slice(0, baseLen) + rawText;
    }
    const isContinue = mode === 'continue';
    let text = rawText;
    if (cleanUpMessage) {
        try {
            text = cleanUpMessage({ getMessage: rawText, isImpersonate: false, isContinue, displayIncompleteSentences: false });
        } catch { text = rawText; }
    }
    if (!text && !reasoning) return { applied: false, reason: 'empty' };

    if (plan?.removeOld && typeof ctx.deleteLastMessage === 'function') {
        try { await ctx.deleteLastMessage(); } catch { /* saveReply 会按当前长度放 */ }
    }
    const restoreSpeaker = await withSpeaker(meta, ctx, st);
    try {
        if (mode === 'swipe') {
            const last = ctx.chat[ctx.chat.length - 1];
            if (last && plan?.replacePartial && Number.isInteger(plan.swipeCount)) {
                if (Array.isArray(last.swipes)) last.swipes.length = Math.min(plan.swipeCount, last.swipes.length);
                if (Array.isArray(last.swipe_info)) last.swipe_info.length = Math.min(plan.swipeCount, last.swipe_info.length);
                last.swipe_id = plan.swipeCount;
            }
            if (last) last.swipe_id = Array.isArray(last.swipes) ? last.swipes.length : 0;
        }
        await ctx.saveReply({
            type: mode === 'continue' ? 'appendFinal' : mode === 'swipe' ? 'swipe' : 'normal',
            getMessage: text,
            title: '',
            swipes: Array.isArray(item.swipes) ? item.swipes : [],
            reasoning,
            imageUrls: Array.isArray(item.images) ? item.images : [],
            reasoningSignature: item.signature || null,
        });
    } finally {
        restoreSpeaker();
    }
    const message = ctx.chat[ctx.chat.length - 1];
    if (!message || message.is_user === true) return { applied: false, reason: 'not-applied' };
    // 打上捕获 id 标记：别的设备/刷新后据此判断「已经写过」，不会重复补。
    message.extra = message.extra && typeof message.extra === 'object' ? message.extra : {};
    message.extra.stmdGenId = item.id;
    // 前端写回的是完整回复（已经过酒馆收尾/正则），打上完成标记：
    // 后端核对磁盘时不会因为「格式化后正文比捕获原文短」误判成半截。
    message.extra.stmdGenFinal = true;
    if (meta.startedAt || item.startedAt) message.gen_started = new Date(Number(meta.startedAt || item.startedAt));
    if (item.finishedAt) message.gen_finished = new Date(Number(item.finishedAt));
    if (item.finishedAt) message.send_date = new Date(Number(item.finishedAt)).toISOString();
    if (mode === 'swipe' || mode === 'continue') {
        try {
            if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id)) {
                message.swipes[message.swipe_id] = message.mes;
                if (Array.isArray(message.swipe_info)) {
                    message.swipe_info[message.swipe_id] = {
                        send_date: message.send_date,
                        gen_started: message.gen_started,
                        gen_finished: message.gen_finished,
                        extra: cloneExtra(message.extra),
                    };
                }
            }
            const sync = typeof ctx.syncMesToSwipe === 'function' ? ctx.syncMesToSwipe : st?.syncMesToSwipe;
            if (typeof sync === 'function') sync(ctx.chat.length - 1);
        } catch { /* 滑动信息同步失败不影响正文 */ }
    }
    try {
        // 普通回复的 saveReply 是在打标记之前把 message.extra 复制进 swipe_info 的，这里统一再同步一次，
        // 让 message.extra 与当前滑动槽的 extra 都带完成标记。
        const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
        const info = Array.isArray(message.swipe_info) ? message.swipe_info[swipeId] : null;
        if (info && typeof info === 'object') info.extra = cloneExtra(message.extra);
    } catch { /* ignore */ }
    try { ctx.updateMessageBlock?.(ctx.chat.length - 1, message); } catch { /* ignore */ }
    // 写回成功，下面一定会弹 restored/restoredSaveFailed：先把冷启动通知权记到这条已有 toast 上，
    // 避免保存观察器里的 ack 回调抢先弹一次、随后这里又弹一次。
    finishBootRecovery(item.id);
    noteUnsaved(item.id, String(ctx.chatId || chatId));
    await flushPersist();
    const saved = !genRuntime.unsaved || genRuntime.unsaved.id !== String(item.id);
    toast(saved
        ? t('resumeGen.restored', { count: text.length })
        : t('resumeGen.restoredSaveFailed', { count: text.length }), []);
    return { applied: true, saved };
}

/**
 * 后端直接写进聊天的是模型原文；前端回来后按酒馆非流式收尾再跑一遍
 * cleanUpMessage / 正则，把这条消息升级成格式化版本。不调用模型 API。
 */
async function reformatBackendMessage(item, ctx, chatId, index) {
    const message = ctx.chat?.[index];
    const meta = item.meta || {};
    if (!message || message.is_user === true) return { applied: false, reason: 'no-message' };
    if (message.extra?.stmdBackend !== true) return { applied: true, saved: true, skipped: true };
    if (message.extra?.stmdBackendFormatted === true) return { applied: true, saved: true, skipped: true };
    // 用户如果已经手动改过这条消息，就不要再拿后端原文覆盖；按用户改过的为准。
    if (message.extra?.stmdBackendRawHash
        && hashString(String(message.mes || '')) !== message.extra.stmdBackendRawHash) {
        return { applied: true, saved: true, skipped: true, reason: 'edited' };
    }
    const st = await loadSTModule();
    const cleanUpMessage = typeof ctx.cleanUpMessage === 'function'
        ? ctx.cleanUpMessage
        : (typeof st?.cleanUpMessage === 'function' ? st.cleanUpMessage : null);
    if (!cleanUpMessage) return { applied: false, reason: 'no-cleanUpMessage' };
    const mode = MAIN_TYPES.has(String(meta.type)) ? String(meta.type) : 'normal';
    const rawText = String(item.text || '');
    let reasoning = String(item.reasoning || '');
    try {
        const rx = await loadRegexModule();
        if (typeof rx?.getRegexedString === 'function' && rx?.regex_placement) {
            reasoning = rx.getRegexedString(reasoning, rx.regex_placement.REASONING);
        }
    } catch { /* 正则引擎不可用就保留原文 */ }
    if (ctx.powerUserSettings?.trim_spaces) reasoning = reasoning.trim();
    let text = rawText;
    try {
        text = cleanUpMessage({
            getMessage: mode === 'continue' ? String(message.mes || '') : rawText,
            isImpersonate: false,
            isContinue: mode === 'continue',
            displayIncompleteSentences: false,
        });
    } catch { /* 清理失败就用原文 */ }
    if (!text && !reasoning) return { applied: false, reason: 'empty' };
    const prev = message.extra && typeof message.extra === 'object' ? message.extra : {};
    const nextExtra = { ...prev, stmdBackend: true, stmdGenId: item.id, stmdBackendFormatted: true };
    if (mode === 'continue') {
        const storedReasoning = String(prev.reasoning || '');
        const prevLen = Number.isInteger(Number(prev.stmdPrevReasoningLen))
            ? Math.min(Number(prev.stmdPrevReasoningLen), storedReasoning.length)
            : Math.max(0, storedReasoning.length - String(item.reasoning || '').length);
        nextExtra.reasoning = storedReasoning.slice(0, prevLen) + reasoning;
    } else {
        nextExtra.reasoning = reasoning;
    }
    const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    if (Array.isArray(message.swipes)) message.swipes[swipeId] = text;
    else message.swipes = [text];
    if (Array.isArray(message.swipe_info)) {
        const info = message.swipe_info[swipeId] && typeof message.swipe_info[swipeId] === 'object' ? message.swipe_info[swipeId] : {};
        message.swipe_info[swipeId] = {
            ...info,
            send_date: message.send_date,
            gen_started: message.gen_started,
            gen_finished: message.gen_finished,
            extra: { ...(info.extra || {}), ...nextExtra },
        };
    } else {
        message.swipe_info = [{
            send_date: message.send_date,
            gen_started: message.gen_started,
            gen_finished: message.gen_finished,
            extra: { ...nextExtra },
        }];
    }
    message.mes = text;
    message.extra = nextExtra;
    try { ctx.updateMessageBlock?.(index, message); } catch { /* ignore */ }
    // 补格式化成功，下面一定会弹 restored/restoredSaveFailed：先把冷启动通知权记到这条已有 toast 上。
    finishBootRecovery(item.id);
    noteUnsaved(item.id, String(ctx.chatId || chatId));
    await flushPersist();
    const saved = !genRuntime.unsaved || genRuntime.unsaved.id !== String(item.id);
    toast(saved
        ? t('resumeGen.restored', { count: text.length })
        : t('resumeGen.restoredSaveFailed', { count: text.length }), []);
    return { applied: true, saved };
}

function handleManual(item) {
    markRecovered(item.id);
    consumePending(item.id);
    // 手动处理自带提示，不算“自动取回完成”：清冷启动跟踪且不弹“已取回”。
    dropBootRecovery(item.id);
    // 这条已确认捕获交给用户手动处理：不再让它把阶段条留在“正在取回结果…”。
    completeConfirmedRecovery(item.id);
    toast(t('resumeGen.completedManual', { count: String(item.text || '').length }), [
        [t('resumeGen.copy'), () => void copyText(item.text)],
        [t('resumeGen.putIntoInput'), () => putIntoInput(item.text)],
    ]);
}

async function discardCapture(item) {
    markRecovered(item.id);
    consumePending(item.id);
    // 用户丢弃不算“已取回”：先清冷启动跟踪，避免随后的 ack 触发完成通知。
    dropBootRecovery(item.id);
    recordDiagnostic('conflict', {
        id: item?.id || '', type: item?.meta?.type || '', phase: 'conflict',
        decision: 'discard', reason: 'discarded', ok: true,
    });
    await ackCapture(item.id, 'discarded');
}

function promptConflict(item, ctx, chatId, reason) {
    // 冲突/失败等用户决定：不再由冷启动逻辑显示“正在取回结果…”，也不弹“已取回”。
    dropBootRecovery(item.id);
    const askedAt = Number(conflictAsked.get(item.id) || 0);
    if (Date.now() - askedAt < CONFLICT_REASK_MS) return false;
    const shown = toast(t('resumeGen.conflict', { count: String(item.text || '').length }), [
        [t('resumeGen.appendEnd'), () => {
            deferred.delete(item.id);
            conflictAsked.delete(item.id);
            recordDiagnostic('conflict', {
                id: item?.id || '', type: item?.meta?.type || '', phase: 'conflict',
                decision: 'append', reason: String(reason || ''), ok: true,
            });
            noteRecoveryAwaitingUser(item.id, false);
            void finalizeCapture(item, ctx, chatId, { action: 'apply', mode: 'normal' }, { forceNormal: true })
                .then((result) => {
                    if (result?.applied) completeConfirmedRecovery(item.id);
                    else console.warn('[stmd-resume] append failed', reason, result);
                });
        }],
        [t('resumeGen.later'), () => {
            deferred.add(item.id);
            conflictAsked.delete(item.id);
            recordDiagnostic('conflict', {
                id: item?.id || '', type: item?.meta?.type || '', phase: 'conflict',
                decision: 'later', reason: String(reason || ''), ok: true,
            });
            // 用户选择以后再说：不再等这条捕获，清跟踪并收起（不是“已结束”，结果还没补回）。
            abandonConfirmedRecovery(item.id);
        }],
        [t('resumeGen.discard'), () => {
            conflictAsked.delete(item.id);
            noteRecoveryAwaitingUser(item.id, false);
            void discardCapture(item);
        }],
    ]);
    if (!shown) return false;
    // 提示确实弹出来了才记时间；没有 DOM（单测/无界面）不能留下 120 秒的空轮询。
    conflictAsked.set(item.id, Date.now());
    // 冲突等用户选择期间不显示“已结束”，也先暂停兜底倒计时。
    noteRecoveryAwaitingUser(item.id, true);
    recordDiagnostic('conflict', {
        id: item?.id || '', type: item?.meta?.type || '', phase: 'conflict',
        decision: 'prompt', reason: String(reason || ''), ok: true, generating: generatingNow(),
    });
    console.warn('[stmd-resume] conflict, waiting for user', reason, item.id);
    return true;
}

/**
 * 只有真正要接管（重载文件 / 增量写回 / 补格式化并保存）之前，才把本页的
 * chatMetadata.integrity 对齐到后端写入后的值；本地比后端新、没有接管的场景不能对齐，
 * 否则酒馆之后的保存会拿旧内存覆盖后端刚写进去的回复。
 */
function alignCommittedIntegrity(ctx, item) {
    if (!item?.committedIntegrity) return;
    if (ctx?.chatMetadata && typeof ctx.chatMetadata === 'object') {
        ctx.chatMetadata.integrity = String(item.committedIntegrity);
    }
}

/**
 * 本地聊天里已经有这条捕获的完整消息（stmdGenFinal / stmdBackend / stmdBackendFormatted，
 * 或正文已经是完整捕获文本）：
 * - 后端写入的原文（stmdBackend）先补跑酒馆格式化，再 ack；
 * - 已经完整/已格式化：直接确认删除捕获，绝不把好的消息回退成半截/重写一遍。
 * 返回 'acked' 或 'retry'。
 */
async function settleCommittedMessage(item, ctx, chatId, local) {
    const message = ctx.chat?.[local.index];
    if (message?.extra?.stmdBackend === true && message?.extra?.stmdBackendFormatted !== true) {
        // 真正要改这条消息并保存：先对齐 integrity。
        alignCommittedIntegrity(ctx, item);
        const result = await reformatBackendMessage(item, ctx, chatId, local.index);
        if (result?.applied) {
            if (result.saved) {
                const removed = await ackCapture(item.id, 'backend-formatted');
                if (removed) {
                    markRecovered(item.id);
                    consumePending(item.id);
                    resetRecoverBackoff();
                    return 'acked';
                }
            }
            return 'retry';
        }
        console.warn('[stmd-resume] backend format failed', item.id, result?.reason || '');
        return 'retry';
    }
    const removed = await ackCapture(item.id, 'backend-committed');
    if (removed) {
        markRecovered(item.id);
        consumePending(item.id);
        resetRecoverBackoff();
        return 'acked';
    }
    return 'retry';
}

/**
 * 后端已经把回复写进聊天文件：停止本地这条生成，让酒馆从文件重载当前聊天。
 * 这样前端内存里旧的「生成中 / 半截」状态会被后端落盘的记录覆盖，而不是再写一次。
 */
async function reloadAfterBackendCommit(ctx, item) {
    if (generatingNow()) {
        // 旧捕获不能无条件停掉当前的新生成：pending 已经是另一条捕获时绝不打断。
        const pending = readPending();
        if (pending?.id && String(pending.id) !== String(item?.id)) return false;
        try { ctx.stopGeneration?.(); } catch { /* ignore */ }
        try { ctx.activateSendButtons?.(); } catch { /* ignore */ }
        await new Promise((resolve) => setTimeout(resolve, 120));
    }
    const st = await loadSTModule();
    const reload = typeof ctx.reloadCurrentChat === 'function' ? ctx.reloadCurrentChat : st?.reloadCurrentChat;
    if (typeof reload !== 'function') return false;
    try {
        await reload();
        return true;
    } catch {
        return false;
    }
}

export const ResumeGen = {
    init() {
        if (installed) return;
        installed = true;
        // 诊断：记录本次页面会话（设备/浏览器/版本字段）并接上切后台/离页上报；失败不影响恢复。
        try { initDiagnostics(); } catch { /* ignore */ }
        // 阶段条只在「功能开启、显示子开关开着且 fetch 包装仍挂着」时显示；关掉/卸载后下一拍自动收起。
        try { setStageGate(() => enabled() && stageDisplayEnabled() && Boolean(originalFetch)); } catch { /* ignore */ }
        try { window.__stmdResumeGen = true; window.__stmdGenProxyEnabled = enabled(); } catch { /* ignore */ }
        // 上线探针：服务端日志能确认「页面加载了哪个版本、代理开没开」
        try {
            if (Backend.available()) fetch('/api/plugins/tavern-tools/gen-ping?version=' + encodeURIComponent(window.__STMD_VERSION__ || '?')
                + '&enabled=' + (enabled() ? '1' : '0'), { keepalive: true }).catch(() => {});
        } catch { /* ignore */ }

        // 自愈：旧版本绑定丢失导致开关被卡在关闭，这里只修一次
        try {
            if (localStorage.getItem(ENABLED_KEY) === '0' && !localStorage.getItem('stmd.genproxy.healed')) {
                localStorage.setItem(ENABLED_KEY, '1');
                localStorage.setItem('stmd.genproxy.healed', '1');
            }
        } catch { /* ignore */ }

        // 开关被关掉时明确提示一次：否则切后台会静默丢内容
        if (!enabled()) {
            try {
                if (!sessionStorage.getItem('stmd.genproxy.notice')) {
                    sessionStorage.setItem('stmd.genproxy.notice', '1');
                    toast(t('resumeGen.turnedOff'), [[t('resumeGen.turnOn'), () => { localStorage.setItem(ENABLED_KEY, '1'); location.reload(); }]]);
                }
            } catch { /* ignore */ }
        }

        // 真正的 fetch 接管交给 FeatureHost：确认有后端、并且用户开着「后台生成恢复」时才挂上。
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                nudgeResumeStreams();
                void flushPersist();
                void this.recover();
                void this.watchdog();
                // 回到页面时恢复流程会重新跑：重置 recovering 的兜底截止时间，
                // 不让后台期间被节流的定时器在切回前台瞬间抢先结束“正在取回结果…”。
                armRecoveringOnForeground();
            }
        });
        window.addEventListener?.('online', () => { nudgeResumeStreams(); void flushPersist(); void this.recover(); });
        window.addEventListener?.('pageshow', () => { nudgeResumeStreams(); void this.recover(); });
        document.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target.closest('#mes_stop') : null;
            if (!target) return;
            // 先告诉插件「用户主动停了」：代理那边的上游请求要销毁，否则模型会一直生成到结束
            void this.stopServer();
            // 点停止没反应时（abortController 已经不在了），1 秒后自己再判断一次
            setTimeout(() => void this.watchdog(true), 1000);
        }, false);
        // 生成中每 5 秒对比一次服务端状态：前端可能早就断了，但 UI 还停在「生成中」
        setInterval(() => {
            if (document.body.dataset.generating) void this.watchdog();
        }, 5000);
        // 轻量巡检：别的设备发起的后台生成 / 本轮没收到的捕获，最多 20 秒内会被发现
        setInterval(() => {
            if (document.visibilityState !== 'hidden' && !document.body?.dataset?.generating) void this.recover();
        }, 20000);
        try {
            const ctx = SillyTavern.getContext();
            const started = ctx.eventTypes?.GENERATION_STARTED || 'generation_started';
            ctx.eventSource?.on?.(started, (type, _options, dryRun) => {
                if (!dryRun) {
                    clearStopSafetyTimer();
                    if (MAIN_TYPES.has(type)) stopCapturePoll();
                }
                if (!dryRun && type === 'regenerate') {
                    try {
                        const current = SillyTavern.getContext();
                        const last = current.chat?.[current.chat.length - 1];
                        genRuntime.replacedFp = last && last.is_user !== true ? messageFingerprint(last) : '';
                    } catch { genRuntime.replacedFp = ''; }
                } else if (!dryRun) {
                    genRuntime.replacedFp = '';
                }
                noteGenerationStarted(type, dryRun);
                // 主生成（normal/regenerate/swipe/continue）开始：阶段条先显示“正在组装提示词…”，
                // 诊断记一条 generation-start，导出时能看出“开始过但请求没发出去”。
                if (!dryRun && MAIN_TYPES.has(type)) {
                    // 新一轮生成开始：旧捕获的 recovering 跟踪/兜底全部作废，绝不能让它覆盖新阶段。
                    clearConfirmedRecovery();
                    // 冷启动 recovering 的阶段条控制权交给新生成；旧捕获跟踪保留，等新生成收尾后再继续恢复。
                    releaseBootStageOwnership();
                    if (enabled()) {
                        recordDiagnostic('generation-start', {
                            type,
                            phase: 'prepare',
                            reason: 'prompt-assembly',
                            generating: true,
                        });
                        if (originalFetch) showStage('assembling');
                        else hideStage();
                    } else {
                        hideStage();
                    }
                }
            });
            // 生成结束把类型清掉：不然 quiet 的标记会留到下一次没有 STARTED 事件的内部请求，
            // 让它被误当成 quiet 而绕过捕获。
            ctx.eventSource?.on?.(ctx.eventTypes?.GENERATION_ENDED || 'generation_ended', () => {
                noteGenerationEnded();
                stopCapturePoll();
                clearStopSafetyTimer();
                // 服务端已确认接管、只是客户端断线时，外层 ENDED 并不能代表结果已经补回：
                // 显示“正在取回结果…”；普通结束仍显示“已结束”。
                handleGenerationEnded();
            });
            // 用户停止：短暂显示“已停止”，并给“组装阶段被冻结、请求没发出”的卡死留一个按钮兜底。
            ctx.eventSource?.on?.(ctx.eventTypes?.GENERATION_STOPPED || 'generation_stopped', () => {
                stopCapturePoll();
                // 用户主动停止：不再等这条确认捕获，后续 ENDED 也不能把“已停止”改成“正在取回结果…”。
                clearConfirmedRecovery();
                finishStage('stopped');
                scheduleStopSafety();
            });
            // 酒馆自己收尾（saveReply 里 emit）时给消息打捕获 id：之后刷新/换设备都能判断「已经写过」。
            ctx.eventSource?.on?.(ctx.eventTypes?.MESSAGE_RECEIVED || 'message_received', (rawIndex) => {
                try {
                    const pending = readPending();
                    if (!pending?.id) return;
                    const current = SillyTavern.getContext();
                    if (String(current.chatId || '') !== String(pending.chatId || '')) return;
                    const message = current.chat?.[Number(rawIndex)];
                    if (!message || message.is_user === true) return;
                    const extra = message.extra && typeof message.extra === 'object' ? message.extra : {};
                    extra.stmdGenId = pending.id;
                    // 正常读完的流式/非流式响应：在酒馆保存前补上完成标记。
                    if (isStreamFinal(pending.id)) extra.stmdGenFinal = true;
                    message.extra = extra;
                    // 酒馆在 emit MESSAGE_RECEIVED 之前已经 syncMesToSwipe 过；这里把当前滑动槽也补上，
                    // 否则刷新后按 swipe_info.extra 判断的地方会缺完成标记。
                    try {
                        const swipeId = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
                        const info = Array.isArray(message.swipe_info) ? message.swipe_info[swipeId] : null;
                        if (info && typeof info === 'object') {
                            info.extra = { ...(info.extra && typeof info.extra === 'object' ? info.extra : {}), ...extra };
                        }
                    } catch { /* ignore */ }
                } catch { /* ignore */ }
            });
            // 页面重开时 init 里那次 recover 往往还没打开聊天（拿不到 chatId），等聊天加载后再查一遍。
            // 切聊天时先把旧聊天的冷启动跟踪/阶段条清掉（只隐藏自己显示的 recovering）。
            const onChatChanged = () => {
                resetBootRecovery();
                setTimeout(() => void this.recover(), 1500);
            };
            ctx.eventSource?.on?.(ctx.eventTypes?.CHAT_CHANGED || 'chat_id_changed', onChatChanged);
        } catch { /* ignore */ }
        // 上次被系统杀掉、重新打开页面的场景
        void this.recover();
    },

    /**
     * 点「停止」时通知插件停掉服务端那条生成。
     * 不清 pending：清掉了看门狗就没有服务端状态可查。
     */
    async stopServer() {
        if (!enabled()) return;
        if (!Backend.available('0.8.2')) return;
        const pending = readPending();
        if (!pending?.id) return;
        try {
            const headers = await getHeaders();
            await fetchWithTimeout(`${PLUGIN_BASE}/generation/stop?id=${encodeURIComponent(pending.id)}`, { method: 'POST', headers }, 10000);
        } catch { /* 插件没装 / 网络断了：不影响前端停止 */ }
    },

    /**
     * 生成看门狗：前端可能卡在「生成中」——切后台时 iOS 会冻结 fetch，那个请求永远不 settle，
     * 酒馆的 Generate() 走不到 finally，于是 body.dataset.generating 一直为 true，发送按钮不回来。
     * 判据只用服务端事实：这条生成在服务端是否还在 running；连续两次都不是 running 才动手。
     */
    async watchdog(force = false) {
        if (!enabled()) return;
        if (!Backend.available('0.8.2')) return;
        try {
            if (!document.body.dataset.generating) return;
            const pending = readPending();
            if (!pending?.id) return;
            const chatCtx = SillyTavern.getContext();
            if (!pendingForChat(pending, String(chatCtx.chatId || ''), chatCtx.chat)) return;
            if (Date.now() - Number(pending.startedAt || 0) < 10000) return;
            // 上一次看门狗请求可能因为切后台永远不 settle：超过 30 秒视为失效，允许重新进入
            if (genRuntime.watchBusy && Date.now() - Number(genRuntime.watchBusyAt || 0) < 30000) return;
            genRuntime.watchBusy = true;
            genRuntime.watchBusyAt = Date.now();

            let data = null;
            /** 服务端明确说「这条捕获已经不存在」（404）——不是还在跑，也不能一直等。 */
            let missing = false;
            try {
                const headers = await getHeaders();
                const response = await fetchWithTimeout(`/api/plugins/tavern-tools/generation/get?id=${encodeURIComponent(pending.id)}&light=1`, { headers }, 8000);
                if (response.ok) {
                    data = await response.json().catch(() => null);
                    if (data && data.ok === false && data.reason === 'not-found') missing = true;
                } else if (response.status === 404) {
                    missing = true;
                }
            } catch { /* 取不到就下次再说 */ } finally {
                genRuntime.watchBusy = false;
            }
            if (!missing && data?.status === 'running') {
                genRuntime.stuck = 0;
                return;
            }
            const settled = missing || Boolean(data && data.ok === true && ['ok', 'error', 'stopped'].includes(data.status));
            if (!settled) return;
            genRuntime.stuck = (genRuntime.stuck || 0) + 1;
            const stale = Boolean(data?.finishedAt && Date.now() - Number(data.finishedAt) > STUCK_AFTER_MS);
            // 捕获已经不存在：这一轮就强制收尾，别让 UI 永远停在「生成中」。
            if (!(missing || genRuntime.stuck >= 2 || (force && genRuntime.stuck >= 1) || stale)) return;

            console.warn('[stmd-resume] 前端卡在生成中，按服务端状态强制恢复');
            if (missing) {
                recordDiagnostic('watchdog', {
                    id: pending.id, type: pending.type || '', httpStatus: 404, phase: 'watchdog',
                    decision: 'missing', reason: 'capture-not-found', ok: false, generating: true, stale,
                    attempt: genRuntime.stuck,
                });
            }
            recordDiagnostic('watchdog', {
                id: pending.id, type: pending.type || '', phase: 'watchdog', decision: 'force-finish',
                reason: missing ? 'capture-not-found' : (force ? 'forced' : (stale ? 'stale' : 'settled')),
                ok: true, generating: true, stale, attempt: genRuntime.stuck,
                waitMs: Math.max(0, Date.now() - Number(pending.startedAt || 0)),
                ...(missing ? { httpStatus: 404 } : {}),
            });
            genRuntime.stuck = 0;
            if (missing) {
                // 捕获没了：pending 留着也没用，清掉免得后续看门狗/恢复反复查一条不存在的捕获。
                console.warn('[stmd-resume] watchdog: capture not found (404); force finish', pending.id);
                consumePending(pending.id);
            }
            const ctx = SillyTavern.getContext();
            try { ctx.stopGeneration?.(); } catch { /* ignore */ }
            try { ctx.activateSendButtons?.(); } catch { /* ignore */ }
            genRuntime.retry = 0;
            void this.recover();
        } catch { /* 看门狗自己不能抛 */ }
    },

    /** 回来时检查：这个聊天有没有已完成/正在生成的后台捕获。 */
    async recover() {
        if (!enabled()) return;
        if (!Backend.available(MIN_BACKEND)) return;
        if (genRuntime.unsaved) void flushPersist();
        if (genRuntime.recovering && Date.now() - Number(genRuntime.recoveringAt || 0) < 30000) return;
        let ctx;
        try { ctx = SillyTavern.getContext(); } catch { return; }
        const chatId = String(ctx.chatId || '');
        if (!chatId || !Array.isArray(ctx.chat) || !ctx.chat.length) return;
        genRuntime.recovering = true;
        genRuntime.recoveringAt = Date.now();
        try {
            const headers = await getHeaders();
            const response = await fetchWithTimeout(`${PLUGIN_BASE}/generation/sync?chat=${encodeURIComponent(chatId)}&light=1`, { headers }, 12000);
            if (!response.ok) return;
            const data = await response.json();
            if (!data?.ok || !Array.isArray(data.items)) return;
            const items = data.items.filter(Boolean);
            // 冷启动取回：识别本页加载前开始的旧捕获（running 时显示 recovering；完成后通知）。
            syncBootRecovery(items, chatId);
            let running = false;
            /** 这一轮结束后是否还有活要等下一轮（冲突 / 等生成收尾 / 保存重试）：有就不能把已排的定时器取消。 */
            let retryPending = false;
            const retry = (ms) => { retryPending = true; scheduleRecover(ms); };
            for (const item of items) {
                if (!item?.id || alreadyRecovered(item.id)) continue;
                // 已确认捕获还在服务端（running / 已结束待写回）：恢复仍在推进，延长兜底时间；
                // 冲突等用户选择期间（awaitingUser）由用户决定，不在这里延长也不收尾。
                if (confirmedCapture && String(confirmedCapture.id) === String(item.id)) {
                    if (!confirmedCapture.awaitingUser) {
                        const phaseNow = currentStagePhase();
                        if (phaseNow === 'recovering' || phaseNow === 'reconnecting') {
                            confirmedCapture.graceTried = false;
                            scheduleRecoveringFallback(RECOVERING_TIMEOUT_MS);
                        }
                    }
                }
                const localForDiag = findCaptureMessage(ctx.chat, item);
                const diagBase = {
                    hasLocal: Boolean(localForDiag),
                    complete: localForDiag ? localForDiag.complete : false,
                    generating: generatingNow(),
                };
                if (item.status === 'running') {
                    running = true;
                    logRecoverDecision(item, 'wait', { ...diagBase, reason: 'running' });
                    continue;
                }
                // 出错/被停止的生成只要已经收到正文或思维链，就绝不静默删除：
                // 酒馆自己遇到停止/出错也会保留已经生成的部分。完全空的捕获才直接清掉。
                if (item.status === 'error' || item.status === 'stopped') {
                    const hasContent = Boolean(String(item.text || '').trim() || String(item.reasoning || '').trim());
                    if (!hasContent) {
                        logRecoverDecision(item, 'empty-clean', { ...diagBase, reason: 'empty-' + item.status, ok: true });
                        markRecovered(item.id);
                        consumePending(item.id);
                        completeConfirmedRecovery(item.id);
                        dropBootRecovery(item.id);
                        void ackCapture(item.id, 'empty-' + item.status);
                        continue;
                    }
                    console.warn('[stmd-resume] capture ended ' + item.status + ' with content; recover it once', item.id);
                }
                if (!['ok', 'error', 'stopped'].includes(item.status)) continue;
                if (!String(item.text || '').trim() && !String(item.reasoning || '').trim()) continue;
                if (item.finishedAt && Date.now() - Number(item.finishedAt) > RECOVER_WINDOW_MS) {
                    logRecoverDecision(item, 'expired', { ...diagBase, reason: 'older-than-7d', ok: true });
                    markRecovered(item.id);
                    consumePending(item.id);
                    completeConfirmedRecovery(item.id);
                    dropBootRecovery(item.id);
                    void ackCapture(item.id, 'expired');
                    continue;
                }
                // 后端已直接把回复写进聊天文件：前端以文件为准，先停本地生成再从文件重载；
                // 然后对后端写入的原文补跑酒馆自己的 cleanUpMessage / 正则，再保存、ack。
                if (item.backendCommitted) {
                    // 刚在本页补写完、还没确认落盘时，先让保存重试跑，不能凭本页内存直接 ack。
                    if (genRuntime.unsaved && genRuntime.unsaved.id === String(item.id)) {
                        logRecoverDecision(item, 'wait', { ...diagBase, reason: 'unsaved-save-retry' });
                        void flushPersist();
                        continue;
                    }
                    let local = findCaptureMessage(ctx.chat, item);
                    if (local?.complete) {
                        // 本地已经有这条捕获的完整消息（带完成标记，或正文已经是完整版）：
                        // 只做必要的补格式化或 ack，绝不回退重写成半截/再写一遍。
                        const message = ctx.chat[local.index];
                        const needsFormat = message?.extra?.stmdBackend === true && message?.extra?.stmdBackendFormatted !== true;
                        // 需要改消息时，酒馆还在流式写 / 有生成在跑就先等；纯 ack 不碰聊天，可以直接做。
                        if (needsFormat && generatingNow()) {
                            logRecoverDecision(item, 'wait', { ...diagBase, complete: true, reason: 'generating-format' });
                            retry(2000);
                            continue;
                        }
                        const settled = await settleCommittedMessage(item, ctx, chatId, local);
                        if (settled === 'acked') {
                            logRecoverDecision(item, needsFormat ? 'reformat-backend' : 'ack', {
                                ...diagBase, complete: true,
                                reason: needsFormat ? 'backend-formatted' : 'backend-committed', ok: true,
                            });
                        } else {
                            logRecoverDecision(item, 'wait', {
                                ...diagBase, complete: true,
                                reason: needsFormat ? 'format-retry' : 'ack-retry', ok: false,
                            });
                            retry(2000);
                        }
                        continue;
                    }
                    const generating = generatingNow();
                    const pending = readPending();
                    const pendingIsThis = Boolean(pending?.id && String(pending.id) === String(item.id));
                    const pendingIsOther = Boolean(pending?.id && String(pending.id) !== String(item.id));
                    const newerGeneration = Number(genRuntime.generationStartedAt || 0)
                        > Number(item.finishedAt || item.startedAt || 0);
                    const tail = Array.isArray(ctx.chat) && ctx.chat.length ? ctx.chat[ctx.chat.length - 1] : null;
                    const newUserAtTail = tail?.is_user === true
                        && Date.parse(String(tail.send_date || '')) > Number(item.startedAt || 0);

                    // 后端已写入时以文件为准。重新生成过程中酒馆会先把旧回复从内存里 pop 掉，
                    // 本地最后一条变成 user，reconcile 会报 no-old-reply——这不是用户改了聊天，
                    // 而是生成被打断后的正常中间态；本地没有比服务端更新就允许重载。
                    const expectedLen = Number.isInteger(Number(item.meta?.index))
                        ? Number(item.meta.index) + 1
                        : Number.POSITIVE_INFINITY;
                    const localLen = Array.isArray(ctx.chat) ? ctx.chat.length : 0;
                    const localPlan = reconcileCapture(item, ctx);
                    let incrementalPlan = null;
                    if (localPlan.action === 'apply') {
                        incrementalPlan = localPlan;
                    } else if (localPlan.action === 'conflict' && localPlan.reason === 'no-old-reply'
                        && item.meta?.type === 'regenerate' && Number(item.meta?.index) === localLen) {
                        // 旧回复已经被 ST 从内存里 pop 掉：本地只补回这条新回复，不整页重载。
                        incrementalPlan = { action: 'apply', mode: 'normal' };
                    }
                    if (incrementalPlan) {
                        // 后端已提交的增量写回不能在酒馆仍流式写同一消息时执行（会跟 ST 抢同一条）；
                        // 有生成在跑就先等它自己收尾，绝不在这里停当前生成。
                        if (generating) {
                            logRecoverDecision(item, 'wait', { ...diagBase, reason: 'generating-incremental' });
                            retry(2000);
                            continue;
                        }
                        const claim = await claimCapture(item.id);
                        if (!claim.ok) {
                            logRecoverDecision(item, 'claim-fail', {
                                ...diagBase, reason: claim.reason || 'failed', ok: false,
                            });
                            if (claim.reason === 'not-found') {
                                markRecovered(item.id);
                                consumePending(item.id);
                                completeConfirmedRecovery(item.id);
                                dropBootRecovery(item.id);
                                continue;
                            }
                            // 别的设备正在写 / 暂时网络失败：等下一轮，但不阻塞后面的捕获。
                            retry();
                            continue;
                        }
                        startLeaseTimer(item.id);
                        // 真正增量接管（改写并保存）之前才对齐 integrity，保存才不会被酒馆拒。
                        alignCommittedIntegrity(ctx, item);
                        const result = await finalizeCapture(item, ctx, chatId, incrementalPlan);
                        if (!result?.applied) {
                            stopLeaseTimer();
                            await releaseLease(item.id);
                            resetRecoverBackoff();
                            logRecoverDecision(item, 'write-fail', {
                                ...diagBase, reason: result?.reason || 'apply-failed', mode: incrementalPlan.mode, ok: false,
                            });
                            promptConflict(item, ctx, chatId, result?.reason || 'apply-failed');
                            continue;
                        }
                        resetRecoverBackoff();
                        logRecoverDecision(item, 'incremental', {
                            ...diagBase, reason: 'applied', mode: incrementalPlan.mode,
                            saved: Boolean(result.saved), complete: true, ok: true,
                        });
                        // 内容已真正增量写回聊天：这条确认捕获的 recovering 可以收尾了。
                        completeConfirmedRecovery(item.id);
                        retry(1200);
                        return;
                    }
                    if (localLen <= expectedLen) {
                        // 酒馆还卡在生成中：只有能确认「不是这条捕获、也不是新一轮生成」时，
                        // 才允许停掉本地这条卡死的生成并从文件重载；否则先等，不能误杀新生成。
                        if (generating && (pendingIsThis || pendingIsOther || newerGeneration || newUserAtTail
                            || local?.complete === false)) {
                            const waitReason = pendingIsOther ? 'pending-other'
                                : pendingIsThis ? 'pending-this'
                                    : newerGeneration ? 'newer-generation'
                                        : newUserAtTail ? 'new-user-tail' : 'local-partial';
                            logRecoverDecision(item, 'wait', { ...diagBase, reason: waitReason });
                            retry(2000);
                            continue;
                        }
                        console.warn('[stmd-resume] backend committed; reload chat from file', item.id);
                        // 真正接管（重载聊天）之前才对上 integrity；重载失败时还原，避免拿新 integrity 盖旧内存。
                        const prevIntegrity = ctx.chatMetadata && typeof ctx.chatMetadata === 'object'
                            ? ctx.chatMetadata.integrity
                            : undefined;
                        alignCommittedIntegrity(ctx, item);
                        const reloaded = await reloadAfterBackendCommit(ctx, item);
                        if (reloaded) {
                            logRecoverDecision(item, 'reload', { ...diagBase, reason: 'backend-committed', ok: true });
                            try { ctx = SillyTavern.getContext(); } catch { /* ignore */ }
                            local = findCaptureMessage(ctx.chat, item);
                            if (local?.complete) {
                                const reloadedMessage = ctx.chat?.[local.index];
                                const needsFormat = reloadedMessage?.extra?.stmdBackend === true
                                    && reloadedMessage?.extra?.stmdBackendFormatted !== true;
                                const settled = await settleCommittedMessage(item, ctx, chatId, local);
                                if (settled === 'acked') {
                                    logRecoverDecision(item, needsFormat ? 'reformat-backend' : 'ack', {
                                        hasLocal: true, complete: true, generating: false,
                                        reason: needsFormat ? 'backend-formatted' : 'backend-committed', ok: true,
                                    });
                                } else {
                                    logRecoverDecision(item, 'wait', {
                                        hasLocal: true, complete: true, generating: false,
                                        reason: needsFormat ? 'format-retry' : 'ack-retry', ok: false,
                                    });
                                    retry(2000);
                                }
                                continue;
                            }
                            logRecoverDecision(item, 'wait', {
                                ...diagBase, reason: 'reload-incomplete', ok: false,
                            });
                            retry(2000);
                            continue;
                        }
                        if (prevIntegrity !== undefined && ctx.chatMetadata && typeof ctx.chatMetadata === 'object') {
                            ctx.chatMetadata.integrity = prevIntegrity;
                        }
                        // 重载不可用 / 失败：不能 ack，交给冲突提示，别让这条捕获卡住后面的捕获。
                        if (deferred.has(item.id)) continue;
                        resetRecoverBackoff();
                        logRecoverDecision(item, 'write-fail', { ...diagBase, reason: 'reload-failed', ok: false });
                        promptConflict(item, ctx, chatId, 'reload-failed');
                        continue;
                    }
                    // 本地比后端新且没有可安全接管的位置：不能无条件对齐 integrity，也不能 ack；
                    // 让用户选择（追加到末尾 / 以后再说 / 丢弃），同时继续处理后面的捕获。
                    if (deferred.has(item.id)) continue;
                    resetRecoverBackoff();
                    logRecoverDecision(item, 'conflict', {
                        ...diagBase, reason: local?.complete === false ? 'local-partial' : 'chat-length-changed',
                    });
                    promptConflict(item, ctx, chatId, local?.complete === false ? 'local-partial' : 'chat-length-changed');
                    continue;
                }
                // 这条回复还在等保存确认：先让保存重试跑，别急着算「已写进聊天」
                if (genRuntime.unsaved && genRuntime.unsaved.id === String(item.id)) {
                    logRecoverDecision(item, 'wait', { ...diagBase, reason: 'unsaved-save-retry' });
                    void flushPersist();
                    continue;
                }
                if (chatHasCapture(ctx.chat, item)) {
                    // 内存里已经有这条消息 ≠ 磁盘已经保存成功。以前这里直接 ack，结果
                    // 页面刷新后聊天文件还是旧的、新回复彻底丢失。现在重新保存，
                    // 由保存观察器（onChatSaveSettled）在确认落盘后再 ack。
                    logRecoverDecision(item, 'save', {
                        ...diagBase, hasLocal: true, reason: 'already-in-chat', ok: true,
                    });
                    noteUnsaved(item.id, chatId);
                    void flushPersist();
                    continue;
                }
                if (generatingNow()) {
                    // 服务端早就结束了，本地却还卡在“生成中”：只有确认是这条捕获自己的本地生成卡住
                    // 才停掉本地流；pending 是别的捕获（用户新开的一轮）时绝不打断，先等它收尾。
                    const stale = Boolean(item.finishedAt && Date.now() - Number(item.finishedAt) > STUCK_AFTER_MS);
                    const pending = readPending();
                    const sameCapture = Boolean(pending?.id && String(pending.id) === String(item.id));
                    if (!stale || !sameCapture) {
                        logRecoverDecision(item, 'wait', {
                            ...diagBase, reason: sameCapture ? 'generating' : 'pending-other',
                        });
                        retry(2000);
                        continue;
                    }
                    logRecoverDecision(item, 'watchdog', {
                        ...diagBase, reason: 'stale-local', ok: true,
                    });
                    try { ctx.stopGeneration?.(); } catch { /* ignore */ }
                    try { ctx.activateSendButtons?.(); } catch { /* ignore */ }
                }
                if (deferred.has(item.id)) continue;
                const plan = reconcileCapture(item, ctx);
                if (plan.action === 'manual') {
                    logRecoverDecision(item, 'manual', { ...diagBase, reason: plan.reason || 'legacy', ok: true });
                    handleManual(item);
                    continue;
                }
                // 冲突只提示用户，不能 return 阻塞后面已经完成的捕获。
                if (plan.action === 'conflict') {
                    resetRecoverBackoff();
                    logRecoverDecision(item, 'conflict', { ...diagBase, reason: plan.reason || 'conflict' });
                    promptConflict(item, ctx, chatId, plan.reason);
                    continue;
                }
                // 写之前先向服务端认领：多设备/多标签页同时看到同一条捕获时只有一个能写
                const claim = await claimCapture(item.id);
                if (!claim.ok) {
                    logRecoverDecision(item, 'claim-fail', {
                        ...diagBase, reason: claim.reason || 'failed', ok: false,
                    });
                    if (claim.reason === 'not-found') {
                        markRecovered(item.id);
                        consumePending(item.id);
                        completeConfirmedRecovery(item.id);
                        dropBootRecovery(item.id);
                        continue;
                    }
                    // 别的设备正在写 / 暂时网络失败：等下一轮（指数退避）再看
                    retry();
                    continue;
                }
                startLeaseTimer(item.id);
                const result = await finalizeCapture(item, ctx, chatId, plan);
                if (!result?.applied) {
                    stopLeaseTimer();
                    await releaseLease(item.id);
                    resetRecoverBackoff();
                    logRecoverDecision(item, 'write-fail', {
                        ...diagBase, reason: result?.reason || 'apply-failed', mode: plan.mode, ok: false,
                    });
                    promptConflict(item, ctx, chatId, result?.reason || 'apply-failed');
                    continue;
                }
                resetRecoverBackoff();
                logRecoverDecision(item, 'write-back', {
                    ...diagBase, reason: 'applied', mode: plan.mode, saved: Boolean(result.saved), ok: true,
                });
                // 内容已真正写回/补回聊天：这条确认捕获的 recovering 可以收尾了。
                completeConfirmedRecovery(item.id);
                retry(1200);
                return;
            }
            // 冲突提示 120 秒后会自动消失；用户既没点「以后再说」也没处理时，
            // 到点再跑一次 recover，重新给一个处理入口，不能永久静默。
            // 已选「以后再说」/已恢复的捕获从表中清掉，不再为空档排轮询。
            let nextConflictAt = Number.POSITIVE_INFINITY;
            const now = Date.now();
            for (const [id, askedAt] of [...conflictAsked]) {
                if (deferred.has(id) || alreadyRecovered(id)) {
                    conflictAsked.delete(id);
                    continue;
                }
                nextConflictAt = Math.min(nextConflictAt, Number(askedAt) + CONFLICT_REASK_MS);
            }
            if (Number.isFinite(nextConflictAt)) retry(Math.max(500, nextConflictAt - now));
            if (running && document.visibilityState !== 'hidden') {
                retry();
            } else if (!retryPending) {
                resetRecoverBackoff();
                cancelRecoverTimer();
            }
        } catch {
            // 取不到就按退避再来（断网期间不会每 2s 猛打）
            scheduleRecover();
        } finally {
            genRuntime.recovering = false;
        }
    },

    /** 导出诊断日志（与恢复面板、PerfLog 面板的导出按钮共用 ResumeDiag.exportDiagnostics）。 */
    exportDiagnostics(options) {
        return exportDiagnosticsFile(options);
    },
};

// 设为可挂载模块：有后端（>=0.8.131）且用户开启「后台生成恢复」时，才挂 fetch 包装。
FeatureHost.registerFeature({
    id: 'resumeGen',
    needs: { minVersion: MIN_BACKEND, cap: 'generation' },
    isEnabled: () => enabled(),
    mount: installFetchWrapper,
    unmount: unmountFetchWrapper,
});
