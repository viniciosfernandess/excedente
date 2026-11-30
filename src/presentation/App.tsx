import { useCallback, useEffect, useMemo, useState } from "react";
import { Color } from "three";
import { useDataset } from "./data/useDataset";
import { ALL_MONTHS, DEFAULT_FILTERS, type Filters, conjuntoCurtailed, matchesScope, plantMatches, plantMetrics } from "./lib/filters";
import { MONTHS } from "../shared/format";
import { project } from "./lib/geo";
import { curtailmentColor, SOURCE_COLOR } from "./lib/palette";
import type { CameraShot } from "./scene/CameraRig";
import { layoutConjunto } from "./scene/ConjuntoFocus";
import { FOCUS_FRAME } from "./scene/FocusModel";
import { type Hover, MapScene, type SelectedConjunto } from "./scene/MapScene";
import type { Conjunto, Dataset, Selection } from "../shared/ons";
import { ConjuntoDetail, PlantDetail } from "./ui/DetailPanel";
import { type ColorMode, FilterPanel, type RankedPlant } from "./ui/FilterPanel";
import { HoverCard } from "./ui/HoverCard";
import { type HudTotals, StatsHud } from "./ui/StatsHud";
import { STAGES, type StageId, stageIndex } from "./stages";
import { Panorama } from "./ui/Panorama";
import { StageTransition } from "./ui/StageTransition";
import { TopBar } from "./ui/TopBar";
import { useSolution } from "../software/data/load";
import { Player } from "./Player";
import { Presentation } from "./Story";
import { Software } from "../software/Software";

const OVERVIEW: Omit<CameraShot, "key"> = { position: [3, 36, 30], target: [2, 0, -1], duration: 3.2 };
/** Stage 02 looks at the whole country almost from above, so no state hides behind the panels. */
const PANORAMA: Omit<CameraShot, "key"> = { position: [0.5, 92, 12.5], target: [0.5, 0, -4.3], duration: 2.4, framedAspect: 0.75 };

/** Stage 03 freezes the software on 12/ago 21:00: the Açu III / Jaguaruana II line is holding back the wind and
 * tomorrow's day-ahead plan (out at 20:00) is already published. */
const SOLUTION_SNAPSHOT_T = 223 * 24 + 21;

const NOOP = () => {};

function periodHours({ start, end }: Dataset["summary"]["period"]): number {
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  return days * 24;
}

/** The stage a link opens on: "?etapa=aovivo" or "?etapa=06" (any stage id or number); the first stage otherwise. */
function linkedStage(): StageId {
  const wanted = new URLSearchParams(window.location.search).get("etapa");
  return STAGES.find((s) => s.id === wanted || s.index === wanted?.padStart(2, "0"))?.id ?? "inicio";
}

/** Keeps "?etapa=" in the address on the current stage, so the address can be shared and survives a reload. */
function linkStage(id: StageId): void {
  const url = new URL(window.location.href);
  if (id === "inicio") url.searchParams.delete("etapa");
  else url.searchParams.set("etapa", id);
  window.history.replaceState(null, "", url);
}

function MapStage({ data }: { data: Dataset }) {
  const { plants, conjuntos, states, summary } = data;
  const [stage, setStage] = useState<StageId>(linkedStage);
  // A link straight to a later stage opens inside the presentation, with its stage bar.
  const [presenting, setPresenting] = useState(() => linkedStage() !== "inicio");
  const [transitionKey, setTransitionKey] = useState(0);
  const [userFilters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  // The national panorama always shows everything; the user's filters come back on the first stage.
  const panorama = stage === "panorama";
  const solutionStage = stage === "solucao" || stage === "resultados" || stage === "modelos" || stage === "aovivo";
  const solution = useSolution();
  const sol = solution.status === "ready" ? solution.data : null;
  // The top bar's "Central" button in stage 03 sends the software back to its control centre.
  const [homeSignal, setHomeSignal] = useState(0);
  const filters = panorama ? DEFAULT_FILTERS : userFilters;
  const [userColorMode, setColorMode] = useState<ColorMode>("curtailment");
  const colorMode = panorama ? "curtailment" : userColorMode;
  const [selection, setSelection] = useState<Selection>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [shot, setShot] = useState<CameraShot | null>(null);

  const fly = useCallback((next: Omit<CameraShot, "key">) => setShot((prev) => ({ ...next, key: (prev?.key ?? 0) + 1 })), []);
  // The opening shot only (the linked stage decides it); later stages fly in goToStage.
  useEffect(() => fly(stage === "panorama" ? PANORAMA : OVERVIEW), [fly]);

  const goToStage = useCallback(
    (id: StageId) => {
      setSelection(null);
      setHover(null);
      setStage(id);
      linkStage(id);
      setTransitionKey((key) => key + 1);
      if (id === "inicio" || id === "panorama") fly(id === "panorama" ? PANORAMA : { ...OVERVIEW, duration: 2.4 });
    },
    [fly],
  );
  const startPresentation = useCallback(() => {
    setPresenting(true);
    goToStage("panorama");
  }, [goToStage]);

  useEffect(() => {
    if (!presenting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      const position = stageIndex(stage);
      if (event.key === "Escape") setPresenting(false);
      if (event.key === "ArrowRight" && STAGES[position + 1]) goToStage(STAGES[position + 1]!.id);
      if (event.key === "ArrowLeft" && STAGES[position - 1]) goToStage(STAGES[position - 1]!.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [presenting, stage, goToStage]);

  const plantById = useMemo(() => new Map(plants.map((p) => [p.id, p])), [plants]);
  const conjuntoById = useMemo(() => new Map(conjuntos.map((c) => [c.id, c])), [conjuntos]);

  const metrics = useMemo(() => plants.map((p) => plantMetrics(p, filters.months)), [plants, filters.months]);
  const plantVisible = useMemo(
    () => plants.map((p, i) => plantMatches(p, metrics[i]!, filters, conjuntoById.get(p.conjuntoId)?.name ?? "")),
    [plants, metrics, filters, conjuntoById],
  );
  const plantColors = useMemo(
    () =>
      plants.map((p, i) =>
        colorMode === "source" ? new Color(SOURCE_COLOR[p.source]) : curtailmentColor(metrics[i]!.rate),
      ),
    [plants, metrics, colorMode],
  );

  const plantLevelOnly = filters.search.trim() !== "" || filters.onlyCurtailed;
  const conjuntoHasVisiblePlant = useMemo(() => {
    const visibleIds = new Set(plants.filter((_, i) => plantVisible[i]).map((p) => p.id));
    return conjuntos.map((c) => c.plantIds.some((id) => visibleIds.has(id)));
  }, [plants, plantVisible, conjuntos]);
  const conjuntoVisible = useMemo(
    () => conjuntos.map((c, i) => matchesScope(c, filters) && (!plantLevelOnly || conjuntoHasVisiblePlant[i]!)),
    [conjuntos, filters, plantLevelOnly, conjuntoHasVisiblePlant],
  );
  const conjuntoCut = useMemo(() => conjuntos.map((c) => conjuntoCurtailed(c, filters.months)), [conjuntos, filters.months]);
  const conjuntoColors = useMemo(
    () =>
      conjuntos.map((c) => {
        if (colorMode === "source") return new Color(SOURCE_COLOR[c.source]);
        const potential = c.generatedMwh + c.curtailedMwh;
        return curtailmentColor(potential ? c.curtailedMwh / potential : 0);
      }),
    [conjuntos, colorMode],
  );

  const activeUfs = useMemo(() => new Set(plants.filter((_, i) => plantVisible[i]).map((p) => p.uf)), [plants, plantVisible]);
  const ufs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of plants) counts.set(p.uf, (counts.get(p.uf) ?? 0) + 1);
    return [...counts].map(([uf, count]) => ({ uf, plants: count })).sort((a, b) => b.plants - a.plants);
  }, [plants]);

  const ranked = useMemo<RankedPlant[]>(
    () =>
      plants
        .flatMap((p, i) =>
          plantVisible[i]
            ? [{
                id: p.id,
                name: p.name,
                uf: p.uf,
                source: p.source,
                curtailedMwh: metrics[i]!.curtailedMwh,
                rate: metrics[i]!.rate,
                color: `#${plantColors[i]!.getHexString()}`,
              }]
            : [],
        )
        .sort((a, b) => b.curtailedMwh - a.curtailedMwh),
    [plants, plantVisible, metrics, plantColors],
  );

  const totals = useMemo<HudTotals>(() => {
    let capacityMw = 0;
    let generatedMwh = 0;
    let estimatedCurtailedMwh = 0;
    plants.forEach((p, i) => {
      if (!plantVisible[i]) return;
      capacityMw += p.capacityMw;
      generatedMwh += metrics[i]!.generatedMwh;
      estimatedCurtailedMwh += metrics[i]!.curtailedMwh;
    });
    const officialCurtailedMwh = conjuntos.reduce((sum, _, i) => sum + (conjuntoVisible[i] ? conjuntoCut[i]! : 0), 0);
    return {
      plants: ranked.length,
      conjuntos: conjuntoVisible.filter(Boolean).length,
      capacityMw,
      generatedMwh,
      estimatedCurtailedMwh,
      officialCurtailedMwh,
      plantLevelOnly,
    };
  }, [plants, plantVisible, metrics, conjuntos, conjuntoVisible, conjuntoCut, ranked.length, plantLevelOnly]);

  const membersOf = useCallback(
    (conjunto: Conjunto) => conjunto.plantIds.flatMap((id) => plantById.get(id) ?? []),
    [plantById],
  );

  const selectPlant = useCallback(
    (id: string) => {
      const plant = plantById.get(id);
      if (!plant) return;
      const [x, z] = project(plant.lon, plant.lat);
      setSelection({ kind: "plant", id });
      // Turbines are tall and narrow; solar blocks are wide and low, so each gets its own framing.
      const center = FOCUS_FRAME[plant.source].center;
      fly(
        plant.source === "wind"
          ? { position: [x + 1.8, 2.3, z + 5.2], target: [x, center, z], duration: 1.8 }
          : { position: [x + 1.2, 1.7, z + 2.6], target: [x, center, z], duration: 1.8 },
      );
    },
    [plantById, fly],
  );
  const selectConjunto = useCallback(
    (id: string) => {
      const conjunto = conjuntoById.get(id);
      if (!conjunto) return;
      const { center, radius } = layoutConjunto(conjunto, membersOf(conjunto));
      const [x, z] = center;
      const distance = Math.max(radius * 3, 2.6);
      setSelection({ kind: "conjunto", id });
      fly({ position: [x + distance * 0.3, distance * 0.75, z + distance * 0.85], target: [x, 0.1, z], duration: 1.8 });
    },
    [conjuntoById, membersOf, fly],
  );

  const selectedPlant = selection?.kind === "plant" ? (plantById.get(selection.id) ?? null) : null;
  const selectedConjunto = selection?.kind === "conjunto" ? conjuntoById.get(selection.id) : undefined;
  const conjuntoFocus = useMemo<SelectedConjunto | null>(() => {
    if (!selectedConjunto) return null;
    const members = membersOf(selectedConjunto);
    const colors = new Map(
      members.map((p) => [p.id, `#${curtailmentColor(plantMetrics(p, ALL_MONTHS).rate).getHexString()}`]),
    );
    return { conjunto: selectedConjunto, layout: layoutConjunto(selectedConjunto, members), colors };
  }, [selectedConjunto, membersOf]);
  const selectedAccent = selectedPlant
    ? `#${curtailmentColor(plantMetrics(selectedPlant, ALL_MONTHS).rate).getHexString()}`
    : "#ffffff";
  const [from, to] = filters.months;
  const periodLabel = `${from === to ? MONTHS[from] : `${MONTHS[from]}–${MONTHS[to]}`} 2026`;
  const hoursInPeriod = periodHours(summary.period);

  const ufHeat = useMemo(() => {
    const max = Math.max(...Object.values(summary.byUf).map((u) => u.curtailedMwh));
    return new Map(Object.entries(summary.byUf).map(([uf, u]) => [uf, Math.sqrt(u.curtailedMwh / max)]));
  }, [summary]);

  let hoverCard = null;
  if (hover?.kind === "plant") {
    const index = plants.findIndex((p) => p.id === hover.id);
    const plant = plants[index];
    if (plant) {
      hoverCard = (
        <HoverCard
          hover={hover}
          title={plant.name}
          subtitle={plant.municipality}
          curtailedMwh={metrics[index]!.curtailedMwh}
          rate={metrics[index]!.rate}
          official={false}
        />
      );
    }
  } else if (hover?.kind === "conjunto") {
    const index = conjuntos.findIndex((c) => c.id === hover.id);
    const conjunto = conjuntos[index];
    if (conjunto) {
      hoverCard = (
        <HoverCard
          hover={hover}
          title={conjunto.name}
          subtitle={`Pátio · ${conjunto.plantIds.length} usinas · ${conjunto.uf}`}
          curtailedMwh={conjuntoCut[index]!}
          official
        />
      );
    }
  }

  const topBar = (
    <TopBar
      stage={stage}
      presenting={presenting}
      onSelectStage={goToStage}
      onStart={startPresentation}
      onExit={() => setPresenting(false)}
      onOverview={() => {
        if (solutionStage) {
          setHomeSignal((n) => n + 1);
          return;
        }
        setSelection(null);
        fly({ ...OVERVIEW, duration: 1.8 });
      }}
    />
  );

  // Stage 03 is the ONS software itself: no map, no stage 01/02 panels, only the top bar and the software.
  if (solutionStage) {
    return (
      <div className="stage stage--software">
        {topBar}
        {sol ? (
          <>
            {stage === "aovivo" ? (
              <Player data={sol} conjuntos={conjuntos} homeSignal={homeSignal} />
            ) : (
              <Software data={sol} conjuntos={conjuntos} t={stage === "solucao" ? SOLUTION_SNAPSHOT_T : sol.overview.period.hours - 1} homeSignal={homeSignal} />
            )}
            {(stage === "resultados" || stage === "modelos") && <Presentation key={stage} data={sol} view={stage === "resultados" ? "results" : "models"} />}
          </>
        ) : (
          <div className="sol-loading">{solution.status === "error" ? solution.message : "Carregando a simulação…"}</div>
        )}
        {transitionKey > 0 && <StageTransition key={transitionKey} stage={STAGES[stageIndex(stage)]!} />}
      </div>
    );
  }

  return (
    <div className="stage">
      <MapScene
        states={states}
        plants={plants}
        plantVisible={plantVisible}
        plantColors={plantColors}
        conjuntos={conjuntos}
        conjuntoVisible={conjuntoVisible}
        conjuntoColors={conjuntoColors}
        conjuntoCurtailed={conjuntoCut}
        activeUfs={activeUfs}
        selectedPlant={selectedPlant}
        selectedConjunto={conjuntoFocus}
        selectedAccent={selectedAccent}
        heat={panorama ? ufHeat : null}
        regionTotals={panorama ? summary.byRegion : null}
        shot={shot}
        onHover={setHover}
        onSelectPlant={panorama ? NOOP : selectPlant}
        onSelectConjunto={panorama ? NOOP : selectConjunto}
        onClearSelection={() => setSelection(null)}
      >
      </MapScene>
      <div className="scanlines" aria-hidden />
      {hoverCard}
      {topBar}
      {panorama ? (
        <Panorama key="panorama" summary={summary} conjuntos={conjuntos} presenting={presenting} />
      ) : (
        <>
          <FilterPanel
            filters={userFilters}
            onChange={setFilters}
            ufs={ufs}
            ranked={ranked}
            matchCount={ranked.length}
            selectedId={selectedPlant?.id ?? null}
            onSelectPlant={selectPlant}
            colorMode={userColorMode}
            onColorMode={setColorMode}
          />
          {selectedPlant && (
            <PlantDetail
              plant={selectedPlant}
              conjunto={conjuntoById.get(selectedPlant.conjuntoId)}
              months={filters.months}
              periodHours={hoursInPeriod}
              onClose={() => setSelection(null)}
              onSelectConjunto={selectConjunto}
            />
          )}
          {selectedConjunto && (
            <ConjuntoDetail
              conjunto={selectedConjunto}
              plants={membersOf(selectedConjunto)}
              months={filters.months}
              periodHours={hoursInPeriod}
              onClose={() => setSelection(null)}
              onSelectPlant={selectPlant}
            />
          )}
          <StatsHud totals={totals} colorMode={colorMode} periodLabel={periodLabel} />
        </>
      )}
      {transitionKey > 0 && <StageTransition key={transitionKey} stage={STAGES[stageIndex(stage)]!} />}
    </div>
  );
}

export function App() {
  const state = useDataset();
  if (state.status === "loading") return <div className="splash">Carregando dados do ONS…</div>;
  if (state.status === "error") return <div className="splash splash--error">{state.message}</div>;
  return <MapStage data={state.data} />;
}
