# 启动耗时基线（2026-12-22）

测量对象：`https://zhusunnode.com/`，英文 `en-us`，云端酒馆 1.19.1，headless Edge，1440×1000。
方法：每个样本新建 browser context（冷缓存、清空 `stmd.boot.*` 历史），等 Boot 面板自己的 `welcomeMs` / `settledMs` 落盘后取数；每组 3 次取中位数。原始数据见 `docs/perf-baseline-20261222.json`。

这天的绝对时间漂移很大（同一配置换一个时间窗口能差近 1 秒），所以**跨时间窗口的绝对数不能直接当结论**，要看同窗口对比和确定性指标（字节/请求数）。

## 1. 第一组 A/B（同一时间窗口，旧版临时部署 → 测完恢复）

| 指标 | 1.19.71 中位（最小–最大） | 1.19.72 初始版 中位（最小–最大） | 变化 |
|---|---:|---:|---:|
| 欢迎页稳定 `welcomeMs` | 8954 ms（8594–9464） | 8837 ms（8661–9293） | −117 ms（−1.3%） |
| 完全稳定 `settledMs` | 9397 ms（9356–9880） | 9471 ms（9239–10113） | +74 ms（+0.8%） |
| 扩展开始执行 `extensionLoadedAt` | 5409 ms（5256–5907） | 5719 ms（5475–6408） | +310 ms（+5.7%） |
| 扩展加载→欢迎页 | 3557 ms（3185–3698） | 2942 ms（2885–3362） | −615 ms（−17.3%） |
| 扩展加载→完全稳定 | 3988 ms（3973–4100） | 3752 ms（3705–3764） | −236 ms（−5.9%） |
| 扩展请求数 | 2 | 6 | +4 |
| 扩展传输量（`transferSize` 合计） | 302 KB | 266 KB | −36 KB（−11.9%） |

**第一组结论：** 拆包后加载后初始化明显变轻，但绝对 welcome/settled 没证明变快；当时猜测是 shared chunk 多一轮 RTT。后来做了下面的实验，**这个归因被削弱了**。

## 2. 后续实验（同天稍晚，各 3 次）

| 变体 | 请求数 | 传输量 | `extensionLoadedAt` | `welcomeMs` | `settledMs` |
|---|---:|---:|---:|---:|---:|
| 1.19.71（旧，前一组同窗口） | 2 | 302 KB | 5409 | 8954 | 9397 |
| 1.19.72 初始版（Beta 空闲 3s 构建） | 6 | 266 KB | 5719 | 8837 | 9471 |
| **延后 Beta 面板构建（成为 1.19.73）** | 5 | 239 KB | 5822 | 9098 | 9503 |
| 消掉 shared chunk：Beta 收回主包 + Devtools 单独打包（**已回退**） | 3 | 262 KB | 5671 | 9437 | 9840 |
| 1.19.73 终版复测（更晚的窗口） | 5 | 239 KB | 6332 | 9831 | 10642 |

### 做了什么、结论是什么

1. **延后 Beta 面板构建（保留，成为 1.19.73）**  
   原来 `schedulePanelBuild()` 的空闲兜底是 3s，会在 Boot 完成前把 `stmd-Beta-*`（121.8 KB）拉起来。改成 15s；用户点开 Extensions 抽屉 / 点开设置区 / 键盘打开仍然立即构建（云上实测点击后约 1.4s 面板就绪，`npm run smoke:cloud` 已覆盖“打开前不拉 Beta chunk”）。  
   效果：Boot 阶段请求从 6 → 5，传输 266 → 239 KB，确实不在启动时下载 Beta 了；但这一组的 welcome/settled 没有比初始版更好（差值在漂移内）。
2. **消除 shared chunk（试过，回退）**  
   临时把 Beta 收回主包、Devtools 单独打包（并让两份 messages.js 通过 `globalThis.__STMD_I18N_STATE__` 共享字典）。确实没有 shared chunk 了、请求 6 → 3，但 `extensionLoadedAt` 只早约 150 ms，welcome/settled 没有变好，还丢了 Beta 懒加载 → 不保留。  
   并且资源时间线显示：即使没有 shared chunk，`bundle.js` 下载完（约 3.1s）到语言包开始请求（约 5.6s）之间仍有两秒多的间隔——这段发生在酒馆页面自己的加载/主线程调度里，不是 shared chunk 的 RTT。**所以第一组的“shared chunk 是主因”猜测不准确，启动时间主要被页面本身主导。**
3. **复测漂移**：1.19.73 终版在更晚窗口的 welcome/settled 中位数比前一行高约 0.7–1.1s，而字节/请求完全相同。这再次说明单窗口 3 次中位数不足以证明几百毫秒级的差别；下一步若还要比，应该固定网络/CPU 限速、多轮交替测，或直接用真机体感。**当前不再继续往“拆更碎的包”里追收益。**

## 3. 当前 1.19.73 的确定性变化

- 首屏到打开设置前：`bundle.js` + `style.css` + 2 个 shared chunk + 当前语言包（5 个请求；英文约 239 KB transfer）。
- 打开设置才加载 `stmd-Beta-*`（121.8 KB），勾开发工具才加载 `stmd-Devtools-*`（16.6 KB）。
- 对比 1.19.71（2 个请求、302 KB）：字节少约 63 KB、请求多 3 个；**绝对秒数没有可证收益**。

## 复跑

```powershell
cd D:\AI\Work\stmd-cloud-live\ST-Model-Display
npm run smoke:cloud
npm run perf:baseline -- --runs 3 --out D:\AI\Work\tmp\perf.json
```

`perf:baseline` 默认读 `D:/ZhuSun/资源/77.txt` 的账号密码（或 `STMD_SMOKE_USER` / `STMD_SMOKE_PASS`），比较旧版时加 `--expect-version <version> --label <label>`。`smoke:cloud` 会走真实路径：打开设置前不拉 Beta chunk，再点 Extensions 触发构建，并检查中英文语言包隔离、Beta/Devtools 懒加载、复数文案、补丁列表、缺 key 与页面报错。
