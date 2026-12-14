# WorkBuddy Credits Badge

把「当前账号剩余积分」嵌进 WorkBuddy 桌面端的输入框工具栏里 —— 不是悬浮窗，不遮挡其他窗口，标题栏缩放位置也不跑。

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
- **实时**：常驻无头页面 5 秒轮询一次接口，数值变化 5~7 秒内可见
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
  │ agent.mjs            │        │ live-credits.mjs          │
  │ 注入 / 定位 / 对账   │        │ 常驻无头 Chrome           │
  │                      │        │ 页面内 POST 接口，5s 一轮 │
  └───────────┬──────────┘        └─────────────┬─────────────┘
              └────────── state.json ←──────────┘
```

1. `live-credits.mjs` 起一个无头 Chrome（复用本机 Chrome，不下载浏览器），打开 `www.workbuddy.cn`，在**页面上下文里** POST `/billing/meter/get-user-resource-summary`，把 `TotalCredits` 写进 `state.json`
2. `agent.mjs` 每 2 秒读一次 `state.json`，通过 CDP 把值推给页面里的胶囊；胶囊被 React 重渲染冲掉就重新注入
3. 胶囊自己在页面里每 300ms 校正一次位置（锚在「默认权限」这个按钮右侧），窗口缩放、布局变化即时跟随，不依赖注入节奏

> **为什么必须在页面里 fetch**：该接口的鉴权不是普通 Cookie，Node/curl 直连带 Cookie 也会 401 `invalid_token`；只有从 `www.workbuddy.cn` 源发出的请求才通。所以保留了一个常驻无头页面（约占 100~150MB 内存）。

---

## 安装

### 前置条件

| 项 | 要求 |
|---|---|
| 系统 | Windows 10/11（`overlay` 模式依赖 WinForms；`embed` 模式本身跨平台，但脚本是 PowerShell） |
| WorkBuddy | 桌面端，能正常登录 |
| Node.js | ≥ 18（WorkBuddy 自带的 node 也能用，脚本会自动去找） |
| Chrome | 本机已安装（`playwright-core` 只驱动，不下载浏览器） |

### 方式 A：一键脚本

```powershell
git clone https://github.com/<you>/workbuddy-credits-badge.git
cd workbuddy-credits-badge
powershell -ExecutionPolicy Bypass -File install.ps1
```

脚本做四件事：拷到插件目录 → `npm install` → 设 `WORKBUDDY_REMOTE_DEBUGGING_PORT` → 注册登录自启的计划任务。

**然后必须重启 WorkBuddy**（CDP 只在启动时开）。第一次运行若显示「登录」字样，执行一次：

```powershell
node "$env:USERPROFILE\.workbuddy\plugins\marketplaces\workbuddy-plugins-local\credits-overlay\skills\credits-overlay\scripts\fetch-credits.mjs" --login
```

在弹出的 Chrome 里登录一次 WorkBuddy 网页版，登录态会存在 `%USERPROFILE%\.workbuddy-credit-widget\profile`。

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
| `WB_LIVE_MS` | `5000` | 实时轮询间隔（毫秒）。想省电/省内存调大到 `15000` |
| `WB_AGENT_LOCK_PORT` | `9334` | agent 单实例锁端口 |
| `WB_LIVE_LOCK_PORT` | `9335` | 轮询器单实例锁端口 |

运行时文件（`~/.workbuddy-credit-widget/`）：

| 文件 | 内容 |
|---|---|
| `state.json` | 唯一事实来源：`{status, credits, total, updatedAt}` |
| `live.log` | 轮询器日志：每次数值变化、失败次数 |
| `agent.log` | CDP 连接 / 注入 / 定位日志，**排错首选** |
| `profile\` | Chrome 用户数据目录（登录态） |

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
│       ├── live-credits.mjs          # 常驻无头页面，5s 轮询真实余额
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
| 显示 `--` | 接口字段改名。看 `live.log` 的 `http 4xx` / `parse fail`，把新字段加进 `live-credits.mjs` 的 `parseBody` |
| 显示「登录」 | 登录态失效，跑一次 `fetch-credits.mjs --login` |
| 内存占用高 | 常驻无头 Chrome 约 100~150MB。把 `WB_LIVE_MS` 调大，或停掉 `live-credits.mjs` 只留兜底抓取 |

---

## 说明与边界

- 本工具**不修改** WorkBuddy 安装文件，只通过官方支持的环境变量开 CDP，再往页面里加一个 DOM 节点
- 读的是**你自己账号**的余额，数据只留在本机 `~/.workbuddy-credit-widget/`，不发往任何第三方
- 走的是渲染进程 DOM 启发式定位，属于非官方扩展点：**WorkBuddy 界面大改版后可能要重新对齐**，`inject.js` 里已经留好改点
- 逆向的是网页版公开接口，字段可能随时变，届时改 `parseBody` 即可
- 与 WorkBuddy 官方无关，非官方项目

## License

[MIT](LICENSE)
