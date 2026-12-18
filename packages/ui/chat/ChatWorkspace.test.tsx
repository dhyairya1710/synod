import { createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Conversation } from '@synod/shared/conversation/types';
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
      onRetryNewRequest={vi.fn()}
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
  it('leads with the setup action when settings own model selection and leaves drafts editable', () => {
    const html = renderWorkspace({
      providerStatus: { available: false, model: '', reason: 'Sending is disabled until you set up a chat model.' },
      onSaveChatModel: undefined, onChooseFolder: undefined, onEditLabel: vi.fn(),
      onStartWorkflow: undefined, draft: 'Keep my draft',
    });
    expect(html).toContain('<h1>Connect a chat model</h1>');
    expect(html).toContain('Set up model');
    expect(html).toContain('Keep my draft');
    expect(html).toContain('Sending is disabled');
    expect(html).toMatch(/aria-label="Send message" disabled/);
    expect(html).toContain('Chat label');
    expect(html).not.toMatch(/workspace|folder|SYNOD_CHAT|Demo|sample project|Start workflow|What are we building/i);
  });

  it('renders natural empty state without keyboard hints inside placeholder or workflow interview', () => {
    const html = renderWorkspace();

    expect(html).toContain('What are we building?');
    expect(html).toContain('Ask anything, explore an idea, or describe a change…');
    expect(html).toContain('Enter to send · Shift+Enter for newline');
    expect(html).toContain('Start workflow');
    expect(html).toContain('gpt-4o');
    expect(html).not.toContain('Review changes');
    expect(html).not.toContain('Which area is affected');
  });

  it('uses Synod assistant label, consolidates demo badges, and renders markdown code blocks', () => {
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
          content: 'Show an example function',
          createdAt: '2026-01-01T00:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'm2',
          conversationId: '00000000-0000-4000-8000-000000000001',
          role: 'assistant',
          content: '```ts\nconst ok = true;\n```',
          createdAt: '2026-01-01T00:01:00.000Z',
          status: 'complete',
        },
      ],
    };

    const html = renderWorkspace({ conversation: demoConv, preview: true });
    expect(html).toContain('Synod');
    expect(html).toContain('Demo preview');
    expect(html).toContain('Copy ts code block');
    expect(html).toContain('Regenerate');
    expect(html).toContain('Copy');
  });

  it('shows streaming badge, cursor, and stop action while generation is in flight', () => {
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
    expect(html).toContain('data-status="streaming"');
    expect(html).toContain('Stop response');
    expect(html).not.toContain('Send message');
  });

  it('distinguishes uncertain transport failure Retry from consumed provider failure Try again', () => {
    const baseConv: Conversation = {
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

    const transportHtml = renderWorkspace({
      conversation: baseConv,
      pendingSubmission: {
        requestId: 'req-123',
        conversationId: 'conv-2',
        content: 'Follow up',
        model: 'gpt-4o',
        status: 'failed',
        failureKind: 'transport',
        error: 'Request timed out',
      },
    });
    expect(transportHtml).toContain('Stopped');
    expect(transportHtml).toContain('Request timed out');
    expect(transportHtml).toContain('>Retry<');

    const providerHtml = renderWorkspace({
      conversation: baseConv,
      pendingSubmission: {
        requestId: 'req-456',
        conversationId: 'conv-2',
        content: 'Follow up',
        model: 'gpt-4o',
        status: 'failed',
        failureKind: 'provider',
        error: '401 Unauthorized',
      },
    });
    expect(providerHtml).toContain('401 Unauthorized');
    expect(providerHtml).toContain('Try again');
    expect(providerHtml).not.toContain('>Retry<');
  });

  it('renders concise provider setup with collapsible host environment details', () => {
    const html = renderWorkspace({
      providerStatus: {
        available: false,
        model: '',
        reason: 'Select an OpenAI-compatible model ID to enable natural chat.',
        origin: 'https://api.openai.com',
      },
    });

    expect(html).toContain('Connect a chat model');
    expect(html).toContain('Host environment setup');
    expect(html).toContain('https://api.openai.com');
    expect(html).toContain('SYNOD_CHAT_KEY');
    expect(html).toContain('Model unavailable');
  });
});
