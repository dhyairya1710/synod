import type { ISynodAPI } from '../types';

type StreamEnd = Parameters<Parameters<ISynodAPI['onStreamEnd']>[0]>[0];

// IPC can deliver end-of-stream before the start invocation resolves.
export class StreamLifecycle {
  private pending = false;
  private active: string | null = null;
  private earlyEnds = new Map<string, StreamEnd>();

  async start(invoke: () => ReturnType<ISynodAPI['startRun']>, onStart: (id: string) => void, onEnd: (end: StreamEnd) => void) {
    if (this.pending || this.active) return;
    this.pending = true;
    try {
      const { streamId } = await invoke();
      const end = this.earlyEnds.get(streamId);
      if (end) onEnd(end);
      else {
        this.active = streamId;
        onStart(streamId);
      }
    } finally {
      this.pending = false;
      this.earlyEnds.clear();
    }
  }

  accepts(id: string) { return this.active === id || this.pending; }

  end(end: StreamEnd, onEnd: (end: StreamEnd) => void) {
    if (this.pending) this.earlyEnds.set(end.streamId, end);
    else if (end.streamId === this.active) {
      this.active = null;
      onEnd(end);
    }
  }
}
