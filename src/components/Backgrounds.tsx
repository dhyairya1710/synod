export const NoiseLayer = () => (
  <div
    className="pointer-events-none fixed inset-0 z-0 opacity-10"
    style={{
      background: 'radial-gradient(circle, rgba(255,255,255,0.03) 0%, transparent 80%)',
    }}
  />
);

export const AuraBackground = () => (
  <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
    <div className="absolute rounded-full" style={{
      width: 700, height: 700, top: -250, left: -200,
      background: 'radial-gradient(circle, rgba(216,171,100,0.14) 0%, transparent 70%)',
    }} />
    <div className="absolute rounded-full" style={{
      width: 500, height: 500, top: 80, right: -120,
      background: 'radial-gradient(circle, rgba(140,122,190,0.10) 0%, transparent 70%)',
    }} />
    <div className="absolute rounded-full" style={{
      width: 400, height: 400, bottom: -100, left: '40%',
      background: 'radial-gradient(circle, rgba(122,158,120,0.09) 0%, transparent 70%)',
    }} />
    {/* Paper fiber lines */}
    <svg className="absolute inset-0 w-full h-full opacity-[0.05]" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="fibers" x="0" y="0" width="4" height="60" patternUnits="userSpaceOnUse">
          <line x1="2" y1="0" x2="2.5" y2="60" stroke="#E8E0D0" strokeWidth="0.5" strokeDasharray="3 9" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#fibers)" />
    </svg>
  </div>
);
