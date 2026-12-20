import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Working } from '@synod/ui/chat/ChatWorkspace';
import { waitingForText } from '@synod/ui/chat/waiting';
import { currentStep, defaults, probeResult } from '../adapters/webTasks';
import { TaskComposer } from './TaskComposer';
import { blocked, runnerResult } from './runnerStatus';

describe('work in the composer', () => {
  it('keeps Working visible from first send through stream start, until the first text', () => {
    const blank = { role:'assistant', status:'streaming', content:'' } as const;
    expect(waitingForText(true,false,undefined,undefined,false)).toBe(true);
    expect(waitingForText(false,true,blank,'sending',false)).toBe(true);
    expect(waitingForText(false,true,{...blank,content:'Hello'},'sending',false)).toBe(false);
    expect(renderToStaticMarkup(<Working/>)).toContain('aria-hidden="true"');
  });
  it('does not keep waiting on a stopped stream, failed submission or error', () => {
    const stopped = {role:'assistant', status:'stopped', content:''} as const;
    expect(waitingForText(false,true,stopped,undefined,false)).toBe(false);
    expect(waitingForText(false,false,undefined,'failed',false)).toBe(false);
    expect(waitingForText(false,true,undefined,'sending',true)).toBe(false);
  });
  it('distinguishes a local refusal from an uncertain provider attempt', () => {
    expect(probeResult({version:1,status:'agent_api_key',requests:0}).requests).toBe(0);
    expect(probeResult({version:1,status:'timeout',requests:null}).requests).toBeNull();
    expect(blocked('agent_scratch_home')).toBe(true);
    expect(runnerResult('claude','eligible').label).toBe('Eligible');
    expect(runnerResult('codex','cancelled').label).toBe('Cancelled');
  });
  it('shows a repair only when the host starts one after a failed check', () => {
    const events = ['implement · codex · ~500 input tokens'];
    const step = () => currentStep({status:'running',events});
    expect(step()).toBe('Preparing edits');
    events.push('Running approved checks on a private copy');
    expect(step()).toBe('Running approved checks');
    events.push('Repairing the implementation with the approved plan',events[0]);
    expect(step()).toBe('Repairing a failed check');
  });
  it('shows Boss roles and the reason a selected runner cannot start', () => {
    const start = vi.fn();
    const html = renderToStaticMarkup(<TaskComposer library={{agents:['claude'],git:true,history:[]}}
      settings={defaults(['claude'])} readiness={{model:()=>'',status:()=> 'agent_version'}}
      draft="Fix pagination" change={vi.fn()} save={vi.fn()} busy={false} start={start}
      retry={vi.fn()} select={vi.fn()} back={vi.fn()}/>);
    expect(html).toContain('Plan with Boss AI');
    expect(html).toContain('Fix pagination');
    expect(html).toContain('Implementer');
    expect(html).toContain('Reviewer');
    expect(html).toContain('2.1.353');
    expect(html).toMatch(/<option[^>]+disabled[^>]*>Claude Code/);
    expect(start).not.toHaveBeenCalled();
  });
});
