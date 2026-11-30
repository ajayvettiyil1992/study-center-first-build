import { rulerStep } from "./geometry";

export const RULER = 20;

/** Top and left rulers in centimetres/metres, synchronised with the canvas zoom and pan. */
export function Rulers({ zoom, pan, width, height }: { zoom: number; pan: { x: number; y: number }; width: number; height: number }) {
  const step = rulerStep(zoom);
  const minor = step / 5;
  const label = (cm: number) => (step >= 100 ? `${cm / 100}m` : `${cm}`);

  const ticks = (length: number, offset: number) => {
    const out: { pos: number; major: boolean; value: number }[] = [];
    const start = Math.floor(-offset / zoom / minor) * minor;
    const end = (length - offset) / zoom;
    for (let v = start; v <= end; v += minor) {
      const value = Math.round(v * 100) / 100;
      out.push({ pos: offset + value * zoom, major: Math.abs(value % step) < 1e-6, value });
    }
    return out;
  };

  return (
    <>
      <div className="absolute left-0 top-0 z-10 border-b border-r bg-slate-50" style={{ width: RULER, height: RULER }} />
      <svg className="absolute top-0 z-10 bg-slate-50 text-slate-500" style={{ left: RULER, width, height: RULER }} aria-hidden>
        <line x1={0} x2={width} y1={RULER - 0.5} y2={RULER - 0.5} stroke="#cbd5e1" />
        {ticks(width, pan.x).map((t) => (
          <g key={t.value}>
            <line x1={t.pos} x2={t.pos} y1={t.major ? 6 : 14} y2={RULER} stroke="#94a3b8" />
            {t.major ? <text x={t.pos + 3} y={10} fontSize={9} fill="currentColor">{label(t.value)}</text> : null}
          </g>
        ))}
      </svg>
      <svg className="absolute left-0 z-10 bg-slate-50 text-slate-500" style={{ top: RULER, width: RULER, height }} aria-hidden>
        <line x1={RULER - 0.5} x2={RULER - 0.5} y1={0} y2={height} stroke="#cbd5e1" />
        {ticks(height, pan.y).map((t) => (
          <g key={t.value}>
            <line y1={t.pos} y2={t.pos} x1={t.major ? 6 : 14} x2={RULER} stroke="#94a3b8" />
            {t.major ? (
              <text x={10} y={t.pos + 3} fontSize={9} fill="currentColor" transform={`rotate(-90 10 ${t.pos + 3})`} textAnchor="end">
                {label(t.value)}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
    </>
  );
}
