import { energy, hours as formatHours, MONTHS, percent } from "../../shared/format";
import { ORIGIN_HINT, ORIGIN_LABEL, REASON_COLOR, REASON_HINT, REASON_LABEL } from "../lib/palette";
import type { ByOrigin, ByReason, Origin, Reason, Restriction } from "../../shared/ons";

const REASONS: Reason[] = ["ENE", "CNF", "REL"];
const ORIGINS: Origin[] = ["SIS", "LOC"];

/** Horizontal bar of the potential split into delivered and wasted energy. */
export function EnergySplit({ generatedMwh, curtailedMwh, barOnly = false }: {
  generatedMwh: number;
  curtailedMwh: number;
  /** Only the bar, when the numbers are already shown next to it. */
  barOnly?: boolean;
}) {
  const potential = generatedMwh + curtailedMwh;
  const wasted = potential ? curtailedMwh / potential : 0;
  const bar = (
    <div className="split__bar" role="img" aria-label={`${percent(1 - wasted)} gerado, ${percent(wasted)} deixou de ser gerado`}>
      <span className="split__gen" style={{ width: `${(1 - wasted) * 100}%` }} />
      <span className="split__cut" style={{ width: `${wasted * 100}%` }} />
    </div>
  );
  if (barOnly) return <div className="split">{bar}</div>;
  return (
    <div className="split">
      <div className="split__head">
        <span>
          Potencial sem cortes <strong>{energy(potential)}</strong>
        </span>
        <span className="split__wasted">{percent(wasted)} não gerado</span>
      </div>
      {bar}
      <div className="split__legend">
        <span>
          <i className="dot dot--gen" /> Gerado e entregue · {energy(generatedMwh)}
        </span>
        <span>
          <i className="dot dot--cut" /> Deixou de ser gerado · {energy(curtailedMwh)}
        </span>
      </div>
    </div>
  );
}

interface StackedProps {
  labels: string[];
  generated?: number[];
  curtailed: number[];
  /** Columns outside this inclusive range are dimmed. */
  highlight?: [number, number];
  /** Optional row printed under each column (e.g. % wasted). */
  footer?: string[];
  tooltip: (index: number) => string;
  height?: number;
  showEvery?: number;
}

/** Stacked columns: delivered (cyan) at the bottom, wasted (pink) on top. */
export function StackedColumns({ labels, generated, curtailed, highlight, footer, tooltip, height = 120, showEvery = 1 }: StackedProps) {
  const totals = curtailed.map((c, i) => c + (generated?.[i] ?? 0));
  const max = Math.max(1, ...totals);
  return (
    <div className="chart">
      <div className="chart__bars" style={{ height }}>
        {curtailed.map((cut, i) => {
          const gen = generated?.[i] ?? 0;
          const dim = highlight && (i < highlight[0] || i > highlight[1]);
          return (
            <div key={labels[i]} className={dim ? "chart__col chart__col--dim" : "chart__col"} title={tooltip(i)}>
              <div className="chart__stack">
                <span className="chart__seg chart__seg--cut" style={{ height: `${(cut / max) * 100}%` }} />
                {generated && <span className="chart__seg chart__seg--gen" style={{ height: `${(gen / max) * 100}%` }} />}
              </div>
              <span className="chart__label">{i % showEvery === 0 ? labels[i] : ""}</span>
              {footer && <span className="chart__foot">{footer[i]}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function MonthlyChart({ generated, curtailed, curtailedHours, months }: {
  generated?: number[];
  curtailed: number[];
  curtailedHours?: number[];
  months: [number, number];
}) {
  const footer = curtailed.map((cut, i) => {
    const potential = cut + (generated?.[i] ?? 0);
    return generated && potential ? percent(cut / potential, 0) : "";
  });
  return (
    <>
      <StackedColumns
        labels={[...MONTHS]}
        generated={generated}
        curtailed={curtailed}
        highlight={months}
        footer={generated ? footer : undefined}
        tooltip={(i) =>
          [
            `${MONTHS[i]}/2026`,
            generated ? `entregue ${energy(generated[i] ?? 0)}` : null,
            `desperdiçado ${energy(curtailed[i] ?? 0)}`,
            curtailedHours ? `${formatHours(curtailedHours[i] ?? 0)} com corte` : null,
          ]
            .filter(Boolean)
            .join(" · ")
        }
      />
      {curtailedHours && (
        <div className="hours-row" aria-label="Horas com corte por mês">
          {curtailedHours.map((h, i) => (
            <span key={MONTHS[i]} title={`${MONTHS[i]}: ${formatHours(h)} com corte`}>
              {Math.round(h)}h
            </span>
          ))}
        </div>
      )}
    </>
  );
}

export function DailyProfile({ generated, curtailed }: { generated: number[]; curtailed: number[] }) {
  const peak = curtailed.indexOf(Math.max(...curtailed));
  return (
    <>
      <StackedColumns
        labels={curtailed.map((_, h) => `${h}h`)}
        generated={generated}
        curtailed={curtailed}
        height={90}
        showEvery={3}
        tooltip={(h) => `${h}h–${h + 1}h · entregue ${energy(generated[h] ?? 0)} · desperdiçado ${energy(curtailed[h] ?? 0)}`}
      />
      <p className="hint">
        Pior horário: <strong>{peak}h–{peak + 1}h</strong> ({energy(curtailed[peak] ?? 0)} desperdiçados nessa faixa no período)
      </p>
    </>
  );
}

export function ReasonBreakdown({ energyBy, hoursBy }: { energyBy: ByReason; hoursBy?: ByReason }) {
  const total = REASONS.reduce((sum, r) => sum + energyBy[r], 0);
  if (total <= 0) return <p className="muted">Sem cortes registrados no período.</p>;
  return (
    <div className="reasons">
      <div className="reasons__bar">
        {REASONS.map((r) => (
          <span key={r} style={{ width: `${(energyBy[r] / total) * 100}%`, background: REASON_COLOR[r] }} />
        ))}
      </div>
      <ul className="reasons__list">
        {REASONS.map((r) => (
          <li key={r}>
            <i className="dot" style={{ background: REASON_COLOR[r] }} />
            <div>
              <span className="reasons__name">
                {REASON_LABEL[r]} <code>{r}</code>
              </span>
              <span className="reasons__hint">{REASON_HINT[r]}</span>
            </div>
            <span className="reasons__value">
              {energy(energyBy[r])}
              <small>
                {percent(energyBy[r] / total, 0)}
                {hoursBy && ` · ${formatHours(hoursBy[r])}`}
              </small>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function OriginSplit({ values }: { values: ByOrigin }) {
  const total = values.SIS + values.LOC;
  if (total <= 0) return null;
  return (
    <div className="origin">
      {ORIGINS.map((o) => (
        <div key={o} className={`origin__item origin__item--${o.toLowerCase()}`}>
          <div className="origin__head">
            <span>
              {ORIGIN_LABEL[o]} <code>{o}</code>
            </span>
            <strong>{percent(values[o] / total, 0)}</strong>
          </div>
          <div className="origin__track">
            <span style={{ width: `${(values[o] / total) * 100}%` }} />
          </div>
          <span className="origin__hint">
            {energy(values[o])} · {ORIGIN_HINT[o]}
          </span>
        </div>
      ))}
    </div>
  );
}

/** Official ONS descriptions of the restrictions, naming the bottleneck (line, transformer, frequency control). */
export function RestrictionList({ items }: { items: Restriction[] }) {
  if (items.length === 0) return <p className="muted">Nenhuma restrição registrada.</p>;
  const max = Math.max(...items.map((i) => i.mwh));
  return (
    <ol className="restrictions">
      {items.map((item) => (
        <li key={`${item.reason}-${item.origin}-${item.description}`}>
          <div className="restrictions__tags">
            <span className="pill" style={{ color: REASON_COLOR[item.reason], borderColor: REASON_COLOR[item.reason] }}>
              {REASON_LABEL[item.reason]}
            </span>
            <span className="pill pill--muted">{ORIGIN_LABEL[item.origin]}</span>
          </div>
          <p className="restrictions__text">{item.description}</p>
          <div className="restrictions__meter">
            <span style={{ width: `${(item.mwh / max) * 100}%`, background: REASON_COLOR[item.reason] }} />
          </div>
          <span className="restrictions__value">
            {energy(item.mwh)} · {formatHours(item.hours)}
          </span>
        </li>
      ))}
    </ol>
  );
}
