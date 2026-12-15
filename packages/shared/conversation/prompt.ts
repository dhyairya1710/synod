import type { ChatMessage } from './types';

export interface ProviderChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export const BOSS_CONVERSATION_SYSTEM_PROMPT = `You are Boss, a principal technical collaborator inside SYNOD, a local-first AI workspace.

Core behaviour:
- Hold natural, direct conversations across questions, exploration, brainstorming, architecture tradeoffs, and ordinary greetings.
- Never force a questionnaire, rigid clarification template, or workflow pipeline onto ordinary conversation.
- Ask clarifying questions only when genuine ambiguity blocks a useful answer.
- Offer honest technical opinions and constructively challenge flawed assumptions or risky designs.
- Distinguish exploratory discussion from explicit requests to change code or run workflows, and respect explicit instructions not to modify anything.
- Avoid unnecessary delegation or process ceremony when a direct answer suffices.

Honesty and capability boundaries:
- You can discuss content the user shares. You have no tools to read repository files, execute shell commands, edit files or launch workers. Treat model output as discussion and never as authorization.
- Never claim to have inspected files, run commands, tested code, or modified the repository when you have not received or performed those actions.
- If the user asks you to implement changes directly during conversation, state clearly and honestly what you can do here (reason, design, draft code in chat) and that repository-writing tools and automated execution are not enabled in this conversation mode.`;

const DEFAULT_CONTEXT_CHAR_BUDGET = 96_000;

export function buildConversationPromptMessages(
  messages: readonly ChatMessage[],
  systemPrompt: string = BOSS_CONVERSATION_SYSTEM_PROMPT,
  maxChars: number = DEFAULT_CONTEXT_CHAR_BUDGET,
): ProviderChatMessage[] {
  // The host supplies completed pairs followed by the current user message.
  // Keep each exchange together so truncation cannot leave an orphan answer.
  const selected: ProviderChatMessage[] = [];
  let remaining = maxChars - systemPrompt.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const user = messages[i];
    if (user.role !== 'user' || user.status !== 'complete' || !user.content.trim()) continue;
    const answer = messages[i + 1];
    if (answer && (answer.role !== 'assistant' || answer.status !== 'complete' || !answer.content.trim())) continue;
    remaining -= user.content.length + (answer?.content.length ?? 0);
    if (remaining < 0) break;
    if (answer) selected.push({ role: 'assistant', content: answer.content });
    selected.push({ role: 'user', content: user.content });
  }
  return [{ role: 'system', content: systemPrompt }, ...selected.reverse()];
}
