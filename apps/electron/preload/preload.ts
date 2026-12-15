import type { IpcRendererEvent } from 'electron';
import type { ConversationEvent } from '@synod/shared/conversation/types';
import type {
  EngineEvent,
  SynodInitOptions,
  SynodRunOptions,
} from '@synod/shared/types/workflow';
import type { IElectronAPI } from './bridge';

const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  conversation: {
    list: () => ipcRenderer.invoke('synod:conversation-list'),
    create: workspace => ipcRenderer.invoke('synod:conversation-create', workspace),
    get: id => ipcRenderer.invoke('synod:conversation-get', id),
    send: input => ipcRenderer.invoke('synod:conversation-send', input),
    stop: id => ipcRenderer.invoke('synod:conversation-stop', id),
    rename: (id, title) => ipcRenderer.invoke('synod:conversation-rename', id, title),
    remove: id => ipcRenderer.invoke('synod:conversation-remove', id),
    subscribe(callback) {
      let live = true;
      const listener = (_event: IpcRendererEvent, payload: ConversationEvent) => {
        if (live) callback(payload);
      };
      ipcRenderer.on('synod:conversation-event', listener);
      return () => {
        if (!live) return;
        live = false;
        ipcRenderer.removeListener('synod:conversation-event', listener);
      };
    },
  },
  boss:{
    request: input=>ipcRenderer.invoke('synod:boss',input),
    list: ()=>ipcRenderer.invoke('synod:boss-list'),
    stop: ()=>ipcRenderer.invoke('synod:boss-stop'),
  },
  synod: {
    listRuns: (limit?: number) => ipcRenderer.invoke('synod:list-runs', limit),
    getStatus: (runId?: string) => ipcRenderer.invoke('synod:status', runId),
    initRun: (options: SynodInitOptions) => ipcRenderer.invoke('synod:init', options),
    approveStep: (stepId: string, runId?: string) =>
      ipcRenderer.invoke('synod:approve', stepId, runId),
    fixStep: (stepId: string, reason: string, runId?: string) =>
      ipcRenderer.invoke('synod:fix', stepId, reason, runId),
    steerStep: (stepId:string,directive:string,runId?:string) =>
      ipcRenderer.invoke('synod:steer',stepId,directive,runId),
    startRun: (options: SynodRunOptions) => ipcRenderer.invoke('synod:start-run', options),
    cancelRun: (streamId: string) => ipcRenderer.invoke('synod:cancel-run', streamId),
    onEvent: (callback: (payload: { streamId: string; event: EngineEvent }) => void) => {
      const listener = (
        _event: IpcRendererEvent,
        payload: { streamId: string; event: EngineEvent },
      ) => {
        callback(payload);
      };
      ipcRenderer.on('synod:event', listener);
      return () => {
        ipcRenderer.removeListener('synod:event', listener);
      };
    },
    onStreamEnd: (
      callback: (payload: { streamId: string; exitCode: number | null; error?: string }) => void,
    ) => {
      const listener = (
        _event: IpcRendererEvent,
        payload: { streamId: string; exitCode: number | null; error?: string },
      ) => {
        callback(payload);
      };
      ipcRenderer.on('synod:stream-end', listener);
      return () => {
        ipcRenderer.removeListener('synod:stream-end', listener);
      };
    },
  },
  installedAgents: () => ipcRenderer.invoke('installed-agents'),
  modelOrigin: ()=>ipcRenderer.invoke('model-origin'),
  openProjectFolder: () => ipcRenderer.invoke('open-project-folder'),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config: Record<string,string>) => ipcRenderer.invoke('save-config', config),
  createTerminal: (id: string, cwd?: string) => ipcRenderer.send('terminal-create', id, cwd),
  writeTerminal: (id: string, data: string) => ipcRenderer.send('terminal-write', id, data),
  resizeTerminal: (id: string, cols: number, rows: number) => ipcRenderer.send('terminal-resize', id, cols, rows),
  killTerminal: (id: string) => ipcRenderer.send('terminal-kill', id),
  onTerminalData: (callback: (id: string, data: string) => void) => {
    const listener = (_event: IpcRendererEvent, id: string, data: string) => callback(id, data);
    ipcRenderer.on('terminal-on-data', listener);
    return () => { ipcRenderer.removeListener('terminal-on-data', listener); };
  },
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
} satisfies IElectronAPI);
