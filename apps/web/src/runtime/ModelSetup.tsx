import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { ActionButton, InputField, SelectField } from '@synod/ui/components/Controls';
import { chatError, modelFeedback, validModel, type ModelCheck } from '../adapters/webConversation';
import type { ModelStatus } from './chatSession';
import { AgentSetup, type TaskSetup } from './AgentSetup';
import type { WebChat } from './webRuntime';

const isCodex = (id: string) => id.startsWith('@codex/');
const display = (id: string) => isCodex(id) ? id.slice(7) : id;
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
  return <ActionButton className="web-model-status" onClick={open} aria-haspopup="dialog"
      title="Setup · Chat model and coding agents">
      <b>Setup</b><span aria-live="polite">Chat model · {label}{model ? ' · ' + (isCodex(model) ? 'Codex · ' : '') + display(model) : ' · Local or Codex'}</span><ChevronDown size={13} />
    </ActionButton>;
}

export function ModelDialog({ chat, selected, checked, save, close, setup, startAgents = false }: {
  setup?: TaskSetup;
  startAgents?: boolean;
  chat: WebChat;
  selected: string;
  checked(model: string, status: ModelCheck['status']): void;
  save(model: string, status?: ModelCheck['status']): Promise<void>;
  close(saved?: boolean): void;
}) {
  const [agents,showAgents] = useState(startAgents);
  const [visited,visit] = useState(startAgents);
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [value, setValue] = useState(selected);
  const [hosted, chooseHosted] = useState(isCodex(selected));
  const [result, setResult] = useState<{ model: string; check: ModelCheck }>();
  const [problem, setProblem] = useState('');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const check = chat.preferences?.check;
  const model = value.trim();
  const current = result?.model === model ? result.check : undefined;
  const models = (result?.check.models ?? []).filter(id => isCodex(id) === hosted);
  const listed = models.includes(model);
  const failed = current && current.status !== 'available' && current.status !== 'reachable';

  async function test(id: string, codex = hosted) {
    if (!check) return;
    const n = ++request.current;
    setProblem('');
    if (id && (!validModel(id) || isCodex(id) !== codex)) {
      setTesting(false);
      setProblem('Enter a model ID without spaces, such as qwen2.5:7b.');
      return;
    }
    setTesting(true);
    try {
      const answer = await check(codex && !id ? '@codex' : id);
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

  const discover = useEffectEvent(() => { if (!startAgents) void test(selected); });
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    if (startAgents) dialog.querySelector<HTMLButtonElement>('.setup-tabs [aria-pressed="true"]')?.focus();
    else input.current?.focus();
    let live = true;
    // A discarded StrictMode mount must not issue a duplicate provider request.
    queueMicrotask(() => { if (live) discover(); });
    return () => { live = false; dialog.close(); };
  }, [startAgents]);

  async function submit() {
    if (saving || (!model && !selected) || (hosted && model && !listed)) return;
    if (model && (!validModel(model) || isCodex(model) !== hosted)) {
      setProblem('Enter a model ID without spaces, such as qwen2.5:7b.');
      input.current?.focus();
      return;
    }
    setProblem('');
    setSaving(true);
    try {
      let status = hosted && listed ? 'available' as const : current?.status;
      if (check && model && !current && !hosted) {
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
  function pickProvider(next: boolean) {
    if (next === hosted) return;
    const id = isCodex(selected) === next ? selected : '';
    ++request.current;
    chooseHosted(next); setResult(undefined); change(id);
    void test(id, next);
  }
  const codexStatus = result?.check.status;
  return (
    <dialog className="synod-dialog web-model" aria-labelledby="model-heading" closedby="any"
      ref={ref} onClose={event => { if (!event.currentTarget.open) close(); }}>

        <header className="dialog-heading">
          <div>
            <h2 id="model-heading">Setup</h2>
          </div>
          <ActionButton type="button" className="synod-icon-button" aria-label="Close settings"
            onClick={() => ref.current?.close()}><X size={17} /></ActionButton>
        </header>
      {setup && <div className="setup-tabs" role="group" aria-label="Setup section">
        <button type="button" disabled={saving} aria-pressed={!agents} onClick={() => {
          showAgents(false);
          if (!result && !testing) void test(model);
        }}>Chat model</button>
        <button type="button" disabled={saving} aria-pressed={agents} onClick={() => { visit(true); showAgents(true); }}>Coding agents</button>
      </div>}
      {visited && setup && <div hidden={!agents}><AgentSetup setup={setup} chat={chat}/></div>}
      {!agents &&
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <p>Choose where to send ordinary messages and chat history. Project tasks use a separate coding agent.</p>
        <div className="provider-options" role="group" aria-label="Chat provider">
          <button type="button" disabled={saving} aria-pressed={!hosted} onClick={() => pickProvider(false)}>
            {chat.provider.configured ? 'Configured server' : 'Local server'}<small>{chat.provider.configured ? 'OpenAI compatible' : 'Ollama or llama.cpp'}</small>
          </button>
          <button type="button" disabled={saving} aria-pressed={hosted} onClick={() => pickProvider(true)}>
            OpenAI Codex<small>Hosted · CLI sign-in</small>
          </button>
        </div>
        {hosted ? <>
          <label htmlFor="codex-model">Codex model</label>
          <SelectField id="codex-model" disabled={saving || testing || !models.length}
            value={listed ? model : ''} onChange={event => change(event.target.value)}>
            <option value="">{testing ? 'Checking Codex…' : 'Select a model'}</option>
            {models.map(id => <option key={id} value={id}>{display(id)}</option>)}
          </SelectField>
          <p>Uses your Codex CLI sign-in. Messages and prior turns in this chat go to OpenAI and count toward your usage. Start a new chat to keep earlier messages private.</p>
          {!!selected && isCodex(selected) && <button type="button" className="synod-button" disabled={saving}
            onClick={() => change('')}>Clear selection</button>}
        </> : <>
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
        </>}
        <div className="web-model-actions">
          {check && <ActionButton type="button" className="synod-button" disabled={saving || testing}
            onClick={() => void test(model)}>Test connection</ActionButton>}
          <ActionButton className="synod-button synod-primary" disabled={saving || (!model && (!selected || isCodex(selected) !== hosted)) || (hosted && (testing || (!!model && !listed)))}>
            {!model && selected ? 'Clear model' : !hosted && failed && model ? 'Save anyway' : 'Save model'}
          </ActionButton>
        </div>
        <p role="status">{testing ? 'Checking provider…' : !hosted ? current && modelFeedback(current, model)
          : codexStatus === 'configuration' ? 'Check the Codex installation. If SYNOD_CODEX_EXE is set, it must point to the native Codex executable using an absolute path (codex.exe on Windows). Restart Synod after changing it.'
          : codexStatus === 'authentication' ? 'Sign in with codex login, then test again.'
          : !models.length ? 'No models available. Check Codex CLI and your connection, then retry.'
          : model && !listed ? 'Saved model unavailable. Choose another model.'
          : 'Signed in · ' + models.length + ' models available'}</p>
        {problem && <p role="alert" className="dialog-error">{problem}</p>}
        <details>
          <summary>Advanced setup</summary>

          <p>For a custom Codex installation, set <code>SYNOD_CODEX_EXE</code> to the full path of a trusted <code>codex.exe</code> before launch. Keep credentials in the CLI.</p>
          <p>The default local endpoint is <code>http://127.0.0.1:11434/v1/chat/completions</code>.</p>
          <p>For another OpenAI-compatible provider, set <code>SYNOD_CHAT_URL</code> to its full chat
            completions URL. Use HTTPS or a loopback address. If required, set <code>SYNOD_CHAT_KEY</code>
            {' '}on the host. Restart Synod after changing these settings.</p>
          <p>Your provider receives your messages and may charge for replies.</p>
        </details>
      </form>}
    </dialog>
  );
}
