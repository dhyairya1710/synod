import type { IElectronAPI } from '@synod/shared/types/workflow';
import { configuration } from '@synod/shared/contracts/configuration';
import type { Runtime } from '@synod/shared/contracts/runtime';

function complete(methods: unknown[]) {
  if (!methods.every((method) => typeof method === 'function')) throw Error('Incomplete desktop bridge');
}

export function electronRuntime(bridge: IElectronAPI): Runtime {
  const {
    boss,
    synod,
    platform,
    createTerminal,
    writeTerminal,
    resizeTerminal,
    killTerminal,
    onTerminalData,
    windowMinimize,
    windowMaximize,
    windowClose,
    openProjectFolder,
  } = bridge;
  if (typeof platform !== 'string' || !platform.trim()) throw Error('Missing platform');
  complete([
    boss.request,
    boss.list,
    boss.stop,
    synod.listRuns,
    synod.getStatus,
    synod.initRun,
    synod.approveStep,
    synod.fixStep,
    synod.steerStep,
    synod.startRun,
    synod.cancelRun,
    synod.onEvent,
    synod.onStreamEnd,
    bridge.getConfig,
    bridge.saveConfig,
    bridge.installedAgents,
    bridge.modelOrigin,
  ]);
  const shell = [createTerminal, writeTerminal, resizeTerminal, killTerminal, onTerminalData];
  const chrome = [windowMinimize, windowMaximize, windowClose];
  const hasShell = shell.some((value) => value !== undefined);
  const hasChrome = chrome.some((value) => value !== undefined);
  if (hasShell) complete(shell);
  if (hasChrome) complete(chrome);
  if (openProjectFolder !== undefined) complete([openProjectFolder]);
  const chat = bridge.conversation;
  if (chat !== undefined) complete([
    chat.list, chat.create, chat.get, chat.send, chat.stop, chat.rename, chat.remove, chat.subscribe,
  ]);

  return {
    kind: 'electron',
    conversation: chat,
    boss,
    workflows: synod,
    clipboardHandoff: true,
    modifierKey: platform === 'darwin' ? '⌘' : 'Ctrl',
    config: configuration(
      () => bridge.getConfig(),
      async (values) => {
        if (!(await bridge.saveConfig(values))) throw Error('Could not save workspace defaults.');
        return 'saved';
      },
    ),
    async discover() {
      const [installed, origin] = await Promise.all([bridge.installedAgents(), bridge.modelOrigin()]);
      return { installed, origin };
    },
    chooseFolder: openProjectFolder,
    terminal: hasShell
      ? {
          create: createTerminal,
          write: writeTerminal,
          resize: resizeTerminal,
          kill: killTerminal,
          subscribe: onTerminalData,
        }
      : undefined,
    controls: hasChrome
      ? { minimize: windowMinimize, maximize: windowMaximize, close: windowClose }
      : undefined,
  };
}
