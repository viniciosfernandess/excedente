import { useEffect, useState } from "react";
import type { Conjunto, Dataset, Plant, StateShape, Summary } from "../../shared/ons";

type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: Dataset };

async function fetchJson<T>(name: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}data/${name}`, { signal });
  if (!response.ok) throw new Error(`Falha ao carregar ${name} (${response.status})`);
  return (await response.json()) as T;
}

export function useDataset(): LoadState {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchJson<Plant[]>("plants.json", controller.signal),
      fetchJson<Conjunto[]>("conjuntos.json", controller.signal),
      fetchJson<Summary>("summary.json", controller.signal),
      fetchJson<StateShape[]>("states.json", controller.signal),
      // 3D labels are drawn to canvases, so the web fonts must be ready first.
      document.fonts.ready,
    ])
      .then(([plants, conjuntos, summary, states]) =>
        setState({ status: "ready", data: { plants, conjuntos, summary, states } }),
      )
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => controller.abort();
  }, []);

  return state;
}
