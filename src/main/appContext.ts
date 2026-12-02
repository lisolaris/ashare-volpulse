import path from 'node:path';
import { getShanghaiParts } from '../core/tradingClock';
import {
  DATABASE_FILENAME,
  DEFAULT_RETENTION_TRADING_DAYS,
  ENCRYPTED_KEY_FILENAME,
  MARKET_TOTAL_SYMBOL,
} from '../shared/constants';
import type {
  AlertDispatchPayload,
  DesktopShellSettings,
  DesktopShellState,
  DetailTab,
  HudMode,
  MarketDashboardState,
  MonitorConfig,
  OpenDetailOptions,
  ReplaySessionState,
} from '../shared/types';
import { AlertDispatcher } from './alerts';
import {
  EastmoneyProvider,
  HithinkProvider,
  SinaProvider,
  TencentProvider,
} from './providers';
import {
  DayReplayEngine,
  InteractiveReplayController,
  type ReplayCliOptions,
} from './replay';
import { PollingScheduler } from './scheduler';
import { AppDatabase } from './storage/database';
import { migrateLegacyUserDataDir } from './storage/legacyDataMigration';
import { MonitorSettingsStore } from './storage/monitorSettingsStore';
import { SecretStore } from './storage/secretStore';
import { WatchlistService } from './storage/watchlistService';
import { ShellSettingsStore } from './windows/shellSettingsStore';

/**
 * Web 服务端事件出口（对齐 Electron 版 windowManager 的两种推送作用域）：
 * - broadcast*：推送给全部已连接浏览器会话（对应 broadcast）
 * - sendReplayState：仅推送 detail 视图会话（对应 sendToDetail）
 * - onDetailViewsClosed：detail 视图连接数 >0→0 时回调（对齐 onDetailHidden → 回放暂停），
 *   由装配方显式接线（如 server/index.ts 接 interactiveReplayController.pause()）
 */
export interface EventPorts {
  broadcastMarketState(state: MarketDashboardState): void;
  broadcastAlert(payload: AlertDispatchPayload): void;
  broadcastShellState(state: DesktopShellState): void;
  broadcastMonitorConfig(config: MonitorConfig): void;
  sendReplayState(state: ReplaySessionState): void;
  onDetailViewsClosed?(): void;
}

export interface AppContextOptions {
  /** 数据目录（SQLite、凭据缓存所在），由入口按环境变量/平台默认值解析 */
  dataDir: string;
  replayCliOptions: ReplayCliOptions | null;
  ports: EventPorts;
  allowSimulation: boolean;
  appVersion: string;
}

export interface AppContext {
  /** 数据目录（SQLite / 凭据缓存所在；卸载清理时作为 userDataDir 清理目标） */
  dataDir: string;
  database: AppDatabase;
  secretStore: SecretStore;
  settingsStore: ShellSettingsStore;
  monitorSettingsStore: MonitorSettingsStore;
  watchlistService: WatchlistService;
  hithinkProvider: HithinkProvider | null;
  scheduler: PollingScheduler | null;
  replayEngine: DayReplayEngine | null;
  interactiveReplayController: InteractiveReplayController;
  alertDispatcher: AlertDispatcher;
  ports: EventPorts;
  /** 与 BootstrapState.isDev / ALERT_SIMULATE 门控共用同一开关 */
  isDev: boolean;
  replayCliOptions: ReplayCliOptions | null;
  appVersion: string;
  shellSettings: DesktopShellSettings;
  buildShellState(): DesktopShellState;
  syncShellState(): DesktopShellState;
  openDetail(options?: OpenDetailOptions): DesktopShellState;
  updateHudOpacity(opacity: number): DesktopShellState;
  updateMuted(muted: boolean): DesktopShellState;
  updateHudMode(mode: HudMode): DesktopShellState;
  sanitizeErrorText(text: string | null): string | null;
  applyMonitorConfigToScheduler(config: MonitorConfig): void;
  start(): Promise<void>;
  stop(): void;
}

/** Web 版交互式回放帧仅推 detail 视图（复用 shared 通道名常量） */
interface ShellRuntimeState {
  activeDetailSymbol: string;
  activeDetailTab: DetailTab;
  detailFocusSeq: number;
}

/**
 * Web 服务端业务装配核心（零 Electron 依赖）。
 *
 * 职责对齐 Electron 版 main/index.ts 的 initServices 业务部分：
 * database → secretStore → settingsStore → monitorSettingsStore → watchlistService
 * → alertDispatcher → scheduler / replayEngine（互斥）→ interactiveReplayController。
 * 差异：数据目录参数化、无窗口/托盘/老板键宿主、推送走 EventPorts（SSE）。
 */
export async function createAppContext(options: AppContextOptions): Promise<AppContext> {
  const { dataDir, replayCliOptions, ports, allowSimulation, appVersion } = options;

  try {
    migrateLegacyUserDataDir(dataDir);
  } catch (err: unknown) {
    console.warn(
      '[server] Legacy userData migration skipped:',
      err instanceof Error ? err.message : String(err)
    );
  }

  const dbPath = path.join(dataDir, DATABASE_FILENAME);
  const encryptedKeyPath = path.join(dataDir, ENCRYPTED_KEY_FILENAME);

  const database = new AppDatabase(dbPath);
  if (!replayCliOptions) {
    const todayShanghai = getShanghaiParts(Date.now()).dateStr;
    database.pruneOlderThanTradingDays(DEFAULT_RETENTION_TRADING_DAYS, todayShanghai);
  }

  // Web 版无 Electron safeStorage 宿主：不传 adapter，读取链自动回落 env → credentials.env
  const secretStore = new SecretStore({
    encryptedFilePath: encryptedKeyPath,
  });
  await secretStore.initialize();

  const settingsStore = new ShellSettingsStore(database);
  let shellSettings: DesktopShellSettings = settingsStore.load();

  const monitorSettingsStore = new MonitorSettingsStore(database);
  const initialMonitorConfig = monitorSettingsStore.load();

  const watchlistService = new WatchlistService(database);

  const shellRuntime: ShellRuntimeState = {
    activeDetailSymbol: MARKET_TOTAL_SYMBOL,
    activeDetailTab: 'chart',
    detailFocusSeq: 0,
  };

  function buildShellState(): DesktopShellState {
    return {
      settings: { ...shellSettings },
      // Web 版无全局老板键宿主：保留存档 accelerator 供展示，注册态固定 false
      bossKeyStatus: {
        accelerator: shellSettings.bossKey,
        registered: false,
        conflictMessage: null,
      },
      // Web 版无系统托盘：固定 ready 态（渲染端托盘兜底 UI 已移除）
      trayStatus: { state: 'ready', available: true, attempts: 0, message: null },
      hudVisible: true,
      detailVisible: true,
      activeDetailSymbol: shellRuntime.activeDetailSymbol,
      activeDetailTab: shellRuntime.activeDetailTab,
      detailFocusSeq: shellRuntime.detailFocusSeq,
      // Web 版无托盘触发源：seq 恒为 0，清理确认弹窗由设置页按钮直接驱动
      cleanupPromptSeq: 0,
      isDev: allowSimulation,
    };
  }

  function syncShellState(): DesktopShellState {
    const state = buildShellState();
    ports.broadcastShellState(state);
    return state;
  }

  function broadcastMarketState(state: MarketDashboardState): void {
    ports.broadcastMarketState(state);
  }

  function handleAlertTriggered(event: Parameters<AlertDispatcher['dispatch']>[0]): void {
    alertDispatcher.dispatch(event);
  }

  function applyMonitorConfigToScheduler(config: MonitorConfig): void {
    if (replayEngine) {
      replayEngine.updateEnabledCoreIndices(config.enabledCoreIndices);
      replayEngine.updateEnabledOptionalIndices(config.enabledOptionalIndices);
      replayEngine.updateEnergyConfig({
        expandThresholdPct: config.expandThresholdPct,
        shrinkThresholdPct: config.shrinkThresholdPct,
        slopeWindow: config.slopeWindow,
      });
      replayEngine.updateAlertConfig({
        enabled: config.alertsEnabled,
        surgeSlopeThreshold: config.surgeSlopeThreshold,
        surgeMultipleThreshold: config.surgeMultipleThreshold,
        shrinkSlopeThreshold: config.shrinkSlopeThreshold,
        shrinkMultipleThreshold: config.shrinkMultipleThreshold,
        matchMode: config.matchMode,
        cooldownMinutes: config.cooldownMinutes,
        slopeWindow: config.slopeWindow,
      });
    }
    if (!scheduler) return;
    scheduler.updateEnabledCoreIndices(config.enabledCoreIndices);
    scheduler.updateEnabledOptionalIndices(config.enabledOptionalIndices);
    scheduler.updatePollingInterval(config.pollingIntervalSec);
    scheduler.updateEnergyConfig({
      expandThresholdPct: config.expandThresholdPct,
      shrinkThresholdPct: config.shrinkThresholdPct,
      slopeWindow: config.slopeWindow,
    });
    scheduler.updateAlertConfig({
      enabled: config.alertsEnabled,
      surgeSlopeThreshold: config.surgeSlopeThreshold,
      surgeMultipleThreshold: config.surgeMultipleThreshold,
      shrinkSlopeThreshold: config.shrinkSlopeThreshold,
      shrinkMultipleThreshold: config.shrinkMultipleThreshold,
      matchMode: config.matchMode,
      cooldownMinutes: config.cooldownMinutes,
      slopeWindow: config.slopeWindow,
    });
  }

  function sanitizeErrorText(text: string | null): string | null {
    if (!text) return null;
    const activeKey = secretStore.getApiKey();
    if (activeKey && text.includes(activeKey)) {
      return text.split(activeKey).join('***');
    }
    return text;
  }

  const alertDispatcher = new AlertDispatcher({
    database,
    isMuted: () => shellSettings.muted,
    broadcastAlert: (payload) => {
      ports.broadcastAlert(payload);
    },
    // Web 服务端无系统通知宿主：通知改由浏览器端在收到 alert:triggered 后发送，
    // 服务端仅日志留痕（含 symbol 便于排障，不包含明文敏感信息）
    sendNativeNotification: (req) => {
      console.log(`[alert:notify] ${req.title} — ${req.body}`);
    },
    allowSimulation,
  });

  let scheduler: PollingScheduler | null = null;
  let replayEngine: DayReplayEngine | null = null;
  let hithinkProvider: HithinkProvider | null = null;

  if (replayCliOptions) {
    replayEngine = new DayReplayEngine({
      database,
      tradeDate: replayCliOptions.tradeDate,
      stepIntervalMs: replayCliOptions.stepIntervalMs,
      enabledCoreIndices: initialMonitorConfig.enabledCoreIndices,
      enabledOptionalIndices: initialMonitorConfig.enabledOptionalIndices,
      energyConfig: {
        expandThresholdPct: initialMonitorConfig.expandThresholdPct,
        shrinkThresholdPct: initialMonitorConfig.shrinkThresholdPct,
        slopeWindow: initialMonitorConfig.slopeWindow,
      },
      alertConfig: {
        enabled: initialMonitorConfig.alertsEnabled,
        surgeSlopeThreshold: initialMonitorConfig.surgeSlopeThreshold,
        surgeMultipleThreshold: initialMonitorConfig.surgeMultipleThreshold,
        shrinkSlopeThreshold: initialMonitorConfig.shrinkSlopeThreshold,
        shrinkMultipleThreshold: initialMonitorConfig.shrinkMultipleThreshold,
        matchMode: initialMonitorConfig.matchMode,
        cooldownMinutes: initialMonitorConfig.cooldownMinutes,
        slopeWindow: initialMonitorConfig.slopeWindow,
      },
      onStateUpdate: broadcastMarketState,
      onReplayAlert: (payload) => {
        // 回放告警仅驱动界面呼吸高亮与事件流展示，不入实盘库、不弹系统通知
        ports.broadcastAlert(payload);
      },
    });
  } else {
    const tencentProvider = new TencentProvider();
    const sinaProvider = new SinaProvider();
    const eastmoneyProvider = new EastmoneyProvider();
    hithinkProvider = new HithinkProvider({ secretStore });

    scheduler = new PollingScheduler({
      database,
      primarySnapshotProvider: tencentProvider,
      secondarySnapshotProvider: sinaProvider,
      hithinkProvider,
      primaryIntradayProvider: tencentProvider,
      secondaryIntradayProvider: eastmoneyProvider,
      configuredIntervalSec: initialMonitorConfig.pollingIntervalSec,
      enabledCoreIndices: initialMonitorConfig.enabledCoreIndices,
      enabledOptionalIndices: initialMonitorConfig.enabledOptionalIndices,
      energyConfig: {
        expandThresholdPct: initialMonitorConfig.expandThresholdPct,
        shrinkThresholdPct: initialMonitorConfig.shrinkThresholdPct,
        slopeWindow: initialMonitorConfig.slopeWindow,
      },
      alertConfig: {
        enabled: initialMonitorConfig.alertsEnabled,
        surgeSlopeThreshold: initialMonitorConfig.surgeSlopeThreshold,
        surgeMultipleThreshold: initialMonitorConfig.surgeMultipleThreshold,
        shrinkSlopeThreshold: initialMonitorConfig.shrinkSlopeThreshold,
        shrinkMultipleThreshold: initialMonitorConfig.shrinkMultipleThreshold,
        matchMode: initialMonitorConfig.matchMode,
        cooldownMinutes: initialMonitorConfig.cooldownMinutes,
        slopeWindow: initialMonitorConfig.slopeWindow,
      },
      onStateUpdate: broadcastMarketState,
      onAlertTriggered: handleAlertTriggered,
      onRecordedDataUpdated: (dates) => {
        interactiveReplayController.notifyRecordedDataUpdated(dates);
      },
    });
  }

  const interactiveReplayController = new InteractiveReplayController({
    database,
    getLiveMonitorConfig: () => monitorSettingsStore.load(),
    onStateUpdate: (state) => {
      ports.sendReplayState(state);
    },
  });

  const ctx: AppContext = {
    dataDir,
    database,
    secretStore,
    settingsStore,
    monitorSettingsStore,
    watchlistService,
    hithinkProvider,
    scheduler,
    replayEngine,
    interactiveReplayController,
    alertDispatcher,
    // ports 原样暴露（onDetailViewsClosed 的默认接线由装配方负责，见 server/index.ts）
    ports,
    isDev: allowSimulation,
    replayCliOptions,
    appVersion,
    shellSettings,
    buildShellState,
    syncShellState,
    openDetail(options?: OpenDetailOptions): DesktopShellState {
      if (options?.symbol && options.symbol.trim().length > 0) {
        shellRuntime.activeDetailSymbol = options.symbol.trim();
      }
      if (options?.tab) {
        shellRuntime.activeDetailTab = options.tab;
      }
      if (options?.symbol || options?.tab) {
        shellRuntime.detailFocusSeq += 1;
      }
      return syncShellState();
    },
    updateHudOpacity(opacity: number): DesktopShellState {
      const clamped = settingsStore.setHudOpacity(opacity);
      shellSettings = { ...shellSettings, hudOpacity: clamped };
      ctx.shellSettings = shellSettings;
      return syncShellState();
    },
    updateMuted(muted: boolean): DesktopShellState {
      const normalized = settingsStore.setMuted(muted);
      shellSettings = { ...shellSettings, muted: normalized };
      ctx.shellSettings = shellSettings;
      return syncShellState();
    },
    updateHudMode(mode: HudMode): DesktopShellState {
      const normalized = settingsStore.setHudMode(mode);
      shellSettings = { ...shellSettings, hudMode: normalized };
      ctx.shellSettings = shellSettings;
      return syncShellState();
    },
    sanitizeErrorText,
    applyMonitorConfigToScheduler,
    async start(): Promise<void> {
      if (replayEngine) {
        replayEngine.start();
        return;
      }
      await scheduler?.start();
    },
    stop(): void {
      replayEngine?.stop();
      interactiveReplayController.dispose();
      scheduler?.stop();
      database.close();
    },
  };

  return ctx;
}
