import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { ActionButton } from '../components/Controls';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ListChecks,
  Code2,
  ScanEye,
  ArrowLeft,
  ArrowRight,
  Check,
  FolderOpen,
  LockKeyhole,
  ShieldCheck,
  X,
} from 'lucide-react';
import { type Routes } from '@synod/shared/workflows/boss';
import { setupSteps, type SetupStep } from '@synod/shared/utils/setup';
import { FileReview } from '../review/ChangeReview';
import { BossPicker } from '../components/BossPicker';
import { checkBoss, useDiscovery } from '@synod/shared/utils/discovery';
import { changeView } from '@synod/shared/utils/transition';
import { bossName, routeLabel } from '@synod/shared/utils/agents';
import { SynodMark } from '../components/SynodMark';
import { WelcomeScene } from './WelcomeScene';
import './FirstRun.css';

type Props = {
  step: SetupStep;
  preview: boolean;
  ready: boolean;
  locked: boolean;
  controls: ReactNode;
  folder: string;
  models: Routes;
  move: (step: SetupStep | 'finished' | 'skipped') => void;
  saveFolder: (path: string) => Promise<void>;
  saveModels: (models: Routes) => void;
};

const before = '.panel {\n  width: 720px;\n  padding: 16px;\n}\n';
const after = '.panel {\n  width: 100%;\n  max-width: 720px;\n  padding: 16px;\n}\n';

export function FirstRun({
  step,
  preview,
  ready,
  locked,
  controls,
  folder,
  models,
  move,
  saveFolder,
  saveModels,
}: Props) {
  const { chooseFolder } = useRuntime();
  const [chosen, setChosen] = useState<string>();
  const [draft, setDraft] = useState(models);
  const discovery = useDiscovery(!preview && (step === 'welcome' || step === 'models'));
  const [practicing, setPracticing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [sample, setSample] = useState(before);
  const heading = useRef<HTMLHeadingElement>(null);
  const practiceDone = sample === after;
  const steps = setupSteps(preview);
  const index = steps.indexOf(step);
  const welcome = step === 'welcome';
  const path = chosen ?? folder;
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('.setup-content')?.scrollTo(0, 0);
  }, [step, practiceDone, practicing]);
  const changing = useRef(false);
  function transition(action: () => void, reverse = false) {
    if (changing.current) return;
    changing.current = true;
    const animation = changeView(() => {
      changing.current = false;
      action();
    }, reverse);
    if (animation)
      void animation.finished.catch(() => {
        changing.current = false;
      });
  }
  const navigate = (next: SetupStep) => {
    transition(
      () => {
        setError('');
        setSample(before);
        setPracticing(false);
        move(next);
      },
      steps.indexOf(next) < index,
    );
  };
  const skip = () => {
    if (!busy) transition(() => move(step === 'practice' ? 'finished' : 'skipped'));
  };
  const back = () => {
    if (busy || index === 0) return;
    if (practicing)
      transition(() => {
        setPracticing(false);
        setSample(before);
      }, true);
    else navigate(steps[index - 1]);
  };
  async function choose() {
    if (!chooseFolder) return;
    setBusy(true);
    setError('');
    try {
      const directory = await chooseFolder();
      if (directory) setChosen(directory);
    } catch {
      setError('Could not open the folder picker. Try again or continue without a folder.');
    } finally {
      setBusy(false);
    }
  }
  async function next() {
    if (busy) return;
    setError('');
    try {
      if (step === 'workspace' && chosen !== undefined && path !== folder) {
        setBusy(true);
        await saveFolder(path);
      }
      if (step === 'models') {
        checkBoss(draft, discovery);
        saveModels(draft);
      }
      if (step === 'practice') {
        if (!practicing || practiceDone) skip();
        else transition(() => setSample(after));
        return;
      }
      navigate(steps[index + 1]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save. Check your settings.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main
      className="first-run max-w-full"
      data-step={step}
      aria-labelledby="setup-title"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy && !e.repeat) {
          e.preventDefault();
          if (welcome) skip();
          else back();
        }
      }}
    >
      {welcome && <WelcomeScene />}
      <header className="setup-bar">
        <div className="setup-brand">
          <SynodMark />
          SYNOD
        </div>
        <ActionButton type="button" disabled={busy} className="skip-setup" onClick={skip}>
          {step === 'practice' ? 'Finish' : 'Skip setup'}
        </ActionButton>
        {controls}
      </header>
      <div className="setup-content">
        {welcome ? (
          <section className="welcome-intro">
            <SynodMark />
            <h1 id="setup-title" tabIndex={-1} ref={heading}>
              Welcome to Synod
            </h1>
            <p>
              Configure Synod, delegate the work,
              <br className="welcome-break" /> and review changes before they land.
            </p>
            <ActionButton className="synod-button synod-primary setup-next" onClick={() => void next()}>
              Get started
              <ArrowRight size={19} />
            </ActionButton>
          </section>
        ) : (
          <section className="setup-page" key={step}>
            <div className="setup-nav">
              <ActionButton className="synod-icon-button" disabled={busy} aria-label="Back" onClick={back}>
                <ArrowLeft size={18} />
              </ActionButton>
              <span>
                {'Step ' + index + ' of ' + (steps.length - 1) + (preview ? ' · Browser preview' : '')}
              </span>
              <div className="setup-progress" aria-hidden="true">
                {steps.slice(1).map((s, i) => (
                  <i key={s} data-lit={i < index} />
                ))}
              </div>
            </div>
            {step === 'workspace' && (
              <>
                <h1 id="setup-title" tabIndex={-1} ref={heading}>
                  Where do you work?
                </h1>
                <p>
                  Choose a default project folder. You can switch folders for each task or pick one later.
                </p>
                {!chooseFolder ? <p>Set the folder path later in Settings.</p> : locked ? (
                  <p role="alert">
                    Workspace defaults are locked. You can still continue without saving a folder.
                  </p>
                ) : (
                  <div className="folder-select">
                    <ActionButton type="button" disabled={busy || !ready} onClick={() => void choose()}>
                      <FolderOpen size={23} />
                      <span>
                        <strong>{path ? 'Project folder' : 'Choose a folder'}</strong>
                        <small title={path || undefined}>{path || 'Browse this computer'}</small>
                      </span>
                      <span>{path ? 'Change' : 'Browse'}</span>
                    </ActionButton>
                    {path && (
                      <ActionButton
                        type="button"
                        aria-label="Clear default folder"
                        className="synod-icon-button"
                        disabled={busy}
                        onClick={() => {
                          setChosen('');
                          setError('');
                        }}
                      >
                        <X size={16} />
                      </ActionButton>
                    )}
                  </div>
                )}
                <aside className="setup-note">
                  <LockKeyhole size={17} />
                  <span>
                    Setup only saves the folder path. Later, confirming a brief writes AGENTS.md. A separate
                    approval lets Synod read the project files you list.
                  </span>
                </aside>
              </>
            )}
            {step === 'models' && (
              <>
                <h1 id="setup-title" tabIndex={-1} ref={heading}>
                  Choose how Synod runs
                </h1>
                <p>
                  {preview
                    ? 'Try a sample task or bring questions from an AI app.'
                    : 'Pick one lead for the whole task or delegate each stage separately.'}
                </p>
                <BossPicker
                  discovery={discovery}
                  value={draft}
                  change={(v) => {
                    setDraft(v);
                    setError('');
                  }}
                />
              </>
            )}
            {step === 'practice' && !practicing && (
              <>
                <h1 id="setup-title" tabIndex={-1} ref={heading}>
                  Ready for your first task
                </h1>
                <p>
                  {preview
                    ? 'Practice with sample files in this browser. Open Synod Desktop for local projects and direct delegation.'
                    : 'Start with a goal. Confirm your brief, then approve the plan and review changes.'}
                </p>
                <div className="setup-summary">
                  <ActionButton onClick={() => navigate('models')}>
                    <span>Lead model</span>
                    <strong>
                      {preview && models.triage_grill === 'local' ? 'Synod demo' : bossName(models)}
                    </strong>
                    <ArrowRight size={16} />
                  </ActionButton>
                  {!preview && (
                    <>
                      <ActionButton onClick={() => navigate('workspace')} title={folder}>
                        <span>Workspace</span>
                        <strong className="truncated">
                          {folder.split(/[\\/]/).filter(Boolean).at(-1) || folder || 'Choose per task'}
                        </strong>
                        <ArrowRight size={16} />
                      </ActionButton>
                    </>
                  )}
                  <dl className="team-flow" aria-label="Stage assignments">
                    {(['plan', 'build', 'verify'] as const).map((k, i) => {
                      const Icon = [ListChecks, Code2, ScanEye][i];
                      const name = preview ? 'Simulated' : routeLabel(models[k]);
                      return (
                        <div key={k}>
                          <dt>
                            <span>
                              <Icon size={20} />
                            </span>
                            {k}
                          </dt>
                          <dd className="truncated" title={name}>
                            {name === 'manual' ? 'Manual' : name}
                          </dd>
                        </div>
                      );
                    })}
                  </dl>
                </div>
                <aside className="setup-note">
                  <ShieldCheck size={17} />
                  Your project stays untouched during setup. You can change these choices later.
                </aside>
              </>
            )}
            {step === 'practice' && practicing && (
              <div key={String(practiceDone)} className="setup-practice">
                <h1 id="setup-title" tabIndex={-1} ref={heading}>
                  {practiceDone ? 'You’re ready to go' : 'Review your first change'}
                </h1>
                {practiceDone ? (
                  <>
                    <p>
                      The sample now fits narrow screens. In a real task, Synod saves the edits you approve
                      and asks for verification.
                    </p>
                    <div className="sample-result">
                      <strong>
                        <Check size={18} /> Sample applied in memory
                      </strong>
                      <pre>{sample}</pre>
                      <ActionButton type="button" onClick={() => transition(() => setSample(before), true)}>
                        Undo sample
                      </ActionButton>
                    </div>
                    <aside className="setup-note">
                      <ShieldCheck size={18} />
                      {preview
                        ? 'Browser tasks are simulated. Use the desktop app to work with real files and models.'
                        : 'Your project was untouched. Start with a goal or paste a brief into the composer.'}
                    </aside>
                  </>
                ) : (
                  <>
                    <p>
                      Try fixing a panel that overflows on phones. Compare the two versions, then apply the
                      sample. Nothing touches your project.
                    </p>
                    <div className="boss-panel setup-example">
                      <FileReview name="panel.css" before={before} after={after} />
                    </div>
                    <aside className="setup-note">
                      <ShieldCheck size={17} />
                      {preview
                        ? 'This preview runs in memory. No files or model requests are involved.'
                        : 'Practice only. No files will be written or sent to a model.'}
                    </aside>
                  </>
                )}
              </div>
            )}
            {error && (
              <p className="dialog-error" role="alert">
                {error}
              </p>
            )}
            <footer>
              {step === 'practice' && !practicing && (
                <ActionButton
                  className="synod-button try-sample"
                  onClick={() => transition(() => setPracticing(true))}
                >
                  Try a sample
                </ActionButton>
              )}
              <ActionButton
                className="synod-button synod-primary setup-next"
                disabled={busy || (step === 'workspace' && !locked && !ready)}
                onClick={() => void next()}
              >
                {step === 'practice'
                  ? !practicing || practiceDone
                    ? preview
                      ? 'Open preview'
                      : 'Open Synod'
                    : 'Apply sample'
                  : step === 'workspace' && !path && !folder
                    ? 'Choose later'
                    : 'Continue'}
                <ArrowRight size={17} />
              </ActionButton>
            </footer>
          </section>
        )}
      </div>
      {welcome && (
        <div className="welcome-caption">
          {preview ? 'Browser preview · No project access' : 'Desktop setup · No account required'}
        </div>
      )}
    </main>
  );
}
