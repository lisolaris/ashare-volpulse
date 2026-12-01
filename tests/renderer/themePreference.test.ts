import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyThemeToDocument,
  loadThemePreference,
  resolveTheme,
  resetThemeControllerForTest,
  saveThemePreference,
  watchSystemTheme,
} from '../../src/renderer/src/theme/themePreference';

function makeFakeStorage(initial: Record<string, string> = {}): {
  store: Record<string, string>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
} {
  const store: Record<string, string> = { ...initial };
  return {
    store,
    storage: {
      getItem: (key: string) => store[key] ?? null,
      setItem: (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: (key: string) => {
        delete store[key];
      },
    },
  };
}

afterEach(() => {
  resetThemeControllerForTest();
  vi.restoreAllMocks();
});

describe('resolveTheme', () => {
  it('auto follows the system preference, explicit values win', () => {
    expect(resolveTheme('auto', true)).toBe('light');
    expect(resolveTheme('auto', false)).toBe('dark');
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
  });
});

describe('loadThemePreference / saveThemePreference', () => {
  it('falls back to auto when storage is empty or holds an invalid value', () => {
    expect(loadThemePreference(makeFakeStorage().storage)).toBe('auto');
    expect(loadThemePreference(makeFakeStorage({ 'ashare-volpulse:theme': 'banana' }).storage)).toBe(
      'auto'
    );
  });

  it('round-trips persisted preferences and tolerates throwing storage', () => {
    const { storage, store } = makeFakeStorage();
    saveThemePreference('light', storage);
    expect(store['ashare-volpulse:theme']).toBe('light');
    expect(loadThemePreference(storage)).toBe('light');

    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {},
    };
    expect(loadThemePreference(throwing)).toBe('auto');
    expect(() => saveThemePreference('dark', throwing)).not.toThrow();
  });
});

describe('applyThemeToDocument / watchSystemTheme', () => {
  it('sets data-theme on the document element and tolerates a missing document', () => {
    const fakeDoc = {
      documentElement: { dataset: {} as Record<string, string | undefined> },
    } as unknown as Document;
    applyThemeToDocument('light', fakeDoc);
    expect((fakeDoc.documentElement.dataset as Record<string, string | undefined>).theme).toBe(
      'light'
    );
    applyThemeToDocument('dark', fakeDoc);
    expect((fakeDoc.documentElement.dataset as Record<string, string | undefined>).theme).toBe(
      'dark'
    );
    // 不应抛错（SSR/测试的 node 环境）
    expect(() => applyThemeToDocument('light')).not.toThrow();
  });

  it('watchSystemTheme returns a no-op when matchMedia is unavailable', () => {
    const original = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    try {
      expect(() => watchSystemTheme(() => {})).not.toThrow();
    } finally {
      (globalThis as { window?: unknown }).window = original;
    }
  });
});
