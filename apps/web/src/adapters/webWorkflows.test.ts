import { describe, expect, it, vi } from 'vitest';
import { webWorkflows } from './webWorkflows';
import { workflowSession } from '../runtime/workflowSession';

const team = { boss: 'lead', implementer: 'fixture', provider: 'http://127.0.0.1:11434' };
const task = { team, path: 'app.txt', task: 'Change the heading', revision: 'a'.repeat(64), model: 'fixture' };
const id = '65199e35-ba28-4848-a028-25e9099299b0';
const run = { ...task, version: 1, id, status: 'running', error: null, events: ['Working'] };
const transport = () => ({
  roles: vi.fn(), saveRoles: vi.fn(), delegate: vi.fn(),
  approve: vi.fn(), reject: vi.fn(), verify: vi.fn(),
  proposal: vi.fn(async () => ({})),
  list: vi.fn(async () => ({ version: 1, runs: [] as unknown[] })),
  get: vi.fn(async () => run),
  start: vi.fn(async () => run),
  create: vi.fn(async () => ({ ...run, status: 'created' })),
  cancel: vi.fn(async () => ({ ...run, status: 'cancelled' })),
  events: vi.fn(async (_id: string, receive: (value: unknown) => void) => { receive(run); }),
});

describe('native workflows', () => {
  it('binds a start to the reviewed file, revision and model', async () => {
    const wire = transport();
    const api = webWorkflows(wire)!;
    await expect(api.create({ ...task, path: '../file' })).rejects.toThrow();
    expect(wire.create).not.toHaveBeenCalled();
    wire.create.mockResolvedValueOnce({ ...run, path: 'other', status: 'created' });
    await expect(api.create(task)).rejects.toThrow();
    await expect(api.get('../foo')).rejects.toThrow();
    expect(wire.get).not.toHaveBeenCalled();
    await expect(api.events(id, () => {})).rejects.toMatchObject({ code: 'interrupted' });
  });
  it('requires an advertised write capability and binds approval to both hashes', async () => {
    const wire = transport();
    const digest = 'b'.repeat(64);
    const current = { ...run, status: 'review' as const };
    wire.approve.mockResolvedValue({ ...run, status: 'applied' });
    await expect(webWorkflows(wire, false)!.decide(current, digest, 'approve')).rejects.toThrow();
    expect(wire.approve).not.toHaveBeenCalled();
    await expect(webWorkflows(wire, true)!.decide(current, digest, 'approve')).resolves.toMatchObject({ status: 'applied' });
    expect(wire.approve).toHaveBeenCalledWith(current.id, current.revision, digest);
    wire.verify.mockResolvedValue({ ...run, status: 'verification_failed', error: 'verification_mismatch' });
    await expect(webWorkflows(wire, true)!.verify(id)).resolves.toMatchObject({ status: 'verification_failed' });
  });

  it('recovers a running workflow on mount and never replays a start', async () => {
    const wire = transport();
    wire.list.mockResolvedValue({ version: 1, runs: [run] });
    const session = workflowSession(webWorkflows(wire)!);
    const close = session.subscribe(() => {});
    await vi.waitFor(() => expect(session.getSnapshot().current?.status).toBe('running'));
    expect(wire.events).toHaveBeenCalledOnce();
    await session.cancel();
    expect(session.getSnapshot().current?.status).toBe('cancelled');
    close();
    expect(wire.start).not.toHaveBeenCalled();
    expect(wire.create).not.toHaveBeenCalled();
  });
  it('accepts one explicit submission and reconciles a lost response', async () => {
    const wire = transport();
    wire.start.mockRejectedValueOnce({ code: 'disconnected' });
    const session = workflowSession(webWorkflows(wire)!);
    const close = session.subscribe(() => {});
    await vi.waitFor(() => expect(session.getSnapshot().busy).toBe(''));
    wire.list.mockResolvedValue({ version: 1, runs: [run] });
    await Promise.all([session.start(task), session.start(task)]);
    expect(wire.create).toHaveBeenCalledOnce();
    expect(wire.start).toHaveBeenCalledOnce();
    expect(session.getSnapshot().current?.id).toBe(id);
    close();
  });
});
