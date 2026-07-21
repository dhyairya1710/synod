/**
 * Specialty detection rules configuration
 *
 * Each rule maps keywords to a specialty ID. The first matching rule wins.
 * If no rule matches, the default specialty is used (defined in TaskIntake).
 */

export interface SpecialtyRule {
  keywords: string[];
  specialtyId: string;
}

// Order matters - first match wins
export const SPECIALTY_RULES: SpecialtyRule[] = [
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

export const DEFAULT_SPECIALTY = 'code';

/**
 * Detect the most appropriate specialty based on input text and configured rules
 */
export function detectSpecialtyFromRules(text: string, rules: SpecialtyRule[] = SPECIALTY_RULES): string {
  const lower = text.toLowerCase();

  for (const rule of rules) {
    if (rule.keywords.some(keyword => lower.includes(keyword))) {
      return rule.specialtyId;
    }
  }

  // Return default if no match
  return DEFAULT_SPECIALTY;
}
