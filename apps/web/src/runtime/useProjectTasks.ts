import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ProjectAPI, WorkflowsAPI } from '@synod/shared/contracts/native';
import { taskMessage, type Library, type Task, type TaskAPI } from '../adapters/webTasks';
import type { WebChat } from './webRuntime';

export type TaskCommand = Parameters<TaskAPI['request']>[0];
type Grant = { project: ProjectAPI; workflows?: WorkflowsAPI };

export function useProjectTasks(chat: WebChat, online: boolean, project: ProjectAPI | undefined, completed: (task:Task) => void) {
  const [grant, setGrant] = useState<Grant>();
  const [name, setName] = useState('');
  const [library, setLibrary] = useState<Library>();
  const [selected, setSelected] = useState<string>();
  const [task, setTask] = useState<Task>();
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<'choosing'|'opening'|'loading'>();
  const [fallback,setFallback] = useState(false);
  const picking = !!phase;
  const pickingLock = useRef(false);
  const restore = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (phase || !restore.current) return;
    const target = restore.current;
    restore.current = null;
    if (target.isConnected && target !== document.body) target.focus();
    if (document.activeElement !== target || target === document.body) {
      document.querySelector<HTMLTextAreaElement>('.browser-chat textarea')?.focus();
    }
  }, [phase]);
  const [error, setError] = useState('');
  const [refresh, reload] = useState(0);
  const request = useRef(0);
  const locked = useRef(false);
  const api = chat.tasks;
  const active = grant?.project ?? project;
  const running = library?.history.find(item => item.status === 'running');
  const runningId = running?.id;

  useEffect(() => {
    if (!online || !active || !api) return;
    let live = true;
    const epoch = request.current;
    setPhase('loading');
    void Promise.all([active.info(), api.list()]).then(([workspace, result]) => {
      if (!live) return;
      setName(workspace.name);
      if (epoch === request.current) setLibrary(result);
    }).catch(reason => { if (live) setError('Project authorized. Could not load tasks. ' + taskMessage(reason)); })
      .finally(() => { if (live) setPhase(undefined); });
    return () => { live = false; };
  }, [active, online, api, refresh]);

  const snapshot = useCallback((value: Task, background = false) => {
    if (!background || selected === value.id) setTask(value);
    setLibrary(old => old && {
      ...old, history: [{ id: value.id, goal: value.goal, status: value.status },
        ...old.history.filter(row => row.id !== value.id)],
    });
  }, [selected]);

  useEffect(() => {
    if (!online || !api || !runningId || busy) return;
    let live = true;
    const id = runningId;
    const read = api.request;
    let timer: ReturnType<typeof setTimeout>;
    const epoch = request.current;
    async function poll() {
      try {
        const value = await read({ action: 'get', id });
        if (!live || epoch !== request.current) return;
        snapshot(value, true);
        if (value.status !== 'running') { completed(value); return; }
      } catch (reason) {
        if (!live) return;
        setError(taskMessage(reason));
      }
      timer = setTimeout(poll, 1200);
    }
    timer = setTimeout(poll, 900);
    return () => { live = false; clearTimeout(timer); };
  }, [api, online, busy, runningId, snapshot, completed]);

  async function act(command: TaskCommand) {
    if (!api || !active || locked.current || !online) return;
    locked.current = true;
    request.current++;
    setBusy(true);
    setError('');
    try {
      const result = await api.request(command);
      if (command.action === 'get') setTask(result);
      else snapshot(result);
      if (command.action === 'start') {
        setSelected(old => old === '' ? result.id : old);
      }
      return result;
    } catch (reason) {
      setError(taskMessage(reason));
      // A lost acknowledgement must never cause a second approval or execution.
      reload(n => n + 1);
      if (command.action !== 'get' && 'id' in command) {
        try { snapshot(await api.request({ action: 'get', id: command.id })); }
        catch { /* Preserve the original error. */ }
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function pick(alternate = false) {
    if (pickingLock.current || picking || !chat.openProject || active) return false;
    pickingLock.current = true;
    const focus = document.activeElement;
    setError('');
    setFallback(alternate);
    setPhase('choosing');
    let live = true;
    const timer = setInterval(() => {
      void api?.opening?.().then(status => {
        if (live && (status === 'opening' || status === 'ready')) setPhase('opening');
      }).catch(() => { /* The original request owns the result. */ });
    }, 400);
    try {
      const result = await chat.openProject(alternate);
      setPhase('loading');
      setGrant(result);
      return true;
    } catch (e) {
      if ((e as {code?:string})?.code !== 'selection_cancelled') setError(taskMessage(e));
      restore.current = focus instanceof HTMLElement ? focus : document.body;
      setPhase(undefined);
      return false;
    } finally { live = false; clearInterval(timer); pickingLock.current = false; }
  }

  return {
    grant, name, library, selected, active, error, picking, busy, running, act, pick, phase, fallback,
    task: task?.id === selected ? task : undefined,
    dismiss: () => setError(''),
    retry: () => { setError(''); reload(n => n + 1); if (selected) void act({ action: 'get', id: selected }); },
    select(id?: string) {
      setSelected(id);
      if (id) void act({ action: 'get', id });
    },
  };
}
export type ProjectTasks = ReturnType<typeof useProjectTasks>;
