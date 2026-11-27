export function buildCloudPayload(
  toolId: string,
  userModel: string,
  history: { role: string, content: string }[]
) {
  const systemPrompt = "You are a powerful AI Agent running on the user's local machine. You have access to a local terminal. If you need to run a shell command to list directories, read files, or check system state, output your command wrapped exactly in <execute>command</execute> tags. Only output one command at a time. The system will run it and return the output to you.";
  
  if (toolId === 'gemini') {
    const model = userModel || 'gemini-1.5-flash';
    const contents = history.map(m => ({
      role: (m.role === 'assistant' || m.role === 'system') ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));
    return { model, body: { system_instruction: { parts: [{ text: systemPrompt }] }, contents } };
  }

  if (toolId === 'anthropic') {
    const model = userModel || 'claude-3-5-sonnet-20240620';
    return { model, body: { model, max_tokens: 1024, system: systemPrompt, messages: history, stream: true } };
  }

  // OpenAI, Groq, OpenRouter, Ollama all support role: 'system' in messages array
  const enrichedHistory = [
    { role: 'system', content: systemPrompt },
    ...history
  ];

  if (toolId === 'ollama') {
    const model = userModel || 'llama3';
    return { model, body: { model, messages: enrichedHistory, stream: true } };
  }

  let defaultModel = 'gpt-3.5-turbo';
  if (toolId === 'openrouter') {
    defaultModel = 'meta-llama/llama-3.1-8b-instruct:free';
  } else if (toolId === 'nim') {
    defaultModel = 'meta/llama3-8b-instruct';
  } else if (toolId === 'openai') {
    defaultModel = 'gpt-4o-mini';
  } else if (toolId === 'groq') {
    defaultModel = 'llama3-8b-8192';
  }

  const model = userModel || defaultModel;
  return { model, body: { model, messages: enrichedHistory, stream: true } };
}
