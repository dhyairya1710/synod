import { handoff } from './agents';
import { boundary, interview } from '../boss';
import type { BossAPI, Session } from '../boss';

// Browser previews never contact a model or access the local workspace.
export function createBossPreview(): BossAPI {
  const records = new Map<string, Session>();
  return {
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
      const s = { ...prev, version: r.version + 1, updated: new Date().toISOString() };
      if (r.action === 'cancel') s.stage = 'CANCELLED';
      else if (r.action === 'approve' && s.stage === 'WAIT_APPROVAL') s.stage = 'PLAN';
      else if (r.action === 'run' && s.stage === 'PLAN') {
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
      } else if (r.action === 'apply' && s.stage === 'REVIEW') {
        s.stage = 'VERIFY';
        s.proposal = {};
        delete s.originals;
      } else if (r.action === 'run' && s.stage === 'VERIFY') {
        s.report = 'Preview only. No files changed or checks executed.';
        s.stage = 'ACCEPT';
      } else if (r.action === 'accept' && s.stage === 'ACCEPT') s.stage = 'DONE';
      else throw Error('Invalid preview transition.');
      records.set(s.id, s);
      return { session: s };
    },
  };
}
