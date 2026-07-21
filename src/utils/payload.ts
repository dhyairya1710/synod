export function buildCloudPayload(
  toolId: string,
  userModel: string,
  history: { role: string, content: string }[]
) {
  if (toolId === 'gemini') {
    const model = userModel || 'gemini-1.5-flash';
    const contents = history.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));
    return { model, body: { contents } };
  }

  if (toolId === 'ollama') {
    const model = userModel || 'llama3';
    return { model, body: { model, messages: history, stream: true } };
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
  return { model, body: { model, messages: history, stream: true } };
}
