import * as React from "react";

/**
 * Line drawings for the home page's "How booking works" steps, in the floor plan's language: ink on paper,
 * the accent only on the thing that acts. Each acts out its step once, when the steps first come into view
 * (motion-design: purpose "understanding", low frequency). Without motion they show their finished state.
 */

const ink = (a: number) => `hsl(var(--foreground) / ${a})`;
const ACCENT = "hsl(var(--primary))";
const PAPER = "hsl(var(--card))";
const WELL = "hsl(var(--muted))";

function Frame({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <svg viewBox="0 0 240 150" className="block h-auto w-full" role="img" aria-label={label}>
      {children}
    </svg>
  );
}

/** 1. Find a center: a street map, three centers, and a pin dropping on one */
export function FindArt() {
  return (
    <Frame label="A map with a pin dropped on a study center">
      <g stroke={ink(0.14)} strokeWidth="1">
        {[44, 104, 168, 214].map((x) => <line key={x} x1={x} y1="0" x2={x} y2="150" />)}
        {[34, 84, 122].map((y) => <line key={y} x1="0" y1={y} x2="240" y2={y} />)}
      </g>
      <path d="M0 146 L240 18" stroke={WELL} strokeWidth="9" />
      <path d="M0 146 L240 18" stroke={ink(0.14)} strokeWidth="1" strokeDasharray="4 5" />
      {[[58, 52], [182, 96], [64, 98]].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="16" height="12" rx="2" fill={PAPER} stroke={ink(0.5)} strokeWidth="1.2" />
      ))}
      <rect x="120" y="66" width="16" height="12" rx="2" fill={PAPER} stroke={ink(0.7)} strokeWidth="1.2" />
      <ellipse className="art-ring" cx="128" cy="80" rx="18" ry="6" fill="none" stroke={ACCENT} strokeWidth="1.5" opacity="0.35" />
      <g className="art-pin">
        <path d="M128 28c-9.4 0-17 7.4-17 16.6 0 12.6 17 31.4 17 31.4s17-18.8 17-31.4C145 35.4 137.4 28 128 28z" fill={ACCENT} />
        <circle cx="128" cy="44.5" r="5.5" fill="#fff" />
      </g>
    </Frame>
  );
}

/** 2. Pick a time and a desk: a time strip with the booked hours, and the desk they belong to */
export function PickArt() {
  const desks = [0, 1, 2, 3, 4, 5, 6, 7];
  const taken = new Set([1, 4, 6]);
  return (
    <Frame label="A time strip with two hours booked, and the desk chosen for them">
      <defs>
        <pattern id="art-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="5" stroke={ink(0.28)} strokeWidth="1.3" />
        </pattern>
      </defs>
      {[9, 10, 11, 12, 13].map((h, i) => (
        <text key={h} x={28 + i * 46} y="20" textAnchor="middle" className="font-mono" fontSize="9" fill={ink(0.5)}>{h}</text>
      ))}
      <rect x="20" y="28" width="200" height="14" rx="7" fill={WELL} stroke={ink(0.2)} strokeWidth="1" />
      <rect className="art-range" x="28" y="28" width="92" height="14" rx="7" fill={ACCENT} />
      {desks.map((i) => {
        const x = 26 + (i % 4) * 50;
        const y = 64 + Math.floor(i / 4) * 42;
        const on = i === 2;
        return (
          <g key={i}>
            <rect x={x + 9} y={y + 23} width="18" height="9" rx="3" fill={WELL} stroke={ink(0.3)} strokeWidth="1" />
            <rect
              className={on ? "art-desk" : undefined}
              x={x} y={y} width="36" height="20" rx="3"
              fill={on ? ACCENT : taken.has(i) ? "url(#art-hatch)" : PAPER}
              stroke={on ? ACCENT : ink(taken.has(i) ? 0.3 : 0.55)} strokeWidth="1.3"
            />
          </g>
        );
      })}
    </Frame>
  );
}

/** 3. Pay online or at the desk: an invoice, stamped paid */
export function PayArt() {
  return (
    <Frame label="An invoice with a paid stamp">
      <g className="art-invoice">
        <rect x="76" y="14" width="96" height="124" rx="6" fill={PAPER} stroke={ink(0.55)} strokeWidth="1.3" />
        <rect x="90" y="30" width="40" height="6" rx="2" fill={ink(0.7)} />
        {[[50, 68], [62, 56], [74, 64]].map(([y, w]) => <rect key={y} x="90" y={y} width={w} height="3" rx="1.5" fill={ink(0.18)} />)}
        <line x1="90" y1="92" x2="158" y2="92" stroke={ink(0.2)} strokeDasharray="3 3" />
        <rect x="90" y="104" width="28" height="5" rx="2" fill={ink(0.45)} />
        <rect x="90" y="116" width="42" height="7" rx="2" fill={ink(0.75)} />
      </g>
      <g className="art-stamp">
        <circle cx="160" cy="118" r="17" fill={ACCENT} />
        <path d="M152 118.5l5.5 5.5 10.5-11" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </Frame>
  );
}

/** 4. Show your pass: a phone with the QR pass, scanned once, then the check */
export function PassArt() {
  // A fixed QR-like pattern on a 9 × 9 grid (finder squares drawn separately)
  const modules = [
    [4, 0], [4, 1], [5, 2], [4, 3], [3, 4], [5, 4], [7, 4], [8, 4], [0, 4], [1, 5], [4, 5], [6, 5], [4, 6], [8, 6],
    [5, 7], [7, 7], [4, 8], [6, 8], [8, 8], [2, 4], [6, 3],
  ];
  const cell = 5;
  const ox = 97.5;
  const oy = 34;
  const finder = (cx: number, cy: number) => (
    <g key={`${cx}-${cy}`}>
      <rect x={ox + cx * cell} y={oy + cy * cell} width="15" height="15" rx="2" fill="none" stroke={ink(0.85)} strokeWidth="2.2" />
      <rect x={ox + cx * cell + 5} y={oy + cy * cell + 5} width="5" height="5" fill={ink(0.85)} />
    </g>
  );
  return (
    <Frame label="A phone showing a QR pass that has been scanned and checked in">
      <rect x="82" y="10" width="76" height="130" rx="13" fill={PAPER} stroke={ink(0.6)} strokeWidth="1.5" />
      <rect x="110" y="16" width="20" height="4" rx="2" fill={ink(0.25)} />
      {finder(0, 0)}{finder(6, 0)}{finder(0, 6)}
      {modules.map(([x, y]) => <rect key={`${x}-${y}`} x={ox + x * cell} y={oy + y * cell} width={cell} height={cell} fill={ink(0.85)} />)}
      <g stroke={ACCENT} strokeWidth="2.5" fill="none" strokeLinecap="round">
        <path d="M92 37v-6h6M148 37v-6h-6M92 79v6h6M148 79v6h-6" />
      </g>
      <rect className="art-scan" x="94" y="34" width="52" height="2.5" rx="1.25" fill={ACCENT} opacity="0" />
      <g className="art-check">
        <circle cx="120" cy="110" r="11" fill={ACCENT} />
        <path d="M114.5 110.5l3.8 3.8 7.2-7.6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </Frame>
  );
}

export const STEP_ART = [FindArt, PickArt, PayArt, PassArt];

/**
 * Arms the drawings inside `ref` to play once when at least a third of the list is in view. With reduced motion,
 * or before the script runs, nothing is armed and the drawings show their finished state.
 */
export function usePlayOnce<T extends HTMLElement>() {
  const ref = React.useRef<T>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
    el.dataset.armed = "";
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        el.dataset.play = "";
        io.disconnect();
      }
    }, { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return ref;
}
