import { memo, useLayoutEffect, useRef } from 'react';

// A still, seeded field. Redraw only when the welcome surface changes size.
export const WelcomeScene = memo(function WelcomeScene() {
  const surface = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = surface.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    function paint(el: HTMLCanvasElement, c: CanvasRenderingContext2D) {
      const w = el.clientWidth,
        h = el.clientHeight;
      if (!w || !h) return;
      const density = Math.min(devicePixelRatio || 1, 2, Math.sqrt(8000000 / (w * h)));
      el.width = Math.round(w * density);
      el.height = Math.round(h * density);
      c.scale(density, density);
      let seed = 221;
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      c.fillStyle = '#FFFFFF';
      for (let i = 0; i < (w * h) / 3900; i++) {
        const x = rand(),
          y = rand(),
          r = rand();
        if (Math.abs(x - 0.5) < 0.24 && y < 0.68 && y > 0.14) continue;
        c.globalAlpha = 0.1 + r ** 4 * 0.65;
        c.beginPath();
        c.arc(x * w, y * h, 0.38 + 0.6 * r, 0, Math.PI * 2);
        c.fill();
      }
      // Draw successive contours in depth order. Black fills occlude the
      // lines beyond each crest so the two sides read as one landscape.
      const pi = Math.PI;
      const rows = Math.max(42, Math.min(88, Math.round(h / 10)));
      const height = Math.min(h * 0.48, w * 0.44);
      c.lineWidth = 0.85;
      for (let row = 0; row <= rows; row++) {
        const z = row / rows;
        c.beginPath();
        for (let x = -4; x < w + 5; x += 3) {
          const u = x / w;
          const a = 0.5 + 0.5 * Math.cos(u * 2 * pi + z * 1.9 - 0.45);
          const b = 0.5 + 0.5 * Math.sin(12 * u - 5 * z + 0.6 * Math.sin(14 * u + z * 7));
          const fold = Math.sin(u * 8 + z * 9) * 0.11 + Math.cos(u * 18 - z * 5) * 0.048;
          const crest = 0.23 + a * 0.55 + b * 0.23 + fold;
          const y = h - height * (crest * (1 - z * 0.53) - z * 0.47);
          c.lineTo(x, y);
        }
        c.lineTo(w + 5, h + 2);
        c.lineTo(-4, h + 2);
        c.closePath();
        c.globalAlpha = 1;
        c.fillStyle = '#000000';
        c.fill();
        c.globalAlpha = (0.18 + 0.34 * (1 - z) + 0.12 * Math.sin(z * 17)) * (1 - z * 0.45);
        c.strokeStyle = '#FFFFFF';
        c.stroke();
      }
      c.globalAlpha = 1;
    }
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => paint(canvas, ctx));
    });
    observer.observe(canvas);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);
  return <canvas className="welcome-scene" ref={surface} aria-hidden="true" />;
});
