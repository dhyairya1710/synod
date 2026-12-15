import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { ActionButton, InputField, SelectField } from '../components/Controls';
import { useLayoutEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Folder, X } from 'lucide-react';
import { getProviderCapability } from '@synod/shared/conversation/capabilities';
import { useDiscovery } from '@synod/shared/utils/discovery';
import type { SynodDefaultRunner, SynodWorkspaceDefaults } from '@synod/shared/workflows/orchestrator';
import { parseWorkspaceDefaults, workspaceDefaultsToConfig } from '@synod/shared/workflows/orchestrator';
import './SettingsModal.css';

/* Pointer-opened dialogs rise four pixels so the form reads as a separate surface.
   Keyboard openings and focus restoration are immediate. The graph stays still. */
interface SettingsModalProps {
  config: Record<string, string>;
  updateConfig: (updates: Record<string, string>) => Promise<void>;
  onClose: () => void;
  onSetup: () => void;
}

export function SettingsModal({ config, updateConfig, onClose, onSetup }: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const id = useId();
  const initialDefaults = parseWorkspaceDefaults(config);

  const { chooseFolder, kind } = useRuntime();
  const preview = kind === 'demo';
  const discovery = useDiscovery(!preview);
  const initialChatModel = config.chat_model ?? (preview ? 'demo-preview' : '');
  const [chatModel, setChatModel] = useState(initialChatModel);
  const [draft, setDraft] = useState<SynodWorkspaceDefaults>(initialDefaults);
  const [browseError, setBrowseError] = useState('');

  useLayoutEffect(() => {
    const element = dialogRef.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const handleBrowse = async () => {
    if (!chooseFolder) return;
    setBrowseError('');
    try {
      const selected = await chooseFolder();
      if (selected) {
        setDraft((prev) => ({ ...prev, defaultRepoPath: selected }));
      }
    } catch (err) {
      setBrowseError(`Could not open folder picker. ${String(err)}`);
    }
  };

  const [saving, setSaving] = useState(false);
  const buildUpdates = (): Record<string, string> => {
    const trimmedModel = chatModel.trim();
    const updates = workspaceDefaultsToConfig(draft);
    if (trimmedModel || 'chat_model' in config || preview) {
      updates.chat_model = trimmedModel;
    }
    return updates;
  };
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    const trimmedModel = chatModel.trim();
    if (trimmedModel) {
      const cap = getProviderCapability(trimmedModel);
      if (!cap.supported) {
        setBrowseError(cap.reason);
        return;
      }
    }
    setSaving(true);
    try {
      await updateConfig(buildUpdates());
      onClose();
    } catch (err) {
      setBrowseError(String(err));
      setSaving(false);
    }
  };

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="synod-dialog synod-settings-dialog"
      aria-labelledby={`${id}-title`}
      onClose={(event) => {
        if (!event.currentTarget.open) onClose();
      }}
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-heading">
          <div>
            <h2 id={`${id}-title`}>Workspace &amp; model settings</h2>
            <p>Configure your conversation model and workspace defaults.</p>
          </div>
          <ActionButton type="button" className="synod-icon-button" aria-label="Close defaults" onClick={onClose}>
            <X size={18} />
          </ActionButton>
        </div>

        <div className="settings-fields">
          <div className="setting-row">
            <label htmlFor={id + '-chat-model'}>
              Conversation model
              <small>
                {preview
                  ? 'Demo mode simulates responses in memory (default: demo-preview). Clear to test unavailable setup.'
                  : 'OpenAI-compatible model ID saved locally; reachability is checked when sending.'}
              </small>
            </label>
            <InputField
              id={id + '-chat-model'}
              className="settings-mono-input"
              spellCheck={false}
              value={chatModel}
              placeholder={preview ? 'demo-preview' : 'gpt-4o or qwen2.5-coder:14b'}
              onChange={(event) => {
                setChatModel(event.target.value);
                setBrowseError('');
              }}
            />
          </div>
          <div className="setting-row">
            <label htmlFor={id + '-repo'}>
              Workspace path<small>Folder for new tasks.</small>
            </label>
            <div className="repo-input">
              <InputField
                id={id + '-repo'}
                spellCheck={false}
                value={draft.defaultRepoPath}
                placeholder="~/Desktop/synod"
                onChange={(event) => setDraft({ ...draft, defaultRepoPath: event.target.value })}
              />
              {chooseFolder && (
                <ActionButton
                  type="button"
                  className="synod-icon-button"
                  aria-label="Choose default workspace folder"
                  onClick={() => void handleBrowse()}
                >
                  <Folder size={16} />
                </ActionButton>
              )}
            </div>
          </div>
          <details>
            <summary>Advanced settings</summary>
            {!preview && (
              <div className="setting-row">
                <label>
                  Host environment
                  <small>
                    Endpoint: <code>{discovery.scan?.origin ?? 'checking…'}</code>
                  </small>
                </label>
                <small className="settings-env-note">
                  Configured via host <code>SYNOD_CHAT_URL</code> and optional{' '}
                  <code>SYNOD_CHAT_KEY</code>. Credentials stay outside renderer state.
                </small>
              </div>
            )}
            {(
              [
                ['defaultPlanRunner', 'Planner', 'Defines the implementation plan.'],
                ['defaultImplementRunner', 'Implementer', 'Makes changes in the workspace.'],
                ['defaultVerifyRunner', 'Verifier', 'Reviews the completed changes.'],
              ] as const
            ).map(([key, label, help]) => (
              <div key={key} className="setting-row">
                <label htmlFor={id + key}>
                  {label}
                  <small>{help}</small>
                </label>
                <SelectField
                  id={id + key}
                  value={draft[key]}
                  onChange={(event) =>
                    setDraft({ ...draft, [key]: event.target.value as SynodDefaultRunner })
                  }
                >
                  <option value="claude">Claude</option>
                  <option value="codex">Codex</option>
                  <option value="clipboard">Browser clipboard</option>
                </SelectField>
              </div>
            ))}
            <div className="setting-row">
              <label htmlFor={id + '-concurrency'}>
                Concurrency<small>Maximum agents running in parallel.</small>
              </label>
              <SelectField
                id={id + '-concurrency'}
                value={draft.defaultMaxConcurrency}
                onChange={(event) =>
                  setDraft({ ...draft, defaultMaxConcurrency: Number(event.target.value) })
                }
              >
                {[1, 2, 3, 4].map((count) => (
                  <option key={count} value={count}>
                    {count} {count === 1 ? 'agent' : 'agents'}
                  </option>
                ))}
              </SelectField>
            </div>
            <div className="setting-row">
              <label htmlFor={id + '-verify'}>
                Verification command<small>Optional shell check before approval.</small>
              </label>
              <InputField
                id={id + '-verify'}
                className="settings-mono-input"
                spellCheck={false}
                value={draft.defaultVerifyCommand}
                onChange={(event) => setDraft({ ...draft, defaultVerifyCommand: event.target.value })}
                placeholder="npm test"
              />
            </div>
          </details>
          {browseError && (
            <p className="dialog-error" role="alert">
              {browseError}
            </p>
          )}
        </div>

        <div className="settings-dialog-footer">
          <ActionButton
            type="button"
            className="synod-button replay-setup"
            disabled={saving}
            onClick={async () => {
              setBrowseError('');
              try {
                if (
                  JSON.stringify(draft) !== JSON.stringify(initialDefaults) ||
                  chatModel.trim() !== initialChatModel
                ) {
                  const trimmedModel = chatModel.trim();
                  if (trimmedModel) {
                    const cap = getProviderCapability(trimmedModel);
                    if (!cap.supported) {
                      setBrowseError(cap.reason);
                      return;
                    }
                  }
                  setSaving(true);
                  await updateConfig(buildUpdates());
                }
                onSetup();
              } catch (err) {
                setBrowseError(String(err));
                setSaving(false);
              }
            }}
          >
            {JSON.stringify(draft) !== JSON.stringify(initialDefaults) ||
            chatModel.trim() !== initialChatModel
              ? 'Save & open setup'
              : 'Open setup'}
          </ActionButton>
          <ActionButton type="button" className="synod-button" onClick={onClose}>
            Cancel
          </ActionButton>
          <ActionButton type="submit" disabled={saving} className="synod-button synod-primary">
            Save defaults
          </ActionButton>
        </div>
      </form>
    </dialog>
  );
}
