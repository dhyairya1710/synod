import { ActionButton, SelectField, MultilineField } from './Controls';
import type { RefObject, ReactNode } from 'react';
import { ArrowUp, ChevronDown, Folder, Square, SquarePen, CornerDownRight } from 'lucide-react';
import type { SynodWorkspaceDefaults } from '@synod/shared/workflows/orchestrator';
import type { SynodStepNode, SynodWorkflowRun } from '@synod/shared/types/workflow';
import { taskStep } from '@synod/shared/utils/workspaceLabels';
import { folderName } from '@synod/shared/workflows/flow';

type Props = {
  input: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onValue(text: string): void;
  onSubmit(): void;
  settings: SynodWorkspaceDefaults;
  onFolder(): void;
  busy: boolean;
  streaming: boolean;
  onStop(): void;
  run: SynodWorkflowRun | null;
  step: SynodStepNode | null;
  fix: boolean;
  eligible: boolean;
  onStep(id: string): void;
  onNew(): void;
  actions?: ReactNode;
  models?: ReactNode;
};

export function TaskComposer({
  input,
  value,
  onValue,
  onSubmit,
  settings,
  onFolder,
  busy,
  streaming,
  onStop,
  run,
  step,
  fix,
  eligible,
  onStep,
  onNew,
  actions,
  models,
}: Props) {
  const target = step && taskStep(step);
  const disabled = busy || streaming;
  return (
    <form
      className="composer"
      data-task={!!step}
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && eligible && value.trim()) onSubmit();
        else input.current?.focus();
      }}
    >
      {step && run && (
        <div className="target-line">
          <label className="composer-chip picker">
            <CornerDownRight size={15} />
            <span className="truncated">
              {fix ? 'Fix' : 'Steer'} “{target}”
            </span>
            <ChevronDown size={13} />
            <SelectField aria-label="Target step" value={step.id} onChange={(event) => onStep(event.target.value)}>
              {run.steps.map((node) => (
                <option key={node.id} value={node.id}>
                  {taskStep(node)}
                </option>
              ))}
            </SelectField>
          </label>
          <ActionButton
            type="button"
            className="synod-icon-button"
            aria-label="Start a fresh task"
            title="New task"
            disabled={disabled}
            onClick={onNew}
          >
            <SquarePen size={16} />
          </ActionButton>
        </div>
      )}
      <MultilineField
        ref={input}
        aria-label={step ? 'Instructions for ' + target : 'Task goal'}
        rows={step ? 1 : 2}
        placeholder={
          !step
            ? 'Ask Synod or paste a task…'
            : streaming
              ? 'Write feedback to send when this step finishes…'
              : !eligible
                ? 'Choose a step with completed dependencies'
                : fix
                  ? 'How should we fix this?'
                  : 'What would you like to change?'
        }
        value={value}
        onChange={(event) => onValue(event.target.value)}
        disabled={busy}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!event.repeat) event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      <div className="composer-line">
        {!step ? (
          <>
            <ActionButton
              type="button"
              className="composer-chip folder-choice"
              disabled={disabled}
              onClick={onFolder}
              title={settings.defaultRepoPath || 'Choose folder'}
            >
              <Folder size={16} />
              <span className="truncated">{folderName(settings.defaultRepoPath)}</span>
              <ChevronDown size={13} />
            </ActionButton>
            {models}
          </>
        ) : (
          actions
        )}
        {streaming ? (
          <ActionButton type="button" className="synod-button stop-task" onClick={onStop} disabled={busy}>
            <Square size={14} />
            Stop
          </ActionButton>
        ) : (
          <ActionButton
            type="submit"
            className="synod-button synod-primary send-task"
            aria-label={step ? 'Send instructions' : 'Start task'}
            disabled={busy || !eligible || (!!step && !value.trim())}
          >
            {!step && 'Start'}
            <ArrowUp size={18} strokeWidth={2.3} />
          </ActionButton>
        )}
      </div>
    </form>
  );
}
