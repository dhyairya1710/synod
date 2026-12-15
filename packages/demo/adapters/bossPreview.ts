import { handoff } from '@synod/shared/utils/agents';
import { boundary, interview } from '@synod/shared/workflows/boss';
import type { BossAPI, Session } from '@synod/shared/workflows/boss';
import {
  ORBIT_SAMPLE_SESSION_ID,
  createOrbitRecoverySession,
  createOrbitSession,
} from '../fixtures/orbitDemoFixture';

type OrbitBossControl = {
  startOrbit: () => Session;
  reviseOrbit: () => Session;
  simulateRecovery: () => Session;
  resetOrbit: () => Session;
};

const orbitBossControls = new WeakMap<BossAPI, OrbitBossControl>();

export function isPreviewBoss(api: BossAPI | undefined): boolean {
  return !!api && orbitBossControls.has(api);
}

export function startOrbitPreviewSession(api: BossAPI | undefined): Session | null {
  return api ? (orbitBossControls.get(api)?.startOrbit() ?? null) : null;
}

export function reviseOrbitPreviewSession(api: BossAPI | undefined): Session | null {
  return api ? (orbitBossControls.get(api)?.reviseOrbit() ?? null) : null;
}

export function simulateOrbitPreviewRecovery(api: BossAPI | undefined): Session | null {
  return api ? (orbitBossControls.get(api)?.simulateRecovery() ?? null) : null;
}

export function resetOrbitPreviewSession(api: BossAPI | undefined): Session | null {
  return api ? (orbitBossControls.get(api)?.resetOrbit() ?? null) : null;
}

// Browser previews never contact a model or access the local workspace.
export function createBossPreview(): BossAPI {
  const records = new Map<string, Session>();
  const api: BossAPI = {
    list: async () =>
      Array.from(records.values(), (s) => ({
        id: s.id,
        goal: s.brief.goal,
        stage: s.stage,
        updated: s.updated,
      })).reverse(),
    stop: async () => {},
    async request(r) {
      if (r.action === 'ask')
        return interview(
          r.goal,
          handoff(r.models.triage_grill) ? r.models : { ...r.models, triage_grill: 'local' },
          async () => '',
          r.reply,
        );
      if (r.action === 'lock') {
        const id = crypto.randomUUID();
        const doc = boundary(id, r.brief);
        const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(doc));
        const digest = Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('');
        const session: Session = {
          id,
          digest,
          brief: r.brief,
          boundary: doc,
          stage: 'WAIT_APPROVAL',
          version: 1,
          updated: new Date().toISOString(),
          plan: '',
          summary: '',
          report: '',
          evidence: '',
          repairs: 0,
          snapshot: '',
          changed: [],
          proposal: {},
        };
        records.set(id, session);
        return { session };
      }
      const prev = records.get(r.id);
      if (!prev) throw Error('Preview expired.');
      if (r.action === 'open') return { session: prev };
      if (prev.digest !== r.digest || prev.version !== r.version) throw Error('Stale approval.');
      const s: Session = { ...prev, version: r.version + 1, updated: new Date().toISOString() };
      const isOrbit = s.id === ORBIT_SAMPLE_SESSION_ID;

      if (r.action === 'cancel') {
        s.stage = 'CANCELLED';
        if (isOrbit) {
          s.summary = 'Simulated Orbit sample cancelled. Restart the sample demo to inspect again.';
        }
      } else if (r.action === 'approve' && s.stage === 'WAIT_APPROVAL') {
        s.stage = 'PLAN';
      } else if (r.action === 'run' && s.stage === 'PLAN') {
        s.plan =
          '1. Inspect ' +
          (s.brief.reads.join(', ') || 'the confirmed brief') +
          '.\n2. Address ' +
          s.brief.goal +
          '\n3. Check ' +
          s.brief.acceptance;
        s.stage = 'BUILD';
      } else if (r.action === 'run' && s.stage === 'BUILD') {
        const sample = s.brief.writes[0];
        s.summary = sample
          ? 'Sample edit for review. This example uses fictional file contents.'
          : 'Sample answer · ' + s.brief.acceptance;
        if (sample) {
          const css = /\.css$/i.test(sample);
          const json = /\.json$/i.test(sample);
          const text = (changed: boolean) =>
            css
              ? '.panel {\n' +
                (changed ? '  width: 100%;\n  max-width: 720px;' : '  width: 720px;') +
                '\n  padding: 16px;\n}\n'
              : json
                ? JSON.stringify(changed ? { width: '100%', maxWidth: 720 } : { width: 720 }, null, 2) + '\n'
                : 'export const panel = {\n' +
                  (changed ? '  width: "100%",\n  maxWidth: 720,' : '  width: "720px",') +
                  '\n  padding: 16,\n};\n';
          s.originals = { [sample]: text(false) };
          s.proposal = { [sample]: text(true) };
        }
        s.stage = 'REVIEW';
      } else if (r.action === 'apply' && (s.stage === 'REVIEW' || s.stage === 'RECOVERY')) {
        if (isOrbit) {
          s.changed = Object.keys(prev.proposal).length ? Object.keys(prev.proposal) : prev.changed;
          s.report = '';
          s.checks = [];
        }
        s.stage = 'VERIFY';
        s.proposal = {};
        delete s.originals;
        delete s.recovery;
      } else if (r.action === 'run' && s.stage === 'VERIFY') {
        if (isOrbit) {
          const revised = prev.brief.goal.includes('system theme');
          s.checks = [
            'Simulated · Preference contract & CSS variables match specification',
            revised
              ? 'Simulated · System color-scheme fallback & override precedence checked'
              : 'Simulated · Storage persistence & restricted-frame fallback checked',
            'Simulated · Sample project only — no host commands or files touched',
          ];
          s.evidence = 'sim-orbit-verify-v' + s.version;
          s.report = revised
            ? 'Simulated verification summary (Orbit · Revision 2 — System theme default):\n• ThemePreference defaults to "system" and tracks prefers-color-scheme: dark\n• Explicit user selection overrides OS preference without altering theme.css tokens\n• Sample only: no real host test process ran and no repository files changed.'
            : 'Simulated verification summary (Orbit · Revision 1 — Dark mode persistence):\n• loadThemeSnapshot() recovers safely from malformed or blocked localStorage\n• AppearanceToggle updates data-theme and color-scheme on documentElement\n• Sample only: no real host test process ran and no repository files changed.';
        } else {
          s.report = 'Preview only. No files changed or checks executed.';
        }
        s.stage = 'ACCEPT';
      } else if (r.action === 'accept' && s.stage === 'ACCEPT') {
        s.stage = 'DONE';
      } else if (r.action === 'restore' && s.stage === 'RECOVERY' && isOrbit) {
        s.stage = 'CANCELLED';
        s.restored = true;
        delete s.recovery;
        s.proposal = {};
        delete s.originals;
        s.changed = [];
        s.summary =
          'Simulated restoration complete: matching Orbit replacements reverted in memory while keeping external edits. Local workspace files remain untouched.';
      } else {
        throw Error('Invalid preview transition.');
      }
      records.set(s.id, s);
      return { session: s };
    },
  };

  orbitBossControls.set(api, {
    startOrbit() {
      const existing = records.get(ORBIT_SAMPLE_SESSION_ID);
      if (existing) return existing;
      const fresh = createOrbitSession(false, 1);
      records.set(ORBIT_SAMPLE_SESSION_ID, fresh);
      return fresh;
    },
    reviseOrbit() {
      const existing = records.get(ORBIT_SAMPLE_SESSION_ID);
      const nextVersion = existing ? existing.version + 1 : 2;
      const revised = createOrbitSession(true, nextVersion);
      records.set(ORBIT_SAMPLE_SESSION_ID, revised);
      return revised;
    },
    simulateRecovery() {
      const existing = records.get(ORBIT_SAMPLE_SESSION_ID) ?? createOrbitSession(false, 1);
      const recovering = createOrbitRecoverySession(existing);
      records.set(ORBIT_SAMPLE_SESSION_ID, recovering);
      return recovering;
    },
    resetOrbit() {
      const fresh = createOrbitSession(false, 1);
      records.set(ORBIT_SAMPLE_SESSION_ID, fresh);
      return fresh;
    },
  });

  return api;
}
