import { ActionButton } from './Controls';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Activity, Blocks, CheckCheck, Code2, Maximize, Minus, Plus, Route, ScanLine, ShieldCheck, Workflow } from 'lucide-react';
import type { SynodStepNode, SynodWorkflowRun } from '@synod/shared/types/workflow';
import { formatRoleLabel } from '@synod/shared/workflows/orchestrator';
import { graphNeighbor } from '@synod/shared/utils/workspaceKeyboard';
import { runnerNames, stepName, taskStep } from '@synod/shared/utils/workspaceLabels';
import { StepStatusBadge } from './StepInspector';

const columnGap = 48;


function layoutSteps(steps: SynodStepNode[], vertical: boolean) {
  const nodeWidth = vertical ? 200 : 224;
  const rowGap = vertical ? 12 : 24;
  const graphInset = vertical ? 10 : 16;
  const longest = Math.max(0,...steps.map(node => stepName(node).length));
  const nodeHeight = (vertical ? 142 : 128) + Math.max(0,Math.ceil(Math.min(96,longest)/(vertical?10:12))-2)*18;
  const depths = new Map<string, number>();
  const nodes = new Map(steps.map(step => [step.id, step]));
  function depth(id: string, visiting: Set<string>): number {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    const node = nodes.get(id);
    if (!node || visiting.has(id)) return 0;
    visiting.add(id);
    const level = Math.max(-1, ...node.depends_on.map(parent => depth(parent, visiting))) + 1;
    visiting.delete(id);
    depths.set(id, level);
    return level;
  }
  const columns: SynodStepNode[][] = [];
  for (const step of steps) (columns[depth(step.id, new Set())] ??= []).push(step);
  const rows = Math.max(1, ...columns.map(column => column?.length ?? 0));
  const depthSize = vertical ? nodeHeight : nodeWidth;
  const breadthSize = vertical ? nodeWidth : nodeHeight;
  const length = graphInset * 2 + columns.length * depthSize + (columns.length - 1) * columnGap;
  const breadth = graphInset * 2 + rows * breadthSize + (rows - 1) * rowGap;
  const width = vertical ? breadth : length;
  const height = vertical ? length : breadth;
  const positions = new Map<string, { x: number; y: number }>();
  columns.forEach((column, index) => {
    const start = (breadth - column.length * (breadthSize + rowGap) + rowGap) / 2;
    const along = graphInset + index * (depthSize + columnGap);
    column.forEach((node, row) => {
      const across = start + row * (breadthSize + rowGap);
      positions.set(node.id, vertical ? { x: across, y: along } : { x: along, y: across });
    });
  });
  return { positions, width, height, nodeHeight, nodeWidth };
}

interface Props {
  run: SynodWorkflowRun;
  selectedId: string | null;
  onSelect(id: string): void;
  onInspect(id: string): void;
  dev: boolean;
  eventsCount: number;
  onEvents(): void;
}

export function WorkflowCanvas({ run, selectedId, onSelect, onInspect, dev, eventsCount, onEvents }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 720, height: 480 });
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState<{x:number;y:number} | null>(null);
  const drag = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const vertical = size.width < 570;
  const layout = useMemo(() => layoutSteps(run.steps, vertical), [run.steps, vertical]);
  const {nodeHeight,nodeWidth} = layout;
  const fit = Math.max(.25, Math.min(1, size.width / layout.width, size.height / layout.height));
  const scale = zoom ?? Math.max(.85,fit);
  const limitX = Math.max(0,(layout.width*scale-size.width)/2);
  const limitY = Math.max(0,(layout.height*scale-size.height)/2);
  const bound = (n:number,max:number) => Math.max(-max,Math.min(max,n));
  const x = bound(pan?.x ?? limitX,limitX);
  const y = bound(pan?.y ?? limitY,limitY);
  const changeZoom = (next:number) => {
    setPan({x:x*next/scale,y:y*next/scale});
    setZoom(next);
  };
  const marker = useId();
  const liveStep = run.steps.find(step => step.status.state === 'running')?.id;
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(([{contentRect}]) => {
      if (contentRect.width > 0 && contentRect.height > 0) setSize({width:contentRect.width,height:contentRect.height});
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <>
    <div className="workflow-viewport" ref={viewport} role="group" aria-label="Execution graph. Use the arrow keys to select a step." tabIndex={-1}
      onKeyDown={event => {
        if (!selectedId || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const next = graphNeighbor(layout.positions, selectedId, event.key);
        if (!next) return;
        onSelect(next);
        viewport.current?.querySelector<HTMLButtonElement>(`[data-step-id="${CSS.escape(next)}"]`)?.focus({ preventScroll: true });
      }}
      onFocus={event => {
        if (!(event.target instanceof HTMLButtonElement) || !event.target.matches(':focus-visible')) return;
        const node = event.target.getBoundingClientRect();
        const view = event.currentTarget.getBoundingClientRect();
        // Keep the focused card and its ring in view at the current zoom.
        const dx = Math.max(0, view.left + 4 - node.left) - Math.max(0, node.right - view.right + 4);
        const dy = Math.max(0, view.top + 4 - node.top) - Math.max(0, node.bottom - view.bottom + 4);
        if (dx || dy) setPan({x:x+dx,y:y+dy});
      }}
      onWheel={event => {
        if (event.ctrlKey || event.metaKey) return;
        const horizontal = event.shiftKey || !limitY;
        setPan({x:bound(x-(horizontal ? event.deltaY || event.deltaX : event.deltaX),limitX),
          y:bound(y-(horizontal ? 0 : event.deltaY),limitY)});
      }}
      onPointerDown={event => {
        if (event.button !== 0 || (event.target as Element).closest('button')) return;
        event.currentTarget.focus({ preventScroll: true });
        drag.current = { x: event.clientX, y: event.clientY, panX: x, panY: y };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (drag.current) setPan({ x: drag.current.panX + event.clientX - drag.current.x, y: drag.current.panY + event.clientY - drag.current.y });
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="workflow-graph" data-vertical={vertical} style={{ width: layout.width, height: layout.height, transform: `translate(${x}px, ${y}px) scale(${scale})` }}>
        <svg className="workflow-connections" width={layout.width} height={layout.height} aria-hidden="true">
          <defs><marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M1 1 L7 4 L1 7" fill="none" stroke="context-stroke" strokeWidth="1.4" strokeLinejoin="round" /></marker></defs>
          {run.steps.flatMap(step => step.depends_on.map(parentId => {
            const from = layout.positions.get(parentId);
            const to = layout.positions.get(step.id);
            if (!from || !to) return null;
            const x1 = from.x + (vertical ? nodeWidth / 2 : nodeWidth);
            const y1 = from.y + (vertical ? nodeHeight : nodeHeight / 2);
            const x2 = to.x + (vertical ? nodeWidth / 2 : -3);
            const y2 = to.y + (vertical ? -3 : nodeHeight / 2);
            const curve = vertical
              ? `C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`
              : `C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`;
            return <path key={parentId + '/' + step.id} className="connection-path"
              data-active={parentId === selectedId || step.id === selectedId || step.status.state === 'running'}
              d={`M ${x1} ${y1} ${curve}`} markerEnd={`url(#${marker})`} />;
          }))}
        </svg>
        {run.steps.map(step => {
          const position = layout.positions.get(step.id)!;
          const RoleIcon = { boss: Workflow, planner: Route, implementer: Code2, verifier: ShieldCheck, ui_bot: ScanLine, custom: Blocks }[step.role.kind];
          return <ActionButton key={step.id} type="button" className="dag-node" data-step-id={step.id} data-live={step.id === liveStep || undefined} data-status={step.status.state}
            tabIndex={step.id === selectedId ? 0 : -1} aria-pressed={step.id === selectedId}
            title={step.id === step.title ? step.id : `${step.title} (${step.id})`} onClick={() => { onSelect(step.id); onInspect(step.id); }}
            style={{ left: position.x, top: position.y, width: nodeWidth, height: nodeHeight }}>
            <span className="node-role"><RoleIcon size={15} /><span>{formatRoleLabel(step.role)}</span></span>
            <strong className="node-title" data-long={stepName(step).length > 24}>{dev ? stepName(step) : taskStep(step)}</strong>
            <span className="node-footer"><StepStatusBadge status={step.status} simple={dev?undefined:step}/>{dev && <span>{runnerNames[step.runner]}</span>}</span>
          </ActionButton>;
        })}
      </div>
    </div>
    <footer className="canvas-footer">
      <span className="graph-progress"><CheckCheck size={15} />{run.steps.filter(step => step.status.state === 'approved').length}/{run.steps.length} approved</span>
      <div className="canvas-tools" role="group" aria-label="Graph view">
        <ActionButton aria-label="Zoom out" title="Zoom out" disabled={scale <= .25} onClick={() => changeZoom(Math.max(.25,scale-.1))}><Minus size={14} /></ActionButton>
        <output aria-label="Zoom">{Math.round(scale * 100)}%</output>
        <ActionButton aria-label="Zoom in" title="Zoom in" disabled={scale >= 2} onClick={() => changeZoom(Math.min(2,scale+.1))}><Plus size={14} /></ActionButton>
        <ActionButton aria-label="Fit graph" title="Fit graph and recenter" onClick={() => { setZoom(fit); setPan({ x: 0, y: 0 }); }}><Maximize size={14} /></ActionButton>
      </div>
      <ActionButton className="canvas-events" title="Show selected step stream" onClick={onEvents}><Activity size={14} />Events <span>{eventsCount}</span></ActionButton>
    </footer>
  </>;
}
