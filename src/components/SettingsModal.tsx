import { useLayoutEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Folder, SlidersHorizontal, X } from 'lucide-react';
import type {
  SynodDefaultRunner,
  SynodWorkspaceDefaults,
} from '../utils/synodOrchestrator';
import {
  parseWorkspaceDefaults,
  workspaceDefaultsToConfig,
} from '../utils/synodOrchestrator';
import './SettingsModal.css';

/* Interaction Thesis: The Defaults dialog opens with a short upward reveal while
   controls remain fixed on a dark floating island; closing or pressing Esc resolves cleanly. */
interface SettingsModalProps {
  config: Record<string, string>;
  updateConfig: (updates: Record<string, string>) => void;
  onClose: () => void;
}

export function SettingsModal({
  config,
  updateConfig,
  onClose,
}: SettingsModalProps) {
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
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  const handleBrowse = async () => {
    if (!window.electronAPI?.openProjectFolder) return;
    setBrowseError('');
    try {
      const selected = await window.electronAPI.openProjectFolder();
      if (selected) {
        setDraft((prev) => ({ ...prev, defaultRepoPath: selected }));
      }
    } catch (err) {
      setBrowseError(`Could not open folder picker. ${String(err)}`);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    updateConfig(workspaceDefaultsToConfig(draft));
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="synod-dialog synod-settings-dialog"
      aria-labelledby={`${id}-title`}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-heading">
          <div>
            <span className="dialog-symbol">
              <SlidersHorizontal size={20} aria-hidden="true" />
            </span>
            <h2 id={`${id}-title`}>Workspace defaults</h2>
            <p>Applied automatically when you start a new run.</p>
          </div>
          <button
            type="button"
            className="synod-icon-button"
            aria-label="Close defaults"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="settings-fields">
          <div className="settings-field">
            <label htmlFor={`${id}-repo`}>Default workspace path</label>
            <div className="repo-input">
              <input
                id={`${id}-repo`}
                value={draft.defaultRepoPath}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultRepoPath: event.target.value,
                  }))
                }
                placeholder="~/Desktop/synod"
              />
              {window.electronAPI && (
                <button
                  type="button"
                  className="synod-icon-button"
                  aria-label="Choose default workspace folder"
                  onClick={() => void handleBrowse()}
                >
                  <Folder size={16} />
                </button>
              )}
            </div>
          </div>

          <div className="settings-agent-grid">
            <label htmlFor={`${id}-planner`}>
              Default Planner
              <select
                id={`${id}-planner`}
                value={draft.defaultPlanRunner}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultPlanRunner: event.target.value as SynodDefaultRunner,
                  }))
                }
              >
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
              </select>
            </label>

            <label htmlFor={`${id}-implementer`}>
              Default Implementer
              <select
                id={`${id}-implementer`}
                value={draft.defaultImplementRunner}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultImplementRunner: event.target
                      .value as SynodDefaultRunner,
                  }))
                }
              >
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
              </select>
            </label>

            <label htmlFor={`${id}-verifier`}>
              Default Verifier
              <select
                id={`${id}-verifier`}
                value={draft.defaultVerifyRunner}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultVerifyRunner: event.target
                      .value as SynodDefaultRunner,
                  }))
                }
              >
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
              </select>
            </label>
          </div>

          <div className="settings-options-grid">
            <label htmlFor={`${id}-concurrency`}>
              Default concurrency
              <select
                id={`${id}-concurrency`}
                value={draft.defaultMaxConcurrency}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultMaxConcurrency: Number(event.target.value),
                  }))
                }
              >
                <option value={1}>1 agent</option>
                <option value={2}>2 agents</option>
                <option value={3}>3 agents</option>
                <option value={4}>4 agents</option>
              </select>
            </label>

            <label htmlFor={`${id}-verify-cmd`}>
              Default verify command
              <input
                id={`${id}-verify-cmd`}
                className="settings-mono-input"
                value={draft.defaultVerifyCommand}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultVerifyCommand: event.target.value,
                  }))
                }
                placeholder="npx tsc --noEmit && npx vitest run"
              />
            </label>
          </div>

          {browseError && (
            <p className="dialog-error" role="alert">
              {browseError}
            </p>
          )}
        </div>

        <div className="settings-dialog-footer">
          <button type="button" className="synod-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="synod-button synod-primary">
            Save defaults
          </button>
        </div>
      </form>
    </dialog>
  );
}
