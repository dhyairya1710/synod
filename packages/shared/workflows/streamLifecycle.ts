import type { ISynodAPI } from '../types/workflow';

type StreamEnd = Parameters<Parameters<ISynodAPI['onStreamEnd']>[0]>[0];

// IPC can deliver end-of-stream before the start invocation resolves.
export class StreamLifecycle {
  private pending = false;
  private active: string | null = null;
  private earlyEvents: {id:string; apply:()=>void}[] = [];
  private earlyEnds = new Map<string, StreamEnd>();

  async start(invoke: () => ReturnType<ISynodAPI['startRun']>, onStart: (id: string) => void, onEnd: (end: StreamEnd) => void) {
    if (this.pending || this.active) return;
    this.pending = true;
    try {
      const { streamId } = await invoke();
      for (const event of this.earlyEvents) if (event.id === streamId) event.apply();
      const end = this.earlyEnds.get(streamId);
      if (end) onEnd(end);
      else {
        this.active = streamId;
        onStart(streamId);
      }
    } finally {
      this.pending = false;
      this.earlyEnds.clear();
      this.earlyEvents = [];
    }
  }

  accepts(id: string) { return this.active === id; }

  receive(id:string,apply:()=>void) {
    if (this.pending && !this.earlyEnds.has(id)) {
      if (this.earlyEvents.length >= 1000) this.earlyEvents.shift();
      this.earlyEvents.push({id,apply});
    } else if (this.accepts(id)) apply();
  }

  end(end: StreamEnd, onEnd: (end: StreamEnd) => void) {
    if (this.pending) this.earlyEnds.set(end.streamId, end);
    else if (end.streamId === this.active) {
      this.active = null;
      onEnd(end);
    }
  }
}
