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
- **无浏览器取数**：解密 WorkBuddy 桌面端本机登录凭据，直接请求官方计费接口，5 秒一轮，常驻进程约 50MB
- **认不到锚点就隐身**：找不到「默认权限」按钮（非对话页、全屏页盖住输入框）时自动隐藏，不会贴到别的按钮或正文上
- **与工具栏同款字**：字体、字号、字重、字距直接读锚点按钮的计算样式，图标与数字垂直居中对齐
- **主题自适应**：浅色/深色跟随页面背景自动切换前景色
- **两种模式**：`embed`（默认，内嵌）／`overlay`（置顶 WinForms 胶囊，备用）

---

## 它怎么工作

WorkBuddy 桌面端是 Electron。主进程识别环境变量 `WORKBUDDY_REMOTE_DEBUGGING_PORT`，设了就以该端口开 CDP：

```
             ┌──────────────────────────────────────────────┐
  环境变量   │ WORKBUDDY_REMOTE_DEBUGGING_PORT=9333         │
             └───────────────────┬──────────────────────────┘
                                 ↓ 启动时
  ┌──────────────────────────────────────────────────────────┐
  │ WorkBuddy (Electron)                                     │
  │  ┌────────────────────────────────────────────────────┐  │
  │  │ 渲染进程  www.workbuddy.cn 页面                    │  │
  │  │   ┌──────────────────────────┐                     │  │
  │  │   │ Shadow DOM 胶囊 ▤ 203.28 │←── Runtime.evaluate │  │
  │  │   └──────────────────────────┘        (每 2s 对账)  │  │
  │  └────────────────────────────────────────────────────┘  │
  └──────────────────────────────────────────────────────────┘
              ↑ CDP WebSocket 127.0.0.1:9333
  ┌───────────┴──────────┐        ┌───────────────────────────┐
  │ agent.mjs            │        │ live-direct.mjs           │
  │ 注入 / 定位 / 对账   │        │ 解密桌面端凭据直连计费接口│
  │                      │        │ 5s 一轮，无浏览器         │
  └───────────┬──────────┘        └─────────────┬─────────────┘
              └────────── state.json ←──────────┘
```

1. `live-direct.mjs` 读取 WorkBuddy 桌面端的 auth 文件（`%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info`），解密其中的 `accessToken`，带 `Authorization: Bearer` 直接 POST 官方计费接口，把剩余 / 总额写进 `state.json`
2. `agent.mjs` 每 2 秒读一次 `state.json`，通过 CDP 把值推给页面里的胶囊；胶囊被 React 重渲染冲掉就重新注入
3. 胶囊自己在页面里每 300ms 校正一次位置（锚在「默认权限」这个按钮右侧），窗口缩放、布局变化即时跟随，不依赖注入节奏

### 取数细节

| 环节 | 做法 |
|---|---|
| 凭据存储 | WorkBuddy 5.6+ 把 `accessToken` / `refreshToken` 存成 `{"$wbEncrypted":1,"envelope":"..."}`（AES-256-GCM 信封） |
| 解密密钥 | 用 WorkBuddy 自带的 Electron 运行时（`ELECTRON_RUN_AS_NODE=1 WorkBuddy-app.exe -e "…"`）调 `workbuddyStorage.loggerGet()` 拿 `atRestSecretKey`，`protectorKey = sha256(atRestSecretKey)`；密钥按需加载、只在内存里 |
| 鉴权 | `Authorization: Bearer <accessToken>`，附带 `X-User-Id` / `X-Domain`（企业版再加 `X-Enterprise-Id` / `X-Tenant-Id`） |
| 个人版接口 | `POST https://www.codebuddy.cn/v2/billing/meter/get-user-resource`（国际版域名 `www.workbuddy.ai`） |
| 企业版接口 | 国内企业账号走 `POST /v2/billing/meter/get-enterprise-user-usage`，`limit - used` 得剩余，`limit=-1` 视为不限量 |
| 余量算法 | 遍历 `Accounts[]`，优先读 `*Precise` 小数字段（`CycleCapacityRemainPrecise` / `CapacityRemainPrecise` / `CycleCapacitySizePrecise`，字符串），读不到再退回整数字段，累加剩余与总额 |
| 续期 | token 续期由 WorkBuddy 桌面端自己负责；脚本按 auth 文件 mtime 重读，换号 / 重登自动跟随 |

> 计费接口的整数字段（`CycleCapacityRemain` 等）会抹掉小数，脚本优先读同名的 `*Precise` 字符串字段（如 `"51.51000055"`），累加后最多保留两位小数显示（末尾的 0 不显示，如 251.50 显示为 251.5），与旧版 `get-user-resource-summary` 接口的两位小数口径一致。
>
> 旧链路（`live-credits.mjs`，常驻无头 Chrome 页面内 fetch）仍保留在仓库里，需要时可以回退。

---

## 安装

### 前置条件

| 项 | 要求 |
|---|---|
| 系统 | Windows 10/11（`overlay` 模式依赖 WinForms；`embed` 模式本身跨平台，但脚本是 PowerShell） |
| WorkBuddy | 桌面端，**已登录**（取数直接复用它的登录态，不需要额外扫码） |
| Node.js | ≥ 18（WorkBuddy 自带的 node 也能用，脚本会自动去找） |
| Chrome | 可选。仅兜底脚本 `fetch-credits.mjs` 和旧版 `live-credits.mjs` 用；直连链路不需要 |

### 方式 A：一键脚本

```powershell
git clone https://github.com/w1995i/workbuddy-credits-badge.git
cd workbuddy-credits-badge
powershell -ExecutionPolicy Bypass -File install.ps1
```

脚本做五件事：拷到插件目录 → `npm install` → 设 `WORKBUDDY_REMOTE_DEBUGGING_PORT` → 建运行数据目录 → 注册登录自启的计划任务。

**然后必须重启 WorkBuddy**（CDP 只在启动时开）。只要重启后 WorkBuddy 处于登录状态，几秒内胶囊就会显示数值 —— 不需要登录网页版、不需要扫码。

### 方式 B：手动

```powershell
# 1. 拷插件
$dst = "$env:USERPROFILE\.workbuddy\plugins\marketplaces\workbuddy-plugins-local\credits-overlay"
Copy-Item -Recurse -Force .\* $dst

# 2. 装依赖
cd "$dst\skills\credits-overlay\scripts"; npm install

# 3. 开 CDP 端口（设一次，重启 WorkBuddy 生效）
[Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT','9333','User')

# 4. 登录自启（计划任务托管，比后台进程稳）
$ps = (Get-Command powershell.exe).Source
$loop = "$dst\skills\credits-overlay\scripts\agent-loop.ps1"
schtasks /Create /TN WorkBuddyCreditsAgent /SC ONLOGON /RL LIMITED /F `
  /TR "`"$ps`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$loop`""
schtasks /Run /TN WorkBuddyCreditsAgent
```

### 停用

```powershell
schtasks /End /TN WorkBuddyCreditsAgent
powershell -File "$env:USERPROFILE\.workbuddy\plugins\marketplaces\workbuddy-plugins-local\credits-overlay\skills\credits-overlay\scripts\stop-agent.ps1"
```

胶囊随页面刷新消失（或重启 WorkBuddy）。

---

## 配置

所有配置走环境变量，改完要重启 agent（`schtasks /End` + `/Run`）。

| 变量 | 默认 | 作用 |
|---|---|---|
| `WORKBUDDY_REMOTE_DEBUGGING_PORT` | 无 | **必填**，WorkBuddy 的 CDP 端口，设完必须重启 WorkBuddy |
| `WB_CDP_PORT` | `9333` | agent 连接 WorkBuddy CDP 的端口，要和上面那个环境变量一致 |
| `WB_LIVE_MS` | `5000` | 实时轮询间隔（毫秒）。想省电调大到 `15000` |
| `WB_AGENT_LOCK_PORT` | `9334` | agent 单实例锁端口 |
| `WB_LIVE_DIRECT_PORT` | `9336` | `live-direct.mjs` 单实例锁端口（旧 `live-credits.mjs` 用 `9335`） |
| `WORKBUDDY_ELECTRON_BIN` | 自动探测 | WorkBuddy 运行时路径（`WorkBuddy-app.exe`）；默认找 `%LOCALAPPDATA%\Programs\WorkBuddy\versions\<ver>\` 和 `D:\workbuddy\versions\<ver>\` |

运行时文件（`~/.workbuddy-credit-widget/`）：

| 文件 | 内容 |
|---|---|
| `state.json` | 唯一事实来源：`{status, credits, total, updatedAt}` |
| `live-direct.log` | 直连轮询日志：密钥加载、数值变化、失败次数 |
| `agent.log` | CDP 连接 / 注入 / 定位日志，**排错首选** |
| `live.log` / `profile\` | 旧版无头页面链路专用（已不默认启用） |

胶囊状态：余额 ≤ 20 转红字，包月不限量显示 `∞`，`auth` 显示「登录」，接口异常显示 `--`。悬停显示 `剩余 x / total　更新 hh:mm`，点击跳到积分页。

外观想改就动 `inject.js`：

| 想改什么 | 位置 |
|---|---|
| 数字/图标颜色 | `var gray = light ? '#3c414b' : '#c9ced6'`（浅色 / 深色） |
| 低余额警示色 | `var warnFg` |
| 与「默认权限」的间距 | `GAP_PX`（当前 `-8`，负值=往左压） |
| 图标形状 | `ICON` 里的 SVG path（15×15，`currentColor` 描边） |
| 悬停底色 | `hoverBg` |

---

## 目录结构

```
.
├── .codebuddy-plugin/plugin.json     # WorkBuddy 插件清单
├── install.ps1                       # 一键安装
├── skills/credits-overlay/
│   ├── SKILL.md                      # 技能定义（给 AI 读的说明书）
│   └── scripts/
│       ├── agent.mjs                 # embed 模式主进程：CDP 注入 + 2s 对账
│       ├── inject.js                 # 注入到页面的代码（Shadow DOM 胶囊）
│       ├── live-direct.mjs           # 解密桌面端凭据直连计费接口，5s 一轮（默认）
│       ├── live-credits.mjs          # 旧版：常驻无头页面轮询（已弃用，可回退）
│       ├── fetch-credits.mjs         # 兜底抓取（--once / --login）
│       ├── agent-loop.ps1            # 守护进程，任一子进程退出 3s 内拉起
│       ├── start-agent.ps1           # 清残留 + 静默启动
│       ├── stop-agent.ps1
│       ├── overlay.ps1               # overlay 模式：置顶 WinForms 胶囊
│       ├── labels.json               # overlay 中文文案（脚本本体保持 ASCII）
│       ├── start-overlay.vbs/.cmd    # 静默启动悬浮窗
│       └── start-workbuddy-cdp.cmd   # 带 CDP 端口启动 WorkBuddy
└── docs/
    ├── screenshot.png
    ├── icon.svg
    └── README.legacy.md              # 早期版本说明（保留历史）
```

---

## 排错

| 现象 | 处理 |
|---|---|
| `agent.log` 里没有 `connected target` | WorkBuddy 不是带环境变量启动的，或端口被占。确认 `[Environment]::GetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT','User')` 有值，并且**重启过** WorkBuddy |
| 胶囊位置偏了 | 定位靠 `.cr-permission-setting` 类名 + 高度启发式（`inject.js` 的 `findPill` / `pickBox`）。UI 大改版就改这两个函数；纯微调改 `GAP_PX` |
| 胶囊不显示 | 说明没认到锚点，属预期行为：`findPill` 只认 `.cr-permission-setting` 或含「默认权限」的按钮，且要求它真的露在最上层（`isExposed` 用 `elementFromPoint` 判断）。非对话页、被全屏层盖住时会自动隐藏，回到对话页自动恢复。想看细节就查 `agent.log` 里的 `hidden:true` |
| 数字和图标不居中 / 字体不一样 | 字体来自锚点按钮（`syncFont`），数字行高写死 `15px`（= 图标尺寸）。锚点字号变了会跟着变；对齐残差 0.5px 是文字栅格整像素吸附的下限，正常 |
| 显示 `--` | 接口字段改名或请求失败。看 `live-direct.log` 的 `http 4xx` / `no Accounts field` / `fetch err`，字段变了就改 `live-direct.mjs` 的 `fetchCredits` |
| 显示「登录」 | WorkBuddy 桌面端登录态失效或 auth 文件读不到。重新登录桌面端即可（不用扫码、不用浏览器）；若一直不好，查 `live-direct.log` 的 `auth read fail` / `no credential` |
| `no credential` 且确认已登录 | 看一眼 auth 文件是否存在：`%USERPROFILE%\.workbuddy\auth\workbuddy-desktop.info` 和 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\` |
| `WorkBuddy runtime not found` | 设环境变量 `WORKBUDDY_ELECTRON_BIN` 指向 `WorkBuddy-app.exe`（注意不是根目录的启动器 `WorkBuddy.exe`） |
| 内存占用高 | `live-direct.mjs` 约 50MB，无 Chrome 进程；旧版无头页面方案约 100~150MB |

---

## 说明与边界

- 本工具**不修改** WorkBuddy 安装文件，只通过官方支持的环境变量开 CDP，再往页面里加一个 DOM 节点
- 凭据（`accessToken`）只在本机内存里解密，只发往 WorkBuddy 官方计费接口；源码里不含任何密钥，数据只留在本机 `~/.workbuddy-credit-widget/`，不发往任何第三方
- 取数链路逆向自 WorkBuddy 桌面端的本地存储格式与官方计费接口，客户端升级后加密信封或接口字段可能变化，届时改 `live-direct.mjs` 的 `openField` / `fetchCredits`
- 走的是渲染进程 DOM 启发式定位，属于非官方扩展点：**WorkBuddy 界面大改版后可能要重新对齐**，`inject.js` 里已经留好改点
- 与 WorkBuddy 官方无关，非官方项目

## License

[MIT](LICENSE)
