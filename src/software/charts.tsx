import { energy, percent } from "../lib/format";
import type { HourRow } from "../solution/types";
import { liveOf } from "./ops";

/**
 * Today and tomorrow hour by hour. Up to now: measured surplus and what was sold. After now: the live forecast
 * (corrected every hour by what was measured; day-ahead where no update reaches), the day-ahead plan as a tick,
 * and the part already sold by accepted offers.
 */
export function HorizonChart({ rows, now, committed, live, width = 900, height = 120 }: { rows: HourRow[]; now: number; committed: Map<number, number>; live?: Map<number, number>; width?: number; height?: number }) {
  const first = rows[0]?.t ?? 0;
  const n = 48;
  const fcOf = (r: HourRow) => liveOf(r, now, live);
  const max = Math.max(50, ...rows.map((r) => (r.t <= now ? r.actual : fcOf(r))));
  const step = width / n;
  const x = (t: number) => (t - first) * step;
  const y = (v: number) => height - (v / max) * (height - 8);
  const bar = (t: number, v: number, className: string) => <rect x={x(t) + 1} width={step - 2} y={y(v)} height={height - y(v)} className={className} />;
  return (
    <svg className="sw-horizon" viewBox={`0 0 ${width} ${height + 16}`} role="img" aria-label="Sobra de hoje e de amanhã hora a hora">
      {rows.length > 0 && <rect x={x(now + 1)} width={Math.max(0, width - x(now + 1))} y={0} height={height} className="sw-horizon__future" />}
      {rows.map((r) => (
        <g key={r.t}>
          {r.t <= now ? (
            <>
              {bar(r.t, r.actual, "sw-horizon__actual")}
              {bar(r.t, r.rescued, "sw-horizon__rescued")}
            </>
          ) : (
            <>
              {bar(r.t, fcOf(r), "sw-horizon__fc")}
              {bar(r.t, Math.min(fcOf(r), committed.get(r.t) ?? 0), "sw-horizon__sold")}
              {live?.has(r.t) && <line x1={x(r.t) + 1} x2={x(r.t) + step - 1} y1={y(r.forecast)} y2={y(r.forecast)} className="sw-horizon__plan" />}
            </>
          )}
          <title>{`${r.t - first < 24 ? "hoje" : "amanhã"} ${String(r.t % 24).padStart(2, "0")}h · ${r.t <= now ? `medida ${energy(r.actual)}, vendida ${energy(r.rescued)}` : `prevista ${energy(fcOf(r))}${live?.has(r.t) ? ` (atualizada; véspera ${energy(r.forecast)})` : " (véspera)"}, já vendida ${energy(Math.min(fcOf(r), committed.get(r.t) ?? 0))}`}`}</title>
        </g>
      ))}
      <line x1={x(first + 24)} x2={x(first + 24)} y1={0} y2={height} className="sw-horizon__midnight" />
      <line x1={x(now) + step} x2={x(now) + step} y1={0} y2={height} className="sw-horizon__now" />
      <text x={x(now) + step + 4} y={11} className="sw-horizon__label">agora</text>
      <text x={4} y={11} className="sw-horizon__label">hoje</text>
      <text x={x(first + 24) + 4} y={11} className="sw-horizon__label">amanhã</text>
      {[0, 6, 12, 18, 24, 30, 36, 42].map((h) => (
        <text key={h} x={x(first + h) + 2} y={height + 12} className="sw-horizon__tick">
          {h % 24}h
        </text>
      ))}
    </svg>
  );
}

export function HorizonLegend() {
  return (
    <div className="sol-legend">
      <span><i className="sw sw--actual" /> sobra medida</span>
      <span><i className="sw sw--rescued" /> vendida</span>
      <span><i className="sw sw--fc" /> sobra prevista (atualizada com o real)</span>
      <span><i className="sw sw--plan" /> previsão da véspera</span>
      <span><i className="sw sw--sold" /> já vendida (ofertas aceitas)</span>
    </div>
  );
}

/** Surplus and sold energy per bucket (hours of today, or days of a period). */
export function PeriodBars({ items, width = 900, height = 130 }: { items: { label: string; surplus: number; rescued: number }[]; width?: number; height?: number }) {
  const max = Math.max(1, ...items.map((i) => i.surplus));
  const step = width / Math.max(1, items.length);
  const y = (v: number) => height - (v / max) * (height - 6);
  const every = Math.ceil(items.length / 12);
  return (
    <svg className="sw-bars" viewBox={`0 0 ${width} ${height + 16}`} role="img" aria-label="Sobra e energia vendida no período">
      {items.map((item, i) => (
        <g key={item.label}>
          <rect x={i * step + 1} width={Math.max(1, step - 2)} y={y(item.surplus)} height={height - y(item.surplus)} className="sw-horizon__actual" />
          <rect x={i * step + 1} width={Math.max(1, step - 2)} y={y(item.rescued)} height={height - y(item.rescued)} className="sw-horizon__rescued" />
          <title>{`${item.label}: sobra ${energy(item.surplus)}, vendida ${energy(item.rescued)} (${percent(item.surplus ? item.rescued / item.surplus : 0, 0)})`}</title>
          {i % every === 0 && (
            <text x={i * step + 2} y={height + 12} className="sw-horizon__tick">{item.label}</text>
          )}
        </g>
      ))}
    </svg>
  );
}

/** Monthly accuracy of an engine against its target. */
export function AccuracySpark({ values, target, labels, width = 260, height = 54 }: { values: number[]; target: number; labels: string[]; width?: number; height?: number }) {
  const min = Math.min(target - 0.15, ...values) - 0.02;
  const max = Math.max(target + 0.05, ...values, 1) ;
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * (width - 8) + 4 : width / 2);
  const y = (v: number) => height - 6 - ((v - min) / (max - min)) * (height - 12);
  return (
    <svg className="sol-spark" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Acerto mês a mês">
      <line x1={0} x2={width} y1={y(target)} y2={y(target)} className="sol-spark__target" />
      <path d={values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ")} className="sol-spark__line" />
      {values.map((v, i) => (
        <circle key={labels[i]} cx={x(i)} cy={y(v)} r={2.6} className={v >= target ? "sol-spark__dot sol-spark__dot--ok" : "sol-spark__dot"}>
          <title>{`${labels[i]}: ${percent(v)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function Meter({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const share = total > 0 ? value / total : 0;
  return (
    <div className="sol-meter">
      <div className="sol-meter__head">
        <span>{label}</span>
        <strong>{percent(share, 0)}</strong>
      </div>
      <div className="sol-meter__track">
        <span style={{ width: `${Math.min(100, share * 100)}%`, background: color }} />
      </div>
      <span className="sol-meter__hint">{energy(value)} de {energy(total)}</span>
    </div>
  );
}

export interface TimelinePoint {
  t: number;
  pot: number | null;
  potFc: number | null;
  /** Live forecast (future hours only): the day-ahead corrected by the last measured error. */
  live?: number | null;
  cut: number;
  rescued: number;
}

/** One park around now: forecast potential (dashed), measured potential, what was generated, cut and sold. */
export function ParkTimeline({ points, now }: { points: TimelinePoint[]; now: number }) {
  const width = 720;
  const height = 200;
  const max = Math.max(1, ...points.map((p) => Math.max(p.pot ?? 0, p.potFc ?? 0, p.live ?? 0)));
  const step = width / Math.max(1, points.length);
  const x = (i: number) => i * step;
  const y = (v: number) => height - (v / max) * (height - 10);
  const fcPath = points.map((p, i) => (p.potFc === null ? "" : `${i && points[i - 1]?.potFc !== null ? "L" : "M"}${x(i) + step / 2},${y(p.potFc)}`)).join(" ");
  const nowIndex = points.findIndex((p) => p.t === now);
  const livePath = points
    .map((p, i) => ({ v: p.t === now ? p.pot : p.live ?? null, i }))
    .filter((p) => p.v !== null && p.v !== undefined && p.i >= nowIndex)
    .map((p, k) => `${k ? "L" : "M"}${x(p.i) + step / 2},${y(p.v!)}`)
    .join(" ");
  return (
    <svg className="sw-timeline" viewBox={`0 0 ${width} ${height + 18}`} role="img" aria-label="Parque hora a hora: potencial, previsão, geração, corte e venda">
      {points.map((p, i) => {
        const past = p.t <= now;
        if (!past || p.pot === null) return null;
        const gen = Math.max(0, p.pot - p.cut);
        return (
          <g key={p.t}>
            <rect x={x(i) + 1} width={step - 2} y={y(gen)} height={height - y(gen)} className="sw-timeline__gen" />
            <rect x={x(i) + 1} width={step - 2} y={y(p.pot)} height={y(gen) - y(p.pot)} className="sw-timeline__cut" />
            <rect x={x(i) + 1} width={step - 2} y={y(gen + p.rescued)} height={y(gen) - y(gen + p.rescued)} className="sw-timeline__rescued" />
          </g>
        );
      })}
      {nowIndex >= 0 && <rect x={x(nowIndex + 1)} width={width - x(nowIndex + 1)} y={0} height={height} className="sw-timeline__future" />}
      <path d={fcPath} className="sw-timeline__fc" />
      {nowIndex >= 0 && <path d={livePath} className="sw-live__live" />}
      {nowIndex >= 0 && <line x1={x(nowIndex) + step} x2={x(nowIndex) + step} y1={0} y2={height} className="sol-daychart__now" />}
      {points.map((p, i) =>
        p.t % 6 === 0 ? (
          <text key={p.t} x={x(i) + 2} y={height + 13} className="sol-daychart__tick">
            {p.t % 24}h
          </text>
        ) : null,
      )}
      {nowIndex >= 0 && (
        <text x={x(nowIndex + 1) + 6} y={14} className="sw-timeline__label">
          previsão →
        </text>
      )}
    </svg>
  );
}

/**
 * One forecast agent, today until 24 hours ahead: measured (bars) up to now, the day-ahead plan (dashed) and
 * the forecast updated one hour ahead as each hour arrived (green line); after now, the live forecast (cyan)
 * with its typical error band.
 */
export function LiveChart({ actual, dayAhead, updated, live, band, now, from, to, unit, zeroBased = true, width = 560, height = 110 }: {
  actual: (number | null | undefined)[];
  dayAhead: (number | null | undefined)[];
  updated: (number | null | undefined)[];
  live: Map<number, number>;
  band?: Map<number, [number, number]>;
  now: number;
  from: number;
  to: number;
  unit: (v: number) => string;
  /** False for series that never get near zero (load): the axis zooms on the range and the real becomes a line. */
  zeroBased?: boolean;
  width?: number;
  height?: number;
}) {
  const top = 14;
  const n = to - from + 1;
  const step = width / n;
  const idx = Array.from({ length: n }, (_, i) => from + i);
  const values = idx.flatMap((i) => [i <= now ? actual[i] ?? 0 : 0, dayAhead[i] ?? 0, i <= now ? updated[i] ?? 0 : live.get(i) ?? 0, band?.get(i)?.[1] ?? 0]);
  const lows = idx.flatMap((i) => [i <= now ? actual[i] : null, dayAhead[i], band?.get(i)?.[0]]).filter((v): v is number => v != null);
  const max = Math.max(1, ...values) * 1.05;
  const min = zeroBased || !lows.length ? 0 : Math.min(...lows) * 0.97;
  const x = (i: number) => (i - from + 0.5) * step;
  const y = (v: number) => top + (height - top) * (1 - (v - min) / (max - min));
  const path = (get: (i: number) => number | null | undefined, keep: (i: number) => boolean) =>
    idx.filter((i) => keep(i) && get(i) != null).map((i, k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(get(i) ?? 0).toFixed(1)}`).join(" ");
  const bandIdx = idx.filter((i) => band?.has(i));
  const bandPath = bandIdx.length
    ? `M${bandIdx.map((i) => `${x(i).toFixed(1)},${y(band!.get(i)![1]).toFixed(1)}`).join(" L")} L${[...bandIdx].reverse().map((i) => `${x(i).toFixed(1)},${y(band!.get(i)![0]).toFixed(1)}`).join(" L")} Z`
    : "";
  const nowX = x(now) + step / 2;
  return (
    <svg className="sw-live" viewBox={`0 0 ${width} ${height + 14}`} role="img" aria-label="Real, véspera e previsão atualizada">
      <rect x={nowX} width={Math.max(0, width - nowX)} y={0} height={height} className="sw-horizon__future" />
      {[min + (max / 1.05 - min) / 2, max / 1.05].map((v) => (
        <line key={v} x1={0} x2={width} y1={y(v)} y2={y(v)} className="sw-live__grid" />
      ))}
      <text x={2} y={y(max / 1.05) - 3} className="sw-horizon__tick">{unit(max / 1.05)}</text>
      {!zeroBased && <text x={2} y={height - 3} className="sw-horizon__tick">{unit(min)}</text>}
      {!zeroBased && <path d={path((i) => actual[i], (i) => i <= now)} className="sw-live__real" />}
      {zeroBased && idx.filter((i) => i <= now && actual[i] != null).map((i) => (
        <rect key={i} x={x(i) - step / 2 + 1} width={Math.max(1, step - 2)} y={y(actual[i] ?? 0)} height={height - y(actual[i] ?? 0)} className="sw-live__actual">
          <title>{`${(i % 24 + 24) % 24}h · real ${unit(actual[i] ?? 0)} · véspera ${unit(dayAhead[i] ?? 0)} · atualizada 1 h antes ${unit(updated[i] ?? 0)}`}</title>
        </rect>
      ))}
      {bandPath && <path d={bandPath} className="sw-live__band" />}
      <path d={path((i) => dayAhead[i], () => true)} className="sw-live__plan" />
      <path d={path((i) => updated[i], (i) => i <= now)} className="sw-live__upd" />
      <path d={path((i) => (i === now ? actual[i] : live.get(i)), (i) => i >= now)} className="sw-live__live" />
      {idx.filter((i) => i > now && live.has(i)).map((i) => (
        <rect key={`h${i}`} x={x(i) - step / 2} width={step} y={0} height={height} fill="transparent">
          <title>{`${(i % 24 + 24) % 24}h · previsto agora ${unit(live.get(i)!)}${band?.has(i) ? ` (entre ${unit(band.get(i)![0])} e ${unit(band.get(i)![1])})` : ""} · véspera ${unit(dayAhead[i] ?? 0)}`}</title>
        </rect>
      ))}
      <line x1={nowX} x2={nowX} y1={0} y2={height} className="sw-horizon__now" />
      <text x={nowX + 4} y={10} className="sw-horizon__label">agora</text>
      {idx.filter((i) => i % 6 === 0).map((i) => (
        <text key={i} x={x(i) - step / 2 + 2} y={height + 11} className="sw-horizon__tick">{i % 24}h</text>
      ))}
    </svg>
  );
}

export function LiveLegend() {
  return (
    <div className="sol-legend">
      <span><i className="sw sw--real" /> real</span>
      <span><i className="sw sw--plan" /> véspera (plano)</span>
      <span><i className="sw sw--upd" /> atualizada 1 h antes</span>
      <span><i className="sw sw--live" /> previsão ao vivo (próximas horas)</span>
      <span><i className="sw sw--band" /> margem de erro típica</span>
    </div>
  );
}
