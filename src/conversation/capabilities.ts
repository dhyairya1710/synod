export type ProviderCapability =
  | {
      supported: true;
      kind: 'openai-compatible';
      streaming: true;
    }
  | {
      supported: false;
      kind: 'local' | 'manual' | 'handoff' | 'codex' | 'invalid';
      reason: string;
    };

const MODEL_ID_PATTERN = /^[\w][\w./:@-]{0,119}$/;

export function getProviderCapability(model: string): ProviderCapability {
  if (typeof model !== 'string' || !model.trim() || model.includes('\0')) {
    return {
      supported: false,
      kind: 'invalid',
      reason: 'Select a valid conversation model.',
    };
  }

  const trimmed = model.trim();
  if (trimmed === 'local') {
    return {
      supported: false,
      kind: 'local',
      reason:
        'The local workflow route handles interviews and compaction. Select a named chat server model.',
    };
  }

  if (['manual', 'manual_handoff', 'browser_handoff', 'clipboard', 'codex_cli', 'claude_cli'].includes(trimmed)) {
    return {
      supported: false,
      kind: 'manual',
      reason:
        'This workflow route is unavailable for chat. Select a named chat server model.',
    };
  }

  if (trimmed === '@codex') {
    return {
      supported: false,
      kind: 'codex',
      reason:
        'Codex CLI is currently restricted to staged Boss workflows and does not expose a verified streaming multi-turn conversation mode. Select an OpenAI-compatible model.',
    };
  }

  if (trimmed.startsWith('@')) {
    return {
      supported: false,
      kind: 'handoff',
      reason: `Route ${trimmed} is a clipboard handoff target and does not support live in-app conversation. Select an OpenAI-compatible model.`,
    };
  }

  if (!MODEL_ID_PATTERN.test(trimmed)) {
    return {
      supported: false,
      kind: 'invalid',
      reason: `Model identifier "${trimmed}" contains unsupported characters or exceeds 120 characters.`,
    };
  }

  return {
    supported: true,
    kind: 'openai-compatible',
    streaming: true,
  };
}
