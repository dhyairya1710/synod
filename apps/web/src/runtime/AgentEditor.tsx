import { useRef, useState } from 'react';
import type { Roles, Specialist, Team } from '@synod/shared/contracts/native';
import { projectMessage } from '../adapters/webProject';

const skills = ['Architecture', 'Test strategy', 'Compatibility', 'LLM Council'];
const bytes = (s: string) => new TextEncoder().encode(s).length;

export function AgentEditor({ roles, boss, implementer, disabled, save }: {
  roles: Roles; boss: string; implementer: string; disabled: boolean; save(team: Team): Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [agents, set] = useState<Specialist[]>([]);
  const [busy, block] = useState(false);
  const [error, warn] = useState('');
  const configure = (i: number, patch: Partial<Specialist>) =>
    set(list => list.map((a, n) => i === n ? { ...a, ...patch } : a));
  const active = agents.filter(a => a.enabled);
  const names = agents.map(a => a.name.trim().toLowerCase());
  const problem = names.some(n => !n || bytes(n) > 64 || ['boss', 'boss ai', 'implementer'].includes(n))
    || new Set(names).size !== names.length ? 'Give each specialist a unique name up to 64 bytes.'
    : active.some(a => !roles.models.includes(a.model)) ? 'Choose a listed model or disable the missing agent.'
    : agents.some(a => !a.skills.length && !a.guidance.trim()) ? 'Choose a skill or write instructions for each agent.'
    : active.length < 2 && active.some(a => a.skills.includes('LLM Council')) ? 'Enable at least two agents for Council.'
    : agents.some(a => bytes(a.guidance) > 16384) || agents.reduce((sum,a) => sum + bytes(a.guidance), 0) > 32768
      ? 'Use up to 16 KiB of instructions per agent and 32 KiB in total.' : '';
  const selected = roles.saved?.agents?.filter(a => a.enabled) ?? [];
  return <section className="agent-bar">
    <button type="button" className="synod-button" disabled={disabled} onClick={() => {
      set(roles.saved?.agents ?? []); warn(''); modal.current?.showModal();
    }}>Manage agents</button>
    <span>{selected.length ? selected.map(a => a.name + ' · ' + a.model).join(' / ') : 'Optional specialists for Boss plans'}</span>
    <dialog ref={modal} className="agent-editor" aria-label="Project agents" onCancel={e => { if (busy) e.preventDefault(); }}
      onKeyDown={e => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type === 'text') e.preventDefault(); }}>
      <header><h2>Project agents</h2><button type="button" className="synod-button" disabled={busy}
        onClick={() => modal.current?.close()}>Cancel</button></header>
      <p>Enabled agents independently advise Boss before planning. They receive your task, selected file and included instructions through {roles.provider}. This server may forward requests.</p>
      <p>Install LLM Council on a specialist to add a blind peer review of the team’s answers. Boss combines the advice into one plan. Each pass is a separate model request.</p>
      <fieldset disabled={busy}>
        {agents.map((agent, i) => <article key={i}>
          <div className="agent-bar">
            <label><input type="checkbox" checked={agent.enabled}
              onChange={e => configure(i, { enabled: e.target.checked })} /> Enabled</label>
            <button type="button" className="synod-button" onClick={() => set(agents.filter((_, n) => n !== i))}>Remove agent</button>
          </div>
          <div className="boss-picks">
            <label>Name<input value={agent.name} maxLength={64} onChange={e => configure(i, { name: e.target.value })} /></label>
            <label>Model<select value={agent.model} onChange={e => configure(i, { model: e.target.value })}>
              {!roles.models.includes(agent.model) && <option value={agent.model}>{agent.model} (unavailable)</option>}
              {roles.models.map(id => <option key={id}>{id}</option>)}
            </select></label>
          </div>
          <div className="agent-skills">{skills.map(skill => <label key={skill}>
            <input type="checkbox" checked={agent.skills.includes(skill)} onChange={e => configure(i, {
              skills: e.target.checked ? [...agent.skills, skill] : agent.skills.filter(s => s !== skill),
            })} /> {skill}</label>)}</div>
          <label>Skill instructions<textarea rows={2} value={agent.guidance} placeholder="What should this specialist look for?"
            onChange={e => configure(i, { guidance: e.target.value })} /></label>
          <label>Import SKILL.md<input type="file" accept=".md" onChange={async e => {
            const file = e.target.files?.[0]; e.target.value = '';
            if (!file) return;
            block(true); warn('');
            try {
              if (file.size > 16384 || !file.name.toLowerCase().endsWith('.md')) throw Error();
              const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
              if (text.includes('\0')) throw Error();
              configure(i, { guidance: [agent.guidance, text].filter(Boolean).join('\n') });
            } catch { warn('Choose a UTF-8 Markdown file up to 16 KiB.'); }
            finally { block(false); }
          }} /></label>
        </article>)}
        <button type="button" className="synod-button" disabled={agents.length >= 8}
          onClick={() => set([...agents, { name: '', model: boss, enabled: true, skills: [], guidance: '' }])}>Add agent</button>
      </fieldset>
      <p>Review imported text before saving. Skills are stored with this project and grant no permissions. Scripts and linked files never run. Keep secrets out.</p>
      <footer>{(error || problem) && <p role="alert">{error || problem}</p>}
        <button className="synod-button synod-primary" type="button" disabled={busy || !!problem}
          onClick={async () => {
            if (!roles.provider) return;
            block(true); warn('');
            try {
              await save({ boss, implementer, provider: roles.provider, agents: agents.map(a => ({ ...a, name: a.name.trim() })) });
              modal.current?.close();
            } catch (err) { warn(projectMessage(err)); }
            finally { block(false); }
          }}>Save team</button>
      </footer>
    </dialog>
  </section>;
}
