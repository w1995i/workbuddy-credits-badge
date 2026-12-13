# 积分显示 / Credits Badge

在 WorkBuddy 界面里显示当前账号剩余积分。默认是**内嵌**：注入到窗口页面的输入框右上角，不浮在其他应用上。另带一个置顶悬浮窗模式备用。

- 数字来源：`https://www.workbuddy.cn/billing/meter/get-user-resource-summary` 的 `data.TotalCredits`（与页面「可用积分」一致），保留两位小数
- 抓取方式：本机 Chrome（playwright-core，不下载浏览器）+ 独立用户数据目录 `%USERPROFILE%\.workbuddy-credit-widget\profile`
- 首次需在弹窗里登录一次 WorkBuddy 网页版，之后无头刷新
- 刷新节奏：`live-credits.mjs` 常驻无头页面，每 **5 秒**轮询一次接口写 `state.json`；胶囊每 2 秒对账 → 数值变化 5~7 秒内可见

## 内嵌模式（默认）

前提：WorkBuddy 带 `WORKBUDDY_REMOTE_DEBUGGING_PORT=9333` 启动。设置用户环境变量一次，然后**重启 WorkBuddy**：

```powershell
[Environment]::SetEnvironmentVariable('WORKBUDDY_REMOTE_DEBUGGING_PORT','9333','User')
```

之后计划任务 `WorkBuddyCreditsAgent` 会守护两个常驻进程：

| 进程 | 作用 |
|---|---|
| `agent.mjs` | 通过 CDP 注入胶囊，每 2 秒对账（被重渲染冲掉就补回、数值变了就更新） |
| `live-credits.mjs` | 常驻无头 Chrome，在页面上下文里 POST 接口取真实余额，每 5 秒写 `state.json` |

任一进程退出会在 3 秒内被拉起。数值变化链路：接口 5 秒轮询 → `state.json` → 胶囊 ≤2 秒。

> 注：接口鉴权不是普通 Cookie，Node 直接请求会 401；必须在 `www.workbuddy.cn` 源里 fetch 才通，所以保留了一个常驻无头页面（约占 100~150MB 内存）。想更省内存可把 `WB_LIVE_MS` 调大，或停掉 `live-credits.mjs` 退回 5 分钟浏览器抓取。

```powershell
schtasks /Run /TN WorkBuddyCreditsAgent     # 手动启动
& powershell -File scripts\start-agent.ps1  # 同上，会先清残留进程
```

停用：

```powershell
schtasks /End /TN WorkBuddyCreditsAgent
```

## 悬浮窗模式（备用）

```powershell
# 启动（无控制台窗口）
scripts\start-overlay.vbs
# 关闭
scripts\stop-overlay.ps1
```

右键菜单：刷新 / 打开积分页 / 跟随 WorkBuddy 窗口 / 重置位置 / 退出。

## 安装依赖（仅首次）

```
cd skills\credits-overlay\scripts
npm install
```

装 `playwright-core` 与 `ws`，不下载浏览器，用本机已安装的 Chrome。

## 说明

WorkBuddy 插件（技能/连接器/CLI）没有向输入框注入 UI 的扩展点。内嵌模式走的是应用自带的 CDP 调试通道（官方支持的开关，见 `webContents` 启动逻辑里的 `WORKBUDDY_REMOTE_DEBUGGING_PORT`），把胶囊注入到渲染进程 DOM 里 —— 因此它属于页面，随窗口裁剪，不会盖住其他程序。代价是依赖 DOM 启发式定位，UI 大改版后可能要用 `inject.js` 里的 `pickInput` / `pickBox` 重新对齐。
