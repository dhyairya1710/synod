import { routes, validateRoutes, type Routes } from '../workflows/boss';

export const desktopSteps = ['welcome', 'models', 'workspace', 'practice'] as const;
export const previewSteps = ['welcome', 'models', 'practice'] as const;
export type SetupStep = (typeof desktopSteps)[number];
export const setupSteps = (preview: boolean): readonly SetupStep[] => (preview ? previewSteps : desktopSteps);
const key = (preview: boolean) => 'synod.setup.v1.' + (preview ? 'preview' : 'desktop');

export function readSetup(preview: boolean): SetupStep | null {
  try {
    const value = localStorage.getItem(key(preview));
    if (value === 'finished' || value === 'skipped') return null;
    return setupSteps(preview).find((step) => step === value) ?? 'welcome';
  } catch {
    return 'welcome';
  }
}
export function recordSetup(preview: boolean, value: SetupStep | 'finished' | 'skipped') {
  try {
    localStorage.setItem(key(preview), value);
    return true;
  } catch {
    return false;
  }
}
export function readRoutes(demo = false): Routes {
  try {
    const stored = JSON.parse(localStorage.getItem(demo ? 'synod.demo.routes' : 'boss.routes') || 'null');
    validateRoutes(stored);
    return stored;
  } catch {
    return routes;
  }
}
export function persistRoutes(value: Routes, demo = false) {
  validateRoutes(value);
  try {
    localStorage.setItem(demo ? 'synod.demo.routes' : 'boss.routes', JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
