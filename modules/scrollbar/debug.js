import { t } from '../shared/messages.js';

/** 从 Scrollbar.js 拆出：debug。成员在门面里合并成同一个对象，this 指向不变。 */
export const debugMethods = {
    /** 设备自检：在屏幕上跑一组断言（真机没有 JS 控制台，靠截图读结果） */
    _selfTest(show) {
        if (!show) {
            this._selfTestEl?.remove();
            this._selfTestEl = null;
            if (this._selfTestTimer) clearInterval(this._selfTestTimer);
            this._selfTestTimer = null;
            return;
        }
        if (this._selfTestEl) return;
        const el = document.createElement('div');
        el.id = 'stmd-selftest';
        el.setAttribute('popover', 'manual');
        el.style.cssText = 'position:fixed;inset:auto 6px 6px auto;margin:0;z-index:99998;pointer-events:none;'
            + 'background:rgba(0,0,0,.78);color:#9f9;font:10px/1.45 monospace;padding:5px 7px;border-radius:5px;'
            + 'white-space:pre-wrap;max-width:calc(100vw - 16px)';
        document.body.appendChild(el);
        try { el.showPopover(); } catch (e) { /* 老内核 */ }
        this._selfTestEl = el;
        this._selfTestTick();
        this._selfTestTimer = setInterval(() => this._selfTestTick(), 1200);
    },

    /** 跑一遍断言并渲染成一行行 ✓/✗（✗ 后面带实际值，方便截图定位） */
    _selfTestTick() {
        const el = this._selfTestEl;
        if (!el) return;
        const out = [];
        const mark = (ok, detail) => out.push((ok === null ? '·' : ok ? '✓' : '✗') + (detail !== undefined && detail !== '' ? '(' + detail + ')' : ''));
        const sc = this._lastScroller;
        const g = this._geom;
        const thumb = this._overlayThumb;
        const thumbR = thumb?.getBoundingClientRect();
        const scR = sc?.getBoundingClientRect();
        const cs = sc ? getComputedStyle(sc) : null;
        const padT = cs ? (parseFloat(cs.paddingTop) || 0) : 0;

        // ① 覆盖层与路径
        mark(!!this._overlayEl && !!thumb, this._railMode ? 'rail' : 'fixed');
        // ② 时间线状态
        if (this._railMode) mark(!this._timelineBroken, this._timelineBroken ? (this._timelineWhy || 'broken') : (this._timelineChecked ? 'on' : '…'));
        else mark(null, 'n/a');
        // ③ 贴边：滑块右缘 vs 容器右缘
        const dRight = thumbR && scR ? Math.round(scR.right - thumbR.right) : null;
        mark(dRight === null ? null : Math.abs(dRight) <= 2, dRight);
        // ④ 不横拖：设置 scrollLeft 应无效
        let panned = null;
        if (sc) {
            const prev = sc.scrollLeft;
            sc.scrollLeft = 30;
            panned = sc.scrollLeft > 0;
            sc.scrollLeft = prev;
        }
        mark(panned === null ? null : !panned, panned === null ? '' : panned ? 'PANNED' : '');
        // ⑤ 行程 + ⑥ 映射：当前比例下 实际位移 应等于 比例×行程（不打断滚动）
        const travel = g && g.active ? g.travel : 0;
        // 主页还没进会话 / 容器不可滚时，没有行程是正常状态，不报错
        if (!sc || !g) mark(null, 'no-scroll');
        else mark(travel > 0, travel ? Math.round(travel) : 0);
        if (sc && thumbR && travel > 0 && scR) {
            const ratio = (sc.scrollTop || 0) / Math.max(1, sc.scrollHeight - sc.clientHeight);
            const baseTop = this._railMode ? (this._overlayEl.getBoundingClientRect().top - padT) : g.top;
            const actual = thumbR.top - baseTop;
            const expect = ratio * travel;
            mark(Math.abs(actual - expect) <= 3, Math.round(actual - expect));
        } else mark(null, 'idle');
        // ⑦ 材质盒（文字）：字形应落在滑块盒内
        const fit = thumb?.querySelector('.stmd-fit');
        if (fit && thumbR) {
            const fr = fit.getBoundingClientRect();
            const inside = fr.left >= thumbR.left - 1 && fr.right <= thumbR.right + 1 && fr.top >= thumbR.top - 1 && fr.bottom <= thumbR.bottom + 1;
            mark(inside, Math.round(fr.width) + 'x' + Math.round(fr.height));
        } else mark(null, 'bar');
        // ⑧ 模型名称显示（最后一条 AI 消息上是否有 wrapper）
        const ctx = window.SillyTavern?.getContext?.();
        const mdEnabled = !!(ctx?.extensionSettings?.model_display?.enabled);
        const hasChat = !!(ctx && ctx.chatId && Array.isArray(ctx.chat) && ctx.chat.some((m) => !m.is_user));
        const mes = document.querySelectorAll('#chat .mes:not([is_user="true"])');
        const lastMes = mes[mes.length - 1];
        if (!mdEnabled) mark(null, 'off');
        else if (!hasChat) mark(null, 'no-chat');   // 主页/欢迎页没有会话，不该算失败
        else if (!lastMes) mark(null, 'no-mes');
        else mark(!!lastMes.querySelector('.model-display-wrapper'), lastMes.querySelector('.model-display-wrapper') ? '' : 'missing');

        // ⑨ 白名单状态
        if (this.getSettings().onlyChat === false) mark(null, 'wl:off');
        else mark(true, 'wl:' + this._whitelistSelectors().join('|'));

        el.textContent = t('scrollbarDebug.selfTest') + (this._railMode ? 'rail' : 'fixed') + '  ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '\n' + out.join(' ');
    },

    /** 调试 HUD：屏幕上显示帧率与计数，用来在真机上定位卡顿（不参与应用/快照） */
    _hud(show) {
        if (!show) {
            this._hudEl?.remove();
            this._hudEl = null;
            if (this._hudRaf) cancelAnimationFrame(this._hudRaf);
            this._hudRaf = 0;
            return;
        }
        if (this._hudEl) return;
        const el = document.createElement('div');
        el.id = 'stmd-hud';
        // 放到浏览器顶层（Popover）：页面上任何 transform/filter 都不会把 fixed 带跑
        el.setAttribute('popover', 'manual');
        el.style.cssText = 'position:fixed;inset:auto auto 6px 6px;margin:0;z-index:99999;pointer-events:none;'
            + 'background:rgba(0,0,0,.72);color:#9f9;font:10px/1.35 monospace;padding:4px 6px;border-radius:4px;white-space:pre';
        if (this._railMode) {
            const host = this._lastScroller || document.getElementById('chat') || document.body;
            host.insertBefore(el, host.firstChild);
        } else {
            document.body.appendChild(el);
        }
        try { el.showPopover(); } catch (e) { /* 老内核没有 popover，退回普通 fixed */ }
        this._hudEl = el;
        let last = performance.now();
        let frames = 0;
        const loop = (t) => {
            frames++;
            if (t - last >= 500) {
                const fps = Math.round((frames * 1000) / (t - last));
                frames = 0;
                last = t;
                const d = this._dbg;
                const sc = this._lastScroller;
                const g = this._geom;
                const tlState = !this._timelineOk ? 'unsupported' : (this._timelineBroken ? ('broken:' + (this._timelineWhy || '?')) : (this._timelineChecked ? 'on' : 'probing'));
                el.textContent = 'fps ' + fps
                    + '\nframe ' + d.frames + '  measure ' + d.measures
                    + '\nscroller ' + (sc ? (sc.id || sc.className || sc.tagName) : '-')
                    + '\ntimeline ' + tlState + '  travel ' + (g && g.active ? Math.round(g.travel) : '-')
                    + '\nmode ' + (this._railMode ? 'rail' : 'fixed') + '  cap ' + this._capFlags
                    + '\nrect ' + (this._overlayThumb ? (() => { const q = this._overlayThumb.getBoundingClientRect(); return Math.round(q.left) + ',' + Math.round(q.top) + ' ' + Math.round(q.width) + 'x' + Math.round(q.height); })() : '-') + '  gap ' + (this._gap ? Math.round(this._gap) : '-') + '  sm ' + (this._appliedSettings().autoSmooth !== false ? 'on' : 'off')
                    + '\ngeom ' + (g && g.active ? 'on' : 'off') + '  vis ' + (this._overlayEl?.classList.contains('stmd-visible') ? 1 : 0);
            }
            if (this._hudEl) this._hudRaf = requestAnimationFrame(loop);
        };
        this._hudRaf = requestAnimationFrame(loop);
    },
};
