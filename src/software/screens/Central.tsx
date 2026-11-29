import { Fragment, useMemo, useState } from "react";
import { energy, money, percent, power } from "../../lib/format";
import { REGION_NAME } from "../../solution/labels";
import { HorizonChart, HorizonLegend } from "../charts";
import { ENGINE_ORDER, type SoftwareContext } from "../context";
import { bySeverity, type ParkState } from "../model";
import { committedByHour, type DayOutlook, dayLogs, outlook, PERIODS, periodResult } from "../ops";
import { DecisionFeed, liveScore, ParkBoard, PeriodSwitch, shortDate, StatePill } from "../widgets";

const hh = (t: number) => `${String(t % 24).padStart(2, "0")}h`;
/** "22h–24h", or "o dia todo" for a window covering a whole day. */
const span = (from: number, to: number) => (to + 1 - from >= 24 ? "o dia todo" : `${hh(from)}–${(to + 1) % 24 === 0 ? "24h" : hh(to + 1)}`);

const OUTLOOK_STATUS: Record<DayOutlook["status"], string> = {
  running: "em andamento",
  planned: "plano publicado às 20:00",
  pending: "previsão sai às 20:00",
  indicative: "indicativo",
};

/**
 * The control centre, built around one day: what is happening now and needs a decision, what is coming in the
 * next hours and days, and the results of the chosen period (today by default) with the history of past days.
 */
export function Central({ ctx }: { ctx: SoftwareContext }) {
  const [filter, setFilter] = useState<ParkState | null>(null);
  const { overview } = ctx.data;
  const { hour, next, t } = ctx;
  const today = Math.floor(t / 24);
  const dayStart = today * 24;
  const period = PERIODS.find((p) => p.id === ctx.period)!;

  const result = useMemo(
    () => periodResult({ period: ctx.period, t, overview, dayRows: ctx.dayRows, offers: ctx.offers, dayKey: ctx.dayKey, urgent: ctx.urgent, live: ctx.liveSurplus }),
    [ctx.period, t, overview, ctx.dayRows, ctx.offers, ctx.dayKey, ctx.urgent, ctx.liveSurplus],
  );
  const logs = useMemo(() => dayLogs(overview, ctx.urgent, result.firstDay, today), [overview, ctx.urgent, result.firstDay, today]);
  const days = useMemo(
    () => outlook({ t, start: overview.period.start, overview, dayRows: ctx.dayRows, tomorrowRows: ctx.tomorrowRows, offers: ctx.offers, tomorrowOffers: ctx.tomorrowOffers, dayKey: ctx.dayKey, tomorrowKey: ctx.tomorrowKey, weekly: ctx.weekly, live: ctx.liveSurplus }),
    [t, overview, ctx.dayRows, ctx.tomorrowRows, ctx.offers, ctx.tomorrowOffers, ctx.dayKey, ctx.tomorrowKey, ctx.weekly, ctx.liveSurplus],
  );
  const committed = useMemo(() => {
    const map = committedByHour(ctx.offers, ctx.dayKey, dayStart);
    for (const [k, v] of committedByHour(ctx.tomorrowOffers, ctx.tomorrowKey, dayStart + 24)) map.set(k, v);
    return map;
  }, [ctx.offers, ctx.dayKey, ctx.tomorrowOffers, ctx.tomorrowKey, dayStart]);
  const top = useMemo(
    () => [...ctx.statuses.values()].filter((s) => s.state !== "normal" && (!filter || s.state === filter)).sort(bySeverity).slice(0, 6),
    [ctx.statuses, filter],
  );
  const pending = ctx.feed.filter((i) => i.actionable && !ctx.decisions.has(i.id)).length;
  const unsoldNow = hour ? Math.max(0, hour.actual - hour.rescued) : 0;
  const nextSold = next ? Math.min(next.updated, committed.get(next.t) ?? 0) : 0;
  const firstDate = new Date(`${overview.period.start}T00:00:00`);
  firstDate.setDate(firstDate.getDate() + result.firstDay);

  const soldShareNow = hour && hour.actual > 0 ? hour.rescued / hour.actual : 0;
  const resultLabel = period.id === "today" ? `hoje até ${hh(t)}` : period.id === "year" ? "2026 até hoje" : `últimos ${period.days} dias`;

  return (
    <div className="sw-central">
      <header className="sw-central__head">
        <div className="sw-central__title">
          <h1>Central de operação</h1>
          <span className="muted">
            Brasil · {ctx.conjuntos.length} parques · {ctx.data.clients.length} clientes ({power(overview.flexMw)})
          </span>
        </div>
        <div className="sw-models" aria-label="Previsões ao vivo">
          {ENGINE_ORDER.map((name) => {
            const e = overview.forecasts[name];
            const s = liveScore(ctx, name);
            return (
              <button
                key={name}
                className={s.ok ? "ok" : "warn"}
                onClick={() => ctx.go({ screen: "previsoes", parkId: null })}
                title={`${e.label}: véspera ${s.dayAhead !== null ? percent(s.dayAhead, 0) : "—"} → atualizada ${s.updated !== null ? percent(s.updated, 0) : "—"} · metas ${percent(e.targets.dayAhead, 1)} / ${percent(e.targets.nextHour, 1)}`}
              >
                <i aria-hidden />
                {MODEL_SHORT[name]} <b>{s.updated !== null ? percent(s.updated, 0) : "—"}</b>
              </button>
            );
          })}
        </div>
      </header>

      <div className="sw-now" role="status" aria-label={`Agora, ${hh(t)}`}>
        <span className="sw-now__clock">
          <i className="sw-live-dot" aria-hidden /> {hh(t)}
        </span>
        <span>
          <em>Sobra</em> <b>{hour ? energy(hour.actual) : "—"}</b>
        </span>
        <span>
          <em>Vendida</em> <b className="ok">{hour ? energy(hour.rescued) : "—"}</b> <small>{hour && hour.actual > 0 ? percent(soldShareNow, 0) : ""}</small>
        </span>
        <span>
          <em>Sem comprador</em> <b className={unsoldNow > 0 ? "warn" : ""}>{energy(unsoldNow)}</b>
        </span>
        <span>
          <em>Travas de rede</em> <b className={hour?.urgent.length ? "crit" : ""}>{hour?.urgent.length ?? 0}</b> <small>{ctx.counts.locked} parques</small>
        </span>
        <span>
          <em>Próxima hora</em> <b>{next ? energy(next.updated) : "—"}</b> <small>{next ? `${energy(nextSold)} contratada` : ""}</small>
        </span>
        <span className={pending ? "sw-now__todo" : ""}>
          <em>Para decidir</em> <b className={pending ? "warn" : ""}>{pending}</b>
        </span>
      </div>

      <div className="sw-central__body">
        <div className="sw-central__main">
          <section className="sw-panel">
            <header className="sw-panel__head">
              <h2>Sobra hora a hora · hoje e amanhã</h2>
              <HorizonLegend />
            </header>
            <HorizonChart rows={[...ctx.dayRows, ...ctx.tomorrowRows]} now={t} committed={committed} live={ctx.liveSurplus} width={960} height={120} />
            <OutlookTable ctx={ctx} days={days} />
          </section>

          <section className="sw-panel">
            <header className="sw-panel__head">
              <h2>Parques agora</h2>
              <button className="sw-link" onClick={() => ctx.go({ screen: "parques", parkId: null })}>
                lista completa →
              </button>
            </header>
            <div className="sw-parks-now">
              <table className="sw-grid">
                <thead>
                  <tr>
                    <th>estado</th>
                    <th>parque</th>
                    <th className="num">corte</th>
                    <th className="num">vendido</th>
                    <th>ação</th>
                  </tr>
                </thead>
                <tbody>
                  {top.length === 0 && (
                    <tr>
                      <td colSpan={5} className="sw-empty">
                        Nenhum parque com sobra nesta hora.
                      </td>
                    </tr>
                  )}
                  {top.map((s) => (
                    <tr key={s.id} onClick={() => ctx.go({ screen: "parque", parkId: s.id })} className="sw-grid__link">
                      <td>
                        <StatePill state={s.state} />
                      </td>
                      <td className="sw-grid__name">{ctx.parkName(s.id)}</td>
                      <td className="num">{energy(s.cut)}</td>
                      <td className="num ok">{energy(s.rescued)}</td>
                      <td className="sw-grid__why" title={`${ctx.advice.get(s.id)?.action ?? ""} · ${ctx.advice.get(s.id)?.summary ?? ""}`}>
                        {ctx.advice.get(s.id)?.action}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ParkBoard ctx={ctx} filter={filter} onFilter={setFilter} />
            </div>
          </section>

          <section className="sw-panel sw-panel--flat">
            <header className="sw-panel__head">
              <h2>
                Resultado · {resultLabel}{" "}
                <span className="muted">{period.id === "today" ? "medido + previsto até 24h" : `${shortDate(firstDate)} → ${shortDate(ctx.date)}`}</span>
              </h2>
              <PeriodSwitch ctx={ctx} />
            </header>
            <div className="sw-summary">
              <span>
                <em>Energia salva</em> <b className="ok">{energy(result.rescued)}</b>{" "}
                <small>{percent(result.surplus ? result.rescued / result.surplus : 0, 0)} da sobra</small>
              </span>
              <span>
                <em>Renda das usinas</em> <b>{money(result.revenue)}</b>
              </span>
              <span>
                <em>Economia das empresas</em> <b>{money(result.savings)}</b>
              </span>
              <span>
                <em>Sem comprador</em> <b className="warn">{energy(Math.max(0, result.surplus - result.rescued))}</b>
              </span>
              <span>
                <em>Corte evitado</em> <b>{result.avoidedHours.toLocaleString("pt-BR")}</b> <small>parque-horas</small>
              </span>
              <button className="sw-link" onClick={() => ctx.go({ screen: "resultado", parkId: null })}>
                detalhes →
              </button>
            </div>
          </section>
        </div>

        <aside className="sw-central__feed" aria-label="Decisões">
          <header className="sw-panel__head">
            <h2>Decisões</h2>
            <span className="sw-label">aprovação ONS simulada</span>
          </header>
          <div className="sw-central__feedbody">
            <DecisionFeed ctx={ctx} logs={logs} />
          </div>
        </aside>
      </div>
    </div>
  );
}

const MODEL_SHORT: Record<(typeof ENGINE_ORDER)[number], string> = { load: "Carga", generation: "Geração", congestion: "Rede", surplus: "Sobra" };

/** The next days as one compact table; a row opens the reasons behind the unsold part and the bottlenecks. */
function OutlookTable({ ctx, days }: { ctx: SoftwareContext; days: DayOutlook[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <table className="sw-grid sw-outlook-grid">
      <thead>
        <tr>
          <th>dia</th>
          <th>situação</th>
          <th className="num">sobra prevista</th>
          <th className="num">já vendida</th>
          <th className="num">sem comprador</th>
          <th className="num">renda prevista</th>
          <th className="num">economia prevista</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {days.map((d) => {
          const title = d.id === "today" ? "Resto de hoje" : d.id === "tomorrow" ? "Amanhã" : "Depois de amanhã";
          const pendingDay = d.status === "pending";
          const isOpen = open === d.id && !pendingDay;
          return (
            <Fragment key={d.id}>
              <tr className={pendingDay ? "muted" : "sw-grid__link"} onClick={() => !pendingDay && setOpen(isOpen ? null : d.id)}>
                <td>
                  <b>{title}</b> <small className="muted">{shortDate(d.date)}</small>
                </td>
                <td>
                  <span className={`sw-tag sw-tag--${d.status}`}>{OUTLOOK_STATUS[d.status]}</span>
                </td>
                {pendingDay ? (
                  <td colSpan={5} className="muted">
                    a previsão de véspera e as ofertas deste dia saem às 20:00
                  </td>
                ) : (
                  <>
                    <td className="num">{energy(d.surplus)}</td>
                    <td className="num ok">
                      {energy(d.sold)} <small>{percent(d.surplus ? d.sold / d.surplus : 0, 0)}</small>
                    </td>
                    <td className={`num${d.unsold > 0 ? " warn" : ""}`}>{energy(d.unsold)}</td>
                    <td className="num">{money(d.revenue)}</td>
                    <td className="num">{money(d.savings)}</td>
                  </>
                )}
                <td className="sw-grid__chev">{pendingDay ? "" : isOpen ? "▾" : "▸"}</td>
              </tr>
              {isOpen && (
                <tr className="sw-grid__detail">
                  <td colSpan={8}>
                    <OutlookDetail ctx={ctx} day={d} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function OutlookDetail({ ctx, day }: { ctx: SoftwareContext; day: DayOutlook }) {
  return (
    <div className="sw-outlook-detail">
      <div>
        <span className="sw-label">{day.status === "indicative" ? "Vendável pelo ritmo de 7 dias" : "Ofertas"}</span>
        <p>
          {day.status === "planned" && <>{day.offers} ofertas publicadas, {day.accepted} com aceite. </>}
          {day.peak && day.peak.mwh > 0 && (
            <>
              Pico às {hh(day.peak.t)} ({energy(day.peak.mwh)}).{" "}
            </>
          )}
          {day.gap && (
            <>
              Às {hh(day.gap.t)} a previsão é {energy(day.gap.forecast)} e só {energy(day.gap.sold)} {day.id === "today" ? "está vendido" : "foi vendido na véspera"}: faltam{" "}
              {power(day.gap.forecast - day.gap.sold)} de clientes nessa hora.{" "}
            </>
          )}
          {day.status === "indicative"
            ? `Nos últimos 7 dias o país vendeu ${percent(day.saleRate, 0)} da sobra; parte dela fica em gargalos que poucos clientes alcançam.`
            : "Durante o dia, reforços e ofertas urgentes ainda podem vender parte; o resto vira sugestão de redução na hora."}
        </p>
      </div>
      {day.bottlenecks.length > 0 && (
        <div>
          <span className="sw-label">Gargalos de rede previstos</span>
          <ul>
            {day.bottlenecks.slice(0, 4).map((b) => (
              <li key={b.pool}>
                <span>{ctx.poolLabel(b.pool)}</span>
                <span className="sw-num">
                  {span(b.from, b.to)} · {energy(b.mwh)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {day.regions.length > 0 && (
        <div>
          <span className="sw-label">Onde deve sobrar</span>
          <ul>
            {day.regions.map((r) => (
              <li key={r.group}>
                <span>{r.group === "BR" ? "Excesso nacional" : `Rede · ${REGION_NAME[r.group] ?? r.group}`}</span>
                <span className="sw-num">{energy(r.mwh)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
