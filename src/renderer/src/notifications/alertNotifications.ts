import type { AlertDispatchPayload } from '@shared/types';

/**
 * 浏览器桌面通知（Web 版替代 Electron 原生 Notification）：
 * - 授权不自动弹窗：permission === 'default' 时由 UI 显示非阻塞入口，用户点击后调用
 *   requestDesktopNotificationPermission()（origin 级授权一次即对 HUD/详情两个视图生效）
 * - 多标签页去重：经 Web Locks 选主，仅 leader 标签页发通知；Locks 不可用时降级为
 *   view=hud 标签页负责
 * - SSE 重连去重：按告警 id 维护已通知集合（按交易日切换或超上限时重置）
 * - 通知静音发声（silent: true）：提示音由 Web Audio 区分急放/急缩音色负责，避免双声
 */

const LEADER_LOCK_NAME = 'volpulse-alert-leader';
const SHOWN_IDS_LIMIT = 500;

let shownIds: Set<number> = new Set();
let shownIdsTradeDate: string | null = null;
let leaderElected = false;
let isLeaderTab = false;

export type DesktopNotificationPermission =
  | 'granted'
  | 'default'
  | 'denied'
  | 'unsupported';

function notificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

function currentView(): 'hud' | 'detail' {
  const params = new URLSearchParams(window.location.search);
  return params.get('view') === 'detail' ? 'detail' : 'hud';
}

/** 在页面挂载时调用一次：抢注 leader 锁（document 生命周期内持有，标签页关闭自动释放） */
export function setupAlertNotifications(): void {
  if (leaderElected || typeof window === 'undefined') return;
  leaderElected = true;

  const fallback = (): void => {
    isLeaderTab = currentView() === 'hud';
  };

  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks?.request) {
    fallback();
    return;
  }
  locks
    .request(LEADER_LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) {
        // 已有其他标签页持有 leader 锁：本页不负责通知
        isLeaderTab = false;
        return;
      }
      isLeaderTab = true;
      // 持锁直至页面关闭（永不 resolve 的 promise 维持锁持有）
      return new Promise<void>(() => {});
    })
    .catch(() => {
      fallback();
    });
}

/** 当前标签页是否为告警 leader（负责桌面通知与提示音，多标签页仅一个） */
export function isAlertLeaderTab(): boolean {
  return isLeaderTab;
}

export function getDesktopNotificationPermission(): DesktopNotificationPermission {
  if (!notificationSupported()) return 'unsupported';
  return Notification.permission;
}

/** 由 UI 明确点击触发（浏览器拒绝无手势的授权请求） */
export async function requestDesktopNotificationPermission(): Promise<DesktopNotificationPermission> {
  if (!notificationSupported()) return 'unsupported';
  if (Notification.permission === 'default') {
    try {
      await Notification.requestPermission();
    } catch {
      // 用户关闭授权弹窗时返回现有状态
    }
  }
  return Notification.permission;
}

/** 收到 alert:triggered 推送时调用：满足条件（已授权/未静音/非回放/leader/未重复）则发桌面通知 */
export async function maybeShowAlertNotification(payload: AlertDispatchPayload): Promise<void> {
  if (!notificationSupported()) return;
  if (Notification.permission !== 'granted') return;
  if (payload.muted || payload.isReplay) return;
  if (!isLeaderTab) return;

  if (payload.tradeDate !== shownIdsTradeDate) {
    shownIds = new Set();
    shownIdsTradeDate = payload.tradeDate;
  }
  if (shownIds.has(payload.id)) return;
  shownIds.add(payload.id);
  if (shownIds.size > SHOWN_IDS_LIMIT) {
    shownIds = new Set([payload.id]);
  }

  const dirLabel = payload.direction === 'SURGE' ? '快速放量' : '快速缩量';
  try {
    const notification = new Notification(`${dirLabel} · ${payload.name}`, {
      body: payload.message,
      tag: `volpulse-alert-${payload.id}`,
      silent: true,
    });
    notification.onclick = (): void => {
      window.focus();
      window.api.openDetail({ symbol: payload.symbol, tab: 'alerts' });
    };
  } catch (err) {
    console.error('[notifications] Failed to show alert notification:', err);
  }
}
