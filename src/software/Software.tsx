import { useCallback, useEffect, useMemo, useState } from "react";
import { dateOf, monthOf, useLive, useMonthFile, useParks, useWeekly } from "./data/load";
import { poolLabel as labelPool } from "./data/labels";
import { useBroadcastReplay } from "./data/replay";
import type { HoursFile, LiveMonthFile, LiveRun, Offer, ParksMonthFile, SolutionData } from "./data/types";
import type { Conjunto } from "../shared/ons";
import { buildFeed, countStates, hourIndex, indexParksMonth, parkAdvice, parkStatuses } from "./model";
import { Central } from "./screens/Central";
import { Forecasts } from "./screens/Forecasts";
import { Market } from "./screens/Market";
import { Park } from "./screens/Park";
import { Parks } from "./screens/Parks";
import { Results } from "./screens/Results";
import type { Decision, Nav, Screen, SoftwareContext } from "./context";
import { DAY_AHEAD_ISSUE_HOUR, type Period, updatedSurplus } from "./ops";

const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MONTHS_SHORT = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

const RAIL: { screen: Screen; icon: string; label: string }[] = [
  { screen: "central", icon: "◉", label: "Central" },
  { screen: "parques", icon: "▦", label: "Parques" },
  { screen: "mercado", icon: "⇄", label: "Mercado" },
  { screen: "previsoes", icon: "◎", label: "Previsões" },
  { screen: "resultado", icon: "∑", label: "Resultado" },
];

function keyOf(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function readHash(): Nav {
  const [, screen, id] = window.location.hash.split("/");
  if (screen === "parque" && id) return { screen: "parque", parkId: decodeURIComponent(id) };
  if (RAIL.some((r) => r.screen === screen)) return { screen: screen as Screen, parkId: null };
  return { screen: "central", parkId: null };
}

/** Navigation mirrored to the URL hash so the browser back button works inside the software. */
function useNav(): [Nav, (next: Nav) => void] {
  const [nav, setNav] = useState<Nav>(readHash);
  useEffect(() => {
    const onHash = () => setNav(readHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((next: Nav) => {
    window.location.hash = next.screen === "parque" && next.parkId ? `/parque/${encodeURIComponent(next.parkId)}` : `/${next.screen}`;
  }, []);
  return [nav, go];
}

interface Props {
  data: SolutionData;
  conjuntos: Conjunto[];
  /** The frozen moment (replay hour index) the software is shown at. Stage 03 is a still snapshot. */
  t: number;
  /** Increments when the top bar asks to go back to the control centre. */
  homeSignal: number;
  /** Stage 06 plays the replay hour by hour instead of freezing one moment. */
  replay?: boolean;
  /** A window just redone by the live server: its hours and offers take the place of the recorded ones. */
  liveRun?: LiveRun | null;
}

/** The recorded month with the live window's hours laid over it. */
function overlayHours(file: HoursFile | null, live: LiveRun | null | undefined): HoursFile | null {
  if (!file || !live) return file;
  const fresh = new Map(live.hours.rows.map((row) => [row.t, row]));
  return { clients: live.hours.clients, rows: file.rows.map((row) => fresh.get(row.t) ?? row) };
}

function overlayOffers(offers: Offer[] | null, live: LiveRun | null | undefined): Offer[] | null {
  if (!offers || !live) return offers;
  const days = new Set(live.offers.map((o) => o.day));
  return [...offers.filter((o) => !days.has(o.day)), ...live.offers];
}

export function Software({ data, conjuntos, t, homeSignal, replay = false, liveRun = null }: Props) {
  const [nav, go] = useNav();
  const [decisions, setDecisions] = useState<Map<string, Decision>>(new Map());
  const start = data.overview.period.start;
  const month = monthOf(start, t);
  const recordedHours = useMonthFile<HoursFile>("hours", month);
  const recordedOffers = useMonthFile<Offer[]>("offers", month);
  useBroadcastReplay(t);
  const hours = useMemo(() => overlayHours(recordedHours, liveRun), [recordedHours, liveRun]);
  const offers = useMemo(() => overlayOffers(recordedOffers, liveRun), [recordedOffers, liveRun]);
  const parksMonth = useMonthFile<ParksMonthFile>("parks", month);
  const parks = useParks();
  const weekly = useWeekly();
  const live = useLive();
  const liveMonth = useMonthFile<LiveMonthFile>("live", month);
  const [period, setPeriod] = useState<Period>("today");
  // On the last day of the replay there is no tomorrow to load (no file past October).
  const tomorrowMonth = t + 24 < data.overview.period.hours ? monthOf(start, t + 24) : null;
  const recordedNextHours = useMonthFile<HoursFile>("hours", tomorrowMonth);
  const recordedNextOffers = useMonthFile<Offer[]>("offers", tomorrowMonth);
  const nextHours = useMemo(() => overlayHours(recordedNextHours, liveRun), [recordedNextHours, liveRun]);
  const nextOffers = useMemo(() => overlayOffers(recordedNextOffers, liveRun), [recordedNextOffers, liveRun]);

  useEffect(() => {
    if (homeSignal > 0) go({ screen: "central", parkId: null });
  }, [homeSignal, go]);

  const date = dateOf(start, t);
  const dayKey = keyOf(date);
  const tomorrowKey = keyOf(dateOf(start, t + 24));
  const hour = hours?.rows.find((row) => row.t === t) ?? null;
  const next = hours?.rows.find((row) => row.t === t + 1) ?? null;
  const dayStart = t - (t % 24);
  const dayRows = useMemo(() => hours?.rows.filter((row) => row.t >= dayStart && row.t < dayStart + 24) ?? [], [hours, dayStart]);
  const tomorrowRows = useMemo(() => nextHours?.rows.filter((row) => row.t >= dayStart + 24 && row.t < dayStart + 48) ?? [], [nextHours, dayStart]);
  const tomorrowOffers = nextOffers;
  // Live surplus forecast for the next hours: only over hours whose day-ahead forecast is already published.
  const liveSurplus = useMemo(
    () => updatedSurplus(t % 24 >= DAY_AHEAD_ISSUE_HOUR ? [...dayRows, ...tomorrowRows] : dayRows, t, live?.agents.surplus),
    [dayRows, tomorrowRows, t, live],
  );
  const parkRows = useMemo(() => indexParksMonth(parksMonth), [parksMonth]);
  const conjuntoById = useMemo(() => new Map(conjuntos.map((c) => [c.id, c])), [conjuntos]);
  const zoneById = useMemo(() => new Map(data.zones.map((z) => [z.id, z])), [data.zones]);
  const parkName = useCallback((id: string) => conjuntoById.get(id)?.name ?? id, [conjuntoById]);
  const poolLabel = useCallback((pool: string) => labelPool(pool, zoneById, parkName), [zoneById, parkName]);
  const urgent = useMemo(() => data.urgent.map((event) => ({ event, t: hourIndex(start, event.detectedAt) })), [data.urgent, start]);

  const statuses = useMemo(
    () => parkStatuses(conjuntos, parks, month, parkRows.get(t), hour, next),
    [conjuntos, parks, month, parkRows, t, hour, next],
  );
  const counts = useMemo(() => countStates(statuses), [statuses]);
  const priceShares = data.overview.priceShares;
  const feed = useMemo(
    () => buildFeed({ t, dayKey, tomorrowKey, dayRows, hour, offers, tomorrowOffers, tomorrowRows, urgent, statuses, priceShares, poolLabel, parkName }),
    [t, dayKey, tomorrowKey, dayRows, hour, offers, tomorrowOffers, tomorrowRows, urgent, statuses, priceShares, poolLabel, parkName],
  );
  const advice = useMemo(
    () => new Map([...statuses.values()].map((s) => [s.id, parkAdvice(s, { hour, next, feed, poolLabel })])),
    [statuses, hour, next, feed, poolLabel],
  );
  // While the replay plays, reductions of hours already gone count as approved by the operator, so only the
  // current hour waits for a decision.
  useEffect(() => {
    if (!replay) return;
    const stale = feed.filter((item) => item.actionable && item.t < t && !decisions.has(item.id));
    if (stale.length) setDecisions((prev) => new Map([...prev, ...stale.map((item) => [item.id, "approved"] as const)]));
  }, [replay, feed, t, decisions]);
  const pending = feed.filter((item) => item.actionable && !decisions.has(item.id)).length;

  const ctx: SoftwareContext = {
    data, conjuntos, conjuntoById, parks, parkRows, t, month, date, dayKey, hour, next, dayRows, offers, urgent,
    tomorrowKey, tomorrowRows, tomorrowOffers, weekly, period, setPeriod, live, liveMonth, liveSurplus,
    statuses, counts, advice, feed, decisions, poolLabel, parkName, go,
    decide: (id, decision) => setDecisions((prev) => new Map(prev).set(id, decision)),
  };

  return (
    <div className="sw-app">
      <SnapshotBar date={date} replay={replay} live={Boolean(liveRun)} />
      <nav className="sw-rail" aria-label="Telas do software">
        {RAIL.map((item) => (
          <button
            key={item.screen}
            className={nav.screen === item.screen || (item.screen === "parques" && nav.screen === "parque") ? "on" : ""}
            onClick={() => go({ screen: item.screen, parkId: null })}
          >
            <span aria-hidden>{item.icon}</span>
            {item.label}
            {item.screen === "central" && pending > 0 && <em className="sw-badge">{pending}</em>}
          </button>
        ))}
        <a className="sw-rail__client" href={`${import.meta.env.BASE_URL}cliente.html?t=${t}`} target="_blank" rel="noreferrer">
          <span aria-hidden>↗</span>App do cliente
        </a>
      </nav>
      <main className="sw-main">
        {nav.screen === "central" && <Central ctx={ctx} />}
        {nav.screen === "parques" && <Parks ctx={ctx} />}
        {nav.screen === "parque" && nav.parkId && <Park ctx={ctx} id={nav.parkId} />}
        {nav.screen === "mercado" && <Market ctx={ctx} />}
        {nav.screen === "previsoes" && <Forecasts ctx={ctx} />}
        {nav.screen === "resultado" && <Results ctx={ctx} />}
      </main>
    </div>
  );
}

/** Stage 03 shows the software frozen at one moment: a status bar says which, so nobody expects it to move. */
function SnapshotBar({ date, replay, live }: { date: Date; replay: boolean; live: boolean }) {
  return (
    <div className="sw-status" role="status">
      <span className={replay ? "sw-status__snap sw-status__snap--live" : "sw-status__snap"}>{replay ? "▶ Rodando" : "❚❚ Snapshot"}</span>
      <strong>
        {WEEKDAYS[date.getDay()]} {date.getDate()}/{MONTHS_SHORT[date.getMonth()]}/{date.getFullYear()} · {String(date.getHours()).padStart(2, "0")}:00
      </strong>
      <span className="muted">
        {live
          ? "recalculado agora no servidor: modelos treinados, previsões, Outcome com o Claude e mercado · dados reais do ONS"
          : replay
            ? "reprodução do 2026 hora a hora · dados reais do ONS · decisões simuladas"
            : "software parado neste momento · dados reais do ONS · decisões simuladas"}
      </span>
    </div>
  );
}
