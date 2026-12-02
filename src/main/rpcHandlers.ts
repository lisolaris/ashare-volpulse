import os from 'node:os';
import {
  MARKET_TOTAL_SYMBOL,
  type ReplaySpeedMultiplier,
} from '../shared/constants';
import { IPC_CHANNELS } from '../shared/ipc';
import type {
  AlertDirection,
  BootstrapState,
  DesktopShellState,
  HudMode,
  MonitorConfig,
  OpenDetailOptions,
  ProviderHealthStatus,
  ReplayApplyParamsResult,
  ReplayMonitorParams,
  SecretStatus,
  UninstallCleanupPreview,
  UninstallCleanupResult,
  WatchlistAddInput,
  WatchlistUpdateInput,
} from '../shared/types';
import type { AppContext } from './appContext';
import {
  buildUninstallCleanupPreview,
  executeUninstallCleanup,
  type UninstallCleanupContext,
} from './cleanup';
import { removeCredentialsEnvKey, writeCredentialsEnvKey } from './storage/credentialsFile';
import { resolveDefaultCredentialsEnvPath } from './storage/secretStore';

/**
 * 平台无关的 RPC handler：入参为位置参数（对齐 ipcMain.handle 的 (...args) 形状），
 * 返回值经传输层序列化为响应。参数来源为本地渲染端（localhost-only 服务），
 * 形状契约由 shared/ipc.ts 的 PreloadApi 与编译期类型保证。
 */
export type RpcHandler = (...args: never[]) => unknown | Promise<unknown>;

/**
 * 45 个业务 handler 注册表（一 handler 一短函数 + 一行注册，方便上游同步）。
 * shell 类通道在此实现 Web 语义（无窗口/托盘/老板键宿主：内存态 + 固定值 + no-op）。
 */
export function createRpcHandlers(ctx: AppContext): Record<string, RpcHandler> {
  const credentialsEnvPath = resolveDefaultCredentialsEnvPath(process.platform, process.env);

  // 卸载清理防重入状态（对齐上游 isCleanupInProgress 语义）
  let cleanupInProgress = false;

  /**
   * Web 版清理上下文：
   * - isPackaged 恒为 false：生产服务也运行在仓库 out/ 目录内，「运行目录清理」
   *   绝不执行（等价上游开发态行为，仅清理数据目录与平台残留）
   * - willQuit → 服务进程退出：数据已删除后服务无法继续提供，由 handler 延迟退出
   */
  const buildWebCleanupContext = (): UninstallCleanupContext => ({
    platform: process.platform,
    isPackaged: false,
    userDataDir: ctx.dataDir,
    execPath: process.execPath,
    pid: process.pid,
    homeDir: os.homedir(),
    disableAutoLaunch: () => false,
    beforeExternalCleanup: () => {
      // 阶段 1：停止后台轮询/回放，避免清理期间再生数据或触发告警
      ctx.scheduler?.stop();
      ctx.replayEngine?.stop();
      ctx.interactiveReplayController.pause();
    },
    onExternalCleanupAborted: () => {
      // 阶段 1 失败回滚：恢复后台服务
      if (ctx.scheduler) {
        void ctx.scheduler.start().catch(() => {});
      }
    },
    beforeDatabaseRemoval: () => {
      // 阶段 2：关闭数据库连接后再删除数据目录
      ctx.database.close();
    },
  });

  return {
    [IPC_CHANNELS.APP_GET_BOOTSTRAP_STATE]: async (): Promise<BootstrapState> => {
      return {
        appVersion: ctx.appVersion,
        electronVersion: '-',
        nodeVersion: process.versions.node,
        dbReady: true,
        retention: ctx.database.getRetentionStats(),
        secretStatus: await ctx.secretStore.getStatusAsync(),
      };
    },

    [IPC_CHANNELS.DB_GET_RETENTION_STATS]: () => {
      return ctx.database.getRetentionStats();
    },

    [IPC_CHANNELS.APP_GET_UNINSTALL_CLEANUP_PREVIEW]: async (): Promise<UninstallCleanupPreview> => {
      return buildUninstallCleanupPreview(buildWebCleanupContext());
    },

    [IPC_CHANNELS.APP_EXECUTE_UNINSTALL_CLEANUP]: async (): Promise<UninstallCleanupResult> => {
      if (cleanupInProgress) {
        return {
          ok: false,
          willQuit: false,
          irreversible: false,
          removedTargets: [],
          scheduledDeferredUserDataCleanup: false,
          errors: ['卸载清理正在执行中，请稍候。'],
        };
      }
      cleanupInProgress = true;
      let shouldQuit = false;
      try {
        const result = await executeUninstallCleanup(buildWebCleanupContext());
        shouldQuit = result.willQuit;
        if (result.willQuit) {
          // Web 版「退出应用」：数据已清理，延迟退出服务进程让响应先送达浏览器
          setTimeout(() => {
            console.log('[server] Uninstall cleanup completed, shutting down.');
            process.exit(0);
          }, 300);
        }
        return result;
      } finally {
        if (!shouldQuit) {
          cleanupInProgress = false;
        }
      }
    },

    [IPC_CHANNELS.SECRET_GET_STATUS]: async (): Promise<SecretStatus> => {
      return ctx.secretStore.getStatusAsync();
    },

    // Web 版保存 Key：写入用户级 credentials.env（0600、原子替换、保留其他行）
    [IPC_CHANNELS.SECRET_SAVE_KEY]: async (apiKey: string): Promise<SecretStatus> => {
      writeCredentialsEnvKey(credentialsEnvPath, String(apiKey));
      // 凭据更新后即时重拉权威交易日历并刷新状态，无需重启解除日历降级
      void ctx.scheduler?.refreshCalendarNow().catch(() => {});
      return ctx.secretStore.getStatusAsync();
    },

    // Web 版清除 Key：删除 credentials.env 中的 Key 行并清理加密缓存文件（若存在）；
    // 若当前来源为环境变量，清除后仍保持 configured，由设置页文案提示自行移除
    [IPC_CHANNELS.SECRET_CLEAR_KEY]: async (): Promise<SecretStatus> => {
      removeCredentialsEnvKey(credentialsEnvPath);
      ctx.secretStore.clearStoredApiKey();
      return ctx.secretStore.getStatusAsync();
    },

    [IPC_CHANNELS.SECRET_TEST_CONNECTION]: async (): Promise<ProviderHealthStatus> => {
      if (!ctx.hithinkProvider) {
        return {
          provider: 'hithink',
          ok: false,
          latencyMs: 0,
          error: 'HithinkProvider is not initialized.',
        };
      }
      const result = await ctx.hithinkProvider.healthCheck();
      return {
        ...result,
        error: ctx.sanitizeErrorText(result.error),
      };
    },

    [IPC_CHANNELS.MARKET_GET_STATE]: () => {
      if (ctx.replayEngine) return ctx.replayEngine.getLatestState();
      return ctx.scheduler?.getLatestState() ?? null;
    },

    [IPC_CHANNELS.MARKET_REFRESH_NOW]: async () => {
      // 回放模式下禁止发起实时轮询，改为从头重播当前回放交易日
      if (ctx.replayEngine) {
        ctx.replayEngine.start();
        return ctx.replayEngine.getLatestState();
      }
      if (!ctx.scheduler) return null;
      return ctx.scheduler.refreshNow({ forceReconcile: true });
    },

    [IPC_CHANNELS.TICKER_SEARCH]: async (keyword: string, limit?: number) => {
      if (!ctx.scheduler) return [];
      return ctx.scheduler.searchTickers(keyword, limit);
    },

    [IPC_CHANNELS.MONITOR_GET_CONFIG]: (): MonitorConfig => {
      return ctx.monitorSettingsStore.load();
    },

    [IPC_CHANNELS.MONITOR_UPDATE_CONFIG]: async (patch: Partial<MonitorConfig>): Promise<MonitorConfig> => {
      const next = ctx.monitorSettingsStore.update(patch);
      ctx.applyMonitorConfigToScheduler(next);
      ctx.interactiveReplayController.syncLiveMonitorConfig(next);
      ctx.ports.broadcastMonitorConfig(next);
      // 触发即时重算与广播，使阈值/斜率窗口/刷新周期改动无需重启即刻生效
      void ctx.scheduler?.refreshNow().catch(() => {});
      return next;
    },

    [IPC_CHANNELS.WATCHLIST_GET_ALL]: () => {
      return ctx.watchlistService.list();
    },

    [IPC_CHANNELS.WATCHLIST_ADD]: (input: WatchlistAddInput) => {
      const list = ctx.watchlistService.add(input);
      ctx.interactiveReplayController.syncWatchlistChanged();
      void ctx.scheduler?.refreshNow().catch(() => {});
      return list;
    },

    [IPC_CHANNELS.WATCHLIST_REMOVE]: (symbol: string) => {
      const list = ctx.watchlistService.remove(symbol);
      ctx.interactiveReplayController.syncWatchlistChanged();
      void ctx.scheduler?.refreshNow().catch(() => {});
      return list;
    },

    [IPC_CHANNELS.WATCHLIST_REORDER]: (symbols: string[]) => {
      const list = ctx.watchlistService.reorder(symbols);
      ctx.interactiveReplayController.syncWatchlistChanged();
      void ctx.scheduler?.refreshNow().catch(() => {});
      return list;
    },

    [IPC_CHANNELS.WATCHLIST_UPDATE]: (input: WatchlistUpdateInput) => {
      const list = ctx.watchlistService.update(input);
      ctx.interactiveReplayController.syncWatchlistChanged();
      void ctx.scheduler?.refreshNow().catch(() => {});
      return list;
    },

    [IPC_CHANNELS.SHELL_GET_STATE]: (): DesktopShellState => {
      return ctx.buildShellState();
    },

    // Web 版：更新服务端内存态（active symbol/tab + focusSeq）并广播，导航由渲染端 shim 完成
    [IPC_CHANNELS.SHELL_OPEN_DETAIL]: (options?: OpenDetailOptions): DesktopShellState => {
      return ctx.openDetail(options);
    },

    [IPC_CHANNELS.SHELL_HIDE_DETAIL]: (): DesktopShellState => {
      return ctx.syncShellState();
    },

    // Web 版无 HUD 窗口宿主：no-op
    [IPC_CHANNELS.SHELL_HIDE_HUD]: (): DesktopShellState => {
      return ctx.buildShellState();
    },

    [IPC_CHANNELS.SHELL_SET_OPACITY]: (opacity: number): DesktopShellState => {
      return ctx.updateHudOpacity(opacity);
    },

    // Web 版无窗口置顶宿主：no-op（UI 控件已移除，仅保留通道兼容）
    [IPC_CHANNELS.SHELL_SET_ALWAYS_ON_TOP]: (): DesktopShellState => {
      return ctx.buildShellState();
    },

    [IPC_CHANNELS.SHELL_SET_MUTED]: (muted: boolean): DesktopShellState => {
      return ctx.updateMuted(Boolean(muted));
    },

    // Web 版无全局老板键宿主：no-op，返回当前固定状态
    [IPC_CHANNELS.SHELL_SET_BOSS_KEY]: () => {
      return ctx.buildShellState().bossKeyStatus;
    },

    // Web 版无开机自启宿主：no-op
    [IPC_CHANNELS.SHELL_SET_AUTO_LAUNCH]: (): DesktopShellState => {
      return ctx.buildShellState();
    },

    [IPC_CHANNELS.SHELL_SET_HUD_MODE]: (mode: HudMode): DesktopShellState => {
      return ctx.updateHudMode(mode);
    },

    // Web 版 Esc 抑制已在渲染端本地判断：原样转发即可
    [IPC_CHANNELS.SHELL_SET_DETAIL_MODAL_OPEN]: (): void => {
      // no-op
    },

    // Web 版无系统托盘：no-op
    [IPC_CHANNELS.SHELL_RETRY_TRAY]: (): DesktopShellState => {
      return ctx.syncShellState();
    },

    // Web 版不允许经 RPC 远程杀进程（多标签页场景），停服务用 Ctrl+C / systemd
    [IPC_CHANNELS.SHELL_QUIT_APP]: (): void => {
      // no-op
    },

    [IPC_CHANNELS.ALERT_GET_RECENT]: (tradeDate?: string, limit?: number) => {
      if (ctx.replayEngine) {
        return ctx.replayEngine.getReplayAlerts();
      }
      const safeLimit =
        typeof limit === 'number' && Number.isFinite(limit)
          ? Math.max(1, Math.min(500, Math.round(limit)))
          : 100;
      return ctx.database.getAlertEvents(
        typeof tradeDate === 'string' ? tradeDate : undefined,
        safeLimit
      );
    },

    [IPC_CHANNELS.ALERT_MARK_READ]: (id: number): boolean => {
      if (typeof id !== 'number' || !Number.isInteger(id)) {
        return false;
      }
      if (ctx.replayEngine) {
        return ctx.replayEngine.markReplayAlertRead(id);
      }
      return ctx.database.markAlertEventRead(id);
    },

    [IPC_CHANNELS.ALERT_MARK_ALL_READ]: (tradeDate?: string): number => {
      const normalizedDate =
        typeof tradeDate === 'string' && tradeDate.trim() ? tradeDate.trim() : undefined;
      if (ctx.replayEngine) {
        return ctx.replayEngine.markAllReplayAlertsRead(normalizedDate);
      }
      return ctx.database.markAllAlertEventsRead(normalizedDate);
    },

    [IPC_CHANNELS.ALERT_SIMULATE]: (direction: AlertDirection, symbol?: string) => {
      if (ctx.replayEngine) {
        throw new Error('回放模式下禁止触发模拟实盘告警，防止写入 alert_events 或弹出系统通知。');
      }
      if (direction !== 'SURGE' && direction !== 'SHRINK') {
        throw new Error(`Invalid alert direction: ${String(direction)}`);
      }
      const targetSymbol = symbol?.trim() || MARKET_TOTAL_SYMBOL;
      const watchlistName = ctx.database
        .getWatchlist()
        .find((item) => item.symbol.toUpperCase() === targetSymbol.toUpperCase())?.name;
      return ctx.alertDispatcher.dispatchSimulated(direction, {
        symbol: targetSymbol,
        name: watchlistName,
      });
    },

    [IPC_CHANNELS.REPLAY_GET_DATES]: () => {
      return ctx.interactiveReplayController.getAvailableDates();
    },

    [IPC_CHANNELS.REPLAY_GET_STATE]: () => {
      return ctx.interactiveReplayController.getState();
    },

    [IPC_CHANNELS.REPLAY_LOAD_DATE]: (tradeDate?: string | null) => {
      return ctx.interactiveReplayController.loadDate(tradeDate);
    },

    [IPC_CHANNELS.REPLAY_PLAY]: () => {
      return ctx.interactiveReplayController.play();
    },

    [IPC_CHANNELS.REPLAY_PAUSE]: () => {
      return ctx.interactiveReplayController.pause();
    },

    [IPC_CHANNELS.REPLAY_RESTART]: () => {
      return ctx.interactiveReplayController.restart();
    },

    [IPC_CHANNELS.REPLAY_SEEK]: (stepIndex: number) => {
      return ctx.interactiveReplayController.seek(stepIndex);
    },

    [IPC_CHANNELS.REPLAY_STEP]: (delta: number) => {
      return ctx.interactiveReplayController.step(delta);
    },

    [IPC_CHANNELS.REPLAY_SET_SPEED]: (speed: ReplaySpeedMultiplier) => {
      return ctx.interactiveReplayController.setSpeed(speed);
    },

    [IPC_CHANNELS.REPLAY_UPDATE_PARAMS]: (patch: Partial<ReplayMonitorParams>) => {
      return ctx.interactiveReplayController.updateParams(patch);
    },

    [IPC_CHANNELS.REPLAY_RESET_PARAMS]: () => {
      return ctx.interactiveReplayController.resetParams();
    },

    [IPC_CHANNELS.REPLAY_APPLY_PARAMS_TO_LIVE]: (): ReplayApplyParamsResult => {
      const effectiveParams = ctx.interactiveReplayController.getEffectiveParams();
      const next = ctx.monitorSettingsStore.update(effectiveParams);
      ctx.applyMonitorConfigToScheduler(next);
      ctx.ports.broadcastMonitorConfig(next);
      void ctx.scheduler?.refreshNow().catch(() => {});
      const replayState = ctx.interactiveReplayController.markAppliedToLive(next);
      return { replayState, monitorConfig: next };
    },
  };
}
