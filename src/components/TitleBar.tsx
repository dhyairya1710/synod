import React from 'react';
import { Minus, Square, X, Copy } from 'lucide-react';
import './TitleBar.css';

export function TitleBar() {
  const [isMaximized, setIsMaximized] = React.useState(false);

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
    <div className="title-bar">
      <div className="title-bar-drag-region">
        <span className="title-bar-title">SYNOD</span>
      </div>
      <div className="title-bar-controls" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <button 
          className="title-bar-btn" 
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          onClick={handleMinimize} 
          title="Minimize"
        >
          <Minus size={14} />
        </button>
        <button 
          className="title-bar-btn" 
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          onClick={handleMaximize} 
          title="Maximize"
        >
          {isMaximized ? <Copy size={12} /> : <Square size={12} />}
        </button>
        <button 
          className="title-bar-btn close-btn" 
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          onClick={handleClose} 
          title="Close"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );
}
