/**
 * 后台生成恢复的状态集中处。
 *
 * 以前这些状态散在 ResumeGen 的 localStorage 读写与 this._stuck / this._retry /
 * this._recovering / this._watchBusy / currentGenerationType 上：初始化、切回前台、换聊天、
 * 5 秒看门狗、3 秒重试、停止按钮都能改一半状态；判断「这条 pending 还算不算当前这一轮」
 * 的规则也写了两份。这里只放状态和判断，不碰 DOM / fetch，方便单测。
 */

const PENDING_KEY = 'stmd.gen.pending';
const RECOVERED_KEY = 'stmd.gen.recovered';

export function readPending() {
    try {
        return JSON.parse(localStorage.getItem(PENDING_KEY) || 'null');
    } catch {
        return null;
    }
}

export function writePending(value) {
    try {
        if (value) localStorage.setItem(PENDING_KEY, JSON.stringify(value));
        else localStorage.removeItem(PENDING_KEY);
    } catch { /* ignore */ }
}

/**
 * 只消费「还是同一条」的 pending（传 null = 无条件清）。
 * 慢半拍的旧请求收尾，不能把新一次生成刚写进来的 pending 一起清掉。
 */
export function consumePending(id) {
    const current = readPending();
    if (current && (!id || current.id === id)) writePending(null);
}

/** 同一条捕获只处理一次：否则每次切回页面都会重放旧内容。 */
export function markRecovered(id) {
    try {
        if (id) localStorage.setItem(RECOVERED_KEY, String(id));
    } catch { /* ignore */ }
}

export function alreadyRecovered(id) {
    try {
        return Boolean(id) && localStorage.getItem(RECOVERED_KEY) === String(id);
    } catch {
        return false;
    }
}

/** 生成 / 恢复 / 看门狗的运行时状态（不落盘）。 */
export const genRuntime = {
    generationType: '',
    /** regenerate 时被替换掉的旧回复指纹（GENERATION_STARTED 时旧回复还在内存里） */
    replacedFp: '',
    stuck: 0,
    retry: 0,
    /** 最近一次非 quiet 生成开始的时间：recover 用它区分「旧捕获」和「用户刚开的新一轮生成」。 */
    generationStartedAt: 0,
    recovering: false,
    watchBusy: false,
    /**
     * 内存里的回复还没确认写进聊天文件：{ id: 捕获 id, chatId, at: 记下的时间 }。
     * 「流读完」不等于「落盘成功」—— 酒馆的 saveChat 会把网络错误吞掉，这里留给重试器。
     */
    unsaved: null,
};

/**
 * 这条 pending 还能不能当成「当前聊天、当前这一轮」的捕获？不能就返回 null。
 *
 * - pending 要属于当前聊天（旧格式没有 chatId 的也不信任）；
 * - 如果聊天最后一条已经是更新的 user 消息（发送时间晚于 pending.startedAt），
 *   那它是上一轮留下的旧 pending（新请求还没写新 id），不能用。
 */
export function pendingForChat(pending, chatId, chat) {
    if (!pending?.id || pending.chatId !== chatId) return null;
    const tail = Array.isArray(chat) && chat.length ? chat[chat.length - 1] : null;
    const sentAt = tail?.is_user ? Date.parse(String(tail.send_date || '')) : 0;
    if (sentAt && !(Number(pending.startedAt) >= sentAt)) return null;
    return pending;
}

/**
 * GENERATION_STARTED：非 quiet 的新一轮生成开始就作废旧 pending，
 * 并清掉看门狗计数（否则上一轮残留的 _stuck 会误伤新的生成）。
 */
export function noteGenerationStarted(type, dryRun = false) {
    if (dryRun) return;
    genRuntime.generationType = type || '';
    if (type === 'quiet') return;
    genRuntime.stuck = 0;
    genRuntime.retry = 0;
    genRuntime.generationStartedAt = Date.now();
    consumePending(null);
}

/**
 * GENERATION_ENDED：清掉类型标记。
 * 以前 quiet 的标记会一直留到下一次 GENERATION_STARTED；中间若有 generateRaw 之类
 * 不发 STARTED 的请求，会被误当成 quiet 而绕过捕获。
 */
export function noteGenerationEnded() {
    genRuntime.generationType = '';
    genRuntime.generationStartedAt = 0;
}
