import { useEffect, useState } from "react";
import { decimal, energy, integer, money, percent, pricePerMwh } from "../shared/format";
import type { SolutionData } from "../software/data/types";
import { ENGINE_ORDER } from "../software/context";

const HOME_MWH_PER_YEAR = 1.92; // 160 kWh a month
const MONTH_LABEL = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTH_FULL = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
/** Seconds between two rows of the reveal. */
const STEP = 0.55;

/** A number that counts up from zero after `delay` seconds; restarts when `value` changes. */
function useCountUp(value: number, delay: number, duration = 900): number {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    setShown(0);
    let frame = 0;
    const startAt = performance.now() + delay * 1000;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - startAt) / duration));
      setShown(value * (1 - (1 - k) ** 3));
      if (k < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, delay, duration]);
  return shown;
}

function Count({ value, format, delay }: { value: number; format: (v: number) => string; delay: number }) {
  return <>{format(useCountUp(value, delay))}</>;
}

/** The year or one month: the figures the stage 04 comparison animates. */
function periodFigures(data: SolutionData, month: string | null) {
  const { totals, monthly } = data.overview;
  const m = month ? monthly.find((x) => x.month === month)! : null;
  const actual = m ? m.actualMwh : totals.curtailedMwh;
  const rescued = m ? m.rescuedMwh : totals.rescuedMwh;
  const revenue = m ? m.plantRevenueBrl : totals.plantRevenueBrl;
  const savings = m ? m.clientSavingsBrl : totals.clientSavingsBrl;
  const parkHours = m ? m.parkHours : totals.curtailedParkHours;
  const avoided = m ? m.avoidedHours : totals.avoidedCurtailmentHours;
  const sectors = m ? m.bySector : Object.fromEntries(Object.entries(totals.bySector).map(([k, v]) => [k, [v.consumedMwh, v.billedBrl, v.savingsBrl] as [number, number, number]]));
  return { actual, rescued, revenue, savings, parkHours, avoided, sectors, label: m ? `${MONTH_FULL[Number(month!.slice(5)) - 1]} de 2026` : "2026 inteiro (jan a out)" };
}

/** One "real → software" row: the real value on the left, an arrow that draws itself, the result on the right. */
function Flow({ i, label, real, soft, softFormat, delta, money: isMoney }: { i: number; label: string; real: string; soft: number; softFormat: (v: number) => string; delta: string; money?: boolean }) {
  const d = 0.3 + i * STEP;
  return (
    <div className={`pz-flow${isMoney ? " pz-flow--money" : ""}`}>
      <div className="pz-flow__real pz-in" style={{ animationDelay: `${d}s` }}>
        <span>{label}</span>
        <b>{real}</b>
      </div>
      <div className="pz-flow__arrow" aria-hidden>
        <i style={{ animationDelay: `${d + 0.2}s` }} />
        <em className="pz-in" style={{ animationDelay: `${d + 0.45}s` }}>
          {delta}
        </em>
      </div>
      <div className="pz-flow__soft pz-in" style={{ animationDelay: `${d + 0.4}s` }}>
        <span>{label}</span>
        <b>
          <Count value={soft} format={softFormat} delay={d + 0.4} />
        </b>
      </div>
    </div>
  );
}

function Results({ data }: { data: SolutionData }) {
  const { monthly, prices, flexMw } = data.overview;
  const [month, setMonth] = useState<string | null>(null);
  const f = periodFigures(data, month);
  const wasted = f.actual - f.rescued;
  const share = f.actual ? f.rescued / f.actual : 0;
  const value = f.revenue + f.savings;
  const paid = f.rescued ? f.revenue / f.rescued : 0;
  const homes = f.rescued / (month ? HOME_MWH_PER_YEAR / 12 : HOME_MWH_PER_YEAR);
  const sectors = Object.entries(f.sectors)
    .filter(([, v]) => v[2] > 0)
    .sort((a, b) => b[1][2] - a[1][2])
    .slice(0, 5);
  const topSaving = sectors[0]?.[1][2] ?? 1;
  const rows = [
    { label: "Energia eólica e solar jogada fora", real: energy(f.actual), soft: wasted, fmt: energy, delta: `−${percent(share, 0)}` },
    { label: "Energia vendida em vez de cortada", real: "0", soft: f.rescued, fmt: energy, delta: `${percent(share, 0)} da sobra` },
    { label: "Renda das usinas com essa energia", real: "R$ 0", soft: f.revenue, fmt: money, delta: "renda nova", money: true },
    { label: "Economia das empresas", real: "R$ 0", soft: f.savings, fmt: money, delta: "contra o contrato", money: true },
    { label: "Preço da energia para as empresas", real: pricePerMwh(prices.normal), soft: paid, fmt: pricePerMwh, delta: `−${percent(1 - paid / prices.normal, 0)}` },
    { label: "Horas de corte nos parques", real: integer(f.parkHours), soft: f.parkHours - f.avoided, fmt: integer, delta: `−${integer(f.avoided)} h` },
  ];
  const finale = 0.3 + rows.length * STEP + 0.4;
  return (
    <div className="pz-page" key={month ?? "year"}>
      <header className="pz-head pz-in">
        <div>
          <span className="pz-kicker">04 · resultado</span>
          <h1>Reproduzimos 2026 com o software</h1>
          <p>O mesmo ano real do ONS, hora a hora, com o software ligado: ele prevê a sobra, oferece a energia mais barata e nunca vê o futuro.</p>
        </div>
        <nav className="pz-period" aria-label="Período">
          <button className={month === null ? "on" : ""} onClick={() => setMonth(null)}>
            Ano inteiro
          </button>
          {monthly.map((m) => (
            <button key={m.month} className={month === m.month ? "on" : ""} onClick={() => setMonth(m.month)}>
              {MONTH_LABEL[Number(m.month.slice(5)) - 1]}
            </button>
          ))}
        </nav>
      </header>

      <div className="pz-results">
        <div className="pz-cols">
          <div className="pz-colhead pz-in" style={{ animationDelay: "0.1s" }}>
            <span className="pz-real">2026 real · ONS</span>
            <span />
            <span className="pz-soft">mesmo 2026, com o software · {f.label}</span>
          </div>
          {rows.map((r, i) => (
            <Flow key={r.label} i={i} label={r.label} real={r.real} soft={r.soft} softFormat={r.fmt} delta={r.delta} money={r.money} />
          ))}
        </div>

        <aside className="pz-finale">
          <div className="pz-value pz-pop" style={{ animationDelay: `${finale}s` }}>
            <span>Valor criado</span>
            <strong>
              <Count value={value} format={money} delay={finale} />
            </strong>
            <small>
              de energia que seria jogada fora: {money(f.revenue)} para as usinas + {money(f.savings)} de economia para as empresas
            </small>
          </div>
          <div className="pz-homes pz-in" style={{ animationDelay: `${finale + 0.5}s` }}>
            <strong>≈ {integer(homes)}</strong>
            <span>casas abastecidas por um {month ? "mês" : "ano"} com a energia vendida</span>
          </div>
          <div className="pz-sectors pz-in" style={{ animationDelay: `${finale + 0.8}s` }}>
            <span className="pz-label">Quem mais economizou</span>
            {sectors.map(([name, v], i) => (
              <div key={name} className="pz-bar">
                <span>{name.split(" · ")[0]}</span>
                <i style={{ width: `${(v[2] / topSaving) * 100}%`, animationDelay: `${finale + 1 + i * 0.12}s` }} />
                <b>{money(v[2])}</b>
              </div>
            ))}
          </div>
        </aside>
      </div>

      <footer className="pz-foot pz-in" style={{ animationDelay: `${finale + 1.2}s` }}>
        <div className="pz-months" aria-label="Mês a mês: cortado no real e vendido">
          {monthly.map((m) => (
            <button key={m.month} className={month === m.month ? "on" : ""} onClick={() => setMonth(m.month)} title={`${m.month}: cortado ${energy(m.actualMwh)} · vendido ${energy(m.rescuedMwh)}`}>
              <span className="pz-months__bar">
                <i className="cut" style={{ height: `${(m.actualMwh / Math.max(...monthly.map((x) => x.actualMwh))) * 100}%` }} />
                <i className="sold" style={{ height: `${(m.rescuedMwh / Math.max(...monthly.map((x) => x.actualMwh))) * 100}%` }} />
              </span>
              {MONTH_LABEL[Number(m.month.slice(5)) - 1]}
            </button>
          ))}
        </div>
        <p>
          Real, do ONS de 2026: geração, carga, cortes, gargalos e programação. Simulado: {integer(data.clients.length)} empresas montadas com dados reais de cada região,
          num cenário em que o ONS recruta consumidores flexíveis onde sobra energia ({decimal(flexMw / 1000)} GW). Só com as empresas de hoje (3,1 GW), o mesmo ano
          venderia cerca de 11%.
        </p>
      </footer>
    </div>
  );
}

const MODEL: Record<(typeof ENGINE_ORDER)[number], { name: string; question: string }> = {
  load: { name: "Carga", question: "quanto o país vai consumir" },
  generation: { name: "Geração dos parques", question: "quanto vento e sol cada parque pode gerar" },
  congestion: { name: "Congestionamento", question: "onde e quando a rede vai travar" },
  surplus: { name: "Sobra total", question: "quanto vai sobrar sem uso" },
};
const SOURCES = [
  "Carga por subsistema, hora a hora",
  "Geração de 244 parques eólicos e solares",
  "Cortes de cada parque e o motivo",
  "Gargalos e restrições de rede",
  "Programação diária e previsões do ONS",
  "Clima previsto da época (vento, sol, nuvens)",
];
const CYCLE = [
  { name: "Trava", hint: "volta ao campeão de 2025 se a versão nova perder" },
  { name: "Avaliador", hint: "mede as últimas 8 semanas e onde mais erra" },
  { name: "Arquiteto · Claude", hint: "propõe até 3 mudanças de um catálogo fechado" },
  { name: "Testador", hint: "retreina cada mudança só com o passado" },
  { name: "Juiz", hint: "aprova só se ganhar 6 de 8 semanas sem sorte" },
];

function Models({ data }: { data: SolutionData }) {
  const { engines, architect } = data.engines;
  const col = (c: number) => 0.3 + c * 1.1;
  const gains = ENGINE_ORDER.map((name) => {
    const v = engines[name]?.validation;
    return { name, gain: v ? (v.outcome.dayAhead - v.static.dayAhead) * 100 : 0, promotions: v?.promotions.length ?? 0, rollbacks: v?.rollbacks.length ?? 0 };
  });
  const rollbacks = gains.reduce((a, g) => a + g.rollbacks, 0);
  return (
    <div className="pz-page">
      <header className="pz-head pz-in">
        <div>
          <span className="pz-kicker">05 · como fizemos</span>
          <h1>Quatro mini modelos e um Outcome Engine para cada um</h1>
          <p>Aprendizado de máquina sobre dados reais do ONS, não IA de texto. O Claude só entra para propor melhorias toda semana; quem aprova é código.</p>
        </div>
      </header>

      <div className="pz-how">
        <section className="pz-stage pz-in" style={{ animationDelay: `${col(0)}s` }}>
          <span className="pz-label">1 · dados reais do ONS de 2025</span>
          <ul className="pz-sources">
            {SOURCES.map((s, i) => (
              <li key={s} className="pz-in" style={{ animationDelay: `${col(0) + 0.1 + i * 0.08}s` }}>
                {s}
              </li>
            ))}
          </ul>
          <p className="pz-note">Só 2025 no treino. Nada de 2026.</p>
        </section>

        <div className="pz-link" aria-hidden>
          <i style={{ animationDelay: `${col(1) - 0.35}s` }} />
          <em className="pz-in" style={{ animationDelay: `${col(1) - 0.2}s` }}>
            treino
          </em>
        </div>

        <section className="pz-stage pz-in" style={{ animationDelay: `${col(1)}s` }}>
          <span className="pz-label">2 · mini modelos de previsão</span>
          <div className="pz-models">
            {ENGINE_ORDER.map((name, i) => {
              const e = engines[name];
              const b26 = e?.benchmark?.["2026"];
              return (
                <div key={name} className="pz-model pz-in" style={{ animationDelay: `${col(1) + 0.15 + i * 0.15}s` }}>
                  <b>
                    {i + 1}. {MODEL[name].name}
                  </b>
                  <small>{MODEL[name].question}</small>
                  <span>
                    {e?.model.features} variáveis · {e?.model.trees} árvores
                    {b26 && <> · acerto 2026 {percent(b26.dayAhead.mean, 0)}</>}
                  </span>
                </div>
              );
            })}
          </div>
          <p className="pz-note">Árvores de decisão em sequência. Disputa justa: candidatas preveem meses que nunca viram (mai–out) e passam por prova final (nov–dez).</p>
        </section>

        <div className="pz-link" aria-hidden>
          <i style={{ animationDelay: `${col(2) - 0.35}s` }} />
          <em className="pz-in" style={{ animationDelay: `${col(2) - 0.2}s` }}>
            toda segunda
          </em>
        </div>

        <section className="pz-stage pz-in" style={{ animationDelay: `${col(2)}s` }}>
          <span className="pz-label">3 · Outcome Engine, para cada modelo</span>
          <ol className="pz-cycle">
            {CYCLE.map((c, i) => (
              <li key={c.name} className="pz-in" style={{ animationDelay: `${col(2) + 0.15 + i * 0.12}s` }}>
                <b>{c.name}</b>
                <small>{c.hint}</small>
              </li>
            ))}
          </ol>
          <p className="pz-note">
            {architect.weekly} toda semana, {architect.reserve} de reserva. Custo no ano: US$ {architect.spentUsd.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}.
          </p>
        </section>

        <div className="pz-link" aria-hidden>
          <i style={{ animationDelay: `${col(3) - 0.35}s` }} />
          <em className="pz-in" style={{ animationDelay: `${col(3) - 0.2}s` }}>
            43 semanas
          </em>
        </div>

        <section className="pz-stage pz-stage--result pz-pop" style={{ animationDelay: `${col(3)}s` }}>
          <span className="pz-label">4 · resultado em 2026</span>
          <ul className="pz-gains">
            {gains.map((g, i) => (
              <li key={g.name} className="pz-in" style={{ animationDelay: `${col(3) + 0.2 + i * 0.15}s` }}>
                <span>{MODEL[g.name].name}</span>
                <b className={g.gain > 0.01 ? "ok" : ""}>{g.promotions === 0 ? "protegido" : `${g.gain >= 0 ? "+" : ""}${decimal(g.gain, 2)} pt`}</b>
                <small>{g.promotions === 0 ? "nenhuma mudança passou no juiz" : `${g.promotions} melhorias aprovadas${g.rollbacks ? `, ${g.rollbacks} desfeita${g.rollbacks > 1 ? "s" : ""}` : ""}`}</small>
              </li>
            ))}
          </ul>
          <p className="pz-note">
            Acerto da véspera contra o campeão fixo de 2025. Nenhum modelo piorou; a trava desfez sozinha {rollbacks} mudanças que começaram a perder.
          </p>
        </section>
      </div>

      <footer className="pz-clock pz-in" style={{ animationDelay: `${col(3) + 1}s` }}>
        <b>Relógio honesto:</b> a previsão de um dia sai na véspera às 20h, depois da programação do ONS, e só vê dados de antes. Durante o dia, cada hora medida corrige as
        próximas.
      </footer>
    </div>
  );
}

/** Stages 04 and 05: a full-screen animated presentation over the software (which stays underneath). */
export function Presentation({ data, view }: { data: SolutionData; view: "results" | "models" }) {
  return <div className="pz">{view === "results" ? <Results data={data} /> : <Models data={data} />}</div>;
}
