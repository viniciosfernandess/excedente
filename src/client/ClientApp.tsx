import { useEffect, useMemo, useState } from "react";
import { energy, money, percent, power, pricePerMwh } from "../shared/format";
import { dateOf, monthOf, useMonthFile } from "../software/data/load";
import { OFFER_COLOR, OFFER_HINT, OFFER_LABEL, poolLabel, REGION_NAME } from "../software/data/labels";
import { useFollowReplay } from "../software/data/replay";
import type { Client, MeterFile, Offer, Overview, UrgentEvent, Zone } from "../software/data/types";

type Tab = "agenda" | "ofertas" | "aovivo" | "automacao" | "fatura";
const TABS: { id: Tab; label: string }[] = [
  { id: "agenda", label: "Agenda" },
  { id: "ofertas", label: "Ofertas de hoje" },
  { id: "aovivo", label: "Ao vivo" },
  { id: "automacao", label: "Automação" },
  { id: "fatura", label: "Fatura" },
];
const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro"];

interface Weekly {
  offsets: number[];
  groups: Record<string, number[][]>;
}

interface Static {
  overview: Overview;
  clients: Client[];
  zones: Zone[];
  urgent: UrgentEvent[];
  weekly: Weekly;
  names: Map<string, string>;
}

async function json<T>(path: string): Promise<T> {
  const response = await fetch(`${import.meta.env.BASE_URL}data/${path}`);
  if (!response.ok) throw new Error(`Falha ao carregar ${path}`);
  return (await response.json()) as T;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function eligiblePools(client: Client): Set<string> {
  return new Set(["BR", `R:${client.region}`, ...client.zones.map((z) => `Z:${z}`)]);
}

function LiveChart({ meter, hourOfDay }: { meter: { measured: number[]; baseline: number[]; rescued: number[] }; hourOfDay: number }) {
  const width = 640;
  const height = 200;
  const max = Math.max(1, ...meter.measured, ...meter.baseline) * 1.1;
  const x = (i: number) => (i / 23) * (width - 40) + 30;
  const y = (v: number) => height - 24 - (v / max) * (height - 40);
  const path = (values: number[], upTo: number) => values.slice(0, upTo + 1).map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="c-live" role="img" aria-label="Consumo de hoje">
      {[0.25, 0.5, 0.75, 1].map((g) => (
        <g key={g}>
          <line x1={30} x2={width - 10} y1={y(max * g)} y2={y(max * g)} className="c-live__grid" />
          <text x={4} y={y(max * g) + 4} className="c-live__tick">{Math.round(max * g)}</text>
        </g>
      ))}
      {meter.rescued.slice(0, hourOfDay + 1).map((v, i) => (
        <rect key={i} x={x(i) - 8} width={16} y={y(meter.baseline[i]! + v)} height={Math.max(0, y(meter.baseline[i]!) - y(meter.baseline[i]! + v))} className="c-live__rescued" />
      ))}
      <path d={path(meter.baseline, 23)} className="c-live__baseline" />
      <path d={path(meter.measured, hourOfDay)} className="c-live__measured" />
      {[0, 6, 12, 18, 23].map((h) => (
        <text key={h} x={x(h)} y={height - 6} textAnchor="middle" className="c-live__tick">{h}h</text>
      ))}
    </svg>
  );
}

export function ClientApp() {
  const params = new URLSearchParams(window.location.search);
  const [data, setData] = useState<Static | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clientId, setClientId] = useState(params.get("client") ?? "C001");
  const [tab, setTab] = useState<Tab>("ofertas");
  const followed = useFollowReplay(Number(params.get("t") ?? 5370));
  const [localT, setLocalT] = useState<number | null>(null);
  useEffect(() => setLocalT(null), [followed]);
  const t = localT ?? followed;

  useEffect(() => {
    Promise.all([
      json<Overview>("solution/overview.json"),
      json<Client[]>("solution/clients.json"),
      json<Zone[]>("solution/zones.json"),
      json<UrgentEvent[]>("solution/urgent.json"),
      json<Weekly>("solution/weekly.json"),
      json<{ id: string; name: string }[]>("conjuntos.json"),
    ])
      .then(([overview, clients, zones, urgent, weekly, conjuntos]) =>
        setData({ overview, clients, zones, urgent, weekly, names: new Map(conjuntos.map((c) => [c.id, c.name])) }),
      )
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const start = data?.overview.period.start ?? "2026-01-01";
  const month = data ? monthOf(start, t) : null;
  const offers = useMonthFile<Offer[]>("offers", month);
  const meterFile = useMonthFile<MeterFile>("meter", month);
  const client = data?.clients.find((c) => c.id === clientId) ?? data?.clients[0] ?? null;
  const zoneById = useMemo(() => new Map((data?.zones ?? []).map((z) => [z.id, z])), [data]);

  if (error) return <div className="c-splash">{error}. Rode: npm run engine</div>;
  if (!data || !client) return <div className="c-splash">Carregando…</div>;

  const date = dateOf(start, t);
  const hourOfDay = t % 24;
  const today = dayKey(date);
  const tomorrowDate = dateOf(start, t + 24);
  const tomorrow = dayKey(tomorrowDate);
  const tomorrowPublished = hourOfDay >= 20;
  const eligible = eligiblePools(client);
  const label = (pool: string) => poolLabel(pool, zoneById, (id) => data.names.get(id) ?? id);
  const reference = client.referencePrice;
  const mine = (offer: Offer) => offer.accepted.find((a) => a.client === client.id);
  const visible = (offer: Offer) => eligible.has(offer.pool) || Boolean(mine(offer));
  const todays = (offers ?? []).filter((o) => o.day === today && visible(o)).sort((a, b) => a.start - b.start);
  const tomorrows = (offers ?? []).filter((o) => o.day === tomorrow && visible(o) && o.kind !== "reinforcement").sort((a, b) => a.start - b.start);
  const dayIndex = Math.floor(t / 24);
  const weekly = data.weekly.groups;
  const nowUrgent = data.urgent.filter((u) => {
    const startT = (Date.parse(u.detectedAt) - Date.parse(`${start}T00:00:00`)) / 3_600_000;
    return eligible.has(u.pool) && t >= startT && t < startT + u.hours;
  });
  const meter = meterFile?.clients[client.id];
  const meterDay = meter && meterFile ? (() => {
    const offset = t - hourOfDay - meterFile.start;
    const slice = (values: number[]) => values.slice(offset, offset + 24);
    return { measured: slice(meter.measured), baseline: slice(meter.baseline), rescued: slice(meter.rescued), firmShort: slice(meter.firmShort), billed: slice(meter.billed) };
  })() : null;
  const nowIndex = hourOfDay;

  return (
    <div className="c-app">
      <header className="c-header">
        <div className="c-brand">
          <span className="c-brand__mark" aria-hidden />
          <div>
            <strong>Excedente</strong>
            <span>Portal do cliente · energia limpa que sobraria</span>
          </div>
        </div>
        <select value={client.id} onChange={(e) => setClientId(e.target.value)} aria-label="Empresa">
          {data.clients.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <div className="c-clock">
          <button aria-label="Dia anterior" onClick={() => setLocalT(Math.max(0, t - 24))}>‹</button>
          <span>
            {WEEKDAYS[date.getDay()]}, {date.getDate()}/{MONTHS[date.getMonth()]} · {String(hourOfDay).padStart(2, "0")}:00
            <small>{localT === null ? "sincronizado com o console do ONS" : "navegação local"}</small>
          </span>
          <button aria-label="Próximo dia" onClick={() => setLocalT(Math.min(data.overview.period.hours - 1, t + 24))}>›</button>
        </div>
      </header>

      <section className="c-profile">
        <div>
          <span className="c-badge">Empresa simulada</span>
          <h1>{client.kind_label}</h1>
          <p>
            Região da subestação {client.substation} ({client.uf}) · {REGION_NAME[client.region]} · consumo normal ~{power(client.base_mw)} · até{" "}
            {power(client.flex_mw)} flexíveis{client.municipalities > 0 ? ` · ${client.municipalities} municípios` : ""} · base: {client.source}
          </p>
        </div>
        <div className="c-profile__stats">
          <div><span>Energia resgatada (2026)</span><strong>{energy(client.totals.rescuedMwh)}</strong></div>
          <div><span>Economia</span><strong className="c-good">{money(client.totals.savingsBrl)}</strong></div>
          <div><span>Zonas de rede</span><strong>{client.zones.length || "—"}</strong></div>
        </div>
      </section>

      {nowUrgent.length > 0 && (
        <div className="c-urgent">
          <strong>Oferta urgente agora</strong> · a rede travou em {label(nowUrgent[0]!.pool)}. Energia presa na sua região a{" "}
          {pricePerMwh(data.overview.prices.urgent)}.{" "}
          {client.auto ? `Sua regra automática aceita até ${power(client.auto.max_mw)}.` : "Sua operação precisa de aviso na véspera: ofertas de última hora não chegam a você."}
        </div>
      )}

      <nav className="c-tabs" role="tablist">
        {TABS.map((item) => (
          <button key={item.id} role="tab" aria-selected={tab === item.id} className={tab === item.id ? "on" : ""} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
      </nav>

      <main className="c-main">
        {tab === "agenda" && (
          <div className="c-agenda">
            <div className="c-day">
              <h3>Hoje · {date.getDate()}/{MONTHS[date.getMonth()]}</h3>
              {todays.filter((o) => o.kind !== "reinforcement").length === 0 && <p className="c-muted">Sem sobra prevista para você hoje.</p>}
              {todays.filter((o) => o.kind !== "reinforcement").map((o) => (
                <div key={o.id} className="c-slot" style={{ borderColor: OFFER_COLOR[o.kind] }}>
                  <span>{String(o.start).padStart(2, "0")}h–{String(o.end).padStart(2, "0")}h</span>
                  <strong>{OFFER_LABEL[o.kind]}</strong>
                  <span>{mine(o) ? `você: ${mine(o)!.mw} MW` : "—"}</span>
                </div>
              ))}
            </div>
            <div className="c-day">
              <h3>Amanhã · {tomorrowDate.getDate()}/{MONTHS[tomorrowDate.getMonth()]}</h3>
              {!tomorrowPublished && <p className="c-muted">Publicado hoje às 20h, depois da programação do ONS para amanhã.</p>}
              {tomorrowPublished && tomorrows.length === 0 && <p className="c-muted">Sem sobra prevista para você amanhã.</p>}
              {tomorrowPublished && tomorrows.map((o) => (
                <div key={o.id} className="c-slot" style={{ borderColor: OFFER_COLOR[o.kind] }}>
                  <span>{String(o.start).padStart(2, "0")}h–{String(o.end).padStart(2, "0")}h</span>
                  <strong>{OFFER_LABEL[o.kind]}</strong>
                  <span>{mine(o) ? `você: ${mine(o)!.mw} MW` : `até ${energy(o.peakMw)}/h`}</span>
                </div>
              ))}
            </div>
            <div className="c-day c-day--week">
              <h3>Próximos dias · indicativo</h3>
              <p className="c-muted">Média do mesmo dia da semana nas 4 semanas anteriores. Vira oferta firme na véspera.</p>
              {data.weekly.offsets.map((offset, i) => {
                const d = dateOf(start, (dayIndex + offset) * 24);
                const value = (weekly["BR"]?.[dayIndex]?.[i] ?? 0) + (weekly[client.region]?.[dayIndex]?.[i] ?? 0);
                const max = 120_000;
                return (
                  <div key={offset} className="c-week">
                    <span>{WEEKDAYS[d.getDay()]?.slice(0, 3)} {d.getDate()}/{MONTHS[d.getMonth()]}</span>
                    <div className="c-week__bar"><i style={{ width: `${Math.min(100, (value / max) * 100)}%` }} /></div>
                    <span>{energy(value)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "ofertas" && (
          <div className="c-offers">
            {todays.length === 0 && <p className="c-muted">Nenhuma oferta para você hoje.</p>}
            {todays.map((o) => {
              const accepted = mine(o);
              const live = hourOfDay >= o.start && hourOfDay < o.end;
              return (
                <article key={o.id} className={live ? "c-offer c-offer--live" : "c-offer"}>
                  <div className="c-offer__head">
                    <span className="c-chip" style={{ color: OFFER_COLOR[o.kind], borderColor: OFFER_COLOR[o.kind] }}>{OFFER_LABEL[o.kind]}</span>
                    <span>{String(o.start).padStart(2, "0")}:00 – {String(o.end).padStart(2, "0")}:00</span>
                    <strong>{pricePerMwh(o.priceShare * reference)}</strong>
                  </div>
                  <p className="c-offer__pool">{label(o.pool)}</p>
                  <p className="c-muted">{OFFER_HINT[o.kind]}</p>
                  <div className="c-offer__foot">
                    <span>Disponível: até {energy(o.peakMw)} por hora</span>
                    {accepted ? (
                      <span className="c-accepted">✓ Aceita · {accepted.mw.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MW</span>
                    ) : (
                      <span className="c-declined">Não aceita pela empresa</span>
                    )}
                  </div>
                </article>
              );
            })}
            <p className="c-note">
              As decisões de aceitar ou recusar vêm do comportamento simulado da empresa: aceita só parte das ofertas, dentro do preço máximo dela.
            </p>
          </div>
        )}

        {tab === "aovivo" && (
          <div className="c-liveview">
            {meterDay ? (
              <>
                <div className="c-now">
                  <div><span>Medidor agora</span><strong>{meterDay.measured[nowIndex]?.toFixed(1)} MW</strong></div>
                  <div><span>Linha de base</span><strong>{meterDay.baseline[nowIndex]?.toFixed(1)} MW</strong></div>
                  <div><span>Energia resgatada nesta hora</span><strong className="c-good">{energy(meterDay.rescued[nowIndex] ?? 0)}</strong></div>
                  <div><span>Cobrado hoje</span><strong>{money(meterDay.billed.slice(0, nowIndex + 1).reduce((a, b) => a + b, 0))}</strong></div>
                </div>
                <LiveChart meter={meterDay} hourOfDay={nowIndex} />
                <div className="c-legend">
                  <span><i className="c-sw c-sw--measured" /> medidor</span>
                  <span><i className="c-sw c-sw--baseline" /> linha de base (consumo normal estimado)</span>
                  <span><i className="c-sw c-sw--rescued" /> energia resgatada com desconto</span>
                </div>
                <p className="c-note">
                  Só o consumo acima da linha de base recebe o preço com desconto. A linha de base é a média da mesma hora nos últimos 10 dias sem
                  oferta.
                </p>
              </>
            ) : (
              <p className="c-muted">Carregando medidor…</p>
            )}
          </div>
        )}

        {tab === "automacao" && (
          <div className="c-rules">
            <div className="c-rule">
              <h3>Aceite automático de oferta urgente</h3>
              {client.auto ? (
                <p>
                  Ligado · aceita se o preço for até {percent(client.auto.max_price, 0)} da referência ({pricePerMwh(client.auto.max_price * reference)}), até{" "}
                  {power(client.auto.max_mw)}.
                </p>
              ) : (
                <p className="c-muted">Desligado. A operação só se ajusta com aviso na véspera, então não pega travas de última hora.</p>
              )}
            </div>
            <div className="c-rule">
              <h3>Reforços durante o dia</h3>
              <p>{client.intraday ? "Recebe e pode aceitar reforços (mais energia no mesmo preço)." : "Só ofertas da véspera (planejamento fixo da operação)."}</p>
            </div>
            <div className="c-rule">
              <h3>Preço máximo</h3>
              <p>
                {pricePerMwh(client.price_cap_share * reference)}: o valor de deslocar o consumo para a sobra (preço normal de contrato{" "}
                {pricePerMwh(reference)}).
              </p>
            </div>
            <div className="c-rule">
              <h3>Capacidade flexível</h3>
              <p>
                Até {power(client.flex_mw)} além do consumo normal, por até {client.daily_hours} h por dia,{" "}
                {client.hours.every(Boolean) ? "a qualquer hora" : `em ${client.hours.filter(Boolean).length} das 24 horas do dia`}; consome{" "}
                {percent(client.reliability, 0)} do que aceita.
              </p>
              <p className="c-muted">
                {client.intraday ? `Leva ~${client.reaction_min} min para ligar a carga extra numa oferta de última hora. ` : ""}
                {client.rest_days ? "Para aos domingos e feriados e opera pela metade aos sábados. " : ""}
                {client.kind === "irrigation" ? "Na estação chuvosa da região precisa de bem menos água. " : ""}
                Em alguns dias não tem folga (manutenção ou produção cheia).
              </p>
            </div>
            <p className="c-note">
              Regras da simulação, montadas a partir de dados reais da região (carga do ONS, classes de consumo da EPE, economia dos municípios do
              IBGE). Na versão real, o cliente edita aqui e o sistema liga direto no controle da carga.
            </p>
          </div>
        )}

        {tab === "fatura" && (
          <div className="c-invoice">
            <table>
              <thead>
                <tr><th>Mês</th><th>Energia resgatada</th><th>Firme sem sobra</th><th>Valor cobrado</th><th>Economia</th></tr>
              </thead>
              <tbody>
                {client.invoices.map((inv, i) => (
                  <tr key={inv.month} className={inv.month === month ? "on" : ""}>
                    <td>{MONTH_NAMES[i]}</td>
                    <td>{energy(inv.rescuedMwh)}</td>
                    <td>{energy(inv.firmShortMwh)}</td>
                    <td>{money(inv.billedBrl)}</td>
                    <td className="c-good">{money(inv.savingsBrl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="c-note">
              "Firme sem sobra": energia prometida como firme que não sobrou de fato. A empresa recebeu da rede normal e pagou o preço combinado; a
              diferença foi coberta pela plataforma.
            </p>
          </div>
        )}
      </main>
    </div>
  );
}
