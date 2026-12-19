import type { Discovery, Runner } from '../adapters/webTasks';
import type { ModelCheck } from '../adapters/webConversation';

export function finding(id: Runner, info?: Discovery, check?: ModelCheck) {
  const state = info?.states[id];
  const variable = 'SYNOD_' + id.toUpperCase() + '_EXE';
  const binary = id + (info?.windows ? '.exe' : '');
  const needed = (detail:string) => ({ label:'Setup needed', detail });
  if (!state) return {label:'Availability unverified', detail:'Discovery has not completed.'};
  if (state === 'invalid_path') return needed('Invalid ' + variable + '. Set it to the absolute path of an existing ' + binary + ' and restart Synod.');
  if (state === 'shim') return needed('Only a script shim was found. Set ' + variable + ' to the native ' + binary + ' and restart Synod.');
  if (state === 'missing') return needed('Install ' + binary + ' on PATH or set ' + variable + ' and restart Synod.');
  if (state === 'unsupported') return needed('Local tasks require a loopback server at /v1/chat/completions.');
  if (check?.status === 'authentication') return needed(id === 'codex' ? 'Run codex login and check again.' : 'Check the local server key.');
  if (check?.status === 'configuration') return needed(id === 'codex' ? 'Check SYNOD_CODEX_EXE and restart Synod.' : 'Check SYNOD_CHAT_URL.');
  if (check && ['reachable','available'].includes(check.status) && check.models.length) {
    return {label:'Ready', detail:(id === 'codex' ? 'Signed in. ' : '') + check.models.length + (check.models.length === 1 ? ' model listed.' : ' models listed.') + ' Generation untested.'};
  }
  if (check || state === 'unverified') return {label:'Availability unverified', detail:check
    ? 'No model list confirmed. Check the connection and retry.' : 'Check the local server for models.'};
  return {label:'Detected', detail:'Native executable found. Sign-in and generation unverified.'};
}
