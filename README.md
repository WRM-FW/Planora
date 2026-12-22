# Planora · 每日计划

当前版本 **1.4.0**。Windows 绿色免安装的个人日程工具：双击 `Planora.exe` 打开独立窗口（WebView2），数据存在程序目录的 JSON 文件里，不依赖浏览器、不上云。零 npm 依赖，原生 ES Modules。

## 功能

- **七天总览**：启动直接显示昨天、当天、未来 5 天，一天一行，每条日程是完整标题的胶囊，可直接勾选/编辑；`<<` / `>>` 跳上一个/下一个七天。
- **单日视图**：时间轴 + 计划清单，状态流转（未开始 → 进行中 → 已完成）、优先级、每天重复（勾选只改那一天）。
- **便利贴**：多张随手记、自定义颜色、撕下进废纸篓（可放回）。
- **日历订阅与导入**：webcal/https 订阅（iCloud / Google / Outlook）与 .ics 导入，事件只读混排。
- **筛选与统计**：全部 / 未完成 / 已完成，当天完成率。
- **深色模式**：直接跟随系统，无手动切换按钮。
- **备份**：页脚导出/导入 JSON，按 `id` 合并，不清空现有数据。

## 快速开始

解压发布包，双击 `Planora.exe`（或同目录 `一键启动.bat`）。不要放在 `C:\Program Files` 等不可写目录。再双击不会开第二个窗口，只把已有窗口叫到前台。

发布包结构：

```text
planora_1.4.0/
├── Planora.exe          # 主程序
├── 一键启动.bat
├── Planora.html         # 单文件版（浏览器打开也能用）
├── Microsoft.Web.WebView2.*.dll
├── 使用说明.txt
└── data/                # 首次运行自动创建，数据都在这里
```

## 数据在哪

都在程序目录 `data\` 下，纯文本 JSON，改动立刻落盘（临时文件 + 原子替换，上一份留 `.bak`）：

| 文件 | 内容 |
| --- | --- |
| `planora.json` | 全部计划 |
| `StickyNote.json` / `Wastebasket.json` | 便利贴 / 废纸篓 |
| `Calendars.json` | 日历订阅与抓到的事件 |
| `WindowState.json` | 窗口大小与位置 |

目录不可写时自动改存 `%LOCALAPPDATA%\Planora\data\`（页脚会写明实际路径）；也可用环境变量 `PLANORA_DATA_DIR` 指定。换电脑把整个文件夹拷走即可。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `←` / `→` | 前一天 / 后一天（七天窗口跟着平移） |
| `Shift+←` / `Shift+→` | 上一个 / 下一个七天 |
| `T` | 回到今天 |
| `N` | 新增计划 |
| `Esc` | 关闭弹窗 |

## 从源码跑

需要 Node 18+，无依赖，不用 `npm install`：

```bash
node server.mjs        # http://localhost:5173，数据写到项目 data/
node --test            # 全部测试
```

Windows 上双击 `一键启动.bat` 也可以：有 `Planora.exe` 就启动它，没有就用 Node 拉起本地服务开浏览器。源码目录的 `index.html` 不能直接双击（ES Module 在 `file://` 下被 CORS 拦），必须走 HTTP；单文件版 `Planora.html` 是打包时内联好的，可以直接打开。

## 编译发布包

Windows 上双击 `一键编译.bat`（或 PowerShell 跑 `.\一键编译.ps1`）：检查 Node 18+ 与系统自带 `csc`，产物落在仓库内 `releases/planora_<版本>/`（含 exe）加同名 zip，`releases/` 已 gitignore。可选参数 `-OutputRoot`、`-Shortcut`、`-NoPause`。

手动跑：

```bash
node tools/build-portable.mjs <输出路径>     # 单文件 Planora.html
node tools/make-release.mjs                 # 组装发布包 + zip
node tools/verify-portable.mjs <Planora.html>          # 浏览器自检单文件版
node tools/verify-file-store.mjs http://localhost:5173/  # 浏览器自检文件存储
```

编译 exe 只需 .NET Framework 4.x 自带 `csc`，无需装 SDK；WebView2 运行库在 `tools/webview2/`，发布时一并拷贝。

## 目录结构

```text
index.html               应用外壳
src/
  config.js              版本与常量
  domain/                纯逻辑：日期、计划、七天视图模型
  state/                 视图状态（日期/筛选，主题跟随系统）
  data/                  存储层
  ui/                    渲染与交互（views/ 各区域）
styles/                  tokens / base / layout / components
tools/                   打包、编译、自检脚本
tests/                   node --test 用例
```

## 许可

源码 MIT（`LICENSE`，© 2026 WRM-FW）。例外：`tools/webview2/` 三个 DLL 是 Microsoft.Web.WebView2 1.0.4258.31 原样副本（许可见 `THIRD_PARTY_LICENSES/` 与 `NOTICE.md`）；`assets/fonts/` 两个字体子集为 SIL OFL 1.1。WebView2 Runtime 是系统组件，Win10/11 一般自带。
