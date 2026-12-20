import type { ProjectAPI } from '@synod/shared/contracts/native';
import { chatError } from './webConversation';

export interface ProjectTransport {
  eligibility?(runner: string, model: string): Promise<unknown>;
  cancelProbe?(): Promise<unknown>;
  opening?(): Promise<unknown>;
  confirm?(): Promise<unknown>;
  probe?(runner: string, model: string): Promise<unknown>;
  agents?(): Promise<unknown>;
  open?(): Promise<unknown>;
  tasks?(input?: unknown): Promise<unknown>;
  info(): Promise<unknown>;
  list(path: string): Promise<unknown>;
  read(path: string): Promise<unknown>;
}

const messages = {
  authentication: 'Session expired. Restart Synod and use the new link.',
  invalid_path: 'This path is outside the supported project scope.',
  file_unavailable: 'This project item is unavailable. Refresh the folder and try again.',
  permission_denied: 'Access denied. Check permissions on the host.',
  binary_file: 'Preview supports UTF-8 text files only.',
  file_too_large: 'Choose a text file up to 32 KiB.',
  workspace_required: 'Restart Synod with --workspace and a project folder.',
  workspace_busy: 'Another workflow is using this project. Check its status before starting another task.',
  stale_revision: 'This file changed. Refresh files and review the latest contents before starting again.',
  invalid_state: 'The workflow has changed. Refresh its status before taking another action.',
  invalid_input: 'Check the file, task length and model ID.',
  invalid_response: 'The model returned an invalid proposal. Try a different model or a more specific task.',
  no_change: 'The model proposed no changes.',
  invalid_json_file: 'The approved JSON file could not be parsed. Inspect its contents before starting a new workflow.',
  verification_mismatch: 'The file no longer matches the approved bytes. Your newer edits have been kept.',
  read_only: 'This host supports reviewing proposals only.',
  write_restored: 'Write failed. Synod restored and checked the original file.',
  partial_write: 'The file may be partially written or changed elsewhere. Compare it with the saved original before continuing.',
  apply_unconfirmed: 'Save status unknown. Restart Synod with the same project to reconcile the file.',
  workspace_unavailable: 'Cannot coordinate project access. Check the directory and Git metadata.',
  execution_failed: 'The proposal step failed. Check the project and start a new workflow.',
  stale_guidance: 'AGENTS.md changed. Start a new task and review the current instructions.',
  role_unavailable: 'A selected model or endpoint is unavailable. Start a new task and check project roles.',
  invalid_advice: 'An agent returned empty or oversized advice. Shorten its instructions or change the model.',
  invalid_plan: 'Boss AI could not produce a distinct plan. Try a clearer task or a different model.',
  invalid_rule: 'Boss AI did not return a single new rule. Try a more specific request.',
  timeout: 'The workflow timed out. Check the model server before starting another task.',
  interrupted: 'Execution was interrupted. Check the saved workflow before starting another task.',
  storage: 'Synod could not read or save workflow history. Check the host storage.',
  not_found: 'This workflow could not be found. Refresh the history.',
  malformed: 'Synod could not validate the project data.',
  disconnected: 'Check the connection to the local server and retry.',
  request_failed: 'Synod could not confirm the operation. Refresh before trying again.',
};

export function projectMessage(error: unknown): string {
  try {
    const code = record(error) && error.code;
    if (typeof code === 'string' && Object.hasOwn(messages, code)) return messages[code as keyof typeof messages];
    if (typeof code === 'string' && (code.startsWith('provider_') || code === 'unsupported_model')) {
      const provider = chatError({ code });
      if (provider.code === code) return provider.message;
    }
  } catch { /* Keep transport diagnostics private. */ }
  return messages.request_failed;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function check(ok: unknown, code: keyof typeof messages = 'malformed'): asserts ok {
  if (!ok) throw Object.assign(new Error(messages[code]), { code });
}

export function response(raw: unknown) {
  check(record(raw) && raw.version === 1);
  return raw;
}

function safeName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
    value !== '.' && value !== '..' && !/[\\/:]/.test(value) && !value.includes('\0');
}

export function relative(path: string) {
  const parts = path.split('/');
  return new TextEncoder().encode(path).length <= 1024 && parts.length <= 32 && parts.every(safeName);
}

export function webProject(transport?: ProjectTransport): ProjectAPI | undefined {
  if (!transport || typeof transport.info !== 'function' || typeof transport.list !== 'function' ||
      typeof transport.read !== 'function') return;
  return {
    async info() {
      const { id, name } = response(await transport.info());
      check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) && safeName(name));
      return { id, name };
    },
    async list(path) {
      check(!path || relative(path), 'invalid_path');
      const { entries, truncated } = response(await transport.list(path));
      check(Array.isArray(entries) && entries.length <= 128 && typeof truncated === 'boolean');
      const names = new Set<string>();
      return { truncated, entries: entries.map(item => {
        check(record(item) && safeName(item.name) && !names.has(item.name) && typeof item.directory === 'boolean');
        names.add(item.name);
        return { name: item.name, directory: item.directory };
      }) };
    },
    async read(path) {
      check(relative(path), 'invalid_path');
      const data = response(await transport.read(path));
      const { text, revision } = data;
      check(path === data.path && typeof text === 'string' && !text.includes('\0') &&
        new TextEncoder().encode(text).length <= 32768 && typeof revision === 'string' && /^[0-9a-f]{64}$/.test(revision));
      return { path, text, revision };
    },
  };
}
