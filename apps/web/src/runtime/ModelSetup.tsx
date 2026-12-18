import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ShieldCheck, X } from 'lucide-react';
import { ActionButton, InputField, SelectField } from '@synod/ui/components/Controls';
import { chatError, modelFeedback, validModel, type ModelCheck } from '../adapters/webConversation';
import type { ModelStatus } from './chatSession';
import type { WebChat } from './webRuntime';

const labels: Record<ModelStatus, string> = {
  available: 'Model found',
  missing: 'Model not listed',
  reachable: 'Provider reachable',
  unreachable: 'Unreachable',
  authentication: 'Check key',
  configuration: 'Check setup',
  responded: 'Reply received',
  failed: 'Request failed',
};

export function ConnectionStatus({ model, status, open }: {
  model: string;
  status?: ModelStatus;
  open(): void;
}) {
  const label = status && (model || ['unreachable', 'configuration', 'authentication'].includes(status))
    ? labels[status] : model ? 'Not checked' : 'Not set';
  return <>
    <span className="web-server"><ShieldCheck size={14} />Synod server · Connected</span>
    <ActionButton className="web-model-status" onClick={open} aria-haspopup="dialog"
      title={model ? 'Set up chat model · ' + model : 'Connect a chat model'}>
      <span aria-live="polite">Chat model · {label}</span><ChevronDown size={13} />
    </ActionButton>
  </>;
}

export function ModelDialog({ chat, selected, checked, save, close }: {
  chat: WebChat;
  selected: string;
  checked(model: string, status: ModelCheck['status']): void;
  save(model: string, status?: ModelCheck['status']): Promise<void>;
  close(saved?: boolean): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [value, setValue] = useState(selected);
  const [result, setResult] = useState<{ model: string; check: ModelCheck }>();
  const [problem, setProblem] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const check = chat.preferences?.check;
  const model = value.trim();
  const current = result?.model === model ? result.check : undefined;
  const models = result?.check.models ?? [];
  const failed = current && current.status !== 'available' && current.status !== 'reachable';

  async function test(id: string) {
    if (!check) return;
    const n = ++request.current;
    setProblem('');
    if (id && !validModel(id)) {
      setTesting(false);
      setProblem('Enter a model ID without spaces, such as qwen2.5:7b.');
      return;
    }
    setTesting(true);
    try {
      const answer = await check(id);
      if (n !== request.current || !ref.current?.open) return;
      setResult({ model: id, check: answer });
      checked(id, answer.status);
      return answer;
    } catch (error) {
      if (n === request.current) {
        setResult(undefined);
        setProblem(chatError(error).message);
      }
    } finally {
      if (n === request.current) setTesting(false);
    }
  }

  const discover = useEffectEvent(() => void test(selected));
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    input.current?.focus();
    let live = true;
    // A discarded StrictMode mount must not issue a duplicate provider request.
    queueMicrotask(() => { if (live) discover(); });
    return () => { live = false; dialog.close(); };
  }, []);

  async function submit() {
    if (saving || (!model && !selected)) return;
    if (model && !validModel(model)) {
      setProblem('Enter a model ID without spaces, such as qwen2.5:7b.');
      input.current?.focus();
      return;
    }
    setProblem('');
    setSaving(true);
    try {
      let status = current?.status;
      if (check && model && !current) {
        status = (await test(model))?.status;
        // A failed check requires an explicit second choice to save manually.
        if (status !== 'available' && status !== 'reachable') return;
      }
      if (!ref.current?.open) return;
      await save(model, model ? status : undefined);
      if (ref.current?.open) close(true);
    } catch (error) {
      setProblem(chatError(error).message);
    } finally {
      setSaving(false);
    }
  }

  function change(next: string) {
    setProblem('');
    setValue(next);
  }
  return (
    <dialog className="synod-dialog web-model" aria-labelledby="model-heading" closedby="any"
      ref={ref} onClose={event => { if (!event.currentTarget.open) close(); }}>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <header className="dialog-heading">
          <div>
            <h2 id="model-heading">Connect a chat model</h2>
            <p>{chat.provider.configured
              ? 'Use a model from the provider set up on this computer.'
              : 'Start Ollama with a model installed, or use Advanced setup for another provider.'}</p>
          </div>
          <ActionButton type="button" className="synod-icon-button" aria-label="Close settings"
            onClick={() => ref.current?.close()}><X size={17} /></ActionButton>
        </header>
        {models.length > 0 && <>
          <label htmlFor="offered-models">Available models</label>
          <SelectField id="offered-models" disabled={saving} value={models.includes(model) ? model : ''}
            onChange={event => { change(event.target.value); input.current?.focus(); }}>
            <option value="">Enter manually</option>
            {models.map(id => <option key={id} value={id}>{id}</option>)}
          </SelectField>
        </>}
        <label htmlFor="browser-model">Model ID</label>
        <InputField id="browser-model" ref={input} value={value} autoComplete="off" spellCheck={false}
          aria-describedby="model-hint" placeholder="e.g. qwen2.5:7b" maxLength={120}
          readOnly={saving} onChange={event => change(event.target.value)} />
        <p id="model-hint">{chat.preferences ? 'Saved on this computer.' : 'Used in this tab only.'}
          {selected && ' Leave blank to clear.'} {check && 'Testing never sends a chat message.'}</p>
        <div className="web-model-actions">
          {check && <ActionButton type="button" className="synod-button" disabled={saving || testing}
            onClick={() => void test(model)}>Test connection</ActionButton>}
          <ActionButton className="synod-button synod-primary" disabled={saving || (!model && !selected)}>
            {!model && selected ? 'Clear model' : failed && model ? 'Save anyway' : 'Save model'}
          </ActionButton>
        </div>
        <p role="status">{testing ? 'Checking provider…' : current && modelFeedback(current, model)}</p>
        {problem && <p role="alert" className="dialog-error">{problem}</p>}
        <details>
          <summary>Advanced setup</summary>
          <p>The default local endpoint is <code>http://127.0.0.1:11434/v1/chat/completions</code>.</p>
          <p>For another OpenAI-compatible provider, set <code>SYNOD_CHAT_URL</code> to its full chat
            completions URL. Use HTTPS or a loopback address. If required, set <code>SYNOD_CHAT_KEY</code>
            {' '}on the host. Restart Synod after changing these settings.</p>
          <p>Your provider receives your messages and may charge for replies.</p>
        </details>
      </form>
    </dialog>
  );
}
