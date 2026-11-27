import { useState, useEffect } from 'react';
import { Plus, RefreshCw, Server, Terminal, Key } from 'lucide-react';
import type { Tool } from '../types';
import { ModelSelector } from './ModelSelector';
import './WorkerPool.css';

interface WorkerPoolProps {
  tools: Tool[];
  setTools: React.Dispatch<React.SetStateAction<Tool[]>>;
  checkTools: (toolsToCheck: Tool[]) => Promise<void>;
  config: Record<string, string>;
  updateConfig: (keyOrUpdates: string | Record<string, string>, value?: string) => void;
}

const PRESETS = [
  { id: 'openai', name: 'OpenAI', command: 'https://api.openai.com/v1', isHttp: true, requiresKey: true, specialty: 'cloud' },
  { id: 'anthropic', name: 'Anthropic', command: 'https://api.anthropic.com/v1', isHttp: true, requiresKey: true, specialty: 'cloud' },
  { id: 'gemini', name: 'Google Gemini', command: 'https://generativelanguage.googleapis.com', isHttp: true, requiresKey: true, specialty: 'cloud' },
  { id: 'openrouter', name: 'OpenRouter', command: 'https://openrouter.ai/api/v1', isHttp: true, requiresKey: true, specialty: 'cloud' },
  { id: 'groq', name: 'Groq', command: 'https://api.groq.com/openai/v1', isHttp: true, requiresKey: true, specialty: 'cloud' },
];

const HARDCODED_MODEL_PRESETS: Record<string, string[]> = {
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4-turbo', 'o1-mini', 'o1-preview'],
  anthropic: ['claude-3-5-sonnet-20240620', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229'],
  gemini: ['gemini-1.5-flash', 'gemini-1.5-pro'],
  groq: ['llama3-8b-8192', 'llama3-70b-8192', 'mixtral-8x7b-32768', 'gemma2-9b-it'],
  openrouter: ['meta-llama/llama-3.1-8b-instruct:free', 'google/gemma-2-9b-it:free', 'gryphe/mythomax-l2-13b:free'],
  ollama: ['llama3', 'mistral', 'codellama', 'phi3'],
};

export function WorkerPool({ tools, setTools, checkTools, config, updateConfig }: WorkerPoolProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [addMode, setAddMode] = useState<'preset' | 'custom'>('preset');

  const [selectedPresetId, setSelectedPresetId] = useState(PRESETS[0].id);
  const [apiKey, setApiKey] = useState('');

  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');

  const [ollamaDetected, setOllamaDetected] = useState(false);

  const [expandedToolId, setExpandedToolId] = useState<string | null>(null);

  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.checkOllamaLocal().then(isLocal => {
        if (isLocal && !tools.some(t => t.id === 'ollama')) {
          setOllamaDetected(true);
        } else {
          setOllamaDetected(false);
        }
      });
    }
  }, [tools]);

  const handleAddLocalOllama = async () => {
    const ollamaTool: Tool = {
      id: 'ollama',
      name: 'Local Ollama',
      command: 'http://127.0.0.1:11434',
      specialty: 'local',
      isHttp: true,
      requiresKey: false,
      status: 'checking'
    };
    const newTools = [...tools, ollamaTool];
    setTools(newTools);
    updateConfig({ tools: JSON.stringify(newTools) });
    setOllamaDetected(false);
    await checkTools([ollamaTool]);
  };

  const handleAddPreset = async (e: React.FormEvent) => {
    e.preventDefault();
    const preset = PRESETS.find(p => p.id === selectedPresetId);
    if (!preset) return;

    let existingTool = tools.find(t => t.id === preset.id);
    let newTools = tools;

    if (!existingTool) {
      const toolObj: Tool = { ...preset, status: 'checking' };
      newTools = [...tools, toolObj];
      setTools(newTools);
    }

    const updates: Record<string, string> = {
      tools: JSON.stringify(newTools)
    };
    if (apiKey) {
      updates[`${preset.id}_key`] = apiKey;
    }

    updateConfig(updates);

    setApiKey('');
    setShowAddForm(false);
    await checkTools(newTools);
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName || !customUrl) return;

    const toolObj: Tool = {
      id: customName.toLowerCase().replace(/\s+/g, '-'),
      name: customName,
      command: customUrl,
      specialty: 'cloud',
      isHttp: true,
      requiresKey: true,
      status: 'checking'
    };

    const newTools = [...tools, toolObj];
    setTools(newTools);

    const updates: Record<string, string> = {
      tools: JSON.stringify(newTools)
    };
    if (apiKey) {
      updates[`${toolObj.id}_key`] = apiKey;
    }
    updateConfig(updates);

    setCustomName('');
    setCustomUrl('');
    setApiKey('');
    setShowAddForm(false);
    await checkTools(newTools);
  };

  const handleRemove = (id: string) => {
    const newTools = tools.filter(t => t.id !== id);
    setTools(newTools);
    updateConfig({ tools: JSON.stringify(newTools) });
  };

  return (
    <div className="worker-pool-container">
      <div className="settings-section-header">
        <h3 className="section-title">Providers</h3>
        <div className="header-actions">
          <button onClick={() => checkTools(tools)} className="icon-btn" title="Refresh all">
            <RefreshCw size={14} />
          </button>
          <button onClick={() => setShowAddForm(!showAddForm)} className="icon-btn" title="Add Provider">
            <Plus size={14} />
          </button>
        </div>
      </div>

      {ollamaDetected && (
        <div className="add-tool-container glass-panel" style={{ borderColor: 'var(--success-color)', marginBottom: '1rem', padding: '1rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <strong style={{ color: 'var(--text-main)', display: 'block', marginBottom: '0.25rem' }}>Local Ollama Detected!</strong>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-dim)' }}>We found an Ollama instance running on port 11434.</span>
          </div>
          <button onClick={handleAddLocalOllama} className="primary-btn" style={{ padding: '0.5rem 1rem' }}>
            Add to Workspace
          </button>
        </div>
      )}

      {showAddForm && (
        <div className="add-tool-container glass-panel">
          <div className="add-tool-tabs">
            <button
              className={`tab-btn ${addMode === 'preset' ? 'active' : ''}`}
              onClick={() => setAddMode('preset')}
            >
              PRESET
            </button>
            <button
              className={`tab-btn ${addMode === 'custom' ? 'active' : ''}`}
              onClick={() => setAddMode('custom')}
            >
              CUSTOM
            </button>
          </div>

          {addMode === 'preset' ? (
            <form className="add-tool-form" onSubmit={handleAddPreset}>
              <select
                value={selectedPresetId}
                onChange={e => setSelectedPresetId(e.target.value)}
                className="setting-input"
              >
                {PRESETS.map(p => (
                  <option key={p.id} value={p.id}>{p.name} ({p.command})</option>
                ))}
              </select>
              <input
                type="password"
                placeholder={config[`${selectedPresetId}_key`] ? "API Key (leave blank to keep existing)" : "API Key"}
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                required={!config[`${selectedPresetId}_key`]}
                className="setting-input"
              />
              <button type="submit" className="primary-btn">Add / Update Provider</button>
            </form>
          ) : (
            <form className="add-tool-form" onSubmit={handleAddCustom}>
              <input
                type="text"
                placeholder="Provider Name (e.g. LM Studio)"
                value={customName}
                onChange={e => setCustomName(e.target.value)}
                required
                className="setting-input"
              />
              <input
                type="text"
                placeholder="Base URL or API Endpoint (e.g. http://localhost:1234/v1)"
                value={customUrl}
                onChange={e => setCustomUrl(e.target.value)}
                required
                className="setting-input"
              />
              <input
                type="password"
                placeholder="API Key (Optional)"
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                className="setting-input"
              />
              <button type="submit" className="primary-btn">Add Custom Provider</button>
            </form>
          )}
        </div>
      )}

      <div className="tools-list">
        {tools.map(tool => (
          <div key={tool.id} className="tool-card" style={{ display: 'flex', flexDirection: 'column' }}>
            <div
              className={`tool-item ${tool.status}`}
              onClick={() => setExpandedToolId(expandedToolId === tool.id ? null : tool.id)}
              style={{ cursor: 'pointer' }}
            >
              <div className="tool-icon-wrapper">
                {tool.requiresKey ? <Key size={14} /> : (tool.isHttp ? <Server size={14} /> : <Terminal size={14} />)}
              </div>
              <div className="tool-info">
                <span className="tool-name">{tool.name}</span>
                <span className="tool-url">{tool.command}</span>
              </div>
              <div className="tool-status">
                {tool.status === 'connected' && <span className="status-dot connected" title="Connected"></span>}
                {tool.status === 'disconnected' && <span className="status-dot error" title="Connection Error"></span>}
                {tool.status === 'checking' && <span className="status-dot checking" title="Checking..."></span>}
              </div>
              <div className="tool-actions">
                <button
                  className="icon-btn danger"
                  onClick={(e) => { e.stopPropagation(); handleRemove(tool.id); }}
                  title="Remove"
                >
                  &times;
                </button>
              </div>
            </div>

            {expandedToolId === tool.id && (
              <div className="tool-expanded-details" style={{ padding: '0 1rem 1rem 1rem', background: 'rgba(0,0,0,0.1)', borderTop: '1px solid var(--border-glass)' }}>
                <ModelSelector
                  tool={tool}
                  config={config}
                  updateConfig={updateConfig}
                  presets={HARDCODED_MODEL_PRESETS[tool.id] || []}
                />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
