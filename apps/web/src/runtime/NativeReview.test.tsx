import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChangeReview } from '@synod/ui/review/ChangeReview';
import { reviewSource, webWorkflows } from '../adapters/webWorkflows';

const hash = async (s: string) => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))), b => b.toString(16).padStart(2, '0')).join('');

describe('native review', () => {
  it('checks both byte revisions and shows the exact edit in the shared Review Centre', async () => {
    const before = 'old_heading\n';
    const after = 'new_heading\n';
    const current = {
      id: '65199e35-ba28-4848-a028-25e9099299b0', task: 'Rename', path: 'src/title.ts',
      model: 'fixture', revision: await hash(before), status: 'review' as const, events: [], error: null,
    };
    const reply = { ...current, version: 1, before, after, digest: await hash(after) };
    const unused = async () => {};
    const api = webWorkflows({ proposal: async () => reply,
      roles: unused, saveRoles: unused, delegate: unused, approve: unused, reject: unused, verify: unused, list: unused, get: unused, start: unused, create: unused, cancel: unused, events: unused })!;
    const source = reviewSource(current, await api.proposal(current));
    const html = renderToStaticMarkup(<ChangeReview s={source} />);
    for (const text of ['Review changes', 'title.ts', 'old_heading', 'new_heading', 'Files reviewed', 'Unified']) {
      expect(html).toContain(text);
    }
    reply.after = 'tampered';
    await expect(api.proposal(current)).rejects.toMatchObject({ code: 'malformed' });
  });
});
