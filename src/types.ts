export type Source = "wind" | "solar";
export type Region = "NE" | "SE" | "S" | "N";
export type Reason = "ENE" | "CNF" | "REL";

export type Origin = "SIS" | "LOC";

export type ByReason = Record<Reason, number>;
export type ByOrigin = Record<Origin, number>;

/** One ONS restriction behind the curtailment, with its official description (e.g. the transmission line). */
export interface Restriction {
  reason: Reason;
  origin: Origin;
  description: string;
  mwh: number;
  hours: number;
}

/** One ONS-dispatched plant. Curtailment values are plant-level estimates (see analysis/export_web_data.py). */
export interface Plant {
  id: string;
  name: string;
  conjuntoId: string;
  source: Source;
  region: Region;
  uf: string;
  modality: string;
  ceg: string;
  municipality: string;
  lat: number;
  lon: number;
  locationApproximate: boolean;
  capacityMw: number;
  generatedMwh: number;
  curtailedMwh: number;
  /** Half-hours in which the plant lost output to a restriction. */
  curtailedHours: number;
  /** Half-hours in which its pátio was under an ONS restriction order. */
  restrictedHours: number;
  curtailedDays: number;
  longestCurtailmentHours: number;
  peakCurtailmentMw: number;
  peakCurtailmentAt: string | null;
  peakGenerationMw: number;
  curtailedByReason: ByReason;
  curtailedHoursByReason: ByReason;
  curtailedByOrigin: ByOrigin;
  /** Curtailed energy valued at the ONS CMO of each half hour (R$). */
  lostValueBrl: number;
  /** Curtailed energy valued at the submarket's average CMO over the period (R$). */
  lostValueFixedBrl: number;
  /** Hours from the plant's first generation to the end of the period (new plants start mid-year). */
  operatingHours: number;
  /** Delivered energy ÷ (capacity × operating hours). */
  capacityFactor: number | null;
  avgWindMs: number | null;
  avgIrradianceWm2: number | null;
  monthly: {
    generated: number[];
    curtailed: number[];
    curtailedHours: number[];
    /** Average wind (m/s) or irradiance (W/m²) per month. */
    weather: (number | null)[];
  };
  /** Energy summed by hour of day over the whole period. */
  hourly: { generated: number[]; curtailed: number[] };
  topRestrictions: Restriction[];
}

/** One ONS dispatch unit ("pátio"). Curtailment values are official ONS figures. */
export interface Conjunto {
  id: string;
  name: string;
  source: Source;
  region: Region;
  uf: string;
  connectionPoint: string;
  operator: string;
  plantIds: string[];
  lat: number;
  lon: number;
  capacityMw: number;
  generatedMwh: number;
  curtailedMwh: number;
  curtailedByReason: ByReason;
  curtailedByOrigin: ByOrigin;
  lostValueBrl: number;
  lostValueFixedBrl: number;
  restrictedHours: number;
  restrictedHoursByReason: ByReason;
  restrictedDays: number;
  monthly: { generated: number[]; curtailed: number[] };
  topRestrictions: Restriction[];
}

export interface Totals {
  generatedMwh: number;
  curtailedMwh: number;
  plants: number;
  capacityMw: number;
}

/** National view. Energy is official (sum of conjuntos); the daily profile sums plant estimates. */
export interface Summary {
  period: { start: string; end: string };
  sources: string[];
  plantCount: number;
  conjuntoCount: number;
  operatorCount: number;
  connectionPointCount: number;
  restrictionTextCount: number;
  capacityMw: number;
  /** Σ capacity × operating hours, the denominator of the national capacity factor. */
  capacityHoursMwh: number;
  generatedMwh: number;
  curtailedMwh: number;
  plantEstimatedCurtailedMwh: number;
  curtailedByReason: ByReason;
  curtailedByOrigin: ByOrigin;
  bySource: Record<Source, Totals>;
  byRegion: Record<Region, Totals>;
  byUf: Record<string, Totals>;
  monthly: { generated: number[]; curtailed: number[] };
  hourly: { generated: number[]; curtailed: number[] };
  /** First day of the heatmap (ISO date). */
  heatmapStart: string;
  /** Official curtailment (MWh) per day (rows) and hour (columns). */
  heatmapMwh: number[][];
  peakCurtailmentMw: number;
  peakCurtailmentAt: string;
  curtailedHours: number;
  /** Hours in which at least one pátio was restricted for each reason / origin (they overlap). */
  curtailedHoursByReason: ByReason;
  curtailedHoursByOrigin: ByOrigin;
  curtailedDays: number;
  /** Average national curtailment (MW) over the half hours with any curtailment. */
  avgCurtailmentMwWhileCutting: number;
  /** Official curtailment per ISO weekday, Monday first. */
  weekdayCurtailedMwh: number[];
  hourlyCurtailedBySource: Record<Source, number[]>;
  topRestrictions: (Restriction & { conjuntos: number })[];
  value: NationalValue;
}

/** Curtailed energy in reais, priced with the ONS half-hourly marginal operation cost (CMO). */
export interface NationalValue {
  /** Priced at the CMO of the very half hour of each cut. */
  lostAtMomentBrl: number;
  /** Priced at each submarket's average CMO over the period ("fixed" reference price). */
  lostAtFixedBrl: number;
  /** Energy-weighted average CMO while curtailing (R$/MWh). */
  avgPriceWhileCutting: number;
  byRegionBrl: Record<Region, number>;
  byReasonBrl: ByReason;
  monthlyBrl: number[];
  cmoPeriodAvg: Record<Region, number>;
  cmoWhileCutting: Record<Region, number>;
  /** Share of the curtailed energy cut while the CMO was (practically) zero. */
  zeroPriceShare: number;
  /** Days missing from the ONS CMO file, filled with neighbouring days. */
  imputedDays: string[];
}

export interface StateShape {
  uf: string;
  name: string;
  /** Outer rings as [lon, lat] pairs, one per polygon. */
  rings: [number, number][][];
}

export interface Dataset {
  plants: Plant[];
  conjuntos: Conjunto[];
  summary: Summary;
  states: StateShape[];
}

export type Selection =
  | { kind: "plant"; id: string }
  | { kind: "conjunto"; id: string }
  | null;
