import { expect, it, vi } from 'vitest';
import { StreamLifecycle } from './streamLifecycle';

it('delivers an early completion exactly once and permits the next run', async () => {
  const lifecycle = new StreamLifecycle();
  const start = vi.fn();
  const end = vi.fn();
  const complete = { streamId: 'first', exitCode: 0 };
  await lifecycle.start(async () => {
    lifecycle.end({ streamId: 'unrelated', exitCode: 1 }, end);
    lifecycle.end(complete, end);
    return { streamId: 'first' };
  }, start, end);
  expect(start).not.toHaveBeenCalled();
  expect(end.mock.calls).toEqual([[complete]]);
  expect(lifecycle.accepts('first')).toBe(false);
  await lifecycle.start(async () => ({ streamId: 'second' }), start, end);
  lifecycle.end(complete, end);
  expect(start.mock.calls).toEqual([['second']]);
  expect(end).toHaveBeenCalledTimes(1);
  expect(lifecycle.accepts('second')).toBe(true);
});

it('queues only matching early events and rejects late events after completion', async () => {
  const lifecycle = new StreamLifecycle();
  const seen:string[] = [];
  await lifecycle.start(async ()=>{
    lifecycle.receive('old',()=>seen.push('old'));
    lifecycle.receive('current',()=>seen.push('first'));
    lifecycle.end({streamId:'current',exitCode:0},vi.fn());
    lifecycle.receive('current',()=>seen.push('late'));
    return {streamId:'current'};
  },vi.fn(),()=>seen.push('end'));
  expect(seen).toEqual(['first','end']);
});
