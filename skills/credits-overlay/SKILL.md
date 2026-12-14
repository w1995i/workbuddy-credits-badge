---
name: credits-overlay
description: 在 WorkBuddy 窗口内的输入框右上方嵌入一枚小胶囊，显示当前账号剩余积分（网页内嵌，不遮挡其他应用）。用户说「看看我还剩多少积分」「把积分显示在对话框里/右下角」「积分挂件」「关掉积分显示」时使用。
---

# 积分显示（内嵌胶囊 + 悬浮窗两种模式）

在 WorkBuddy 界面里显示「剩余 xxx 积分」。两种承载方式：

| 模式 | 表现 | 说明 |
|---|---|---|
| **embed**（默认） | 注入到页面 DOM，贴在输入框工具栏「默认权限」按钮右侧，随窗口缩放跟随 | 需要 WorkBuddy 带 `WORKBUDDY_REMOTE_DEBUGGING_PORT` 启动；不会浮在其他应用上 |
| **overlay** | 独立置顶 WinForms 胶囊贴在输入框位置 | 零前置条件；但会盖在所有窗口之上 |

数字来源一致：网页版 `https://www.workbuddy.cn/profile/plans-usage` 接口里的 `data.TotalCredits`，由本机 Chrome + playwright-core 定时抓取，写入 `state.json`。

## 组成

| 文件 | 作用 |
|---|---|
| `scripts/agent.mjs` | 内嵌模式主进程：CDP 连上 WorkBuddy 渲染进程，注入/更新胶囊，2 秒对账 |
| `scripts/inject.js` | 注入到页面的代码（Shadow DOM；锚在「默认权限」右侧，字体跟随锚点，认不到锚点或被遮挡时隐藏） |
| `scripts/live-credits.mjs` | 常驻无头页面，5 秒轮询一次真实余额并写 `state.json` |
| `scripts/fetch-credits.mjs` | 兜底抓取器（playwright-core + 本机 Chrome，不下载浏览器；`--once` / `--login`） |
| `scripts/agent-loop.ps1` | 守护进程：`agent.mjs` / `live-credits.mjs` 任一退出 3 秒内拉起 |
| `scripts/overlay.ps1` | 悬浮窗本体（PowerShell + WinForms），备用模式 |
| `scripts/labels.json` | 悬浮窗中文文案（脚本本体 ASCII，避免 PS5.1 编码问题） |
| `scripts/start-agent.ps1` | 清残留进程 + 静默拉起 agent.mjs |
| `scripts/start-overlay.vbs` / `.cmd` | 静默启动悬浮窗 |
| `scripts/stop-overlay.ps1` | 关闭悬浮窗 |

运行数据目录：`%USERPROFILE%\.workbuddy-credit-widget\`
- `state.json`：数值与状态（`ok` / `auth` / 失败）
- `agent.log`：agent 连接与注入日志（排错首选）
- `debug.json`：最近一次抓取的接口候选与页面文本
- `profile\`：Chrome 用户数据目录（登录态）

## 内嵌模式怎么工作

WorkBuddy 的 Electron 主进程识别环境变量 `WORKBUDDY_REMOTE_DEBUGGING_PORT`，设置了就以该端口开 CDP（并允许 `http://127.0.0.1:<port>` 作为 Origin）。所以：

1. 用户级环境变量 `WORKBUDDY_REMOTE_DEBUGGING_PORT=9333` 设一次；
2. **重启 WorkBuddy 生效**（CDP 只能启动时开）；
3. agent.mjs 通过 `http://127.0.0.1:9333/json/list` 找主窗口，WebSocket 连上，`Runtime.evaluate` 注入 `inject.js`；
4. 每 2 秒对账一次：胶囊被 React 重渲染冲掉就重新注入，数值变了就更新；
5. 锁定端口 9334 做单实例，重复拉起会自我退出。

停止内嵌：结束 agent 进程即可，胶囊随页面刷新消失（或重启 WorkBuddy）。

```
schtasks /End /TN WorkBuddyCreditsAgent
taskkill /F /IM node.exe        # 只杀 agent.mjs 那个更稳，见 start-agent.ps1 的过滤写法
```

## 启动 / 刷新

```
schtasks /Run /TN WorkBuddyCreditsAgent        # 启动内嵌 agent（已注册为登录自启）
& node "<插件目录>\skills\credits-overlay\scripts\fetch-credits.mjs" --once
```

抓取约 3 秒完成并改写 `state.json`，胶囊随即更新。首次或 `status=auth` 时抓取器会弹出 Chrome 让用户扫码登录一次，登录态存 `profile\`。

## 排错

1. `agent.log` 没有 `connected target`：WorkBuddy 不是带环境变量启动的，或端口被占。确认 `[Environment]::GetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT','User')` 有值，并且**重启过** WorkBuddy。
2. 连上了但胶囊位置怪：`inject.js` 的 `pickInput` / `pickBox` 靠 `textarea`、`contenteditable` 与父级高度启发式定位；换版 UI 变形就调这两个函数，或让 `payload` 里加手工偏移。
3. 胶囊完全不显示：属预期 —— `findPill` 只认 `.cr-permission-setting` 或含「默认权限」的按钮，且要求它露在最上层（`isExposed` 用 `elementFromPoint` 判断）。非对话页、被全屏层盖住时自动隐藏，回对话页自动恢复。`agent.log` 里会看到 `hidden:true`。
4. 数字与图标不居中 / 字体不一致：字体由 `syncFont` 从锚点按钮读取；数字行高写死 `15px`（= 图标尺寸）。残差 0.5px 是文字栅格整像素吸附下限，属正常。
5. 显示「积分 --」：读 `debug.json` 的 `candidates`，接口字段改名就把新字段加进 `fetch-credits.mjs` 的 `KEY_PRIORITY`。
6. 显示「点击登录积分」：执行一次 `fetch-credits.mjs`，在弹出的 Chrome 里扫码。
7. 悬浮窗挡住内容：切到内嵌模式，或右键「重置到输入框右侧」。
