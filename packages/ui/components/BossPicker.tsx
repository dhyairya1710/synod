import { useId, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ClipboardCopy,
  Code2,
  Command,
  MessagesSquare,
  Orbit,
  RefreshCw,
  Server,
  ShieldCheck,
  SquareTerminal,
  Triangle,
} from 'lucide-react';
import { labels, routes, type Routes } from '@synod/shared/workflows/boss';
import {
  agents,
  agentId,
  handoff,
  preset,
  selectedBoss,
  type AgentId,
  type BossChoice,
} from '@synod/shared/utils/agents';
import { ActionButton, InputField, SelectField } from './Controls';
import { serverRoute, type useDiscovery } from '@synod/shared/utils/discovery';
import './BossPicker.css';

const icons = {
  codex: SquareTerminal,
  antigravity: Triangle,
  chatgpt: Orbit,
  claude: MessagesSquare,
  cursor: Code2,
  manual: ClipboardCopy,
  server: Server,
};
const roles = Object.keys(routes) as (keyof Routes)[];
const browserApps: AgentId[] = ['chatgpt', 'claude', 'antigravity'];
export function BossPicker({
  value,
  change,
  discovery,
}: {
  value: Routes;
  change: (value: Routes) => void;
  discovery: ReturnType<typeof useDiscovery>;
}) {
  const preview = discovery.simulated;
  const group = useId();
  const { scan, failed, refresh } = discovery;
  const choice = selectedBoss(value);
  const found = preview ? browserApps : (scan?.installed ?? []);
  const apps = Array.from(
    new Set([
      ...found,
      ...Object.values(value)
        .map(agentId)
        .filter((id): id is AgentId => !!id),
    ]),
  );
  const [custom, setCustom] = useState(value);
  const [advanced, setAdvanced] = useState(
    !preview && roles.some((k) => k !== 'triage_grill' && value[k] !== preset(choice, value.triage_grill)[k]),
  );
  const isServer = choice === 'server';
  const busy = !preview && !scan && !failed;
  function select(id: BossChoice) {
    if (isServer) setCustom(value);
    change(
      id === 'server'
        ? selectedBoss(custom) === 'server'
          ? custom
          : preset(id)
        : preview && id !== 'manual'
          ? { ...routes, triage_grill: '@' + id }
          : preset(id),
    );
    setAdvanced(false);
  }
  function option(id: BossChoice) {
    const Icon = id === 'manual' && preview ? Bot : icons[id];
    const selected = id === choice;
    const name =
      id === 'manual'
        ? preview
          ? 'Synod demo'
          : 'Manual handoff'
        : id === 'server'
          ? 'Model server'
          : agents[id];
    const subtitle =
      id === 'manual'
        ? preview
          ? 'Try the full workflow with sample replies.'
          : 'Built-in questions, then prompts for any AI app.'
        : id === 'server'
          ? 'Connect a local or hosted chat model.'
          : id === 'codex'
            ? 'Use the Codex CLI with your account.'
            : preview
              ? 'Bring back interview questions from ' + name + '.'
              : 'Copy prompts and paste replies from ' + name + '.';
    const missing = id !== 'manual' && id !== 'server' && !found.includes(id);
    return (
      <label className="agent-option" key={id}>
        <InputField
          type="radio"
          aria-describedby={group + id}
          name={group}
          checked={selected}
          onChange={() => select(id)}
          aria-label={name}
        />
        <span className="agent-tile">
          <span className="agent-icon">
            <Icon size={21} strokeWidth={1.7} />
          </span>
          <span className="agent-copy">
            <strong>{name}</strong>
            <small id={group + id}>{subtitle}</small>
          </span>
          <span className="agent-method">
            {missing
              ? busy
                ? 'Checking'
                : 'Not found'
              : id === 'codex'
                ? 'Direct'
                : id === 'server'
                  ? 'API'
                  : id === 'manual' && preview
                    ? 'Offline'
                    : 'Copy & paste'}
          </span>
          <span className="agent-check">
            <Check size={13} strokeWidth={3} />
          </span>
        </span>
      </label>
    );
  }
  const showEditor = advanced || isServer;
  const serverId = serverRoute(value.triage_grill) ? value.triage_grill : '';
  return (
    <div className="boss-picker" data-preview={preview}>
      <fieldset>
        <legend className="sr-only">Choose how Synod handles workflow stages</legend>
        {!preview && (
          <div className="agent-scan">
            <span role="status">
              {busy
                ? 'Checking installed apps…'
                : failed
                  ? 'Couldn’t check installed apps'
                  : found.length
                    ? found.length + ' detected on this computer'
                    : 'No supported apps detected'}
            </span>
            <ActionButton type="button" disabled={busy} onClick={refresh}>
              <RefreshCw size={14} /> Rescan
            </ActionButton>
          </div>
        )}
        {preview && option('manual')}
        {apps.map(option)}
        {!preview && (
          <>
            <div className="agent-subhead">Other ways to connect</div>
            {option('manual')}
            {option('server')}
          </>
        )}
      </fieldset>
      {!preview && isServer && (
        <div className="agent-server">
          <label>
            Model ID
            <InputField
              placeholder="Enter the server’s model ID"
              value={serverId}
              spellCheck={false}
              onChange={(e) =>
                change(
                  advanced ? { ...value, triage_grill: e.target.value } : preset('server', e.target.value),
                )
              }
            />
          </label>
          <p>{scan?.origin || 'Checking SYNOD_CHAT_URL…'} · Connectivity untested</p>
        </div>
      )}
      {!preview && (
        <div className="delegation">
          <ActionButton type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
            <Command size={15} /> Customize delegation <ChevronDown size={16} />
          </ActionButton>
          {advanced && (
            <div className="agent-roles">
              {roles
                .filter((k) => k !== 'triage_grill')
                .map((k) => {
                  const model = value[k];
                  const customModel = serverRoute(model);
                  const update = (v: string) => change({ ...value, [k]: v });
                  return (
                    <div key={k}>
                      <label>
                        {labels[k]}
                        <SelectField
                          aria-label={labels[k]}
                          value={customModel ? 'server' : model}
                          onChange={(e) => update(e.target.value === 'server' ? serverId : e.target.value)}
                        >
                          {k === 'compactor' ? (
                            <option value="local">Built-in</option>
                          ) : (
                            <option value="manual">Manual handoff</option>
                          )}
                          {apps
                            .filter((id) => k !== 'compactor' || id === 'codex')
                            .map((id) => (
                              <option key={id} value={'@' + id}>
                                {agents[id]}
                                {id === 'codex' ? ' · Direct' : ' · Copy & paste'}
                              </option>
                            ))}
                          <option value="server">Model server</option>
                        </SelectField>
                      </label>
                      {customModel && (
                        <InputField
                          aria-label={labels[k] + ' model ID'}
                          value={model}
                          placeholder="Model ID"
                          onChange={(e) => update(e.target.value)}
                        />
                      )}
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      )}
      <aside className="agent-disclosure">
        <ShieldCheck size={17} />
        <span>
          {preview
            ? 'This browser cannot scan apps. You can copy an interview prompt. Later stages use simulated replies.'
            : Object.values(value).some((v) => v === '@codex' || serverRoute(v))
              ? 'Direct requests share task content and approved files. Sign-in and usage fees may apply.'
              : handoff(value.triage_grill)
                ? 'You decide what to share. Synod prepares each prompt and waits for the reply.'
                : 'No sign-in required. Synod asks the questions and prepares prompts for each stage.'}
          {showEditor &&
            !preview &&
            Object.values(value).some(serverRoute) &&
            ' Configure the endpoint with SYNOD_CHAT_URL.'}
        </span>
      </aside>
    </div>
  );
}
