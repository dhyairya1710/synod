// Only the app's entry document may invoke privileged IPC. file: documents
// share an opaque origin, so comparing origins would also trust unrelated files.
export function isAppDocument(url: string | undefined, entry: string): boolean {
  if (!url) return false;
  try {
    const actual = new URL(url);
    const expected = new URL(entry);
    actual.hash = '';
    expected.hash = '';
    return actual.href === expected.href;
  } catch {
    return false;
  }
}
