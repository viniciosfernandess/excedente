import type { HourRow, LiveFile, LiveMonthFile, Offer, ParksFile, ParksMonthFile, SolutionData, UrgentEvent, WeeklyFile } from "../solution/types";
import type { Conjunto } from "../types";
import type { FeedItem, ParkAdvice, ParkNow, ParkState } from "./model";
import type { Period } from "./ops";

export type Screen = "central" | "parques" | "parque" | "mercado" | "previsoes" | "resultado";
export interface Nav {
  screen: Screen;
  parkId: string | null;
}

/** Operator answer to a suggestion (simulated: the real approval stays with the ONS). */
export type Decision = "approved" | "rejected";

/** Everything a screen needs about the snapshot hour. */
export interface SoftwareContext {
  data: SolutionData;
  conjuntos: Conjunto[];
  conjuntoById: Map<string, Conjunto>;
  parks: ParksFile | null;
  parkRows: Map<number, ParksMonthFile["rows"]>;
  t: number;
  month: string;
  date: Date;
  dayKey: string;
  hour: HourRow | null;
  next: HourRow | null;
  dayRows: HourRow[];
  offers: Offer[] | null;
  /** Tomorrow: hours (only forecasts may be read) and offers, once the 20:00 day-ahead cycle ran. */
  tomorrowKey: string;
  tomorrowRows: HourRow[];
  tomorrowOffers: Offer[] | null;
  weekly: WeeklyFile | null;
  /** Live forecast rules and accuracy sums; the month's hourly live file; live surplus per future hour. */
  live: LiveFile | null;
  liveMonth: LiveMonthFile | null;
  liveSurplus: Map<number, number>;
  /** Period of the results and the history (the live and forecast parts ignore it). */
  period: Period;
  setPeriod: (period: Period) => void;
  urgent: { event: UrgentEvent; t: number }[];
  statuses: Map<string, ParkNow>;
  counts: Record<ParkState, number>;
  /** Suggestion and its reasons for every park this hour. */
  advice: Map<string, ParkAdvice>;
  feed: FeedItem[];
  decisions: Map<string, Decision>;
  decide: (id: string, decision: Decision) => void;
  poolLabel: (pool: string) => string;
  parkName: (id: string) => string;
  go: (nav: Nav) => void;
}

export const ENGINE_ORDER = ["load", "generation", "congestion", "surplus"] as const;
export const REGION_ORDER = ["N", "NE", "SE", "S"] as const;
