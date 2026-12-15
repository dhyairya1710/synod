import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

export type ShortcutScope = 'workspace' | 'field' | 'composer' | 'terminal';

export function shortcutScope(target: EventTarget | null): ShortcutScope {
  if (!(target instanceof Element)) return 'workspace';
  if (target.closest('.app-terminal-pane')) return 'terminal';
  if (target.closest('.composer textarea')) return 'composer';
  if (target.closest('input, textarea, select, [role="textbox"]') || (target instanceof HTMLElement && target.isContentEditable)) return 'field';
  return 'workspace';
}

type KeyStroke = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'defaultPrevented' | 'isComposing' | 'repeat'>;

/** Chords and single-key actions share one policy in both workspace listeners. */
export function workspaceShortcut(event: KeyStroke, scope: ShortcutScope) {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || scope === 'terminal') return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (event.shiftKey || (event.ctrlKey && event.metaKey)) return;
    if (key === 'n') return 'new-run';
    if (scope === 'field') return;
    if (key === 'k') return 'search';
    if (scope === 'composer') return;
    if (key === 'r') return 'batch';
    if (key === 'enter') return 'approve';
    return;
  }
  if (scope !== 'workspace') return;
  if (key === '?') return 'help';
  if (event.shiftKey) return;
  switch (key) {
    case 'a': return 'approve';
    case 'f': return 'fix';
    case 'r': return 'rerun';
    case '1': return 'summary';
    case '2': return 'diff';
    case '3': return 'stream';
  }
}

export function runListIndex(key: string, index: number, length: number) {
  if (!length || index < 0 || index >= length) return;
  switch (key) {
    case 'ArrowDown': return Math.min(index + 1, length - 1);
    case 'ArrowUp': return Math.max(index - 1, 0);
    case 'Home': return 0;
    case 'End': return length - 1;
  }
}

/** Prefer the same row/column, then the closest node in the requested direction. */
export function graphNeighbor(positions: ReadonlyMap<string, { x: number; y: number }>, current: string, key: string) {
  const origin = positions.get(current);
  if (!origin || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
  const horizontal = key === 'ArrowRight' || key === 'ArrowLeft';
  const direction = key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 1;
  let nearest: string | undefined;
  let bestDistance = Infinity;
  for (const [id, point] of positions) {
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    const forward = (horizontal ? dx : dy) * direction;
    const across = Math.abs(horizontal ? dy : dx);
    if (forward <= 0 || across > forward) continue;
    const distance = forward + across * 2;
    if (distance < bestDistance) {
      nearest = id;
      bestDistance = distance;
    }
  }
  return nearest;
}

export function moveTaskFocus(event: ReactKeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
    return;
  const list = event.currentTarget.closest('nav');
  if (!list || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const rows = Array.from(list.querySelectorAll<HTMLButtonElement>('.run-row:enabled'));
  const next = runListIndex(event.key, rows.indexOf(event.currentTarget), rows.length);
  if (next === undefined) return;
  event.preventDefault();
  rows[next].focus();
}
