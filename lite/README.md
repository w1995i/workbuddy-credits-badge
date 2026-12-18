# WorkBuddy 积分徽章 · 单进程版

在 WorkBuddy 桌面端输入框右上方显示账号剩余积分的小胶囊。功能与原插件一致，架构重写。

## 为什么重写

原实现（`credits-overlay` 插件 + 两个计划任务）运行时是 2~4 个 node、2 个 PowerShell 守护、6 个 conhost，合计约 250~300MB；每 2 秒推送整份注入脚本、每 5 秒写一次 `state.json`、页面内每 300ms 轮询定位；登录时还会闪几个黑框。

本版：

| 维度 | 原实现 | 本版 |
|---|---|---|
| 进程 | 4 个 node + 2 个 PowerShell | 1 个 node + 1 个 wscript 守护 |
| 内存 | 约 250~300 MB | 约 70 MB（node 52 + wscript 18） |
| 启动 | 计划任务 → powershell.exe，闪黑窗 | 计划任务 → wscript.exe，无窗口 |
| 注入 | 每 2 秒重跑整份脚本 | 只注入一次，之后只推几十字节 |
| 页面定位 | 每 300ms 定时轮询 | MutationObserver + ResizeObserver，空闲时 0 次 |
| 拉数 | 固定 5 秒一次 | 页面可见时 60 秒一次，不可见不发请求 |
| 失败处理 | 固定节拍重撞 | 指数退避 5s→10s→…→300s |
| 进程间通信 | 写 `state.json` 文件 | 内存共享，无磁盘 IO |
| 待机 | 一直跑 | CDP 端口不通就睡，客户端开了才工作 |

## 文件

| 文件 | 作用 |
|---|---|
| `badge.mjs` | 主程序。CDP 连接、注入、拉数、推送、待机跟随 |
| `inject.js` | 注入到页面的代码。建胶囊、定位、事件驱动跟随布局 |
| `start-silent.vbs` | 静默启动 + 守护。node 非 0 退出时 5 秒后拉起 |
| `install.ps1` | 安装：探测 node、设 CDP 环境变量、注册登录自启任务 |
| `node-path.txt` | 由 install.ps1 生成，记录使用的 node 路径 |
| `node_modules/ws` | 唯一的运行时依赖（154KB，纯 JS） |

## 安装

```powershell
# 先装依赖（约 154KB）
npm install --omit=dev

# 再安装到开机自启
powershell -ExecutionPolicy Bypass -File install.ps1
```

安装脚本会：

1. 检查 `node_modules/ws`，缺失时自动 `npm install`；
2. 找可用的 `node.exe`（优先 WorkBuddy 自带，其次 PATH）；
3. 确认 `WORKBUDDY_REMOTE_DEBUGGING_PORT` 存在，没有就设成 9333；
4. 注册计划任务 `WorkBuddyBadge`：登录时触发，动作为 `wscript.exe start-silent.vbs`；
5. 立即启动并打印内存占用和日志。

**装完要重启 WorkBuddy**，因为 CDP 端口只在客户端启动时开启。重启后切到对话页，胶囊几秒内出现。

## 卸载

```powershell
Unregister-ScheduledTask -TaskName WorkBuddyBadge -Confirm:$false
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*badge.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

需要连同 CDP 端口一起关掉的话：

```powershell
[Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT',$null,'User')
```

## 调试

```powershell
# 只验证「取凭证 → 解密 → 请求接口」，不连 CDP
node badge.mjs --probe

# 看实时日志
Get-Content "$env:USERPROFILE\.wb-badge\badge.log" -Tail 20 -Wait

# 手动重启
Stop-Process -Name node -ErrorAction SilentlyContinue   # 守护会在 5 秒后拉起
```

`badge.log` 只记**状态变化与失败**：启动、连上/断开、注入、解密密钥、拉数失败、数值变化。成功的轮询逐条不写（1 秒一档那是每小时 3600 行一模一样的噪音），所以正常情况下文件几乎是空的——**长时间没有新行是正常的**，不是卡住。

超过 512KB 会自动轮转为 `badge.log.1`。

要观察完整状态机（online / injected / credits），启动前设 `WB_SNAPSHOT=1`，会额外写 `~/.wb-badge/state.json`。

## 配置

全部走环境变量，改完重启进程生效。

| 变量 | 默认 | 说明 |
|---|---|---|
| `WB_CDP_PORT` | 9333 | WorkBuddy 的 CDP 端口 |
| `WB_CDP_PORT_AI` | 9343 | WorkBuddy AI 的 CDP 端口 |
| `WB_TICK_MS` | 5000 | 主循环节拍，拉数间隔比它小的时候必须一起改小 |
| `WB_IDLE_TICK_MS` | 5000 | 暂停态（失焦 / 不可见 / 离线）的探测间隔，恢复聚焦后立即回到 `WB_TICK_MS` |
| `WB_LIVE_MS` | 20000 | 页面可见且在前台时的拉数间隔 |
| `WB_FOCUS_ONLY` | 未设置（即开启） | 设为 0 关闭「窗口可见但失焦时暂停拉数」 |
| `WB_RETRY_MS` | 5000 | 拉数失败后的首次重试间隔，与 `WB_LIVE_MS` 无关 |
| `WB_MAX_BACKOFF` | 300000 | 失败退避上限 |
| `WB_LOCK_PORT` | 9399 | 单实例锁端口 |
| `WORKBUDDY_ELECTRON_BIN` | 自动探测 | 手动指定 `WorkBuddy-app.exe` |
| `WB_SNAPSHOT` | 未设置 | 设为 1 时写 state.json |

要 1 秒更新就把 `WB_LIVE_MS` 和 `WB_TICK_MS` 一起设成 1000：只改前者会被 5 秒节拍量化回 5 秒。代价是单客户端每小时约 3600 次请求。反过来想省电，把 `WB_LIVE_MS` 调到 300000（5 分钟）即可——余额这类数据变化本来就慢。

## 工作原理

```
计划任务(登录) → wscript start-silent.vbs（守护，无窗口）
                        ↓
                  node badge.mjs（单进程）
                   ├─ 探测 127.0.0.1:9333 / 9343
                   │    └ 不通 → 睡 5 秒再看（客户端没开就零开销）
                   ├─ 通了 → /json/list 找页面 target → WebSocket 连 CDP
                   ├─ Runtime.evaluate 注入 inject.js（只做一次）
                   ├─ 读文档可见性 + 焦点 → 可见且在前台才拉数（切回来立刻补一次）
                   ├─ 解密 ~/.workbuddy/auth/workbuddy-desktop.info 里的 accessToken
                   │    └ 密钥由 WorkBuddy-app.exe 私有 binding 提供，按 keyId 缓存
                   ├─ POST 官方计费接口 → 内存里的 state
                   └─ 数据变了才 evaluate 一次 __wbCreditsSet(payload)
```

页面侧：`inject.js` 建一个 Shadow DOM 胶囊，锚在「默认权限」按钮右侧；布局变化由 MutationObserver / ResizeObserver 触发，节流 150ms，界面静止时完全不执行。

## 已知限制

- **依赖 CDP 端口**。`WORKBUDDY_REMOTE_DEBUGGING_PORT` 必须存在，而端口开着意味着本机任意程序都能通过它控制 WorkBuddy 的渲染进程。不想承担这个风险就别用注入方案。
- **依靠 DOM 启发式定位**。锚点是 `.cr-permission-setting` 或含「默认权限」的按钮，WorkBuddy 界面大改版后可能要调 `inject.js` 里的 `findPill`。
- **依靠逆向的加密格式**。auth 文件是 AES-256-GCM 信封，客户端升级若改了信封结构或 `atRestSecretKey` 的取法，需要改 `badge.mjs` 的 `openField` / `readAtRestKey`。
- **两个产品共用一个进程**。任一侧的 CDP 端口异常不影响另一侧，但进程本身挂了会一起停——由 wscript 守护拉起。
- 仅 Windows。旧版还有 `overlay` 悬浮窗模式，本版没有移植（只保留内嵌胶囊）。
