import { useMemo, useState } from "react";
import { energy, money, power, pricePerMwh } from "../../shared/format";
import { useMonthFile } from "../data/load";
import { KIND_ICON, OFFER_COLOR, OFFER_HINT, OFFER_LABEL, REGION_NAME } from "../data/labels";
import type { MeterFile, Offer, OfferKind } from "../data/types";
import { Meter } from "../charts";
import type { SoftwareContext } from "../context";
import { DAY_AHEAD_ISSUE_HOUR, firstDayOf, periodName, sumDays } from "../ops";
import { Card, PeriodSwitch, shortDate } from "../widgets";

const KINDS: OfferKind[] = ["firm", "extra", "reinforcement", "urgent"];

/**
 * The market of the day: today's and tomorrow's offers, last-minute locks, bottleneck zones and partner
 * companies. Results follow the chosen period (today by default) and stop at the snapshot hour.
 */
export function Market({ ctx }: { ctx: SoftwareContext }) {
  const [kind, setKind] = useState<OfferKind | null>(null);
  const [board, setBoard] = useState<"today" | "tomorrow">("today");
  const { overview, clients, zones } = ctx.data;
  const t = ctx.t;
  const today = Math.floor(t / 24);
  const dayStart = today * 24;
  const firstDay = firstDayOf(ctx.period, today);
  const hourOfDay = t % 24;
  const tomorrowOut = hourOfDay >= DAY_AHEAD_ISSUE_HOUR;
  const meter = useMonthFile<MeterFile>("meter", ctx.month);
  const tomorrowDate = new Date(ctx.date);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);

  // Reinforcements are decided hour by hour: only those already made at the snapshot hour exist.
  const boardOffers = useMemo(() => {
    const list = board === "today"
      ? (ctx.offers ?? []).filter((o) => o.day === ctx.dayKey && (o.kind !== "reinforcement" || dayStart + o.start <= t))
      : tomorrowOut ? (ctx.tomorrowOffers ?? []).filter((o) => o.day === ctx.tomorrowKey && (o.kind === "firm" || o.kind === "extra")) : [];
    return list.filter((o) => !kind || o.kind === kind);
  }, [board, ctx.offers, ctx.dayKey, ctx.tomorrowOffers, ctx.tomorrowKey, tomorrowOut, dayStart, t, kind]);
  const byPool = useMemo(() => {
    const map = new Map<string, Offer[]>();
    for (const o of boardOffers) map.set(o.pool, [...(map.get(o.pool) ?? []), o]);
    return [...map.entries()].sort((a, b) => b[1].reduce((s, o) => s + o.mwh, 0) - a[1].reduce((s, o) => s + o.mwh, 0));
  }, [boardOffers]);

  const locks = ctx.urgent.filter((u) => u.t <= t && u.t >= firstDay * 24).sort((a, b) => b.t - a.t);
  const clientName = new Map(clients.map((c) => [c.id, c.name]));

  const zoneRows = useMemo(() => {
    const measured = ctx.dayRows.filter((r) => r.t <= t);
    return zones
      .map((zone) => {
        const pool = `Z:${zone.id}`;
        let actual = sumDays(zone.daily.actual, firstDay, today);
        let rescued = sumDays(zone.daily.rescued, firstDay, today);
        for (const row of measured) {
          const p = row.pools.find((x) => x[0] === pool);
          if (p) {
            actual += p[1];
            rescued += p[5];
          }
        }
        const now = ctx.hour?.pools.find((x) => x[0] === pool);
        return { zone, actual, rescued, now };
      })
      .filter((z) => z.actual > 0 || (z.now && z.now[1] > 0))
      .sort((a, b) => b.actual - a.actual);
  }, [zones, ctx.dayRows, ctx.hour, firstDay, today, t]);

  const clientRows = useMemo(() => {
    return clients
      .map((c) => {
        let rescued = sumDays(c.daily.rescued, firstDay, today);
        let savings = sumDays(c.daily.savings, firstDay, today);
        const m = meter?.clients[c.id];
        if (m && meter) {
          for (let h = dayStart; h <= t; h++) {
            const i = h - meter.start;
            const got = m.rescued[i] ?? 0;
            rescued += got;
            savings += c.referencePrice * (got + (m.firmShort[i] ?? 0)) - (m.billed[i] ?? 0);
          }
        }
        return { client: c, rescued, savings };
      })
      .sort((a, b) => b.rescued - a.rescued);
  }, [clients, meter, firstDay, today, dayStart, t]);

  return (
    <div className="sw-page sw-market">
      <header className="sw-page__head sw-page__head--row">
        <div className="sw-page__title">
          <h1>Mercado</h1>
          <span className="muted">
            Preço normal de contrato {pricePerMwh(overview.prices.normal)} · sobra firme {pricePerMwh(overview.prices.firm)} · extra e reforço{" "}
            {pricePerMwh(overview.prices.extra)} · gargalo previsto na véspera {pricePerMwh(overview.prices.regional)} (o piso do PLD) · zebra de última hora{" "}
            {pricePerMwh(overview.prices.urgent)}, só para a região.
          </span>
        </div>
        <PeriodSwitch ctx={ctx} />
      </header>
      <div className="sw-market__grid">
        <Card
          title={`Ofertas · ${board === "today" ? "hoje" : `amanhã ${shortDate(tomorrowDate)}`} · ${boardOffers.length}`}
          className="sw-market__gantt"
          action={
            <div className="sw-toolbar__chips">
              <div className="sw-period">
                <button className={board === "today" ? "on" : ""} onClick={() => setBoard("today")}>Hoje</button>
                <button className={board === "tomorrow" ? "on" : ""} onClick={() => setBoard("tomorrow")}>Amanhã</button>
              </div>
              {KINDS.map((k) => (
                <button key={k} className={`sw-chip${kind === k ? " on" : ""}`} style={{ color: OFFER_COLOR[k] }} title={OFFER_HINT[k]} onClick={() => setKind(kind === k ? null : k)}>
                  {OFFER_LABEL[k]}
                </button>
              ))}
            </div>
          }
        >
          {board === "tomorrow" && !tomorrowOut ? (
            <p className="sw-empty">A previsão de véspera e as ofertas de amanhã saem às 20:00.</p>
          ) : byPool.length === 0 ? (
            <p className="sw-empty">Nenhuma oferta {board === "today" ? "hoje" : "para amanhã"}{kind ? ` do tipo ${OFFER_LABEL[kind].toLowerCase()}` : ""}.</p>
          ) : (
            <div className="sw-gantt">
              <div className="sw-gantt__axis">
                <span />
                <div>
                  {[0, 6, 12, 18].map((h) => (
                    <i key={h} style={{ left: `${(h / 24) * 100}%` }}>{h}h</i>
                  ))}
                  {board === "today" && <b style={{ left: `${((hourOfDay + 0.5) / 24) * 100}%` }} />}
                </div>
              </div>
              {byPool.slice(0, 24).map(([pool, list]) => (
                <div key={pool} className="sw-gantt__row">
                  <span title={ctx.poolLabel(pool)}>{ctx.poolLabel(pool)}</span>
                  <div>
                    {list.map((o) => (
                      <i
                        key={o.id}
                        className={o.accepted.length ? "" : "empty"}
                        style={{ left: `${(o.start / 24) * 100}%`, width: `${((o.end - o.start) / 24) * 100}%`, background: OFFER_COLOR[o.kind] }}
                        title={`${OFFER_LABEL[o.kind]} ${o.start}h–${o.end}h · ${energy(o.mwh)} · ${pricePerMwh(o.priceShare * (overview.referencePrices[pool.startsWith("R:") ? pool.slice(2) : "NE"] ?? 150))} · ${o.accepted.length ? o.accepted.map((a) => `${clientName.get(a.client) ?? a.client} ${a.mw} MW`).join(", ") : "sem aceite"}`}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title={`Travas sem previsão · ${periodName(ctx.period)} · ${locks.length}`} className="sw-market__urgent">
          {locks.length === 0 ? (
            <p className="sw-empty">Nenhuma trava sem previsão no período.</p>
          ) : (
            <table className="sw-table sw-table--compact">
              <thead>
                <tr><th>Quando</th><th>Onde</th><th className="num">Duração</th><th className="num">Reação</th><th className="num">Clientes</th></tr>
              </thead>
              <tbody>
                {locks.slice(0, 60).map(({ event, t: et }) => {
                  const ongoing = et + event.hours > t;
                  return (
                    <tr key={`${event.pool}-${et}`}>
                      <td>{event.detectedAt.slice(8, 10)}/{event.detectedAt.slice(5, 7)} {event.detectedAt.slice(11, 16)}</td>
                      <td>{ctx.poolLabel(event.pool)}</td>
                      <td className={`num${ongoing ? " crit" : ""}`}>{ongoing ? `ativa há ${t - et + 1} h` : `${event.hours} h`}</td>
                      <td className="num">{event.reactionMinutes} min</td>
                      <td className="num">{ongoing ? "—" : event.clients.length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>

        <Card title={`Gargalos da rede · ${periodName(ctx.period)}`} className="sw-market__zones">
          <ul className="sw-zones">
            {zoneRows.length === 0 && <li className="sw-empty">Nenhum gargalo com sobra no período.</li>}
            {zoneRows.slice(0, 14).map(({ zone, actual, rescued, now }) => (
              <li key={zone.id}>
                <div>
                  <strong>{zone.line ?? zone.key.toLowerCase()}</strong>
                  <span className="muted">
                    {REGION_NAME[zone.region]} · {zone.conjuntos.length} parques
                    {now && now[1] > 0 ? ` · agora ${energy(now[1])} de sobra, ${now[6]} clientes com ${power(Math.max(0, now[7] - now[8]))} livres` : ""}
                  </span>
                </div>
                <Meter label="Sobra vendida" value={rescued} total={actual} color="#5dffb0" />
              </li>
            ))}
          </ul>
        </Card>

        <Card title={`Empresas parceiras · ${periodName(ctx.period)}`} className="sw-market__clients">
          <table className="sw-table sw-table--compact">
            <thead>
              <tr><th>Empresa</th><th>Tipo</th><th className="num">Flexível</th><th className="num">Energia salva</th><th className="num">Economia</th><th /></tr>
            </thead>
            <tbody>
              {clientRows.map(({ client: c, rescued, savings }) => (
                <tr key={c.id}>
                  <td><strong>{c.name}</strong> <small className="muted">{c.uf}</small></td>
                  <td>{KIND_ICON[c.kind] ?? ""} {c.kind_label}</td>
                  <td className="num">{power(c.flex_mw)}</td>
                  {/* Today's purchases come from the month's meter file (~10 MB): until it arrives, say so rather than "—". */}
                  <td className="num">{rescued > 0 ? energy(rescued) : meter ? "—" : <span className="muted">carregando…</span>}</td>
                  <td className="num ok">{savings > 0 ? money(savings) : meter ? "—" : <span className="muted">carregando…</span>}</td>
                  <td>
                    <a className="sw-link" href={`${import.meta.env.BASE_URL}cliente.html?client=${c.id}&t=${t}`} target="_blank" rel="noreferrer">abrir ↗</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </div>
  );
}
