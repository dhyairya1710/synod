import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaults, parseDiscovery, parseTask, validateConfig, webTasks, type Task } from '../adapters/webTasks';
import { TaskDiff, TaskThread } from './TaskThread';
import { taskCheck, runnerResult } from './runnerStatus';
import { TaskComposer } from './TaskComposer';

const run: Task = {
  id: '614815ca-69df-4b4a-8027-63536c2ceacf', goal: 'Add coverage', status:'planned',
  config: defaults(['codex']), version:2, base:'a'.repeat(40), tree:'',
  plan:'Extend the tests', paths:['src/unit.test.ts'], diff:'', log:'', exit:null,
  events:['Plan ready'], branch:'', error:'', feedback:'', calls:1, estimated:832,
  last_input:712, reported:0, cached:0,
};

describe('project tasks', () => {
  it('does not infer successful execution from local plans or ambiguous roles', () => {
    expect(taskCheck({...run,calls:0})).toBeUndefined();
    expect(taskCheck({...run,config:{...run.config,profile:'custom'}})).toBeUndefined();
    expect(taskCheck(run)).toBe('verified');
    expect(taskCheck({...run,status:'failed',error:'agent_login'})).toBe('agent_login');
  });

  it('separates project support from discovery and model readiness', () => {
    const info = { version:1, windows:true, project:['claude','agy','opencode'],
      states:{claude:'detected',agy:'detected',opencode:'detected',local:'unsupported',codex:'missing','codex-api':'missing'} };
    expect(parseDiscovery(info).project).toEqual(info.project);
    expect(() => parseDiscovery({...info,project:['shell']})).toThrow();
    for (const id of ['claude','agy','opencode'] as const) {
      expect(runnerResult(id).label).toBe('Detected');
      expect(runnerResult(id,'agent_version').label).toBe('Setup needed');
      expect(runnerResult(id,'agent_tool').label).toBe('Setup needed');
      expect(runnerResult(id,'verified').label).toBe('Ready');
    }
  });

  it('separates a slow start from unsupported versions, launch and sign-in failures', () => {
    expect(runnerResult('agy','agent_version_timeout')).toMatchObject({
      label:'Availability unverified', detail:expect.stringContaining('agy --version'),
    });
    expect(runnerResult('agy','timeout').detail).toContain('provider connection');
    for (const [status,action] of [
      ['agent_launch','launch permissions'], ['agent_unavailable','installation'],
      ['agent_version_invalid','unreadable'], ['agent_version_failed','unsuccessfully'],
      ['agent_version','Unsupported'], ['agent_login','agy login'],
    ]) {
      expect(runnerResult('agy',status)).toEqual({label:'Setup needed', detail:expect.stringContaining(action)});
    }
    expect(taskCheck({...run, calls:1,status:'failed',error:'agent_version_timeout'})).toBe('agent_version_timeout');
  });

  it('keeps permissions explicit and validates the selected local roles', () => {
    expect(run.config).toMatchObject({runner:'codex',model:'',mode:'guided',profile:'efficient'});
    const local = defaults(['local']);
    expect(local.model).toBe('');
    expect(validateConfig(local,['local'])).toMatch(/local model ID/);
    expect(validateConfig({ ...run.config,reviewer:'local' },['codex'])).toBe('');
    expect(validateConfig({ ...run.config,profile:'custom',reviewer:'local' },['local','codex'])).toMatch(/local model ID/);
    expect(validateConfig({ ...run.config,limitToPins:true },['codex'])).toMatch(/at least one/);
    expect(validateConfig({ ...run.config,pins:['../private'] },['codex'])).toMatch(/relative paths/);
  });

  it('fails closed on missing evidence, stale responses and unsupported agent types', async () => {
    expect(() => parseTask({ ...run,status:'review' })).toThrow();
    expect(() => parseTask({ ...run,status:'review',tree:'a'.repeat(40),diff:'patch',exit:1 })).toThrow();
    expect(() => parseTask({ ...run,status:'review',tree:'b'.repeat(40),diff:'patch',exit:0 })).not.toThrow();
    expect(() => parseTask({ ...run,config:{...run.config,runner:'other'} })).toThrow();
    const tasks = vi.fn(async () => ({version:1,task:run}));
    const api = webTasks({tasks,info:vi.fn(),read:vi.fn(),list:vi.fn()})!;
    await expect(api.request({ action:'get',id:'stale' })).rejects.toMatchObject({code:'malformed'});
    expect(tasks).toHaveBeenCalledOnce();
  });

  it('labels Windows isolation at the plan gate and publishes only after successful checks', () => {
    const thread = (t:Task) => renderToStaticMarkup(<TaskThread task={t} busy={false} act={vi.fn()} draft="" change={vi.fn()} fresh={vi.fn()}/>);
    expect(thread(run)).toContain('Windows AppContainer');
    const metered = thread({...run, charged:20100, reported:20000, reported_calls:1, last_reported_input:19200});
    expect(metered).toContain('20,100');
    expect(metered).toContain('60');
    expect(thread(run)).toContain('Approve plan and run');
    expect(thread(run)).not.toContain('Create local branch');
    expect(thread({...run,status:'blocked'})).not.toContain('Create local branch');
    expect(thread({...run,status:'review',exit:0,tree:'b'.repeat(40),diff:'patch'})).toContain('Create local branch');
    const composer = renderToStaticMarkup(<TaskComposer readiness={{model:()=>'', status:()=>'verified'}} library={{agents:['codex'],git:true,history:[]}} settings={{...run.config,mode:'autonomous'}}
      busy={false} draft="" change={vi.fn()} save={vi.fn()} start={vi.fn()} retry={vi.fn()} select={vi.fn()} back={vi.fn()}/>);
    expect(composer).toContain('Codex · Trusted · Ready');
    expect(composer).toContain('Codex · Restricted API · unavailable');
    expect(composer).not.toContain('Recent tasks');
    expect(composer).toContain('Autonomous · unavailable');
    expect(composer).not.toContain('Run task');
    expect(composer).toContain('Create plan');
  });

  it('summarizes each file and preserves hunk lines that look like metadata', () => {
    const diff = ['diff --git a/f b/f','index 000..111 100644','--- a/f','+++ b/f','@@ -1,1 +1,2 @@','-hi','+++ hi','+hello'].join('\n');
    const html = renderToStaticMarkup(<TaskDiff diff={diff} page={0} move={vi.fn()}/>);
    expect(html).toContain('Copy patch');
    expect(html).toContain('f<b>+2</b><b>−1</b>');
    expect(html).toContain('+++ hi');
    expect(html).not.toContain('index 000');
  });

  it('pages diff content without rendering source markup', () => {
    const diff = Array.from({length:320},(_,i)=>'+<script>'+i).join('\n');
    const html = renderToStaticMarkup(<TaskDiff diff={diff} page={1} move={vi.fn()}/>);
    expect(html.match(/data-kind=/g)).toHaveLength(150);
    expect(html).toContain('&lt;script&gt;150');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('&lt;script&gt;300');
  });
});
