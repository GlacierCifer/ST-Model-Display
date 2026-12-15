var l={_host:null,_terminalInfo:null,_terminalLoading:null,_terminalRunning:!1,_codeFiles:null,_codeCurrent:null,_codeLoading:null,_codeUnavailable:!1,_codeReq:0,template(){return`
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
                            <details class="stmd-codebox" id="stmd_backend_code_box">
                                <summary class="stmd-code-summary">
                                    <span class="stmd-code-dot"></span>
                                    <span>实时后端</span>
                                    <span class="stmd-code-sub" id="stmd_code_version">点开读取</span>
                                </summary>
                                <div class="stmd-code-body">
                                    <div class="stmd-code-note">只读查看 SillyTavern 当前安装目录里的服务端源码（server.js、src/** 等，每次从磁盘读取）。仅管理员账户可用；不含 data、config、secrets、public 前端。</div>
                                    <div class="stmd-code-tools">
                                        <select id="stmd_code_file" aria-label="选择后端源码文件"></select>
                                        <button type="button" id="stmd_code_refresh">刷新</button>
                                    </div>
                                    <div class="stmd-code-meta" id="stmd_code_meta"></div>
                                    <pre class="stmd-code-view" id="stmd_code_view"></pre>
                                </div>
                            </details>`},mount(n){if(this._host)return;this._host=n;let t=document.getElementById("stmd_devtools_slot");if(!t)return;t.innerHTML=this.template(),this.bind();let e=document.getElementById("stmd_backend_terminal_box");e&&(e.open=!0),this.ensureTerminalInfo()},bind(){let n=document.getElementById("stmd_terminal_send");n&&n.dataset.bound!=="1"&&(n.dataset.bound="1",n.addEventListener("click",()=>{this.sendTerminalCommand()}),document.getElementById("stmd_terminal_input")?.addEventListener("keydown",e=>{e.key==="Enter"&&(e.ctrlKey||e.metaKey)&&(e.preventDefault(),e.stopImmediatePropagation(),this.sendTerminalCommand())}));let t=document.getElementById("stmd_code_refresh");if(t&&t.dataset.bound!=="1"){t.dataset.bound="1",t.addEventListener("click",()=>{this.ensureCodeList(!0)});let e=document.getElementById("stmd_code_file");e?.addEventListener("change",()=>{this._codeCurrent=e.value,this.loadCodeFile()});let s=document.getElementById("stmd_backend_code_box");s?.addEventListener("toggle",()=>{s.open&&(this._codeFiles?this.loadCodeFile():this.ensureCodeList())})}},async ensureTerminalInfo(){return this._terminalInfo?(this._terminalInfo.available!==!1&&this.renderTerminalInfo(),this._terminalInfo):this._terminalLoading?this._terminalLoading:(this._terminalLoading=(async()=>{try{let n=await this._host.fetchJson("/api/plugins/tavern-tools/terminal/info",{method:"GET"});if(n.status===200&&n.body?.ok)return this._terminalInfo=n.body,this.renderTerminalInfo(),n.body;if(n.status===403){this._terminalInfo={available:!1,admin:!1,reason:"admin-only"};let t=document.getElementById("stmd_terminal_platform");t&&(t.textContent="无权限")}else{this._terminalInfo={available:!1,reason:n.status===404?"old-backend":"offline"};let t=document.getElementById("stmd_terminal_platform");t&&(t.textContent=n.status===404?"旧后端":"不可用")}return this._terminalInfo}catch{return null}finally{this._terminalLoading=null}})(),this._terminalLoading)},renderTerminalInfo(){let n=this._terminalInfo;if(!n||n.available===!1)return;let t=document.getElementById("stmd_terminal_platform");t&&(t.textContent=n.label||n.platform||"");let e=document.getElementById("stmd_terminal_cwd");e&&(e.textContent=n.cwd||"");let s=document.getElementById("stmd_terminal_prompt");s&&(s.textContent=n.prompt||"$");let r=document.getElementById("stmd_terminal_input");r&&(r.placeholder="输入命令，Ctrl+Enter 发送");let o=document.getElementById("stmd_terminal_output");o&&!o.textContent&&(o.textContent=`${n.label||"后端"} · ${n.cwd||""}
输入命令后点「发送」（Ctrl+Enter 也行）。
`)},async sendTerminalCommand(){if(this._terminalRunning)return;let n=document.getElementById("stmd_terminal_input"),t=document.getElementById("stmd_terminal_send"),e=document.getElementById("stmd_terminal_output"),s=document.getElementById("stmd_terminal_meta"),r=String(n?.value||"").trim();if(!r){n?.focus();return}this._terminalRunning=!0,t&&(t.disabled=!0),s&&(s.textContent="运行中…");let o=this._terminalInfo?.prompt||"$",d=i=>{e&&(e.textContent+=i,e.scrollTop=e.scrollHeight)};d(`
${o} ${r}
`),n&&(n.value="");try{let i=await this._host.fetchJson("/api/plugins/tavern-tools/terminal/run",{method:"POST",body:JSON.stringify({command:r}),timeoutMs:125e3}),a=i.body;if(!i.status||i.status===502||i.status===503||i.status===504){d(`
[连接中断（${i.status||"无响应"}）：后端可能在重启，等它回来…]
`),s&&(s.textContent="等待后端重启…"),await this.waitForTerminalBackend();return}if(!a){d(`
[HTTP ${i.status}：后端没有返回可读结果]
`),s&&(s.textContent="失败");return}if(i.status===409){d(`
[上一条命令还在运行]
`),s&&(s.textContent="忙");return}if(i.status!==200){d(`
[HTTP ${i.status}：${a.reason||""}]
`),s&&(s.textContent="失败");return}a.stdout&&d(String(a.stdout).replace(/\n?$/,`
`)),a.stderr&&d(String(a.stderr).replace(/\n?$/,`
`)),!a.stdout&&!a.stderr&&d(`(无输出)
`),a.timedOut?d(`
[超时 ${Math.round((Number(a.durationMs)||0)/1e3)}s，进程已终止]
`):a.error?d(`
[${a.error}]
`):d(`
[退出码 ${a.exitCode??"?"} · ${((Number(a.durationMs)||0)/1e3).toFixed(1)}s]
`),a.truncated&&d(`[输出过长，已截断]
`),s&&(s.textContent=a.ok?"完成":a.timedOut?"超时":"有错误"),a.timedOut||await this.checkTerminalBackendAfterCommand(r)}catch(i){d(`
[终端请求出错：${i?.message||i}]
`),s&&(s.textContent="出错")}finally{this._terminalRunning=!1,t&&(t.disabled=!1),n?.focus()}},async checkTerminalBackendAfterCommand(n){if(/\b(restart|reboot|reload|stop|start|kill|st-ctl\.sh|supervisorctl|systemctl)\b|重启/i.test(n)){await new Promise(t=>setTimeout(t,900));try{if((await fetch("/api/plugins/tavern-tools/health",{cache:"no-store"})).ok)return}catch{}await this.waitForTerminalBackend()}},async waitForTerminalBackend(n=9e4){let t=document.getElementById("stmd_terminal_output"),e=document.getElementById("stmd_terminal_meta"),s=i=>{t&&(t.textContent+=i,t.scrollTop=t.scrollHeight)},r=Date.now(),o=null;for(;Date.now()-r<n;){try{let i=await fetch("/api/plugins/tavern-tools/health",{cache:"no-store"});if(i.ok){o=await i.json().catch(()=>null);break}}catch{}await new Promise(i=>setTimeout(i,1500))}if(!o)return s(`
[等待 ${Math.round(n/1e3)}s 后端没有回来；如果这是停止命令，请手动启动酒馆后刷新页面]
`),e&&(e.textContent="后端未回来"),!1;s(`
[后端已恢复 v${o.version||"?"}，正在重新获取状态…]
`),e&&(e.textContent="后端已恢复，刷新状态…"),this._terminalInfo=null,this._codeFiles=null,this._codeCurrent=null,this._codeUnavailable=!1,this._codeReq+=1;let d=document.getElementById("stmd_code_version");d&&(d.textContent="点开读取");try{await this._host.probeAll({force:!0})}catch{}return await this.ensureTerminalInfo(),s(`[状态已重新获取 · v${this._host.backendVersion()||o.version||"?"}]
`),e&&(e.textContent="重启完成，状态已刷新"),!0},async ensureCodeList(n=!1){return this._codeLoading?this._codeLoading:this._codeFiles&&!n?this._codeFiles:(this._codeLoading=(async()=>{try{let t=await this._host.fetchJson("/api/plugins/tavern-tools/code/list",{method:"GET"});if(t.status!==200||!t.body?.ok)return t.status===404&&(this._codeUnavailable=!0),null;this._codeFiles=Array.isArray(t.body.files)?t.body.files:[];let e=document.getElementById("stmd_code_version");return e&&(e.textContent=t.body.scope==="sillytavern"?`SillyTavern ${t.body.stVersion||"?"} · ${this._codeFiles.length} 个文件`:`v${t.body.version||"?"} · ${this._codeFiles.length} 个文件`),this.renderCodeFileSelect(),await this.loadCodeFile(),this._codeFiles}catch{return null}finally{this._codeLoading=null}})(),this._codeLoading)},renderCodeFileSelect(){let n=document.getElementById("stmd_code_file");if(!n)return;let t=this._codeFiles||[];if(!this._codeCurrent||!t.some(e=>e.path===this._codeCurrent)){let e=t.find(s=>s.path==="server.js");this._codeCurrent=e?.path||t[0]?.path||null}n.replaceChildren(...t.map(e=>{let s=document.createElement("option");return s.value=e.path,s.textContent=e.path,s})),this._codeCurrent&&(n.value=this._codeCurrent)},async loadCodeFile(){let n=document.getElementById("stmd_code_file");n?.value&&(this._codeCurrent=n.value);let t=this._codeCurrent;if(!t)return;let e=document.getElementById("stmd_code_view"),s=document.getElementById("stmd_code_meta");s&&(s.textContent="读取中…");let r=++this._codeReq,o=await this._host.fetchJson(`/api/plugins/tavern-tools/code/file?path=${encodeURIComponent(t)}`,{method:"GET"});if(r===this._codeReq){if(o.status===200&&o.body?.ok){e&&(e.textContent=o.body.content),s&&(s.textContent=`${o.body.path} · ${o.body.size} bytes · ${new Date(o.body.mtimeMs).toLocaleString()}${o.body.truncated?" · 已截断":""}`);return}o.status===404?(e&&(e.textContent=""),s&&(s.textContent="文件不存在（可能刚被升级替换），点「刷新」重试。")):o.status===403?(this._codeUnavailable=!0,e&&(e.textContent=""),s&&(s.textContent="只有管理员账户可用。")):e&&(e.textContent="",s&&(s.textContent=`读取失败（${o.body?.reason||o.status}）`))}}};export{l as Devtools};
