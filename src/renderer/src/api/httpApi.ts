import { IPC_CHANNELS } from '@shared/ipc';
import type { PreloadApi } from '@shared/ipc';
import { type ReplaySpeedMultiplier } from '@shared/constants';
import type {
  AlertDirection,
  AlertDispatchPayload,
  DesktopShellState,
  OpenDetailOptions,
  ReplayApplyParamsResult,
  ReplayAvailableDateInfo,
  ReplayMonitorParams,
  ReplaySessionState,
  UninstallCleanupResult,
} from '@shared/types';

/**
 * PreloadApi 的浏览器传输实现（PreloadApi 契约零改动）：
 * - 45 个命令 → `POST /api/rpc/<channel>`（参数数组 JSON，与 ipcMain.handle 一一对应）
 * - 5 个推送订阅 → 模块级单例 EventSource（每标签页一条 SSE 连接，?view= 决定服务端推送作用域），
 *   断线自动重连并在重连成功后全量重同步（行情态/外壳态/监控配置/回放态均为全量快照，一帧收敛；
 *   告警为增量流不重同步，detail 视图由既有告警重拉兜底）
 * - 窗口行为语义降级：openDetail/hideDetail 在本标签页内导航 /?view=hud ↔ /?view=detail，
 *   同时向服务端 POST 以更新跨标签页共享的 activeDetail 状态
 */

type EventListener = (payload: never) => void;

/** 推送通道 → 断线重连后的全量重同步取数器（告警为增量流不重同步） */
const RESYNC_FETCHERS: Partial<Record<string, () => Promise<unknown>>> = {
  [IPC_CHANNELS.MARKET_STATE_UPDATED]: () => rpc(IPC_CHANNELS.MARKET_GET_STATE, []),
  [IPC_CHANNELS.SHELL_STATE_UPDATED]: () => rpc(IPC_CHANNELS.SHELL_GET_STATE, []),
  [IPC_CHANNELS.MONITOR_CONFIG_UPDATED]: () => rpc(IPC_CHANNELS.MONITOR_GET_CONFIG, []),
  [IPC_CHANNELS.REPLAY_STATE_UPDATED]: () => rpc(IPC_CHANNELS.REPLAY_GET_STATE, []),
};

/** 当前视图（对齐 App.tsx 的 query 分流；导航即整页重载，生命周期内不变） */
function resolveCurrentView(): 'hud' | 'detail' {
  const params = new URLSearchParams(window.location.search);
  return params.get('view') === 'detail' ? 'detail' : 'hud';
}

async function rpc<T>(channel: string, args: unknown[]): Promise<T> {
  const res = await fetch(`/api/rpc/${channel}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!res.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `RPC ${channel} failed with HTTP ${res.status}`;
    throw new Error(message);
  }
  return body as T;
}

interface SseHubState {
  source: EventSource | null;
  listeners: Map<string, Set<EventListener>>;
}

const hub: SseHubState = { source: null, listeners: new Map() };

function totalListenerCount(): number {
  let count = 0;
  for (const set of hub.listeners.values()) count += set.size;
  return count;
}

/** 惰性建立单例 SSE 连接；onopen（含自动重连成功）后对已订阅通道做全量重同步 */
function ensureConnection(): void {
  if (hub.source) return;
  const view = resolveCurrentView();
  const source = new EventSource(`/api/events?view=${view}`);
  hub.source = source;

  source.onopen = () => {
    void resyncAfterOpen();
  };
  source.onerror = () => {
    // EventSource 按服务端 retry 提示自动重连；此处仅记录状态
  };
  source.onmessage = () => {
    // 具名事件通道不触发默认 message 处理
  };

  for (const channel of hub.listeners.keys()) {
    registerNativeListener(source, channel);
  }
}

function registerNativeListener(source: EventSource, channel: string): void {
  source.addEventListener(channel, (event: MessageEvent<string>) => {
    const set = hub.listeners.get(channel);
    if (!set || set.size === 0) return;
    let payload: unknown = null;
    try {
      payload = JSON.parse(event.data);
    } catch {
      return;
    }
    for (const listener of set) {
      try {
        listener(payload as never);
      } catch (err) {
        console.error(`[httpApi] listener error on ${channel}:`, err);
      }
    }
  });
}

async function resyncAfterOpen(): Promise<void> {
  for (const [channel, set] of hub.listeners.entries()) {
    if (set.size === 0) continue;
    const fetcher = RESYNC_FETCHERS[channel];
    if (!fetcher) continue;
    try {
      const payload = await fetcher();
      for (const listener of set) {
        try {
          listener(payload as never);
        } catch (err) {
          console.error(`[httpApi] resync listener error on ${channel}:`, err);
        }
      }
    } catch (err) {
      console.error(`[httpApi] resync failed for ${channel}:`, err);
    }
  }
}

function subscribe(channel: string, listener: EventListener): () => void {
  let set = hub.listeners.get(channel);
  if (!set) {
    set = new Set();
    hub.listeners.set(channel, set);
  }
  set.add(listener);
  ensureConnection();
  if (hub.source && hub.source.readyState === EventSource.OPEN) {
    // 连接已在（另一通道先建立）：具名事件 addEventListener 幂等，补挂即可
    registerNativeListener(hub.source, channel);
    // 补订阅时立即拉一次全量态，避免错过连接建立后的首帧窗口
    const fetcher = RESYNC_FETCHERS[channel];
    if (fetcher) {
      void fetcher().then((payload) => {
        if (set && set.has(listener)) {
          try {
            listener(payload as never);
          } catch (err) {
            console.error(`[httpApi] late-subscribe resync error on ${channel}:`, err);
          }
        }
      }).catch(() => {});
    }
  }
  return () => {
    const current = hub.listeners.get(channel);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) hub.listeners.delete(channel);
    if (totalListenerCount() === 0 && hub.source) {
      hub.source.close();
      hub.source = null;
    }
  };
}

/** 详情导航（当前在 HUD 视图时）与跨标签页状态同步并行执行 */
async function openDetailAndNavigate(options?: OpenDetailOptions): Promise<DesktopShellState> {
  const state = await rpc<DesktopShellState>(IPC_CHANNELS.SHELL_OPEN_DETAIL, [options ?? {}]);
  if (resolveCurrentView() !== 'detail') {
    window.location.assign('/?view=detail');
  }
  return state;
}

async function hideDetailAndNavigate(): Promise<DesktopShellState> {
  const state = await rpc<DesktopShellState>(IPC_CHANNELS.SHELL_HIDE_DETAIL, []);
  if (resolveCurrentView() === 'detail') {
    window.location.assign('/?view=hud');
  }
  return state;
}

/** 创建 PreloadApi 的浏览器实现（在 main.tsx 挂载前注入 window.api） */
export function createHttpApi(): PreloadApi {
  return {
    getBootstrapState: () => rpc(IPC_CHANNELS.APP_GET_BOOTSTRAP_STATE, []),
    getUninstallCleanupPreview: () =>
      rpc(IPC_CHANNELS.APP_GET_UNINSTALL_CLEANUP_PREVIEW, []),
    executeUninstallCleanup: () =>
      rpc<UninstallCleanupResult>(IPC_CHANNELS.APP_EXECUTE_UNINSTALL_CLEANUP, []),
    getSecretStatus: () => rpc(IPC_CHANNELS.SECRET_GET_STATUS, []),
    saveSecretApiKey: (apiKey) => rpc(IPC_CHANNELS.SECRET_SAVE_KEY, [apiKey]),
    clearSecretApiKey: () => rpc(IPC_CHANNELS.SECRET_CLEAR_KEY, []),
    testHithinkConnection: () => rpc(IPC_CHANNELS.SECRET_TEST_CONNECTION, []),
    getDatabaseRetentionStats: () => rpc(IPC_CHANNELS.DB_GET_RETENTION_STATS, []),
    getMarketState: () => rpc(IPC_CHANNELS.MARKET_GET_STATE, []),
    refreshMarketNow: () => rpc(IPC_CHANNELS.MARKET_REFRESH_NOW, []),
    searchTickers: (keyword, limit) => rpc(IPC_CHANNELS.TICKER_SEARCH, [keyword, limit]),
    getMonitorConfig: () => rpc(IPC_CHANNELS.MONITOR_GET_CONFIG, []),
    updateMonitorConfig: (patch) => rpc(IPC_CHANNELS.MONITOR_UPDATE_CONFIG, [patch]),
    getWatchlist: () => rpc(IPC_CHANNELS.WATCHLIST_GET_ALL, []),
    addWatchlistItem: (input) => rpc(IPC_CHANNELS.WATCHLIST_ADD, [input]),
    removeWatchlistItem: (symbol) => rpc(IPC_CHANNELS.WATCHLIST_REMOVE, [symbol]),
    reorderWatchlist: (symbols) => rpc(IPC_CHANNELS.WATCHLIST_REORDER, [symbols]),
    updateWatchlistItem: (input) => rpc(IPC_CHANNELS.WATCHLIST_UPDATE, [input]),
    getShellState: () => rpc(IPC_CHANNELS.SHELL_GET_STATE, []),
    openDetail: (options) => openDetailAndNavigate(options),
    hideDetail: () => hideDetailAndNavigate(),
    // Web 版无 HUD 窗口宿主：保留通道兼容，返回当前态
    hideHud: () => rpc(IPC_CHANNELS.SHELL_HIDE_HUD, []),
    setHudOpacity: (opacity) => rpc(IPC_CHANNELS.SHELL_SET_OPACITY, [opacity]),
    setAlwaysOnTop: (alwaysOnTop) => rpc(IPC_CHANNELS.SHELL_SET_ALWAYS_ON_TOP, [alwaysOnTop]),
    setMuted: (muted) => rpc(IPC_CHANNELS.SHELL_SET_MUTED, [muted]),
    setBossKey: (accelerator) => rpc(IPC_CHANNELS.SHELL_SET_BOSS_KEY, [accelerator]),
    setAutoLaunch: (enabled) => rpc(IPC_CHANNELS.SHELL_SET_AUTO_LAUNCH, [enabled]),
    setHudMode: (mode) => rpc(IPC_CHANNELS.SHELL_SET_HUD_MODE, [mode]),
    setDetailModalOpen: (open) =>
      rpc<void>(IPC_CHANNELS.SHELL_SET_DETAIL_MODAL_OPEN, [open]),
    retryTray: () => rpc(IPC_CHANNELS.SHELL_RETRY_TRAY, []),
    quitApp: () => rpc<void>(IPC_CHANNELS.SHELL_QUIT_APP, []),
    getRecentAlerts: (tradeDate, limit) =>
      rpc(IPC_CHANNELS.ALERT_GET_RECENT, [tradeDate, limit]),
    markAlertRead: (id) => rpc(IPC_CHANNELS.ALERT_MARK_READ, [id]),
    markAllAlertsRead: (tradeDate) => rpc(IPC_CHANNELS.ALERT_MARK_ALL_READ, [tradeDate]),
    simulateAlert: (direction: AlertDirection, symbol?: string) =>
      rpc<AlertDispatchPayload>(IPC_CHANNELS.ALERT_SIMULATE, [direction, symbol]),
    getReplayAvailableDates: () => rpc<ReplayAvailableDateInfo[]>(IPC_CHANNELS.REPLAY_GET_DATES, []),
    getReplayState: () => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_GET_STATE, []),
    loadReplayDate: (tradeDate) => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_LOAD_DATE, [tradeDate]),
    playReplay: () => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_PLAY, []),
    pauseReplay: () => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_PAUSE, []),
    restartReplay: () => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_RESTART, []),
    seekReplay: (stepIndex) => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_SEEK, [stepIndex]),
    stepReplay: (delta) => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_STEP, [delta]),
    setReplaySpeed: (speed: ReplaySpeedMultiplier) =>
      rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_SET_SPEED, [speed]),
    updateReplayParams: (patch: Partial<ReplayMonitorParams>) =>
      rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_UPDATE_PARAMS, [patch]),
    resetReplayParams: () => rpc<ReplaySessionState>(IPC_CHANNELS.REPLAY_RESET_PARAMS, []),
    applyReplayParamsToLive: () => rpc<ReplayApplyParamsResult>(IPC_CHANNELS.REPLAY_APPLY_PARAMS_TO_LIVE, []),
    onMarketStateUpdated: (listener) =>
      subscribe(
        IPC_CHANNELS.MARKET_STATE_UPDATED,
        listener as EventListener
      ) as () => void,
    onAlertTriggered: (listener) =>
      subscribe(IPC_CHANNELS.ALERT_TRIGGERED, listener as EventListener) as () => void,
    onShellStateUpdated: (listener) =>
      subscribe(IPC_CHANNELS.SHELL_STATE_UPDATED, listener as EventListener) as () => void,
    onMonitorConfigUpdated: (listener) =>
      subscribe(IPC_CHANNELS.MONITOR_CONFIG_UPDATED, listener as EventListener) as () => void,
    onReplayStateUpdated: (listener) =>
      subscribe(IPC_CHANNELS.REPLAY_STATE_UPDATED, listener as EventListener) as () => void,
  };
}
