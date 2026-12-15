import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { routes } from '../workflows/boss';
import { persistRoutes, readRoutes, readSetup, recordSetup } from './setup';

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it('resumes desktop setup independently of preview and supports reopening', () => {
  expect(readSetup(false)).toBe('welcome');
  recordSetup(false, 'models');
  recordSetup(true, 'skipped');
  expect(readSetup(false)).toBe('models');
  expect(readSetup(true)).toBeNull();
  recordSetup(false, 'finished');
  expect(readSetup(false)).toBeNull();
  recordSetup(false, 'welcome');
  expect(readSetup(false)).toBe('welcome');
});

it('rejects desktop-only steps in the browser and unknown steps in either mode', () => {
  recordSetup(true, 'models');
  expect(readSetup(true)).toBe('models');
  recordSetup(true, 'workspace');
  localStorage.setItem('synod.setup.v1.desktop', 'unknown');
  expect(readSetup(true)).toBe('welcome');
  expect(readSetup(false)).toBe('welcome');
});

it('keeps existing valid routes across setup and rejects invalid edits', () => {
  const configured = { ...routes, plan: 'my-model' };
  expect(persistRoutes(configured)).toBe(true);
  recordSetup(false, 'skipped');
  expect(() => persistRoutes({ ...routes, plan: '' })).toThrow();
  expect(readRoutes()).toEqual(configured);
  localStorage.setItem('boss.routes', '{');
  expect(readRoutes()).toEqual(routes);
});

it('supports a session when local storage is inaccessible', () => {
  vi.stubGlobal('localStorage', undefined);
  expect(readSetup(false)).toBe('welcome');
  expect(recordSetup(false, 'skipped')).toBe(false);
  expect(readRoutes()).toEqual(routes);
  expect(persistRoutes(routes)).toBe(false);
});
