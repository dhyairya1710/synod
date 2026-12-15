import { boundary, routes } from '@synod/shared/workflows/boss';
import type { Brief, Session } from '@synod/shared/workflows/boss';
import type { ChatMessage, Conversation } from '@synod/shared/conversation/types';
import type { ConversationStoreState } from '@synod/shared/conversation/state';

export const ORBIT_SAMPLE_CONVERSATION_ID = '00000000-0000-4000-8000-000000000002';
export const ORBIT_SAMPLE_SESSION_ID = 'orbit-demo-session-0001';
export const ORBIT_SAMPLE_WORKSPACE = 'Orbit (orbit-web sample)';
export const ORBIT_SAMPLE_MODEL = 'demo-preview';

export const ORBIT_SAMPLE_USER_PROMPT =
  'Add dark mode and remember my preference between visits.';
export const ORBIT_SAMPLE_REVISION_PROMPT = 'Use the system theme by default.';

export type OrbitPlanStep = {
  id: string;
  title: string;
  files: string[];
  detail: string;
};

export type OrbitAgentActivityItem = {
  agent: string;
  role: string;
  scope: string;
  status: string;
  summary: string;
};

export const ORBIT_SAMPLE_PLAN_STEPS: readonly OrbitPlanStep[] = [
  {
    id: 'orbit-plan-storage',
    title: 'Introduce theme preference storage',
    files: ['src/theme/types.ts', 'src/theme/storage.ts'],
    detail:
      'Define the persisted preference shape, guard localStorage reads/writes against restricted contexts, and synchronize the root data-theme attribute.',
  },
  {
    id: 'orbit-plan-ui',
    title: 'Add the appearance control',
    files: ['src/components/AppearanceToggle.tsx', 'src/styles/theme.css'],
    detail:
      'Wire the top-bar appearance control with keyboard and aria-pressed semantics, plus dark surface, border, and text custom properties.',
  },
  {
    id: 'orbit-plan-verify',
    title: 'Verify persistence and keyboard behavior',
    files: ['src/theme/storage.test.ts', 'src/styles/palette-reference.json'],
    detail:
      'Add unit tests for saved preference hydration, invalid value recovery, and keyboard toggles; record the contrast reference table.',
  },
];

export function getOrbitAgentActivity(revised: boolean): readonly OrbitAgentActivityItem[] {
  return [
    {
      agent: 'Interface agent',
      role: 'Appearance control & tokens',
      scope: 'src/components/AppearanceToggle.tsx, src/styles/theme.css',
      status: 'Simulated · Complete',
      summary: revised
        ? 'Updated the appearance control to cycle System, Light, and Dark modes while keeping dark CSS custom properties unchanged.'
        : 'Added the dark palette tokens on [data-theme="dark"] and upgraded AppearanceToggle with aria-pressed state and high-contrast focus outlines.',
    },
    {
      agent: 'Implementation agent',
      role: 'Preference storage & hydration',
      scope: 'src/theme/types.ts, src/theme/storage.ts',
      status: 'Simulated · Complete',
      summary: revised
        ? 'Added ThemePreference = "system" | "light" | "dark" and prefers-color-scheme resolution when no saved override exists.'
        : 'Created fault-tolerant orbit.theme storage helpers and typed OrbitAppearanceSnapshot contracts.',
    },
    {
      agent: 'Reviewer',
      role: 'Coverage & regression check',
      scope: 'src/theme/storage.test.ts, src/styles/palette-reference.json',
      status: 'Simulated · Ready for review',
      summary: revised
        ? 'Expanded storage tests for OS color-scheme fallback; noted palette-reference.json still lacks a base snapshot for line diffing.'
        : 'Added storage fallback unit specs and flagged palette-reference.json as missing an original base snapshot (excluded from diff totals).',
    },
  ];
}

const TYPES_ORIGINAL = `export type ThemeMode = 'light' | 'dark';

export interface OrbitAppearanceConfig {
  mode: ThemeMode;
  storageKey: string;
  defaultMode: ThemeMode;
}

export const DEFAULT_APPEARANCE_CONFIG: OrbitAppearanceConfig = {
  mode: 'light',
  storageKey: 'orbit.theme',
  defaultMode: 'light',
};
`;

const TYPES_REV1 = `export type ThemeMode = 'light' | 'dark';
export type ThemeSource = 'stored' | 'default';

export interface OrbitAppearanceSnapshot {
  mode: ThemeMode;
  source: ThemeSource;
  storageKey: string;
  persistedAt?: string;
}

export const ORBIT_THEME_STORAGE_KEY = 'orbit.theme';
export const DEFAULT_THEME_MODE: ThemeMode = 'light';
`;

const TYPES_REV2 = `export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';
export type ThemeSource = 'stored' | 'system' | 'default';

export interface OrbitAppearanceSnapshot {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  source: ThemeSource;
  storageKey: string;
  persistedAt?: string;
}

export const ORBIT_THEME_STORAGE_KEY = 'orbit.theme';
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';
`;

const STORAGE_REV1 = `import {
  DEFAULT_THEME_MODE,
  ORBIT_THEME_STORAGE_KEY,
  type OrbitAppearanceSnapshot,
  type ThemeMode,
} from './types';

function isThemeMode(value: string | null): value is ThemeMode {
  return value === 'light' || value === 'dark';
}

export function loadThemeSnapshot(storage?: Storage): OrbitAppearanceSnapshot {
  try {
    const target = storage ?? window.localStorage;
    const raw = target.getItem(ORBIT_THEME_STORAGE_KEY);
    if (isThemeMode(raw)) {
      return {
        mode: raw,
        source: 'stored',
        storageKey: ORBIT_THEME_STORAGE_KEY,
      };
    }
  } catch {
    // Ignore Storage access failures in restricted browser frames.
  }

  return {
    mode: DEFAULT_THEME_MODE,
    source: 'default',
    storageKey: ORBIT_THEME_STORAGE_KEY,
  };
}

export function saveThemeMode(mode: ThemeMode, storage?: Storage): boolean {
  try {
    const target = storage ?? window.localStorage;
    target.setItem(ORBIT_THEME_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

export function applyThemeAttribute(mode: ThemeMode, root = document.documentElement): void {
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
}
`;

const STORAGE_REV2 = `import {
  DEFAULT_THEME_PREFERENCE,
  ORBIT_THEME_STORAGE_KEY,
  type OrbitAppearanceSnapshot,
  type ResolvedTheme,
  type ThemePreference,
} from './types';

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function resolveSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'system') {
    return resolveSystemTheme();
  }
  return preference;
}

export function loadThemeSnapshot(storage?: Storage): OrbitAppearanceSnapshot {
  try {
    const target = storage ?? window.localStorage;
    const raw = target.getItem(ORBIT_THEME_STORAGE_KEY);
    if (isThemePreference(raw)) {
      return {
        preference: raw,
        resolved: resolveTheme(raw),
        source: raw === 'system' ? 'system' : 'stored',
        storageKey: ORBIT_THEME_STORAGE_KEY,
      };
    }
  } catch {
    // Ignore Storage access failures in restricted browser frames.
  }

  return {
    preference: DEFAULT_THEME_PREFERENCE,
    resolved: resolveSystemTheme(),
    source: 'system',
    storageKey: ORBIT_THEME_STORAGE_KEY,
  };
}

export function saveThemePreference(
  preference: ThemePreference,
  storage?: Storage,
): boolean {
  try {
    const target = storage ?? window.localStorage;
    target.setItem(ORBIT_THEME_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

export function applyThemePreference(
  preference: ThemePreference,
  root = document.documentElement,
): ResolvedTheme {
  const resolved = resolveTheme(preference);
  root.dataset.theme = resolved;
  root.dataset.themePreference = preference;
  root.style.colorScheme = resolved;
  return resolved;
}
`;

const TOGGLE_ORIGINAL = `import { useState } from 'react';
import { DEFAULT_APPEARANCE_CONFIG, type ThemeMode } from '../theme/types';

export interface AppearanceToggleProps {
  workspaceName: string;
  compact?: boolean;
  className?: string;
}

function formatWorkspaceTitle(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed : 'Orbit Workspace';
}

function buildStatusLabel(compact: boolean | undefined, mode: ThemeMode): string {
  if (compact) {
    return mode === 'dark' ? 'Dark' : 'Light';
  }
  return mode === 'dark' ? 'Dark theme' : 'Light theme';
}

export function AppearanceToggle({
  workspaceName,
  compact = false,
  className = '',
}: AppearanceToggleProps) {
  const [mode, setMode] = useState<ThemeMode>(DEFAULT_APPEARANCE_CONFIG.defaultMode);
  const title = formatWorkspaceTitle(workspaceName);

  const toggle = () => {
    setMode((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  return (
    <div className={\`orbit-appearance-wrap \${className}\`.trim()} data-workspace={title}>
      <button
        type="button"
        className="orbit-appearance-btn"
        onClick={toggle}
      >
        {buildStatusLabel(compact, mode)}
      </button>
    </div>
  );
}
`;

const TOGGLE_REV1 = `import { useEffect, useState } from 'react';
import {
  applyThemeAttribute,
  loadThemeSnapshot,
  saveThemeMode,
} from '../theme/storage';
import type { ThemeMode } from '../theme/types';

export interface AppearanceToggleProps {
  workspaceName: string;
  compact?: boolean;
  className?: string;
}

function formatWorkspaceTitle(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed : 'Orbit Workspace';
}

function buildStatusLabel(compact: boolean | undefined, mode: ThemeMode): string {
  if (compact) {
    return mode === 'dark' ? 'Dark' : 'Light';
  }
  return mode === 'dark' ? 'Dark theme' : 'Light theme';
}

export function AppearanceToggle({
  workspaceName,
  compact = false,
  className = '',
}: AppearanceToggleProps) {
  const [mode, setMode] = useState<ThemeMode>(() => loadThemeSnapshot().mode);
  const title = formatWorkspaceTitle(workspaceName);

  useEffect(() => {
    applyThemeAttribute(mode);
  }, [mode]);

  const toggle = () => {
    const next: ThemeMode = mode === 'light' ? 'dark' : 'light';
    setMode(next);
    saveThemeMode(next);
  };

  return (
    <div className={\`orbit-appearance-wrap \${className}\`.trim()} data-workspace={title}>
      <button
        type="button"
        className="orbit-appearance-btn"
        aria-pressed={mode === 'dark'}
        aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        onClick={toggle}
      >
        <span className="orbit-appearance-indicator" aria-hidden="true">
          {mode === 'dark' ? '☾' : '☀'}
        </span>
        <span>{buildStatusLabel(compact, mode)}</span>
      </button>
    </div>
  );
}
`;

const TOGGLE_REV2 = `import { useEffect, useState } from 'react';
import {
  applyThemePreference,
  loadThemeSnapshot,
  saveThemePreference,
} from '../theme/storage';
import type { ResolvedTheme, ThemePreference } from '../theme/types';

export interface AppearanceToggleProps {
  workspaceName: string;
  compact?: boolean;
  className?: string;
}

function formatWorkspaceTitle(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed : 'Orbit Workspace';
}

function buildStatusLabel(
  compact: boolean | undefined,
  preference: ThemePreference,
  resolved: ResolvedTheme,
): string {
  if (preference === 'system') {
    return compact ? 'System' : \`System (\${resolved})\`;
  }
  if (compact) {
    return preference === 'dark' ? 'Dark' : 'Light';
  }
  return preference === 'dark' ? 'Dark theme' : 'Light theme';
}

const NEXT_PREFERENCE: Record<ThemePreference, ThemePreference> = {
  system: 'dark',
  dark: 'light',
  light: 'system',
};

export function AppearanceToggle({
  workspaceName,
  compact = false,
  className = '',
}: AppearanceToggleProps) {
  const [preference, setPreference] = useState<ThemePreference>(
    () => loadThemeSnapshot().preference,
  );
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    applyThemePreference(preference),
  );
  const title = formatWorkspaceTitle(workspaceName);

  useEffect(() => {
    setResolved(applyThemePreference(preference));
    if (preference !== 'system' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setResolved(applyThemePreference('system'));
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [preference]);

  const cyclePreference = () => {
    const next = NEXT_PREFERENCE[preference];
    setPreference(next);
    saveThemePreference(next);
  };

  return (
    <div className={\`orbit-appearance-wrap \${className}\`.trim()} data-workspace={title}>
      <button
        type="button"
        className="orbit-appearance-btn"
        aria-pressed={resolved === 'dark'}
        aria-label={\`Theme preference: \${preference} (resolved \${resolved}). Click to switch.\`}
        onClick={cyclePreference}
      >
        <span className="orbit-appearance-indicator" aria-hidden="true">
          {preference === 'system' ? '◐' : resolved === 'dark' ? '☾' : '☀'}
        </span>
        <span>{buildStatusLabel(compact, preference, resolved)}</span>
      </button>
    </div>
  );
}
`;

const THEME_CSS_ORIGINAL = `:root {
  --orbit-canvas: #ffffff;
  --orbit-surface: #f5f7f9;
  --orbit-border: #dfe3e8;
  --orbit-text: #16191d;
  --orbit-text-muted: #5c6370;
  --orbit-accent: #1d4ed8;
}

.orbit-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--orbit-canvas);
  color: var(--orbit-text);
}

.orbit-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--orbit-border);
}

.orbit-card {
  border-radius: 10px;
  border: 1px solid var(--orbit-border);
  background: var(--orbit-surface);
  padding: 16px;
}

.orbit-appearance-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--orbit-border);
  background: var(--orbit-surface);
  color: var(--orbit-text);
  font-size: 13px;
}
`;

const THEME_CSS_PROPOSED = `:root {
  color-scheme: light;
  --orbit-canvas: #ffffff;
  --orbit-surface: #f5f7f9;
  --orbit-hover: #eaeef2;
  --orbit-border: #dfe3e8;
  --orbit-text: #16191d;
  --orbit-text-muted: #5c6370;
  --orbit-accent: #1d4ed8;
}

:root[data-theme='dark'] {
  color-scheme: dark;
  --orbit-canvas: #0f1115;
  --orbit-surface: #181b21;
  --orbit-hover: #21252e;
  --orbit-border: #2c313c;
  --orbit-text: #eef1f6;
  --orbit-text-muted: #98a0ae;
  --orbit-accent: #8cb4ff;
}

.orbit-shell {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--orbit-canvas);
  color: var(--orbit-text);
}

.orbit-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--orbit-border);
}

.orbit-card {
  border-radius: 10px;
  border: 1px solid var(--orbit-border);
  background: var(--orbit-surface);
  padding: 16px;
}

.orbit-appearance-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--orbit-border);
  background: var(--orbit-surface);
  color: var(--orbit-text);
  font-size: 13px;
  font-weight: 550;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.orbit-appearance-btn:hover {
  background: var(--orbit-hover);
}

.orbit-appearance-btn:focus-visible {
  outline: 2px solid var(--orbit-accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .orbit-appearance-btn {
    transition: none;
  }
}
`;

const STORAGE_TEST_REV1 = `import { describe, expect, it, vi } from 'vitest';
import { applyThemeAttribute, loadThemeSnapshot, saveThemeMode } from './storage';

describe('orbit theme storage', () => {
  it('defaults to light mode when storage is empty or malformed', () => {
    const storage = { getItem: vi.fn(() => 'sepia') } as unknown as Storage;
    expect(loadThemeSnapshot(storage)).toEqual({
      mode: 'light',
      source: 'default',
      storageKey: 'orbit.theme',
    });
  });

  it('persists valid theme mode and tolerates storage write failures', () => {
    const setItem = vi.fn();
    expect(saveThemeMode('dark', { setItem } as unknown as Storage)).toBe(true);
    expect(setItem).toHaveBeenCalledWith('orbit.theme', 'dark');

    const blocked = {
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(saveThemeMode('dark', blocked)).toBe(false);
  });

  it('synchronizes data-theme attribute and colorScheme on document root', () => {
    const root = document.createElement('div');
    applyThemeAttribute('dark', root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
  });
});
`;

const STORAGE_TEST_REV2 = `import { describe, expect, it, vi } from 'vitest';
import {
  applyThemePreference,
  loadThemeSnapshot,
  resolveTheme,
  saveThemePreference,
} from './storage';

describe('orbit theme storage', () => {
  it('defaults to system preference when no saved preference exists', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const storage = { getItem: vi.fn(() => null) } as unknown as Storage;

    expect(loadThemeSnapshot(storage)).toEqual({
      preference: 'system',
      resolved: 'dark',
      source: 'system',
      storageKey: 'orbit.theme',
    });
    vi.unstubAllGlobals();
  });

  it('honors explicit stored override over system theme', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })));
    const storage = { getItem: vi.fn(() => 'light') } as unknown as Storage;

    expect(resolveTheme('light')).toBe('light');
    expect(loadThemeSnapshot(storage).resolved).toBe('light');
    vi.unstubAllGlobals();
  });

  it('tolerates blocked storage writes and updates root attributes', () => {
    const blocked = {
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    } as unknown as Storage;
    expect(saveThemePreference('system', blocked)).toBe(false);

    const root = document.createElement('div');
    applyThemePreference('dark', root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.themePreference).toBe('dark');
  });
});
`;

const PALETTE_REFERENCE_JSON = `{
  "theme": "orbit-appearance-tokens",
  "note": "Reference contrast table generated from brand palette; base snapshot excluded.",
  "modes": {
    "light": {
      "canvas": "#ffffff",
      "surface": "#f5f7f9",
      "text": "#16191d"
    },
    "dark": {
      "canvas": "#0f1115",
      "surface": "#181b21",
      "text": "#eef1f6"
    }
  }
}
`;

export function buildOrbitBrief(revised: boolean): Brief {
  return {
    goal: revised
      ? 'Orbit — Add dark mode and use the system theme by default'
      : 'Orbit — Add dark mode and remember user preference',
    repo: ORBIT_SAMPLE_WORKSPACE,
    stack: 'React 19, TypeScript, CSS Custom Properties, Vitest',
    acceptance: revised
      ? 'Default to prefers-color-scheme via "system" preference; remember explicit user overrides safely'
      : 'Toggle dark mode in the toolbar, persist preference across reloads, and cover fallback paths with tests',
    edge: 'Restricted localStorage frames, unknown stored values, reduced-motion transitions',
    reads: ['src/styles/palette-reference.json'],
    writes: [
      'src/theme/types.ts',
      'src/theme/storage.ts',
      'src/components/AppearanceToggle.tsx',
      'src/styles/theme.css',
      'src/theme/storage.test.ts',
    ],
    ui: true,
    models: routes,
  };
}

export function createOrbitConversation(revised: boolean): Conversation {
  const baseCreated = '2026-12-15T09:00:00.000Z';
  const messages: ChatMessage[] = [
    {
      id: 'orbit-msg-u1',
      conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
      role: 'user',
      content: ORBIT_SAMPLE_USER_PROMPT,
      createdAt: '2026-12-15T09:00:00.000Z',
      status: 'complete',
    },
    {
      id: 'orbit-msg-a1',
      conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
      role: 'assistant',
      content: [
        'Orbit renders its workspace tokens in `src/styles/theme.css`, stores its initial mode config in `src/theme/types.ts`, and exposes the toolbar control inside `src/components/AppearanceToggle.tsx`.',
        '',
        'To add dark mode cleanly without layout flash or uncaught storage exceptions:',
        '1. **Typed storage & hydration**: Add `src/theme/storage.ts` to read/write `orbit.theme` inside `try/catch` blocks and apply `data-theme` plus `color-scheme` on `document.documentElement`.',
        '2. **Semantic dark tokens**: Define `:root[data-theme="dark"]` palette tokens and accessible focus/reduced-motion rules in `src/styles/theme.css`.',
        '3. **Verification & coverage**: Update `AppearanceToggle.tsx` with `aria-pressed` semantics and cover malformed or blocked `localStorage` in `src/theme/storage.test.ts`.',
      ].join('\n'),
      createdAt: '2026-12-15T09:00:12.000Z',
      status: 'complete',
    },
  ];

  if (revised) {
    messages.push(
      {
        id: 'orbit-msg-u2',
        conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
        role: 'user',
        content: ORBIT_SAMPLE_REVISION_PROMPT,
        createdAt: '2026-12-15T09:01:10.000Z',
        status: 'complete',
      },
      {
        id: 'orbit-msg-a2',
        conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
        role: 'assistant',
        content: [
          'Updated the Orbit proposal (Revision 2) so new visits follow `prefers-color-scheme: dark` when no explicit theme override is stored:',
          '',
          '- **`src/theme/types.ts` & `src/theme/storage.ts`**: Added `ThemePreference = "system" | "light" | "dark"` alongside `resolveSystemTheme()` and `resolveTheme()`.',
          '- **`src/components/AppearanceToggle.tsx`**: Switched the control to cycle `System -> Dark -> Light` and subscribe to OS color-scheme changes while in `system` mode.',
          '- **`src/theme/storage.test.ts`**: Replaced the fixed-light default check with OS media-query resolution coverage.',
          '- **`src/styles/theme.css`**: Kept untouched since the semantic `[data-theme="dark"]` variables already support resolved preferences — preserving any prior review mark on that file.',
        ].join('\n'),
        createdAt: '2026-12-15T09:01:22.000Z',
        status: 'complete',
      },
    );
  }

  return {
    id: ORBIT_SAMPLE_CONVERSATION_ID,
    title: 'Orbit · Dark mode sample',
    createdAt: baseCreated,
    updatedAt: messages[messages.length - 1].createdAt,
    workspace: ORBIT_SAMPLE_WORKSPACE,
    messages,
  };
}

export function createOrbitSession(revised: boolean, version = revised ? 2 : 1): Session {
  const brief = buildOrbitBrief(revised);
  return {
    id: ORBIT_SAMPLE_SESSION_ID,
    digest: 'orbit0demo0sample0digest0000000000000000000000000000000000000001',
    brief,
    boundary: boundary(ORBIT_SAMPLE_SESSION_ID, brief),
    stage: 'REVIEW',
    version,
    updated: revised ? '2026-12-15T09:01:22.000Z' : '2026-12-15T09:00:12.000Z',
    plan: ORBIT_SAMPLE_PLAN_STEPS.map((s, i) => `${i + 1}. ${s.title} — ${s.detail}`).join('\n'),
    summary: revised
      ? 'Revision 2 (Simulated): Default preference changed to "system" with live matchMedia tracking; theme.css unchanged from Revision 1.'
      : 'Revision 1 (Simulated): Added local dark-mode persistence, semantic CSS tokens, accessible toggle control, and storage unit tests across 6 sample files (1 file missing original base).',
    report:
      'Simulated baseline smoke notes prior to dark-mode edits: 3 layout assertions noted.\nNote: Fictional sample baseline only — not proof that the current unverified proposal passed.',
    evidence: 'sim-orbit-rev0-baseline',
    repairs: 0,
    snapshot: 'sim-orbit-snapshot-0',
    changed: [],
    proposal: {
      'src/theme/types.ts': revised ? TYPES_REV2 : TYPES_REV1,
      'src/theme/storage.ts': revised ? STORAGE_REV2 : STORAGE_REV1,
      'src/components/AppearanceToggle.tsx': revised ? TOGGLE_REV2 : TOGGLE_REV1,
      'src/styles/theme.css': THEME_CSS_PROPOSED,
      'src/theme/storage.test.ts': revised ? STORAGE_TEST_REV2 : STORAGE_TEST_REV1,
      'src/styles/palette-reference.json': PALETTE_REFERENCE_JSON,
    },
    originals: {
      'src/theme/types.ts': TYPES_ORIGINAL,
      'src/theme/storage.ts': null,
      'src/components/AppearanceToggle.tsx': TOGGLE_ORIGINAL,
      'src/styles/theme.css': THEME_CSS_ORIGINAL,
      'src/theme/storage.test.ts': null,
      // Intentionally omit 'src/styles/palette-reference.json' so Review Centre
      // accurately displays missing-base status and incomplete coverage counts.
    },
  };
}

export function createOrbitRecoverySession(prev: Session): Session {
  return {
    ...prev,
    stage: 'RECOVERY',
    version: prev.version + 1,
    updated: new Date().toISOString(),
    summary:
      'Simulated interrupted apply: external edits detected on src/styles/theme.css after apply began. No real files on disk were modified.',
    changed: ['src/theme/types.ts'],
    recovery: {
      'src/theme/types.ts': 'written',
      'src/components/AppearanceToggle.tsx': 'pending',
      'src/styles/theme.css': 'conflict',
    },
  };
}

export function replaceOrbitConversationRecord(
  state: ConversationStoreState,
  conversation: Conversation,
): ConversationStoreState {
  const nextDeleted = { ...state.deletedIds };
  delete nextDeleted[conversation.id];
  const nextPending = { ...state.pendingByConversation };
  delete nextPending[conversation.id];
  const nextErrors = { ...state.errorsByConversation };
  delete nextErrors[conversation.id];
  const nextSummary = {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    ...(conversation.workspace ? { workspace: conversation.workspace } : {}),
  };
  const summaries = [
    nextSummary,
    ...state.summaries.filter((s) => s.id !== conversation.id),
  ].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return {
    ...state,
    deletedIds: nextDeleted,
    pendingByConversation: nextPending,
    errorsByConversation: nextErrors,
    summaries,
    threads: {
      ...state.threads,
      [conversation.id]: conversation,
    },
  };
}
