# Changelog

本文件记录 `ashare-volpulse` 的主要变更历史。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased] — web 分支：纯 Web 形态改造

### Added（web 分支）
- 新增配色主题（白天 / 黑夜 / 跟随系统）：
  - 全量主题化渲染层 CSS（229 处 `var(--*)`，组件规则区零硬编码色）：暗色为默认，新增浅色调色板（浅底加深语义色，红涨绿跌语义保持不变），`documentElement[data-theme]` 切换。
  - 偏好存浏览器 localStorage（跨标签页共享），默认跟随系统 `prefers-color-scheme` 并实时跟随变化；HUD 底栏新增「日/夜」快捷切换按钮，设置页新增三态选择；`?theme=light|dark|auto` URL 参数可临时覆盖（不持久化，便于调试与分享）。
  - ECharts 图表配色参数化（`chartPalette.ts` 双主题调色板），主题切换实时重绘；tooltip、轴、网格、语义色全部随主题适配。
- 项目形态改造：剥离 Electron 桌面外壳，改为「本地 HTTP 服务 + 浏览器访问」形态（本分支；Electron 桌面形态保留在 `main` 分支）：
  - 新增服务端业务装配核心 `src/main/appContext.ts`（数据目录参数化、`EventPorts` 推送抽象）与 45 个平台无关业务 handler 注册表 `src/main/rpcHandlers.ts`；行情调度、分时补齐、聚合口径、全天预测、告警与复盘回放等业务逻辑零改动复用。
  - 新增 HTTP 传输层 `src/server/*`（`node:http` 原生，零新增运行时依赖）：`POST /api/rpc/<channel>` 通用 RPC（强制 JSON Content-Type 防跨源写入）、SSE `/api/events?view=hud|detail` 双作用域推送（`replay:state-updated` 仅推详情视图、15s 心跳）、静态托管（路径穿越防御 + SPA fallback）；默认仅监听 `127.0.0.1:8642`，端口占用提示退出，SIGINT/SIGTERM 优雅停机。
  - 渲染端新增 `PreloadApi` 契约的浏览器实现（fetch + 单例 EventSource，断线自动重连并全量重同步），HUD 与详情改为 `/?view=hud|detail` 双页面，多标签页状态自动同步。
  - 告警通知改由浏览器 Notification API（用户点击授权、Web Locks 多标签选主去重）+ 既有 Web Audio 区分提示音承接，新增 autoplay 政策音频解锁。
  - 同花顺 API Key 设置页保存改为写入用户级 `credentials.env`（0600、原子替换），读取链保留环境变量优先；数据目录默认 `${XDG_DATA_HOME:-~/.local/share}/ashare-volpulse`（`ASHARE_VOLUMPULSE_DATA_DIR` 可覆盖）。
  - `--replay [YYYY-MM-DD]` 回放模式在服务端始终可用（参数非法快速失败），`--port` / `ASHARE_VOLUMPULSE_PORT` 可自定义端口；新增 `npm run dev:server`（vite ssrLoadModule 直跑 TS）与 `npm start`（生产 bundle）。

### Removed / Changed（web 分支）
- 移除 Electron 桌面专属能力：无边框透明悬浮窗与窗口置顶、系统托盘（含重建与兜底 UI）、全局老板键、开机自启、`safeStorage` 凭据加密、`electron-builder` 双端打包与 Release workflow；设置页对应控件同步精简。
- 构建链从 `electron-vite` 三段式迁移为独立 `vite`（渲染端 `out/renderer` + 服务端 SSR bundle `out/server/index.cjs`）；运行时依赖仅 react/react-dom/echarts，devDependencies 不再包含 electron 系列。
## [0.1.8] - 2026-12-01

### Added
- 新增跨平台（Windows / macOS）应用内「全量卸载清理」能力（无需安装器），提供详情浮层「设置 → 卸载与全量清理」与系统托盘右键「卸载清理…」双入口，统一进入含实时路径清单、开发态警示与安全保留说明的二次确认弹窗：
  - **Windows**：校验归属并清理 Electron 45 通知激活器自动创建的开始菜单快捷方式、精准三重匹配删除本应用 `HKCU\Software\Classes\CLSID` 激活器与 `AppUserModelId` / 开机自启注册表残留（绝不误删其他 Electron 应用）、清理本地 SQLite（含 `-wal` / `-shm`）与加密 API Key，并在退出释放文件锁后自动清空 `%APPDATA%\ashare-volpulse\`。
  - **macOS**：关闭登录自启、清理本地 SQLite 与加密 API Key，并在退出后自动清空 `~/Library/Application Support/ashare-volpulse/`。
  - 严格保护程序本体目录及独立维护的全局同花顺凭据文件（`hithink-finance/credentials.env`），采用两阶段清理策略（外部清理失败可回滚且绝不误关库或强删运行中目录）。
- 优化 Windows 下详情浮层（含分时能量、复盘回放、自选股、异动事件流、设置等全部页签）窗口行为：打开时在 Windows 任务栏驻留显示并支持最小化/还原与聚焦切换（随包解包 `icon.ico` 保障图标显示）；收起、按 `Esc` 或触发老板键后同步隐藏任务栏项，紧凑 HUD 仍保持不占任务栏。

### Docs & Specs
- 在 [README.md](README.md) 与 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 中补充 Windows 下 Electron 45 原生通知激活器自动创建开始菜单快捷方式与 `HKCU` 注册表项的行为说明，以及双端彻底清理/卸载指引。
- 新增轻量规范 [docs/specs/uninstall-cleanup-and-detail-taskbar.md](docs/specs/uninstall-cleanup-and-detail-taskbar.md) 并登记至 [docs/specs/README.md](docs/specs/README.md)。

## [0.1.7] - 2026-11-28

### Added
- 新增独立「复盘回放」控制台（详情浮层独立页签），与后台实盘轮询、HUD 实时看板及实盘告警通道完全隔离：
  - 支持选择本地 SQLite 近 30 个已录制交易日（常规分时补齐同步落盘腾讯/东财近 5 日数据，新下载开箱即用），选中后默认一次性推演至 `15:00` 并立即可见全天急放/急缩三角与回放异动流。
  - 提供完整播控条：从头播放（`09:25 → 15:00`）、播放/暂停、倍速切换（`1x / 2x / 4x / 8x`）、时间轴拖拽定位（Seek）、单步前后退（`-1m / +1m`）、键盘快捷键（`Space / ← / →`）及点击异动记录自动定位对应标的与分钟。
  - 提供独立临时参数调优区（默认继承实盘配置），支持在不影响实盘的情况下调参重演、一键重置及「应用为实盘配置」持久化热生效。
  - 回放告警严格仅存内存并带有 `[回放]` 前缀，绝不写入 `alert_events` 或弹出系统通知；新增独立的回放提示音开关（默认静音，开启后仅在动态播放推进触发时发声）。
- 普通「分时能量」页签在盘后/休市静态复盘（非午休）且当日无实盘告警记录时，新增引导横幅一键携带当前标的与日期跳转至「复盘回放」控制台。

### Fixed
- 将 [SecretStore](src/main/storage/secretStore.ts) 与主进程凭据初始化/IPC 链路全面迁移至 Electron 45+ 异步 `safeStorage` API（`isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync`），消除运行时同步接口废弃告警并支持自动重加密回写。
- 统一复用序列缺口守卫 `hasSeriesGap`，补齐回放引擎对历史分钟缺口（`SERIES_GAP` / `SERIES_INCOMPLETE`）与残缺基线日（`PREV_SERIES_INCOMPLETE`）的显式降级标识，以及日历缓存滞后时的本地基线日解析。
- 后台异步补齐自选股或新分钟线落盘后按需自动刷新回放缓存，确保切换页签重挂载与播放期间参数草稿编辑互不覆盖。

### Docs & CI
- 精简 [README.md](README.md) 为面向终端用户的简洁介绍，并将技术栈、算法口径、数据源策略及开发打包说明拆分至独立技术文档 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。
- 新增轻量规范 [docs/specs/interactive-replay-console.md](docs/specs/interactive-replay-console.md) 并登记至 [docs/specs/README.md](docs/specs/README.md)。
- 配置 GitHub Release 构建工作流自动从 `CHANGELOG.md` 提取对应版本变更记录作为 Release Notes。

## [0.1.6] - 2026-11-26

### Fixed
- 加固系统托盘图标构建：移除 `nativeImage.addRepresentation` 中传入 PNG `Buffer` 时的冗余 `width`/`height` 参数，并新增 `isEmpty()` 多级兜底回退（`createFromBuffer` → `createFromDataURL`），防止空图进入缓存（Issue #1）。
- 加固 Windows 系统托盘生命周期管理：在 `TrayManager` 中增加托盘区域检测（`getBounds`）、有界退避自动重试与交互事件自动转正机制，并保留托盘实例以响应资源管理器重启后的 `TaskbarCreated` 自动恢复。
- 新增无托盘兜底操作入口：当系统托盘不可用时在 HUD 展示可忽略的提示横幅（提供「重试托盘」「设置」「退出」），并在详情设置页常驻「重建托盘图标」与「退出应用」按钮，避免托盘异常时无法设置或退出程序。

## [0.1.5] - 2026-11-26

### Added
- 标准模式桌面悬浮窗（HUD）支持拖动四边或四角自由缩放（尺寸范围 `340×360` 至 `720×960` 并自动受显示器工作区钳制），内容随窗口尺寸自适应（拉宽展示更长标的名称、拉高展示更多自选股行）。
- 标准模式自定义窗口尺寸与缩放后的坐标经防抖持久化写入本地 SQLite（退出或切入极简模式前自动刷盘），重启及在标准/极简模式间往返切换后自动恢复。
- 极简模式继续保持固定紧凑尺寸（`320×212`）且禁止缩放，不污染标准模式自定义尺寸。

### Docs & Specs
- 新增轻量规范 [`docs/specs/hud-resizable-standard-mode.md`](docs/specs/hud-resizable-standard-mode.md)，并登记至 `docs/specs/README.md`。

## [0.1.4] - 2026-11-26

### Fixed
- 修复未配置同花顺 API Key 时，自选股搜索降级至东方财富与腾讯公开接口后将沪深场内 ETF/LOF（如 `588170`、`510300`、`159915`、`161005`）全部过滤导致无法搜到与添加的问题，同时继续排除无盘中分时的场外开放式基金与非沪深标的。
- 修复场内 ETF/LOF 价格在 HUD、自选管理列表、详情头部与分时图 Tooltip/右轴被截断为 2 位小数的问题，现按沪深场内基金代码规则保留 3 位小数展示。
- 补全自选股搜索无匹配结果时的空态提示，并新增搜索结果「场内基金」标签标识。

### Docs & Specs
- 新增轻量规范 [`docs/specs/watchlist-etf-search-fallback.md`](docs/specs/watchlist-etf-search-fallback.md)，同步更新 `docs/specs/README.md` 与 `docs/DATA_SOURCES.md` 公开搜索过滤口径说明。

## [0.1.3] - 2026-11-25

### Changed
- 优化双端打包配置，Windows 发行产物切换为便携 `.zip`，CI 构建时自动同步 Git Tag 版本号，并新增自定义应用图标。

## [0.1.2] - 2026-11-25

### Fixed
- 修复 Tag 触发 GitHub Actions 构建时 `electron-builder` 隐式尝试发布导致的 CI 失败问题。

## [0.1.1] - 2026-11-25

### Fixed
- 修复 `TrayManager` 点击行为单测在 macOS CI 环境下的平台差异问题。

## [0.1.0] - 2026-11-25

### Added
- 首个完整版本发布：完成 Phase 0–6 核心能量看板、混合双源采集调度、Electron 暗色悬浮窗 HUD（含极简模式）、详情双图、系统托盘与老板键、盘后复盘与收盘集合竞价校准、Windows / macOS 双平台打包工作流及旧目录数据平滑迁移。
