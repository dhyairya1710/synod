import React, { useState } from 'react';
import './SettingsModal.css';
import type { Tool } from '../types';
import { WorkerPool } from './WorkerPool';

export function applyTheme(themeName: string) {
  if (themeName === 'cyberpunk') {
    document.documentElement.style.setProperty('--text-dim', '#00FFFF');
    document.documentElement.style.setProperty('--accent-color', '#FF00FF');
    document.documentElement.style.setProperty('--success-color', '#00FFFF');
  } else if (themeName === 'mono') {
    document.documentElement.style.setProperty('--text-dim', '#AAAAAA');
    document.documentElement.style.setProperty('--accent-color', '#FFFFFF');
    document.documentElement.style.setProperty('--success-color', '#AAAAAA');
  } else if (themeName === 'warm') {
    document.documentElement.style.setProperty('--text-dim', '#FFAA00');
    document.documentElement.style.setProperty('--accent-color', '#FF5500');
    document.documentElement.style.setProperty('--success-color', '#FFAA00');
  } else {
    document.documentElement.style.setProperty('--text-dim', '#00CC00');
    document.documentElement.style.setProperty('--accent-color', '#00CC00');
    document.documentElement.style.setProperty('--success-color', '#00CC00');
  }
}

interface SettingsModalProps {
  config: Record<string, string>;
  updateConfig: (keyOrUpdates: string | Record<string, string>, value?: string) => void;
  onClose: () => void;
  tools: Tool[];
  setTools: React.Dispatch<React.SetStateAction<Tool[]>>;
  checkTools: (tools: Tool[]) => Promise<void>;
}

export function SettingsModal({ config, updateConfig, onClose, tools, setTools, checkTools }: SettingsModalProps) {
  const [localConfig, setLocalConfig] = useState<Record<string, string>>({ ...config });
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [activeTab, setActiveTab] = useState<'account' | 'providers' | 'theme'>('account');

  const cloudTools = tools.filter(t => t.requiresKey);

  const handleSave = () => {
    // Only save keys that were actually modified in this form!
    const updates: Record<string, string> = {};
    dirtyKeys.forEach(key => {
      if (config[key] !== localConfig[key]) {
        updates[key] = localConfig[key];
      }
    });
    
    if (Object.keys(updates).length > 0) {
      updateConfig(updates);
    }
    onClose();
  };

  const handleThemeChange = (themeName: string) => {
    setLocalConfig(prev => ({ ...prev, theme: themeName }));
    setDirtyKeys(prev => new Set(prev).add('theme'));
    applyTheme(themeName);
  };

  return (
    <div className="settings-overlay animate-fade-in">
      <div className="settings-modal">
        <div className="settings-header">
          <h2>SETTINGS</h2>
          <button className="close-btn" onClick={onClose} title="Close">[X]</button>
        </div>
        
        <div className="settings-body">
          <div className="settings-sidebar">
            <button 
              className={`settings-tab-btn ${activeTab === 'account' ? 'active' : ''}`}
              onClick={() => setActiveTab('account')}
            >
              ACCOUNT
            </button>
            <button 
              className={`settings-tab-btn ${activeTab === 'providers' ? 'active' : ''}`}
              onClick={() => setActiveTab('providers')}
            >
              PROVIDERS
            </button>
            <button 
              className={`settings-tab-btn ${activeTab === 'theme' ? 'active' : ''}`}
              onClick={() => setActiveTab('theme')}
            >
              THEME
            </button>
          </div>

          <div className="settings-content">
            {activeTab === 'account' && (
              <>
                <div className="settings-intro">
                  Manage your profile and view system status.
                </div>
                
                <div className="settings-form">
                  <fieldset className="setting-fieldset">
                    <legend>[ PROFILE ]</legend>
                    <div className="setting-item">
                      <label>&gt; USER_NAME:</label>
                      <input 
                        type="text" 
                        className="setting-input"
                        placeholder="Operator"
                        value={localConfig['user_name'] || ''}
                        onChange={(e) => {
                          setLocalConfig(prev => ({ ...prev, user_name: e.target.value }));
                          setDirtyKeys(prev => new Set(prev).add('user_name'));
                        }}
                      />
                    </div>
                  </fieldset>

                  <fieldset className="setting-fieldset">
                    <legend>[ USAGE & CONTEXT ]</legend>
                    <div className="setting-item" style={{ color: 'var(--text-dim)', paddingTop: '0.5rem' }}>
                      &gt; Connected Providers: {tools.filter(t => t.status === 'connected').length}
                    </div>
                    <div className="setting-item" style={{ color: 'var(--text-dim)' }}>
                      &gt; Configured Tools: {tools.length}
                    </div>
                  </fieldset>
                </div>
              </>
            )}

            {activeTab === 'providers' && (
              <div>
                <div className="settings-intro" style={{ marginBottom: '2rem' }}>
                  Manage your local and remote providers. Add custom HTTP endpoints or local processes like Ollama.
                </div>
                <WorkerPool 
                  tools={tools} 
                  setTools={setTools} 
                  checkTools={checkTools} 
                  config={config} 
                  updateConfig={updateConfig} 
                />
              </div>
            )}

            {activeTab === 'theme' && (
              <div className="settings-form">
                <div className="settings-intro">
                  Select a theme preset for the UI.
                </div>
                <div className="theme-grid">
                  {[
                    { id: 'terminal', name: 'Terminal Green', bg: '#000000', main: '#FFFFFF', dim: '#00CC00', accent: '#00CC00' },
                    { id: 'cyberpunk', name: 'Cyberpunk', bg: '#000000', main: '#FFFFFF', dim: '#00FFFF', accent: '#FF00FF' },
                    { id: 'mono', name: 'Monochrome', bg: '#000000', main: '#FFFFFF', dim: '#AAAAAA', accent: '#FFFFFF' },
                    { id: 'warm', name: 'Warm Amber', bg: '#000000', main: '#FFFFFF', dim: '#FFAA00', accent: '#FF5500' }
                  ].map(t => {
                    const isActive = localConfig.theme === t.id || (!localConfig.theme && t.id === 'terminal');
                    return (
                      <div 
                        key={t.id} 
                        className={`theme-preview-card ${isActive ? 'active' : ''}`}
                        onClick={() => handleThemeChange(t.id)}
                        style={{ 
                          backgroundColor: t.bg,
                          borderColor: isActive ? t.accent : '#333',
                          boxShadow: isActive ? `0 0 10px ${t.accent}40` : 'none'
                        }}
                      >
                        <div className="theme-preview-header" style={{ color: t.main }}>
                          {t.name}
                        </div>
                        <div className="theme-preview-body">
                          <div className="fake-line" style={{ background: t.dim, width: '80%' }}></div>
                          <div className="fake-line" style={{ background: t.dim, width: '60%' }}></div>
                          <div className="fake-button" style={{ 
                            border: `1px solid ${t.accent}`,
                            color: t.accent,
                            background: `${t.accent}10`
                          }}>
                            Sample Button
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                <fieldset className="setting-fieldset" style={{ marginTop: '1rem' }}>
                  <legend>[ DISPLAY SCALING ]</legend>
                  <div className="setting-item">
                    <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                      &gt; UI ZOOM LEVEL:
                      <span style={{ color: 'var(--text-main)' }}>{localConfig.zoom || '100'}%</span>
                    </label>
                    <input 
                      type="range" 
                      min="80" 
                      max="140" 
                      step="10" 
                      value={localConfig.zoom || '100'} 
                      onChange={(e) => {
                        setLocalConfig(prev => ({ ...prev, zoom: e.target.value }));
                        setDirtyKeys(prev => new Set(prev).add('zoom'));
                        document.documentElement.style.fontSize = `${16 * (parseInt(e.target.value) / 100)}px`;
                      }}
                      style={{ accentColor: 'var(--accent-color)', width: '100%', cursor: 'pointer' }}
                    />
                    <div className="setting-hint">/* SCALES ALL UI TEXT PROPORTIONALLY */</div>
                  </div>
                </fieldset>
              </div>
            )}
          </div>
        </div>

        <div className="settings-footer">
          <button className="save-config-btn" onClick={handleSave}>
            <span className="blink-cursor">&gt;</span> SAVE CHANGES
          </button>
        </div>
      </div>
    </div>
  );
}
