import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import type { Tool } from '../types';
import { ModelSelector } from './ModelSelector';

interface ModelPickerProps {
  tools: Tool[];
  config: Record<string, string>;
  updateConfig: (keyOrUpdates: string | Record<string, string>, value?: string) => void;
}

const SPECIALTIES = [
  { id: 'code', label: 'CODE', icon: '⌘' },
  { id: 'images', label: 'IMAGES', icon: '◈' },
  { id: 'reasoning', label: 'REASON', icon: '◎' },
  { id: 'writing', label: 'WRITE', icon: '✦' },
  { id: 'local-private', label: 'LOCAL', icon: '⬡' },
];

const DEFAULT_MODELS: Record<string, string> = {
  gemini: 'gemini-1.5-flash',
  anthropic: 'claude-3-5-sonnet-20240620',
  ollama: 'llama3',
  openrouter: 'meta-llama/llama-3.1-8b-instruct:free',
  nim: 'meta/llama3-8b-instruct',
  openai: 'gpt-4o-mini',
  groq: 'llama3-8b-8192',
};

const HARDCODED_MODEL_PRESETS: Record<string, string[]> = {
  openai: ['gpt-4o-mini', 'gpt-4o', 'gpt-4-turbo', 'o1-mini', 'o1-preview'],
  anthropic: ['claude-3-5-sonnet-20240620', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229'],
  gemini: ['gemini-1.5-flash', 'gemini-1.5-pro'],
  groq: ['llama3-8b-8192', 'llama3-70b-8192', 'mixtral-8x7b-32768', 'gemma2-9b-it'],
  openrouter: ['meta-llama/llama-3.1-8b-instruct:free', 'google/gemma-2-9b-it:free', 'gryphe/mythomax-l2-13b:free'],
  ollama: ['llama3', 'mistral', 'codellama', 'phi3'],
};

export function ModelPicker({ tools, config, updateConfig }: ModelPickerProps) {
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);

  const getActiveTool = (specialtyId: string) => {
    const configuredId = config[specialtyId];
    if (configuredId) {
      const tool = tools.find(t => t.id === configuredId);
      if (tool) return tool;
    }
    return tools.find(t => t.specialty === specialtyId && t.status === 'connected') || null;
  };

  const getAvailableTools = () => {
    return tools.filter(t => t.status === 'connected');
  };

  return (
    <div className="relative">
      <div
        className="flex items-center gap-1.5 px-4 py-2 shrink-0 overflow-x-auto"
        style={{ borderBottom: `1px solid var(--border-glass)` }}
      >
        {SPECIALTIES.map(specialty => {
          const activeTool = getActiveTool(specialty.id);
          const isDropdownOpen = activeDropdown === specialty.id;
          const activeModelName = activeTool
            ? (config[`${activeTool.id}_model`] || DEFAULT_MODELS[activeTool.id] || activeTool.name)
            : 'NONE';

          return (
            <div key={specialty.id} className="relative shrink-0">
              <button
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[9px] font-semibold tracking-[0.09em] transition-all hover:scale-105 active:scale-95"
                onClick={() => setActiveDropdown(isDropdownOpen ? null : specialty.id)}
                style={{
                  background: isDropdownOpen ? 'rgba(216,171,100,0.12)' : 'rgba(255,255,255,0.04)',
                  border: `1px solid ${isDropdownOpen ? 'rgba(216,171,100,0.28)' : 'var(--border-glass)'}`,
                  color: isDropdownOpen ? 'var(--accent-color)' : 'var(--text-dim)',
                }}
              >
                <span>{specialty.icon}</span>
                {specialty.label}
                <span
                  className="text-[7px] px-1 py-0.5 rounded"
                  style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--text-dim)', fontFamily: 'var(--font-mono)' }}
                >
                  {activeModelName}
                </span>
                <span style={{ fontSize: 7, opacity: 0.5 }}>▾</span>
              </button>

              <AnimatePresence>
                {isDropdownOpen && (
                  <motion.div
                    className="absolute top-full left-0 mt-2 z-50 rounded-2xl overflow-hidden"
                    initial={{ opacity: 0, y: -5 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -5 }}
                    transition={{ duration: 0.15 }}
                    style={{
                      minWidth: 260,
                      background: 'var(--bg-elevated)',
                      border: `1px solid var(--border-glass-hover)`,
                      boxShadow: '0 12px 40px rgba(0,0,0,0.50)',
                    }}
                  >
                    <div className="px-3 py-1.5 text-[8px] font-semibold tracking-[0.12em]" style={{ color: 'var(--text-dim)', borderBottom: `1px solid var(--border-glass)` }}>
                      PROVIDER
                    </div>
                    {getAvailableTools().length === 0 && (
                      <div className="p-3 text-[10px] text-center" style={{ color: 'var(--text-dim)' }}>NO TOOLS CONNECTED</div>
                    )}
                    <div className="flex flex-col">
                      {getAvailableTools().map(tool => {
                        const isSelected = activeTool?.id === tool.id;
                        return (
                          <button
                            key={tool.id}
                            className="flex items-center justify-between w-full px-3 py-2.5 text-left text-[11px] font-medium transition-colors hover:bg-white/[0.04]"
                            style={{
                              color: isSelected ? 'var(--accent-color)' : 'var(--text-main)',
                              background: isSelected ? 'rgba(216,171,100,0.07)' : 'transparent',
                            }}
                            onClick={() => updateConfig(specialty.id, tool.id)}
                          >
                            {tool.name}
                            {isSelected && (
                              <svg width="10" height="8" viewBox="0 0 10 8" fill="none">
                                <path d="M1 4L3.8 7L9 1" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {activeTool && (
                      <div style={{ padding: '0.5rem', background: 'rgba(0,0,0,0.2)', borderTop: `1px solid var(--border-glass)` }}>
                        <ModelSelector
                          tool={activeTool}
                          config={config}
                          updateConfig={updateConfig}
                          presets={HARDCODED_MODEL_PRESETS[activeTool.id] || []}
                        />
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      {activeDropdown && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setActiveDropdown(null)}
        />
      )}
    </div>
  );
}
