import React from 'react';
import './TitleBar.css';

export const PillBtn = ({ label, onClick, active = false }: { label: string; onClick?: () => void; active?: boolean }) => (
  <button
    onClick={onClick}
    className="flex items-center px-3 py-1 rounded-full text-[9px] font-semibold tracking-[0.11em] transition-all hover:scale-105 active:scale-95"
    style={{
      background: active ? 'rgba(216,171,100,0.12)' : 'rgba(255,255,255,0.05)',
      border: `1px solid ${active ? 'rgba(216,171,100,0.25)' : 'var(--border-glass)'}`,
      color: active ? 'var(--accent-color)' : 'var(--text-dim)',
    }}
  >
    {label}
  </button>
)

export function TitleBar({
  termOpen,
  sidebarOpen,
  workspaceMode,
  onWorkspaceModeChange,
  onTerm,
  onSettings,
  onSidebarToggle,
}: {
  termOpen?: boolean
  sidebarOpen?: boolean
  workspaceMode?: 'orchestrator' | 'chat'
  onWorkspaceModeChange?: (mode: 'orchestrator' | 'chat') => void
  onTerm?: () => void
  onSettings?: () => void
  onSidebarToggle?: () => void
}) {
  const [isMaximized, setIsMaximized] = React.useState(false);
  const isWin = window.electronAPI?.platform === 'win32' || navigator.userAgent.includes('Windows');

  React.useEffect(() => {
    if (window.electronAPI?.onWindowMaximizeChange) {
      window.electronAPI.onWindowMaximizeChange((maximized) => {
        setIsMaximized(maximized);
      });
      return () => window.electronAPI.offWindowMaximizeChange();
    }
  }, []);

  const handleMinimize = () => {
    if (window.electronAPI) {
      window.electronAPI.windowMinimize().catch(() => {});
    }
  };

  const handleMaximize = () => {
    if (window.electronAPI) {
      window.electronAPI.windowMaximize().catch(() => {});
    }
  };

  const handleClose = () => {
    if (window.electronAPI) {
      window.electronAPI.windowClose().catch(() => {});
    }
  };

  return (
    <div
      className={`flex items-center justify-between shrink-0 relative ${isWin ? 'pl-4 pr-0' : 'px-4'}`}
      style={{
        height: 44,
        borderBottom: `1px solid var(--border-glass)`,
        background: 'rgba(16,12,8,0.70)',
        backdropFilter: 'blur(12px)',
        WebkitAppRegion: 'no-drag'
      } as React.CSSProperties}
    >
      {!isWin && (
        <div className="flex items-center gap-1.5 pl-1 pr-3" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <button onClick={handleClose} className="w-3 h-3 rounded-full hover:scale-110 active:scale-95 transition-all" style={{ background: '#FF5F57', opacity: 0.85 }} />
          <button onClick={handleMinimize} className="w-3 h-3 rounded-full hover:scale-110 active:scale-95 transition-all" style={{ background: '#FEBC2E', opacity: 0.85 }} />
          <button onClick={handleMaximize} className="w-3 h-3 rounded-full hover:scale-110 active:scale-95 transition-all" style={{ background: '#28C840', opacity: 0.85 }} />
        </div>
      )}

      <div className="flex-1 h-full flex items-center justify-start pl-2" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
        <span className="text-[12px] font-semibold tracking-[0.18em]" style={{ fontFamily: 'var(--font-display)', color: 'var(--accent-color)', letterSpacing: '4px' }}>
          SYNOD
        </span>
      </div>

      <div className="flex items-center gap-3" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <div className="flex gap-1.5">
          {onWorkspaceModeChange && (
            <>
              <PillBtn
                label="ORCHESTRATOR"
                onClick={() => onWorkspaceModeChange('orchestrator')}
                active={workspaceMode === 'orchestrator'}
              />
              <PillBtn
                label="CHAT"
                onClick={() => onWorkspaceModeChange('chat')}
                active={workspaceMode === 'chat'}
              />
            </>
          )}
          {onSidebarToggle && <PillBtn label="SIDEBAR" onClick={onSidebarToggle} active={sidebarOpen} />}
          {onTerm && <PillBtn label="TERM" onClick={onTerm} active={termOpen} />}
          {onSettings && <PillBtn label="SETTINGS" onClick={onSettings} />}
        </div>

        {isWin && (
          <div className="flex ml-2" style={{ height: '44px', WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <button onClick={handleMinimize} className="flex items-center justify-center w-[46px] h-full hover:bg-[rgba(255,255,255,0.08)] transition-colors">
              <svg width="10" height="1" viewBox="0 0 10 1" fill="none"><rect width="10" height="1" fill="var(--text-main)"/></svg>
            </button>
            <button onClick={handleMaximize} className="flex items-center justify-center w-[46px] h-full hover:bg-[rgba(255,255,255,0.08)] transition-colors">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                {isMaximized ? (
                  <path d="M2.5 2.5v-1h6v6h-1m-5-5v6h6v-6h-6z" stroke="var(--text-main)" strokeWidth="1"/>
                ) : (
                  <rect x="0.5" y="0.5" width="9" height="9" stroke="var(--text-main)" strokeWidth="1"/>
                )}
              </svg>
            </button>
            <button onClick={handleClose} className="group flex items-center justify-center w-[46px] h-full hover:bg-[#E81123] transition-colors">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="group-hover:fill-white"><path d="M1 1l8 8m0-8L1 9" stroke="currentColor" strokeWidth="1"/></svg>
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

