import { createContext, useState } from 'react';

export const ChatSurface = createContext<'chat' | 'panel' | 'hidden'>('chat');

type Mode = 'chat' | 'ide';

export function useWorkspaceMode(scope: string, remember = true) {
  const key = 'synod.' + scope + '.mode';
  const [mode, setMode] = useState<Mode>(() => {
    if (!remember) return 'chat';
    try { return localStorage.getItem(key) === 'ide' ? 'ide' : 'chat'; }
    catch { return 'chat'; }
  });
  function change(next: Mode) {
    setMode(next);
    if (!remember) return;
    try { localStorage.setItem(key, next); } catch { /* Session only. */ }
  }
  return { mode, change };
}
