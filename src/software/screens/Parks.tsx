import { useMemo, useState } from "react";
import { energy, percent } from "../../lib/format";
import { REGION_NAME } from "../../solution/labels";
import type { SoftwareContext } from "../context";
import { STATE_META, STATE_ORDER, bySeverity, type ParkState } from "../model";
import { firstDayOf, parkTotals, periodName } from "../ops";
import { PeriodSwitch, StatePill } from "../widgets";

type Sort = "severity" | "rescued" | "capacity" | "name";

/** All parks in one table: search, filter by state, source and region, sorted by what needs attention. */
export function Parks({ ctx }: { ctx: SoftwareContext }) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<ParkState | null>(null);
  const [source, setSource] = useState<"all" | "wind" | "solar">("all");
  const [region, setRegion] = useState<string>("all");
  const [sort, setSort] = useState<Sort>("severity");
  const totals = useMemo(() => parkTotals(ctx.parks, ctx.parkRows, firstDayOf(ctx.period, Math.floor(ctx.t / 24)), ctx.t), [ctx.parks, ctx.parkRows, ctx.period, ctx.t]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = ctx.conjuntos
      .filter((c) => (source === "all" || c.source === source) && (region === "all" || c.region === region))
      .filter((c) => !q || `${c.name} ${c.uf} ${c.operator}`.toLowerCase().includes(q))
      .map((c) => {
        const now = ctx.statuses.get(c.id)!;
        const period = totals.get(c.id) ?? { cut: 0, rescued: 0 };
        return { park: c, now, cut: period.cut, rescued: period.rescued };
      })
      .filter((r) => !state || r.now.state === state);
    const order: Record<Sort, (a: (typeof list)[number], b: (typeof list)[number]) => number> = {
      severity: (a, b) => bySeverity(a.now, b.now) || b.cut - a.cut,
      rescued: (a, b) => b.rescued - a.rescued,
      capacity: (a, b) => b.park.capacityMw - a.park.capacityMw,
      name: (a, b) => a.park.name.localeCompare(b.park.name, "pt-BR"),
    };
    return list.sort(order[sort]);
  }, [ctx.conjuntos, ctx.statuses, totals, query, source, region, state, sort]);

  return (
    <div className="sw-page">
      <header className="sw-page__head sw-page__head--row">
        <div className="sw-page__title">
          <h1>Parques</h1>
          <span className="muted">{rows.length} de {ctx.conjuntos.length} conjuntos eólicos e solares · estado desta hora, totais de {periodName(ctx.period)}</span>
        </div>
        <PeriodSwitch ctx={ctx} />
      </header>
      <div className="sw-toolbar">
        <input className="sw-search" placeholder="Buscar parque, UF ou operador" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Buscar parque" />
        <select value={source} onChange={(e) => setSource(e.target.value as typeof source)} aria-label="Fonte">
          <option value="all">Todas as fontes</option>
          <option value="wind">Eólica</option>
          <option value="solar">Solar</option>
        </select>
        <select value={region} onChange={(e) => setRegion(e.target.value)} aria-label="Região">
          <option value="all">Todas as regiões</option>
          {Object.entries(REGION_NAME).map(([id, name]) => (
            <option key={id} value={id}>{name}</option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Ordenar">
          <option value="severity">Ordenar: precisa de atenção</option>
          <option value="rescued">Ordenar: vendido no período</option>
          <option value="capacity">Ordenar: capacidade</option>
          <option value="name">Ordenar: nome</option>
        </select>
        <div className="sw-toolbar__chips">
          {STATE_ORDER.map((s) => (
            <button key={s} className={`sw-chip sw-chip--${s}${state === s ? " on" : ""}`} onClick={() => setState(state === s ? null : s)}>
              {STATE_META[s].glyph} {STATE_META[s].label} <b>{ctx.counts[s]}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="sw-table-wrap">
        <table className="sw-table">
          <thead>
            <tr>
              <th>Parque</th>
              <th>Região</th>
              <th>Fonte</th>
              <th className="num">Capacidade</th>
              <th>Estado agora</th>
              <th>Sugestão e motivo</th>
              <th className="num">Corte agora</th>
              <th className="num">Vendido agora</th>
              <th className="num">Corte · {periodName(ctx.period)}</th>
              <th className="num">Vendido · {periodName(ctx.period)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ park, now, cut, rescued }) => (
              <tr key={park.id} onClick={() => ctx.go({ screen: "parque", parkId: park.id })} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && ctx.go({ screen: "parque", parkId: park.id })}>
                <td>
                  <strong>{park.name}</strong>
                  <small className="muted"> {park.uf}</small>
                </td>
                <td>{park.region}</td>
                <td>{park.source === "wind" ? "Eólica" : "Solar"}</td>
                <td className="num">{Math.round(park.capacityMw).toLocaleString("pt-BR")} MW</td>
                <td><StatePill state={now.state} /></td>
                <td className="sw-why-cell" title={ctx.advice.get(park.id)?.why.join("\n")}>
                  {now.state === "normal" ? <span className="muted">—</span> : <>{ctx.advice.get(park.id)?.action}<small className="muted">{ctx.advice.get(park.id)?.summary}</small></>}
                </td>
                <td className="num">{now.cut ? energy(now.cut) : "—"}</td>
                <td className="num ok">{now.rescued ? energy(now.rescued) : "—"}</td>
                <td className="num">{cut > 0 ? energy(cut) : "—"}</td>
                <td className="num">{cut > 0 ? `${energy(rescued)} · ${percent(rescued / cut, 0)}` : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
