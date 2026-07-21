import React, { useState } from 'react';
import { Check, X, Plus, RefreshCw, Server, Terminal, Key } from 'lucide-react';
import type { Tool } from '../types';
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

export function WorkerPool({ tools, setTools, checkTools, config, updateConfig }: WorkerPoolProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [addMode, setAddMode] = useState<'preset' | 'custom'>('preset');
  
  const [selectedPresetId, setSelectedPresetId] = useState(PRESETS[0].id);
  const [apiKey, setApiKey] = useState('');
  
  const [customName, setCustomName] = useState('');
  const [customUrl, setCustomUrl] = useState('');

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
    
    updateConfig({
      tools: JSON.stringify(newTools),
      [`${preset.id}_key`]: apiKey
    });
    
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
      requiresKey: !!apiKey,
      status: 'checking'
    };

    const newTools = [...tools, toolObj];
    setTools(newTools);
    
    const updates: Record<string, string> = { tools: JSON.stringify(newTools) };
    if (apiKey) {
      updates[`${toolObj.id}_key`] = apiKey;
    }
    
    updateConfig(updates);
    
    setCustomName('');
    setCustomUrl('');
    setApiKey('');
    setShowAddForm(false);
    await checkTools([toolObj]);
  };

  return (
    <div className="worker-pool-container">
      <div className="worker-header">
        <h2>PROVIDERS</h2>
        <div className="actions">
          <button onClick={() => checkTools(tools)} className="icon-btn" title="Refresh">
            <RefreshCw size={14} />
          </button>
          <button onClick={() => setShowAddForm(!showAddForm)} className="icon-btn" title="Add Provider">
            <Plus size={14} />
          </button>
        </div>
      </div>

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
                placeholder="API Key" 
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                required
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
                placeholder="Base URL (e.g. http://localhost:1234/v1)" 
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
          <div key={tool.id} className="tool-card">
            <div className={`tool-item ${tool.status}`}>
              <div className="tool-icon-wrapper">
                {tool.requiresKey ? <Key size={14} /> : (tool.isHttp ? <Server size={14} /> : <Terminal size={14} />)}
              </div>
              <div className="tool-info">
                <span className="tool-name">{tool.name}</span>
                <span className="tool-url" style={{ fontSize: '0.7rem', color: 'var(--text-dim)' }}>
                  {tool.command}
                </span>
              </div>
              <div className="tool-status-indicator">
                {tool.status === 'checking' && <RefreshCw size={12} className="spin" />}
                {tool.status === 'connected' && <span className="dot success" />}
                {tool.status === 'disconnected' && <span className="dot error" />}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
