# 启动耗时基线（2026-12-22）

对比：1.19.71（拆包前，bundle 约 995 KB）vs 1.19.72（按语言拆包 + Beta/Devtools 懒加载）。
测量对象：`https://zhusunnode.com/`，英文 `en-us`，云端酒馆 1.19.1，同一时间窗口内先后测（旧版临时部署 → 测完立即恢复 1.19.72）。
方法：headless Edge，1440×1000，每个样本新建 browser context（冷缓存、清空 `stmd.boot.*` 历史），等 Boot 面板自己的 `welcomeMs` / `settledMs` 落盘后取数；各 3 次取中位数。原始数据见 `docs/perf-baseline-20261222.json`。

| 指标 | 1.19.71 中位（最小–最大） | 1.19.72 中位（最小–最大） | 变化 |
|---|---:|---:|---:|
| 欢迎页稳定 `welcomeMs` | 8954 ms（8594–9464） | 8837 ms（8661–9293） | −117 ms（−1.3%） |
| 完全稳定 `settledMs` | 9397 ms（9356–9880） | 9471 ms（9239–10113） | +74 ms（+0.8%） |
| 扩展开始执行 `extensionLoadedAt` | 5409 ms（5256–5907） | 5719 ms（5475–6408） | **+310 ms（+5.7%）** |
| 扩展加载→欢迎页（`welcomeMs − loadedAt`） | 3557 ms（3185–3698） | 2942 ms（2885–3362） | **−615 ms（−17.3%）** |
| 扩展加载→完全稳定（`settledMs − loadedAt`） | 3988 ms（3973–4100） | 3752 ms（3705–3764） | −236 ms（−5.9%） |
| 扩展请求数（`/ST-Model-Display/`） | 2 | 6 | +4 |
| 扩展传输量（PerformanceResourceTiming `transferSize` 合计） | 302 KB | 266 KB | −36 KB（−11.9%） |

## 怎么读

- 拆包后的**加载后初始化**明显变轻了：扩展开始执行之后到 welcome 少了约 0.6 秒，到 settled 少了约 0.24 秒。
- 但**绝对启动时间没有证明变快**：welcome 差 −117 ms、settled 差 +74 ms，都在 3 次样本的波动范围内；扩展开始执行反而晚了约 310 ms。
- 最可能的原因是拆分后的 shared chunk 成了 `bundle.js` 的静态依赖：浏览器要先下载并求值 `bundle.js`，发现 import 后再发一轮请求取共享块（+sharer chunk 36.4 KB 和 2.1 KB），多一轮 RTT；这次的字节只省了 36 KB，抵不过这一轮延迟。`stmd-Beta-*`（121.8 KB）与语言包在启动链路里，但后者的加载已由 `welcomeAfterLoad` 变短抵消了一部分。
- 结论：**“字节变小 / 懒加载”成立，但“首屏秒数变快”这轮没测出来。** 下一轮若要把绝对时间压下去，应优先处理 shared chunk 的首屏静态请求（把共享模块留在主包、或只让 Beta 的独有代码进懒加载块），而不是继续拆更多小模块。

## 复跑

```powershell
cd D:\AI\Work\stmd-cloud-live\ST-Model-Display
npm run smoke:cloud
npm run perf:baseline -- --runs 3 --out D:\AI\Work\tmp\perf-new.json
```

`perf:baseline` 默认读 `D:/ZhuSun/资源/77.txt` 的账号密码（或 `STMD_SMOKE_USER` / `STMD_SMOKE_PASS`），比较旧版时加 `--expect-version <version> --label <label>`。`smoke:cloud` 会检查中英文语言包隔离、Beta/Devtools 懒加载、复数文案、补丁列表、缺 key 与页面报错。
