import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';

type Storage = Pick<Electron.SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>
  & Partial<Pick<Electron.SafeStorage,'getSelectedStorageBackend'>>;

const rules = {
  default_plan_runner: /^(claude|codex|clipboard|browser_handoff|claude_cli|codex_cli)$/,
  default_implement_runner: /^(claude|codex|clipboard|browser_handoff|claude_cli|codex_cli)$/,
  default_verify_runner: /^(claude|codex|clipboard|browser_handoff|claude_cli|codex_cli)$/,
  default_repo_path: /^.{0,4096}$/s,
  default_verify_command: /^.{0,16384}$/s,
};
type Defaults = Partial<Record<keyof typeof rules | 'default_max_concurrency', string>>;

export function record(value: unknown): asserts value is Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw Error('Invalid settings or options');
}

function defaults(value: unknown, legacy = false): Defaults {
  record(value);
  const result: Defaults = {};
  for (const [name, field] of Object.entries(value)) {
    if (!Object.hasOwn(rules,name) && name !== 'default_max_concurrency') {
      if (legacy) continue;
      throw Error('Invalid settings field');
    }
    const key = name as keyof Defaults;
    const pattern = key === 'default_max_concurrency' ? /^[1-4]$/ : rules[key];
    if (typeof field !== 'string' || field.includes('\0') || !pattern.test(field)) throw Error('Invalid workspace defaults');
    result[key] = field;
  }
  return result;
}

export class WorkspaceConfig {
  private readonly file: string;
  private readonly storage: Storage;
  private pending = Promise.resolve();

  constructor(file: string, storage: Storage) {
    this.file = file;
    this.storage = storage;
  }

  private secure() {
    return this.storage.isEncryptionAvailable() && this.storage.getSelectedStorageBackend?.() !== 'basic_text';
  }

  private async load(): Promise<Record<string, unknown>> {
    let raw: string;
    try { raw = await fs.readFile(this.file,'utf8'); }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
      throw Error('Cannot read workspace defaults');
    }
    try {
      let value: unknown = JSON.parse(raw);
      record(value);
      if ('encrypted' in value || 'data' in value) {
        if (value.encrypted !== true || typeof value.data !== 'string' || !this.secure()) throw Error();
        value = JSON.parse(this.storage.decryptString(Buffer.from(value.data,'base64')));
        record(value);
        if ('encrypted' in value || 'data' in value) throw Error();
      }
      defaults(value,true);
      return value;
    } catch { throw Error('Cannot unlock or validate workspace defaults. Check the keyring and synod-config.json.'); }
  }

  async read() {
    await this.pending;
    return defaults(await this.load(),true);
  }

  save(input: unknown) {
    const operation = this.pending.then(async () => {
      const updates = defaults(input);
      const next = { ...await this.load(), ...updates };
      let data: string;
      if (this.secure()) {
        data = JSON.stringify({encrypted:true, data:this.storage.encryptString(JSON.stringify(next)).toString('base64')});
      } else {
        // Only non-sensitive preferences may be written without a keyring.
        defaults(next);
        if (next.default_verify_command) throw Error('Unlock the system keyring to save commands.');
        data = JSON.stringify(next);
      }
      const temp = this.file + '.' + randomUUID() + '.tmp';
      try {
        await fs.writeFile(temp,data,{flag:'wx',mode:0o600});
        await fs.rename(temp,this.file);
      } finally { await fs.rm(temp,{force:true}); }
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
}
