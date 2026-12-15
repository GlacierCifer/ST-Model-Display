var l={_host:null,_terminalInfo:null,_terminalLoading:null,_terminalRunning:!1,_logLoading:null,template(){return`
                            <details class="stmd-term" id="stmd_backend_terminal_box">
                                <summary class="stmd-term-summary">
                                    <span class="stmd-term-dot"></span>
                                    <span>后端终端（黑框）</span>
                                    <span class="stmd-term-platform" id="stmd_terminal_platform">检测中…</span>
                                </summary>
                                <div class="stmd-term-body">
                                    <div class="stmd-term-note">直接在这台后端机器上执行，当前目录 <span id="stmd_terminal_cwd">…</span>。仅管理员账户可用；命令权限等同运行酒馆的账号。</div>
                                    <pre class="stmd-term-output" id="stmd_terminal_output"></pre>
                                    <div class="stmd-term-row">
                                        <span class="stmd-term-prompt" id="stmd_terminal_prompt">$</span>
                                        <textarea id="stmd_terminal_input" rows="1" spellcheck="false" autocomplete="off" placeholder="输入命令，Ctrl+Enter 发送"></textarea>
                                        <button type="button" id="stmd_terminal_send">发送</button>
                                    </div>
                                    <div class="stmd-term-meta" id="stmd_terminal_meta"></div>
                                </div>
                            </details>
                            <details class="stmd-codebox" id="stmd_backend_log_box">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>实时后端</span>
                                    <span class="stmd-code-sub" id="stmd_log_source">点开读取</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">酒馆控制台（点 开始.bat 出来的那个黑框）的最近输出，只读。点击「刷新最新」重新读取；仅管理员账户可用。</div>
                                    <div class="stmd-code-tools">
                                        <button type="button" id="stmd_log_refresh">刷新最新</button>
                                    </div>
                                    <div class="stmd-code-meta" id="stmd_log_meta"></div>
                                    <pre class="stmd-code-view" id="stmd_log_view"></pre>
                                </div>
                            </details>`},mount(t){if(this._host)return;this._host=t;let e=document.getElementById("stmd_devtools_slot");if(!e)return;e.innerHTML=this.template(),this.bind();let n=document.getElementById("stmd_backend_terminal_box");n&&(n.open=!0),this.ensureTerminalInfo()},bind(){let t=document.getElementById("stmd_terminal_send");t&&t.dataset.bound!=="1"&&(t.dataset.bound="1",t.addEventListener("click",()=>{this.sendTerminalCommand()}),document.getElementById("stmd_terminal_input")?.addEventListener("keydown",n=>{n.key==="Enter"&&(n.ctrlKey||n.metaKey)&&(n.preventDefault(),n.stopImmediatePropagation(),this.sendTerminalCommand())}));let e=document.getElementById("stmd_log_refresh");if(e&&e.dataset.bound!=="1"){e.dataset.bound="1",e.addEventListener("click",()=>{this.refreshBackendLog()});let n=document.getElementById("stmd_backend_log_box");n?.addEventListener("toggle",()=>{n.open&&this.refreshBackendLog()})}},async ensureTerminalInfo(){return this._terminalInfo?(this._terminalInfo.available!==!1&&this.renderTerminalInfo(),this._terminalInfo):this._terminalLoading?this._terminalLoading:(this._terminalLoading=(async()=>{try{let t=await this._host.fetchJson("/api/plugins/tavern-tools/terminal/info",{method:"GET"});if(t.status===200&&t.body?.ok)return this._terminalInfo=t.body,this.renderTerminalInfo(),t.body;if(t.status===403){this._terminalInfo={available:!1,admin:!1,reason:"admin-only"};let e=document.getElementById("stmd_terminal_platform");e&&(e.textContent="无权限")}else{this._terminalInfo={available:!1,reason:t.status===404?"old-backend":"offline"};let e=document.getElementById("stmd_terminal_platform");e&&(e.textContent=t.status===404?"旧后端":"不可用")}return this._terminalInfo}catch{return null}finally{this._terminalLoading=null}})(),this._terminalLoading)},renderTerminalInfo(){let t=this._terminalInfo;if(!t||t.available===!1)return;let e=document.getElementById("stmd_terminal_platform");e&&(e.textContent=t.label||t.platform||"");let n=document.getElementById("stmd_terminal_cwd");n&&(n.textContent=t.cwd||"");let o=document.getElementById("stmd_terminal_prompt");o&&(o.textContent=t.prompt||"$");let s=document.getElementById("stmd_terminal_input");s&&(s.placeholder="输入命令，Ctrl+Enter 发送");let d=document.getElementById("stmd_terminal_output");d&&!d.textContent&&(d.textContent=`${t.label||"后端"} · ${t.cwd||""}
输入命令后点「发送」（Ctrl+Enter 也行）。
`)},async sendTerminalCommand(){if(this._terminalRunning)return;let t=document.getElementById("stmd_terminal_input"),e=document.getElementById("stmd_terminal_send"),n=document.getElementById("stmd_terminal_output"),o=document.getElementById("stmd_terminal_meta"),s=String(t?.value||"").trim();if(!s){t?.focus();return}this._terminalRunning=!0,e&&(e.disabled=!0),o&&(o.textContent="运行中…");let d=this._terminalInfo?.prompt||"$",i=r=>{n&&(n.textContent+=r,n.scrollTop=n.scrollHeight)};i(`
${d} ${s}
`),t&&(t.value="");try{let r=await this._host.fetchJson("/api/plugins/tavern-tools/terminal/run",{method:"POST",body:JSON.stringify({command:s}),timeoutMs:125e3}),a=r.body;if(!r.status||r.status===502||r.status===503||r.status===504){i(`
[连接中断（${r.status||"无响应"}）：后端可能在重启，等它回来…]
`),o&&(o.textContent="等待后端重启…"),await this.waitForTerminalBackend();return}if(!a){i(`
[HTTP ${r.status}：后端没有返回可读结果]
`),o&&(o.textContent="失败");return}if(r.status===409){i(`
[上一条命令还在运行]
`),o&&(o.textContent="忙");return}if(r.status!==200){i(`
[HTTP ${r.status}：${a.reason||""}]
`),o&&(o.textContent="失败");return}a.stdout&&i(String(a.stdout).replace(/\n?$/,`
`)),a.stderr&&i(String(a.stderr).replace(/\n?$/,`
`)),!a.stdout&&!a.stderr&&i(`(无输出)
`),a.timedOut?i(`
[超时 ${Math.round((Number(a.durationMs)||0)/1e3)}s，进程已终止]
`):a.error?i(`
[${a.error}]
`):i(`
[退出码 ${a.exitCode??"?"} · ${((Number(a.durationMs)||0)/1e3).toFixed(1)}s]
`),a.truncated&&i(`[输出过长，已截断]
`),o&&(o.textContent=a.ok?"完成":a.timedOut?"超时":"有错误"),a.timedOut||await this.checkTerminalBackendAfterCommand(s)}catch(r){i(`
[终端请求出错：${r?.message||r}]
`),o&&(o.textContent="出错")}finally{this._terminalRunning=!1,e&&(e.disabled=!1),t?.focus()}},async checkTerminalBackendAfterCommand(t){if(/\b(restart|reboot|reload|stop|start|kill|st-ctl\.sh|supervisorctl|systemctl)\b|重启/i.test(t)){await new Promise(e=>setTimeout(e,900));try{if((await fetch("/api/plugins/tavern-tools/health",{cache:"no-store"})).ok)return}catch{}await this.waitForTerminalBackend()}},async waitForTerminalBackend(t=9e4){let e=document.getElementById("stmd_terminal_output"),n=document.getElementById("stmd_terminal_meta"),o=a=>{e&&(e.textContent+=a,e.scrollTop=e.scrollHeight)},s=Date.now(),d=null;for(;Date.now()-s<t;){try{let a=await fetch("/api/plugins/tavern-tools/health",{cache:"no-store"});if(a.ok){d=await a.json().catch(()=>null);break}}catch{}await new Promise(a=>setTimeout(a,1500))}if(!d)return o(`
[等待 ${Math.round(t/1e3)}s 后端没有回来；如果这是停止命令，请手动启动酒馆后刷新页面]
`),n&&(n.textContent="后端未回来"),!1;o(`
[后端已恢复 v${d.version||"?"}，正在重新获取状态…]
`),n&&(n.textContent="后端已恢复，刷新状态…"),this._terminalInfo=null;let i=document.getElementById("stmd_log_source");i&&(i.textContent="点开读取");try{await this._host.probeAll({force:!0})}catch{}return await this.ensureTerminalInfo(),document.getElementById("stmd_backend_log_box")?.open&&await this.refreshBackendLog(),o(`[状态已重新获取 · v${this._host.backendVersion()||d.version||"?"}]
`),n&&(n.textContent="重启完成，状态已刷新"),!0},async refreshBackendLog(){if(this._logLoading)return this._logLoading;let t=document.getElementById("stmd_log_view"),e=document.getElementById("stmd_log_meta"),n=document.getElementById("stmd_log_source"),o=document.getElementById("stmd_log_refresh");return o&&(o.disabled=!0),e&&(e.textContent="读取中…"),this._logLoading=(async()=>{try{let s=await this._host.fetchJson("/api/plugins/tavern-tools/log?lines=300",{method:"GET",timeoutMs:3e4});if(s.status===200&&s.body?.ok){t&&(t.textContent=s.body.text||"(控制台暂时没有输出)",t.scrollTop=t.scrollHeight);let d=Array.isArray(s.body.sources)?s.body.sources.map(i=>i.label).filter(Boolean):[];return n&&(n.textContent=d.length?d.join(" + "):"已读取"),e&&(e.textContent=`${new Date(s.body.fetchedAt||Date.now()).toLocaleTimeString()} 刷新 · 最近 ${s.body.lineCount??300} 行${s.body.truncated?" · 已截断":""}${s.body.note?` · ${s.body.note}`:""}`),!0}return t&&(t.textContent=`读取失败（${s.body?.reason||s.status}）${s.body?.hint?`
${s.body.hint}`:""}`),e&&(e.textContent="读取失败"),n&&(n.textContent="读取失败"),!1}catch(s){return t&&(t.textContent=`读取失败：${s?.message||s}`),e&&(e.textContent="读取失败"),n&&(n.textContent="读取失败"),!1}finally{this._logLoading=null,o&&(o.disabled=!1)}})(),this._logLoading}};export{l as Devtools};
