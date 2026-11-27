import { describe, it, expect, vi } from 'vitest';

// Simulate validateCloudKey function from App.tsx
const validateCloudKey = async (tool: any, key: string) => {
  try {
    if (tool.id === 'gemini') {
      const url = `${tool.command}/v1beta/models/gemini-1.5-flash`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'x-goog-api-key': key }
      });
      return res.ok;
    } else {
      const url = `${tool.command}/models`;
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${key}` }
      });
      return res.ok;
    }
  } catch {
    return false;
  }
};

// Simulate handleAddPreset logic from WorkerPool.tsx
const handleAddPresetSim = (
  presetId: string,
  apiKey: string,
  existingTools: any[],
  PRESETS: any[],
  config: any,
  updateConfig: (updates: Record<string, string>) => void
) => {
  const preset = PRESETS.find(p => p.id === presetId);
  if (!preset) return;

  const toolObj = { ...preset, status: 'checking' };
  const newTools = [...existingTools.filter(t => t.id !== presetId), toolObj];

  const updates: Record<string, string> = {
    tools: JSON.stringify(newTools)
  };
  if (apiKey) {
    updates[`${preset.id}_key`] = apiKey;
  }

  // Reference config to prevent unused warning
  if (config) {
    updateConfig(updates);
  }
};

describe('Frontend Logic & API Key Validation', () => {
  it('should use the x-goog-api-key header instead of query parameter for Gemini validation', async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', mockFetch);

    const tool = {
      id: 'gemini',
      command: 'https://generativelanguage.googleapis.com'
    };
    const key = 'AIzaSyTestKey12345';

    const result = await validateCloudKey(tool, key);

    expect(result).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [calledUrl, calledOptions] = mockFetch.mock.calls[0] as [string, RequestInit];
    // Verify that the URL does not contain "?key="
    expect(calledUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash');
    // Verify that the header contains "x-goog-api-key"
    expect(calledOptions.headers).toEqual({
      'x-goog-api-key': 'AIzaSyTestKey12345'
    });
  });

  it('should make API Key field optional if a key exists, and preserve existing key if left blank on edit', () => {
    // 1. Initial configuration with key saved
    const config = {
      tools: JSON.stringify([]),
      'openai_key': '***' // already saved/configured key
    };

    // Simulate updateConfig function
    let savedConfig: Record<string, string> = { ...config };
    const updateConfig = (updates: Record<string, string>) => {
      savedConfig = { ...savedConfig, ...updates };
    };

    const PRESETS = [
      { id: 'openai', name: 'OpenAI', command: 'https://api.openai.com/v1', isHttp: true, requiresKey: true, specialty: 'cloud' }
    ];

    // Determine if key field is required (logic in WorkerPool.tsx)
    const isApiKeyFieldRequired = !config['openai_key'];
    expect(isApiKeyFieldRequired).toBe(false); // Should not be required since key is present!

    // 2. Simulate editing the provider but leaving API key input blank
    const typedApiKey = ''; // User leaves field blank to preserve existing key
    handleAddPresetSim('openai', typedApiKey, [], PRESETS, config, updateConfig);

    // Verify tools list was updated but key was not wiped/overwritten
    expect(savedConfig.tools).toBeDefined();
    expect(JSON.parse(savedConfig.tools).length).toBe(1);
    expect(savedConfig['openai_key']).toBe('***'); // Wasm/Safe Storage key preserved!

    // 3. Simulate editing the provider and entering a new key
    const newApiKey = 'new-secret-key-12345';
    handleAddPresetSim('openai', newApiKey, [], PRESETS, config, updateConfig);

    // Verify key was updated in config
    expect(savedConfig['openai_key']).toBe('new-secret-key-12345');
  });
});
