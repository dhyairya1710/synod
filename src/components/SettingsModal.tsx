import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { Tool } from '../types';
import { WorkerPool } from './WorkerPool';
import './SettingsModal.css';

export function applyTheme(_themeName: string) {
  // Hardcoded to dark papery per instructions (theme list is just UI placeholder)
}

interface SettingsModalProps {
  config: Record<string, string>;
  updateConfig: (keyOrUpdates: string | Record<string, string>, value?: string) => void;
  onClose: () => void;
  tools: Tool[];
  setTools: React.Dispatch<React.SetStateAction<Tool[]>>;
  checkTools: (tools: Tool[]) => Promise<void>;
}

type SettingsTab = 'ACCOUNT' | 'PROVIDERS' | 'THEME';

const THEME_LIST = [
  { name: 'Dark Papery',   active: true },
  { name: 'Midnight Ink',  active: false },
  { name: 'Aged Parchment',active: false },
  { name: 'Slate Canvas',  active: false },
  { name: 'Violet Dusk',   active: false },
  { name: 'Sage Forest',   active: false },
];

export function SettingsModal({ config, updateConfig, onClose, tools, setTools, checkTools }: SettingsModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const [tab, setTab] = useState<SettingsTab>('ACCOUNT');
  const [zoom, setZoom] = useState(100);
  const [name, setName] = useState(config['display_name'] || 'Iona Castellan');

  const handleSave = () => {
    updateConfig({ display_name: name });
    onClose();
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="synod-settings-title"
      onCancel={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(9,10,13,0.75)', backdropFilter: 'blur(10px)', width: '100vw', height: '100dvh', maxWidth: 'none', maxHeight: 'none', margin: 0, padding: 16, border: 0 }}
      onClick={e => { if (e.target === e.currentTarget) onClose() }}
    >
      <motion.div
        className="relative flex flex-col overflow-hidden"
        initial={{ opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ duration: 0.15 }}
        style={{
          width: 540,
          maxHeight: '82vh',
          background: 'var(--bg-elevated)',
          borderRadius: 26,
          border: `1px solid var(--border-glass-hover)`,
          boxShadow: '0 32px 80px rgba(0,0,0,0.55)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-5 shrink-0"
          style={{ borderBottom: `1px solid var(--border-glass)` }}
        >
          <div className="flex items-center gap-3">
            <h2 id="synod-settings-title" style={{ fontFamily: 'var(--font-serif)', fontSize: 22, color: 'var(--text-main)', letterSpacing: '-0.01em' }}>
              Settings
            </h2>
          </div>
          <button onClick={onClose} aria-label="Close settings" className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/[0.06] text-base" style={{ color: 'var(--text-dim)' }}>×</button>
        </div>

        {/* Tabs */}
        <div className="flex gap-0.5 px-6 pt-4 shrink-0">
          {(['ACCOUNT', 'PROVIDERS', 'THEME'] as SettingsTab[]).map(t => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className="px-4 py-2 rounded-xl text-[9px] font-semibold tracking-[0.09em] transition-all"
              style={{
                background: tab === t ? 'rgba(216,171,100,0.10)' : 'transparent',
                color: tab === t ? 'var(--accent-color)' : 'var(--text-dim)',
                border: `1px solid ${tab === t ? 'rgba(216,171,100,0.20)' : 'transparent'}`,
              }}
            >
              {t}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4">
          {tab === 'ACCOUNT' && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-[8px] font-semibold tracking-[0.12em]" style={{ color: 'var(--text-dim)' }}>DISPLAY NAME</label>
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  className="px-3.5 py-2.5 rounded-xl text-[12px] outline-none"
                  style={{
                    background: 'rgba(255,255,255,0.04)',
                    border: `1px solid var(--border-glass-hover)`,
                    color: 'var(--text-main)',
                    fontFamily: 'var(--font-sans)',
                  }}
                />
              </div>
              <div className="grid grid-cols-3 gap-2.5 mt-1">
                {[
                  { label: 'TASKS',        value: '1,284' },
                  { label: 'AGENTS USED',  value: '3' },
                  { label: 'COMMANDS RUN', value: '347' },
                ].map(m => (
                  <div
                    key={m.label}
                    className="flex flex-col items-center gap-1 py-4 rounded-2xl"
                    style={{ background: 'rgba(255,255,255,0.03)', border: `1px solid var(--border-glass)` }}
                  >
                    <span style={{ fontFamily: 'var(--font-serif)', fontSize: 24, color: 'var(--accent-color)' }}>{m.value}</span>
                    <span className="text-[8px] font-semibold tracking-[0.10em]" style={{ color: 'var(--text-dim)' }}>{m.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'PROVIDERS' && (
            <div className="flex flex-col gap-2">
              <WorkerPool
                tools={tools}
                setTools={setTools}
                checkTools={checkTools}
                config={config}
                updateConfig={updateConfig}
              />
            </div>
          )}

          {tab === 'THEME' && (
            <div className="flex flex-col gap-5">
              <div>
                <div className="text-[8px] font-semibold tracking-[0.12em] mb-3" style={{ color: 'var(--text-dim)' }}>THEME</div>
                <div className="grid grid-cols-2 gap-2">
                  {THEME_LIST.map(t => (
                    <button
                      key={t.name}
                      className="px-3 py-3 rounded-2xl text-left text-[11px] font-medium transition-all hover:scale-[1.02] active:scale-95"
                      style={{
                        background: t.active ? 'rgba(216,171,100,0.08)' : 'rgba(255,255,255,0.03)',
                        border: `1px solid ${t.active ? 'rgba(216,171,100,0.22)' : 'var(--border-glass)'}`,
                        color: t.active ? 'var(--accent-color)' : 'var(--text-dim)',
                      }}
                    >
                      {t.name}
                      {t.active && <span className="ml-2 text-[7px] tracking-[0.09em]" style={{ color: 'var(--accent-color)', opacity: 0.7 }}>ACTIVE</span>}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between mb-3">
                  <div className="text-[8px] font-semibold tracking-[0.12em]" style={{ color: 'var(--text-dim)' }}>UI ZOOM LEVEL</div>
                  <span className="text-[11px] font-semibold" style={{ color: 'var(--text-main)' }}>{zoom}%</span>
                </div>
                <input
                  type="range" min={80} max={140} value={zoom}
                  onChange={e => setZoom(+e.target.value)}
                  className="w-full h-1.5 rounded-full appearance-none outline-none cursor-pointer"
                  style={{
                    background: `linear-gradient(to right, var(--accent-color) 0%, var(--accent-color) ${((zoom - 80) / 60) * 100}%, rgba(255,255,255,0.08) ${((zoom - 80) / 60) * 100}%, rgba(255,255,255,0.08) 100%)`,
                  }}
                />
                <div className="flex justify-between mt-1.5">
                  {['80%','100%','120%','140%'].map(v => (
                    <span key={v} className="text-[8px]" style={{ color: 'var(--text-dim)' }}>{v}</span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 shrink-0" style={{ borderTop: `1px solid var(--border-glass)` }}>
          <button
            onClick={handleSave}
            className="w-full py-3 rounded-2xl text-[10px] font-semibold tracking-[0.09em] transition-all hover:scale-[1.01] active:scale-[0.99]"
            style={{
              background: 'var(--accent-color)',
              color: 'var(--bg-deep)',
            }}
          >
            SAVE CHANGES
          </button>
        </div>
      </motion.div>
    </dialog>
  )
}
