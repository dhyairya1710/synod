import React, { useEffect, useState } from 'react';
import './BootSequence.css';

const FINAL_WORD = "SYNOD";
const GLITCH_CHARS = "█▓▒░ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";

interface BootSequenceProps {
  onComplete: () => void;
}

export function BootSequence({ onComplete }: BootSequenceProps) {
  const [synodText, setSynodText] = useState("");
  const [phase, setPhase] = useState(0); // 0 = glitching SYNOD, 1 = completed SYNOD, 2 = fading out

  useEffect(() => {
    const frameCount = FINAL_WORD.length * 3 + 25; // fixed total frames (~1.75s at 50ms)
    let frame = 0;

    const interval = setInterval(() => {
      frame++;
      const resolved = Math.min(frame - 5, FINAL_WORD.length); // first 5 frames pure glitch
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
          setTimeout(onComplete, 800); // fade out duration
        }, 1000); // wait before fade out
      }
    }, 50);

    return () => clearInterval(interval);
  }, [onComplete]);

  return (
    <div className={`boot-container ${phase === 2 ? 'fade-out' : ''}`}>
      <div className="boot-glitch-wrapper">
        <h1 className="boot-logo">{synodText}</h1>
        {phase === 1 && <div className="boot-subtitle">SYSTEM INITIALIZED</div>}
      </div>
    </div>
  );
}
