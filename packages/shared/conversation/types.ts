export type ConversationRole = 'user' | 'assistant';
export type MessageStatus = 'complete' | 'streaming' | 'stopped' | 'error';

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: ConversationRole;
  content: string;
  createdAt: string;
  status: MessageStatus;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  workspace?: string;
}

export interface Conversation extends ConversationSummary {
  messages: ChatMessage[];
}

export interface SendMessageInput {
  conversationId: string;
  content: string;
  model: string;
  requestId: string;
}

export type ConversationEvent =
  | { type: 'message'; message: ChatMessage }
  | { type: 'delta'; conversationId: string; messageId: string; text: string }
  | { type: 'error'; conversationId: string; messageId?: string; message: string };

export interface ConversationAPI {
  list(): Promise<ConversationSummary[]>;
  create(workspace?: string): Promise<Conversation>;
  get(id: string): Promise<Conversation>;
  send(input: SendMessageInput): Promise<Conversation>;
  stop(id: string): Promise<void>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
  subscribe(listener: (event: ConversationEvent) => void): () => void;
}
