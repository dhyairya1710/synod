import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertCircle,
  ArrowUp,
  Check,
  ChevronDown,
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
import { getProviderCapability } from '../conversation/capabilities';
import type { ChatMessage, Conversation } from '../conversation/types';
import type { ConversationProviderStatus, PendingSubmission } from '../utils/conversationState';
import { getLastUserPromptForRegeneration } from '../utils/conversationState';
import { folderName } from '../utils/flow';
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
  pendingSubmission?: PendingSubmission;
  conversationError?: string;
  onSend: (text: string) => void;
  onRetry: () => void;
  onRegenerate: (prompt: string) => void;
  onStop: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDismissError: () => void;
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
  pendingSubmission,
  conversationError,
  onSend,
  onRetry,
  onRegenerate,
  onStop,
  onRename,
  onDelete,
  onDismissError,
}: ChatWorkspaceProps) {
  const [renaming, setRenaming] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [modelInput, setModelInput] = useState(providerStatus.model);
  const [modelError, setModelError] = useState('');
  const [savingModel, setSavingModel] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const feedEndRef = useRef<HTMLDivElement>(null);
  const renameButtonRef = useRef<HTMLButtonElement>(null);

  const messages = conversation?.messages ?? [];
  const isEmpty = messages.length === 0;
  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  const regenPrompt = getLastUserPromptForRegeneration(conversation);

  useEffect(() => {
    setRenaming(false);
    setTitleDraft(conversation?.title ?? '');
  }, [conversation?.id, conversation?.title]);

  useEffect(() => {
    setModelInput(providerStatus.model);
  }, [providerStatus.model]);

  useEffect(() => {
    setModelInput(providerStatus.model);
    setModelError('');
  }, [providerStatus.model]);

  const lastMessageContent = messages.at(-1)?.content ?? '';

  useEffect(() => {
    if (!isEmpty) {
      feedEndRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [isEmpty, messages.length, lastMessageContent]);

  const submitChat = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming || !providerStatus.available) return;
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
      () => setCopiedId(msg.id),
      () => setCopiedId(null),
    );
  };

  const providerSetupCard = !providerStatus.available && (
    <section className="chat-provider-card" aria-label="Chat model setup">
      <div className="chat-provider-card-head">
        <strong>
          <AlertCircle size={15} />
          Conversational provider unavailable
        </strong>
        {preview && <span className="chat-pill">Demo</span>}
      </div>
      <p>{providerStatus.reason}</p>
      <div className="chat-provider-form">
        <InputField
          aria-label="OpenAI-compatible model ID"
          placeholder="gpt-4o or qwen2.5-coder:14b"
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
          Use model
        </ActionButton>
        <ActionButton type="button" className="synod-button" onClick={onOpenSettings}>
          <Settings size={14} />
          Settings
        </ActionButton>
      </div>
      {modelError && (
        <p role="alert" style={{ color: 'var(--synod-err)' }}>
          {modelError}
        </p>
      )}
      <span className="chat-provider-meta">
        {providerStatus.origin
          ? `Host endpoint: ${providerStatus.origin}. API keys stay in SYNOD_CHAT_KEY (never stored in browser state).`
          : 'Desktop uses SYNOD_CHAT_URL and optional SYNOD_CHAT_KEY from the host environment.'}
      </span>
    </section>
  );

  const composer = (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        submitChat();
      }}
    >
      <MultilineField
        ref={inputRef}
        aria-label="Message Boss"
        rows={isEmpty ? 2 : 1}
        placeholder={
          providerStatus.available
            ? 'Message Boss… (Enter to send, Shift+Enter for newline)'
            : 'Configure a supported OpenAI-compatible model above to chat…'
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
          <Folder size={15} />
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
          disabled={isStreaming}
          onClick={() => onStartWorkflow(draft.trim() || undefined)}
          title="Open the staged file-editing workflow (requires explicit approval)"
        >
          <GitBranch size={14} />
          Start workflow
        </ActionButton>

        {isStreaming ? (
          <ActionButton
            type="button"
            className="synod-button stop-task"
            aria-label="Stop response"
            onClick={onStop}
          >
            <Square size={14} />
            Stop
          </ActionButton>
        ) : (
          <ActionButton
            type="submit"
            className="synod-button synod-primary send-task"
            aria-label="Send message"
            disabled={!providerStatus.available || !draft.trim()}
          >
            <ArrowUp size={18} strokeWidth={2.3} />
          </ActionButton>
        )}
      </div>
    </form>
  );

  const errorBanner = (conversationError || pendingSubmission?.status === 'failed') && (
    <div className="chat-error-bar" role="alert">
      <span>{pendingSubmission?.error || conversationError}</span>
      <div className="chat-error-actions">
        {pendingSubmission?.status === 'failed' && providerStatus.available && !isStreaming && (
          <ActionButton type="button" className="synod-button" onClick={onRetry}>
            <RotateCcw size={13} />
            Retry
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
                <ActionButton type="submit" className="synod-button" disabled={busyAction || !titleDraft.trim()}>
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
                {preview && <span className="chat-pill">Demo</span>}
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
              disabled={busyAction}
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
            <h1>What are you working on?</h1>
            <p className="chat-empty-subtitle">
              {preview
                ? 'Demo preview · Simulated in-memory chat. No live model server or project files are accessed.'
                : 'Discuss architecture, debug ideas, or brainstorm with Boss. Conversations never inspect or edit repository files automatically.'}
            </p>
            {providerSetupCard}
            {errorBanner}
            {composer}
          </section>
        </div>
      ) : (
        <>
          <div className="chat-scroll">
            <div className="chat-column">
              <ol className="chat-messages" aria-label="Conversation messages">
                {messages.map((msg) => {
                  if (msg.role === 'user') {
                    return (
                      <li key={msg.id} className="chat-turn chat-turn-user">
                        <div className="chat-user-bubble">{msg.content}</div>
                      </li>
                    );
                  }

                  const isLatestAssistant = msg.id === lastAssistantId;
                  return (
                    <li key={msg.id} className="chat-turn chat-turn-assistant">
                      <div className="chat-assistant-meta">
                        <span className="chat-assistant-role">Boss</span>
                        {preview && <span className="chat-status-badge">Demo</span>}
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
                        <time dateTime={msg.createdAt}>{formatMessageTime(msg.createdAt)}</time>
                      </div>

                      {msg.content ? (
                        <div className="chat-assistant-body">
                          <ReactMarkdown>{msg.content}</ReactMarkdown>
                        </div>
                      ) : msg.status === 'streaming' ? (
                        <div className="chat-assistant-body" style={{ color: 'var(--synod-text-muted)' }}>
                          Waiting for response…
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
              <div ref={feedEndRef} />
            </div>
          </div>

          <div className="chat-composer-wrap">
            {providerSetupCard}
            {errorBanner}
            {composer}
          </div>
        </>
      )}
    </div>
  );
}
