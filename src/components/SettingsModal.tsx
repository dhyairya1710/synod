import { useRuntime } from '../runtime/useRuntime';
import { ActionButton, InputField, SelectField } from './Controls';
import { useLayoutEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Folder, X } from 'lucide-react';
import type { SynodDefaultRunner, SynodWorkspaceDefaults } from '../utils/synodOrchestrator';
import { parseWorkspaceDefaults, workspaceDefaultsToConfig } from '../utils/synodOrchestrator';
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

  const { chooseFolder } = useRuntime();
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
  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await updateConfig(workspaceDefaultsToConfig(draft));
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
            <h2 id={`${id}-title`}>Workspace defaults</h2>
            <p>Choose a folder here. Set Boss AI stage models in the composer.</p>
          </div>
          <ActionButton type="button" className="synod-icon-button" aria-label="Close defaults" onClick={onClose}>
            <X size={18} />
          </ActionButton>
        </div>

        <div className="settings-fields">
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
            <summary>Legacy engine preferences</summary>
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
                if (JSON.stringify(draft) !== JSON.stringify(initialDefaults)) {
                  setSaving(true);
                  await updateConfig(workspaceDefaultsToConfig(draft));
                }
                onSetup();
              } catch (err) {
                setBrowseError(String(err));
                setSaving(false);
              }
            }}
          >
            {JSON.stringify(draft) !== JSON.stringify(initialDefaults) ? 'Save & open setup' : 'Open setup'}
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
