/**
 * 配色主题偏好管理（白天 / 黑夜 / 跟随系统）：
 * - 偏好存 localStorage（同浏览器多标签共享；跨设备视觉偏好本就独立，不入服务端）
 * - 'auto' 跟随系统 prefers-color-scheme 并监听变化实时切换
 * - 应用方式：documentElement.dataset.theme = 'light' | 'dark'（CSS 侧 :root[data-theme='light'] 覆盖变量）
 */

export type ThemePreference = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'ashare-volpulse:theme';

function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'auto' || value === 'light' || value === 'dark';
}

/** URL 参数 ?theme=light|dark|auto 临时覆盖（不持久化，便于调试/分享/自动化截图） */
function readThemeOverrideFromUrl(): ThemePreference | null {
  if (typeof window === 'undefined' || !window.location) return null;
  try {
    const raw = new URLSearchParams(window.location.search).get('theme');
    return isThemePreference(raw) ? raw : null;
  } catch {
    return null;
  }
}

/** 读取持久化偏好（URL 参数优先；缺失/损坏时回退 'auto'） */
export function loadThemePreference(storage?: Pick<Storage, 'getItem'>): ThemePreference {
  const override = readThemeOverrideFromUrl();
  if (override) return override;
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  try {
    const raw = store?.getItem(STORAGE_KEY);
    return isThemePreference(raw) ? raw : 'auto';
  } catch {
    return 'auto';
  }
}

/** 持久化偏好（存储不可用时静默忽略，仅本次会话生效） */
export function saveThemePreference(
  preference: ThemePreference,
  storage?: Pick<Storage, 'setItem' | 'removeItem'>
): void {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  try {
    store?.setItem(STORAGE_KEY, preference);
  } catch {
    // 隐私模式等场景下 localStorage 不可写：不阻塞切换，仅不持久化
  }
}

/** 由偏好与系统状态解析实际主题 */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersLight: boolean
): ResolvedTheme {
  if (preference === 'auto') return systemPrefersLight ? 'light' : 'dark';
  return preference;
}

/** 应用到文档根元素（CSS :root[data-theme='light'] 覆盖变量） */
export function applyThemeToDocument(resolved: ResolvedTheme, doc?: Document): void {
  const target = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!target) return;
  target.documentElement.dataset.theme = resolved;
}

/** 当前系统是否偏好浅色（无 matchMedia 环境视为深色） */
export function systemPrefersLight(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-color-scheme: light)').matches;
  } catch {
    return false;
  }
}

/**
 * 订阅系统主题变化（'auto' 偏好下实时跟随）。返回取消函数。
 * 运行环境无 matchMedia 时返回空操作。
 */
export function watchSystemTheme(
  onSystemChange: (prefersLight: boolean) => void
): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  try {
    const mql = window.matchMedia('(prefers-color-scheme: light)');
    const handler = (event: MediaQueryListEvent): void => {
      onSystemChange(event.matches);
    };
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  } catch {
    return () => {};
  }
}

interface ThemeController {
  getPreference(): ThemePreference;
  getResolvedTheme(): ResolvedTheme;
  /** 设置偏好并立即应用（刷新页面内组件订阅者） */
  setPreference(preference: ThemePreference): void;
  /** 在 light/dark 间快速翻转（HUD 快捷按钮用，基于当前解析值取反） */
  toggle(): ResolvedTheme;
  /** 订阅解析结果变化（ECharts 等需要重绘的组件用），返回取消函数 */
  subscribe(listener: (resolved: ResolvedTheme) => void): () => void;
}

let controller: ThemeController | null = null;

/**
 * 获取全局主题控制器单例（首次调用时初始化并应用当前主题；
 * 入口处调用一次即可，HUD / 设置页 / 图表共用）。
 */
export function getThemeController(): ThemeController {
  if (controller) return controller;

  let preference = loadThemePreference();
  let resolved = resolveTheme(preference, systemPrefersLight());
  const listeners = new Set<(resolved: ResolvedTheme) => void>();

  const emit = (): void => {
    applyThemeToDocument(resolved);
    for (const listener of listeners) {
      try {
        listener(resolved);
      } catch (err) {
        console.error('[theme] listener error:', err);
      }
    }
  };

  const recompute = (): void => {
    const next = resolveTheme(preference, systemPrefersLight());
    if (next !== resolved) {
      resolved = next;
      emit();
    } else {
      applyThemeToDocument(resolved);
    }
  };

  watchSystemTheme(() => recompute());
  applyThemeToDocument(resolved);

  controller = {
    getPreference: () => preference,
    getResolvedTheme: () => resolved,
    setPreference(next: ThemePreference): void {
      if (!isThemePreference(next) || next === preference) {
        applyThemeToDocument(resolved);
        return;
      }
      preference = next;
      saveThemePreference(next);
      recompute();
    },
    toggle(): ResolvedTheme {
      const next: ResolvedTheme = resolved === 'light' ? 'dark' : 'light';
      // 快捷翻转即显式偏好（不再跟随系统）
      preference = next;
      saveThemePreference(next);
      recompute();
      return next;
    },
    subscribe(listener: (resolved: ResolvedTheme) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return controller;
}

/** 仅供单元测试重置单例 */
export function resetThemeControllerForTest(): void {
  controller = null;
}
