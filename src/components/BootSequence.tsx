import { useEffect, useState } from 'react';
import './BootSequence.css';

const FINAL_WORD = "SYNOD";
const GLITCH_CHARS = "█▓▒░ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";

interface BootSequenceProps {
  onComplete: () => void;
}

export function BootSequence({ onComplete }: BootSequenceProps) {
  const [synodText, setSynodText] = useState("");
  const [phase, setPhase] = useState(0);

  useEffect(() => {
    if (localStorage.getItem('synod_skip_boot') === 'true') {
      onComplete();
      return;
    }

    const handleSkip = (e?: KeyboardEvent | MouseEvent) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      localStorage.setItem('synod_skip_boot', 'true');
      onComplete();
    };

    window.addEventListener('keydown', handleSkip);
    window.addEventListener('mousedown', handleSkip);

    const frameCount = Math.floor(FINAL_WORD.length * 2.5) + 15;
    let frame = 0;

    const interval = setInterval(() => {
      frame++;
      const resolved = Math.min(frame - 5, FINAL_WORD.length);
      let currentText = "";
      for (let i = 0; i < FINAL_WORD.length; i++) {
        if (i < resolved) {
          currentText += FINAL_WORD[i];
        } else {
          currentText += GLITCH_CHARS[Math.floor(Math.random() * GLITCH_CHARS.length)];
        }
      }

      setSynodText(currentText);

      if (frame >= frameCount) {
        clearInterval(interval);
        setSynodText(FINAL_WORD);
        setPhase(1);

        setTimeout(() => {
          setPhase(2);
          setTimeout(onComplete, 800);
        }, 1000);
      }
    }, 50);

    return () => {
      clearInterval(interval);
      window.removeEventListener('keydown', handleSkip);
      window.removeEventListener('mousedown', handleSkip);
    };
  }, [onComplete]);

  return (
    <div className={`boot-container ${phase === 2 ? 'fade-out' : ''}`}>
      <div className="boot-glitch-wrapper">
        <h1 className="boot-logo">{synodText}</h1>
        {phase === 1 && <div className="boot-subtitle">SYSTEM INITIALIZED</div>}
      </div>
      <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.15em] opacity-40 uppercase font-mono">
        Press ESC or click anywhere to skip
      </div>
    </div>
  );
}
