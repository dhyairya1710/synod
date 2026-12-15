import { ActionButton, InputField, MultilineField } from './Controls';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Clipboard, FileLock2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { ChangeReview } from '../review/ChangeReview';
import { boundary, labels, routes, uiGoal, validateBrief } from '@synod/shared/workflows/boss';
import type { BossAPI, Brief, Routes, Session, Stage } from '@synod/shared/workflows/boss';
import './BossPanel.css';

import { BossPicker } from './BossPicker';
import { checkBoss, useDiscovery } from '@synod/shared/utils/discovery';
import { bossName, routeLabel } from '@synod/shared/utils/agents';
import { changeView } from '@synod/shared/utils/transition';

export function ModelButton({
  models,
  change,
  disabled,
}: {
  disabled: boolean;
  models: Routes;
  change: (v: Routes) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const discovery = useDiscovery(open);
  const [values, set] = useState(models);
  const [error, setError] = useState('');
  return (
    <>
      <ActionButton
        type="button"
        disabled={disabled}
        className="composer-chip agent-button"
        title="Choose Synod workflow models"
        onClick={() => {
          setOpen(true);
          set(models);
          setError('');
          dialog.current?.showModal();
        }}
      >
        <SlidersHorizontal size={15} />
        <span className="truncated">{bossName(models) === 'Manual' ? 'Synod' : bossName(models)}</span>
      </ActionButton>
      <dialog
        className="synod-dialog routes-dialog"
        aria-label="Choose Synod workflow models"
        ref={dialog}
        closedby="any"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
        }}
        onClose={() => setOpen(false)}
      >
        <div className="dialog-heading">
          <h2>Choose Synod workflow models</h2>
          <ActionButton
            type="button"
            className="synod-icon-button"
            aria-label="Close models"
            onClick={() => dialog.current?.close()}
          >
            <X size={18} />
          </ActionButton>
        </div>
        {open && (
          <BossPicker
            value={values}
            change={(v) => {
              set(v);
              setError('');
            }}
            discovery={discovery}
          />
        )}
        {error && (
          <p className="dialog-error" role="alert">
            {error}
          </p>
        )}
        <div className="boss-actions">
          <ActionButton type="button" onClick={() => set(routes)}>
            Reset
          </ActionButton>
          <ActionButton
            type="button"
            className="synod-button synod-primary"
            onClick={() => {
              try {
                checkBoss(values, discovery);
                change(values);
                dialog.current?.close();
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            Save choices
          </ActionButton>
        </div>
      </dialog>
    </>
  );
}

const titles: Record<Stage, string> = {
  WAIT_APPROVAL: 'Review the boundary',
  PLAN: 'Plan',
  BUILD: 'Build',
  REVIEW: 'Review changes',
  RECOVERY: 'Recover file changes',
  VERIFY: 'Verify',
  ACCEPT: 'Review evidence',
  DONE: 'Task complete',
  BLOCKED: 'Needs attention',
  CANCELLED: 'Task cancelled',
};
const primary: Partial<Record<Stage, string>> = {
  WAIT_APPROVAL: 'Approve & start Plan',
  PLAN: 'Run Plan',
  BUILD: 'Run Build',
  REVIEW: 'Apply changes & verify',
  RECOVERY: 'Resume apply & verify',
  VERIFY: 'Run Verify',
  ACCEPT: 'Accept result',
};
const paths = (value: string) =>
  Array.from(
    new Set(
      value
        .split(/[,\n]/)
        .map((x) => x.trim())
        .filter(Boolean),
    ),
  );

type Props = {
  api: BossAPI;
  preview: boolean;
  questions: string[];
  goal: string;
  repo: string;
  models: Routes;
  session?: Session;
  update: (s: Session) => void;
  back: () => void;
  busy: boolean;
  setBusy: (v: boolean) => void;
  choose: () => void;
  sampleSessionId?: string;
  onOrbitRevise?: () => void;
  onOrbitSimulateRecovery?: () => void;
  onOrbitReset?: () => void;
  onOrbitBackToChat?: () => void;
};
export function BossPanel({
  api,
  preview,
  questions,
  goal,
  repo,
  models,
  session: s,
  update,
  back,
  busy,
  setBusy,
  choose,
  sampleSessionId,
  onOrbitRevise,
  onOrbitSimulateRecovery,
  onOrbitReset,
  onOrbitBackToChat,
}: Props) {
  const conflictHintId = useId();
  const [stack, setStack] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [edge, setEdge] = useState('');
  const [reads, setReads] = useState('');
  const [writes, setWrites] = useState('');
  const [ui, setUI] = useState(uiGoal(goal));
  const [review, setReview] = useState<Brief>();
  const [error, setError] = useState('');
  const [prompt, setPrompt] = useState('');
  const [reply, setReply] = useState('');
  const [copied, setCopied] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const stage = s?.stage;
  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) feedback.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    feed.current?.scrollTo(0, 0);
  }, [stage, review]);
  const submit = async (
    action: 'lock' | 'run' | 'apply' | 'approve' | 'accept' | 'cancel' | 'restore' | 'undoLock',
  ) => {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      let next;
      if (action === 'lock' && review) next = await api.request({ action: 'lock', brief: review });
      else if (s && action !== 'lock')
        next = await api.request({
          action,
          id: s.id,
          digest: s.digest,
          version: s.version,
          reply: action === 'run' && prompt ? reply : undefined,
        });
      if (next?.session) {
        const session = next.session;
        const animation = changeView(() => {
          update(session);
          setReply('');
          setPrompt(next.prompt || '');
          setCopied(false);
        });
        await animation?.updateCallbackDone;
        if (action === 'approve' || action === 'apply') {
          const n = next.session;
          const result = await api.request({ action: 'run', id: n.id, digest: n.digest, version: n.version });
          await changeView(() => {
            if (result.session) update(result.session);
            setPrompt(result.prompt || '');
          })?.updateCallbackDone;
        }
      }
    } catch (e) {
      if (s && (action === 'apply' || action === 'restore')) {
        const latest = await api.request({ action: 'open', id: s.id }).catch(() => null);
        if (latest?.session) update(latest.session);
      }
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const brief = s?.brief ?? review;
  useEffect(() => {
    if (review && !s && (repo || (preview ? 'Preview workspace' : '')) !== review.repo) setReview(undefined);
  }, [repo, review, s, preview]);
  const fields = [
    [stack, setStack, 'Existing stack, tools or steps to reproduce'],
    [acceptance, setAcceptance, 'A specific, testable outcome'],
    [edge, setEdge, 'Constraints, failure cases or none'],
  ] as const;
  const decision = brief && (
    <details open={!s}>
      <summary>Decision record</summary>
      <dl>
        {Object.entries({
          Workspace: brief.repo,
          Stack: brief.stack,
          Acceptance: brief.acceptance,
          Constraints: brief.edge,
          Read: brief.reads.join(', ') || 'None',
          Edit: brief.writes.join(', ') || 'None',
          Checks: 'File integrity, JSON syntax, evidence, user review' + (brief.ui ? ', monochrome UI' : ''),
          Models: Object.entries(brief.models)
            .map(([k, v]) => labels[k as keyof Routes] + ' · ' + routeLabel(v))
            .join(' / '),
        }).map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
  const noEdits = s?.stage === 'REVIEW' && !Object.keys(s.proposal).length;
  const conflicts = Object.values(s?.recovery ?? {}).includes('conflict');
  const title = noEdits
    ? 'Review the answer'
    : stage
      ? titles[stage]
      : review
        ? 'Confirm your brief'
        : 'A few questions first';
  const phases = ['Brief', 'Boundary', 'Plan', 'Build', 'Verify'];
  const index = !stage
    ? 0
    : stage === 'WAIT_APPROVAL'
      ? 1
      : stage === 'PLAN'
        ? 2
        : ['BUILD', 'REVIEW', 'RECOVERY'].includes(stage)
          ? 3
          : 4;
  const isReviewSurface =
    !!s &&
    (stage === 'REVIEW' || stage === 'RECOVERY') &&
    Object.keys(s.proposal).length > 0;
  const isOrbitDemo = preview && !!sampleSessionId && s?.id === sampleSessionId;
  const isOrbitRevised = !!s?.brief.goal.includes('system theme');
  const orbitBar = isOrbitDemo && (
    <div className="orbit-review-strip" role="region" aria-label="Simulated sample controls">
      <div className="orbit-review-strip-meta">
        <span className="boss-review-preview-tag">Simulated sample</span>
        <span>
          {stage === 'REVIEW'
            ? isOrbitRevised
              ? 'Stage 5 · Revision 2 (system theme default)'
              : 'Stage 4 · Revision 1 ready for review'
            : stage === 'RECOVERY'
              ? 'Stage 6 · Simulated interrupted restore'
              : stage === 'DONE'
                ? 'Stage 6 · Simulated completion'
                : stage === 'CANCELLED' && s?.restored
                  ? 'Stage 6 · Simulated restoration complete'
                  : 'Orbit guided sample'}
        </span>
      </div>
      <div className="orbit-review-strip-actions">
        {stage === 'REVIEW' && !isOrbitRevised && onOrbitRevise && (
          <ActionButton
            type="button"
            className="synod-button"
            disabled={busy}
            onClick={onOrbitRevise}
            title="Apply simulated follow-up revision: Use the system theme by default."
          >
            &ldquo;Use the system theme by default.&rdquo;
          </ActionButton>
        )}
        {stage === 'DONE' && onOrbitSimulateRecovery && (
          <ActionButton
            type="button"
            className="synod-button"
            disabled={busy}
            onClick={onOrbitSimulateRecovery}
            title="Inspect simulated interrupted apply and in-memory file restoration"
          >
            Simulate interrupted restore
          </ActionButton>
        )}
        {onOrbitBackToChat && (
          <ActionButton
            type="button"
            className="synod-button"
            disabled={busy}
            onClick={onOrbitBackToChat}
          >
            <ArrowLeft size={14} />
            Sample chat
          </ActionButton>
        )}
        {onOrbitReset && (
          <ActionButton
            type="button"
            className="synod-button"
            disabled={busy}
            onClick={onOrbitReset}
          >
            <RotateCcw size={14} />
            Restart sample
          </ActionButton>
        )}
      </div>
    </div>
  );
  return (
    <div className={`boss-scroll${isReviewSurface ? ' boss-scroll-review' : ''}`} ref={feed}>
      <section className={`boss-panel${isReviewSurface ? ' boss-panel-review' : ''}`}>
        {isReviewSurface ? (
          <>
            <h1 className="sr-only" aria-live="polite">
              {title}
            </h1>
            <div className="boss-review-bar">
              <span className="boss-review-goal truncated" title={s.brief.goal}>
                {s.brief.goal}
              </span>
              <span className="boss-review-stage-crumb" aria-label="Workflow phase">
                {phases[index]} · Stage {index + 1} of {phases.length}
              </span>
              {orbitBar ? <details className="boss-review-context sample-options">
                <summary>Simulated sample</summary>
                <div className="boss-review-context-body">{orbitBar}</div>
              </details> : preview && <span className="boss-review-preview-tag">Demo preview</span>}
              <details className="boss-review-context" key={'context' + s.stage}>
                <summary>Brief &amp; permissions</summary>
                <div className="boss-review-context-body">
                  {decision}
                  {s.plan && (
                    <details>
                      <summary>Plan</summary>
                      <pre>{s.plan}</pre>
                    </details>
                  )}
                  <details>
                    <summary>AGENTS.md · {s.digest.slice(0, 12)}</summary>
                    <pre>{s.boundary}</pre>
                    <p>
                      Task {s.id}
                      <br />
                      SHA-256 {s.digest}
                    </p>
                  </details>
                </div>
              </details>
            </div>
          </>
        ) : (
          <>
            {orbitBar}
            <div className="boss-goal">{s?.brief.goal ?? goal}</div>
            {stage !== 'CANCELLED' && (
              <div className="phase-track" aria-label="Workflow">
                {phases.map((p, i) => (
                  <span key={p} aria-current={i === index ? 'step' : undefined}>
                    {i < index || stage === 'DONE' ? <Check size={13} /> : null}
                    {p}
                  </span>
                ))}
              </div>
            )}
            <h1 aria-live="polite">{title}</h1>
            {preview && (
              <p className="boss-note">Browser preview · Simulated stages. No files or models are accessed.</p>
            )}
          </>
        )}
        {s?.restored && <p role="status">{isOrbitDemo
          ? 'Simulated restore complete. External edits were kept.'
          : 'Previous AGENTS.md restored.'}</p>}
        {!brief ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              try {
                const b = {
                  goal,
                  repo: repo || (preview ? 'Preview workspace' : ''),
                  stack,
                  acceptance,
                  edge,
                  reads: paths(reads),
                  writes: paths(writes),
                  ui,
                  models,
                };
                validateBrief(b);
                changeView(() => setReview(b));
                setError('');
              } catch (err) {
                setError(String(err));
              }
            }}
          >
            {fields.map(([value, set, placeholder], i) => (
              <label key={i}>
                {questions[i]}
                <InputField
                  required
                  value={value}
                  onChange={(e) => set(e.target.value)}
                  placeholder={placeholder}
                />
              </label>
            ))}
            <fieldset>
              <legend>{questions[3]}</legend>
              <ActionButton className="synod-button boss-folder" type="button" onClick={choose}>
                {repo || (preview ? 'Preview workspace' : 'Choose workspace')}
              </ActionButton>
              <div className="scope-grid">
                <label>
                  Read only
                  <InputField
                    value={reads}
                    onChange={(e) => setReads(e.target.value)}
                    placeholder="src/types.ts"
                  />
                </label>
                <label>
                  Read and edit
                  <InputField
                    value={writes}
                    onChange={(e) => setWrites(e.target.value)}
                    placeholder="src/App.tsx, src/App.css"
                  />
                </label>
              </div>
              <p>Use exact paths separated by commas. Leave both blank for a text-only task.</p>
            </fieldset>
            <fieldset>
              <legend>{questions[4]}</legend>
              <label className="audit-toggle">
                <InputField type="checkbox" checked={ui} onChange={(e) => setUI(e.target.checked)} /> Audit
                monochrome UI, focus and motion
              </label>
              <p>
                {Object.entries(models)
                  .map(([k, v]) => labels[k as keyof Routes] + ' · ' + routeLabel(v))
                  .join('   /   ')}
              </p>
            </fieldset>
            <div className="boss-actions">
              <ActionButton type="button" onClick={back}>
                Edit goal
              </ActionButton>
              <ActionButton className="synod-button synod-primary">
                Review brief <ArrowRight size={16} />
              </ActionButton>
            </div>
          </form>
        ) : (
          <>
            {(!s || stage === 'WAIT_APPROVAL') && decision}
            {!s ? (
              <>
                <details>
                  <summary>Preview SYNOD’s section in AGENTS.md</summary>
                  <pre>{boundary('pending-task', brief)}</pre>
                </details>
                <p className="boss-note">
                  {preview
                    ? 'Confirmation generates an in-memory AGENTS.md.'
                    : 'Confirmation backs up existing instructions and writes AGENTS.md. This replaces any previous SYNOD boundary in this workspace.'}{' '}
                  Planning waits for your approval.
                </p>
                <div className="boss-actions">
                  <ActionButton onClick={() => changeView(() => setReview(undefined), true)} disabled={busy}>
                    Edit answers
                  </ActionButton>
                  <ActionButton
                    className="synod-button synod-primary"
                    disabled={busy}
                    onClick={() => void submit('lock')}
                  >
                    <FileLock2 size={16} /> {preview ? 'Confirm brief' : 'Confirm & write AGENTS.md'}
                  </ActionButton>
                </div>
              </>
            ) : (
              <>
                {stage === 'WAIT_APPROVAL' && (
                  <>
                    <p>
                      {preview
                        ? 'Approving starts a simulated plan. No project files will be read.'
                        : 'AGENTS.md saved. No project source has been read. Approving allows Plan to read the files listed in your brief.'}
                    </p>
                    {!!s.newPaths?.length && <p>New files allowed · {s.newPaths.join(', ')}</p>}
                    {s.priorBoundaryHash && (
                      <ActionButton
                        className="synod-button"
                        disabled={busy}
                        onClick={() => void submit('undoLock')}
                      >
                        Restore previous AGENTS.md & cancel
                      </ActionButton>
                    )}
                  </>
                )}
                {stage === 'WAIT_APPROVAL' ? (
                  <details open>
                    <summary>AGENTS.md · {s.digest.slice(0, 12)}</summary>
                    <pre>{s.boundary}</pre>
                    <p>
                      Task {s.id}
                      <br />
                      SHA-256 {s.digest}
                    </p>
                  </details>
                ) : !isReviewSurface ? (
                  <details className="boss-context" key={'context' + s.stage}>
                    <summary>
                      {s.plan && stage !== 'BUILD' ? 'Brief, plan and permissions' : 'Brief and permissions'}
                    </summary>
                    {decision}
                    {s.plan && stage !== 'BUILD' && (
                      <details>
                        <summary>Plan</summary>
                        <pre>{s.plan}</pre>
                      </details>
                    )}
                    <details>
                      <summary>AGENTS.md · {s.digest.slice(0, 12)}</summary>
                      <pre>{s.boundary}</pre>
                      <p>
                        Task {s.id}
                        <br />
                        SHA-256 {s.digest}
                      </p>
                    </details>
                  </details>
                ) : null}
                {stage === 'BUILD' && s.plan && (
                  <details open>
                    <summary>Plan</summary>
                    <pre>{s.plan}</pre>
                  </details>
                )}
                <ChangeReview s={s} />
                {s.repairs > 0 && <p>Repair {s.repairs} of 2</p>}
                {s.usage && <p>Estimated context usage · {s.usage}% including output reserve</p>}
                {prompt && (
                  <div className="handoff">
                    <p className="max-w-prose">
                      Copy this prompt to{' '}
                      {stage === 'PLAN' || stage === 'BUILD' || stage === 'VERIFY'
                        ? routeLabel(
                            s.brief.models[stage.toLowerCase() as 'plan' | 'build' | 'verify'],
                          ).replace(/^manual$/, 'your AI app')
                        : 'your AI app'}{' '}
                      and paste the reply below. Check for sensitive code before sharing.
                    </p>
                    <details>
                      <summary>Inspect prompt</summary>
                      <pre>{prompt}</pre>
                    </details>
                    <ActionButton
                      className="synod-button"
                      onClick={() =>
                        void navigator.clipboard.writeText(prompt).then(
                          () => setCopied(true),
                          () => setError('Select and copy the prompt above.'),
                        )
                      }
                    >
                      <Clipboard size={15} />
                      {copied ? 'Copied' : 'Copy prompt'}
                    </ActionButton>
                    <label>
                      Paste response
                      <MultilineField
                        rows={5}
                        value={reply}
                        onChange={(e) => setReply(e.target.value)}
                        placeholder={
                          stage === 'PLAN'
                            ? 'Ordered plan'
                            : stage === 'BUILD'
                              ? JSON.stringify({
                                  summary: 'What changed',
                                  files: s.brief.writes.length
                                    ? { [s.brief.writes[0]]: 'Full replacement text' }
                                    : {},
                                })
                              : '{"status":"pass","evidence":"…"}'
                        }
                      />
                    </label>
                  </div>
                )}
                {stage === 'RECOVERY' && conflicts && (
                  <p id={conflictHintId} className="boss-action-hint" role="note" data-tone="warning">
                    <strong>Resume apply &amp; verify is unavailable</strong> because external changes
                    conflict with proposed files. Choose <strong>Restore original &amp; cancel</strong>{' '}
                    to revert Synod&rsquo;s matching replacements safely while keeping external edits, or
                    reconcile the conflicting files first.
                  </p>
                )}
                <div className={`boss-actions${isReviewSurface ? ' boss-actions-review' : ''}`}>
                  {primary[s.stage] ? (
                    <>
                      {stage === 'RECOVERY' ? (
                        <ActionButton
                          className="synod-button"
                          disabled={busy}
                          onClick={() => void submit('restore')}
                        >
                          Restore original &amp; cancel
                        </ActionButton>
                      ) : (
                        <ActionButton disabled={busy} onClick={() => void submit('cancel')}>
                          Cancel task
                        </ActionButton>
                      )}
                      <ActionButton
                        className="synod-button synod-primary"
                        disabled={busy || conflicts || (!!prompt && !reply.trim())}
                        aria-describedby={stage === 'RECOVERY' && conflicts ? conflictHintId : undefined}
                        title={
                          stage === 'RECOVERY' && conflicts
                            ? 'Unavailable while external file conflicts exist; choose Restore original & cancel'
                            : undefined
                        }
                        onClick={() =>
                          void submit(
                            stage === 'WAIT_APPROVAL'
                              ? 'approve'
                              : stage === 'REVIEW' || stage === 'RECOVERY'
                                ? 'apply'
                                : stage === 'ACCEPT'
                                  ? 'accept'
                                  : 'run',
                          )
                        }
                      >
                        {prompt
                          ? 'Submit response'
                          : noEdits
                            ? 'Run Verify only'
                            : stage === 'VERIFY' && error
                              ? 'Retry Verify'
                              : primary[s.stage]}
                        <ArrowRight size={16} />
                      </ActionButton>
                    </>
                  ) : (
                    <ActionButton className="synod-button" onClick={back}>
                      Back to chat
                    </ActionButton>
                  )}
                </div>
              </>
            )}
          </>
        )}
        {busy && (
          <div className="boss-actions" role="status">
            {stage === 'REVIEW' || stage === 'RECOVERY'
              ? 'Saving changes…'
              : stage === 'VERIFY'
                ? 'Verifying…'
                : 'Working…'}
            <ActionButton className="synod-button" onClick={() => void api.stop()}>
              Stop
            </ActionButton>
          </div>
        )}
        {error && (
          <p ref={feedback} role="alert" className="dialog-error">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
