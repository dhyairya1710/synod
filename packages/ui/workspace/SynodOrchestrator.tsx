import { useConversationFeed } from './useConversationFeed';
import { useWorkspaceMode } from './useWorkspaceMode';
import { WorkspaceShell, Wordmark } from './WorkspaceShell';
import { subscribeWorkflow } from '@synod/shared/contracts/subscriptions';
import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { InterviewExchange } from '../components/InterviewExchange';
import { bossName } from '@synod/shared/utils/agents';
import { changeView } from '@synod/shared/utils/transition';
import { ActionButton, InputField } from '../components/Controls';
import { SynodMark } from '../components/SynodMark';
import { BossPanel, ModelButton } from '../components/BossPanel';
import { type Routes, type Row, type Session } from '@synod/shared/workflows/boss';
import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowUpRight,
  Blocks,
  Files,
  ListChecks,
  Workflow,
  Bug,
  Check,
  CircleHelp,
  Clipboard,
  CodeXml,
  GitBranch,
  GitFork,
  ListTree,
  PanelLeft,
  Pencil,
  Play,
  Search,
  Settings,
  SquarePen,
  TerminalSquare,
  Trash2,
  X,
} from 'lucide-react';
import type { EngineEvent, ISynodAPI, SynodRunSummary, SynodStepNode, SynodWorkflowRun } from '@synod/shared/types/workflow';
import type { SynodWorkspaceDefaults } from '@synod/shared/workflows/orchestrator';
import { applyEngineEventToRun, getActionAvailability, verificationResult } from '@synod/shared/workflows/orchestrator';
import {
  clearConversationError,
  createInitialConversationState,
  groupConversationsByRecency,
  isConversationFailed,
  isConversationStreaming,
  removeConversationFromState,
  renameConversationInState,
  resolveConversationProvider,
  setConversationDeleting,
  setPendingSubmission,
  settleConversationSendSuccess,
  upsertConversationRecord,
  type ConversationStoreState,
} from '@synod/shared/conversation/state';
import { writeReviewedMap } from '@synod/shared/workflows/reviewModel';
import { useDiscovery } from '@synod/shared/utils/discovery';
import { StreamLifecycle } from '@synod/shared/workflows/streamLifecycle';
import { ChatWorkspace } from '../chat/ChatWorkspace';
import { StepInspector } from '../components/StepInspector';
import type { InspectorTab } from '../components/StepInspector';
import { WorkflowCanvas } from '../components/WorkflowCanvas';
import { RunList } from '../components/RunList';
import { Flow } from '../components/Flow';
import { TaskComposer } from '../components/TaskComposer';
import { moveTaskFocus, shortcutScope, workspaceShortcut } from '@synod/shared/utils/workspaceKeyboard';
import { taskStep } from '@synod/shared/utils/workspaceLabels';
import { canSteer, currentStep, hasGitSnapshot, statusText } from '@synod/shared/workflows/flow';
import './SynodOrchestrator.css';

// Preserve each mounted panel's local state while its sibling is visible.
const ReadingPanel = memo(
  (props: Parameters<typeof Flow>[0] & { visible: boolean }) => <Flow {...props} />,
  (_prev, next) => !next.visible,
);
const GraphPanel = memo(
  (props: Parameters<typeof WorkflowCanvas>[0] & { visible: boolean }) => <WorkflowCanvas {...props} />,
  (_prev, next) => !next.visible,
);

interface Props {
  onWorkspaceReady: () => void;
  active: boolean;
  defaults: SynodWorkspaceDefaults;
  onRepoChange(repoPath: string): void;
  defaultsReady: boolean;
  settingsReady: boolean;
  models: Routes;
  onModels(models: Routes): void;
  chatModelConfig?: string;
  onSaveChatModel?: (model: string) => Promise<void>;
  onSettings(): void;
  onTerminal(): void;
  terminalOpen: boolean;
  windowControls: ReactNode;
}

const starters = [
  { Icon: Blocks, label: 'Build a feature', text: 'Build a new feature that ' },
  { Icon: Bug, label: 'Fix a bug', text: 'Help me fix this bug: ' },
  { Icon: CodeXml, label: 'Review code', text: 'Review the code for ' },
];
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export function SynodOrchestrator({
  onWorkspaceReady,
  active,
  defaults,
  defaultsReady,
  onRepoChange,
  onSettings,
  settingsReady,
  models,
  onModels,
  chatModelConfig,
  onSaveChatModel,
  onTerminal,
  terminalOpen,
  windowControls,
}: Props) {
  const { kind, workflows: api, boss, conversation, terminal, chooseFolder: pickFolder, initialEvents, modifierKey, sample } = useRuntime();
  const preview = kind === 'demo';
  const view = useWorkspaceMode(kind);
  const ide = view.mode === 'ide';
  const workflowOrigin = useRef<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>(() => {
    if (preview) return {};
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('synod.workflowLinks') ?? '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        return Object.fromEntries(Object.entries(saved).filter(([, id]) => typeof id === 'string'));
      }
    } catch { /* Local navigation hints are optional. */ }
    return {};
  });
  useEffect(() => {
    if (!preview) {
      try { localStorage.setItem('synod.workflowLinks', JSON.stringify(links)); } catch { /* Session only. */ }
    }
  }, [links, preview]);
  const [deleteTarget, setDeleteTarget] = useState('');
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [reviewOnly, setReviewOnly] = useState(false);
  const workflowList = useRef<HTMLDialogElement>(null);
  const [lockedFolder, setLockedFolder] = useState(false);
  const chatDiscovery = useDiscovery(!preview && !!conversation);
  const [chatState, setChatState] = useState<ConversationStoreState>(createInitialConversationState);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  const [showWorkflowLauncher, setShowWorkflowLauncher] = useState(false);
  const [creatingChat, setCreatingChat] = useState(false);
  const [orbitRevised, setOrbitRevised] = useState(false);
  const [sidebarRenameId, setSidebarRenameId] = useState<string | null>(null);
  const [sidebarRenameDraft, setSidebarRenameDraft] = useState('');
  const chatLoadVersion = useRef(0);
  const creatingChatRef = useRef(false);
  const chatInputRef = useRef<HTMLTextAreaElement>(null);
  const [interviewModels, setInterviewModels] = useState(models);
  const [rows, setRows] = useState<Row[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  const [session, setSession] = useState<Session>();
  const [greeting, setGreeting] = useState('');
  const [exchange, setExchange] = useState('');
  const inBoss = !!session || !!questions.length || !!exchange;
  const bossVersion = useRef(0);
  const refreshBoss = useCallback(async () => {
    const version = ++bossVersion.current;
    try {
      const list = await boss.list();
      if (version === bossVersion.current) setRows(list);
    } catch {
      if (version === bossVersion.current) setError('Could not load recent Synod workflows. Reload to try again.');
    }
  }, [boss]);
  useEffect(() => {
    const generation = bossVersion;
    void refreshBoss();
    return () => {
      generation.current++;
    };
  }, [refreshBoss]);

  const [runs, setRuns] = useState<SynodRunSummary[]>([]);
  const [run, setRun] = useState<SynodWorkflowRun | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<InspectorTab>('summary');
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [autoMode, setAutoMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useConversationFeed(conversation, setChatState, setError);
  const [notice, setNotice] = useState('');
  const [dev, setDev] = useState(false);
  const [graph, setGraph] = useState(false);
  const [graphMounted, setGraphMounted] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [sidebar, setSidebar] = useState(() => {
    try {
      return localStorage.getItem(preview ? 'synod.demo.sidebar' : 'synod.sidebar') !== 'closed';
    } catch {
      return true;
    }
  });
  const [narrow, setNarrow] = useState(() => window.innerWidth < 960);
  const [goal, setGoal] = useState('');
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Partial<SynodWorkspaceDefaults>>({});
  const settings = { ...defaults, ...draft };
  const [folder, setFolder] = useState('');
  const [rollback, setRollback] = useState<SynodStepNode | null>(null);
  const folderDialog = useRef<HTMLDialogElement>(null);
  const undoDialog = useRef<HTMLDialogElement>(null);
  const help = useRef<HTMLDialogElement>(null);
  const mobileRail = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (active && defaultsReady && !loading) onWorkspaceReady();
  }, [active, defaultsReady, loading, onWorkspaceReady]);
  const followStream = useRef(true);
  const sheetOpener = useRef<HTMLElement | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const runIdRef = useRef<string | null>(null);
  const eventHistory = useRef(new Map<string, EngineEvent[]>());
  const [subscriptionFailed, setSubscriptionFailed] = useState(false);
  const [streams] = useState(() => new StreamLifecycle());
  const loadVersion = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const task = run?.steps.length ? run : null;
  const selected = task?.steps.find((step) => step.id === selectedId) ?? task?.steps[0] ?? null;
  const locked = busy || !!streamId || reconciling;
  const availability = getActionAvailability(task, selected, locked);
  const eligible = !task || !!(selected && canSteer(task, selected));
  const useFix = selected?.status.state === 'failed' && availability.canFixSelectedStep;
  const messageKey = JSON.stringify([task?.id, selected?.id]);
  const chatRepo = settings.defaultRepoPath;
  const repo = session?.brief.repo || task?.repo_path || settings.defaultRepoPath;
  const providerStatus = resolveConversationProvider({
    hasConversationApi: !!conversation,
    preview,
    configuredChatModel: chatModelConfig,
    bossTriageRoute: models.triage_grill,
    scan: chatDiscovery.scan,
  });
  const activeConversation = activeChatId ? (chatState.threads[activeChatId] ?? null) : null;
  const activeChatKey = activeChatId ?? '__new__';
  const activeChatStreaming = isConversationStreaming(chatState, activeChatId);
  const filteredConversations = chatState.summaries.filter((item) =>
    (item.title + ' ' + (item.workspace ?? '')).toLowerCase().includes(filter.toLowerCase()),
  );
  const filteredRuns = runs.filter((item) =>
    (item.goal + ' ' + item.repo_path).toLowerCase().includes(filter.toLowerCase()),
  );
  const visibleRepo = ide ? repo : chatRepo;
  useEffect(() => onRepoChange(visibleRepo), [visibleRepo, onRepoChange]);
  useEffect(() => {
    const query = matchMedia('(max-width: 959px)');
    const resize = () => setNarrow(query.matches);
    query.addEventListener('change', resize);
    return () => query.removeEventListener('change', resize);
  }, []);

  // Only measure on a pointer toggle. The flex layout settles once, then the
  // reading column glides from its last visible position, even on reversal.
  const railShift = useRef<{ element: HTMLElement; center: number }[]>([]);
  function toggleRail(open: boolean) {
    if (
      document.documentElement.dataset.input === 'pointer' &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      railShift.current = Array.from(
        document.querySelectorAll<HTMLElement>('.home-center, .boss-panel, .flow-column:not([hidden])'),
        (element) => {
          const rect = element.getBoundingClientRect();
          return { element, center: rect.left + rect.width / 2 };
        },
      );
    }
    setSidebar(open);
    try {
      localStorage.setItem(preview ? 'synod.demo.sidebar' : 'synod.sidebar', open ? 'open' : 'closed');
    } catch {
      // The current window still remembers its layout.
    }
  }
  useLayoutEffect(() => {
    const targets = railShift.current;
    railShift.current = [];
    if (!targets.length) return;
    const style = getComputedStyle(document.documentElement);
    // Production CSS may express the same duration as .22s instead of 220ms.
    const time = style.getPropertyValue('--synod-dur-panel').trim();
    const duration = parseFloat(time) * (time.endsWith('ms') ? 1 : 1000);
    const easing = style.getPropertyValue('--synod-ease').trim();
    const animations = targets.map(({ element, center }) => {
      const rect = element.getBoundingClientRect();
      const dx = center - (rect.left + rect.width / 2);
      return element.animate([{ transform: 'translateX(' + dx + 'px)' }, { transform: 'none' }], {
        duration,
        easing,
      });
    });
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    const cancel = () => {
      animations.forEach((animation) => animation.cancel());
      window.removeEventListener('keydown', cancel, true);
      reduce.removeEventListener('change', cancel);
    };
    window.addEventListener('keydown', cancel, true);
    reduce.addEventListener('change', cancel);
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(cancel);
    return cancel;
  }, [sidebar, narrow]);

  function showGraph(value: boolean) {
    if (value === graph) return;
    changeView(() => {
      if (value) setGraphMounted(true);
      setGraph(value);
      setSheet(false);
    }, !value);
  }
  function newTask() {
    ++chatLoadVersion.current;
    setActiveChatId(null);
    setFilter('');
    mobileRail.current?.close();
    view.change('chat');
    requestAnimationFrame(() => chatInputRef.current?.focus());
  }
  function clearTask() {
    setExchange('');
    ++loadVersion.current;
    workflowOrigin.current = null;
    runIdRef.current = null;
    setShowWorkflowLauncher(false);
    setSession(undefined);
    setQuestions([]);
    setGreeting('');
    setGoal('');
    setRun(null);
    setSelectedId(null);
    setError('');
    setNotice('');
    setReconciling(false);
    setEvents([]);
    setSheet(false);
    setGraph(false);
    setGraphMounted(false);
    setAutoMode(false);
    mobileRail.current?.close();
  }
  function openWorkflowLauncher(seedGoal?: string) {
    if (locked || loading) return;
    mobileRail.current?.close();
    view.change('ide');
    changeView(() => {
      clearTask();
      workflowOrigin.current = activeChatId;
      setShowWorkflowLauncher(true);
      if (seedGoal) setGoal(seedGoal);
      requestAnimationFrame(() => input.current?.focus());
    });
  }
  async function selectConversation(id: string) {
    if (!conversation) return;
    const version = ++chatLoadVersion.current;
    mobileRail.current?.close();
    view.change('chat');
    setActiveChatId(id);
    requestAnimationFrame(() => chatInputRef.current?.focus());
    if (chatState.threads[id]) return;
    try {
      const loaded = await conversation.get(id);
      if (version !== chatLoadVersion.current) return;
      setChatState((prev) => upsertConversationRecord(prev, loaded));
    } catch (err) {
      if (version === chatLoadVersion.current) {
        setError(`Could not open conversation. ${String(err)}`);
      }
    }
  }
  async function executeChatSend(
    targetId: string | null,
    content: string,
    options?: { requestId?: string; model?: string },
  ) {
    const trimmed = content.trim();
    const modelToUse = options?.model ?? providerStatus.model;
    if (!conversation || !trimmed || !modelToUse) return;
    if (!options?.model && !providerStatus.available) return;
    if (targetId && chatState.deletingIds[targetId]) return;

    const originalDraft = chatDrafts[targetId ?? '__new__'];
    const requestId = options?.requestId ?? crypto.randomUUID();
    let convId = targetId;
    setError('');

    if (!convId) {
      if (creatingChatRef.current) return;
      creatingChatRef.current = true;
      setCreatingChat(true);
      const createViewToken = chatLoadVersion.current;
      try {
        const created = await conversation.create(chatRepo || undefined);
        convId = created.id;
        setChatState((prev) => upsertConversationRecord(prev, created));
        if (chatLoadVersion.current === createViewToken) {
          setActiveChatId(convId);
        }
      } catch (err) {
        setError(`Could not start conversation. ${String(err)}`);
        return;
      } finally {
        creatingChatRef.current = false;
        setCreatingChat(false);
      }
    }

    if (!options?.requestId) {
      const key = targetId ?? '__new__';
      setChatDrafts(prev => prev[key] === originalDraft ? { ...prev, [key]: '' } : prev);
    }

    setChatState((prev) =>
      clearConversationError(
        setPendingSubmission(prev, convId!, {
          requestId,
          conversationId: convId!,
          content: trimmed,
          model: modelToUse,
          status: 'sending',
        }),
        convId!,
      ),
    );

    try {
      const updated = await conversation.send({
        conversationId: convId!,
        content: trimmed,
        model: modelToUse,
        requestId,
      });
      setChatState((prev) => settleConversationSendSuccess(prev, convId!, requestId, updated));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setChatState((prev) =>
        setPendingSubmission(prev, convId!, {
          requestId,
          conversationId: convId!,
          content: trimmed,
          model: modelToUse,
          status: 'failed',
          error: message,
        }),
      );
    }
  }
  async function renameConversation(id: string, title: string) {
    if (!conversation || chatState.deletingIds[id]) return;
    try {
      await conversation.rename(id, title);
      setChatState((prev) => renameConversationInState(prev, id, title));
    } catch (error) {
      setError('Could not rename the conversation. ' + String(error));
    }
  }
  async function confirmDeletion(id: string) {
    setDeleteTarget(id);
    deleteDialog.current?.showModal();
  }
  async function deleteConversation(id: string) {
    if (!conversation || chatState.deletingIds[id]) return;
    setError('');
    setChatState((prev) => setConversationDeleting(prev, id, true));
    try {
      await conversation.remove(id);
      setChatState((prev) => removeConversationFromState(prev, id));
      setChatDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== id)));
      setLinks(previous => Object.fromEntries(Object.entries(previous).filter(([, chat]) => chat !== id)));
      setActiveChatId((curr) => (curr === id ? null : curr));
      setSidebarRenameId((curr) => (curr === id ? null : curr));
      requestAnimationFrame(() => chatInputRef.current?.focus());
    } catch (err) {
      setChatState((prev) => setConversationDeleting(prev, id, false));
      setError(`Could not delete conversation. ${String(err)}`);
    }
  }
  function readStep(node: SynodStepNode) {
    requestAnimationFrame(() => {
      feed.current
        ?.querySelector('[data-step="' + CSS.escape(node.id) + '"]')
        ?.scrollIntoView({ block: 'nearest' });
    });
  }
  function chooseTarget(id: string) {
    followStream.current = false;
    setSelectedId(id);
  }
  function compose(node: SynodStepNode) {
    showGraph(false);
    chooseTarget(node.id);
    readStep(node);
    requestAnimationFrame(() => input.current?.focus());
  }
  function inspect(node: SynodStepNode, nextTab: InspectorTab) {
    if (!sheet)
      sheetOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    chooseTarget(node.id);
    setTab(nextTab);
    setSheet(true);
  }
  function closeSheet() {
    setSheet(false);
    requestAnimationFrame(() => {
      const opener = sheetOpener.current;
      if (opener?.getClientRects().length) opener.focus({ preventScroll: true });
      else (input.current ?? document.querySelector<HTMLElement>('.dag-node[aria-pressed=true]'))?.focus();
    });
  }
  function chooseFolder(forWorkflow = true) {
    const fixed = forWorkflow && !!(task || session);
    if (!fixed && pickFolder) {
      void pickFolder()
        .then((path) => {
          if (path) setDraft((previous) => ({ ...previous, defaultRepoPath: path }));
        })
        .catch((err) => setError(String(err)));
    } else {
      setLockedFolder(fixed);
      setFolder(forWorkflow ? repo : chatRepo);
      folderDialog.current?.showModal();
    }
  }
  function undo(node: SynodStepNode) {
    setRollback(node);
    undoDialog.current?.showModal();
  }
  const listVersion = useRef(0);
  const refreshRuns = useCallback(async () => {
    const version = ++listVersion.current;
    const list = await api.listRuns(50);
    if (version === listVersion.current) setRuns(list);
  }, [api]);
  const selectRun = useCallback(
    async (id: string) => {
      const version = ++loadVersion.current;
      setBusy(true);
      setError('');
      try {
        const next = await api.getStatus(id);
        if (version !== loadVersion.current) return;
        const t = changeView(() => {
          if (version !== loadVersion.current) return;
          setExchange('');
          setSession(undefined);
          setQuestions([]);
          setGreeting('');
          runIdRef.current = next.id;
          setRun(next);
          setAutoMode(false);
          setReconciling(false);
          setSheet(false);
          setGraphMounted(false);
          setGraph(false);
          setNotice('');
          setSelectedId(currentStep(next)?.id ?? null);
          const history = eventHistory.current.get(next.id) ?? initialEvents?.(next.id) ?? [];
          eventHistory.current.set(next.id, history);
          setEvents(history);
          setTab('summary');
        });
        await t?.updateCallbackDone;
      } catch (err) {
        if (version === loadVersion.current) setError(`Could not load run. ${String(err)}`);
      } finally {
        if (version === loadVersion.current) setBusy(false);
      }
    },
    [api, initialEvents],
  );

  useEffect(() => {
    let cancelled = false;
    const selectionVersion = loadVersion;
    const version = ++listVersion.current;
    api
      .listRuns(50)
      .then((list) => {
        if (cancelled || version !== listVersion.current) return;
        setRuns(list);
      })
      .catch(() => {
        if (!cancelled && version === listVersion.current)
          setError('Could not load workflow history. Check the local engine and reload.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      selectionVersion.current++;
    };
  }, [api]);
  const finishStream = useCallback(
    (end: Parameters<Parameters<ISynodAPI['onStreamEnd']>[0]>[0]) => {
      setStreamId(null);
      setNotice('');
      if (end.error) {
        if (end.error === 'Cancelled by user') setNotice('Execution cancelled.');
        else setError(end.error);
      }
      const id = runIdRef.current;
      const version = ++loadVersion.current;
      if (id) {
        setReconciling(true);
        void api
          .getStatus(id)
          .then((next) => {
            if (version !== loadVersion.current || id !== runIdRef.current) return;
            setRun(next);
            const node = currentStep(next);
            if (followStream.current && document.activeElement !== input.current) {
              setSelectedId(node?.id ?? null);
              if (node) readStep(node);
            }
            setReconciling(false);
          })
          .catch((err) => {
            if (version === loadVersion.current)
              setError(`Refresh failed. Reselect the run before continuing. ${String(err)}`);
          });
      }
      void refreshRuns().catch((err) => setError(String(err)));
    },
    [api, refreshRuns],
  );

  useEffect(() => {
    let frame = 0;
    let batch: EngineEvent[] = [];
    function flush() {
      cancelAnimationFrame(frame);
      frame = 0;
      const events = batch.filter((e) => e.run_id === runIdRef.current);
      batch = [];
      if (!events.length) return;
      setEvents((previous) => {
        const next = [...previous, ...events].slice(-1000);
        eventHistory.current.set(events[0].run_id, next);
        return next;
      });
      setRun((previous) => events.reduce(applyEngineEventToRun, previous));
    }

    try {
      const unsubscribe = subscribeWorkflow(
        api,
        ({ event, streamId: incoming }) =>
          streams.receive(incoming, () => {
            batch.push(event);
            if (!frame) frame = requestAnimationFrame(flush);
          }),
        (end) =>
          streams.end(end, (result) => {
            flush();
            finishStream(result);
          }),
      );
      return () => {
        cancelAnimationFrame(frame);
        unsubscribe();
      };
    } catch {
      cancelAnimationFrame(frame);
      setSubscriptionFailed(true);
    }
  }, [api, streams, finishStream]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Keep creation, approval and follow-up execution in one operation. Always
  // address the run returned by the engine, even before React commits its state.
  async function execute(next: SynodWorkflowRun, node?: SynodStepNode) {
    const target = node ?? next.steps.find((step) => step.status.state === 'ready');
    if (!target) return;
    followStream.current = !sheet;
    setSelectedId(target.id);
    readStep(target);
    await streams.start(
      () =>
        api.startRun({
          runId: next.id,
          step: node?.id,
          ...(!node && dev && autoMode ? { auto: true, maxTurns: 6 } : {}),
        }),
      setStreamId,
      finishStream,
    );
  }

  async function perform(action: () => Promise<void>) {
    if (locked || loading) return;
    setBusy(true);
    setError('');
    setNotice('');
    ++loadVersion.current;
    try {
      await action();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
      void refreshRuns().catch((err) => setError('Could not refresh tasks. ' + String(err)));
    }
  }

  function submit() {
    if (task && selected) {
      const message = messages[messageKey]?.trim();
      if (!eligible || !message) return;
      void perform(async () => {
        const revise = useFix ? api.fixStep : api.steerStep;
        const next = await revise(selected.id, message, task.id);
        setRun(next);
        setMessages((previous) => ({ ...previous, [messageKey]: '' }));
        const revised = next.steps.find((node) => node.id === selected.id);
        if (revised?.status.state === 'ready') await execute(next, revised);
      });
      return;
    }
    if (!goal.trim() || !defaultsReady) return;
    askBoss();
  }
  function askBoss(reply?: string) {
    if (busy) return;
    const selection = reply ? interviewModels : models;
    setBusy(true);
    setError('');
    void boss
      .request({ action: 'ask', goal: goal.trim(), models: selection, reply })
      .then((result) => {
        if (result.greeting) {
          setGreeting(result.greeting);
          setGoal('');
          return;
        }
        return changeView(() => {
          setGreeting('');
          setExchange(result.prompt || '');
          setInterviewModels(selection);
          setQuestions(result.questions || []);
        })?.updateCallbackDone;
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }
  function openBoss(id: string) {
    if (locked || loading) return;
    mobileRail.current?.close();
    view.change('ide');
    if (session?.id === id) return;
    setBusy(true);
    void boss
      .request({ action: 'open', id })
      .then(
        (r) =>
          changeView(() => {
            clearTask();
            setShowWorkflowLauncher(false);
            setSession(r.session);
          })?.updateCallbackDone,
      )
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  }
  const bossRows = rows.filter((row) => row.goal.toLowerCase().includes(filter.toLowerCase()));
  const orbitSessionStage = sample
    ? session?.id === sample.sessionId
      ? session.stage
      : rows.find((r) => r.id === sample.sessionId)?.stage
    : undefined;
  const exploreOrbitSample = () => {
    if (!preview || !conversation || !sample) return;
    view.change('chat');
    if (chatState.threads[sample.conversationId]) {
      setActiveChatId(sample.conversationId);
      return;
    }
    writeReviewedMap(sample.sessionId, {});
    const sampleConv = sample.seedConversation(conversation, false);
    sample.startSession(boss);
    if (sampleConv) {
      setChatState((prev) => sample.replaceConversation(prev, sampleConv));
      setActiveChatId(sampleConv.id);
    }
    setOrbitRevised(false);
    void refreshBoss();
  };
  const reviseOrbitSample = () => {
    if (!preview || !conversation || !sample) return;
    const nextConv = sample.seedConversation(conversation, true);
    const nextSess = sample.reviseSession(boss);
    if (nextConv) {
      setChatState((prev) => sample.replaceConversation(prev, nextConv));
    }
    setOrbitRevised(true);
    if (nextSess && session?.id === sample.sessionId) {
      setSession(nextSess);
    }
    void refreshBoss();
  };
  const openOrbitReviewCentre = () => {
    if (!preview || !sample) return;
    sample.startSession(boss);
    openBoss(sample.sessionId);
  };
  const simulateOrbitRecovery = () => {
    if (!preview || !sample) return;
    const recoverySession = sample.simulateRecovery(boss);
    if (recoverySession) {
      setSession(recoverySession);
      void refreshBoss();
    }
  };
  const resetOrbitSample = () => {
    if (!preview || !conversation || !sample) return;
    writeReviewedMap(sample.sessionId, {});
    const freshConv = sample.seedConversation(conversation, false);
    const freshSess = sample.resetSession(boss);
    if (freshConv) {
      setChatState((prev) => sample.replaceConversation(prev, freshConv));
    }
    setOrbitRevised(false);
    if (freshSess && session?.id === sample.sessionId) {
      setSession(freshSess);
    }
    void refreshBoss();
  };
  const backToOrbitConversation = () => {
    if (!preview || !conversation || !sample) return;
    if (!chatState.threads[sample.conversationId]) {
      const restored = sample.seedConversation(conversation, orbitRevised);
      if (restored) setChatState(prev => sample.replaceConversation(prev, restored));
    }
    view.change('chat');
    setActiveChatId(sample.conversationId);
  };
  function approve(node: SynodStepNode) {
    if (!task || node.status.state !== 'needs_approval') return;
    void perform(async () => {
      const next = await api.approveStep(node.id, task.id);
      setRun(next);
      setSheet(false);
      const target = currentStep(next);
      setSelectedId(target?.id ?? null);
      if (next.steps.every((step) => step.status.state === 'approved')) setNotice('Task complete');
      else if (next.steps.some((step) => step.status.state === 'ready')) await execute(next);
      else if (target) readStep(target);
    });
  }
  function rerun(node: SynodStepNode) {
    if (!task) return;
    const actions = getActionAvailability(task, node, locked);
    if (!actions.canRunSelectedStep && !actions.canFixSelectedStep) return;
    void perform(async () => {
      const next = actions.canRunSelectedStep
        ? task
        : await api.fixStep(node.id, 'Re-run this step and verify the result.', task.id);
      setRun(next);
      await execute(next, node);
    });
  }
  async function stop() {
    if (!streamId || busy) return;
    setBusy(true);
    try {
      if (!(await api.cancelRun(streamId)) && streams.accepts(streamId))
        setError('Stop was not confirmed. Check task status before retrying.');
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  function search() {
    if (narrow) mobileRail.current?.showModal();
    else if (!sidebar) toggleRail(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  }
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!active || loading || subscriptionFailed || document.querySelector('dialog[open]')) return;
    const scope = shortcutScope(event.target);
    if (scope === 'terminal') return;
    if (event.defaultPrevented) return;
    if (ide && event.key === 'Escape' && sheet && !terminalOpen && scope === 'workspace') {
      event.preventDefault();
      closeSheet();
      return;
    }
    const command = workspaceShortcut(event, scope);
    if (!command || command === 'search') return;
    if ((!ide || (event.target instanceof Element && event.target.closest('.studio-chat'))) &&
        command !== 'new-run' && command !== 'help') return;
    event.preventDefault();
    const focused =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-step]')?.dataset.step : null;
    const target = task?.steps.find((step) => step.id === focused) ?? selected;
    switch (command) {
      case 'new-run':
        newTask();
        break;
      case 'help':
        help.current?.showModal();
        break;
      case 'batch':
        if (task && availability.canRunBatch) void perform(() => execute(task));
        break;
      case 'fix':
        if (target) compose(target);
        break;
      case 'approve':
        if (target) approve(target);
        break;
      case 'rerun':
        if (target) rerun(target);
        break;
      default:
        if (target) inspect(target, command);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (subscriptionFailed) {
    return (
      <main className="runtime-failure">
        <p role="alert">Could not connect to workflow events. Reload Synod to try again.</p>
        <button className="synod-button synod-primary" onClick={() => window.location.reload()}>Retry</button>
      </main>
    );
  }

  const rollbackCommand =
    task && rollback ? 'synod rollback --run-id=' + quote(task.id) + ' --step=' + quote(rollback.id) : '';
  const openTerminal = () => {
    mobileRail.current?.close();
    onTerminal();
  };
  const linked = rows.filter(row => activeChatId && links[row.id] === activeChatId);
  const reviewRows = rows.filter(row => ['REVIEW', 'RECOVERY', 'ACCEPT', 'VERIFY', 'DONE', 'BLOCKED'].includes(row.stage));
  const hasFiles = !!session && ['REVIEW', 'RECOVERY'].includes(session.stage) && !!Object.keys(session.proposal).length;
  function showWorkflows(onlyReviews = false) {
    mobileRail.current?.close();
    setReviewOnly(onlyReviews);
    workflowList.current?.showModal();
  }
  function showFiles() {
    mobileRail.current?.close();
    view.change('ide');
    requestAnimationFrame(() => {
      const root = document.querySelector('.studio-ide .rc-workspace');
      root?.querySelector<HTMLButtonElement>('[aria-label="Show file navigator"]')?.click();
      requestAnimationFrame(() => root?.querySelector<HTMLInputElement>('.rc-search-input')?.focus());
    });
  }
  function showRun(id: string) {
    if (locked || loading) return;
    mobileRail.current?.close();
    view.change('ide');
    if (id === task?.id) return;
    setShowWorkflowLauncher(false);
    void selectRun(id);
  }
  const rail = (
    <aside className="task-rail grain" aria-label="Tasks">
      <header className="rail-brand" hidden={!narrow}>
        <Wordmark />
        <ActionButton
          className="synod-icon-button"
          title="Hide sidebar"
          aria-label="Hide sidebar"
          onClick={() => {
            if (narrow) mobileRail.current?.close();
            else {
              toggleRail(false);
              requestAnimationFrame(() => document.querySelector<HTMLElement>('.open-sidebar')?.focus());
            }
          }}
        >
          <PanelLeft size={18} />
        </ActionButton>
      </header>
      <ActionButton className="rail-item new-task" onClick={newTask}>
        <SquarePen size={17} />
        New chat<kbd>{modifierKey} N</kbd>
      </ActionButton>
      <label className="rail-item search-tasks">
        <Search size={17} />
        <InputField
          ref={searchRef}
          onKeyDown={(event) => {
            if (
              event.key !== 'ArrowDown' ||
              event.nativeEvent.isComposing ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey
            )
              return;
            const first = event.currentTarget
              .closest('.task-rail')
              ?.querySelector<HTMLButtonElement>('.run-row:enabled');
            if (first) {
              event.preventDefault();
              first.focus();
            }
          }}
          type="search"
          value={filter}
          placeholder="Search history"
          aria-label="Search chats and tasks"
          onChange={(e) => setFilter(e.target.value)}
        />

      </label>
      <ActionButton className="rail-item" onClick={() => showWorkflows()}><Workflow size={17}/>Workflows</ActionButton>
      <ActionButton className="rail-item" aria-current={ide && hasFiles || undefined}
        onClick={() => showWorkflows(true)}><ListChecks size={17}/>Review Centre</ActionButton>
      {hasFiles && <ActionButton className="rail-item" onClick={showFiles}><Files size={17}/>Files</ActionButton>}
      <nav aria-label="Conversations and tasks">
        {(() => {
          const failedConversations = filteredConversations.filter((conv) =>
            isConversationFailed(chatState, conv.id),
          );
          const attentionBoss = bossRows.filter(
            (row) =>
              row.stage === 'WAIT_APPROVAL' ||
              row.stage === 'REVIEW' ||
              row.stage === 'RECOVERY' ||
              row.stage === 'BLOCKED',
          );
          const attentionRuns = filteredRuns.filter((item) => {
            const st = item.active_status?.split(': ').at(-1);
            return st === 'failed' || st === 'blocked' || st === 'needs_approval';
          });
          const attentionBossIds = new Set(attentionBoss.map((row) => row.id));
          const attentionRunIds = new Set(attentionRuns.map((item) => item.id));
          const remainingBossRows = bossRows.filter((row) => !attentionBossIds.has(row.id));
          const remainingRuns = filteredRuns.filter((item) => !attentionRunIds.has(item.id));
          return (
            <>
              {(failedConversations.length > 0 ||
                attentionBoss.length > 0 ||
                attentionRuns.length > 0) && (
                <div className="rail-attention-group">
                  <div className="rail-section-head">
                    <h2>Needs attention</h2>
                  </div>
                  {failedConversations.map((conv) => {
                    const selectedConv =
                      !ide && activeChatId === conv.id;
                    return (
                      <ActionButton
                        key={`att-chat-${conv.id}`}
                        type="button"
                        className="run-row"
                        onKeyDown={moveTaskFocus}
                        aria-current={selectedConv || undefined}
                        disabled={!!chatState.deletingIds[conv.id]}
                        onClick={() => void selectConversation(conv.id)}
                        title={`${conv.title} — Failed`}
                      >
                        <i data-state="failed" aria-hidden="true" />
                        <span className="truncated">{conv.title}</span>
                        <small>Failed</small>
                      </ActionButton>
                    );
                  })}
                  {attentionBoss.map((row) => (
                    <ActionButton
                      key={`att-boss-${row.id}`}
                      type="button"
                      className="run-row"
                      onKeyDown={moveTaskFocus}
                      aria-current={ide && row.id === session?.id || undefined}
                      disabled={busy || loading || !!streamId}
                      onClick={() => openBoss(row.id)}
                      title={`${row.goal} — ${row.stage}`}
                    >
                      <i
                        data-state={
                          row.stage === 'BLOCKED' || row.stage === 'RECOVERY'
                            ? 'failed'
                            : 'needs_approval'
                        }
                        aria-hidden="true"
                      />
                      <span className="truncated">{row.goal}</span>
                      <small>
                        {row.stage === 'WAIT_APPROVAL'
                          ? 'Approve'
                          : row.stage === 'REVIEW'
                            ? 'Review'
                            : row.stage === 'RECOVERY'
                              ? 'Recover'
                              : 'Blocked'}
                      </small>
                    </ActionButton>
                  ))}
                  {attentionRuns.map((item) => {
                    const st = item.active_status?.split(': ').at(-1);
                    return (
                      <ActionButton
                        key={`att-run-${item.id}`}
                        type="button"
                        className="run-row"
                        onKeyDown={moveTaskFocus}
                        aria-current={ide && item.id === task?.id || undefined}
                        disabled={busy || !!streamId}
                        onClick={() => showRun(item.id)}
                        title={item.goal}
                      >
                        <i data-state={st} aria-hidden="true" />
                        <span className="truncated">{item.goal}</span>
                        <small>{st === 'needs_approval' ? 'Review' : 'Failed'}</small>
                      </ActionButton>
                    );
                  })}
                </div>
              )}

              <div className="rail-section-head">
                <h2>Conversations</h2>
              </div>
              {groupConversationsByRecency(filteredConversations).map((group) => (
                <div className="rail-recency-group" key={group.label}>
                  <div className="rail-recency-label">{group.label}</div>
                  {group.items.map((conv) => {
                    const streamingConv = isConversationStreaming(chatState, conv.id);
                    const failedConv = isConversationFailed(chatState, conv.id);
                    const deletingConv = !!chatState.deletingIds[conv.id];
                    const selectedConv =
                      !ide && activeChatId === conv.id;
                    const isRowRenaming = sidebarRenameId === conv.id;
                    const formattedTime = new Date(conv.updatedAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    });

                    if (isRowRenaming) {
                      return (
                        <form
                          className="chat-nav-rename"
                          key={conv.id}
                          onSubmit={(e) => {
                            e.preventDefault();
                            const next = sidebarRenameDraft.trim();
                            if (!next) return;
                            void renameConversation(conv.id, next).finally(() =>
                              setSidebarRenameId(null),
                            );
                          }}
                        >
                          <InputField
                            aria-label={`New title for ${conv.title}`}
                            value={sidebarRenameDraft}
                            autoFocus
                            onChange={(e) => setSidebarRenameDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                setSidebarRenameId(null);
                              }
                            }}
                          />
                          <ActionButton
                            type="submit"
                            className="synod-icon-button"
                            aria-label="Save conversation title"
                          >
                            <Check size={14} />
                          </ActionButton>
                          <ActionButton
                            type="button"
                            className="synod-icon-button"
                            aria-label="Cancel rename"
                            onClick={() => setSidebarRenameId(null)}
                          >
                            <X size={14} />
                          </ActionButton>
                        </form>
                      );
                    }

                    return (
                      <div className="chat-nav-row" key={conv.id} data-deleting={deletingConv}>
                        <ActionButton
                          type="button"
                          className="run-row"
                          onKeyDown={moveTaskFocus}
                          aria-current={selectedConv || undefined}
                          disabled={deletingConv}
                          onClick={() => void selectConversation(conv.id)}
                          title={
                            conv.title +
                            ' · ' +
                            formattedTime +
                            (conv.workspace ? ' · ' + conv.workspace : '')
                          }
                        >
                          {(streamingConv || failedConv) && (
                            <i
                              data-state={streamingConv ? 'streaming' : 'failed'}
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncated">{conv.title}</span>
                        </ActionButton>
                        <div className="chat-nav-hover-tools">
                          <time className="chat-nav-time" dateTime={conv.updatedAt}>
                            {formattedTime}
                          </time>
                          <ActionButton
                            type="button"
                            className="synod-icon-button chat-nav-action"
                            aria-label={`Rename ${conv.title}`}
                            title="Rename conversation"
                            disabled={deletingConv}
                            onClick={() => {
                              setSidebarRenameId(conv.id);
                              setSidebarRenameDraft(conv.title);
                            }}
                          >
                            <Pencil size={13} />
                          </ActionButton>
                          <ActionButton
                            type="button"
                            className="synod-icon-button chat-nav-action"
                            aria-label={`Delete ${conv.title}`}
                            title="Delete conversation"
                            disabled={deletingConv}
                            onClick={() => void confirmDeletion(conv.id)}
                          >
                            <Trash2 size={13} />
                          </ActionButton>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
              {!filteredConversations.length && (
                <p>{filter ? 'No matching conversations.' : 'Start a conversation with Synod.'}</p>
              )}

              <div className="rail-section-head">
                <h2>Workflows</h2>
                <ActionButton
                  type="button"
                  className="rail-section-btn"
                  disabled={busy || loading || !!streamId}
                  onClick={() => openWorkflowLauncher()}
                  title="Start a staged file-editing workflow"
                >
                  <GitBranch size={12} />
                  New
                </ActionButton>
              </div>
              {remainingBossRows.map((row) => (
                <ActionButton
                  type="button"
                  className="run-row"
                  onKeyDown={moveTaskFocus}
                  key={row.id}
                  aria-current={ide && row.id === session?.id || undefined}
                  disabled={busy || loading || !!streamId}
                  onClick={() => openBoss(row.id)}
                  title={row.goal + ' · ' + row.stage}
                >
                  <i aria-hidden="true" />
                  <span className="truncated">{row.goal}</span>
                  <small>{row.stage === 'WAIT_APPROVAL' ? 'Approve' : row.stage.toLowerCase()}</small>
                </ActionButton>
              ))}
              <RunList
                runs={remainingRuns}
                currentId={ide ? task?.id : undefined}
                approvedCount={task?.steps.filter((s) => s.status.state === 'approved').length ?? 0}
                disabled={busy || !!streamId}
                onSelect={showRun}
              />
              {!filteredRuns.length && !bossRows.length ? (
                <p>
                  {loading
                    ? 'Loading workflows…'
                    : filter
                      ? 'No matching workflows.'
                      : 'No file workflows yet.'}
                </p>
              ) : !remainingRuns.length && !remainingBossRows.length ? (
                <p>All workflows appear in Needs attention above.</p>
              ) : null}
            </>
          );
        })()}
      </nav>
      <footer>
        {terminal && (
          <ActionButton className="rail-item" onClick={openTerminal}>
            <TerminalSquare size={17} />
            Terminal<kbd>{modifierKey} `</kbd>
          </ActionButton>
        )}
        <div className="rail-bottom">
          <ActionButton
            className="rail-item"
            disabled={!settingsReady}
            onClick={() => {
              mobileRail.current?.close();
              onSettings();
            }}
          >
            <Settings size={17} />
            Settings
          </ActionButton>
          <ActionButton
            className="synod-icon-button"
            title="Keyboard shortcuts"
            aria-label="Keyboard shortcuts"
            onClick={() => help.current?.showModal()}
          >
            <CircleHelp size={17} />
          </ActionButton>
        </div>
      </footer>
    </aside>
  );
  const actions = (
    <div className="task-tools">
      {dev && (
        <ActionButton
          type="button"
          className="text-action auto-control"
          aria-pressed={autoMode}
          disabled={locked}
          title="Approve automatically for up to six batches"
          onClick={() => setAutoMode(!autoMode)}
        >
          <i />
          Auto
        </ActionButton>
      )}
      {task && !streamId && availability.canRunBatch && (
        <ActionButton
          type="button"
          className="text-action"
          disabled={locked}
          onClick={() => void perform(() => execute(task))}
        >
          <Play size={14} />
          {dev ? 'Run batch' : 'Continue'}
        </ActionButton>
      )}
      {streamId && <span role="status">Working…</span>}
      {dev && task && <span className="concurrency">{task.max_concurrency} parallel</span>}
    </div>
  );
  const composer = (
    <TaskComposer
      input={input}
      models={<ModelButton disabled={busy} models={models} change={onModels} />}
      settings={settings}
      onFolder={chooseFolder}
      busy={busy || loading || reconciling || !defaultsReady}
      streaming={!!streamId}
      onStop={() => void stop()}
      run={task}
      step={selected}
      eligible={eligible}
      fix={useFix}
      onNew={() => openWorkflowLauncher()}
      actions={actions}
      value={task ? (messages[messageKey] ?? '') : goal}
      onValue={(value) => {
        if (task) {
          followStream.current = false;
          setMessages((previous) => ({ ...previous, [messageKey]: value }));
        } else setGoal(value);
      }}
      onSubmit={submit}
      onStep={(id) => {
        const node = task?.steps.find((item) => item.id === id);
        if (node) compose(node);
      }}
    />
  );
  const disableWorkflows = locked || loading;
  return (
    <>
      <WorkspaceShell view={view} active={active} compact={narrow || !sidebar}
        toggleRail={() => narrow ? mobileRail.current?.showModal() : toggleRail(!sidebar)}
        navigation={<>
      {narrow ? (
        <dialog className="rail-overlay" closedby="any" aria-label="Task sidebar" ref={mobileRail}>
          {rail}
        </dialog>
      ) : (
        <div className="rail-slot" data-open={sidebar} inert={!sidebar}>
          {rail}
        </div>
      )}
        </>}
        newChat={newTask} search={search} settings={onSettings} settingsDisabled={!settingsReady}
        repo={visibleRepo} chooseFolder={() => chooseFolder(ide)}
        workflows={() => showWorkflows()} review={() => showWorkflows(true)} files={hasFiles ? showFiles : undefined}
        status={<>
          {preview ? 'Demo · Simulated' : 'Desktop'}
          {!ide && (busy || streamId) && <ActionButton className="text-action" onClick={() => view.change('ide')}>
            Workflow running
          </ActionButton>}
        </>}
        streaming={activeChatStreaming}
        stop={() => { if (activeChatId) void conversation?.stop(activeChatId).catch(err => setError(String(err))); }}
        controls={windowControls} tools={<>
          {terminal && (
            <ActionButton
              className="synod-icon-button top-terminal"
              aria-label="Toggle terminal"
              aria-expanded={terminalOpen}
              title={'Terminal (' + modifierKey + ' + `)'}
              onClick={openTerminal}
            >
              <TerminalSquare size={18} />
            </ActionButton>
          )}
        </>}
        commands={[
          { label: 'Start workflow', run: () => openWorkflowLauncher(), disabled: disableWorkflows },
          { label: 'Workflows', run: () => showWorkflows() },
          { label: 'Choose workspace', run: () => chooseFolder(ide) },
          { label: 'Keyboard shortcuts', run: () => help.current?.showModal() },
          ...chatState.summaries.map(c => ({ label: c.title, detail: 'Chat', run: () => void selectConversation(c.id) })),
          ...rows.map(r => ({ label: r.goal, detail: r.stage, run: () => openBoss(r.id), disabled: disableWorkflows })),
          ...runs.map(r => ({ label: r.goal, detail: 'Run', run: () => showRun(r.id), disabled: disableWorkflows })),
        ]}
        notice={<>
        {error && (
          <div className="synod-error-banner" role="alert">
            <span>{error}</span>
            <ActionButton
              className="synod-icon-button"
              aria-label="Dismiss error"
              onClick={() => setError('')}
            >
              <X size={16} />
            </ActionButton>
          </div>
        )}
        </>}
        chat={
          <ChatWorkspace
            conversation={activeConversation}
            draft={chatDrafts[activeChatKey] ?? ''}
            onDraftChange={(value) =>
              setChatDrafts((prev) => ({ ...prev, [activeChatKey]: value }))
            }
            inputRef={chatInputRef}
            preview={preview}
            repoPath={chatRepo}
            onChooseFolder={() => chooseFolder(false)}
            workflowDisabled={locked || loading}
            results={linked.map(row => ({ id: row.id, title: row.goal, stage: row.stage, open: () => openBoss(row.id) }))}
            providerStatus={providerStatus}
            onSaveChatModel={async (model) => {
              if (onSaveChatModel) {
                await onSaveChatModel(model);
              }
            }}
            onOpenSettings={onSettings}
            onStartWorkflow={(seed) => openWorkflowLauncher(seed)}
            isStreaming={activeChatStreaming}
            isCreating={creatingChat}
            isDeleting={!!(activeChatId && chatState.deletingIds[activeChatId])}
            pendingSubmission={
              activeChatId ? chatState.pendingByConversation[activeChatId] : undefined
            }
            conversationError={
              activeChatId ? chatState.errorsByConversation[activeChatId] : undefined
            }
            onSend={(text) => void executeChatSend(activeChatId, text)}
            onRetry={() => {
              if (!activeChatId) return;
              const pending = chatState.pendingByConversation[activeChatId];
              if (pending?.status === 'failed' && pending.failureKind !== 'provider') {
                void executeChatSend(activeChatId, pending.content, {
                  requestId: pending.requestId,
                  model: pending.model,
                });
              }
            }}
            onRetryNewRequest={() => {
              if (!activeChatId) return;
              const pending = chatState.pendingByConversation[activeChatId];
              if (pending?.status === 'failed') {
                void executeChatSend(activeChatId, pending.content, {
                  requestId: crypto.randomUUID(),
                  model: pending.model,
                });
              }
            }}
            onRegenerate={(prompt) => {
              if (!activeChatId) return;
              void executeChatSend(activeChatId, prompt, { requestId: crypto.randomUUID() });
            }}
            onStop={() => {
              if (activeChatId) {
                void conversation?.stop(activeChatId).catch((err) => setError(String(err)));
              }
            }}
            onRename={renameConversation}
            onDelete={confirmDeletion}
            onDismissError={() => {
              if (activeChatId) {
                setChatState((prev) =>
                  setPendingSubmission(clearConversationError(prev, activeChatId), activeChatId, null),
                );
              }
            }}
            onExploreSample={preview && sample ? exploreOrbitSample : undefined}
            orbitSampleState={
              preview && sample
                ? {
                    conversationId: sample.conversationId,
                    revisionPrompt: sample.revisionPrompt,
                    planSteps: sample.planSteps,
                    agentActivity: sample.activity(orbitRevised),
                    revised: orbitRevised,
                    sessionStage: orbitSessionStage,
                    onOpenReview: openOrbitReviewCentre,
                    onRevise: reviseOrbitSample,
                    onReset: resetOrbitSample,
                  }
                : undefined
            }
          />
        }>
        {task && <div className="studio-taskbar">
          <span className="truncated" title={task.goal}>{task.goal}</span>
                <div role="group" className="segmented" aria-label="Task view">
                  <ActionButton aria-pressed={!graph} onClick={() => showGraph(false)}>
                    <ListTree size={15} />
                    Flow
                  </ActionButton>
                  <ActionButton aria-pressed={graph} onClick={() => showGraph(true)}>
                    <GitFork size={15} />
                    Graph
                  </ActionButton>
                </div>
                <div role="group" className="segmented" aria-label="Detail level">
                  <ActionButton
                    aria-pressed={!dev}
                    onClick={() => {
                      setDev(false);
                      setAutoMode(false);
                    }}
                  >
                    Simple
                  </ActionButton>
                  <ActionButton aria-pressed={dev} onClick={() => setDev(true)}>
                    Dev
                  </ActionButton>
                </div>
        </div>}
        {exchange ? (
          <InterviewExchange
            name={bossName(interviewModels)}
            prompt={exchange}
            send={askBoss}
            busy={busy}
            back={() =>
              changeView(() => {
                setExchange('');
                setError('');
              }, true)
            }
          />
        ) : inBoss ? (
          <BossPanel
            key={session?.id || 'brief'}
            api={boss}
            preview={preview}
            questions={questions}
            goal={goal.trim()}
            repo={repo}
            models={interviewModels}
            session={session}
            choose={() => chooseFolder()}
            update={(s) => {
              const origin = workflowOrigin.current;
              if (!session && origin) {
                setLinks(previous => ({ ...previous, [s.id]: origin }));
                workflowOrigin.current = null;
              }
              setSession(s);
              void refreshBoss();
            }}
            busy={busy}
            setBusy={setBusy}
            back={() => {
              if (session) view.change('chat');
              else changeView(() => setQuestions([]), true);
            }}
            sampleSessionId={sample?.sessionId}
            onOrbitRevise={preview && sample ? reviseOrbitSample : undefined}
            onOrbitSimulateRecovery={preview && sample ? simulateOrbitRecovery : undefined}
            onOrbitReset={preview && sample ? resetOrbitSample : undefined}
            onOrbitBackToChat={preview && sample ? backToOrbitConversation : undefined}
          />
        ) : !task && showWorkflowLauncher ? (
          <div className="home grain">
            <section className="home-center">
              <ActionButton
                type="button"
                className="synod-button workflow-back-btn"
                onClick={() => view.change('chat')}
              >
                <ArrowLeft size={15} />
                Back to chat
              </ActionButton>
              <SynodMark />
              <h1>{greeting || 'Start a staged workflow'}</h1>
              {run && <p className="flow-note">This task has no steps. Start a new one below.</p>}
              {composer}
              {busy ? (
                <ActionButton className="synod-button dialog-done" onClick={() => void boss.stop()}>
                  Stop interview
                </ActionButton>
              ) : (
                <div className="starters">
                  {starters.map(({ Icon, label, text }) => (
                    <ActionButton
                      key={label}
                      disabled={busy}
                      onClick={() => {
                        setGoal(goal ? goal + '\n' + text : text);
                        input.current?.focus();
                      }}
                    >
                      <Icon size={16} />
                      {label}
                    </ActionButton>
                  ))}
                </div>
              )}
            </section>
            <span className="preview-note">
              {preview
                ? 'Browser preview · Staged workflows are simulated'
                : 'Synod asks before planning or editing files.'}
            </span>
          </div>
        ) : !task ? (
          <section className="studio-start">
            <CodeXml size={28}/>
            <h1>Review workspace</h1>
            <p>Choose a workflow to inspect proposed files, verification and recovery.</p>
            <div>
              <ActionButton className="synod-button synod-primary" onClick={() => showWorkflows()}>Open workflow</ActionButton>
              <ActionButton className="synod-button" disabled={locked || loading} onClick={() => openWorkflowLauncher()}>Start workflow</ActionButton>
            </div>
            {preview && <ActionButton className="text-action" disabled={locked || loading} onClick={() => {
              exploreOrbitSample();
              openOrbitReviewCentre();
            }}>Explore Orbit review · Simulated</ActionButton>}
          </section>
        ) : (
          <div className="workspace-body" data-sheet={sheet}>
            <div className="reader" inert={narrow && sheet}>
              <div className="flow-column" hidden={graph}>
                <div className="scroll-feed" key={task.id} ref={feed}>
                  <ReadingPanel
                    visible={!graph}
                    run={task}
                    selected={selectedId}
                    events={events}
                    dev={dev}
                    locked={locked}
                    inspect={inspect}
                    approve={approve}
                    rerun={rerun}
                    undo={undo}
                    compose={compose}
                  />
                </div>
                <div className="reply">{composer}</div>
              </div>
              {graphMounted && (
                <section hidden={!graph} className="graph-zone" aria-label="Workflow graph">
                  <header>
                    {actions}
                    {streamId && (
                      <ActionButton className="synod-button" disabled={busy} onClick={() => void stop()}>
                        Stop
                      </ActionButton>
                    )}
                    {selected && (
                      <ActionButton className="text-action" onClick={() => inspect(selected, 'summary')}>
                        Details <ArrowUpRight size={14} />
                      </ActionButton>
                    )}
                  </header>
                  <GraphPanel
                    visible={graph}
                    key={task.id}
                    run={task}
                    dev={dev}
                    selectedId={selectedId}
                    onSelect={chooseTarget}
                    onInspect={(id) => {
                      const node = task.steps.find((item) => item.id === id);
                      if (node) inspect(node, node.last_diff ? 'diff' : 'summary');
                    }}
                    eventsCount={events.filter((event) => event.step_id === selectedId).length}
                    onEvents={() => {
                      if (selected) inspect(selected, 'stream');
                    }}
                  />
                </section>
              )}
            </div>
            <StepInspector
              key={task.id}
              open={sheet}
              dev={dev}
              step={selected}
              verification={verificationResult(task, selected)}
              events={events}
              tab={tab}
              onTabChange={setTab}
              busy={busy || reconciling}
              streaming={!!streamId}
              onStop={() => void stop()}
              onApprove={() => selected && approve(selected)}
              onRollback={() => selected && undo(selected)}
              onCompose={() => selected && compose(selected)}
              onClose={closeSheet}
            />
          </div>
        )}
        <span className="sr-only" role="status">
          {selected && taskStep(selected) + '. ' + statusText(selected)}
        </span>
        <div className="synod-announcement" role="status">
          {notice && (
            <div className="synod-toast">
              <Check size={16} />
              {notice}
            </div>
          )}
        </div>
      </WorkspaceShell>
      <dialog className="synod-dialog" closedby="any" ref={deleteDialog} aria-label="Delete conversation">
        <form method="dialog">
          <div className="dialog-heading"><h2>Delete conversation?</h2></div>
          <p>This removes the messages and stops any active reply. This cannot be undone.</p>
          <div className="boss-actions">
            <ActionButton className="synod-button" autoFocus>Cancel</ActionButton>
            <ActionButton className="synod-button delete-action" onClick={() => void deleteConversation(deleteTarget)}>Delete</ActionButton>
          </div>
        </form>
      </dialog>
      <dialog className="synod-dialog workflow-list" closedby="any" ref={workflowList} aria-label={reviewOnly ? 'Review Centre' : 'Workflows'}>
        <header className="dialog-heading">
          <h2>{reviewOnly ? 'Review Centre' : 'Workflows'}</h2>
          <ActionButton className="synod-icon-button" aria-label="Close list" onClick={() => workflowList.current?.close()}><X size={16}/></ActionButton>
        </header>
        {disableWorkflows && <p>{loading ? 'Loading workflows…' : 'Wait for the current operation to finish before opening another workflow.'}</p>}
        {(reviewOnly ? reviewRows : rows).map(row => (
          <ActionButton key={row.id} className="run-row" title={row.goal} disabled={disableWorkflows}
            onClick={() => { workflowList.current?.close(); openBoss(row.id); }}>
            <span className="truncated">{row.goal}</span><small>{row.stage.toLowerCase()}</small>
          </ActionButton>
        ))}
        {!reviewOnly && <RunList runs={runs} currentId={task?.id} approvedCount={task?.steps.filter(s => s.status.state === 'approved').length ?? 0}
          disabled={disableWorkflows} onSelect={id => { workflowList.current?.close(); showRun(id); }}/>}
        {reviewOnly && !reviewRows.length && <p>No reviews yet. Proposals appear here after the build stage.</p>}
        <ActionButton className="synod-button" disabled={disableWorkflows} onClick={() => {
          workflowList.current?.close(); openWorkflowLauncher();
        }}>Start workflow</ActionButton>
      </dialog>
      <dialog className="synod-dialog" closedby="any" ref={folderDialog} aria-label="Workspace folder">
        <div className="dialog-heading">
          <h2>Workspace folder</h2>
          <ActionButton
            className="synod-icon-button"
            aria-label="Close folder"
            onClick={() => folderDialog.current?.close()}
          >
            <X size={18} />
          </ActionButton>
        </div>
        <form
          method="dialog"
          onSubmit={() => {
            if (!lockedFolder) setDraft((previous) => ({ ...previous, defaultRepoPath: folder.trim() }));
          }}
        >
          <InputField
            aria-label="Folder path"
            placeholder="~/my-project"
            value={folder}
            readOnly={lockedFolder}
            onChange={(e) => setFolder(e.target.value)}
          />
          <ActionButton className="synod-button dialog-done">{lockedFolder ? 'Done' : 'Use folder'}</ActionButton>
        </form>
      </dialog>
      <dialog className="synod-dialog" closedby="any" ref={undoDialog} aria-label="Undo changes">
        <div className="dialog-heading">
          <h2>Undo changes</h2>
          <ActionButton
            className="synod-icon-button"
            aria-label="Close undo"
            onClick={() => undoDialog.current?.close()}
          >
            <X size={18} />
          </ActionButton>
        </div>
        {rollback && hasGitSnapshot(rollback.last_snapshot) ? (
          <>
            <p>
              Run this in the terminal to restore the files and index from before this step. Later edits may
              be lost. Nothing has been restored yet.
            </p>
            <code className="rollback-command">{rollbackCommand}</code>
            <ActionButton
              className="synod-button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(rollbackCommand)
                  .then(() => {
                    undoDialog.current?.close();
                    setNotice('Command copied');
                  })
                  .catch(() => {
                    undoDialog.current?.close();
                    setError('Copy failed. Select the command manually.');
                  })
              }
            >
              <Clipboard size={15} />
              Copy command
            </ActionButton>
          </>
        ) : (
          <p>
            {preview
              ? 'Preview tasks don’t modify your files. There’s nothing to undo.'
              : 'This step has no saved snapshot. No files have been changed by this action.'}
          </p>
        )}
      </dialog>
      <dialog className="synod-dialog" closedby="any" ref={help} aria-label="Keyboard shortcuts">
        <div className="dialog-heading">
          <h2>Keyboard shortcuts</h2>
          <ActionButton
            className="synod-icon-button"
            aria-label="Close keyboard shortcuts"
            onClick={() => help.current?.close()}
          >
            <X size={18} />
          </ActionButton>
        </div>
        {[
          ['New chat', modifierKey + ' N'],
          ['Command palette', modifierKey + ' K'],
          ['Switch Chat / IDE', 'Alt Shift M'],
          ...(terminal ? [['Terminal', modifierKey + ' `']] : []),
          ['Run ready steps', modifierKey + ' R'],
          ['Select graph step', 'Arrow keys'],
          ['Output / Changes / Stream', '1 / 2 / 3'],
          ['Approve and continue', 'A'],
          ['Give feedback', 'F'],
          ['Re-run step', 'R'],
        ].map(([label, key]) => (
          <div className="shortcut-row" key={label}>
            {label}
            <kbd>{key}</kbd>
          </div>
        ))}
      </dialog>
    </>
  );
}
