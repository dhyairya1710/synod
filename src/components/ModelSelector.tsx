import { useState, useEffect } from 'react';
import { Settings } from 'lucide-react';
import type { Tool } from '../types';

interface ModelSelectorProps {
  tool: Tool;
  config: Record<string, string>;
  updateConfig: (keyOrUpdates: string | Record<string, string>, value?: string) => void;
  // If provided, the user can supply a hardcoded fallback if live models fail.
  presets?: string[];
}

export function ModelSelector({ tool, config, updateConfig, presets = [] }: ModelSelectorProps) {
  const [liveModels, setLiveModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [customModelText, setCustomModelText] = useState('');

  useEffect(() => {
    let isMounted = true;
    const fetchModels = async () => {
      setLoading(true);
      try {
        if (window.electronAPI?.getProviderModels) {
          const fetched = await window.electronAPI.getProviderModels(tool.id);
          if (isMounted) {
            setLiveModels(fetched || []);
          }
        }
      } catch (e) {
        console.error('Failed to fetch models for tool:', tool.id, e);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchModels();
    return () => { isMounted = false; };
  }, [tool.id]);

  const currentModelsList = liveModels.length > 0 ? liveModels : presets;
  const currentModel = config[`${tool.id}_model`] || '';

  return (
    <div className="model-selector-container" style={{ padding: '0.5rem 0', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
      <div className="model-selector-title" style={{ fontSize: '0.65rem', fontWeight: 700, color: 'var(--text-dim)', letterSpacing: '0.08em', display: 'flex', alignItems: 'center' }}>
        <Settings size={10} style={{ marginRight: '4px' }} />
        MODEL FOR {tool.name.toUpperCase()}
      </div>

      {loading && (
        <div className="loading-models" style={{ fontSize: '0.7rem', color: 'var(--text-dim)', fontStyle: 'italic' }}>
          Fetching live models...
        </div>
      )}

      {!loading && currentModelsList.length === 0 && (
        <div className="model-fetch-error" style={{ fontSize: '0.75rem', color: 'var(--accent-color)', background: 'var(--bg-glass-hover)', padding: '0.5rem', borderRadius: 'var(--radius-sm)' }}>
          Could not fetch model list — enter a model slug manually below.
        </div>
      )}

      {currentModelsList.length > 0 && (
        <div className="models-presets-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '0.25rem', maxHeight: '120px', overflowY: 'auto' }}>
          {currentModelsList.map(model => (
            <button
              key={model}
              className={`model-preset-btn ${currentModel === model ? 'active' : ''}`}
              onClick={() => updateConfig(`${tool.id}_model`, model)}
              style={{
                background: currentModel === model ? 'var(--accent-glow)' : 'rgba(0, 255, 0, 0.02)',
                color: currentModel === model ? 'var(--accent-color)' : 'var(--text-dim)',
                border: `1px solid ${currentModel === model ? 'var(--accent-color)' : 'var(--border-glass)'}`,
                fontWeight: currentModel === model ? 'bold' : 'normal',
                fontSize: '0.7rem', padding: '0.35rem 0.5rem', textAlign: 'center', borderRadius: 'var(--radius-sm)', cursor: 'pointer', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
              }}
            >
              {model}
            </button>
          ))}
        </div>
      )}

      <div className="custom-model-input-wrapper" style={{ display: 'flex', gap: '0.25rem', marginTop: '0.25rem' }}>
        <input
          type="text"
          placeholder="Custom model slug (e.g. gpt-4-turbo)..."
          value={customModelText}
          onChange={(e) => setCustomModelText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && customModelText.trim()) {
              updateConfig(`${tool.id}_model`, customModelText.trim());
              setCustomModelText('');
            }
          }}
          style={{ flex: 1, background: 'var(--bg-deep)', border: '1px solid var(--border-glass)', color: 'var(--text-main)', fontSize: '0.7rem', padding: '0.35rem 0.5rem', borderRadius: 'var(--radius-sm)', outline: 'none', fontFamily: 'var(--font-mono)' }}
        />
        <button
          onClick={() => {
            if (customModelText.trim()) {
              updateConfig(`${tool.id}_model`, customModelText.trim());
              setCustomModelText('');
            }
          }}
          style={{ background: 'var(--accent-color)', color: 'var(--bg-deep)', fontSize: '0.7rem', fontWeight: 'bold', padding: '0.35rem 0.75rem', borderRadius: 'var(--radius-sm)', cursor: 'pointer', border: 'none' }}
        >
          SET
        </button>
      </div>
    </div>
  );
}
