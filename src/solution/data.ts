import { useEffect, useState } from "react";
import type { HoursFile, LiveFile, LiveMonthFile, MeterFile, Offer, ParkSeries, ParksFile, ParksMonthFile, SolutionData, WeeklyFile } from "./types";

const base = () => `${import.meta.env.BASE_URL}data/solution/`;

async function fetchJson<T>(name: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(base() + name, { signal });
  if (!response.ok) throw new Error(`Falha ao carregar ${name} (${response.status}). Rode: npm run engine`);
  return (await response.json()) as T;
}

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

export function useSolution(): Load<SolutionData> {
  const [state, setState] = useState<Load<SolutionData>>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchJson<SolutionData["overview"]>("overview.json", controller.signal),
      fetchJson<SolutionData["clients"]>("clients.json", controller.signal),
      fetchJson<SolutionData["zones"]>("zones.json", controller.signal),
      fetchJson<SolutionData["engines"]>("engines.json", controller.signal),
      fetchJson<SolutionData["urgent"]>("urgent.json", controller.signal),
    ])
      .then(([overview, clients, zones, engines, urgent]) => setState({ status: "ready", data: { overview, clients, zones, engines, urgent } }))
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, []);
  return state;
}

const cache = new Map<string, Promise<unknown>>();

function cached<T>(name: string): Promise<T> {
  let hit = cache.get(name);
  if (!hit) {
    hit = fetchJson<T>(name).catch((error: unknown) => {
      cache.delete(name);
      throw error;
    });
    cache.set(name, hit);
  }
  return hit as Promise<T>;
}

/** Month files (hours, offers, meter, parks), loaded on demand and kept in memory. */
export function useMonthFile<T extends HoursFile | Offer[] | MeterFile | ParksMonthFile | LiveMonthFile>(
  kind: "hours" | "offers" | "meter" | "parks" | "live",
  month: string | null,
): T | null {
  return useCachedFile<T>(month ? `${kind}-${month}.json` : null);
}

/** Per-park aggregates for the whole replay. */
export function useParks(): ParksFile | null {
  return useCachedFile<ParksFile>("parks.json");
}

/** Indicative surplus for the coming week, as known on each day. */
export function useWeekly(): WeeklyFile | null {
  return useCachedFile<WeeklyFile>("weekly.json");
}

/** Live forecast rules, per-day accuracy sums and the ONS plan against what happened. */
export function useLive(): LiveFile | null {
  return useCachedFile<LiveFile>("live.json");
}

/** Hourly potential and forecast of one park, loaded when its screen opens. */
export function useParkSeries(id: string | null): ParkSeries | null {
  return useCachedFile<ParkSeries>(id ? `parks/${encodeURIComponent(id)}.json` : null);
}

function useCachedFile<T>(key: string | null): T | null {
  const [data, setData] = useState<{ key: string; value: T } | null>(null);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    cached<T>(key)
      .then((value) => alive && setData({ key, value }))
      .catch(() => alive && setData(null));
    return () => {
      alive = false;
    };
  }, [key]);
  return data && data.key === key ? data.value : null;
}

/** Month (YYYY-MM) of an hour index, given the replay start. */
export function monthOf(start: string, t: number): string {
  const date = new Date(`${start}T00:00:00`);
  date.setHours(date.getHours() + t);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

export function dateOf(start: string, t: number): Date {
  const date = new Date(`${start}T00:00:00`);
  date.setHours(date.getHours() + t);
  return date;
}
