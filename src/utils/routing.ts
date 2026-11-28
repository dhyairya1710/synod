import type { Tool } from '../types';

// The first matching specialty wins.
const SPECIALTY_RULES = [
  {
    keywords: ['image', 'draw', 'generate a picture', 'photo', 'illustration'],
    specialtyId: 'images'
  },
  {
    keywords: ['code', 'script', 'debug', 'program', 'software', 'function'],
    specialtyId: 'code'
  },
  {
    keywords: ['write', 'essay', 'blog', 'article', 'document', 'draft'],
    specialtyId: 'writing'
  },
  {
    keywords: ['plan', 'think', 'reason', 'analyze', 'strategize'],
    specialtyId: 'reasoning'
  }
];

export function detectSpecialty(text: string): string {
  const lower = text.toLowerCase();

  for (const rule of SPECIALTY_RULES) {
    if (rule.keywords.some(keyword => lower.includes(keyword))) {
      return rule.specialtyId;
    }
  }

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
