import os from 'node:os';
import path from 'node:path';
import { record } from './config';
import {
  isConversationUuid as conversationId, isSafeNonBlankText as chatText, validateSendMessageInput,
} from '@synod/shared/conversation/validation';
import { getProviderCapability } from '@synod/shared/conversation/capabilities';

type Rule = (value:unknown) => boolean;
const text = (value:unknown): value is string => typeof value === 'string' && value.length <= 65536 && !!value.trim() && !value.includes('\0');
const optional = (rule:Rule):Rule => value => value === undefined || rule(value);
const integer = (max:number,min=1):Rule => value => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
const uuid:Rule = value => text(value) && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
const runner:Rule = value => text(value) && ['codex','claude','manual','clipboard','codex_cli','claude_cli','manual_handoff','browser_handoff'].includes(value);
function options(required: Record<string,Rule>, fields:Record<string,Rule>): Rule {
  return value => {
    record(value);
    return Object.entries(required).every(([key,rule]) => rule(value[key]))
      && Object.keys(value).every(key => Object.hasOwn(required,key) ||
        (Object.hasOwn(fields,key) && optional(fields[key])(value[key])));
  };
}
const terminal:Rule = value => text(value) && /^[\w-]{1,128}$/.test(value);
const channels:Record<string,Rule[]> = {
  'synod:conversation-list': [],
  'synod:conversation-create': [optional(value => chatText(value, 4096))],
  'synod:conversation-get': [conversationId],
  'synod:conversation-send': [value => {
    try {
      return getProviderCapability(validateSendMessageInput(value).model).supported;
    } catch { return false; }
  }],
  'synod:conversation-stop': [conversationId],
  'synod:conversation-rename': [conversationId, value => chatText(value, 120)],
  'synod:conversation-remove': [conversationId],
  'synod:boss-list':[], 'synod:boss-stop':[],
  'synod:boss':[value=>{
    record(value);
    if(JSON.stringify(value).length>1000000)return false;
    const a=value.action;
    if(a==='ask')return text(value.goal)&&!!value.models;
    if(a==='lock')return !!value.brief && typeof value.brief==='object';
    return uuid(value.id)&&(a==='open'||(typeof a==='string'&&['approve','run','apply','accept','cancel','restore','undoLock'].includes(a)&&
      text(value.digest)&&integer(10000)(value.version)&&
      (value.reply===undefined||typeof value.reply==='string')));
  }],
  'installed-agents':[], 'model-origin':[], 'get-config':[], 'save-config':[value => {record(value); return true;}],
  'window-minimize':[], 'window-maximize':[], 'window-close':[], 'open-project-folder':[],
  'synod:list-runs':[optional(integer(500,0))], 'synod:status':[optional(uuid)],
  'synod:init':[options({goal:text},{repo:text,runner,planRunner:runner,implementRunner:runner,verifyRunner:runner,
    model:text,maxConcurrency:integer(64),maxRetries:integer(100,0),verifyCmd:text,dagFile:text,
    planInstructions:text,implementInstructions:text,verifyInstructions:text})],
  'synod:start-run':[options({}, {runId:uuid,step:text,directive:text,handoffFile:text,
    auto:value => typeof value === 'boolean',maxTurns:integer(1000)})],
  'synod:steer':[text,text,optional(uuid)], 'synod:cancel-run':[uuid], 'synod:approve':[text,optional(uuid)], 'synod:fix':[text,text,optional(uuid)],
  'terminal-create':[terminal,optional(text)], 'terminal-kill':[terminal],
  'terminal-write':[terminal,value => typeof value === 'string' && value.length <= 1048576],
  'terminal-resize':[terminal,integer(4096),integer(4096)],
};
export function validArguments(channel:string,args:unknown[]) {
  const rules = channels[channel];
  return rules && args.length <= rules.length && rules.every((rule,i) => rule(args[i]));
}
export function terminalDirectory(cwd = '~') {
  if (cwd === '~') return os.homedir();
  if (cwd.startsWith('~/') || (process.platform === 'win32' && cwd.startsWith('~\\'))) {
    return path.join(os.homedir(),cwd.slice(2));
  }
  if (cwd.startsWith('~')) throw Error('Use ~ or ~/path for your home directory');
  return cwd;
}
