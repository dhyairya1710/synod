import { describe, it, expect } from 'vitest';
import { buildCloudPayload } from './payload';

describe('payload builder', () => {
  const history = [{ role: 'user', content: 'hello' }];

  it('should map Gemini correctly', () => {
    const res = buildCloudPayload('gemini', '', history);
    expect(res.model).toBe('gemini-1.5-flash');
    expect(res.body.contents![0].role).toBe('user');
    expect(res.body.contents![0].parts[0].text).toBe('hello');
  });

  it('should fallback to OpenAI compatible for custom provider', () => {
    const res = buildCloudPayload('my-custom-provider', '', history);
    expect(res.model).toBe('gpt-3.5-turbo');
    expect(res.body.messages).toEqual([
      { role: 'system', content: expect.any(String) },
      ...history
    ]);
    expect(res.body.stream).toBe(true);
  });

  it('should use custom model if provided', () => {
    const res = buildCloudPayload('openrouter', 'my-custom-model', history);
    expect(res.model).toBe('my-custom-model');
    expect(res.body.model).toBe('my-custom-model');
  });
});
