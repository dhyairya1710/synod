import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../conversation/types';
import { ChatWorkspace } from './ChatWorkspace';

function renderWorkspace(overrides: Partial<Parameters<typeof ChatWorkspace>[0]> = {}): string {
  return renderToStaticMarkup(
    <ChatWorkspace
      conversation={null}
      draft=""
      onDraftChange={vi.fn()}
      inputRef={createRef<HTMLTextAreaElement>()}
      preview={false}
      repoPath="/tmp/synod"
      onChooseFolder={vi.fn()}
      providerStatus={{
        available: true,
        model: 'gpt-4o',
        origin: 'http://127.0.0.1:11434',
      }}
      onSaveChatModel={vi.fn(async () => {})}
      onOpenSettings={vi.fn()}
      onStartWorkflow={vi.fn()}
      isStreaming={false}
      onSend={vi.fn()}
      onRetry={vi.fn()}
      onRegenerate={vi.fn()}
      onStop={vi.fn()}
      onRename={vi.fn(async () => {})}
      onDelete={vi.fn(async () => {})}
      onDismissError={vi.fn()}
      {...overrides}
    />,
  );
}

describe('ChatWorkspace', () => {
  it('renders natural empty state with explicit workflow opt-in and no task interview', () => {
    const html = renderWorkspace();

    expect(html).toContain('What are you working on?');
    expect(html).toContain('Start workflow');
    expect(html).toContain('gpt-4o');
    expect(html).not.toContain('Review changes');
    expect(html).not.toContain('Which area is affected');
  });

  it('explicitly labels demo conversations and distinguishes preview copy', () => {
    const demoConv: Conversation = {
      id: '00000000-0000-4000-8000-000000000001',
      title: 'Demo conversation preview',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      messages: [
        {
          id: 'm1',
          conversationId: '00000000-0000-4000-8000-000000000001',
          role: 'user',
          content: 'Hello Boss',
          createdAt: '2026-01-01T00:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'm2',
          conversationId: '00000000-0000-4000-8000-000000000001',
          role: 'assistant',
          content: 'Simulated response',
          createdAt: '2026-01-01T00:01:00.000Z',
          status: 'complete',
        },
      ],
    };

    const html = renderWorkspace({ conversation: demoConv, preview: true });
    expect(html).toContain('Demo conversation preview');
    expect(html).toContain('Demo');
    expect(html).toContain('Regenerate');
    expect(html).toContain('Copy');
  });

  it('shows streaming badge and stop action while generation is in flight', () => {
    const streamingConv: Conversation = {
      id: 'conv-1',
      title: 'Architecture Q&A',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: 'conv-1',
          role: 'user',
          content: 'Explain IPC isolation',
          createdAt: '2026-01-01T00:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: 'conv-1',
          role: 'assistant',
          content: 'Preload exposes typed channels',
          createdAt: '2026-01-01T00:00:01.000Z',
          status: 'streaming',
        },
      ],
    };

    const html = renderWorkspace({ conversation: streamingConv, isStreaming: true });
    expect(html).toContain('Streaming…');
    expect(html).toContain('Stop response');
    expect(html).not.toContain('Send message');
  });

  it('shows stopped badge and retry banner when submission fails or stops', () => {
    const stoppedConv: Conversation = {
      id: 'conv-2',
      title: 'Debugging notes',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: 'conv-2',
          role: 'user',
          content: 'Check pool leak',
          createdAt: '2026-01-01T00:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: 'conv-2',
          role: 'assistant',
          content: 'Partial answer',
          createdAt: '2026-01-01T00:00:01.000Z',
          status: 'stopped',
        },
      ],
    };

    const html = renderWorkspace({
      conversation: stoppedConv,
      pendingSubmission: {
        requestId: 'req-123',
        content: 'Follow up',
        model: 'gpt-4o',
        status: 'failed',
        error: 'Request timed out',
      },
    });

    expect(html).toContain('Stopped');
    expect(html).toContain('Request timed out');
    expect(html).toContain('Retry');
    expect(html).toContain('Regenerate');
  });

  it('renders provider setup instructions without leaking secrets when unavailable', () => {
    const html = renderWorkspace({
      providerStatus: {
        available: false,
        model: '',
        reason: 'Configure an OpenAI-compatible model ID in Settings to chat.',
        origin: 'https://api.openai.com',
      },
    });

    expect(html).toContain('Conversational provider unavailable');
    expect(html).toContain('https://api.openai.com');
    expect(html).toContain('SYNOD_CHAT_KEY');
    expect(html).toContain('Model unavailable');
  });
});
