import { energy, percent, power } from "../../lib/format";
import type { EngineInfo, Horizons } from "../../solution/types";
import { REGION_NAME } from "../../solution/labels";
import { LiveChart, LiveLegend } from "../charts";
import { ENGINE_ORDER, type SoftwareContext } from "../context";
import { DAY_AHEAD_ISSUE_HOUR, firstDayOf, liveUpdate, periodName } from "../ops";
import { Card, ForecastRows, liveScore, PeriodSwitch } from "../widgets";

/** The weekly Outcome Engine, role by role. */
export const ROLES: { role: string; hint: string }[] = [
  { role: "Trava", hint: "volta ao campeão de 2025 se a versão melhorada perder para ele nas últimas 4 semanas fechadas" },
  { role: "Avaliador", hint: "toda segunda mede as últimas 8 semanas nos dois horizontes e aponta onde mais erra" },
  { role: "Arquiteto", hint: "escolhe até 3 mudanças de um catálogo fechado (não escreve código)" },
  { role: "Testador", hint: "retreina cada mudança só com o que se sabia 8 semanas antes e mede nessas semanas" },
  { role: "Juiz", hint: "aprova só se cortar ao menos 3% do erro, ganhar 6 de 8 semanas sem ser sorte e não piorar as últimas 4 nem o outro horizonte" },
  { role: "Memória", hint: "guarda cada tentativa: recusada fica 8 semanas fora, desfeita pela trava não volta" },
];

const CHANGE_WORDS: [RegExp, string][] = [
  [/^blend_ons=True$/, "combinar com a previsão do ONS"],
  [/^blend_ons=None$/, "sem combinar com a previsão do ONS"],
  [/^bias_fix=True$/, "corrigir o nível da previsão toda semana"],
  [/^bias_fix=None$/, "sem correção semanal de nível"],
  [/^recent_threshold=None$/, "limiar de trava fixo"],
  [/^ensemble=True$/, "média de três modelos (todo o histórico, 365 e 180 dias)"],
  [/^ensemble=None$/, "um modelo só, sem média de janelas"],
  [/^nh_gain=(.+)$/, "ganho da próxima hora = $1"],
  [/^train_days=None$/, "treinar com todo o histórico"],
  [/^train_days=(\d+)$/, "treinar só com os últimos $1 dias"],
  [/^recent_threshold=True$/, "limiar de trava reajustado nas últimas 4 semanas"],
  [/^max_leaf_nodes=(.+)$/, "folhas por árvore = $1"],
  [/^max_iter=(.+)$/, "árvores = $1"],
  [/^min_samples_leaf=(.+)$/, "mínimo por folha = $1"],
  [/^learning_rate=(.+)$/, "taxa de aprendizado = $1"],
  [/^l2=(.+)$/, "regularização = $1"],
];

const VAR_BASE: Record<string, string> = {
  load: "carga",
  devren: "desvio do vento e sol frente ao programado pelo ONS",
  evh: "travas na mesma hora",
  netx: "intercâmbio entre regiões",
  spill: "vertimento das hidrelétricas",
  cmo: "custo marginal (CMO)",
  dessem: "balanço DESSEM do ONS",
  prog_export: "exportação programada",
};
const VAR_WHEN: Record<string, string> = { d1: "ontem", d2: "2 dias antes", d7: "7 dias antes", mean7: "média de 7 dias", mean28: "média de 28 dias", last: "última hora medida" };
const VAR_WHERE: Record<string, string> = { N: "Norte", NE: "Nordeste", SE: "Sudeste", S: "Sul", tot: "Brasil" };
const VAR_CODE = /^(prog_export|devren|load|evh|netx|spill|cmo|dessem)(?:_(d1|d2|d7|mean7|mean28|last))?(?:_(N|NE|SE|S|tot))?$/;

/** A model variable code in plain words ("load_d7" → "carga de 7 dias antes"); unknown codes stay as they are. */
function describeVariable(code: string): string {
  const m = VAR_CODE.exec(code);
  if (!m) return code;
  const [, base, when, where] = m;
  return `${VAR_BASE[base!]}${when ? ` (${VAR_WHEN[when]})` : ""}${where ? ` · ${VAR_WHERE[where]}` : ""}`;
}

/** A catalog change in plain words. */
export function describeChange(change: string): string {
  const variable = /^([+-]) (.+)$/.exec(change);
  if (variable) return `${variable[1] === "+" ? "nova variável" : "sem a variável"}: ${describeVariable(variable[2]!)}`;
  for (const [pattern, words] of CHANGE_WORDS) if (pattern.test(change)) return change.replace(pattern, words).replace(/(\d)\.(\d)/g, "$1,$2");
  return change;
}

const pct = (v: number | null) => (v === null ? "—" : percent(v));
const pts = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.round((b - a) * 1000) / 10);

/** What each agent answers, in plain words. */
const AGENT: Record<(typeof ENGINE_ORDER)[number], { name: string; question: string; metric: string }> = {
  load: { name: "Carga", question: "quanto o país vai consumir", metric: "1 − erro percentual" },
  generation: { name: "Geração dos parques", question: "quanto vento e sol os parques vão permitir gerar", metric: "1 − erro percentual" },
  congestion: { name: "Congestionamento da rede", question: "onde e quando um gargalo vai travar", metric: "acertar se o gargalo trava (F1)" },
  surplus: { name: "Sobra total", question: "quanto vai sobrar sem uso", metric: "1 − erro percentual" },
};

/** Big accuracy tiles: the live (updated) accuracy, how much the measured hours added over the day-ahead, and the target. */
function AccuracyTiles({ ctx }: { ctx: SoftwareContext }) {
  return (
    <div className="sw-acc">
      {ENGINE_ORDER.map((name) => {
        const s = liveScore(ctx, name);
        const gain = pts(s.dayAhead, s.updated);
        return (
          <button key={name} className="sw-acc__tile" onClick={() => document.getElementById(`agent-${name}`)?.scrollIntoView({ behavior: "smooth" })}>
            <span className="sw-acc__name">{AGENT[name].name}</span>
            <span className="sw-acc__q">{AGENT[name].question}</span>
            <strong className={s.okNextHour ? "ok" : "warn"}>{pct(s.updated)}</strong>
            <span className="sw-acc__sub">
              com o real hora a hora{gain !== null && gain > 0 && <b> · +{gain.toLocaleString("pt-BR")} pts</b>} · véspera {pct(s.dayAhead)}
            </span>
            <span className="sw-acc__bar" aria-hidden>
              <i className="sw-acc__fill" style={{ width: `${(s.updated ?? 0) * 100}%` }} />
              <i className="sw-acc__da" style={{ left: `${(s.dayAhead ?? 0) * 100}%` }} />
              <i className="sw-acc__target" style={{ left: `${s.targets.nextHour * 100}%` }} />
            </span>
            <span className="sw-acc__meta">
              metas: véspera {percent(s.targets.dayAhead, 1)} {s.okDayAhead ? "✓" : "·"} próxima hora {percent(s.targets.nextHour, 1)} {s.okNextHour ? "✓" : "·"}
            </span>
            {name === "generation" && <OnsBenchmark ctx={ctx} />}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The ONS's own day-ahead generation forecast against ours on the same pátio-hours, over the closed days of the
 * period (the last 7 when the period is today: the daily comparison closes at midnight).
 */
function OnsBenchmark({ ctx }: { ctx: SoftwareContext }) {
  const b = ctx.live?.onsBenchmark?.generation;
  if (!b) return null;
  const today = Math.floor(ctx.t / 24);
  const first = ctx.period === "today" ? Math.max(0, today - 7) : firstDayOf(ctx.period, today);
  let actual = 0;
  let ons = 0;
  let ours = 0;
  for (let d = first; d < today; d++) {
    actual += b.actual[d] ?? 0;
    ons += b.err_ons[d] ?? 0;
    ours += b.err_ours[d] ?? 0;
  }
  if (!actual) return null;
  return (
    <span className="sw-acc__bench">
      véspera do próprio ONS <b>{percent(1 - ons / actual)}</b> × nossa {percent(1 - ours / actual)}
      {ctx.period === "today" ? " · 7 dias" : ""}
    </span>
  );
}

/** Each agent today: the real numbers now, what the day-ahead said, the next hour with its margin, and the chart. */
function LiveAgents({ ctx }: { ctx: SoftwareContext }) {
  const { live, liveMonth: month, t } = ctx;
  if (!live || !month) return <p className="sw-empty">Carregando as previsões ao vivo…</p>;
  const today = Math.floor(t / 24);
  const now = t - month.start;
  const from = today * 24 - month.start;
  // Tomorrow's day-ahead forecast exists only after it is issued (20:00): until then the curve ends at midnight.
  const last = t % 24 >= DAY_AHEAD_ISSUE_HOUR ? now + 24 : from + 23;
  const hh = (i: number) => `${String((i + month.start) % 24).padStart(2, "0")}h`;
  return (
    <div className="sw-agents">
      {ENGINE_ORDER.map((name) => {
        const agent = live.agents[name];
        const h = month.agents[name];
        const length = h.actual?.length ?? 0;
        const curve = liveUpdate(h.actual ?? [], (h.da ?? []).slice(0, last + 1), now, agent);
        const nextHour = h.upd?.[now + 1];
        if (nextHour != null) curve.set(now + 1, nextHour);
        // Margin: the typical error of the update at each horizon, measured on 2025 (not for congestion, judged on locks).
        const isLock = name === "congestion";
        const band = new Map<number, [number, number]>();
        if (!isLock) for (const [i, v] of curve) {
          const err = 1 - (agent.calibration.updated[i - now - 1] ?? agent.calibration.dayAhead);
          band.set(i, [Math.max(0, v * (1 - err)), v * (1 + err)]);
        }
        const todayScore = liveScore({ ...ctx, period: "today" }, name);
        const realNow = h.actual?.[now] ?? null;
        const daNow = h.da?.[now] ?? null;
        const daNext = h.da?.[now + 1] ?? null;
        const next = curve.get(now + 1) ?? null;
        const margin = next !== null && !isLock ? next * (1 - (agent.calibration.updated[0] ?? 0)) : null;
        const shift = next !== null && daNext ? (next - daNext) / daNext : null;
        return (
          <section key={name} id={`agent-${name}`} className="sw-agent">
            <header>
              <strong>{AGENT[name].name}</strong>
              <span className="muted">hoje até {hh(now)}: véspera {pct(todayScore.dayAhead)} → com o real <b className="ok">{pct(todayScore.updated)}</b></span>
            </header>
            <div className="sw-agent__now">
              <div>
                <span>Real às {hh(now)}</span>
                <b>{realNow === null ? "—" : energy(realNow)}</b>
              </div>
              <div>
                <span>Véspera previa</span>
                <b className="sw-agent__plan">{daNow === null ? "—" : energy(daNow)}</b>
                {realNow !== null && daNow ? <small>{realNow >= daNow ? "+" : "−"}{percent(Math.abs(realNow - daNow) / Math.max(daNow, 1), 0)} de diferença</small> : null}
              </div>
              <div>
                <span>Previsto para {hh(now + 1)}</span>
                <b className="sw-agent__live">{next === null ? "—" : energy(next)}</b>
                <small>
                  {margin !== null ? `± ${energy(margin)} · ` : ""}
                  {shift !== null && Math.abs(shift) >= 0.005 ? `ajustou ${shift > 0 ? "+" : "−"}${percent(Math.abs(shift), 0)} sobre a véspera` : "igual à véspera"}
                </small>
              </div>
            </div>
            <LiveChart
              actual={h.actual ?? []}
              dayAhead={h.da ?? []}
              updated={h.upd ?? []}
              live={curve}
              band={band}
              now={now}
              from={from}
              to={Math.min(last, length - 1)}
              unit={energy}
              zeroBased={name !== "load"}
            />
            <p className="sw-agent__how muted">
              Acerto = {AGENT[name].metric}. Cada hora medida corrige as seguintes com o erro {agent.window > 1 ? `médio das últimas ${agent.window} h` : "da última hora"}: peso{" "}
              {percent(agent.gains[0] ?? 0, 0)} na próxima hora, {percent(agent.gains[5] ?? 0, 0)} em 6 h, {percent(agent.gains[23] ?? 0, 0)} em 24 h (calibrado em 2025).
              {isLock ? " Na próxima hora decide a trava medida na hora anterior." : ""}
            </p>
          </section>
        );
      })}
    </div>
  );
}

/** Rows of the plan × real table; `warn` marks the direction that means energy lost or a plan that failed. */
const PLAN_ROWS: { key: string; label: string; warn: "below" | "above" | null }[] = [
  { key: "cut:BR", label: "Corte programado na véspera × corte real · Brasil", warn: "above" },
  ...["NE", "SE", "S", "N"].map((sub) => ({ key: `ren:${sub}`, label: `Eólica + solar · ${REGION_NAME[sub] ?? sub}`, warn: "below" as const })),
  { key: "link:NE-SE", label: "Intercâmbio Nordeste → Sudeste", warn: null },
  { key: "link:N-SE", label: "Intercâmbio Norte → Sudeste", warn: null },
  { key: "link:N-NE", label: "Intercâmbio Norte → Nordeste", warn: null },
  { key: "link:SE-S", label: "Intercâmbio Sudeste → Sul", warn: null },
  { key: "intl:export", label: "Exportação Argentina + Uruguai", warn: null },
];

/** The ONS daily programme (published the day before) next to what was measured, hour by hour as it arrives. */
function PlanVsReal({ ctx }: { ctx: SoftwareContext }) {
  const { live, liveMonth: month, t } = ctx;
  if (!live || !month) return null;
  const today = Math.floor(t / 24);
  const firstDay = firstDayOf(ctx.period, today);
  const hh = String(t % 24).padStart(2, "0");
  const rows = PLAN_ROWS.flatMap(({ key, label, warn }) => {
    const hourly = month.plan[key];
    const daily = live.plan[key];
    if (!hourly || !daily) return [];
    const at = (arr: (number | null)[], i: number) => arr[i - month.start] ?? null;
    let diff = 0;
    let plan = 0;
    let hours = 0;
    for (let i = today * 24; i <= t; i++) {
      const p = at(hourly.plan, i);
      const r = at(hourly.real, i);
      if (p === null || r === null) continue;
      diff += r - p;
      plan += Math.abs(p);
      hours += 1;
    }
    for (let d = firstDay; d < today; d++) {
      diff += (daily.real[d] ?? 0) - (daily.plan[d] ?? 0);
      plan += Math.abs(daily.plan[d] ?? 0);
      hours += 24;
    }
    return [{ key, label, warn, planNow: at(hourly.plan, t), realNow: at(hourly.real, t), mean: hours ? diff / hours : 0, share: plan ? diff / plan : 0 }];
  });
  // Bars show the deviation as a share of the plan, full length at ±BAR_FULL (rows differ by orders of magnitude in MW).
  const BAR_FULL = 0.2;
  return (
    <table className="sw-table sw-table--compact sw-plan">
      <thead>
        <tr>
          <th>Série do ONS</th>
          <th className="num">Plano às {hh}h</th>
          <th className="num">Real às {hh}h</th>
          <th className="sw-plan__barhead">Desvio médio · {periodName(ctx.period)} (real − plano, % do plano)</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const below = r.mean < 0;
          const width = `${Math.min(1, Math.abs(r.share) / BAR_FULL) * 50}%`;
          const bad = (r.warn === "below" && below) || (r.warn === "above" && !below);
          return (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td className="num">{r.planNow === null ? "—" : power(r.planNow)}</td>
              <td className="num">{r.realNow === null ? "—" : power(r.realNow)}</td>
              <td>
                <div className="sw-plan__bar" title={`${power(r.mean)} por hora (${r.share >= 0 ? "+" : "−"}${percent(Math.abs(r.share), 1)} do plano)`}>
                  <i className={bad ? "bad" : ""} style={below ? { right: "50%", width } : { left: "50%", width }} />
                  <span className={bad ? "warn" : ""} style={below ? { right: 0 } : { left: 0 }}>
                    {r.mean >= 0 ? "+" : "−"}{power(Math.abs(r.mean))} · {r.share >= 0 ? "+" : "−"}{percent(Math.abs(r.share), 1)}
                  </span>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The four forecasts against their targets and the Outcome Engine of each one. */
export function Forecasts({ ctx }: { ctx: SoftwareContext }) {
  return (
    <div className="sw-page">
      <header className="sw-page__head sw-page__head--row">
        <div className="sw-page__title">
          <h1>Previsões</h1>
          <span className="muted">
            Quatro previsões alimentam o software. A da véspera vira o plano; depois, cada hora medida corrige as próximas. Números medidos só até
            agora ({String(ctx.t % 24).padStart(2, "0")}h).
          </span>
        </div>
        <PeriodSwitch ctx={ctx} />
      </header>
      <h2 className="sw-band">
        Acerto · {periodName(ctx.period)} <span className="sw-band__tag sw-band__tag--live">ao vivo</span>
      </h2>
      <AccuracyTiles ctx={ctx} />
      <h2 className="sw-band">
        Hoje, hora a hora · a previsão se ajustando ao real <span className="sw-band__tag sw-band__tag--fc">previsão</span>
      </h2>
      <LiveLegend />
      <LiveAgents ctx={ctx} />
      <h2 className="sw-band">Plano do ONS × real</h2>
      <Card title="Programação da véspera do ONS contra o medido">
        <PlanVsReal ctx={ctx} />
        <p className="muted sw-note">
          O corte programado é a diferença entre a previsão do próprio ONS e o que ele programou para cada usina, publicada na véspera;
          o real acima dele é corte que surgiu no dia. Eólica + solar abaixo do plano costuma ser corte: o ONS programou a geração e depois mandou reduzir. Esse desvio é uma das variáveis que o Outcome Engine pode testar toda semana: nos campeões de 2025 ele foi recusado
          (piorou a véspera), e em 2026 o Outcome o aceitou na sobra e no congestionamento em semanas em que passou no juiz. O intercâmbio programado só é publicado desde 2026.
        </p>
      </Card>
      <h2 className="sw-band">Histórico e Outcome Engine</h2>
      <Card title="Acerto em 2026, mês a mês (meses fechados)">
        <ForecastRows ctx={ctx} />
      </Card>
      <OutcomeEngine ctx={ctx} />
    </div>
  );
}

/** Weekly day-ahead accuracy of the Outcome champion against the static champion (same weekly retraining). */
export function WeeklyCurve({ curve, target, width = 520, height = 64 }: { curve: { week: string; outcome: Horizons; static: Horizons }[]; target: number; width?: number; height?: number }) {
  const values = curve.flatMap((w) => [w.outcome.dayAhead, w.static.dayAhead]);
  const min = Math.min(...values, target) - 0.01;
  const max = Math.max(...values, target) + 0.01;
  const x = (i: number) => (curve.length > 1 ? (i / (curve.length - 1)) * (width - 8) + 4 : width / 2);
  const y = (v: number) => height - 4 - ((v - min) / (max - min)) * (height - 8);
  const line = (key: "outcome" | "static") => curve.map((w, i) => `${i ? "L" : "M"}${x(i)},${y(w[key].dayAhead)}`).join(" ");
  return (
    <svg className="sol-spark" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Acerto da véspera semana a semana">
      <line x1={0} x2={width} y1={y(target)} y2={y(target)} className="sol-spark__target" />
      <path d={line("static")} className="sol-spark__line sol-spark__line--static" />
      <path d={line("outcome")} className="sol-spark__line" />
      {curve.map((w, i) => (
        <circle key={w.week} cx={x(i)} cy={y(w.outcome.dayAhead)} r={2.4} className={w.outcome.dayAhead >= w.static.dayAhead ? "sol-spark__dot sol-spark__dot--ok" : "sol-spark__dot"}>
          <title>{`semana de ${w.week}: Outcome ${percent(w.outcome.dayAhead)} · fixo ${percent(w.static.dayAhead)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

type Validation = NonNullable<EngineInfo["validation"]>;

const plusDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The 2026 validation as the software knew it on `today`: decisions taken so far and weeks already closed
 *  (the last week of the data closes with the data). Nothing after the snapshot shows. */
function validationUpTo(v: Validation, today: string, periodEnd: string): Validation | null {
  const tomorrow = plusDays(today, 1);
  const curve = v.curve.filter((w) => [plusDays(w.week, 7), plusDays(periodEnd, 1)].sort()[0]! <= tomorrow);
  if (!curve.length) return null;
  if (curve.length === v.curve.length) return v; // the whole year: the exported summary as it is
  const mean = (who: "outcome" | "static", h: keyof Horizons) => curve.reduce((sum, w) => sum + w[who][h], 0) / curve.length;
  return {
    ...v,
    weeks: curve.length,
    last: curve[curve.length - 1]!.week,
    outcome: { dayAhead: mean("outcome", "dayAhead"), nextHour: mean("outcome", "nextHour") },
    static: { dayAhead: mean("static", "dayAhead"), nextHour: mean("static", "nextHour") },
    weeksAhead: curve.filter((w) => w.outcome.dayAhead >= w.static.dayAhead).length,
    promotions: v.promotions.filter((p) => p.week <= today),
    rollbacks: v.rollbacks.filter((r) => r.week <= today),
    curve,
  };
}

function EngineCard({ engine, today, periodEnd }: { engine: EngineInfo; today: string; periodEnd: string }) {
  const v = engine.validation && validationUpTo(engine.validation, today, periodEnd);
  const b = engine.benchmark?.["2025"];
  const gain = v ? pts(v.static.dayAhead, v.outcome.dayAhead) : null;
  return (
    <section className="sw-engine">
      <header>
        <strong>{engine.label}</strong>
        <span className="sw-pill sw-pill--normal">campeão v{engine.version}</span>
      </header>
      <span className="muted">
        Metas: véspera {percent(engine.targets.dayAhead, 1)} · próxima hora {percent(engine.targets.nextHour, 1)} · {engine.metric}
      </span>
      {b && (
        <p>
          Benchmark 2025 ({b.dayAhead.months}): véspera <b>{percent(b.dayAhead.mean)}</b> · próxima hora <b>{percent(b.nextHour.mean)}</b>
        </p>
      )}
      {engine.reason && <p className="muted sw-note">{engine.reason}</p>}
      {v && (
        <>
          <p>
            Validação em 2026 ({v.weeks} semanas, {v.first} a {v.last}): Outcome véspera <b className={gain !== null && gain > 0 ? "ok" : ""}>{percent(v.outcome.dayAhead)}</b> ×
            fixo {percent(v.static.dayAhead)}
            {gain !== null && gain !== 0 && <> ({gain > 0 ? "+" : ""}{gain.toLocaleString("pt-BR")} pts)</>} · próxima hora {percent(v.outcome.nextHour)} × {percent(v.static.nextHour)} · à frente ou
            igual em {v.weeksAhead} de {v.weeks} semanas
          </p>
          <WeeklyCurve curve={v.curve} target={engine.targets.dayAhead} />
          <ul className="sw-memory">
            {v.promotions.length === 0 && <li className="muted">Nenhuma mudança passou no juiz: o campeão segue protegido, sem piorar.</li>}
            {[
              ...v.promotions.map((p) => ({ week: p.week, text: describeChange(p.change), note: `${p.architect} · aprovada`, ok: true })),
              ...v.rollbacks.map((r) => ({ week: r.week, text: `desfeito: ${r.changes.map(describeChange).join(" + ")}`, note: "a trava voltou ao campeão de 2025", ok: false })),
            ]
              .sort((a, b) => b.week.localeCompare(a.week))
              .slice(0, 5)
              .map((e) => (
                <li key={`${e.week}-${e.ok}`} className={e.ok ? "ok" : "warn"}>
                  <code>{e.text}</code>
                  <span>
                    semana de {e.week} · {e.note}
                  </span>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** The weekly Outcome Engine around each champion: roles, architect and budget, and the 2026 validation. */
function OutcomeEngine({ ctx }: { ctx: SoftwareContext }) {
  const { architect, engines, sabotage } = ctx.data.engines;
  return (
    <Card
      title="Outcome Engine · melhora semanal de cada campeão"
      action={<span className="sw-pill sw-pill--selling">{architect.weekly} toda semana · {architect.reserve} de reserva</span>}
    >
      <ol className="sw-pipeline">
        {ROLES.map(({ role, hint }) => (
          <li key={role}>
            <strong>{role}</strong>
            <span>{hint}</span>
          </li>
        ))}
      </ol>
      <p className="muted sw-note">
        O {architect.reserve} entra depois de {architect.escalateAfter} semanas sem melhora. Custo da IA no 2026 inteiro: US$ {architect.spentUsd.toLocaleString("pt-BR", { minimumFractionDigits: 2 })} (teto US${" "}
        {architect.budgetUsd.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}). A linha cheia é o Outcome; a tracejada, o campeão fixo (mesmo retreino semanal, receita de 2025 congelada).
        {sabotage && (
          <>
            {" "}Teste de sabotagem: com o campeão de {AGENT[sabotage.engine as keyof typeof AGENT]?.name.toLowerCase() ?? sabotage.engine} estragado de propósito ({percent(sabotage.start)}),
            o Outcome o levou a {percent(sabotage.end)} em {sabotage.weeks} semanas; sem ele, ficou em {percent(sabotage.staticEnd)}.
          </>
        )}
      </p>
      <div className="sw-engines">
        {ENGINE_ORDER.map((name) => engines[name] && <EngineCard key={name} engine={engines[name]!} today={ctx.dayKey} periodEnd={ctx.data.overview.period.end} />)}
      </div>
    </Card>
  );
}
