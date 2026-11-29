import { useMemo } from "react";
import { energy, percent } from "../../lib/format";
import { OFFER_LABEL } from "../../solution/labels";
import { PeriodBars } from "../charts";
import type { SoftwareContext } from "../context";
import { dayLogs, parkTotals, PERIODS, periodResult } from "../ops";
import { Card, PeriodSwitch, ResultTiles, shortDate } from "../widgets";

const KINDS = ["firm", "extra", "reinforcement"] as const;

/** Results of the chosen period (today by default), measured up to the snapshot hour. */
export function Results({ ctx }: { ctx: SoftwareContext }) {
  const { overview } = ctx.data;
  const t = ctx.t;
  const today = Math.floor(t / 24);
  const dayStart = today * 24;
  const period = PERIODS.find((p) => p.id === ctx.period)!;
  const result = useMemo(
    () => periodResult({ period: ctx.period, t, overview, dayRows: ctx.dayRows, offers: ctx.offers, dayKey: ctx.dayKey, urgent: ctx.urgent, live: ctx.liveSurplus }),
    [ctx.period, t, overview, ctx.dayRows, ctx.offers, ctx.dayKey, ctx.urgent, ctx.liveSurplus],
  );
  const logs = useMemo(() => dayLogs(overview, ctx.urgent, result.firstDay, today), [overview, ctx.urgent, result.firstDay, today]);
  const measuredToday = ctx.dayRows.filter((r) => r.t <= t);

  const bars = useMemo(() => {
    if (ctx.period === "today") return measuredToday.map((r) => ({ label: `${r.t % 24}h`, surplus: r.actual, rescued: r.rescued }));
    const todayItem = { label: "hoje", surplus: measuredToday.reduce((s, r) => s + r.actual, 0), rescued: measuredToday.reduce((s, r) => s + r.rescued, 0) };
    return [...[...logs].reverse().map((l) => ({ label: `${l.date.getDate()}/${l.date.getMonth() + 1}`, surplus: l.surplus, rescued: l.rescued })), todayItem];
  }, [ctx.period, logs, measuredToday]);

  const offers = useMemo(
    () =>
      KINDS.map((kind) => {
        const daily = overview.daily.offers[kind];
        let count = 0;
        let accepted = 0;
        let mwh = 0;
        for (let d = result.firstDay; d < today; d++) {
          count += daily.offers[d] ?? 0;
          accepted += daily.accepted[d] ?? 0;
          mwh += daily.mwh[d] ?? 0;
        }
        for (const o of ctx.offers ?? []) {
          if (o.day !== ctx.dayKey || o.kind !== kind || (kind === "reinforcement" && dayStart + o.start > t)) continue;
          count += 1;
          accepted += Number(o.accepted.length > 0);
          mwh += o.mwh;
        }
        return { kind, count, accepted, mwh };
      }),
    [overview, result.firstDay, today, ctx.offers, ctx.dayKey, dayStart, t],
  );

  const topParks = useMemo(
    () => [...parkTotals(ctx.parks, ctx.parkRows, result.firstDay, t).entries()].map(([id, v]) => ({ id, ...v })).filter((p) => p.rescued > 0).sort((a, b) => b.rescued - a.rescued).slice(0, 12),
    [ctx.parks, ctx.parkRows, result.firstDay, t],
  );

  const firstDate = logs.length ? logs[logs.length - 1]!.date : ctx.date;

  return (
    <div className="sw-page">
      <header className="sw-page__head sw-page__head--row">
        <div>
          <h1>Resultado</h1>
          <span className="muted">
            {period.id === "today" ? `Hoje, medido até ${String(t % 24).padStart(2, "0")}:00.` : `${shortDate(firstDate)} até hoje ${String(t % 24).padStart(2, "0")}:00.`} Dados reais do ONS, mercado simulado com{" "}
            {(overview.flexMw / 1000).toLocaleString("pt-BR")} GW de clientes flexíveis.
          </span>
        </div>
        <PeriodSwitch ctx={ctx} />
      </header>
      <ResultTiles result={result} todayOnly={period.id === "today"} />
      <div className="sw-results__grid">
        <Card title={period.id === "today" ? "Sobra e venda, hora a hora" : "Sobra e venda, dia a dia"}>
          <PeriodBars items={bars} width={640} />
        </Card>
        <Card title="Ofertas no período">
          <table className="sw-table sw-table--compact">
            <thead>
              <tr><th>Tipo</th><th className="num">Ofertas</th><th className="num">Com aceite</th><th className="num">Energia ofertada</th></tr>
            </thead>
            <tbody>
              {offers.map((row) => (
                <tr key={row.kind}>
                  <td>{OFFER_LABEL[row.kind]}</td>
                  <td className="num">{row.count.toLocaleString("pt-BR")}</td>
                  <td className="num">{row.accepted.toLocaleString("pt-BR")}</td>
                  <td className="num">{energy(row.mwh)}</td>
                </tr>
              ))}
              <tr>
                <td>{OFFER_LABEL.urgent}</td>
                <td className="num">{result.urgent.toLocaleString("pt-BR")}</td>
                <td className="num" colSpan={2}>travas sem previsão atendidas</td>
              </tr>
            </tbody>
          </table>
        </Card>
        <Card title="Parques que mais venderam no período">
          <ol className="sw-rank">
            {topParks.length === 0 && <li className="sw-empty">Nenhum parque vendeu sobra no período.</li>}
            {topParks.map((p) => (
              <li key={p.id}>
                <button className="sw-link" onClick={() => ctx.go({ screen: "parque", parkId: p.id })}>{ctx.parkName(p.id)}</button>
                <span className="sw-num ok">{energy(p.rescued)}</span>
                <span className="sw-num muted">{p.cut ? percent(Math.min(1, p.rescued / p.cut), 0) : "—"}</span>
              </li>
            ))}
          </ol>
        </Card>
      </div>
    </div>
  );
}
