# WorkBuddy Credits Badge

把「当前账号剩余积分」嵌进 WorkBuddy 桌面端的输入框工具栏里 —— 不是悬浮窗，不遮挡其他窗口，缩放窗口位置也不跑。

![screenshot](docs/screenshot.png)

```
┌──────────────────────────────────────────────────────────┐
│  ...                                                     │
│  ┌────────────────────────────────────────────────────┐  │
│  │  想让我做点什么？                                  │  │
│  │                                                    │  │
│  │  [模型]  [默认权限]  ▤ 203.28        [麦克风] [发送]│  │
│  └────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────┘
                        ↑ 就是这枚胶囊
```

- **0 依赖注入**：只往渲染进程 DOM 里塞一个 Shadow DOM 节点，卸载即消失
- **无浏览器取数**：解密 WorkBuddy 桌面端本机登录凭据，直连官方计费接口，不起无头 Chrome
- **认不到锚点就隐身**：找不到「默认权限」按钮（非对话页、全屏页盖住输入框）时自动隐藏，不会贴到别的按钮或正文上
- **与工具栏同款字**：字体、字号、字重、字距直接读锚点按钮的计算样式
- **主题自适应**：浅色/深色跟随页面背景自动切换前景色

---

## 两个实现

仓库里有两套，取数链路完全一样（解密本机登录态直连计费接口），区别在“谁把它送到页面上”：

| | `lite/`（现役） | 插件版（legacy） |
|---|---|---|
| 进程 | 1 个 node + 1 个 wscript 守护 | 2~4 个 node + 2 个 PowerShell + 6 个 conhost |
| 内存 | 约 70 MB | 约 250~300 MB |
| 开机 | 计划任务 → `wscript.exe`，无窗口 | 计划任务 → `powershell.exe`，闪几个黑框 |
| 注入 | 只注入一次，之后只推几十字节 | 每 2 秒重跑整份注入脚本 |
| 页面定位 | MutationObserver + ResizeObserver，界面静止时 0 次 | 每 300ms 定时轮询 |
| 拉数 | 页面可见时 60 秒一次，不可见不发请求 | 固定 5 秒一次 |
| 中间态 | 纯内存，无磁盘 IO | 每 5 秒写一次 `state.json` |
| 待机 | CDP 端口不通就睡，客户端开了才工作 | 一直跑 |
| 位置 | `lite/` | `skills/credits-overlay/`、`.codebuddy-plugin/` |

新装请用 `lite/`。插件版作为历史实现保留在仓库里，需要时回退，安装说明见文末。

---

## 安装（lite）

### 前置条件

| 项 | 要求 |
|---|---|
| 系统 | Windows 10/11 |
| WorkBuddy | 桌面端，**已登录**（取数直接复用它的登录态，不需额外扫码） |
| Node.js | ≥ 18（WorkBuddy 自带的 node 也能用，安装脚本会自己找） |

### 安装

```powershell
git clone https://github.com/w1995i/workbuddy-credits-badge.git
cd workbuddy-credits-badge/lite
npm install --omit=dev
powershell -ExecutionPolicy Bypass -File install.ps1
```

安装脚本做四件事：检查 `ws` 依赖（缺失时自动 `npm install`）→ 探测可用的 `node.exe` → 确保 `WORKBUDDY_REMOTE_DEBUGGING_PORT`（默认 9333）→ 注册登录自启的计划任务 `WorkBuddyBadge`。动作是 `wscript.exe start-silent.vbs`，窗口隐藏，所以开机不会闪黑框；node 非 0 退出时候护 5 秒后拉起。

**然后必须重启 WorkBuddy**（CDP 端口只在启动时开）。重启后切到对话页，胶囊几秒内出现 —— 不需要登录网页版、不需要扫码。

### 卸载

```powershell
Unregister-ScheduledTask -TaskName WorkBuddyBadge -Confirm:$false
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*badge.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

需要连同 CDP 端口一起关掉：

```powershell
[Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT',$null,'User')
```

---

## 工作原理（lite）

```
计划任务(登录) → wscript start-silent.vbs（守护，无窗口）
                        ↓
                  node badge.mjs（单进程，同时管 cn / ai 两个客户端）
                   ├─ 探测 127.0.0.1:9333 / 9343
                   │    └ 不通 → 睡 5 秒再看（客户端没开就零开销）
                   ├─ 通了 → /json/list 找页面 target → WebSocket 连 CDP
                   ├─ Runtime.evaluate 注入 inject.js（只做一次）
                   ├─ 一次往返同时拿页面可见性 + 注入是否还活着
                   ├─ 可见才拉数：解密 auth 文件里的 accessToken
                   ├─ POST 官方计费接口 → 内存里的 state
                   └─ 数值变了才 evaluate 一次 __wbCreditsSet(payload)
```

页面侧：`inject.js` 建一个 Shadow DOM 胶囊，锚在「默认权限」按钮右侧。布局变化由 MutationObserver / ResizeObserver 触发，节流 150ms，界面静止时完全不执行。页面刷新后由 `probePage()` 发现注入丢失并重注。

与旧版的本质区别：旧版把「页面脚本」当数据每个 2 秒重发一次，新版只发一次、之后只发几十字节的数值；旧版靠定时轮询硬定位，新版靠事件驱动。

---

## 配置（lite）

全部走环境变量，改完重启进程生效。

| 变量 | 默认 | 作用 |
|---|---|---|
| `WORKBUDDY_REMOTE_DEBUGGING_PORT` | 无 | **必填**，WorkBuddy 的 CDP 端口，设完必须重启 WorkBuddy |
| `WB_CDP_PORT` | `9333` | 连接 WorkBuddy CDP 的端口，要和上面那个一致 |
| `WB_CDP_PORT_AI` | `9343` | WorkBuddy AI 客户端的 CDP 端口 |
| `WB_TICK_MS` | `5000` | 主循环节拍 |
| `WB_LIVE_MS` | `60000` | 页面可见时的拉数间隔 |
| `WB_IDLE_MS` | `5000` | 客户端不在线时的重试间隔 |
| `WB_MAX_BACKOFF` | `300000` | 失败退避上限 |
| `WB_LOCK_PORT` | `9399` | 单实例锁端口 |
| `WORKBUDDY_ELECTRON_BIN` | 自动探测 | 手动指定 `WorkBuddy-app.exe` |
| `WB_SNAPSHOT` | 未设置 | 设为 `1` 时额外写 `state.json` 供观察 |

想更省电把 `WB_LIVE_MS` 调到 `300000`（5 分钟），余额这类数据变化本来就慢。

运行时目录 `~/.wb-badge/`：`badge.log`（超过 512KB 自动轮转为 `badge.log.1`），`state.json` 仅在 `WB_SNAPSHOT=1` 时出现。

胶囊状态：余额 ≤ 20 转红字，包月不限量显示 `∞`，登录态失效显示「登录」，接口异常显示 `--`。悬停提示「剩余 x / total　更新 hh:mm」，点击跳到积分页。

外观想改就动 `lite/inject.js`：

| 想改什么 | 位置 |
|---|---|
| 数字/图标颜色 | `setPayload` 里的 `color`（浅色 `#3c414b` / 深色 `#c9ced6`）|
| 低余额警示色 | 同上的 `warnColor` |
| 与「默认权限」的间距 | `GAP_PX`（当前 `-8`，负值 = 往左压）|
| 图标形状 | `ICON` 里的 SVG path（15×15，`currentColor` 描边）|
| 悬停底色 | `hoverBg` |

---

## 取数细节（两版共用）

| 环节 | 做法 |
|---|---|
| 凭据存储 | WorkBuddy 5.6+ 把 `accessToken` / `refreshToken` 存成 `{"$wbEncrypted":1,"envelope":"..."}`（AES-256-GCM 信封）|
| 解密密钥 | 用 WorkBuddy 自带的 Electron 运行时（`ELECTRON_RUN_AS_NODE=1 WorkBuddy-app.exe -e "…"`）调 `workbuddyStorage.loggerGet()` 拿 `atRestSecretKey`，`protectorKey = sha256(atRestSecretKey)`；密钥按需加载、只在内存里，按 keyId 缓存 |
| 鉴权 | `Authorization: Bearer <accessToken>`，附带 `X-User-Id` / `X-Domain`（企业版再加 `X-Enterprise-Id` / `X-Tenant-Id`）|
| 个人版接口 | `POST https://www.codebuddy.cn/v2/billing/meter/get-user-resource`（国际版域名 `www.workbuddy.ai`）|
| 企业版接口 | 国内企业账号走 `POST /v2/billing/meter/get-enterprise-user-usage`，`limit - used` 得剩余，`limit=-1` 视为不限量 |
| 余量算法 | 遍历 `Accounts[]`，优先读 `*Precise` 小数字段（`CycleCapacityRemainPrecise` / `CapacityRemainPrecise` / `CycleCapacitySizePrecise`，字符串），读不到再退回整数字段，累加剩余与总额 |
| 续期 | token 续期由 WorkBuddy 桌面端自己负责；脚本按 auth 文件 mtime 重读，换号 / 重登自动跟随 |

> 计费接口的整数字段（`CycleCapacityRemain` 等）会抹掉小数，所以优先读同名的 `*Precise` 字符串字段（如 `"51.51000055"`），累加后最多保留两位小数显示（末尾的 0 不显示，如 251.50 显示为 251.5）。

---

## 排错

| 现象 | 处理 |
|---|---|
| 胶囊不出现 | 先看 `~/.wb-badge/badge.log` 有没有 `connected` / `injected anchored`。没有 `connected` 说明 WorkBuddy 不是带环境变量启动的，确认 `[Environment]::GetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT','User')` 有值并且**重启过** WorkBuddy |
| 日志停在 `socket closed -> idle` | 客户端关了或页面重载，属正常行为；客户端起来后自动重连，不需要干预 |
| 日志里反复 `protector key loaded` | 每轮重新启动 Electron 取密钥，说明密钥缓存没命中。通常是 auth 文件在变（重新登录），持续刷就是信封格式变了 |
| 显示 `--` | 接口失败。看日志里的 `fetch fail` 原因（`http 4xx` / `no Accounts field` / `timeout`），字段改名了改 `badge.mjs` 的 `fetchCredits` |
| 显示「登录」 | WorkBuddy 桌面端登录态失效，重新登录桌面端即可（不需扫码、不用浏览器）|
| `no credential` 但确实已登录 | 看 auth 文件在不在：`%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info`、`%USERPROFILE%\.workbuddy-ai\auth\`、`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\` |
| `WorkBuddy runtime not found` | 设 `WORKBUDDY_ELECTRON_BIN` 指向 `WorkBuddy-app.exe`（注意不是根目录的启动器 `WorkBuddy.exe`）|
| 胶囊位置偏了 | 定位靠 `.cr-permission-setting` 类名 + 高度启发式（`inject.js` 的 `findPill` / `pickBox`）。UI 大改版就改这两个函数，纯微调改 `GAP_PX` |
| 数字和图标不居中 / 字体不一样 | 字体来自锚点按钮（`syncFont`），数字行高写死 `15px`（= 图标尺寸）。残留 0.5px 是文字栅格整像素吸附的下限，正常 |
| 想只验证取数链路 | `node badge.mjs --probe`，只跑「取凭证 → 解密 → 请求接口」，不连 CDP、不常驻 |
| 内存偏高 | lite 正常约 70MB（node 52 + wscript 18）；插件版是 250~300MB |

---

## 插件版（legacy）

早期实现：以 WorkBuddy 插件形式安装（`.codebuddy-plugin/plugin.json` + `skills/credits-overlay/`），由 `agent-loop.ps1` 守护 `agent.mjs` + `live-direct.mjs` 两个 node，通过 `state.json` 传值。功能与 lite 一致，代价是进程多、内存高、开机闪窗，且每 2 秒重发整份注入脚本。

如果已经装过插件版，先卸掉它的三个计划任务再装 lite，否则两边会抢同一个 CDP 端口：

```powershell
schtasks /End /TN WorkBuddyCreditsAgent
schtasks /Delete /TN WorkBuddyCreditsAgent /F
schtasks /Delete /TN WorkBuddyCreditsAgentAI /F
schtasks /Delete /TN WorkBuddyCreditsOverlay /F
```

插件版还独有一个 `overlay` 模式（置顶 WinForms 悬浮胶囊）。如果你不想开 CDP 端口（安全上等价于把渲染进程的控制权交给本机任意程序），可以只用这个模式：它不往页面里注入任何东西，代价是不能嵌在工具栏里。实现见 `skills/credits-overlay/scripts/overlay.ps1`，早期文档在 [`docs/README.legacy.md`](docs/README.legacy.md)。

---

## 目录结构

```
.
├── lite/                            # 单进程版（现役）
│   ├── badge.mjs                    # 主程序：CDP 连接 / 注入 / 拉数 / 推送 / 待机跟随
│   ├── inject.js                    # 页面侧：Shadow DOM 胶囊 + 事件驱动定位
│   ├── start-silent.vbs             # 静默启动 + 守护（无窗口）
│   ├── install.ps1                  # 安装：依赖 / node / CDP 环境变量 / 计划任务
│   ├── package.json
│   └── README.md                    # lite 的详细说明（含新旧逐项对比）
├── skills/credits-overlay/          # 插件版（legacy）
│   ├── SKILL.md                     # 技能定义
│   └── scripts/
│       ├── agent.mjs                # CDP 注入 + 2s 对账
│       ├── inject.js                # 页面注入（旧版）
│       ├── live-direct.mjs          # 解密凭据直连计费接口，5s 一轮
│       ├── live-credits.mjs         # 更早的无头页面链路（已弃用）
│       ├── agent-loop.ps1           # 守护进程
│       ├── overlay.ps1              # overlay 模式：置顶 WinForms 胶囊
│       ├── start-agent.ps1 / stop-agent.ps1
│       ├── start-overlay.vbs / .cmd
│       └── labels.json
├── .codebuddy-plugin/plugin.json    # 插件清单
├── install.ps1                      # 插件版一键安装
└── docs/
    ├── screenshot.png
    ├── icon.svg
    └── README.legacy.md             # 早期版本说明
```

---

## 说明与边界

- 本工具**不修改** WorkBuddy 安装文件，只通过官方支持的环境变量开 CDP，再往页面里加一个 DOM 节点
- 凭据（`accessToken`）只在本机内存里解密，只发往 WorkBuddy 官方计费接口；源码不含任何密钥，数据只留在本机 `~/.wb-badge/`，不发往任何第三方
- **CDP 端口是本机任意程序都可连的**。`WORKBUDDY_REMOTE_DEBUGGING_PORT` 开着，等于把渲染进程的控制权交给本机所有进程。不想承担这个风险就别用注入方案
- 取数链路逆向自 WorkBuddy 桌面端的本地存储格式与官方计费接口，客户端升级后加密信封或接口字段可能变化
- 走的是渲染进程 DOM 启发式定位，属于非官方扩展点：**WorkBuddy 界面大改版后可能要重新对齐**，`inject.js` 里已经留好改点
- 与 WorkBuddy 官方无关，非官方项目

## License

[MIT](LICENSE)
