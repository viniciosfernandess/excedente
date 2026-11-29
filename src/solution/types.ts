/** Data exported by engine/export.py for stage 03 (ONS console) and the client app. */

export type PoolKind = "national" | "regional" | "zone";
export type OfferKind = "firm" | "extra" | "reinforcement" | "urgent";

export interface EngineScore {
  month: string;
  accuracy: number;
  [metric: string]: number | string;
}

export interface ForecastSummary {
  label: string;
  metric: string;
  /** Targets of the Outcome Engine: day-ahead and next hour. */
  targets: Horizons;
  accuracy: number | null;
  /** Next-hour forecast during the day (congestion and surplus only). */
  operationalAccuracy: number | null;
  /** Share of the firm energy that actually existed (surplus only). */
  firmReliability: number | null;
  version: number;
  monthly: EngineScore[];
}

export interface Overview {
  period: { start: string; end: string; hours: number };
  referencePrices: Record<string, number>;
  priceShares: Record<OfferKind, number>;
  /** R$/MWh table (engine/market/prices.py): normal contract price, offer prices, regional price, PLD floor. */
  prices: { normal: number; firm: number; extra: number; reinforcement: number; urgent: number; regional: number; pldFloor: number };
  flexMw: number;
  totals: {
    curtailedMwh: number;
    rescuedMwh: number;
    rescuedShare: number;
    byKind: Record<PoolKind, { actualMwh: number; rescuedMwh: number }>;
    plantRevenueBrl: number;
    clientSavingsBrl: number;
    guaranteeCostBrl: number;
    firmShortMwh: number;
    avoidedCurtailmentHours: number;
    equivalentFullLoadHours: number;
    offers: Partial<Record<OfferKind, { offers: number; accepted: number; mwh: number }>>;
    urgentEvents: number;
    /** Park-hours with curtailment in the real 2026. */
    curtailedParkHours: number;
    byRegion: Record<string, { actualMwh: number; rescuedMwh: number }>;
    /** Consumer agents by sector: count, flexible MW, energy consumed, billed and saved. */
    bySector: Record<string, { agents: number; flexMw: number; consumedMwh: number; billedBrl: number; savingsBrl: number }>;
    urgentRescuedClients: number;
    baselineAccuracy: number | null;
    clients: number;
  };
  forecasts: Record<"load" | "generation" | "congestion" | "surplus", ForecastSummary>;
  monthly: {
    month: string;
    actualMwh: number;
    rescuedMwh: number;
    plantRevenueBrl: number;
    clientSavingsBrl: number;
    guaranteeCostBrl: number;
    /** Park-hours with curtailment in the real month, those whose surplus was fully sold, and extra full-load hours. */
    parkHours: number;
    avoidedHours: number;
    fullLoadHours: number;
    /** [actual MWh, rescued MWh] by kind of surplus and by region. */
    byKind: Record<string, [number, number]>;
    byRegion: Record<string, [number, number]>;
    /** [consumed MWh, billed R$, saved R$] by sector. */
    bySector: Record<string, [number, number, number]>;
  }[];
  /** Day by day. Energy in GWh, money in R$, offers by kind, park-hours whose surplus was fully sold. */
  daily: {
    start: string;
    actual: number[];
    forecast: number[];
    firm: number[];
    rescued: number[];
    revenue: number[];
    savings: number[];
    guarantee: number[];
    avoidedHours: number[];
    /** Pátio-hours with the whole surplus sold, per hour of the replay (counts today up to the snapshot hour). */
    avoidedByHour: number[];
    offers: Record<"firm" | "extra" | "reinforcement", { offers: number[]; accepted: number[]; mwh: number[] }>;
  };
}

export interface Client {
  id: string;
  name: string;
  kind: string;
  kind_label: string;
  substation: string;
  uf: string;
  region: string;
  lat: number;
  lon: number;
  base_mw: number;
  flex_mw: number;
  /** Highest price it pays, as a share of the normal price. */
  price_cap_share: number;
  /** Share of an accepted commitment it actually consumes. */
  reliability: number;
  /** Reacts within the hour (reinforcements, urgent offers); otherwise needs the day-ahead offer. */
  intraday: boolean;
  auto: { max_price: number; max_mw: number } | null;
  /** Hours a day it can run the flexible load at full power. */
  daily_hours: number;
  /** 24 flags: hours of the day it can take extra energy. */
  hours: number[];
  /** Municipalities aggregated in the agent (0 for an announced project). */
  municipalities: number;
  /** Where its size comes from (public data or announced project). */
  source: string;
  /** Minutes to ramp the flexible load up after a last-minute offer. */
  reaction_min: number;
  /** Stops on Sundays and holidays and runs half on Saturdays. */
  rest_days: boolean;
  zones: string[];
  referencePrice: number;
  totals: { rescuedMwh: number; billedBrl: number; savingsBrl: number };
  /** Per day of the replay: MWh of rescued energy and R$ saved. */
  daily: { rescued: number[]; savings: number[] };
  invoices: { month: string; rescuedMwh: number; firmShortMwh: number; billedBrl: number; savingsBrl: number }[];
}

export interface Zone {
  id: string;
  key: string;
  region: string;
  lat: number;
  lon: number;
  radiusKm: number;
  line: string | null;
  lineKv: number | null;
  lineCapacityA: number | null;
  lineEndpoints: [number, number][];
  conjuntos: string[];
  clients: string[];
  actualMwh: number;
  rescuedMwh: number;
  /** Per day of the replay, MWh. */
  daily: { actual: number[]; rescued: number[] };
}

/**
 * [pool, actual, forecast, firm, updated, rescued] in MWh for the hour, then the flexible demand that can
 * reach the pool: [partner clients, their flexible MW, MW of it already in use this hour].
 */
export type PoolRow = [string, number, number, number, number, number, number, number, number];

export interface HourRow {
  t: number;
  ts: string;
  actual: number;
  forecast: number;
  firm: number;
  updated: number;
  rescued: number;
  pools: PoolRow[];
  /** [client index, MWh consumed from the surplus] */
  clients: [number, number][];
  urgent: string[];
  /** R$ of the hour: paid to plants, saved by clients, paid by the platform to honour firm offers. */
  revenue: number;
  savings: number;
  guarantee: number;
}

export interface HoursFile {
  clients: string[];
  rows: HourRow[];
}

export interface Offer {
  id: number;
  day: string;
  pool: string;
  kind: OfferKind;
  /** Hour of the day, inclusive start and exclusive end. */
  start: number;
  end: number;
  mwh: number;
  peakMw: number;
  priceShare: number;
  accepted: { client: string; mw: number }[];
}

export interface MeterFile {
  start: number;
  clients: Record<string, { measured: number[]; baseline: number[]; rescued: number[]; firmShort: number[]; billed: number[] }>;
}

export interface Horizons {
  dayAhead: number;
  nextHour: number;
}

/** A champion and its weekly Outcome Engine (engine/outcome). */
export interface EngineInfo {
  label: string;
  metric: string;
  version: number;
  targets: Horizons;
  /** Why the champion won on 2025 (search months and final exam). */
  reason: string;
  benchmark: Record<"2025" | "2026", { dayAhead: { months: string; mean: number }; nextHour: { months: string; mean: number } }> | null;
  /** The 2025 champion: number of input variables and gradient-boosting settings. */
  model: { features: number; trees: number | null; leaves: number | null; learningRate: number | null };
  /** Weekly Outcome Engine against the static champion (same weekly retraining, 2025 recipe frozen). */
  validation: {
    weeks: number;
    first: string;
    last: string;
    outcome: Horizons;
    static: Horizons;
    weeksAhead: number;
    promotions: { week: string; change: string; architect: string }[];
    /** Weeks the guard rolled the champion back to the 2025 recipe, with the changes it undid. */
    rollbacks: { week: string; changes: string[] }[];
    curve: { week: string; outcome: Horizons; static: Horizons }[];
    /** Each weekly cycle: architect, its reasoning, the changes tested with the judge's verdict, and what happened. */
    log: {
      week: string;
      architect: string;
      rationale: string;
      tested: { change: string; accepted: boolean; verdict: string }[];
      promoted: string | null;
      rollback: boolean;
      undone: string[];
    }[];
  } | null;
}

export interface EngineState {
  engines: Record<string, EngineInfo>;
  architect: { weekly: string; reserve: string; escalateAfter: number; budgetUsd: number; spentUsd: number };
  sabotage: { engine: string; weeks: number; start: number; end: number; staticEnd: number } | null;
}

export interface UrgentEvent {
  pool: string;
  startedAt: string;
  detectedAt: string;
  reactionMinutes: number;
  hours: number;
  peakMwh: number;
  clients: string[];
}

/** weekly.json: indicative surplus (MWh/day) known on each day for the days 2..7 ahead, per group. */
export interface WeeklyFile {
  offsets: number[];
  /** BR (national ENE pool) and each subsystem's grid pools: [day][offset index]. */
  groups: Record<string, number[][]>;
}

export type LiveAgentName = "load" | "generation" | "congestion" | "surplus";

/** Live update rule of one forecast agent (engine/forecast/live.py), fitted on 2025 only. */
export interface LiveAgent {
  label: string;
  /** Measured hours averaged into the recent error. */
  window: number;
  /** Share of the recent error carried k hours ahead: gains[k - 1], k = 1..24. */
  gains: number[];
  calibration: { period: string; dayAhead: number; updated: number[] };
  /** Per replay day: measured sum and absolute-error sums (day-ahead and updated one hour ahead);
   * congestion also has lock hits (tp/fp/fn) for both horizons. */
  daily: Record<string, number[]>;
}

export interface PlanSeries {
  plan: number[];
  real: number[];
}

export interface LiveFile {
  agents: Record<LiveAgentName, LiveAgent>;
  /** ONS plan next to what was measured, per day: "ren:<subsystem>" wind + solar, "link:<a>-<b>" interchange,
   * "cut:BR" cut programmed on D-1 against the real cut, "intl:export" export to Argentina + Uruguay. */
  plan: Record<string, PlanSeries>;
  /** The ONS's own day-ahead generation forecast against ours, same pátio-hours: per day, measured and error sums. */
  onsBenchmark: { generation: { actual: number[]; err_ons: number[]; err_ours: number[] } };
}

export interface LiveMonthFile {
  start: number;
  /** Per hour: actual, da, upd (updated one hour ahead), err_da, err_now (+ tp/fp/fn for congestion). */
  agents: Record<LiveAgentName, Record<string, (number | null)[]>>;
  plan: Record<string, { plan: (number | null)[]; real: (number | null)[] }>;
}

export interface SolutionData {
  overview: Overview;
  clients: Client[];
  zones: Zone[];
  engines: EngineState;
  urgent: UrgentEvent[];
}

/** parks.json: per park (conjunto) aggregates of the replay. Energy in MWh. */
export interface ParkSummary {
  monthly: { pot: number[]; potFc: number[]; cutEne: number[]; cutGrid: number[]; rescued: number[]; acc: (number | null)[] };
  daily: { cut: number[]; rescued: number[] };
  /** Local bottleneck pool (Z:… or U:…) of the park in each month, when it had local grid curtailment. */
  localPool: Record<string, string>;
}

export interface ParksFile {
  ids: string[];
  months: string[];
  parks: Record<string, ParkSummary>;
}

/**
 * parks-YYYY-MM.json: sparse rows [t, park index, cut ENE, cut grid, rescued, potential] in MWh, then the limit
 * the ONS imposed that hour in MW (-1: none) and the minutes under restriction.
 */
export interface ParksMonthFile {
  ids: string[];
  rows: [number, number, number, number, number, number, number, number][];
}

/** parks/<id>.json: potential and day-ahead forecast potential for every hour of the replay. */
export interface ParkSeries {
  pot: (number | null)[];
  potFc: (number | null)[];
}

/** A window of 2026 redone on demand by the live server (engine/live/window.py). */
export interface LiveRun {
  preset: string;
  first: string;
  end: string;
  seconds: number;
  engines: Record<string, { version: number; dayAhead: number; nextHour: number; seconds: number }>;
  outcome: {
    engine: string;
    week: string;
    architect: string;
    rationale: string;
    tested: { change: string; accepted: boolean; verdict: string; gain: number }[];
    promoted: string | null;
  };
  totals: { actualMwh: number; rescuedMwh: number; revenueBrl: number; savingsBrl: number; urgentEvents: number; offers: number };
  hours: HoursFile;
  offers: Offer[];
  apiSpentUsd: number;
}
