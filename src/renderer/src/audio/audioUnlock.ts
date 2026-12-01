import { primeAudioContext } from './alertSound';

let installed = false;

/**
 * 浏览器 autoplay 政策适配：挂载时预创建共享 AudioContext，
 * 并在首次用户交互（pointerdown/keydown）后 resume，使急放/急缩提示音可发声。
 *
 * Electron 桌面版由 `autoplay-policy=no-user-gesture-required` 启动开关豁免；
 * Web 版未交互前的首条告警可能无声（横幅与已授权的系统通知补位）。
 */
export function setupAudioUnlock(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  void primeAudioContext();

  const unlock = (): void => {
    // context 已 running 时立即返回 true，重复调用开销可忽略
    void primeAudioContext();
  };
  window.addEventListener('pointerdown', unlock, { capture: true });
  window.addEventListener('keydown', unlock, { capture: true });
}
