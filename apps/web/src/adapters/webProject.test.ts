import { describe, expect, it, vi } from 'vitest';
import { projectMessage, webProject } from './webProject';

const revision = 'a'.repeat(64);
function fixture() {
  return {
    info: vi.fn(async () => ({ version: 1, id: 'test-project', name: 'Folder' })),
    list: vi.fn(async () => ({ version: 1, entries: [{ name: 'src', directory: true }], truncated: false })),
    read: vi.fn(async (path: string) => ({ version: 1, path, text: 'hello', revision })),
  };
}

describe('authorized workspace adapter', () => {
  it('validates v1 responses and preserves the selected revision', async () => {
    const api = webProject(fixture())!;
    expect(await api.info()).toEqual({ id: 'test-project', name: 'Folder' });
    expect(await api.list('')).toEqual({ entries: [{ name: 'src', directory: true }], truncated: false });
    expect(await api.read('src/file')).toEqual({ path: 'src/file', text: 'hello', revision });
    expect(webProject()).toBeUndefined();
  });

  it('allows the empty path only for listing and rejects escaping paths before transport', async () => {
    const t = fixture();
    const api = webProject(t)!;
    for (const path of ['../x', 'src/../../file', 'src//file', '/dir', 'C:/dir', 'a\\b', 'a/'.repeat(32) + 'b']) {
      await expect(api.list(path)).rejects.toMatchObject({ code: 'invalid_path' });
      await expect(api.read(path)).rejects.toMatchObject({ code: 'invalid_path' });
    }
    await expect(api.read('')).rejects.toMatchObject({ code: 'invalid_path' });
    expect(t.list).not.toHaveBeenCalled();
    expect(t.read).not.toHaveBeenCalled();
  });

  it('rejects inconsistencies, ambiguous entries, oversized replies and binary content', async () => {
    const t = fixture();
    const api = webProject(t)!;
    const file = await t.read('file');
    for (const patch of [{ version: 2 }, { path: 'other' }, { revision: 'missing' },
      { text: '\0' }, { text: 'é'.repeat(16385) }]) {
      t.read.mockResolvedValueOnce({ ...file, ...patch });
      await expect(api.read('file')).rejects.toMatchObject({ code: 'malformed' });
    }
    const listing = await t.list();
    for (const names of [['..'], ['a', 'a'], ['a/b'], Array.from({ length: 129 }, (_, i) => String(i))]) {
      t.list.mockResolvedValueOnce({ ...listing, entries: names.map(name => ({ name, directory: true })) });
      await expect(api.list('')).rejects.toMatchObject({ code: 'malformed' });
    }
  });

  it('explains known limits and discards diagnostics', () => {
    expect(projectMessage({ code: 'binary_file' })).toContain('UTF-8');
    expect(projectMessage({ code: 'file_too_large' })).toContain('32 KiB');
    expect(projectMessage({ code: 'permission_denied' })).toContain('denied');
    expect(projectMessage({ code: 'private', message: 'private' })).not.toContain('private');
  });
});
