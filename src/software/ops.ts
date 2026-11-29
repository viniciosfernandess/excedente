/**
 * Operational views of the snapshot: results of a period, what is sold and expected in the coming hours and
 * days, and the log of past days. Nothing here reads data the software could not know at hour t: measured
 * values only up to t, day-ahead forecasts only after their 20:00 issue, and indicative values for later days.
 */
import type { HourRow, LiveAgent, LiveAgentName, LiveMonthFile, Offer, Overview, ParksFile, ParksMonthFile, UrgentEvent, WeeklyFile } from "../solution/types";

export type Period = "today" | "7d" | "30d" | "year";

export const PERIODS: { id: Period; label: string; days: number | null }[] = [
  { id: "today", label: "Hoje", days: 1 },
  { id: "7d", label: "7 dias", days: 7 },
  { id: "30d", label: "30 dias", days: 30 },
  { id: "year", label: "2026", days: null },
];

/** Hour of D-1 when the day-ahead forecast and offers for D come out (engine/config.py). */
export const DAY_AHEAD_ISSUE_HOUR = 20;
/** Average Brazilian household consumption used for the "homes supplied" equivalence (EPE, ~160 kWh/month). */
export const HOME_MWH_PER_MONTH = 0.16;

const GWH = 1000;

export interface Money {
  revenue: number;
  savings: number;
  guarantee: number;
}

export interface PeriodResult extends Money {
  firstDay: number;
  lastDay: number;
  surplus: number;
  rescued: number;
  avoidedHours: number;
  urgent: number;
  reinforcements: number;
  /** When the period includes today: what the rest of the day is expected to add. */
  expected: { rescued: number; revenue: number; savings: number } | null;
}

interface PeriodInput {
  period: Period;
  t: number;
  overview: Overview;
  dayRows: HourRow[];
  offers: Offer[] | null;
  dayKey: string;
  urgent: { event: UrgentEvent; t: number }[];
  /** Live surplus forecast per future hour (updatedSurplus). */
  live?: Map<number, number>;
}

/** Short description of a period for titles: "hoje", "7 dias", "30 dias", "2026". */
export function periodName(period: Period): string {
  return period === "today" ? "hoje" : period === "year" ? "2026 até hoje" : `${PERIODS.find((p) => p.id === period)!.days} dias`;
}

/** Sum of a daily series over the closed days of a period (today excluded: it comes from hourly data). */
export function sumDays(series: number[], firstDay: number, today: number): number {
  let total = 0;
  for (let d = firstDay; d < today; d++) total += series[d] ?? 0;
  return total;
}

/** Curtailment and sold energy per park over a period, up to hour t. */
export function parkTotals(parks: ParksFile | null, parkRows: Map<number, ParksMonthFile["rows"]>, firstDay: number, t: number): Map<string, { cut: number; rescued: number }> {
  const out = new Map<string, { cut: number; rescued: number }>();
  if (!parks) return out;
  const today = Math.floor(t / 24);
  for (const [id, p] of Object.entries(parks.parks)) {
    out.set(id, { cut: sumDays(p.daily.cut, firstDay, today), rescued: sumDays(p.daily.rescued, firstDay, today) });
  }
  for (let h = today * 24; h <= t; h++) {
    for (const [, idx, cutEne, cutGrid, rescued] of parkRows.get(h) ?? []) {
      const row = out.get(parks.ids[idx]!);
      if (row) {
        row.cut += cutEne + cutGrid;
        row.rescued += Math.min(rescued, cutEne + cutGrid);
      }
    }
  }
  return out;
}

export function firstDayOf(period: Period, today: number): number {
  const days = PERIODS.find((p) => p.id === period)?.days ?? null;
  return days === null ? 0 : Math.max(0, today - days + 1);
}

/** Accepted firm and extra MW per hour of a day (what is already sold before the hour starts). */
export function committedByHour(offers: Offer[] | null, dayKey: string, dayStart: number, pool?: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const o of offers ?? []) {
    if (o.day !== dayKey || (o.kind !== "firm" && o.kind !== "extra") || (pool && o.pool !== pool)) continue;
    const mw = o.accepted.reduce((s, a) => s + a.mw, 0);
    if (!mw) continue;
    for (let h = o.start; h < o.end; h++) out.set(dayStart + h, (out.get(dayStart + h) ?? 0) + mw);
  }
  return out;
}

/** R$ per MWh sold over the last days before today: turns expected energy into expected money. */
export function recentPrices(overview: Overview, today: number, days = 7): { revenue: number; savings: number; saleRate: number } {
  const from = Math.max(0, today - days);
  let rescued = 0;
  let actual = 0;
  let revenue = 0;
  let savings = 0;
  for (let d = from; d < today; d++) {
    rescued += (overview.daily.rescued[d] ?? 0) * GWH;
    actual += (overview.daily.actual[d] ?? 0) * GWH;
    revenue += overview.daily.revenue[d] ?? 0;
    savings += overview.daily.savings[d] ?? 0;
  }
  return { revenue: rescued ? revenue / rescued : 0, savings: rescued ? savings / rescued : 0, saleRate: actual ? rescued / actual : 0 };
}

// ---------------------------------------------------------------- live forecasts

/**
 * Live update rule, the same as engine/forecast/live.py: the mean error (measured − day-ahead) of the last
 * `window` measured hours, carried k hours ahead with gains[k − 1]. Arrays are aligned hour by hour and `now`
 * is the index of the last measured hour; returns the updated forecast by index for the next 24 hours.
 */
export function liveUpdate(actual: (number | null | undefined)[], dayAhead: (number | null | undefined)[], now: number, agent: Pick<LiveAgent, "window" | "gains">): Map<number, number> {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, now - agent.window + 1); i <= now; i++) {
    const a = actual[i];
    const f = dayAhead[i];
    if (a == null || f == null) continue;
    sum += a - f;
    n += 1;
  }
  const bias = n ? sum / n : 0;
  const out = new Map<number, number>();
  agent.gains.forEach((gain, k) => {
    const f = dayAhead[now + k + 1];
    if (f != null) out.set(now + k + 1, Math.max(0, f + gain * bias));
  });
  return out;
}

/**
 * Updated total surplus per future hour (key: hour index t). The next hour keeps the operation's next-hour
 * model; later hours follow the live rule. `rows` holds only hours whose day-ahead forecast is published.
 */
export function updatedSurplus(rows: HourRow[], t: number, agent: LiveAgent | undefined): Map<number, number> {
  const out = new Map<number, number>();
  if (!rows.length) return out;
  const first = rows[0]!.t;
  if (agent) for (const [i, v] of liveUpdate(rows.map((r) => r.actual), rows.map((r) => r.forecast), t - first, agent)) out.set(i + first, v);
  const next = rows.find((r) => r.t === t + 1);
  if (next) out.set(next.t, next.updated);
  return out;
}

export interface AgentScore {
  dayAhead: number | null;
  updated: number | null;
}

const ratio = (err: number, total: number) => (total > 0 ? 1 - err / total : null);
const f1 = (tp: number, fp: number, fn: number) => (2 * tp + fp + fn > 0 ? (2 * tp) / (2 * tp + fp + fn) : null);

/**
 * Accuracy of one agent over the period, measured only on hours already measured at t: closed days from the
 * daily sums, today from the hourly file. Day-ahead and updated one hour ahead, on the agent's own metric
 * (1 − WAPE; congestion: F1 of "the bottleneck locks").
 */
export function agentScore(name: LiveAgentName, agent: LiveAgent, month: LiveMonthFile | null, firstDay: number, t: number): AgentScore {
  const keys = name === "congestion" ? ["tp_da", "fp_da", "fn_da", "tp_now", "fp_now", "fn_now"] : ["actual", "err_da", "err_now"];
  const sum: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
  const today = Math.floor(t / 24);
  for (let d = firstDay; d < today; d++) for (const k of keys) sum[k]! += agent.daily[k]?.[d] ?? 0;
  const hours = month?.agents[name];
  if (month && hours) for (let h = today * 24; h <= t; h++) for (const k of keys) sum[k]! += hours[k]?.[h - month.start] ?? 0;
  const v = (k: string) => sum[k] ?? 0;
  return name === "congestion"
    ? { dayAhead: f1(v("tp_da"), v("fp_da"), v("fn_da")), updated: f1(v("tp_now"), v("fp_now"), v("fn_now")) }
    : { dayAhead: ratio(v("err_da"), v("actual")), updated: ratio(v("err_now"), v("actual")) };
}

/** Expected surplus and sales over future hours: the live forecast (day-ahead where it has none) against what is sold. */
export function expectedHours(rows: HourRow[], committed: Map<number, number>, t: number, live?: Map<number, number>) {
  let surplus = 0;
  let sold = 0;
  for (const row of rows) {
    if (row.t <= t) continue;
    const fc = liveOf(row, t, live);
    surplus += fc;
    sold += Math.min(fc, committed.get(row.t) ?? 0);
  }
  return { surplus, sold };
}

/** Forecast of one future hour row: live (updated) when known, else the published day-ahead. */
export function liveOf(row: HourRow, t: number, live?: Map<number, number>): number {
  return live?.get(row.t) ?? (row.t === t + 1 ? row.updated : row.forecast);
}

export function periodResult(input: PeriodInput): PeriodResult {
  const { overview, t, dayRows } = input;
  const today = Math.floor(t / 24);
  const dayStart = today * 24;
  const firstDay = firstDayOf(input.period, today);
  const daily = overview.daily;
  const out: PeriodResult = {
    firstDay, lastDay: today, surplus: 0, rescued: 0, revenue: 0, savings: 0, guarantee: 0,
    avoidedHours: 0, urgent: 0, reinforcements: 0, expected: null,
  };
  for (let d = firstDay; d < today; d++) {
    out.surplus += (daily.actual[d] ?? 0) * GWH;
    out.rescued += (daily.rescued[d] ?? 0) * GWH;
    out.revenue += daily.revenue[d] ?? 0;
    out.savings += daily.savings[d] ?? 0;
    out.guarantee += daily.guarantee[d] ?? 0;
    out.avoidedHours += daily.avoidedHours[d] ?? 0;
    out.reinforcements += daily.offers.reinforcement.offers[d] ?? 0;
  }
  // Today: measured hours only.
  for (const row of dayRows) {
    if (row.t > t) continue;
    out.surplus += row.actual;
    out.rescued += row.rescued;
    out.revenue += row.revenue;
    out.savings += row.savings;
    out.guarantee += row.guarantee;
  }
  for (let h = dayStart; h <= t; h++) out.avoidedHours += daily.avoidedByHour[h] ?? 0;
  out.reinforcements += (input.offers ?? []).filter((o) => o.kind === "reinforcement" && o.day === input.dayKey && dayStart + o.start <= t).length;
  out.urgent = input.urgent.filter((u) => u.t >= firstDay * 24 && u.t <= t).length;

  const prices = recentPrices(overview, today);
  const rest = expectedHours(dayRows, committedByHour(input.offers, input.dayKey, dayStart), t, input.live);
  out.expected = { rescued: rest.sold, revenue: rest.sold * prices.revenue, savings: rest.sold * prices.savings };
  return out;
}

// ---------------------------------------------------------------- outlook: rest of today, tomorrow, the day after

export interface Bottleneck {
  pool: string;
  mwh: number;
  from: number;
  to: number;
}

export interface DayOutlook {
  id: "today" | "tomorrow" | "after";
  date: Date;
  /** running: the rest of today · planned: day-ahead out · pending: day-ahead not out yet · indicative: weekly estimate. */
  status: "running" | "planned" | "pending" | "indicative";
  hours: number;
  surplus: number;
  firm: number;
  sold: number;
  unsold: number;
  revenue: number;
  savings: number;
  offers: number;
  accepted: number;
  peak: { t: number; mwh: number } | null;
  /** Hour with the largest forecast surplus not yet sold, the main reason for energy without a buyer. */
  gap: { t: number; forecast: number; sold: number } | null;
  /** Share of the surplus the last 7 days managed to sell (basis of the indicative estimate). */
  saleRate: number;
  bottlenecks: Bottleneck[];
  regions: { group: string; mwh: number }[];
}

/** Grid pools (zones and single-park bottlenecks) with a forecast surplus in the hours given. */
export function bottlenecks(rows: HourRow[], t: number): Bottleneck[] {
  const by = new Map<string, Bottleneck>();
  for (const row of rows) {
    if (row.t <= t) continue;
    for (const p of row.pools) {
      const fc = row.t === t + 1 ? p[4] : p[2];
      if ((!p[0].startsWith("Z:") && !p[0].startsWith("U:")) || fc < 10) continue;
      const b = by.get(p[0]);
      if (b) {
        b.mwh += fc;
        b.to = row.t;
      } else by.set(p[0], { pool: p[0], mwh: fc, from: row.t, to: row.t });
    }
  }
  return [...by.values()].sort((a, b) => b.mwh - a.mwh);
}

function plannedDay(id: DayOutlook["id"], date: Date, rows: HourRow[], offers: Offer[] | null, dayKey: string, dayStart: number, t: number, prices: ReturnType<typeof recentPrices>, live?: Map<number, number>): DayOutlook {
  const committed = committedByHour(offers, dayKey, dayStart);
  const future = rows.filter((r) => r.t > t);
  const { surplus, sold } = expectedHours(future, committed, t, live);
  const dayOffers = (offers ?? []).filter((o) => o.day === dayKey && (o.kind === "firm" || o.kind === "extra"));
  let peak: DayOutlook["peak"] = null;
  let gap: DayOutlook["gap"] = null;
  for (const r of future) {
    const fc = liveOf(r, t, live);
    const sold = Math.min(fc, committed.get(r.t) ?? 0);
    if (!peak || fc > peak.mwh) peak = { t: r.t, mwh: fc };
    if (fc - sold > 0 && (!gap || fc - sold > gap.forecast - gap.sold)) gap = { t: r.t, forecast: fc, sold };
  }
  return {
    id, date, status: id === "today" ? "running" : "planned", hours: future.length, surplus,
    firm: future.reduce((s, r) => s + r.firm, 0), sold, unsold: Math.max(0, surplus - sold),
    revenue: sold * prices.revenue, savings: sold * prices.savings,
    offers: dayOffers.length, accepted: dayOffers.filter((o) => o.accepted.length).length,
    peak, gap, saleRate: prices.saleRate, bottlenecks: bottlenecks(future, t), regions: [],
  };
}

interface OutlookInput {
  t: number;
  start: string;
  overview: Overview;
  dayRows: HourRow[];
  tomorrowRows: HourRow[];
  offers: Offer[] | null;
  tomorrowOffers: Offer[] | null;
  dayKey: string;
  tomorrowKey: string;
  weekly: WeeklyFile | null;
  live?: Map<number, number>;
}

function dateAt(start: string, day: number): Date {
  const d = new Date(`${start}T00:00:00`);
  d.setDate(d.getDate() + day);
  return d;
}

export function outlook(input: OutlookInput): DayOutlook[] {
  const { t, overview } = input;
  const today = Math.floor(t / 24);
  const prices = recentPrices(overview, today);
  const out: DayOutlook[] = [plannedDay("today", dateAt(input.start, today), input.dayRows, input.offers, input.dayKey, today * 24, t, prices, input.live)];

  const tomorrowDate = dateAt(input.start, today + 1);
  if (t % 24 >= DAY_AHEAD_ISSUE_HOUR && input.tomorrowRows.length) {
    out.push(plannedDay("tomorrow", tomorrowDate, input.tomorrowRows, input.tomorrowOffers, input.tomorrowKey, (today + 1) * 24, t, prices, input.live));
  } else {
    out.push(indicative("tomorrow", tomorrowDate, null, prices));
  }
  const regions = input.weekly
    ? Object.entries(input.weekly.groups).map(([group, rows]) => ({ group, mwh: rows[today]?.[0] ?? 0 }))
    : null;
  out.push(indicative("after", dateAt(input.start, today + 2), regions, prices));
  return out;
}

function indicative(id: DayOutlook["id"], date: Date, regions: { group: string; mwh: number }[] | null, prices: ReturnType<typeof recentPrices>): DayOutlook {
  const surplus = (regions ?? []).reduce((s, r) => s + r.mwh, 0);
  const sold = surplus * prices.saleRate;
  return {
    id, date, status: regions ? "indicative" : "pending", hours: 24, surplus, firm: 0, sold, unsold: surplus - sold,
    revenue: sold * prices.revenue, savings: sold * prices.savings, offers: 0, accepted: 0, peak: null, gap: null,
    saleRate: prices.saleRate, bottlenecks: [],
    regions: (regions ?? []).filter((r) => r.mwh > 0).sort((a, b) => b.mwh - a.mwh),
  };
}

// ---------------------------------------------------------------- log of past days

export interface DayLog {
  day: number;
  date: Date;
  surplus: number;
  rescued: number;
  revenue: number;
  savings: number;
  offers: number;
  accepted: number;
  reinforcements: number;
  urgent: { event: UrgentEvent; t: number }[];
}

/** Closed days of the period, newest first. */
export function dayLogs(overview: Overview, urgent: { event: UrgentEvent; t: number }[], firstDay: number, today: number): DayLog[] {
  const d = overview.daily;
  const out: DayLog[] = [];
  for (let day = today - 1; day >= firstDay; day--) {
    out.push({
      day, date: dateAt(d.start, day),
      surplus: (d.actual[day] ?? 0) * GWH, rescued: (d.rescued[day] ?? 0) * GWH,
      revenue: d.revenue[day] ?? 0, savings: d.savings[day] ?? 0,
      offers: (d.offers.firm.offers[day] ?? 0) + (d.offers.extra.offers[day] ?? 0),
      accepted: (d.offers.firm.accepted[day] ?? 0) + (d.offers.extra.accepted[day] ?? 0),
      reinforcements: d.offers.reinforcement.offers[day] ?? 0,
      urgent: urgent.filter((u) => Math.floor(u.t / 24) === day).sort((a, b) => a.t - b.t),
    });
  }
  return out;
}
