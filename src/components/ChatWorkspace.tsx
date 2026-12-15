import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Folder,
  GitBranch,
  Pencil,
  RotateCcw,
  Settings,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { Stage } from '../boss';
import { getProviderCapability } from '../conversation/capabilities';
import type { ChatMessage, Conversation } from '../conversation/types';
import type { ConversationProviderStatus, PendingSubmission } from '../utils/conversationState';
import { getLastUserPromptForRegeneration } from '../utils/conversationState';
import { folderName } from '../utils/flow';
import {
  ORBIT_SAMPLE_CONVERSATION_ID,
  ORBIT_SAMPLE_PLAN_STEPS,
  ORBIT_SAMPLE_REVISION_PROMPT,
  getOrbitAgentActivity,
} from '../utils/orbitDemoFixture';
import { ChatMarkdown } from './ChatMarkdown';
import { ActionButton, InputField, MultilineField } from './Controls';
import { SynodMark } from './SynodMark';
import './ChatWorkspace.css';

interface ChatWorkspaceProps {
  conversation: Conversation | null;
  draft: string;
  onDraftChange: (value: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  preview: boolean;
  repoPath: string;
  onChooseFolder: () => void;
  providerStatus: ConversationProviderStatus;
  onSaveChatModel: (model: string) => Promise<void>;
  onOpenSettings: () => void;
  onStartWorkflow: (seedGoal?: string) => void;
  isStreaming: boolean;
  isCreating?: boolean;
  isDeleting?: boolean;
  pendingSubmission?: PendingSubmission;
  conversationError?: string;
  onSend: (text: string) => void;
  onRetry: () => void;
  onRetryNewRequest?: () => void;
  onRegenerate: (prompt: string) => void;
  onStop: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDismissError: () => void;
  onExploreSample?: () => void;
  orbitSampleState?: {
    revised: boolean;
    sessionStage?: Stage;
    onOpenReview: () => void;
    onRevise: () => void;
    onReset: () => void;
  };
}

function formatMessageTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function ChatWorkspace({
  conversation,
  draft,
  onDraftChange,
  inputRef,
  preview,
  repoPath,
  onChooseFolder,
  providerStatus,
  onSaveChatModel,
  onOpenSettings,
  onStartWorkflow,
  isStreaming,
  isCreating = false,
  isDeleting = false,
  pendingSubmission,
  conversationError,
  onSend,
  onRetry,
  onRetryNewRequest,
  onRegenerate,
  onStop,
  onRename,
  onDelete,
  onDismissError,
  onExploreSample,
  orbitSampleState,
}: ChatWorkspaceProps) {
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [modelInput, setModelInput] = useState(providerStatus.model);
  const [modelError, setModelError] = useState('');
  const [savingModel, setSavingModel] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);
  const nearBottomRef = useRef(true);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const prevConvIdRef = useRef<string | null>(null);

  const messages = conversation?.messages ?? [];
  const isEmpty = messages.length === 0;
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const regenPrompt = getLastUserPromptForRegeneration(conversation);
  const lastMessageContent = messages.at(-1)?.content ?? '';
  const convId = conversation?.id ?? null;

  useEffect(() => {
    setRenaming(false);
    setTitleDraft(conversation?.title ?? '');
  }, [conversation?.id, conversation?.title]);

  useEffect(() => {
    setModelInput(providerStatus.model);
  }, [providerStatus.model]);

  // Restore saved scroll position when switching conversations, or land at bottom on first visit.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const prevId = prevConvIdRef.current;
    if (prevId && prevId !== convId && el) {
      scrollPositionsRef.current.set(prevId, el.scrollTop);
    }
    prevConvIdRef.current = convId;

    if (!el || !convId || isEmpty) {
      nearBottomRef.current = true;
      setNearBottom(true);
      return;
    }

    const saved = scrollPositionsRef.current.get(convId);
    if (typeof saved === 'number') {
      el.scrollTop = saved;
      const close = el.scrollHeight - el.scrollTop - el.clientHeight <= 72;
      nearBottomRef.current = close;
      setNearBottom(close);
    } else {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
      setNearBottom(true);
    }
  }, [convId, isEmpty]);

  // Follow streaming updates only while the reader stays near the bottom.
  useEffect(() => {
    if (isEmpty || !nearBottomRef.current) return;
    feedEndRef.current?.scrollIntoView({ block: 'end' });
  }, [isEmpty, messages.length, lastMessageContent]);

  // Keep textarea height naturally sized for multiline text across engines.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (draft) {
      el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    }
  }, [draft, inputRef, isEmpty]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    if (convId) {
      scrollPositionsRef.current.set(convId, el.scrollTop);
    }
    const close = el.scrollHeight - el.scrollTop - el.clientHeight <= 72;
    if (close !== nearBottomRef.current) {
      nearBottomRef.current = close;
      setNearBottom(close);
    }
  };

  const jumpToLatest = () => {
    nearBottomRef.current = true;
    setNearBottom(true);
    feedEndRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  };

  const canSend =
    !!draft.trim() && !isStreaming && !isCreating && !isDeleting && providerStatus.available;

  const submitChat = () => {
    const trimmed = draft.trim();
    if (!trimmed || !canSend) return;
    nearBottomRef.current = true;
    setNearBottom(true);
    onSend(trimmed);
  };

  const handleSaveInlineModel = async () => {
    const trimmed = modelInput.trim();
    const check = getProviderCapability(trimmed);
    if (!check.supported) {
      setModelError(check.reason);
      return;
    }
    setModelError('');
    setSavingModel(true);
    try {
      await onSaveChatModel(trimmed);
    } catch (err) {
      setModelError(String(err));
    } finally {
      setSavingModel(false);
    }
  };

  const handleRenameSubmit = async () => {
    if (!conversation || busyAction) return;
    const next = titleDraft.trim();
    if (!next) return;
    setBusyAction(true);
    try {
      await onRename(conversation.id, next);
      setRenaming(false);
      requestAnimationFrame(() => renameButtonRef.current?.focus());
    } finally {
      setBusyAction(false);
    }
  };

  const copyMessage = (msg: ChatMessage) => {
    void navigator.clipboard.writeText(msg.content).then(
      () => {
        setCopiedId(msg.id);
        window.setTimeout(() => setCopiedId((prev) => (prev === msg.id ? null : prev)), 1800);
      },
      () => setCopiedId(null),
    );
  };

  const providerSetupCard = !providerStatus.available && (
    <section className="chat-provider-card" aria-label="Chat model setup">
      <div className="chat-provider-card-head">
        <strong>
          <AlertCircle size={15} />
          Connect a chat model
        </strong>
        {preview && <span className="chat-pill">Demo</span>}
      </div>
      <p>
        {providerStatus.reason} Entering a model ID saves it locally; connectivity is verified when you
        send a message.
      </p>
      <div className="chat-provider-form">
        <InputField
          aria-label="OpenAI-compatible model ID"
          placeholder={preview ? 'demo-preview' : 'gpt-4o or qwen2.5-coder:14b'}
          spellCheck={false}
          value={modelInput}
          onChange={(e) => {
            setModelInput(e.target.value);
            setModelError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void handleSaveInlineModel();
            }
          }}
        />
        <ActionButton
          type="button"
          className="synod-button synod-primary"
          disabled={savingModel || !modelInput.trim()}
          onClick={() => void handleSaveInlineModel()}
        >
          Save model
        </ActionButton>
        <ActionButton type="button" className="synod-button" onClick={onOpenSettings}>
          <Settings size={14} />
          Open settings
        </ActionButton>
      </div>
      {modelError && (
        <p role="alert" className="chat-provider-error">
          {modelError}
        </p>
      )}
      <details className="chat-provider-advanced">
        <summary>Host environment setup</summary>
        <p>
          {providerStatus.origin
            ? `Configured endpoint origin: ${providerStatus.origin}. `
            : 'Desktop reads SYNOD_CHAT_URL (OpenAI-compatible /v1/chat/completions endpoint) from the host environment. '}
          API keys are read only from <code>SYNOD_CHAT_KEY</code> in the host process and are never
          requested or saved in browser state.
        </p>
      </details>
    </section>
  );

  const composer = (
    <form
      className="composer chat-composer"
      data-empty={isEmpty}
      onSubmit={(event) => {
        event.preventDefault();
        submitChat();
      }}
    >
      <MultilineField
        ref={inputRef}
        aria-label="Message Synod"
        rows={1}
        placeholder={
          providerStatus.available
            ? 'Ask anything, explore an idea, or describe a change…'
            : 'Configure a model above to start chatting…'
        }
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!event.repeat) submitChat();
          }
        }}
      />
      <div className="composer-line">
        <ActionButton
          type="button"
          className="composer-chip folder-choice"
          onClick={onChooseFolder}
          title={repoPath || 'Optional workspace label (conversation never reads files automatically)'}
        >
          <Folder size={14} />
          <span className="truncated">{repoPath ? folderName(repoPath) : 'No folder'}</span>
          <ChevronDown size={13} />
        </ActionButton>

        <ActionButton
          type="button"
          className="composer-chip"
          onClick={onOpenSettings}
          title="Configure conversation model and workspace defaults"
        >
          <span className="truncated">
            {providerStatus.available ? providerStatus.model : 'Model unavailable'}
          </span>
        </ActionButton>

        <ActionButton
          type="button"
          className="chat-workflow-btn"
          disabled={isStreaming || isCreating}
          onClick={() => onStartWorkflow(draft.trim() || undefined)}
          title="Open staged file-editing workflow (requires explicit approval)"
        >
          <GitBranch size={13} />
          Start workflow
        </ActionButton>

        {isStreaming ? (
          <ActionButton
            type="button"
            className="synod-button stop-task"
            aria-label="Stop response"
            onClick={onStop}
          >
            <Square size={13} />
            Stop
          </ActionButton>
        ) : (
          <ActionButton
            type="submit"
            className="synod-button synod-primary send-task"
            aria-label="Send message"
            disabled={!canSend}
          >
            <ArrowUp size={17} strokeWidth={2.4} />
          </ActionButton>
        )}
      </div>
    </form>
  );

  const isTransportFailure =
    pendingSubmission?.status === 'failed' && pendingSubmission.failureKind !== 'provider';
  const isProviderFailure =
    pendingSubmission?.status === 'failed' && pendingSubmission.failureKind === 'provider';

  const errorBanner = (conversationError || pendingSubmission?.status === 'failed') && (
    <div className="chat-error-bar" role="alert">
      <span>{pendingSubmission?.error || conversationError}</span>
      <div className="chat-error-actions">
        {isTransportFailure && providerStatus.available && !isStreaming && (
          <ActionButton
            type="button"
            className="synod-button"
            onClick={onRetry}
            title={`Retry transport delivery with ${pendingSubmission.model}`}
          >
            <RotateCcw size={13} />
            Retry
          </ActionButton>
        )}
        {isProviderFailure &&
          onRetryNewRequest &&
          providerStatus.available &&
          !isStreaming && (
            <ActionButton
              type="button"
              className="synod-button"
              onClick={onRetryNewRequest}
              title={`Send a fresh request using ${pendingSubmission.model}`}
            >
              <RotateCcw size={13} />
              Try again
            </ActionButton>
          )}
        <ActionButton
          type="button"
          className="synod-icon-button"
          aria-label="Dismiss chat error"
          onClick={onDismissError}
        >
          <X size={15} />
        </ActionButton>
      </div>
    </div>
  );

  return (
    <div className="chat-shell">
      {conversation && (
        <header className="chat-header">
          <div className="chat-header-title-wrap">
            {renaming ? (
              <form
                className="chat-rename-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleRenameSubmit();
                }}
              >
                <InputField
                  aria-label="Conversation title"
                  value={titleDraft}
                  autoFocus
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setRenaming(false);
                      requestAnimationFrame(() => renameButtonRef.current?.focus());
                    }
                  }}
                />
                <ActionButton
                  type="submit"
                  className="synod-button"
                  disabled={busyAction || isDeleting || !titleDraft.trim()}
                >
                  Save
                </ActionButton>
                <ActionButton
                  type="button"
                  className="synod-icon-button"
                  aria-label="Cancel rename"
                  onClick={() => {
                    setRenaming(false);
                    requestAnimationFrame(() => renameButtonRef.current?.focus());
                  }}
                >
                  <X size={15} />
                </ActionButton>
              </form>
            ) : (
              <>
                <h2 className="chat-header-title" title={conversation.title}>
                  {conversation.title}
                </h2>
                {conversation.workspace && (
                  <span className="chat-pill truncated" title={conversation.workspace}>
                    {folderName(conversation.workspace)}
                  </span>
                )}
                {preview && <span className="chat-pill">Demo preview</span>}
              </>
            )}
          </div>

          <div className="chat-header-actions">
            {!renaming && (
              <ActionButton
                ref={renameButtonRef}
                type="button"
                className="synod-icon-button"
                aria-label="Rename conversation"
                title="Rename conversation"
                disabled={isDeleting}
                onClick={() => {
                  setTitleDraft(conversation.title);
                  setRenaming(true);
                }}
              >
                <Pencil size={15} />
              </ActionButton>
            )}
            <ActionButton
              type="button"
              className="synod-icon-button"
              aria-label="Delete conversation"
              title="Delete conversation"
              disabled={busyAction || isDeleting}
              onClick={() => {
                setBusyAction(true);
                void onDelete(conversation.id).finally(() => setBusyAction(false));
              }}
            >
              <Trash2 size={15} />
            </ActionButton>
          </div>
        </header>
      )}

      {isEmpty ? (
        <div className="chat-empty-wrap">
          <section className="chat-empty-center">
            <SynodMark />
            <h1>What are we building?</h1>
            {preview && (
              <p className="chat-empty-subtitle">
                Demo preview · In-memory responses only; no live server or repository files are
                accessed.
              </p>
            )}
            {providerSetupCard}
            {errorBanner}
            {composer}
            <p className="chat-shortcut-hint">Enter to send · Shift+Enter for newline</p>
            {preview && onExploreSample && (
              <div className="chat-sample-entry">
                <ActionButton
                  type="button"
                  className="synod-button chat-sample-btn"
                  disabled={isStreaming || isCreating || isDeleting}
                  onClick={onExploreSample}
                >
                  <Compass size={14} />
                  Explore a sample project
                </ActionButton>
                <span className="chat-sample-caption">
                  Interactive Orbit dark-mode sample · Simulated stages
                </span>
              </div>
            )}
          </section>
        </div>
      ) : (
        <>
          <div className="chat-scroll" ref={scrollRef} onScroll={handleScroll}>
            <div className="chat-column">
              <ol className="chat-messages" aria-label="Conversation messages">
                {messages.map((msg) => {
                  const timeLabel = formatMessageTime(msg.createdAt);
                  if (msg.role === 'user') {
                    return (
                      <li key={msg.id} className="chat-turn chat-turn-user">
                        <div className="chat-user-bubble">{msg.content}</div>
                        {timeLabel && (
                          <time className="chat-turn-time" dateTime={msg.createdAt}>
                            {timeLabel}
                          </time>
                        )}
                      </li>
                    );
                  }

                  const isLatestAssistant = msg.id === lastAssistantId;
                  return (
                    <li
                      key={msg.id}
                      className="chat-turn chat-turn-assistant"
                      data-status={msg.status}
                    >
                      <div className="chat-assistant-meta">
                        <span className="chat-assistant-role">Synod</span>
                        {msg.status === 'streaming' && (
                          <span className="chat-status-badge" data-status="streaming" role="status">
                            Streaming…
                          </span>
                        )}
                        {msg.status === 'stopped' && (
                          <span className="chat-status-badge" data-status="stopped">
                            Stopped
                          </span>
                        )}
                        {msg.status === 'error' && (
                          <span className="chat-status-badge" data-status="error">
                            Error
                          </span>
                        )}
                        {timeLabel && (
                          <time className="chat-turn-time" dateTime={msg.createdAt}>
                            {timeLabel}
                          </time>
                        )}
                      </div>

                      {msg.content ? (
                        <div className="chat-assistant-body">
                          <ChatMarkdown content={msg.content} />
                        </div>
                      ) : msg.status === 'streaming' ? (
                        <div className="chat-assistant-body chat-waiting">
                          Waiting for Synod…
                          <span className="chat-stream-cursor" aria-hidden="true" />
                        </div>
                      ) : null}

                      {msg.status !== 'streaming' && (
                        <div className="chat-turn-actions">
                          {msg.content && (
                            <ActionButton
                              type="button"
                              className="text-action"
                              onClick={() => copyMessage(msg)}
                            >
                              {copiedId === msg.id ? <Check size={13} /> : <Copy size={13} />}
                              {copiedId === msg.id ? 'Copied' : 'Copy'}
                            </ActionButton>
                          )}
                          {isLatestAssistant && regenPrompt && providerStatus.available && !isStreaming && (
                            <ActionButton
                              type="button"
                              className="text-action"
                              onClick={() => onRegenerate(regenPrompt)}
                              title="Send a fresh generation request"
                            >
                              <RotateCcw size={13} />
                              Regenerate
                            </ActionButton>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
              {preview && conversation?.id === ORBIT_SAMPLE_CONVERSATION_ID && orbitSampleState && (
                <section className="orbit-sample-stages" aria-label="Orbit guided sample stages">
                  <details className="orbit-disclosure" open>
                    <summary>
                      <span>Implementation plan</span>
                      <span className="orbit-disclosure-tag">
                        Simulated · {ORBIT_SAMPLE_PLAN_STEPS.length} steps
                      </span>
                    </summary>
                    <ol className="orbit-plan-list">
                      {ORBIT_SAMPLE_PLAN_STEPS.map((step) => (
                        <li key={step.id}>
                          <div className="orbit-plan-head">
                            <strong>{step.title}</strong>
                            <code className="orbit-plan-files">{step.files.join(', ')}</code>
                          </div>
                          <p>{step.detail}</p>
                        </li>
                      ))}
                    </ol>
                  </details>

                  <details className="orbit-disclosure">
                    <summary>
                      <span>Agent activity</span>
                      <span className="orbit-disclosure-tag">
                        Simulated · Interface · Implementation · Reviewer
                      </span>
                    </summary>
                    <ul className="orbit-activity-list">
                      {getOrbitAgentActivity(orbitSampleState.revised).map((item) => (
                        <li key={item.agent}>
                          <div className="orbit-activity-head">
                            <span className="orbit-activity-dot" aria-hidden="true" />
                            <strong>{item.agent}</strong>
                            <span className="orbit-activity-role">{item.role}</span>
                            <span className="orbit-activity-status">{item.status}</span>
                          </div>
                          <code className="orbit-plan-files">{item.scope}</code>
                          <p>{item.summary}</p>
                        </li>
                      ))}
                    </ul>
                  </details>

                  <div className="orbit-action-card">
                    <div className="orbit-action-copy">
                      <strong>
                        {orbitSampleState.sessionStage === 'DONE'
                          ? 'Stage 6 · Simulated completion'
                          : orbitSampleState.sessionStage === 'RECOVERY'
                            ? 'Stage 6 · Simulated recovery preview'
                            : orbitSampleState.sessionStage === 'CANCELLED'
                              ? 'Simulated restoration complete'
                              : orbitSampleState.revised
                                ? 'Stage 5 · Revision 2 ready (system theme default)'
                                : 'Stage 4 · Proposed changes ready (Revision 1)'}
                      </strong>
                      <p>
                        Simulated Orbit proposal across 6 files (2 new, 3 modified, 1 omitted base
                        snapshot). Open the Review Centre to inspect the split diff, filter files,
                        or test a follow-up revision.
                      </p>
                    </div>
                    <div className="orbit-action-buttons">
                      <ActionButton
                        type="button"
                        className="synod-button synod-primary"
                        onClick={orbitSampleState.onOpenReview}
                      >
                        Open Review Centre
                      </ActionButton>
                      {!orbitSampleState.revised &&
                        (!orbitSampleState.sessionStage ||
                          orbitSampleState.sessionStage === 'REVIEW') && (
                          <ActionButton
                            type="button"
                            className="synod-button"
                            onClick={orbitSampleState.onRevise}
                          >
                            {ORBIT_SAMPLE_REVISION_PROMPT}
                          </ActionButton>
                        )}
                      <ActionButton
                        type="button"
                        className="synod-button"
                        onClick={orbitSampleState.onReset}
                      >
                        <RotateCcw size={13} />
                        Restart sample
                      </ActionButton>
                    </div>
                  </div>
                </section>
              )}
              <div ref={feedEndRef} />
            </div>
          </div>

          <div className="chat-composer-wrap">
            {!nearBottom && (
              <div className="chat-jump-wrap">
                <ActionButton
                  type="button"
                  className="chat-jump-latest"
                  aria-label="Jump to latest message"
                  onClick={jumpToLatest}
                >
                  <ArrowDown size={14} />
                  Jump to latest
                </ActionButton>
              </div>
            )}
            {providerSetupCard}
            {errorBanner}
            {composer}
          </div>
        </>
      )}
    </div>
  );
}
