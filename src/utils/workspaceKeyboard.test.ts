import { describe, expect, it, vi } from 'vitest';
import { graphNeighbor, runListIndex, shortcutScope, workspaceShortcut } from './workspaceKeyboard';

const plain = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, repeat: false };

describe('workspace shortcuts', () => {
  it.each([
    ['1', 'summary'], ['2', 'diff'], ['3', 'stream'], ['a', 'approve'],
    ['F', 'fix'], ['r', 'rerun'], ['?', 'help'],
  ])('%s invokes %s only in the workspace', (key, command) => {
    expect(workspaceShortcut({ ...plain, key }, 'workspace')).toBe(command);
    for (const scope of ['field', 'composer', 'terminal'] as const) {
      expect(workspaceShortcut({ ...plain, key }, scope)).toBeUndefined();
    }
  });
  it.each(['ctrlKey', 'metaKey'] as const)('honors %s chords without taking terminal input', modifier => {
    for (const [key, command] of [['n', 'new-run'], ['k', 'search'], ['r', 'batch'], ['Enter', 'approve']]) {
      const event = { ...plain, [modifier]: true, key };
      expect(workspaceShortcut(event, 'workspace')).toBe(command);
      expect(workspaceShortcut(event, 'field')).toBe(key === 'n' ? command : undefined);
      expect(workspaceShortcut(event, 'composer')).toBe(key === 'n' || key === 'k' ? command : undefined);
      expect(workspaceShortcut(event, 'terminal')).toBeUndefined();
    }
  });
  it.each(['altKey', 'ctrlKey', 'metaKey', 'shiftKey', 'defaultPrevented', 'isComposing', 'repeat'])('ignores an approval with %s', flag => {
    expect(workspaceShortcut({ ...plain, key: 'a', [flag]: true }, 'workspace')).toBeUndefined();
  });
  it('accepts the shifted question mark used by many layouts', () => {
    expect(workspaceShortcut({ ...plain, key: '?', shiftKey: true }, 'workspace')).toBe('help');
  });
});

describe('graph arrow navigation', () => {
  const fork = new Map([['upper', { x: 0, y: 0 }], ['lower', { x: 0, y: 152 }], ['merge', { x: 244, y: 76 }], ['end', { x: 488, y: 76 }]]);
  it('moves between siblings and across a merge with a stable tie break', () => {
    expect(graphNeighbor(fork, 'upper', 'ArrowDown')).toBe('lower');
    expect(graphNeighbor(fork, 'lower', 'ArrowUp')).toBe('upper');
    expect(graphNeighbor(fork, 'lower', 'ArrowRight')).toBe('merge');
    expect(graphNeighbor(fork, 'merge', 'ArrowLeft')).toBe('upper');
    expect(graphNeighbor(fork, 'merge', 'ArrowRight')).toBe('end');
  });
  it('stops at edges and ignores missing nodes and unrelated keys', () => {
    expect(graphNeighbor(fork, 'end', 'ArrowRight')).toBeUndefined();
    expect(graphNeighbor(fork, 'upper', 'ArrowLeft')).toBeUndefined();
    expect(graphNeighbor(fork, 'absent', 'ArrowRight')).toBeUndefined();
    expect(graphNeighbor(fork, 'lower', 'Enter')).toBeUndefined();
  });
  it('uses screen coordinates in the vertical layout', () => {
    const vertical = new Map([['plan', { x: 40, y: 0 }], ['edit', { x: 0, y: 160 }], ['test', { x: 80, y: 160 }]]);
    expect(graphNeighbor(vertical, 'plan', 'ArrowDown')).toBe('edit');
    expect(graphNeighbor(vertical, 'edit', 'ArrowRight')).toBe('test');
    expect(graphNeighbor(vertical, 'test', 'ArrowUp')).toBe('plan');
  });
});

it('keeps long run lists to one Tab stop and clamps arrow-key movement', () => {
  expect(runListIndex('End', 2, 38)).toBe(37);
  expect(runListIndex('ArrowDown', 37, 38)).toBe(37);
  expect(runListIndex('ArrowUp', 37, 38)).toBe(36);
  expect(runListIndex('Home', 36, 38)).toBe(0);
  expect(runListIndex('ArrowUp', 0, 38)).toBe(0);
  expect(runListIndex('Tab', 0, 38)).toBeUndefined();
  expect(runListIndex('Home', -1, 0)).toBeUndefined();
});

it('routes editable descendants and terminal controls before workspace accelerators', () => {
  class FocusTarget extends EventTarget {
    constructor(private tag: string, public isContentEditable = false, private inTerminal = false) { super(); }
    closest(selector: string) {
      return selector === '.app-terminal-pane' ? this.inTerminal : selector.split(', ').includes(this.tag);
    }
  }
  vi.stubGlobal('Element', FocusTarget);
  vi.stubGlobal('HTMLElement', FocusTarget);
  try {
    for (const tag of ['input', 'select', 'textarea', '[role="textbox"]']) {
      expect(shortcutScope(new FocusTarget(tag))).toBe('field');
    }
    expect(shortcutScope(new FocusTarget('.composer textarea'))).toBe('composer');
    expect(shortcutScope(new FocusTarget('span', true))).toBe('field');
    expect(shortcutScope(new FocusTarget('textarea', false, true))).toBe('terminal');
    expect(shortcutScope(new FocusTarget('button', false, true))).toBe('terminal');
    expect(shortcutScope(new FocusTarget('button'))).toBe('workspace');
    expect(shortcutScope(null)).toBe('workspace');
  } finally { vi.unstubAllGlobals(); }
});
