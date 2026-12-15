import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import type { ChatMessage, Conversation, ConversationSummary } from '@synod/shared/conversation/types';
import { CONVERSATION_LIMITS, isConversationUuid, isSafeNonBlankText, validateConversationId } from '@synod/shared/conversation/validation';

export const CONVERSATION_SCHEMA_VERSION = 1;
export const MAX_TURNS = 500;
export const MAX_HISTORY_CHARS = 2_000_000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;

export interface StoredConversationRecord {
  schemaVersion: typeof CONVERSATION_SCHEMA_VERSION;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  workspace?: string;
  messages: ChatMessage[];
  processedRequestIds: string[];
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function isValidMessage(raw: unknown, conversationId: string): raw is ChatMessage {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  return (
    typeof m.id === 'string' &&
    m.id.length > 0 && m.id.length <= 128 && Object.keys(m).length === 6 &&
    m.conversationId === conversationId &&
    (m.role === 'user' || m.role === 'assistant') &&
    typeof m.content === 'string' &&
    !m.content.includes('\0') && m.content.length <= CONVERSATION_LIMITS.maxResponseChars &&
    typeof m.createdAt === 'string' && Number.isFinite(Date.parse(m.createdAt)) &&
    (m.status === 'complete' ||
      m.status === 'streaming' ||
      m.status === 'stopped' ||
      m.status === 'error')
  );
}

function normalizeLoadedRecord(raw: unknown, expectedId: string): StoredConversationRecord {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('Conversation record is corrupted or unreadable.');
  }
  const obj = raw as Record<string, unknown>;
  if (
    obj.schemaVersion !== CONVERSATION_SCHEMA_VERSION ||
    obj.id !== expectedId ||
    !isSafeNonBlankText(obj.title, CONVERSATION_LIMITS.maxTitleChars) ||
    typeof obj.createdAt !== 'string' || !Number.isFinite(Date.parse(obj.createdAt)) ||
    typeof obj.updatedAt !== 'string' || !Number.isFinite(Date.parse(obj.updatedAt)) ||
    !Array.isArray(obj.messages) ||
    obj.messages.length > MAX_TURNS * 2 ||
    !obj.messages.every((m) => isValidMessage(m, expectedId)) ||
    new Set(obj.messages.map(m => m.id)).size !== obj.messages.length
  ) {
    throw Error('Conversation record is corrupted or unreadable.');
  }
  if (obj.workspace !== undefined && !isSafeNonBlankText(obj.workspace, CONVERSATION_LIMITS.maxWorkspaceChars)) {
    throw Error('Conversation record is corrupted or unreadable.');
  }
  const processedRequestIds = obj.processedRequestIds;
  if (!Array.isArray(processedRequestIds) || processedRequestIds.length > MAX_TURNS ||
      processedRequestIds.length * 2 !== obj.messages.length ||
      !obj.messages.every((m, i) => i % 2 === 0
        ? m.role === 'user' && m.status === 'complete' && isSafeNonBlankText(m.content, CONVERSATION_LIMITS.maxMessageChars)
        : m.role === 'assistant' && (m.status !== 'complete' || !!m.content.trim())) ||
      obj.messages.reduce((n, m) => n + m.content.length, 0) > MAX_HISTORY_CHARS ||
      !processedRequestIds.every(key => isSafeNonBlankText(key, CONVERSATION_LIMITS.maxRequestIdChars)) ||
      new Set(processedRequestIds).size !== processedRequestIds.length)
    throw Error('Conversation record is corrupted or unreadable.');

  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    id: obj.id,
    title: obj.title,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
    ...(obj.workspace ? { workspace: obj.workspace } : {}),
    messages: obj.messages.map((m) => ({
      ...m,
      // Streams cannot survive host restart; reconcile stale streaming rows honestly.
      status: m.status === 'streaming' ? 'stopped' : m.status,
    })),
    processedRequestIds,
  };
}

export function toPublicConversation(record: StoredConversationRecord): Conversation {
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.workspace ? { workspace: record.workspace } : {}),
    messages: record.messages.map((m) => ({ ...m })),
  };
}

export function toConversationSummary(record: StoredConversationRecord): ConversationSummary {
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.workspace ? { workspace: record.workspace } : {}),
  };
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    const mode = await fs.stat(filePath).then(
      (s) => s.mode & 0o777,
      () => 0o600,
    );
    const data = JSON.stringify(value);
    if (Buffer.byteLength(data) > MAX_FILE_BYTES) throw Error('Conversation exceeds the storage limit.');
    await fs.writeFile(tmp, data, { flag: 'wx', mode, flush: true });
    await fs.rename(tmp, filePath);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {});
  }
}

export class ConversationStore {
  readonly root: string;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly deletedIds = new Set<string>();

  constructor(root: string) {
    this.root = root;
  }

  private fileFor(id: string): string {
    return path.join(this.root, `${id}.json`);
  }

  private withLock<T>(id: string, task: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(id, settled);
    void settled.then(() => {
      if (this.locks.get(id) === settled) {
        this.locks.delete(id);
      }
    });
    return next;
  }

  isDeleted(id: string): boolean {
    return this.deletedIds.has(id);
  }

  async list(): Promise<ConversationSummary[]> {
    const entries = await fs.readdir(this.root).catch((err) => {
      if (isMissing(err)) return [] as string[];
      throw err;
    });
    const summaries: ConversationSummary[] = [];
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -5);
      if (!isConversationUuid(id) || this.deletedIds.has(id)) continue;
      const record = await this.get(id).catch(() => null);
      if (record && !this.deletedIds.has(id)) {
        summaries.push(toConversationSummary(record));
      }
    }
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  private async readRaw(id: string): Promise<StoredConversationRecord> {
    validateConversationId(id);
    if (this.deletedIds.has(id)) throw Error('Conversation not found.');
    const file = this.fileFor(id);
    const info = await fs.lstat(file).catch(err => {
      if (isMissing(err)) throw Error('Conversation not found.');
      throw err;
    });
    if (!info.isFile() || info.size > MAX_FILE_BYTES) throw Error('Invalid conversation file.');
    const rawText = await fs.readFile(file, 'utf8').catch((err) => {
      if (isMissing(err)) throw Error('Conversation not found.');
      throw err;
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw Error('Conversation record is corrupted or unreadable.');
    }
    return normalizeLoadedRecord(parsed, id);
  }

  async get(id: string): Promise<StoredConversationRecord> {
    validateConversationId(id);
    return this.withLock(id, () => this.readRaw(id));
  }

  async create(record: StoredConversationRecord): Promise<StoredConversationRecord> {
    validateConversationId(record.id);
    this.deletedIds.delete(record.id);
    return this.withLock(record.id, async () => {
      await atomicWriteJson(this.fileFor(record.id), record);
      return record;
    });
  }

  async update(
    id: string,
    mutator: (current: StoredConversationRecord) => StoredConversationRecord | void,
  ): Promise<StoredConversationRecord> {
    validateConversationId(id);
    return this.withLock(id, async () => {
      if (this.deletedIds.has(id)) {
        throw Error('Conversation was deleted.');
      }
      const current = await this.readRaw(id);
      const updated = mutator(current) ?? current;
      if (updated.processedRequestIds.length > MAX_TURNS) throw Error('Conversation is full.');
      if (this.deletedIds.has(id)) {
        throw Error('Conversation was deleted.');
      }
      await atomicWriteJson(this.fileFor(id), updated);
      return updated;
    });
  }

  async remove(id: string): Promise<void> {
    validateConversationId(id);
    this.deletedIds.add(id);
    try {
      await this.withLock(id, async () => {
        await fs.rm(this.fileFor(id), { force: true });
      });
    } catch {
      this.deletedIds.delete(id);
      throw Error('Conversation storage could not delete the record.');
    }
  }
}
