import { useEffect, useMemo, useRef, useState } from "react";
import { dateOf } from "../software/data/load";
import { percent } from "../shared/format";
import type { LiveRun, SolutionData } from "../software/data/types";
import type { Conjunto } from "../shared/ons";
import { ENGINE_ORDER } from "../software/context";
import { describeChange } from "../software/screens/Forecasts";
import { Software } from "../software/Software";
import { track } from "./track";

/** Moments of the 2026 replay where a lot happens, each played for a stretch of hours. */
const PRESETS: { id: string; title: string; hint: string; day: number; hour: number; hours: number }[] = [
  { id: "gargalo", title: "12/ago · gargalo travando no RN", hint: "a linha Açu III / Jaguaruana II prende o vento à noite", day: 223, hour: 6, hours: 42 },
  { id: "pico", title: "16/ago · maior corte do ano", hint: "400 GWh de sobra num domingo de vento forte", day: 227, hour: 5, hours: 30 },
  { id: "travas", title: "11/mar · dia com mais travas", hint: "84 travas de rede sem previsão, ofertas urgentes em 60 min", day: 69, hour: 5, hours: 30 },
  { id: "venda", title: "02–03/ago · plano de véspera e Outcome", hint: "plano das 20h no domingo; segunda vende 72% da sobra e o Outcome roda", day: 213, hour: 17, hours: 36 },
  { id: "opus", title: "29–30/mar · Claude Opus entra", hint: "depois de 3 semanas sem melhora, o Opus propõe e o juiz aprova", day: 87, hour: 18, hours: 30 },
];
const SPEEDS = [
  { label: "1×", ms: 2400 },
  { label: "2×", ms: 1200 },
  { label: "4×", ms: 600 },
];
const MODEL_NAME: Record<(typeof ENGINE_ORDER)[number], string> = { load: "Carga", generation: "Geração", congestion: "Rede", surplus: "Sobra" };
const WEEKDAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

interface LiveJob {
  status: "starting" | "queued" | "running" | "done" | "error";
  ahead: number;
  log: { s: number; line: string }[];
  error?: string;
}

/** Whether this server runs live windows (engine/live/server.py, LIVE_RUNS); off on Railway, where retraining
 * the four models does not fit the 8 GB of the plan. */
function useLiveEnabled() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  useEffect(() => {
    fetch("/api/live/health")
      .then((r) => (r.ok ? r.json() : { live: false }))
      .then((h) => setEnabled(h.live === true))
      .catch(() => setEnabled(false));
  }, []);
  return enabled;
}

/** Asks the live server (engine/live/server.py) to redo a window and follows it until the result arrives. */
function useLiveRun(onDone: (preset: string, run: LiveRun) => void) {
  const [jobs, setJobs] = useState<Record<string, LiveJob>>({});
  const start = async (preset: string) => {
    setJobs((j) => ({ ...j, [preset]: { status: "starting", ahead: 0, log: [] } }));
    const fail = (error: string) => setJobs((j) => ({ ...j, [preset]: { ...(j[preset] ?? { ahead: 0, log: [] }), status: "error", error } }));
    try {
      const res = await fetch("/api/live/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ preset }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.job) return fail(body.error ?? "servidor ao vivo indisponível");
      for (;;) {
        await new Promise((r) => setTimeout(r, 1500));
        const poll = await fetch(`/api/live/job/${body.job}`);
        if (!poll.ok) return fail("a execução foi perdida no servidor");
        const job = await poll.json();
        setJobs((j) => ({ ...j, [preset]: { status: job.status, ahead: job.ahead, log: job.log } }));
        if (job.status === "done") return onDone(preset, job.result as LiveRun);
        if (job.status === "error") return fail("a execução falhou no servidor");
      }
    } catch {
      fail("servidor ao vivo indisponível");
    }
  };
  return { jobs, start };
}

const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * Stage 06: the software running. It plays the recorded 2026 replay hour by hour (every forecast, offer, purchase,
 * lock and decision was computed without seeing the future), so it is exact and instant; on Mondays it shows what
 * each Outcome Engine decided that week, with the architect's own words.
 */
export function Player({ data, conjuntos, homeSignal }: { data: SolutionData; conjuntos: Conjunto[]; homeSignal: number }) {
  const [presetId, setPresetId] = useState(PRESETS[0]!.id);
  const preset = PRESETS.find((p) => p.id === presetId)!;
  const first = preset.day * 24 + preset.hour;
  const last = Math.min(first + preset.hours, data.overview.period.hours - 1);
  const [t, setT] = useState(first);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(0);
  const [closedWeek, setClosedWeek] = useState<string | null>(null);
  const [runs, setRuns] = useState<Record<string, LiveRun>>({});
  const [closedLive, setClosedLive] = useState<string | null>(null);
  const liveEnabled = useLiveEnabled();
  const [offNotice, setOffNotice] = useState(false);
  const shown = useRef(presetId);
  shown.current = presetId;
  const live = useLiveRun((id, run) => {
    setRuns((r) => ({ ...r, [id]: run }));
    setClosedLive(null);
    const p = PRESETS.find((x) => x.id === id)!;
    if (id === shown.current) {
      setT(p.day * 24 + p.hour); // play the fresh window from its start
      setPlaying(true);
    }
  });
  const liveRun = runs[presetId] ?? null;
  const job = live.jobs[presetId];
  const busy = job && ["starting", "queued", "running"].includes(job.status);

  // Reset the clock in the click itself: an effect would run alongside the "reached the end" check below while
  // t still held the previous moment's hour, and pause the new one whenever that hour lay past its end.
  const selectPreset = (p: (typeof PRESETS)[number]) => {
    track("preset", p.id);
    setPresetId(p.id);
    setT(p.day * 24 + p.hour);
    setPlaying(true);
  };

  useEffect(() => track("open", presetId), []); // once, when the stage opens

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => setT((v) => (v >= last ? v : v + 1)), SPEEDS[speed]!.ms);
    return () => window.clearInterval(id);
  }, [playing, speed, last]);

  useEffect(() => {
    if (t >= last) setPlaying(false);
  }, [t, last]);

  const date = dateOf(data.overview.period.start, t);
  const monday = date.getDay() === 1 ? isoDate(date) : null;
  const cycle = useMemo(
    () =>
      monday
        ? ENGINE_ORDER.map((name) => ({ name, row: data.engines.engines[name]?.validation?.log.find((w) => w.week === monday) ?? null })).filter((x) => x.row)
        : [],
    [monday, data.engines],
  );

  return (
    <>
      <Software data={data} conjuntos={conjuntos} t={t} homeSignal={homeSignal} replay liveRun={liveRun} />
      <div className="pl" role="region" aria-label="Reprodução do software">
        <div className="pl__controls">
          <button className="pl__play" onClick={() => {
              if (!playing) track("play", presetId);
              if (t >= last) {
                setT(first);
                setPlaying(true);
              } else setPlaying(!playing);
            }} aria-label={playing ? "Pausar" : "Rodar"}>
            {playing ? "❚❚" : t >= last ? "↺" : "▶"}
          </button>
          <div className="pl__clock">
            <b>
              {WEEKDAYS[date.getDay()]} {date.getDate()}/{MONTHS[date.getMonth()]} · {String(date.getHours()).padStart(2, "0")}:00
            </b>
            <small>{preset.hint}</small>
          </div>
          <input
            className="pl__scrub"
            type="range"
            min={first}
            max={last}
            value={t}
            onChange={(e) => {
              setPlaying(false);
              setT(Number(e.target.value));
            }}
            aria-label="Hora da reprodução"
          />
          {liveEnabled === false ? (
            <button className="pl__live pl__live--off" onClick={() => {
              if (!offNotice) track("live", presetId);
              setOffNotice(!offNotice);
            }} aria-expanded={offNotice}>
              ⚡ ao vivo desencaixado
            </button>
          ) : (
            <button className="pl__live" onClick={() => {
              track("live", presetId);
              live.start(presetId);
            }} disabled={busy || liveEnabled === null} title="Treina os modelos, chama o Claude e roda o mercado de novo para este período, no servidor">
              {busy ? "rodando…" : liveRun ? "↻ refazer ao vivo" : "⚡ refazer ao vivo"}
            </button>
          )}
          <div className="pl__speed" role="radiogroup" aria-label="Velocidade">
            {SPEEDS.map((s, i) => (
              <button key={s.label} role="radio" aria-checked={speed === i} className={speed === i ? "on" : ""} onClick={() => setSpeed(i)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="pl__presets" role="radiogroup" aria-label="Momento de 2026">
          {PRESETS.map((p) => (
            <button key={p.id} role="radio" aria-checked={p.id === presetId} className={p.id === presetId ? "on" : ""} onClick={() => selectPreset(p)}>
              {p.title}
            </button>
          ))}
        </div>
      </div>
      {liveEnabled === false && offNotice && (
        <aside className="pl-job" aria-live="polite">
          <header>
            <span>Refazer ao vivo · desencaixado</span>
            <button onClick={() => setOffNotice(false)} aria-label="Fechar">
              ×
            </button>
          </header>
          <p>
            Esse botão treina de novo os 4 mini modelos no servidor, com todo o histórico do ONS até a véspera, chama o Claude no
            Outcome e roda o mercado. No pico isso pede uns 10,6 GB, e o nosso plano do Railway dá 8 GB. Pesou kkk
          </p>
          <p>
            A reprodução continua 100% a real de 2026: cada previsão, oferta e decisão do Outcome saiu dos campeões treinados semana
            a semana. O retreino ao vivo está inteiro no código (<code>engine/live/window.py</code>) e roda localmente com{" "}
            <code>LIVE_RUNS=1</code>.
          </p>
        </aside>
      )}
      {job && (busy || job.status === "error") && (
        <aside className="pl-job" aria-live="polite">
          <header>
            <i className="sw-live-dot" aria-hidden /> Refazendo {preset.title.split(" · ")[0]} no servidor
          </header>
          {job.status === "queued" && job.ahead > 0 && <p>{job.ahead} execução(ões) na frente na fila.</p>}
          <ol>
            {job.log.map((l, i) => (
              <li key={i} className={i === job.log.length - 1 && busy ? "on" : ""}>
                <span>{l.s.toFixed(0)}s</span> {l.line}
              </li>
            ))}
          </ol>
          {job.status === "error" && <p className="pl-outcome__warn">{job.error}</p>}
        </aside>
      )}
      {liveRun && !busy && closedLive !== presetId && (
        <aside className="pl-outcome pl-outcome--live">
          <header>
            <span>
              <i className="sw-live-dot" aria-hidden /> Recalculado agora · {liveRun.seconds}s
            </span>
            <button onClick={() => setClosedLive(presetId)} aria-label="Fechar">
              ×
            </button>
          </header>
          <section>
            <strong>Modelos treinados agora</strong>
            <ul className="pl-scores">
              {Object.entries(liveRun.engines).map(([name, e]) => (
                <li key={name}>
                  {MODEL_NAME[name as keyof typeof MODEL_NAME] ?? name} <small>v{e.version} · {Math.round(e.seconds)} s</small> <b>{percent(e.dayAhead, 1)}</b>
                </li>
              ))}
            </ul>
            <p className="pl-outcome__note">Acerto da previsão da véspera nesta janela, contra o que o ONS mediu.</p>
          </section>
          <section>
            <strong>
              Outcome da sobra · semana de {liveRun.outcome.week.split("-").reverse().slice(0, 2).join("/")} <small>· {liveRun.outcome.architect}, agora</small>
            </strong>
            {liveRun.outcome.rationale && <p className="pl-outcome__why">“{liveRun.outcome.rationale}”</p>}
            <ul>
              {liveRun.outcome.tested.map((x) => (
                <li key={x.change} className={liveRun.outcome.promoted === x.change ? "ok" : ""}>
                  {describeChange(x.change)} <em>{liveRun.outcome.promoted === x.change ? "aprovada pelo juiz" : x.verdict}</em>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <strong>Mercado nesta janela</strong>
            <p>
              {percent(liveRun.totals.actualMwh ? liveRun.totals.rescuedMwh / liveRun.totals.actualMwh : 0, 0)} da sobra vendida ·{" "}
              {liveRun.totals.offers} ofertas · {liveRun.totals.urgentEvents} vendas urgentes
            </p>
          </section>
        </aside>
      )}
      {!liveRun && cycle.length > 0 && closedWeek !== monday && (
        <aside className="pl-outcome" aria-label="Outcome Engine desta semana">
          <header>
            <span>
              <i className="sw-live-dot" aria-hidden /> Outcome Engine · ciclo de segunda {date.getDate()}/{MONTHS[date.getMonth()]}
            </span>
            <button onClick={() => setClosedWeek(monday)} aria-label="Fechar">
              ×
            </button>
          </header>
          <p className="pl-outcome__note">O arquiteto propõe, o juiz em código decide. Entre aspas, o texto do Claude como saiu na simulação.</p>
          {cycle.map(({ name, row }) => (
            <section key={name}>
              <strong>
                {MODEL_NAME[name]} <small>· {row!.architect}</small>
              </strong>
              {row!.rollback && <p className="pl-outcome__warn">Trava: voltou ao campeão de 2025, desfazendo {row!.undone.map(describeChange).join(", ")}.</p>}
              {row!.rationale && <p className="pl-outcome__why">“{row!.rationale}”</p>}
              <ul>
                {row!.tested.map((x) => (
                  <li key={x.change} className={x.accepted && row!.promoted === x.change ? "ok" : ""}>
                    {describeChange(x.change)} <em>{row!.promoted === x.change ? "aprovada e promovida" : x.verdict}</em>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </aside>
      )}
    </>
  );
}
