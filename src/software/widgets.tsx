import { useMemo, useState } from "react";
import { energy, money, percent, power } from "../lib/format";
import { REGION_NAME } from "../solution/labels";
import type { ForecastSummary } from "../solution/types";
import { AccuracySpark } from "./charts";
import { ENGINE_ORDER, REGION_ORDER, type SoftwareContext } from "./context";
import { FEED_META, type FeedItem, STATE_META, STATE_ORDER, type ParkState } from "./model";
import { agentScore, type DayLog, firstDayOf, HOME_MWH_PER_MONTH, PERIODS, type PeriodResult } from "./ops";

export function Kpi({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "ok" | "warn" | "crit" | "info" }) {
  return (
    <div className={`sw-kpi${tone ? ` sw-kpi--${tone}` : ""}`}>
      <span className="sw-label">{label}</span>
      <strong>{value}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}

export function Card({ title, action, children, className }: { title: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`sw-card${className ? ` ${className}` : ""}`}>
      <header className="sw-card__head">
        <h2>{title}</h2>
        {action}
      </header>
      <div className="sw-card__body">{children}</div>
    </section>
  );
}

export function StatePill({ state }: { state: ParkState }) {
  return (
    <span className={`sw-pill sw-pill--${state}`} title={STATE_META[state].hint}>
      {STATE_META[state].glyph} {STATE_META[state].label}
    </span>
  );
}

/** Every park as one cell, grouped by region, coloured by its state this hour. */
export function ParkBoard({ ctx, filter, onFilter }: { ctx: SoftwareContext; filter: ParkState | null; onFilter: (s: ParkState | null) => void }) {
  const [hover, setHover] = useState<string | null>(null);
  const groups = useMemo(
    () => REGION_ORDER.map((region) => ({ region, parks: ctx.conjuntos.filter((c) => c.region === region).sort((a, b) => b.capacityMw - a.capacityMw) })),
    [ctx.conjuntos],
  );
  const hovered = hover ? ctx.statuses.get(hover) : null;
  const hoveredPark = hover ? ctx.conjuntoById.get(hover) : null;
  return (
    <div className="sw-board">
      <div className="sw-board__legend" role="group" aria-label="Filtrar por estado">
        {STATE_ORDER.map((s) => (
          <button key={s} className={`sw-chip sw-chip--${s}${filter === s ? " on" : ""}`} onClick={() => onFilter(filter === s ? null : s)} title={STATE_META[s].hint}>
            {STATE_META[s].glyph} {STATE_META[s].label} <b>{ctx.counts[s]}</b>
          </button>
        ))}
      </div>
      <div className="sw-board__regions">
        {groups.map(({ region, parks }) => (
          <div key={region} className={`sw-region sw-region--${region}`}>
            <span className="sw-label">
              {REGION_NAME[region]} · {parks.length}
            </span>
            <div className="sw-region__cells">
              {parks.map((park) => {
                const state = ctx.statuses.get(park.id)?.state ?? "normal";
                return (
                  <button
                    key={park.id}
                    className={`sw-cell sw-cell--${state}${filter && filter !== state ? " dim" : ""}`}
                    aria-label={`${park.name}: ${STATE_META[state].label}`}
                    onMouseEnter={() => setHover(park.id)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(park.id)}
                    onClick={() => ctx.go({ screen: "parque", parkId: park.id })}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="sw-board__hover" aria-live="polite">
        {hovered && hoveredPark ? (
          <>
            <StatePill state={hovered.state} />
            <strong>{hoveredPark.name}</strong>
            <span className="muted">
              {hoveredPark.uf} · {hoveredPark.source === "wind" ? "eólica" : "solar"} · {Math.round(hoveredPark.capacityMw).toLocaleString("pt-BR")} MW
            </span>
            <span>corte {energy(hovered.cut)} · vendido {energy(hovered.rescued)}</span>
            {ctx.advice.get(hovered.id) && <span className="sw-board__why">→ {ctx.advice.get(hovered.id)!.action} · {ctx.advice.get(hovered.id)!.summary}</span>}
          </>
        ) : (
          <span className="muted">Passe o mouse em um parque para ver o estado; clique para abrir.</span>
        )}
      </div>
    </div>
  );
}

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

export function shortDate(date: Date): string {
  return `${WEEKDAYS[date.getDay()]} ${date.getDate()}/${MONTHS_SHORT[date.getMonth()]}`;
}

function feedTime(item: FeedItem, now: number): string {
  const clock = `${String(((item.t % 24) + 24) % 24).padStart(2, "0")}:00`;
  return item.t < now - (now % 24) ? `ontem ${clock}` : clock;
}

function FeedCard({ ctx, item }: { ctx: SoftwareContext; item: FeedItem }) {
  const decision = ctx.decisions.get(item.id);
  const [open, setOpen] = useState(Boolean(item.actionable && !decision));
  const openTarget = () => {
    if (item.parkIds?.length === 1) ctx.go({ screen: "parque", parkId: item.parkIds[0]! });
    else if (item.pool?.startsWith("U:")) ctx.go({ screen: "parque", parkId: item.pool.slice(2) });
    else if (item.kind !== "reduce" && item.kind !== "revision") ctx.go({ screen: "mercado", parkId: null });
  };
  return (
    <li className={`sw-feed__item sw-feed__item--${item.kind}${decision ? " done" : ""}`}>
      <div className="sw-feed__main">
        <span className="sw-feed__time">{feedTime(item, ctx.t)}</span>
        <span className="sw-feed__kind">
          {FEED_META[item.kind].glyph} {FEED_META[item.kind].label}
        </span>
        <strong>{item.title}</strong>
        <span className="sw-feed__detail">{item.detail}</span>
      </div>
      <button className="sw-feed__why-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? "▾ Por quê" : "▸ Por quê"}
      </button>
      {open && (
        <div className="sw-feed__why">
          <ul>
            {item.why.map((line) => <li key={line}>{line}</li>)}
          </ul>
          {item.parkUnsold && (
            <table className="sw-table sw-table--compact">
              <thead><tr><th>Parque</th><th className="num">Sem comprador</th><th className="num">Limitar a</th></tr></thead>
              <tbody>
                {item.parkUnsold.slice(0, 6).map(([id, mwh, limit]) => (
                  <tr key={id}>
                    <td><button className="sw-link" onClick={() => ctx.go({ screen: "parque", parkId: id })}>{ctx.parkName(id)}</button></td>
                    <td className="num">{energy(mwh)}</td>
                    <td className="num">{limit === null ? "—" : power(limit)}</td>
                  </tr>
                ))}
                {item.parkUnsold.length > 6 && <tr><td className="muted" colSpan={3}>e mais {item.parkUnsold.length - 6} parque(s): abra cada um para o limite</td></tr>}
              </tbody>
            </table>
          )}
          {item.kind !== "reduce" && item.kind !== "revision" && item.kind !== "dayahead" && (
            <button className="sw-link" onClick={openTarget}>abrir →</button>
          )}
        </div>
      )}
      {item.actionable &&
        (decision ? (
          <span className={`sw-feed__decision ${decision}`}>{decision === "approved" ? "✓ aprovada" : "✕ recusada"} · simulado</span>
        ) : (
          <div className="sw-feed__actions">
            <button className="btn btn--primary" onClick={() => ctx.decide(item.id, "approved")}>Aprovar redução</button>
            <button className="btn btn--ghost" onClick={() => ctx.decide(item.id, "rejected")}>Recusar</button>
          </div>
        ))}
    </li>
  );
}

function DayCard({ ctx, log }: { ctx: SoftwareContext; log: DayLog }) {
  const [open, setOpen] = useState(false);
  const share = log.surplus ? log.rescued / log.surplus : 0;
  return (
    <li className="sw-day">
      <button className="sw-day__head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <strong>{shortDate(log.date)}</strong>
        <span className="sw-num ok">{percent(share, 0)} vendida</span>
        <span className="sw-num">{money(log.revenue)}</span>
        {log.urgent.length > 0 && <span className="sw-pill sw-pill--locked">● {log.urgent.length}</span>}
      </button>
      <div className="sw-day__meter"><span style={{ width: `${Math.min(100, share * 100)}%` }} /></div>
      {open && (
        <ul className="sw-day__list">
          <li>Sobra {energy(log.surplus)} · vendida {energy(log.rescued)} · reduzida {energy(Math.max(0, log.surplus - log.rescued))}</li>
          <li>Ofertas de véspera: {log.offers} ({log.accepted} com aceite) · reforços no dia: {log.reinforcements}</li>
          <li>Usinas receberam {money(log.revenue)} · clientes economizaram {money(log.savings)}</li>
          {log.urgent.map(({ event, t }) => (
            <li key={`${event.pool}${t}`} className="crit">
              ● {String(t % 24).padStart(2, "0")}h trava sem previsão em {ctx.poolLabel(event.pool)} · oferta urgente em {event.reactionMinutes} min · {event.hours} h · {event.clients.length} cliente(s)
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Decisions: what waits for the operator now (with the reasons), what happened today, then closed days of the period. */
export function DecisionFeed({ ctx, logs }: { ctx: SoftwareContext; logs: DayLog[] }) {
  const pending = ctx.feed.filter((item) => item.actionable && !ctx.decisions.has(item.id));
  const today = ctx.feed.filter((item) => !pending.includes(item));
  return (
    <div className="sw-feed">
      <h3 className="sw-feed__section">Para decidir agora <b>{pending.length}</b></h3>
      <ol className="sw-feed__list">
        {pending.length === 0 && <li className="sw-empty">Nada pendente: toda a sobra desta hora tem comprador ou já foi decidida.</li>}
        {pending.map((item) => <FeedCard key={item.id} ctx={ctx} item={item} />)}
      </ol>
      <h3 className="sw-feed__section">Hoje <span className="muted">o que o software já fez</span></h3>
      <ol className="sw-feed__list">
        {today.length === 0 && <li className="sw-empty">Nenhum evento hoje.</li>}
        {today.map((item) => <FeedCard key={item.id} ctx={ctx} item={item} />)}
      </ol>
      <h3 className="sw-feed__section">Dias anteriores</h3>
      {logs.length === 0 ? (
        <p className="sw-empty">Escolha 7 dias, 30 dias ou 2026 no período (topo) para ver o histórico.</p>
      ) : (
        <ol className="sw-feed__list sw-days">
          {logs.map((log) => <DayCard key={log.day} ctx={ctx} log={log} />)}
        </ol>
      )}
    </div>
  );
}

/** Period switch for the results and the history. */
export function PeriodSwitch({ ctx }: { ctx: SoftwareContext }) {
  return (
    <div className="sw-period" role="radiogroup" aria-label="Período do resultado e do histórico">
      {PERIODS.map((p) => (
        <button key={p.id} role="radio" aria-checked={ctx.period === p.id} className={ctx.period === p.id ? "on" : ""} onClick={() => ctx.setPeriod(p.id)}>
          {p.label}
        </button>
      ))}
    </div>
  );
}

/** Results of the selected period: energy that stopped being thrown away and the money it made. */
export function ResultTiles({ result, todayOnly }: { result: PeriodResult; todayOnly: boolean }) {
  const share = result.surplus ? result.rescued / result.surplus : 0;
  const exp = todayOnly ? result.expected : null;
  const homes = result.rescued / HOME_MWH_PER_MONTH;
  const later = (v: number, f: (x: number) => string) => (exp && v > 0 ? ` · +${f(v)} previstos até 24h` : "");
  return (
    <div>
      <div className="sw-ledger">
        <div>
          <span className="sw-label">Energia salva</span>
          <strong className="ok">{energy(result.rescued)}</strong>
          <small>
            {percent(share, 0)} de {energy(result.surplus)} que seria cortada{later(exp?.rescued ?? 0, energy)}
          </small>
        </div>
        <div>
          <span className="sw-label">Renda nova das usinas</span>
          <strong className="ok">{money(result.revenue)}</strong>
          <small>antes: zero{later(exp?.revenue ?? 0, money)}</small>
        </div>
        <div>
          <span className="sw-label">Economia das empresas</span>
          <strong className="ok">{money(result.savings)}</strong>
          <small>contra o contrato normal{later(exp?.savings ?? 0, money)}</small>
        </div>
        <div>
          <span className="sw-label">Valor para a economia</span>
          <strong className="ok">{money(result.revenue + result.savings)}</strong>
          <small>renda nova + economia</small>
        </div>
      </div>
      <div className="sw-ledger sw-ledger--minor">
        <div>
          <span className="sw-label">Sem comprador</span>
          <strong className="warn">{energy(Math.max(0, result.surplus - result.rescued))}</strong>
          <small>ainda cortada</small>
        </div>
        <div>
          <span className="sw-label">Corte evitado</span>
          <strong>{result.avoidedHours.toLocaleString("pt-BR")}</strong>
          <small>parque-horas com a sobra toda vendida</small>
        </div>
        <div>
          <span className="sw-label">Travas atendidas</span>
          <strong className={result.urgent ? "crit" : ""}>{result.urgent}</strong>
          <small>{result.reinforcements} reforços no período</small>
        </div>
        <div>
          <span className="sw-label">Custo da garantia</span>
          <strong>{money(result.guarantee)}</strong>
          <small>firme prometido sem sobra</small>
        </div>
        <div>
          <span className="sw-label">Casas abastecidas</span>
          <strong>≈ {Math.round(homes).toLocaleString("pt-BR")}</strong>
          <small>por um mês (160 kWh/mês)</small>
        </div>
      </div>
    </div>
  );
}

/**
 * Live accuracy of a forecast agent over the chosen period, on hours already measured at the snapshot:
 * day-ahead and updated one hour ahead, and the one its target applies to.
 */
export function liveScore(ctx: SoftwareContext, name: (typeof ENGINE_ORDER)[number]) {
  const engine = ctx.data.overview.forecasts[name];
  const agent = ctx.live?.agents[name];
  const score = agent ? agentScore(name, agent, ctx.liveMonth, firstDayOf(ctx.period, Math.floor(ctx.t / 24)), ctx.t) : { dayAhead: null, updated: null };
  const okDayAhead = score.dayAhead !== null && score.dayAhead >= engine.targets.dayAhead;
  const okNextHour = score.updated !== null && score.updated >= engine.targets.nextHour;
  return { ...score, targets: engine.targets, okDayAhead, okNextHour, ok: okDayAhead && okNextHour };
}

/** Day-ahead score of a forecast over the months already closed at the snapshot (the running month is scored when it ends). */
export function closedScore(engine: ForecastSummary, month: string) {
  const months = engine.monthly.filter((m) => m.month < month);
  const values = months.map((m) => Number(m.accuracy)).filter((v) => Number.isFinite(v));
  const mean = (key: string) => {
    const xs = months.map((m) => Number(m[key])).filter((v) => Number.isFinite(v));
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  return { months, dayAhead: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, firm: engine.firmReliability === null ? null : mean("firmReliability") };
}

/** One row per forecast: score on the horizon the target applies to, target and month by month. */
export function ForecastRows({ ctx, compact }: { ctx: SoftwareContext; compact?: boolean }) {
  return (
    <ul className={compact ? "sw-fc sw-fc--compact" : "sw-fc"}>
      {ENGINE_ORDER.map((name) => {
        const engine = ctx.data.overview.forecasts[name];
        const { months, dayAhead, firm } = closedScore(engine, ctx.month);
        const ok = dayAhead !== null && dayAhead >= engine.targets.dayAhead;
        return (
          <li key={name}>
            <button className="sw-fc__row" onClick={() => ctx.go({ screen: "previsoes", parkId: null })}>
              <span className="sw-fc__name">
                {engine.label}
                <small>
                  véspera · meta {percent(engine.targets.dayAhead, 1)} · v{engine.version}
                </small>
              </span>
              <strong className={ok ? "ok" : "warn"}>{dayAhead !== null ? percent(dayAhead) : "—"}</strong>
              <span className="sw-fc__other">{firm !== null && <>firme {percent(firm)}</>}</span>
              {!compact && (
                <AccuracySpark
                  values={months.map((m) => Number(m.accuracy))}
                  target={engine.targets.dayAhead}
                  labels={months.map((m) => m.month)}
                  width={520}
                />
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
