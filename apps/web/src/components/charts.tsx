import { useState, type ReactNode } from 'react';

/**
 * Small SVG charts (no chart library). Rules from the dataviz method: fixed categorical
 * order (colour follows the entity), thin marks with rounded data-ends, 2px surface gaps,
 * a legend for 2+ series plus direct labels, hover tooltips, and a table view
 * (light-mode slots 2–5 sit under 3:1 contrast, so labels/table are required).
 */

export const SERIES = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
/** Stable colour per key: pass the full ordered key list so filters never repaint survivors. */
export function colorFor(key: string, order: string[]) {
  const i = order.indexOf(key);
  return i >= 0 && i < SERIES.length ? SERIES[i]! : 'var(--muted)';
}

export interface Point {
  key: string;
  label: string;
  value: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2025-09" → "Sep 2025"; other labels unchanged. */
export const monthLabel = (l: string) =>
  /^\d{4}-\d{2}$/.test(l) ? `${MONTHS[Number(l.slice(5)) - 1]} ${l.slice(0, 4)}` : l;

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

function Tooltip({ tip }: { tip: { x: number; y: number; content: ReactNode } | null }) {
  if (!tip) return null;
  return (
    <div
      className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs whitespace-nowrap shadow-lg"
      style={{ left: tip.x, top: tip.y - 8 }}
    >
      {tip.content}
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

export function Empty({ text = 'No data for these filters.' }: { text?: string }) {
  return <div className="flex h-32 items-center justify-center text-sm text-muted">{text}</div>;
}

// ───────────── donut ─────────────

export function Donut({
  points,
  order,
  unit = '',
  size = 200,
}: {
  points: Point[];
  order: string[];
  unit?: string;
  size?: number;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const total = points.reduce((a, p) => a + p.value, 0);
  if (!total) return <Empty />;
  const r = size / 2 - 4;
  const inner = r * 0.62;
  const c = size / 2;
  let angle = -Math.PI / 2;
  const gap = points.length > 1 ? 0.012 : 0; // ~2px surface gap between segments
  const arcs = points.map((p) => {
    const sweep = (p.value / total) * Math.PI * 2;
    const a0 = angle + gap / 2;
    const a1 = angle + sweep - gap / 2;
    angle += sweep;
    const large = a1 - a0 > Math.PI ? 1 : 0;
    const pt = (rad: number, a: number) => [c + rad * Math.cos(a), c + rad * Math.sin(a)];
    const [x0, y0] = pt(r, a0);
    const [x1, y1] = pt(r, a1);
    const [x2, y2] = pt(inner, a1);
    const [x3, y3] = pt(inner, a0);
    const d =
      sweep >= Math.PI * 2 - 0.001
        ? `M ${c} ${c - r} A ${r} ${r} 0 1 1 ${c - 0.01} ${c - r} L ${c - 0.01} ${c - inner} A ${inner} ${inner} 0 1 0 ${c} ${c - inner} Z`
        : `M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1} L ${x2} ${y2} A ${inner} ${inner} 0 ${large} 0 ${x3} ${y3} Z`;
    const mid = (a0 + a1) / 2;
    return { p, d, mid, pct: (p.value / total) * 100 };
  });
  return (
    <div className="flex items-center gap-6">
      <div
        className="relative shrink-0"
        style={{ width: size, height: size }}
        onMouseLeave={() => setTip(null)}
      >
        <svg width={size} height={size} role="img" aria-label="Donut chart">
          {arcs.map((a) => (
            <path
              key={a.p.key}
              d={a.d}
              fill={colorFor(a.p.key, order)}
              stroke="var(--surface)"
              strokeWidth={0}
              onMouseMove={(e) => {
                const box = (
                  e.currentTarget.ownerSVGElement as SVGSVGElement
                ).getBoundingClientRect();
                setTip({
                  x: e.clientX - box.left,
                  y: e.clientY - box.top,
                  content: (
                    <>
                      <b>{a.p.label}</b>
                      <br />
                      {fmt(a.p.value)} {unit} · {a.pct.toFixed(1)}%
                    </>
                  ),
                });
              }}
            />
          ))}
          <text x={c} y={c - 4} textAnchor="middle" className="fill-ink text-sm font-semibold">
            {fmt(total)}
          </text>
          <text x={c} y={c + 14} textAnchor="middle" className="fill-muted text-xs">
            {unit || 'total'}
          </text>
        </svg>
        <Tooltip tip={tip} />
      </div>
      <ul className="space-y-1.5 text-sm">
        {arcs.map((a) => (
          <li key={a.p.key} className="flex items-center gap-2">
            <span
              className="inline-block h-3 w-3 shrink-0 rounded-sm"
              style={{ background: colorFor(a.p.key, order) }}
            />
            <span className="text-ink">{a.p.label}</span>
            <span className="ml-auto pl-4 font-medium tabular-nums text-ink">
              {a.pct.toFixed(1)}%
            </span>
            <span className="w-28 text-right text-xs tabular-nums text-muted">
              {fmt(a.p.value)} {unit}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────── horizontal bars (magnitude by category) ─────────────

export function Bars({
  points,
  order,
  unit = '',
  single,
}: {
  points: Point[];
  order: string[];
  unit?: string;
  single?: boolean;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const max = Math.max(0, ...points.map((p) => p.value));
  if (!max) return <Empty />;
  return (
    <div className="relative space-y-2" onMouseLeave={() => setTip(null)}>
      {points.map((p) => (
        <div
          key={p.key}
          className="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-3 text-sm"
        >
          <span className="truncate text-ink" title={p.label}>
            {p.label}
          </span>
          <div className="h-3.5">
            <div
              className="h-full rounded-r-[4px]"
              style={{
                width: `${Math.max(1, (p.value / max) * 100)}%`,
                background: single ? SERIES[0] : colorFor(p.key, order),
              }}
              onMouseMove={(e) => {
                const box = (
                  e.currentTarget.closest('.relative') as HTMLElement
                ).getBoundingClientRect();
                setTip({
                  x: e.clientX - box.left,
                  y: e.clientY - box.top,
                  content: (
                    <>
                      <b>{p.label}</b>: {fmt(p.value)} {unit}
                    </>
                  ),
                });
              }}
            />
          </div>
          <span className="tabular-nums text-ink">{fmt(p.value)}</span>
        </div>
      ))}
      <Tooltip tip={tip} />
    </div>
  );
}

// ───────────── vertical columns (histogram / per month) ─────────────

export function Columns({
  points,
  unit = '',
  height = 160,
}: {
  points: Point[];
  unit?: string;
  height?: number;
}) {
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const max = Math.max(0, ...points.map((p) => p.value));
  if (!max) return <Empty />;
  return (
    <div className="relative" onMouseLeave={() => setTip(null)}>
      <div className="flex items-end gap-[2px] border-b border-line" style={{ height }}>
        {points.map((p) => (
          <div key={p.key} className="flex h-full flex-1 flex-col items-center justify-end">
            <span className="mb-0.5 text-xs tabular-nums text-ink">
              {p.value ? fmt(p.value) : ''}
            </span>
            <div
              className="w-full max-w-16 rounded-t-[4px]"
              style={{ height: `${(p.value / max) * (height - 18)}px`, background: SERIES[0] }}
              onMouseMove={(e) => {
                const box = (
                  e.currentTarget.closest('.relative') as HTMLElement
                ).getBoundingClientRect();
                setTip({
                  x: e.clientX - box.left,
                  y: e.clientY - box.top,
                  content: (
                    <>
                      <b>{p.label}</b>: {fmt(p.value)} {unit}
                    </>
                  ),
                });
              }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-[2px]">
        {points.map((p) => (
          <span
            key={p.key}
            className="flex-1 truncate text-center text-xs text-muted"
            title={p.label}
          >
            {p.label}
          </span>
        ))}
      </div>
      <Tooltip tip={tip} />
    </div>
  );
}

// ───────────── lines (change over time, 1–4 series, one axis) ─────────────

export function Lines({
  labels,
  series,
  height = 180,
}: {
  labels: string[];
  series: { key: string; label: string; values: number[] }[];
  height?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  if (!labels.length) return <Empty />;
  const W = 600;
  const pad = { l: 28, r: 12, t: 10, b: 22 };
  const x = (i: number) =>
    pad.l +
    (labels.length === 1
      ? (W - pad.l - pad.r) / 2
      : (i * (W - pad.l - pad.r)) / (labels.length - 1));
  const y = (v: number) => pad.t + (1 - v / max) * (height - pad.t - pad.b);
  const ticks = [...new Set([0, Math.round(max / 2), max])];
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${height}`}
        className="w-full"
        role="img"
        aria-label="Line chart"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          let best = 0;
          labels.forEach((_, i) => {
            if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
          });
          setHover(best);
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={pad.l}
              x2={W - pad.r}
              y1={y(t)}
              y2={y(t)}
              stroke="var(--border)"
              strokeWidth={1}
            />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="fill-muted" fontSize={11}>
              {t}
            </text>
          </g>
        ))}
        {labels.map(
          (l, i) =>
            (labels.length <= 12 || i % Math.ceil(labels.length / 12) === 0) && (
              <text
                key={l}
                x={x(i)}
                y={height - 6}
                textAnchor={
                  labels.length > 1 && i === labels.length - 1
                    ? 'end'
                    : labels.length > 1 && i === 0
                      ? 'start'
                      : 'middle'
                }
                className="fill-muted"
                fontSize={11}
              >
                {monthLabel(l)}
              </text>
            ),
        )}
        {hover !== null && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={pad.t}
            y2={height - pad.b}
            stroke="var(--muted)"
            strokeDasharray="3 3"
          />
        )}
        {series.map((s, si) => (
          <g key={s.key}>
            <polyline
              fill="none"
              stroke={SERIES[si]}
              strokeWidth={2}
              strokeLinejoin="round"
              points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}
            />
            {s.values.map((v, i) => (
              <circle
                key={i}
                cx={x(i)}
                cy={y(v)}
                r={hover === i ? 5 : 4}
                fill={SERIES[si]}
                stroke="var(--bg)"
                strokeWidth={2}
              />
            ))}
          </g>
        ))}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-0 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs shadow-lg"
          style={{ left: `${(x(hover) / W) * 100}%`, transform: 'translateX(-50%)' }}
        >
          <b>{monthLabel(labels[hover]!)}</b>
          {series.map((s, si) => (
            <div key={s.key} className="flex items-center gap-1.5">
              <span
                className="inline-block h-2 w-2 rounded-sm"
                style={{ background: SERIES[si] }}
              />
              {s.label}: {s.values[hover]}
            </div>
          ))}
        </div>
      )}
      {series.length > 1 && (
        <Legend items={series.map((s, si) => ({ label: s.label, color: SERIES[si]! }))} />
      )}
    </div>
  );
}

// ───────────── table view (accessibility / exact numbers) ─────────────

export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  if (!rows.length) return <Empty />;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-muted">
          {head.map((h, i) => (
            <th key={h} className={`py-1.5 pr-3 ${i ? 'text-right' : ''}`}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-line/60">
            {r.map((c, j) => (
              <td key={j} className={`py-1.5 pr-3 ${j ? 'text-right tabular-nums' : ''}`}>
                {typeof c === 'number' ? fmt(c) : c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-5 py-4">
      <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-primary-strong">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
    </div>
  );
}

export { fmt };
