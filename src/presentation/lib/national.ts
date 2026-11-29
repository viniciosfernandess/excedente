import type { Conjunto, Summary } from "../../shared/ons";

/** Brazil's 2025 electricity consumption (MME), used only as a sense of scale. */
const CONSUMPTION_2025_MWH = 562e6;

const SOLAR_WINDOW = { from: 7, to: 15 } as const;
const BIG_DAY_MWH = 10_000;
const HEAVY_LOSS_RATE = 0.3;

export interface NationalInsights {
  periodHours: number;
  potentialMwh: number;
  wastedShare: number;
  /** Share of all hours in the period with some curtailment. */
  curtailedHoursShare: number;
  /** Curtailed energy spread evenly over the period: "as if X GW were switched off all along". */
  continuousMw: number;
  continuousShareOfFleet: number;
  capacityFactorDelivered: number;
  capacityFactorPotential: number;
  peakShareOfFleet: number;
  worstDay: { date: Date; mwh: number };
  medianDayMwh: number;
  bigDays: number;
  /** Official curtailment summed by hour of day. */
  hourlyOfficial: number[];
  solarWindowShare: number;
  solarWindow: typeof SOLAR_WINDOW;
  weekendDailyMwh: number;
  weekdayDailyMwh: number;
  /** Average official curtailment per day of the week, Monday first. */
  dailyByWeekday: number[];
  worstMonth: { index: number; mwh: number; rate: number };
  bestMonth: { index: number; mwh: number; rate: number };
  topTenShare: number;
  heavyLossConjuntos: number;
  conjuntosWithCut: number;
  consumptionShare: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Every derived national figure shown on stage 02, computed from the exported official data. */
export function nationalInsights(summary: Summary, conjuntos: Conjunto[]): NationalInsights {
  const days = summary.heatmapMwh.length;
  const periodHours = days * 24;
  const potentialMwh = summary.generatedMwh + summary.curtailedMwh;
  const start = new Date(`${summary.heatmapStart}T00:00:00`);
  const dateOf = (index: number) => new Date(start.getTime() + index * 86_400_000);

  const dayTotals = summary.heatmapMwh.map((row) => row.reduce((a, b) => a + b, 0));
  const worstIndex = dayTotals.indexOf(Math.max(...dayTotals));

  const hourlyOfficial = Array.from({ length: 24 }, (_, h) => summary.heatmapMwh.reduce((sum, row) => sum + (row[h] ?? 0), 0));
  let solarWindowMwh = 0;
  for (let h = SOLAR_WINDOW.from; h <= SOLAR_WINDOW.to; h++) solarWindowMwh += hourlyOfficial[h]!;

  // getDay(): 0 = Sunday … 6 = Saturday; output is Monday first.
  const sums = new Array<number>(7).fill(0);
  const counts = new Array<number>(7).fill(0);
  dayTotals.forEach((mwh, i) => {
    const weekday = (dateOf(i).getDay() + 6) % 7;
    sums[weekday]! += mwh;
    counts[weekday]! += 1;
  });
  const dailyByWeekday = sums.map((sum, i) => (counts[i] ? sum / counts[i]! : 0));
  const weekendDays = counts[5]! + counts[6]!;
  const weekdayDays = days - weekendDays;

  const months = summary.monthly.curtailed.map((mwh, index) => {
    const gen = summary.monthly.generated[index] ?? 0;
    return { index, mwh, rate: mwh + gen ? mwh / (mwh + gen) : 0 };
  });
  const byRate = [...months].sort((a, b) => b.rate - a.rate);

  const ranked = [...conjuntos].sort((a, b) => b.curtailedMwh - a.curtailedMwh);
  const topTen = ranked.slice(0, 10).reduce((sum, c) => sum + c.curtailedMwh, 0);

  return {
    periodHours,
    potentialMwh,
    wastedShare: summary.curtailedMwh / potentialMwh,
    curtailedHoursShare: summary.curtailedHours / periodHours,
    continuousMw: summary.curtailedMwh / periodHours,
    continuousShareOfFleet: summary.curtailedMwh / periodHours / summary.capacityMw,
    capacityFactorDelivered: summary.generatedMwh / summary.capacityHoursMwh,
    capacityFactorPotential: potentialMwh / summary.capacityHoursMwh,
    peakShareOfFleet: summary.peakCurtailmentMw / summary.capacityMw,
    worstDay: { date: dateOf(worstIndex), mwh: dayTotals[worstIndex]! },
    medianDayMwh: median(dayTotals),
    bigDays: dayTotals.filter((mwh) => mwh > BIG_DAY_MWH).length,
    hourlyOfficial,
    solarWindowShare: solarWindowMwh / summary.curtailedMwh,
    solarWindow: SOLAR_WINDOW,
    weekendDailyMwh: (sums[5]! + sums[6]!) / weekendDays,
    weekdayDailyMwh: sums.slice(0, 5).reduce((a, b) => a + b, 0) / weekdayDays,
    dailyByWeekday,
    worstMonth: byRate[0]!,
    bestMonth: byRate[byRate.length - 1]!,
    topTenShare: topTen / summary.curtailedMwh,
    heavyLossConjuntos: conjuntos.filter((c) => c.curtailedMwh / (c.generatedMwh + c.curtailedMwh || 1) > HEAVY_LOSS_RATE).length,
    conjuntosWithCut: conjuntos.filter((c) => c.curtailedMwh > 0).length,
    consumptionShare: summary.curtailedMwh / CONSUMPTION_2025_MWH,
  };
}
