import { createScope, createTimeline, stagger, svg, utils, type Scope } from "animejs";
import * as React from "react";

/**
 * The sign-in panel's illustration, played once on load with anime.js: the reading room draws itself, the
 * desks settle in, a pointer picks desk B3, its pass rises with the check-in code, and the pass is checked in.
 * The markup is the finished scene, so with reduced motion (or before the script runs) it is simply shown.
 */

const COLS = [52, 120, 236, 304];
const ROWS = [60, 128, 196];
const LETTERS = ["A", "B", "C"];
const BOOKED = new Set(["A2", "C1", "B4", "C3"]);
const PICK = "B3";
const DESK = { w: 44, h: 36 };

// A fixed 9 × 9 check-in code with three finder corners.
const QR: [number, number][] = (() => {
  let seed = 11;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const finder = (x: number, y: number) => [[0, 0], [6, 0], [0, 6]].some(([fx, fy]) => x >= fx && x < fx + 3 && y >= fy && y < fy + 3);
  const cells: [number, number][] = [];
  for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) if (finder(x, y) || rand() > 0.5) cells.push([x, y]);
  return cells;
})();

export function BookingStory({ className }: { className?: string }) {
  const root = React.useRef<SVGSVGElement>(null);
  const scope = React.useRef<Scope | null>(null);

  React.useLayoutEffect(() => {
    if (!root.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    scope.current = createScope({ root: root.current }).add(() => {
      const room = svg.createDrawable(".story-room");
      const partition = svg.createDrawable(".story-partition");
      const ring = svg.createDrawable(".story-ring");
      const tick = svg.createDrawable(".story-tick");

      // Start from the empty room, before the first paint.
      utils.set([room, partition, ring, tick], { draw: "0 0" });
      utils.set(".story-desk", { opacity: 0, scale: 0.9 });
      utils.set(".story-pick-fill", { opacity: 0 });
      utils.set(".story-pick-label", { opacity: 0 });
      utils.set(".story-pointer", { opacity: 0, x: 210, y: 180 });
      utils.set(".story-pass", { opacity: 0, y: 48 });
      utils.set(".story-qr", { opacity: 0 });
      utils.set(".story-checked", { opacity: 0 });

      createTimeline({ defaults: { ease: "outQuart", duration: 240 }, delay: 250 })
        .add(room, { draw: "0 1", duration: 800, ease: "inOutCubic" }, 0)
        .add(partition, { draw: "0 1", duration: 500, ease: "inOutCubic" }, 450)
        .add(".story-desk", { opacity: 1, scale: 1, delay: stagger(28) }, 350)
        .add(".story-pointer", { opacity: 1, duration: 160, ease: "linear" }, 1050)
        .add(".story-pointer", { x: 0, y: 0, duration: 650, ease: "inOutCubic" }, 1050)
        .add(".story-pointer", { scale: [1, 0.9, 1], duration: 240, ease: "inOutQuad" }, 1720)
        .add(".story-pick-fill", { opacity: 1, duration: 180 }, 1780)
        .add(".story-pick-label", { opacity: 1, duration: 180 }, 1780)
        .add(".story-pass", { opacity: 1, y: 0, duration: 700, ease: "outExpo" }, 2050)
        .add(".story-qr", { opacity: 1, duration: 120, delay: stagger(9, { grid: [9, 9], from: "center" }) }, 2350)
        .add(ring, { draw: "0 1", duration: 380, ease: "inOutCubic" }, 2950)
        .add(tick, { draw: "0 1", duration: 260, ease: "outQuart" }, 3250)
        .add(".story-checked", { opacity: 1, duration: 200 }, 3300);
    });
    return () => scope.current?.revert();
  }, []);

  const [px, py] = [COLS[2] + DESK.w / 2, ROWS[1] + DESK.h / 2];

  return (
    <svg ref={root} viewBox="0 0 560 430" className={className} aria-hidden="true">
      <defs>
        <pattern id="story-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="6" stroke="rgba(255,255,255,0.16)" strokeWidth="2.5" />
        </pattern>
        <filter id="story-shadow" x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="18" stdDeviation="18" floodColor="#000" floodOpacity="0.45" />
        </filter>
      </defs>

      {/* The reading room */}
      <rect className="story-room" x="24" y="24" width="360" height="260" rx="18" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="2" />
      <line className="story-partition" x1="204" y1="44" x2="204" y2="264" stroke="rgba(255,255,255,0.14)" strokeWidth="3" strokeLinecap="round" />

      {ROWS.map((y, r) => COLS.map((x, c) => {
        const id = `${LETTERS[r]}${c + 1}`;
        const booked = BOOKED.has(id);
        const pick = id === PICK;
        return (
          <g key={id} className="story-desk" style={{ transformBox: "fill-box", transformOrigin: "center" }}>
            <rect x={x} y={y} width={DESK.w} height={DESK.h} rx="8"
              fill={booked ? "url(#story-hatch)" : "rgba(255,255,255,0.03)"}
              stroke={booked ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.4)"} strokeWidth="1.5" />
            <text x={x + DESK.w / 2} y={y + DESK.h / 2} textAnchor="middle" dominantBaseline="central" fontSize="12"
              className="font-mono" fill={booked ? "rgba(255,255,255,0.28)" : "rgba(255,255,255,0.75)"}>{id}</text>
            {pick ? (
              <>
                <rect className="story-pick-fill fill-primary stroke-primary" x={x} y={y} width={DESK.w} height={DESK.h} rx="8" strokeWidth="1.5" />
                <text className="story-pick-label font-mono" x={x + DESK.w / 2} y={y + DESK.h / 2} textAnchor="middle" dominantBaseline="central" fontSize="12" fill="#fff">{id}</text>
              </>
            ) : null}
          </g>
        );
      }))}

      {/* The pointer that picks the desk (its tip rests on B3) */}
      <g transform={`translate(${px + 8} ${py + 4})`}>
        <g className="story-pointer" style={{ transformBox: "fill-box", transformOrigin: "0 0" }}>
          <path d="M0 0 L0 20 L5.5 15 L9.5 23.5 L13 22 L9 13.8 L15.5 13.8 Z" fill="#fff" stroke="hsl(var(--sidebar))" strokeWidth="1.5" strokeLinejoin="round" />
        </g>
      </g>

      {/* The pass */}
      <g transform="translate(300 206)">
        <g className="story-pass">
          <g filter="url(#story-shadow)">
            <rect width="236" height="200" rx="18" fill="hsl(var(--card))" />
          </g>
          <text x="20" y="30" fontSize="11" fill="hsl(var(--muted-foreground))">Spot</text>
          <text x="20" y="66" fontSize="38" fontWeight="500" letterSpacing="-1" fill="hsl(var(--foreground))">{PICK}</text>
          <text x="216" y="30" fontSize="11" textAnchor="end" fill="hsl(var(--muted-foreground))">Today</text>
          <text x="216" y="48" fontSize="12" textAnchor="end" className="font-mono" fill="hsl(var(--foreground))">14:00 – 18:00</text>
          <line x1="16" y1="96" x2="220" y2="96" stroke="rgba(0,0,0,0.14)" strokeWidth="2" strokeDasharray="2 5" strokeLinecap="round" />
          <circle cx="0" cy="96" r="9" fill="hsl(var(--sidebar))" />
          <circle cx="236" cy="96" r="9" fill="hsl(var(--sidebar))" />
          <g transform="translate(20 114)">
            <rect x="-6" y="-6" width="75" height="75" rx="8" fill="#fff" />
            {QR.map(([x, y]) => <rect key={`${x}-${y}`} className="story-qr" x={x * 7} y={y * 7} width="7" height="7" fill="hsl(var(--foreground))" />)}
          </g>
          <circle className="story-ring" cx="168" cy="140" r="22" fill="none" stroke="#16a34a" strokeWidth="2.5" />
          <path className="story-tick" d="M158 140.5 L165 147.5 L178.5 133.5" fill="none" stroke="#16a34a" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <text className="story-checked" x="168" y="182" fontSize="12" textAnchor="middle" fill="hsl(var(--foreground))">Checked in</text>
        </g>
      </g>
    </svg>
  );
}
