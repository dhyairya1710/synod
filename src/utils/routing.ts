import type { Tool } from '../types';

export function detectSpecialty(text: string): string {
  const lower = text.toLowerCase();
  if (lower.includes('image') || lower.includes('draw') || lower.includes('generate a picture')) return 'images';
  if (lower.includes('code') || lower.includes('script') || lower.includes('debug')) return 'code';
  if (lower.includes('write') || lower.includes('essay') || lower.includes('blog')) return 'writing';
  if (lower.includes('plan') || lower.includes('think') || lower.includes('reason')) return 'reasoning';
  return 'write';
}

export function determineToolsToTry(
  userPrompt: string,
  connectedTools: Tool[],
  config: Record<string, string>,
  bossAiOverride: string
): Tool[] {
  const specialty = detectSpecialty(userPrompt);
  let primaryTool: Tool | undefined;

  if (bossAiOverride) {
    primaryTool = connectedTools.find(t => t.id === bossAiOverride);
  } else {
    if (config[specialty]) {
      primaryTool = connectedTools.find(t => t.id === config[specialty]);
    }
    if (!primaryTool) {
      const specialtyTools = connectedTools.filter(t => t.specialty === specialty);
      primaryTool = specialtyTools.length > 0 ? specialtyTools[0] : undefined;
    }
  }

  let toolsToTry: Tool[] = [];
  if (primaryTool) toolsToTry.push(primaryTool);
  
  if (!bossAiOverride) {
    const ollamaTool = connectedTools.find(t => t.id === 'ollama');
    if (ollamaTool && ollamaTool.id !== primaryTool?.id) {
        toolsToTry.push(ollamaTool);
    }

    for (const t of connectedTools) {
        if (!toolsToTry.find(used => used.id === t.id)) {
            toolsToTry.push(t);
        }
    }
  }

  return toolsToTry;
}
