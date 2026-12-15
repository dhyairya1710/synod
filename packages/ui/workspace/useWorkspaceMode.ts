import { createContext, useState } from 'react';

export const ChatSurface = createContext<'chat' | 'panel' | 'hidden'>('chat');

type Mode = 'chat' | 'ide';

export function useWorkspaceMode(scope: string) {
  const key = 'synod.' + scope + '.mode';
  const [mode, setMode] = useState<Mode>(() => {
    try { return localStorage.getItem(key) === 'ide' ? 'ide' : 'chat'; }
    catch { return 'chat'; }
  });
  function change(next: Mode) {
    setMode(next);
    try { localStorage.setItem(key, next); } catch { /* Session only. */ }
  }
  return { mode, change };
}
