import { useMemo } from "react";
import { energy, percent, power, pricePerMwh } from "../../lib/format";
import { useParkSeries } from "../../solution/data";
import { OFFER_COLOR, OFFER_LABEL, REGION_NAME } from "../../solution/labels";
import { ParkTimeline, PeriodBars, type TimelinePoint } from "../charts";
import type { SoftwareContext } from "../context";
import { DAY_AHEAD_ISSUE_HOUR, firstDayOf, liveUpdate, periodName } from "../ops";
import { Card, Kpi, PeriodSwitch, shortDate, StatePill } from "../widgets";
const WINDOW_BACK = 24;
const WINDOW_AHEAD = 24;

/**
 * One park: now, the next hours and tomorrow (once the day-ahead is out), the suggested action, and the
 * results of the chosen period (today by default). Nothing after the snapshot hour is read as measured.
 */
export function Park({ ctx, id }: { ctx: SoftwareContext; id: string }) {
  const park = ctx.conjuntoById.get(id);
  const series = useParkSeries(park ? id : null);
  const now = ctx.statuses.get(id);
  const summary = ctx.parks?.parks[id];
  const today = Math.floor(ctx.t / 24);
  const firstDay = firstDayOf(ctx.period, today);
  const parkIndex = ctx.parks?.ids.indexOf(id) ?? -1;

  // Period: closed days from the daily totals, today hour by hour up to now.
  const period = useMemo(() => {
    const todayHours: { t: number; cut: number; rescued: number }[] = [];
    for (let h = today * 24; h <= ctx.t; h++) {
      const row = ctx.parkRows.get(h)?.find((r) => r[1] === parkIndex);
      todayHours.push({ t: h, cut: row ? row[2] + row[3] : 0, rescued: row ? Math.min(row[4], row[2] + row[3]) : 0 });
    }
    const days = [];
    for (let d = firstDay; d < today; d++) days.push({ d, cut: summary?.daily.cut[d] ?? 0, rescued: summary?.daily.rescued[d] ?? 0 });
    const cut = days.reduce((s, x) => s + x.cut, 0) + todayHours.reduce((s, x) => s + x.cut, 0);
    const rescued = days.reduce((s, x) => s + x.rescued, 0) + todayHours.reduce((s, x) => s + x.rescued, 0);
    let err = 0;
    let pot = 0;
    for (let h = firstDay * 24; h <= ctx.t; h++) {
      const p = series?.pot[h];
      const f = series?.potFc[h];
      if (p == null || f == null) continue;
      err += Math.abs(p - f);
      pot += p;
    }
    const start = new Date(`${ctx.data.overview.period.start}T00:00:00`);
    const bars = ctx.period === "today"
      ? todayHours.map((x) => ({ label: `${x.t % 24}h`, surplus: x.cut, rescued: x.rescued }))
      : [
          ...days.map((x) => {
            const date = new Date(start);
            date.setDate(date.getDate() + x.d);
            return { label: `${date.getDate()}/${date.getMonth() + 1}`, surplus: x.cut, rescued: x.rescued };
          }),
          { label: "hoje", surplus: todayHours.reduce((s, x) => s + x.cut, 0), rescued: todayHours.reduce((s, x) => s + x.rescued, 0) },
        ];
    return { cut, rescued, acc: pot > 0 ? 1 - err / pot : null, bars };
  }, [ctx.period, ctx.parkRows, ctx.t, ctx.data.overview.period.start, firstDay, today, parkIndex, summary, series]);

  // Tomorrow: the day-ahead forecast of what the park can generate, once issued at 20:00.
  const tomorrowPot = useMemo(() => {
    if (!series || ctx.t % 24 < DAY_AHEAD_ISSUE_HOUR) return null;
    let total = 0;
    for (let h = (today + 1) * 24; h < (today + 2) * 24; h++) total += series.potFc[h] ?? 0;
    return total;
  }, [series, ctx.t, today]);

  // Day-ahead forecast as published at the snapshot (tomorrow's only after 20:00), and the live forecast of the
  // next hours: the park's last measured error carried forward by the generation agent's rule.
  const lastPublished = ctx.t % 24 >= DAY_AHEAD_ISSUE_HOUR ? (today + 2) * 24 - 1 : (today + 1) * 24 - 1;
  const live = useMemo(() => {
    const agent = ctx.live?.agents.generation;
    return series && agent ? liveUpdate(series.pot, series.potFc.slice(0, lastPublished + 1), ctx.t, agent) : new Map<number, number>();
  }, [series, ctx.live, ctx.t, lastPublished]);
  const points = useMemo<TimelinePoint[]>(() => {
    const out: TimelinePoint[] = [];
    for (let t = ctx.t - WINDOW_BACK; t <= ctx.t + WINDOW_AHEAD; t++) {
      const row = ctx.parkRows.get(t)?.find((r) => ctx.parks?.ids[r[1]] === id);
      const potFc = t <= lastPublished ? series?.potFc[t] ?? null : null;
      out.push({ t, pot: t <= ctx.t ? series?.pot[t] ?? null : null, potFc, live: live.get(t) ?? null, cut: row ? row[2] + row[3] : 0, rescued: row?.[4] ?? 0 });
    }
    return out;
  }, [ctx.t, ctx.parkRows, ctx.parks, id, series, live, lastPublished]);

  if (!park || !now) {
    return (
      <div className="sw-page">
        <p className="sw-empty">Parque não encontrado.</p>
        <button className="btn btn--ghost" onClick={() => ctx.go({ screen: "parques", parkId: null })}>← Parques</button>
      </div>
    );
  }

  const potNow = series?.pot[ctx.t] ?? null;
  const fcNow = series?.potFc[ctx.t] ?? null;
  // The same suggestion appears in the Central feed grouped by pool: answering either answers both.
  const advice = ctx.advice.get(id);
  const group = ctx.feed.find((item) => item.kind === "reduce" && item.parkIds?.includes(id));
  const decisionId = group?.id ?? `park:${id}:${ctx.t}`;
  const decision = ctx.decisions.get(decisionId);
  const reference = ctx.data.overview.referencePrices[park.region] ?? 150;
  const parkOffers = (ctx.offers ?? []).filter((o) => o.day === ctx.dayKey && now.pools.includes(o.pool) && (o.kind !== "reinforcement" || today * 24 + o.start <= ctx.t)).sort((a, b) => a.start - b.start);
  const tomorrowOffers = (ctx.tomorrowOffers ?? []).filter((o) => o.day === ctx.tomorrowKey && now.pools.includes(o.pool) && (o.kind === "firm" || o.kind === "extra")).sort((a, b) => a.start - b.start);
  const tomorrowDate = new Date(ctx.date);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const hourOfDay = ctx.t % 24;

  return (
    <div className="sw-page sw-park">
      <header className="sw-page__head sw-page__head--row">
        <div className="sw-page__title">
          <button className="sw-link" onClick={() => ctx.go({ screen: "parques", parkId: null })}>← Parques</button>
          <h1>{park.name}</h1>
          <span className="muted">
            {park.uf} · {REGION_NAME[park.region]} · {park.source === "wind" ? "Eólica" : "Solar"} · {park.operator} · {Math.round(park.capacityMw).toLocaleString("pt-BR")} MW
          </span>
          <StatePill state={now.state} />
        </div>
        <PeriodSwitch ctx={ctx} />
      </header>

      <div className="sw-strip">
        <Kpi
          label="Pode gerar agora"
          value={potNow === null ? "—" : energy(potNow)}
          sub={[fcNow === null ? "" : `véspera ${energy(fcNow)}`, live.has(ctx.t + 1) ? `próxima hora ${energy(live.get(ctx.t + 1)!)}` : ""].filter(Boolean).join(" · ")}
          tone="info"
        />
        <Kpi label="Gerando" value={potNow === null ? "—" : energy(Math.max(0, potNow - now.cut))} />
        <Kpi label="Corte agora" value={energy(now.cut)} sub={now.cut ? `ENE ${energy(now.cutEne)} · rede ${energy(now.cutGrid)}` : "sem corte"} tone={now.cut ? "warn" : undefined} />
        <Kpi label="Vendido agora" value={energy(now.rescued)} sub={now.cut ? `${percent(now.rescued / now.cut, 0)} do corte` : ""} tone="ok" />
        <Kpi
          label="Limite agora"
          value={now.limit === null ? "sem limite" : power(now.limit)}
          sub={now.onsLimit === null ? "o ONS não restringiu nesta hora" : `ONS sem software: ${power(now.onsLimit)}`}
          tone={now.limit === null ? undefined : "warn"}
        />
        <Kpi label={`Vendido · ${periodName(ctx.period)}`} value={period.cut ? percent(period.rescued / period.cut, 0) : "—"} sub={`${energy(period.rescued)} de ${energy(period.cut)} cortados`} tone="ok" />
        <Kpi label={`Acerto da previsão · ${periodName(ctx.period)}`} value={period.acc === null ? "—" : percent(period.acc, 0)} sub="geração possível na véspera · meta 70%" tone={period.acc === null ? undefined : period.acc >= 0.7 ? "ok" : "warn"} />
        <Kpi label={`Amanhã · ${shortDate(tomorrowDate)}`} value={tomorrowPot === null ? "—" : energy(tomorrowPot)} sub={tomorrowPot === null ? "previsão sai às 20:00" : "geração possível prevista na véspera"} tone="info" />
      </div>

      <div className="sw-park__grid">
        <Card title="Últimas 24 h e próximas 24 h" className="sw-park__timeline" action={
          <div className="sol-legend">
            <span><i className="sw-sw sw-sw--gen" /> gerado</span>
            <span><i className="sw-sw sw-sw--cut" /> cortado</span>
            <span><i className="sw-sw sw-sw--rescued" /> vendido</span>
            <span><i className="sw-sw sw-sw--fc" /> previsão da véspera</span>
            <span><i className="sw sw--live" /> previsão ao vivo</span>
          </div>
        }>
          {series ? <ParkTimeline points={points} now={ctx.t} /> : <p className="sw-empty">Carregando horas do parque…</p>}
        </Card>

        <Card title="Ação sugerida" className="sw-park__action">
          {advice && (
            <div className="sw-suggest">
              <strong>{advice.action}</strong>
              <h3 className="sw-label">Por quê</h3>
              <ul className="sw-why">
                {advice.why.map((line) => <li key={line}>{line}</li>)}
              </ul>
              {now.needsReduction &&
                (decision ? (
                  <span className={`sw-feed__decision ${decision}`}>{decision === "approved" ? "✓ aprovada pelo ONS" : "✕ recusada pelo ONS"} · simulado</span>
                ) : (
                  <div className="sw-feed__actions">
                    <button className="btn btn--primary" onClick={() => ctx.decide(decisionId, "approved")}>Aprovar redução</button>
                    <button className="btn btn--ghost" onClick={() => ctx.decide(decisionId, "rejected")}>Recusar</button>
                  </div>
                ))}
            </div>
          )}
          <h3 className="sw-label sw-gap">Onde a sobra deste parque é vendida</h3>
          <ul className="sw-pools">
            {now.pools.map((pool) => (
              <li key={pool}>
                <button className="sw-link" onClick={() => ctx.go({ screen: "mercado", parkId: null })}>{ctx.poolLabel(pool)}</button>
              </li>
            ))}
          </ul>
        </Card>

        <Card title="Ofertas que incluem este parque" className="sw-park__offers">
          <h3 className="sw-label">Hoje</h3>
          {parkOffers.length === 0 ? (
            <p className="sw-empty">Nenhuma oferta hoje nos mercados deste parque.</p>
          ) : (
            <ul className="sw-offers">
              {parkOffers.slice(0, 12).map((o) => (
                <li key={o.id} className={hourOfDay >= o.start && hourOfDay < o.end ? "live" : ""} style={{ borderColor: OFFER_COLOR[o.kind] }}>
                  <span style={{ color: OFFER_COLOR[o.kind] }}>{OFFER_LABEL[o.kind]}</span>
                  <span>{String(o.start).padStart(2, "0")}h–{String(o.end).padStart(2, "0")}h</span>
                  <span>{energy(o.mwh)}</span>
                  <span>{pricePerMwh(o.priceShare * reference)}</span>
                  <span className="muted">{o.accepted.length ? `${o.accepted.length} cliente(s)` : "sem aceite"}</span>
                </li>
              ))}
            </ul>
          )}
          <h3 className="sw-label sw-gap">Amanhã · {shortDate(tomorrowDate)}</h3>
          {ctx.t % 24 < DAY_AHEAD_ISSUE_HOUR ? (
            <p className="sw-empty">As ofertas de amanhã saem às 20:00.</p>
          ) : tomorrowOffers.length === 0 ? (
            <p className="sw-empty">Nenhuma sobra prevista para amanhã nos mercados deste parque.</p>
          ) : (
            <ul className="sw-offers">
              {tomorrowOffers.slice(0, 8).map((o) => (
                <li key={o.id} style={{ borderColor: OFFER_COLOR[o.kind] }}>
                  <span style={{ color: OFFER_COLOR[o.kind] }}>{OFFER_LABEL[o.kind]}</span>
                  <span>{String(o.start).padStart(2, "0")}h–{String(o.end).padStart(2, "0")}h</span>
                  <span>{energy(o.mwh)}</span>
                  <span>{pricePerMwh(o.priceShare * reference)}</span>
                  <span className="muted">{o.accepted.length ? `${o.accepted.length} cliente(s)` : "sem aceite"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={`Corte e venda · ${periodName(ctx.period)}`} className="sw-park__monthly">
          <PeriodBars items={period.bars} width={560} height={110} />
          <h3 className="sw-label sw-gap">Restrições mais frequentes (ONS)</h3>
          <ul className="sw-restrictions">
            {park.topRestrictions.slice(0, 3).map((r) => (
              <li key={r.description}>
                <span>{r.description}</span>
              </li>
            ))}
            {park.topRestrictions.length === 0 && <li className="muted">Sem texto de restrição publicado.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}
