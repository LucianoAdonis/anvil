// Small inline-SVG charts: no chart library, colours from the theme's CSS variables.
import { niceMax, scale, type Point } from "./logic";
import { t } from "../../lib/i18n";

export interface Series {
  name: string;
  points: Point[];
  /** A CSS colour; defaults cycle through the theme's series colours (never the timing colours). */
  color?: string;
}

const PALETTE = ["var(--series-1)", "var(--series-2)", "var(--series-3)", "var(--series-4)"];
const W = 420;
const H = 200;
const PAD_L = 44;
const PAD_B = 28;
const PAD_T = 10;
const PAD_R = 12;

function fmt(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** A line chart with points; x values are shown as categories when `categorical`. */
export function LineChart({ series, xLabel, yLabel, title, categorical = false }: { series: Series[]; xLabel: string; yLabel: string; title: string; categorical?: boolean }) {
  const all = series.flatMap((s) => s.points);
  if (all.length === 0) return null;
  const xsSorted = [...new Set(all.map((p) => p.x))].sort((a, b) => a - b);
  const yMax = niceMax(Math.max(...all.map((p) => p.y)));
  const innerW = W - PAD_L - PAD_R;
  const innerH = H - PAD_T - PAD_B;
  const xPos = (x: number) =>
    categorical
      ? PAD_L + (xsSorted.length === 1 ? innerW / 2 : (xsSorted.indexOf(x) / (xsSorted.length - 1)) * innerW)
      : PAD_L + scale([{ x, y: 0 }], innerW, innerH, Math.max(...xsSorted), yMax)[0].x;
  const yPos = (y: number) => PAD_T + scale([{ x: 0, y }], innerW, innerH, 1, yMax)[0].y;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((item) => item * yMax);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} width="100%" style={{ maxWidth: W }}>
        <title>{title}</title>
        {ticks.map((item) => (
          <g key={item}>
            <line x1={PAD_L} x2={W - PAD_R} y1={yPos(item)} y2={yPos(item)} stroke="var(--line)" strokeWidth={1} />
            <text x={PAD_L - 6} y={yPos(item) + 4} textAnchor="end" fontSize={10} fill="var(--text-2)">{fmt(item)}</text>
          </g>
        ))}
        {xsSorted.map((x) => (
          <text key={x} x={xPos(x)} y={H - PAD_B + 16} textAnchor="middle" fontSize={10} fill="var(--text-2)">{fmt(x)}</text>
        ))}
        <text x={PAD_L + innerW / 2} y={H - 2} textAnchor="middle" fontSize={10} fill="var(--text-2)">{xLabel}</text>
        <text x={10} y={PAD_T + innerH / 2} textAnchor="middle" fontSize={10} fill="var(--text-2)" transform={`rotate(-90 10 ${PAD_T + innerH / 2})`}>{yLabel}</text>
        {series.map((s, i) => {
          const color = s.color ?? PALETTE[i % PALETTE.length];
          const pts = [...s.points].sort((a, b) => a.x - b.x);
          const d = pts.map((p, j) => `${j ? "L" : "M"}${xPos(p.x).toFixed(1)},${yPos(p.y).toFixed(1)}`).join(" ");
          return (
            <g key={s.name} data-series={s.name}>
              <path d={d} fill="none" stroke={color} strokeWidth={2} />
              {pts.map((p) => (
                <circle key={p.x} cx={xPos(p.x)} cy={yPos(p.y)} r={3.5} fill={color}>
                  <title>{t("{name}: {y} at {x}", { name: s.name, y: fmt(p.y), x: fmt(p.x) })}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      {series.length > 1 && (
        <figcaption className="row muted">
          {series.map((s, i) => (
            <span key={s.name}>
              <svg width={10} height={10} aria-hidden="true"><rect width={10} height={10} fill={s.color ?? PALETTE[i % PALETTE.length]} /></svg> {s.name}
            </span>
          ))}
        </figcaption>
      )}
    </figure>
  );
}

/** Horizontal bars, one per row, scaled to the largest value. */
export function BarChart({ rows, unit, title }: { rows: { label: string; value: number; tone?: "ok" | "warn" | "bad" }[]; unit: string; title: string }) {
  const max = Math.max(0, ...rows.map((r) => r.value));
  if (rows.length === 0 || max <= 0) return null;
  return (
    <table className="bars" aria-label={title}>
      <tbody>
        {rows.map((r) => (
          <tr key={r.label}>
            <td className="mono">{r.label}</td>
            <td style={{ width: "60%" }}>
              <div className="bar">
                <span data-testid="chart-bar" className={r.tone} style={{ width: `${(r.value / max) * 100}%` }} />
              </div>
            </td>
            <td className="num mono">{fmt(Math.round(r.value * 10) / 10)} {unit}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A tiny line without axes, for live readings. */
export function Sparkline({ values, max, label }: { values: number[]; max: number; label: string }) {
  if (values.length === 0) return null;
  const w = 160;
  const h = 32;
  const n = Math.max(values.length - 1, 1);
  const d = values.map((v, i) => `${i ? "L" : "M"}${((i / n) * w).toFixed(1)},${(h - (Math.min(v, max) / (max || 1)) * h).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} role="img" aria-label={label}>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={1.5} />
    </svg>
  );
}
