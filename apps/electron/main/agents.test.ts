import { describe, expect, it, vi } from 'vitest';
import { interview, validateRoutes } from '@synod/shared/workflows/boss';
import { bossName, handoff, preset } from '@synod/shared/utils/agents';
import { executable } from './agents';
import { createBossPreview } from '@synod/demo/adapters/bossPreview';

describe('Boss AI selection', () => {
  it('uses an installed direct lead across stages while keeping summaries local', async () => {
    const models = preset('codex');
    expect(models).toEqual({
      triage_grill: '@codex',
      plan: '@codex',
      build: '@codex',
      verify: '@codex',
      compactor: 'local',
    });
    const reply = vi.fn().mockResolvedValue('["stack?", "result?", "edges?"]');
    const response = await interview('Create a dashboard', models, reply);
    expect(reply.mock.calls[0][0]).toBe('@codex');
    expect(response.questions?.[0]).toBe('stack?');
    expect(handoff(models.plan)).toBe(false);
    expect(bossName(models)).toBe('Codex');
  });
  it('prepares a prompt and validates pasted questions without making a request', async () => {
    const route = preset('antigravity');
    const model = vi.fn();
    const goal = 'Design a sidebar';
    expect((await interview(goal, route, model)).prompt).toContain(goal);
    await expect(interview(goal, route, model, '[]')).rejects.toThrow('three questions');
    const result = await interview(goal, route, model, '["Stack?", "What result?", "Edge cases?"]');
    expect(result.questions).toHaveLength(5);
    expect(handoff(route.build)).toBe(true);
    expect(model).not.toHaveBeenCalled();
  });
  it('never invokes direct models in the browser preview', async () => {
    const api = createBossPreview();
    const goal = 'Design an app';
    expect((await api.request({ action: 'ask', goal, models: preset('codex') })).questions).toHaveLength(5);
    expect((await api.request({ action: 'ask', goal, models: preset('chatgpt') })).prompt).toContain(goal);
  });
  it('keeps automatic and manual replies separate', async () => {
    const models = preset('codex');
    expect(() => validateRoutes({ ...models, verify: '@unknown' })).toThrow();
    expect(() => validateRoutes({ ...models, compactor: '@chatgpt' })).toThrow();
    await expect(interview('Design a new form', models, vi.fn(), '[]')).rejects.toThrow(
      'Invalid interview reply.',
    );
  });
  it('only detects executable files using absolute paths', async () => {
    expect(await executable(['codex.exe', process.cwd()])).toBeUndefined();
    expect(await executable([process.execPath])).toBe(process.execPath);
  });
});
