import { afterEach, expect, it, vi } from 'vitest';
import { autoUpdateEnabled, saveAutoUpdate } from './store';

afterEach(() => vi.unstubAllGlobals());

it('only enables automatic installation with an explicit saved opt-in', () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  } });
  for (const raw of [null, 'broken', '"true"', '1', 'false']) {
    if (raw) storage.set('lobby.autoUpdate', raw);
    expect(autoUpdateEnabled()).toBe(false);
  }
  expect(saveAutoUpdate(true)).toBe(true);
  expect(autoUpdateEnabled()).toBe(true);
  expect(saveAutoUpdate(false)).toBe(true);
  expect(autoUpdateEnabled()).toBe(false);
});

it('reports unavailable storage and keeps manual updates', () => {
  vi.stubGlobal('window', {});
  expect(saveAutoUpdate(true)).toBe(false);
  expect(autoUpdateEnabled()).toBe(false);
});
