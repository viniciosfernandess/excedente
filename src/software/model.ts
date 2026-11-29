/**
 * Pure logic of the ONS control software: per-park status at an hour and the decisions feed.
 * Everything is derived from the replay files; nothing here touches React.
 */
import type { Conjunto } from "../types";
import { energy, percent, power } from "../lib/format";
import type { HourRow, Offer, OfferKind, ParksFile, ParksMonthFile, PoolRow, UrgentEvent } from "../solution/types";

export type ParkState = "locked" | "reduce" | "selling" | "forecast" | "normal";

export const STATE_META: Record<ParkState, { label: string; glyph: string; hint: string }> = {
  locked: { label: "Travado", glyph: "●", hint: "A rede travou sem previsão: oferta urgente na região" },
  reduce: { label: "Reduzir", glyph: "▲", hint: "Sobra sem comprador nesta hora: sugerir limite de geração (MW)" },
  selling: { label: "Vendendo", glyph: "■", hint: "A sobra do parque está sendo vendida" },
  forecast: { label: "Sobra prevista", glyph: "◇", hint: "O gargalo do parque deve travar na próxima hora" },
  normal: { label: "Normal", glyph: "○", hint: "Gerando tudo o que pode" },
};

export const STATE_ORDER: ParkState[] = ["locked", "reduce", "selling", "forecast", "normal"];

export interface ParkNow {
  id: string;
  state: ParkState;
  cutEne: number;
  cutGrid: number;
  cut: number;
  rescued: number;
  unsold: number;
  /** Energy without a buyer above the noise floor: the park enters a reduction suggestion, whatever its state. */
  needsReduction: boolean;
  /** What the park could generate this hour (MWh ≈ average MW), when it had curtailment. */
  pot: number | null;
  /** Setpoint the software suggests: generate up to this (MW) — potential minus what has no buyer. */
  limit: number | null;
  /** Limit the ONS actually imposed this hour without the software (MW) and minutes under restriction. */
  onsLimit: number | null;
  minutes: number;
  pools: string[];
}

/** Rows of a parks month file indexed by hour. */
export function indexParksMonth(file: ParksMonthFile | null): Map<number, ParksMonthFile["rows"]> {
  const byT = new Map<number, ParksMonthFile["rows"]>();
  if (!file) return byT;
  for (const row of file.rows) {
    const list = byT.get(row[0]);
    if (list) list.push(row);
    else byT.set(row[0], [row]);
  }
  return byT;
}

/** Pools a park belongs to in a month: national, its subsystem and, if any, its local bottleneck. */
export function poolsOf(park: Conjunto, parks: ParksFile | null, month: string): string[] {
  const local = parks?.parks[park.id]?.localPool[month];
  return ["BR", `R:${park.region}`, ...(local ? [local] : [])];
}

const MIN_EVENT_MWH = 10;

export function parkStatuses(
  conjuntos: Conjunto[],
  parks: ParksFile | null,
  month: string,
  rows: ParksMonthFile["rows"] | undefined,
  hour: HourRow | null,
  next: HourRow | null,
): Map<string, ParkNow> {
  const byIndex = new Map<string, ParksMonthFile["rows"][number]>();
  if (parks && rows) for (const row of rows) byIndex.set(parks.ids[row[1]]!, row);
  const urgent = new Set(hour?.urgent ?? []);
  const nextLocked = new Set((next?.pools ?? []).filter((p) => p[0].length > 2 && Math.max(p[2], p[4]) >= MIN_EVENT_MWH).map((p) => p[0]));
  const out = new Map<string, ParkNow>();
  for (const park of conjuntos) {
    const row = byIndex.get(park.id);
    const cutEne = row?.[2] ?? 0;
    const cutGrid = row?.[3] ?? 0;
    const cut = cutEne + cutGrid;
    const rescued = Math.min(cut, row?.[4] ?? 0);
    const unsold = Math.max(0, cut - rescued);
    const pools = poolsOf(park, parks, month);
    const local = pools[2];
    const needsReduction = unsold >= Math.max(1, 0.005 * park.capacityMw);
    const pot = row ? row[5] : null;
    const onsLimit = row && row[6] >= 0 ? row[6] : null;
    let state: ParkState = "normal";
    if (cutGrid > 0 && pools.some((p) => p !== "BR" && urgent.has(p))) state = "locked";
    else if (needsReduction) state = "reduce";
    else if (rescued > 0) state = "selling";
    else if (local && nextLocked.has(local)) state = "forecast";
    out.set(park.id, {
      id: park.id, state, cutEne, cutGrid, cut, rescued, unsold, needsReduction, pools,
      pot, limit: pot === null ? null : Math.max(0, pot - unsold), onsLimit, minutes: row?.[7] ?? 0,
    });
  }
  return out;
}

export function countStates(statuses: Map<string, ParkNow>): Record<ParkState, number> {
  const counts: Record<ParkState, number> = { locked: 0, reduce: 0, selling: 0, forecast: 0, normal: 0 };
  for (const s of statuses.values()) counts[s.state] += 1;
  return counts;
}

/** Most urgent first, then the most energy without a buyer. */
export function bySeverity(a: ParkNow, b: ParkNow): number {
  return STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || b.unsold - a.unsold || b.cut - a.cut;
}

// ---------------------------------------------------------------- decisions feed

export type FeedKind = "reduce" | "urgent" | "reinforcement" | "dayahead" | "revision";

export interface FeedItem {
  id: string;
  /** Replay hour the item happened at. */
  t: number;
  kind: FeedKind;
  title: string;
  detail: string;
  /** Why the software did or suggests this, one fact per line. */
  why: string[];
  pool?: string;
  parkIds?: string[];
  /** Reductions: per park, largest first: [id, energy without a buyer, suggested limit in MW]. */
  parkUnsold?: [string, number, number | null][];
  mwh?: number;
  actionable?: boolean;
}

export const FEED_META: Record<FeedKind, { label: string; glyph: string }> = {
  reduce: { label: "Redução", glyph: "▲" },
  urgent: { label: "Urgente", glyph: "●" },
  reinforcement: { label: "Reforço", glyph: "◆" },
  dayahead: { label: "Ofertas D-1", glyph: "■" },
  revision: { label: "Previsão", glyph: "↯" },
};

export function hourIndex(start: string, iso: string): number {
  const base = Date.parse(`${start}T00:00:00`);
  return Math.round((Date.parse(iso.replace(" ", "T")) - base) / 3_600_000);
}

const hh = (t: number) => `${String(((t % 24) + 24) % 24).padStart(2, "0")}h`;

interface FeedInput {
  t: number;
  dayKey: string;
  tomorrowKey: string;
  dayRows: HourRow[];
  hour: HourRow | null;
  offers: Offer[] | null;
  tomorrowOffers: Offer[] | null;
  tomorrowRows: HourRow[];
  urgent: { event: UrgentEvent; t: number }[];
  statuses: Map<string, ParkNow>;
  priceShares: Record<OfferKind, number>;
  poolLabel: (pool: string) => string;
  parkName: (id: string) => string;
}

function poolRow(row: HourRow | null | undefined, pool: string): PoolRow | undefined {
  return row?.pools.find((p) => p[0] === pool);
}

/** Why a pool has energy without a buyer this hour: who can reach it and how much of their flexibility is in use. */
function reduceWhy(pool: string, row: PoolRow | undefined, committed: number, offers: Offer[], unsold: number, input: FeedInput): string[] {
  const label = input.poolLabel(pool);
  const why: string[] = [];
  if (row) {
    const [, actual, , , , rescued, clients, flex, inUse] = row;
    why.push(`Sobra agora em ${label}: ${energy(actual)}. Vendido: ${energy(rescued)} (${percent(actual ? rescued / actual : 0, 0)}).`);
    if (clients === 0) why.push("Nenhum cliente parceiro alcança este ponto da rede: a energia não tem para onde ir.");
    const who = clients === 1 ? "O único cliente que alcança este ponto" : `Os ${clients} clientes que alcançam este ponto`;
    if (inUse >= 0.95 * flex) why.push(`${who} já ${clients === 1 ? "usa" : "usam"} ${power(inUse)} de ${power(flex)} flexíveis: não sobra demanda.`);
    else if (flex - inUse < unsold) why.push(`${who} ${clients === 1 ? "tem" : "têm"} só ${power(flex - inUse)} livres, menos do que a sobra sem comprador (${energy(unsold)}): falta demanda aqui.`);
    else why.push(`${who} ${clients === 1 ? "tem" : "têm"} ${power(flex - inUse)} livres, mas não ${clients === 1 ? "aceitou" : "aceitaram"} a oferta desta hora (preço acima do teto ou sem compra intradiária).`);
  }
  const published = offers.length;
  if (published) {
    why.push(`Hoje, neste ponto: ${published} oferta(s) publicada(s), ${offers.filter((o) => o.accepted.length).length} com aceite, ${power(committed)} contratados para esta hora.`);
  } else {
    why.push("A previsão de véspera não indicou sobra aqui, então não houve oferta antecipada para este ponto.");
  }
  why.push(`Sem comprador, a energia seria cortada de qualquer jeito. A ordem é um limite de geração por parque (tabela): cada um gera o que pode menos a parte sem comprador, nada além disso, e não para. Para vender esse volume seria preciso ter mais ${power(unsold)} de demanda flexível aqui (ver Mercado).`);
  return why;
}

/** Everything the software decided or proposed today (and tomorrow's day-ahead plan, once out), newest first. */
export function buildFeed(input: FeedInput): FeedItem[] {
  const { t, dayRows, statuses, poolLabel, parkName } = input;
  const items: FeedItem[] = [];
  const dayStart = t - (t % 24);
  const rowAt = (at: number) => dayRows.find((r) => r.t === at) ?? null;
  const todayOffers = (input.offers ?? []).filter((o) => o.day === input.dayKey);

  // Reductions of this hour, grouped by the pool that has no buyer (locked parks included: the urgent offer
  // may not find buyers for all of it).
  const groups = new Map<string, ParkNow[]>();
  for (const s of statuses.values()) {
    if (!s.needsReduction) continue;
    const pool = s.cutGrid > s.cutEne ? (s.pools[2] ?? s.pools[1]!) : "BR";
    groups.set(pool, [...(groups.get(pool) ?? []), s]);
  }
  for (const [pool, parks] of groups) {
    const mwh = parks.reduce((sum, p) => sum + p.unsold, 0);
    const sorted = [...parks].sort((a, b) => b.unsold - a.unsold);
    const poolOffers = todayOffers.filter((o) => o.pool === pool && (o.kind === "firm" || o.kind === "extra"));
    const committed = poolOffers.filter((o) => dayStart + o.start <= t && t < dayStart + o.end).reduce((s, o) => s + o.accepted.reduce((a, c) => a + c.mw, 0), 0);
    items.push({
      id: `reduce:${pool}:${t}`, t, kind: "reduce", pool, mwh, actionable: true,
      parkIds: sorted.map((p) => p.id), parkUnsold: sorted.map((p) => [p.id, p.unsold, p.limit]),
      title: `Reduzir ${energy(mwh)} em ${parks.length} parque${parks.length > 1 ? "s" : ""}`,
      detail: `${poolLabel(pool)} · sem comprador nesta hora · ${sorted.slice(0, 2).map((p) => parkName(p.id)).join(", ")}${parks.length > 2 ? ` e mais ${parks.length - 2}` : ""}`,
      why: reduceWhy(pool, poolRow(input.hour, pool), committed, poolOffers, mwh, input),
    });
  }

  for (const { event, t: et } of input.urgent) {
    if (et > t || et < dayStart) continue;
    const before = poolRow(rowAt(et - 1), event.pool);
    const now = poolRow(input.hour, event.pool);
    const ongoing = et + event.hours > t;
    const label = poolLabel(event.pool);
    items.push({
      id: `urgent:${event.pool}:${et}`, t: et, kind: "urgent", pool: event.pool, mwh: before?.[1],
      title: `Trava sem previsão${ongoing ? " · ativa" : ""}`,
      detail: `${label} · oferta urgente em ${event.reactionMinutes} min`,
      why: [
        before
          ? `Às ${hh(et - 1)} a sobra medida em ${label} foi ${energy(before[1])}, contra ${energy(before[2])} previstos na véspera: a rede travou sem aviso.`
          : `A sobra medida em ${label} saltou acima da previsão: a rede travou sem aviso.`,
        `Às ${hh(et)} o software abriu oferta urgente a ${percent(input.priceShares.urgent, 0)} do preço normal de contrato (abaixo do piso do PLD): energia presa atrás do gargalo, só para quem está na região e reage em até 1 h.`,
        ...(ongoing && now ? [`Ainda ativa: agora ${energy(now[1])} de sobra aqui, ${energy(now[5])} vendidos.`] : []),
      ],
    });
  }

  for (const offer of todayOffers) {
    if (offer.kind !== "reinforcement") continue;
    const ot = dayStart + offer.start;
    if (ot > t) continue;
    const row = poolRow(rowAt(ot), offer.pool);
    items.push({
      id: `reinf:${offer.id}`, t: ot, kind: "reinforcement", pool: offer.pool, mwh: offer.mwh,
      title: `Reforço +${energy(offer.mwh)} às ${hh(ot)}`,
      detail: `${poolLabel(offer.pool)} · mesmo preço · ${offer.accepted.length} cliente(s) aceitaram`,
      why: [
        row
          ? `A previsão de curto prazo para as ${hh(ot)} em ${poolLabel(offer.pool)} subiu para ${energy(row[4])}; ${energy(Math.max(0, row[4] - offer.mwh))} já estavam vendidos na véspera.`
          : `A previsão de curto prazo indicou mais sobra do que o vendido na véspera.`,
        `A diferença foi oferecida como reforço, a ${percent(input.priceShares.reinforcement, 0)} do preço normal de contrato, para as empresas que reagem dentro da hora: ${offer.accepted.length} aceitaram ${power(offer.accepted.reduce((s, a) => s + a.mw, 0))}.`,
      ],
    });
  }

  const dayAhead = (key: string, offers: Offer[] | null, rows: HourRow[], issuedAt: number, label: string) => {
    const list = (offers ?? []).filter((o) => o.day === key && (o.kind === "firm" || o.kind === "extra"));
    if (!list.length || issuedAt > t) return;
    const firm = list.filter((o) => o.kind === "firm");
    const extra = list.filter((o) => o.kind === "extra");
    const sold = list.reduce((s, o) => s + o.accepted.reduce((a, c) => a + c.mw, 0) * (o.end - o.start), 0);
    const forecast = rows.reduce((s, r) => s + r.forecast, 0);
    items.push({
      id: `dayahead:${key}`, t: issuedAt, kind: "dayahead", mwh: list.reduce((s, o) => s + o.mwh, 0),
      title: `${list.length} ofertas publicadas para ${label}`,
      detail: `Firme ${firm.length} · extra ${extra.length} · ${energy(sold)} já vendidos`,
      why: [
        `Previsão de véspera para ${label}: ${energy(forecast)} de sobra em ${rows.filter((r) => r.forecast >= 1).length} horas.`,
        `Faixa firme (a parte com 90% de chance de existir): ${energy(firm.reduce((s, o) => s + o.mwh, 0))}, vendida a ${percent(input.priceShares.firm, 0)} do preço normal de contrato, com preço garantido.`,
        `Acima da faixa: ${energy(extra.reduce((s, o) => s + o.mwh, 0))} como extra, para clientes que compram no dia.`,
        `${list.filter((o) => o.accepted.length).length} de ${list.length} ofertas tiveram aceite: ${energy(sold)} contratados.`,
      ],
    });
  };
  dayAhead(input.dayKey, input.offers, dayRows, dayStart - 24 + 20, "hoje");
  dayAhead(input.tomorrowKey, input.tomorrowOffers, input.tomorrowRows, dayStart + 20, "amanhã");

  for (const row of dayRows) {
    if (row.t > t + 1 || row.forecast < 200) continue;
    const change = (row.updated - row.forecast) / row.forecast;
    if (Math.abs(change) < 0.2) continue;
    items.push({
      id: `rev:${row.t}`, t: row.t - 1, kind: "revision", mwh: row.updated,
      title: `Previsão revisada ${change > 0 ? "+" : ""}${Math.round(change * 100)}% para as ${hh(row.t)}`,
      detail: change > 0 ? `Mais sobra que a véspera: ${energy(row.updated)}` : `Menos sobra que a véspera: ${energy(row.updated)}`,
      why: [
        `A véspera previa ${energy(row.forecast)} para as ${hh(row.t)}; com a última hora medida, o previsor de curto prazo espera ${energy(row.updated)}.`,
        change > 0
          ? "Mais sobra: o excedente vai como reforço, ao mesmo preço."
          : "Menos sobra: a faixa firme protege o preço combinado; se faltar energia, a plataforma cobre a diferença (custo da garantia).",
      ],
    });
  }
  items.sort((a, b) => Number(b.actionable ?? false) - Number(a.actionable ?? false) || b.t - a.t);
  return items;
}

// ---------------------------------------------------------------- per-park advice

export interface ParkAdvice {
  /** What the software suggests for the park this hour. */
  action: string;
  /** One line for lists and hovers. */
  summary: string;
  /** The data behind the suggestion, one fact per line. */
  why: string[];
}

interface AdviceInput {
  hour: HourRow | null;
  next: HourRow | null;
  feed: FeedItem[];
  poolLabel: (pool: string) => string;
}

/** The suggestion for one park and the data that justifies it, for every state. */
export function parkAdvice(s: ParkNow, input: AdviceInput): ParkAdvice {
  const { hour, next, poolLabel } = input;
  const at = hour ? hh(hour.t) : "";
  const group = input.feed.find((item) => item.kind === "reduce" && item.parkIds?.includes(s.id));
  const self = `Este parque às ${at}: corte de ${energy(s.cut)} (excesso nacional ${energy(s.cutEne)}, rede ${energy(s.cutGrid)}), vendido ${energy(s.rescued)}, sem comprador ${energy(s.unsold)}.`;
  const until = hour ? hh(hour.t + 1) : "";
  const setpoint = s.limit !== null && s.pot !== null
    ? `Limite = pode gerar ${power(s.pot)} − sem comprador ${power(s.unsold)} = ${power(s.limit)}.`
    : null;
  const ons = s.onsLimit !== null
    ? `Sem o software, o ONS limitou este parque a ${power(s.onsLimit)} nesta hora (${s.minutes} min sob restrição).`
    : null;
  const limitAction = s.limit !== null
    ? `Limitar a ${power(s.limit)} das ${at} às ${until} (reduz ${power(s.unsold)})`
    : `Reduzir ${energy(s.unsold)} às ${at}`;
  const lockedPools = s.pools.filter((p) => p !== "BR" && hour?.urgent.includes(p));

  if (s.state === "locked") {
    const lock = lockedPools.map((p) => {
      const row = poolRow(hour, p);
      return row
        ? `${poolLabel(p)} travou sem aviso: sobra medida ${energy(row[1])}, a véspera previa ${energy(row[2])}.`
        : `${poolLabel(p)} travou sem aviso.`;
    });
    const why = [...lock, "Oferta urgente aberta na região (preço menor, aceite automático primeiro).", self];
    if (s.needsReduction) {
      return {
        action: limitAction,
        summary: `rede travou · ${energy(s.unsold)} sem comprador`,
        why: [...why, ...(setpoint ? [setpoint] : []), ...(ons ? [ons] : []), ...(group ? group.why.slice(1, 3) : [])],
      };
    }
    return {
      action: "Manter a geração: a oferta urgente vendeu a sobra",
      summary: `rede travou · sobra vendida na oferta urgente`,
      why: [...why, ...(ons ? [`${ons} Com a venda, o parque segue gerando ${power(s.pot ?? 0)}.`] : [])],
    };
  }
  if (s.state === "reduce") {
    return {
      action: limitAction,
      summary: `${energy(s.unsold)} sem comprador`,
      why: [self, ...(setpoint ? [setpoint] : []), ...(ons ? [ons] : []), ...(group ? group.why : [])],
    };
  }
  if (s.state === "selling") {
    return {
      action: "Manter a geração: a sobra tem comprador",
      summary: `${percent(s.cut ? s.rescued / s.cut : 0, 0)} do corte vendido`,
      why: [
        self,
        s.unsold > 0
          ? `O que ficou sem comprador (${energy(s.unsold)}) está abaixo de 0,5% da capacidade: não compensa mudar o limite do parque.`
          : "Toda a sobra deste parque foi vendida nesta hora.",
        ...(ons ? [`${ons} Com a venda, o parque gera até ${power(s.limit ?? s.pot ?? 0)}.`] : []),
      ],
    };
  }
  if (s.state === "forecast") {
    const local = s.pools[2]!;
    const nowRow = poolRow(hour, local);
    const nextRow = poolRow(next, local);
    const free = nextRow ? Math.max(0, nextRow[7] - nextRow[8]) : 0;
    return {
      action: "Sem ação agora: acompanhar a próxima hora",
      summary: `${poolLabel(local)} deve travar às ${next ? hh(next.t) : ""}`,
      why: [
        nextRow
          ? `A previsão de curto prazo para as ${hh(next!.t)} em ${poolLabel(local)} é ${energy(nextRow[4])} de sobra (agora: ${energy(nowRow?.[1] ?? 0)}).`
          : `A previsão indica sobra em ${poolLabel(local)} na próxima hora.`,
        ...(nextRow ? [`${nextRow[6]} cliente(s) alcançam este ponto, com ${power(free)} livres neste momento.`] : []),
        "Se a sobra vier, o software oferta aos clientes que alcançam este ponto; o que ficar sem comprador vira sugestão de redução na hora.",
      ],
    };
  }
  return {
    action: "Nada a fazer: o parque gera tudo o que pode",
    summary: "sem corte nesta hora",
    why: [`Nenhum corte neste parque às ${at}: nem excesso nacional nem limite de rede.`],
  };
}
