import { describe, it, expect } from 'vitest';
import { determineToolsToTry, detectSpecialty } from './routing';
import type { Tool } from '../types';

describe('routing utility', () => {
  const tools: Tool[] = [
    { id: 'ollama', name: 'Ollama', command: '', isHttp: true, requiresKey: false, specialty: 'reasoning', status: 'connected' },
    { id: 'openai', name: 'OpenAI', command: '', isHttp: true, requiresKey: true, specialty: 'cloud', status: 'connected' },
    { id: 'cursor', name: 'Cursor', command: '', isHttp: false, requiresKey: false, specialty: 'code', status: 'connected' },
  ];

  it('should detect specialty based on keywords', () => {
    expect(detectSpecialty('write a blog post')).toBe('writing');
    expect(detectSpecialty('help me debug this script')).toBe('code');
    expect(detectSpecialty('generate a picture of a cat')).toBe('images');
    expect(detectSpecialty('plan a trip')).toBe('reasoning');
    expect(detectSpecialty('hello there')).toBe('write');
  });

  it('should respect bossAiOverride and disable fallbacks', () => {
    const config = {};
    const result = determineToolsToTry('hello', tools, config, 'openai');
    
    expect(result.length).toBe(1);
    expect(result[0].id).toBe('openai');
  });

  it('should use config default for specialty and fallback correctly', () => {
    const config = { 'code': 'cursor' };
    const result = determineToolsToTry('help me debug', tools, config, '');
    
    // Primary should be cursor. 
    // Fallback 1 should be ollama (local priority).
    // Fallback 2 should be openai (remaining).
    expect(result.length).toBe(3);
    expect(result[0].id).toBe('cursor');
    expect(result[1].id).toBe('ollama');
    expect(result[2].id).toBe('openai');
  });

  it('should fallback to first tool of specialty if no config', () => {
    const config = {};
    const result = determineToolsToTry('help me debug', tools, config, '');
    
    expect(result[0].id).toBe('cursor');
  });
});
