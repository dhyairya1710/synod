/** Native browser capabilities are scoped to one host-authorized project.
 * All paths are relative to that project. Chat labels never grant access. */
export interface ProjectInfo {
  id: string;
  name: string;
}

export interface ProjectListing {
  entries: { name: string; directory: boolean }[];
  truncated: boolean;
}

export interface ProjectFile {
  path: string;
  text: string;
  revision: string;
}

export interface ProjectAPI {
  info(): Promise<ProjectInfo>;
  list(path: string): Promise<ProjectListing>;
  read(path: string): Promise<ProjectFile>;
}

export interface NativeTask {
  path: string;
  revision: string;
  model: string;
  task: string;
}

export interface NativeRun extends NativeTask {
  id: string;
  status: 'created' | 'running' | 'cancelled' | 'failed' | 'interrupted' | 'review' |
    'applied' | 'rejected' | 'conflict' | 'recovery' | 'verified' | 'verification_failed';
  events: string[];
  error: string | null;
}

export interface Proposal {
  before: string;
  after: string;
  digest: string;
}

export interface WorkflowsAPI {
  canApply: boolean;
  decide(run: NativeRun, digest: string, action: 'approve' | 'reject'): Promise<NativeRun>;
  verify(id: string): Promise<NativeRun>;
  proposal(run: NativeRun): Promise<Proposal>;
  list(): Promise<NativeRun[]>;
  create(input: NativeTask): Promise<NativeRun>;
  get(id: string): Promise<NativeRun>;
  start(id: string): Promise<NativeRun>;
  cancel(id: string): Promise<NativeRun>;
  events(id: string, receive: (run: NativeRun) => void): Promise<void>;
}
