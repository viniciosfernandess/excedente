import type { Conjunto, Plant, Region, Source } from "../../shared/ons";

export interface Filters {
  sources: Source[];
  regions: Region[];
  /** Empty means every state. */
  ufs: string[];
  /** Inclusive month indexes (0 = January). */
  months: [number, number];
  search: string;
  onlyCurtailed: boolean;
}

export const ALL_MONTHS: [number, number] = [0, 9];

export const DEFAULT_FILTERS: Filters = {
  sources: ["wind", "solar"],
  regions: ["NE", "SE", "S", "N"],
  ufs: [],
  months: ALL_MONTHS,
  search: "",
  onlyCurtailed: false,
};

interface PeriodMetrics {
  generatedMwh: number;
  curtailedMwh: number;
  /** Curtailed share of the potential (generated + curtailed). */
  rate: number;
}

function sumRange(values: number[], [from, to]: [number, number]): number {
  let total = 0;
  for (let i = from; i <= to; i++) total += values[i] ?? 0;
  return total;
}

export function plantMetrics(plant: Plant, months: [number, number]): PeriodMetrics {
  const generatedMwh = sumRange(plant.monthly.generated, months);
  const curtailedMwh = sumRange(plant.monthly.curtailed, months);
  const potential = generatedMwh + curtailedMwh;
  return { generatedMwh, curtailedMwh, rate: potential > 0 ? curtailedMwh / potential : 0 };
}

export function conjuntoCurtailed(conjunto: Conjunto, months: [number, number]): number {
  return sumRange(conjunto.monthly.curtailed, months);
}

function normalize(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/** Attribute filters shared by plants and conjuntos (search and curtailment apply to plants only). */
export function matchesScope(item: { source: Source; region: Region; uf: string }, filters: Filters): boolean {
  return (
    filters.sources.includes(item.source) &&
    filters.regions.includes(item.region) &&
    (filters.ufs.length === 0 || filters.ufs.includes(item.uf))
  );
}

export function plantMatches(plant: Plant, metrics: PeriodMetrics, filters: Filters, conjuntoName: string): boolean {
  if (!matchesScope(plant, filters)) return false;
  if (filters.onlyCurtailed && metrics.curtailedMwh <= 0) return false;
  const query = normalize(filters.search.trim());
  if (!query) return true;
  return [plant.name, plant.municipality, conjuntoName, plant.id].some((field) => normalize(field).includes(query));
}

export function isDefault(filters: Filters): boolean {
  return (
    filters.sources.length === 2 &&
    filters.regions.length === 4 &&
    filters.ufs.length === 0 &&
    filters.months[0] === ALL_MONTHS[0] &&
    filters.months[1] === ALL_MONTHS[1] &&
    !filters.search.trim() &&
    !filters.onlyCurtailed
  );
}
