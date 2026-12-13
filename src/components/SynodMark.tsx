// Opposite rotations share a start time. The undirected ellipses still land
// on the exact same ten axes as the static rail mark.
const ringDelays = [0, 50, 95, 135, 170, 200];
export function SynodMark() {
  return (
    <svg
      className="synod-mark"
      viewBox="-32 -32 64 64"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
    >
      {Array.from({ length: 10 }, (_, i) => {
        const axis = i > 5 ? i - 10 : i;
        return (
          <ellipse
            key={i}
            rx="13"
            ry="28"
            transform={'rotate(' + axis * 18 + ')'}
            style={{ animationDelay: ringDelays[Math.abs(axis)] + 'ms' }}
          />
        );
      })}
    </svg>
  );
}
