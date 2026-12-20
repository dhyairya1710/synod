import {
  modelPreferences, readProviderInfo, supportsChat, webConversation,
  type ConversationTransport, type ModelTransport, type ProviderInfo,
} from '../adapters/webConversation';
import { webTasks, type TaskAPI } from '../adapters/webTasks';
import { check as assertValid, response, webProject, type ProjectTransport } from '../adapters/webProject';
import { webWorkflows, type WorkflowTransport } from '../adapters/webWorkflows';

type Endpoint = 'health' | 'session' | 'capabilities';

export interface WebTransport {
  read(name: Endpoint): Promise<unknown>;
  readonly conversations?: ConversationTransport;
  readonly chatModel?: ModelTransport;
  readonly workspace?: ProjectTransport;
  readonly workflows?: WorkflowTransport;
}

declare global {
  interface Window {
    readonly synodWeb?: WebTransport;
  }
}

const flags = [
  'embeddedFrontend', 'conversation', 'workflows', 'streaming',
  'terminal', 'fileModification', 'workspaceInspection',
] as const;

export type WebCapabilities = Readonly<Record<typeof flags[number], boolean>>;
export interface WebChat {
  tasks?: TaskAPI;
  openProject?: (fallback?: boolean) => Promise<{ project: NonNullable<ReturnType<typeof webProject>>; workflows?: ReturnType<typeof webWorkflows> }>;
  api: ReturnType<typeof webConversation>;
  preferences: ReturnType<typeof modelPreferences>;
  provider: ProviderInfo;
  inspect(): Promise<ProviderInfo>;
}
export type WebStatus =
  | { state: 'initializing'; chat?: WebChat }
  | { state: 'connected'; capabilities: WebCapabilities; chat?: WebChat;
      project?: ReturnType<typeof webProject>; workflows?: ReturnType<typeof webWorkflows> }
  | { state: 'disconnected'; chat?: WebChat }
  | { state: 'error'; reason: 'authentication' | 'bootstrap' | 'version' | 'malformed' | 'transport' };

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isWebTransport(value: unknown): value is WebTransport {
  return record(value) && typeof value.read === 'function';
}

function failure(error: unknown): WebStatus {
  // Accept only the bootstrap helper's public codes. Never retain a thrown value.
  let code: unknown;
  try {
    code = record(error) ? error.code : undefined;
  } catch {
    return { state: 'error', reason: 'transport' };
  }
  switch (code) {
    case 'authentication':
    case 'bootstrap':
    case 'version':
    case 'malformed':
    case 'transport':
      return { state: 'error', reason: code };
    default:
      return { state: 'disconnected' };
  }
}

class InvalidReply extends Error {
  constructor(readonly code: 'transport' | 'malformed' | 'version') {
    super(code);
  }
}

async function read(transport: WebTransport, name: Endpoint) {
  const pending = transport.read(name);
  if (!pending || typeof pending.then !== 'function') throw new InvalidReply('transport');
  const reply = await pending;
  if (!record(reply) || !Number.isSafeInteger(reply.version)) throw new InvalidReply('malformed');
  if (reply.version !== 1) throw new InvalidReply('version');
  return reply;
}

async function check(transport: WebTransport, previous: WebStatus, current: () => boolean): Promise<WebStatus> {
  try {
    const health = await read(transport, 'health');
    if (health.status !== 'ok') return { state: 'error', reason: 'malformed' };
    // Every health read is authenticated. The chat adapter survives a transient outage.
    if (previous.state === 'connected' || !current()) return previous;
    const session = await read(transport, 'session');
    if (!current()) return previous;
    if (session.authenticated === false) return { state: 'error', reason: 'authentication' };
    if (session.authenticated !== true) return { state: 'error', reason: 'malformed' };
    const reply = await read(transport, 'capabilities');
    const capabilities = {} as Record<typeof flags[number], boolean>;
    for (const flag of flags) {
      const value = reply[flag];
      if (typeof value !== 'boolean') return { state: 'error', reason: 'malformed' };
      capabilities[flag] = value;
    }
    const connected = { state: 'connected' as const, capabilities: Object.freeze(capabilities) };
    if (!capabilities.conversation || !capabilities.streaming || !supportsChat(transport.conversations)) {
      return connected;
    }
    const provider = readProviderInfo(reply.provider);
    const prior = previous.state === 'initializing' ? previous.chat : undefined;
    const project = capabilities.workspaceInspection ? webProject(transport.workspace) : undefined;
    const workflows = project && capabilities.workflows ? webWorkflows(transport.workflows, capabilities.fileModification) : undefined;
    return { ...connected, project, workflows, chat: {
      tasks: prior?.tasks ?? webTasks(transport.workspace),
      openProject: transport.workspace?.open ? async fallback => {
        const wire = transport.workspace!;
        const launch = fallback ? wire.confirm : wire.open;
        assertValid(launch);
        // A previous confirmation may have succeeded just before a disconnect.
        if (!wire.opening || response(await wire.opening()).status !== 'ready') {
          const opened = response(await launch());
          assertValid(opened.opened === true);
        }
        const fresh = await read(transport, 'capabilities');
        const granted = fresh.workspaceInspection === true && webProject(transport.workspace);
        assertValid(granted);
        return {
          project: granted,
          workflows: fresh.workflows === true ? webWorkflows(transport.workflows, fresh.fileModification === true) : undefined,
        };
      } : undefined,
      api: prior?.api ?? webConversation(transport.conversations),
      preferences: prior?.preferences ?? modelPreferences(transport.chatModel),
      provider,
      inspect: async () => readProviderInfo((await read(transport, 'capabilities')).provider),
    } };
  } catch (error) {
    return failure(error);
  }
}

// One external store per launch. StrictMode can subscribe, dispose and subscribe
// again before the first microtask. No work starts for the discarded subscription.
export function webRuntime(transport: WebTransport) {
  const listeners = new Set<() => void>();
  let status: WebStatus = { state: 'initializing' };
  let generation = 0;
  let timer: ReturnType<typeof setTimeout>;

  function publish(next: WebStatus) {
    if (status === next) return;
    if ((next.state === 'disconnected' || next.state === 'initializing') &&
        status.state !== 'error' && status.chat) next = { ...next, chat: status.chat };
    status = next;
    for (const listener of listeners) listener();
  }

  function probe() {
    const id = ++generation;
    clearTimeout(timer);
    timer = setTimeout(() => {
      generation++;
      publish({ state: 'disconnected' });
    }, 20_000);
    void check(transport, status, () => id === generation).then((next) => {
      if (id !== generation) return;
      clearTimeout(timer);
      if (next.state === 'connected') timer = setTimeout(probe, 10_000);
      publish(next);
    });
  }

  return {
    getSnapshot: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        const id = ++generation;
        queueMicrotask(() => {
          if (id === generation) probe();
        });
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        generation++;
        clearTimeout(timer);
        status = { state: 'initializing' };
      };
    },
    retry() {
      if (!listeners.size || status.state !== 'disconnected') return;
      publish({ state: 'initializing' });
      probe();
    },
  };
}

export type WebRuntime = ReturnType<typeof webRuntime>;
