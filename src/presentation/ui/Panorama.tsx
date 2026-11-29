import { type ReactNode, useEffect, useMemo, useState } from "react";
import { dateTime, energy, hours, integer, money, MONTHS, percent, power, pricePerMwh } from "../../shared/format";
import { nationalInsights } from "../lib/national";
import { REASON_COLOR, REGION_LABEL, SOURCE_COLOR, SOURCE_LABEL } from "../lib/palette";
import type { Conjunto, Region, Source, Summary } from "../../shared/ons";
import { EnergySplit, MonthlyChart, OriginSplit, RestrictionList, StackedColumns } from "./charts";
import { Guide } from "./Guide";
import { Heatmap } from "./Heatmap";
import { panoramaBeats } from "./panoramaBeats";

const REGIONS: Region[] = ["NE", "SE", "S", "N"];
/** Norte's monitored plants are all in Maranhão: say so, or the map reads as "the Amazon". */
const REGION_NAME: Record<Region, string> = { ...REGION_LABEL, N: "Norte (MA)" };
const SOURCES: Source[] = ["wind", "solar"];
const ALL_MONTHS: [number, number] = [0, 9];
const WEEKDAYS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];

const GLOSSARY: [term: string, meaning: string][] = [
  ["Corte de geração (constrained-off)", "O ONS manda a usina produzir menos do que o vento ou o sol permitiriam. Essa energia simplesmente não é gerada."],
  ["Potencial (geração de referência)", "Quanto a usina teria gerado com o vento ou o sol daquele momento, sem a ordem de corte. Estimado pelo ONS."],
  ["ENE · sobra de energia", "Mesmo com as demais usinas reduzidas ao mínimo possível, havia mais geração do que consumo no país naquele momento: alguém precisava gerar menos."],
  ["CNF · limite de segurança", "A linha até aguentaria, mas passaria do limite seguro caso algo falhasse; o ONS segura a geração."],
  ["REL · equipamento indisponível", "Uma linha ou equipamento estava desligado (manutenção ou defeito) e a energia não tinha por onde sair."],
  ["SIS · gargalo do sistema", "O limite é nacional: o equilíbrio do país ou o fluxo entre regiões, como Nordeste → Sudeste."],
  ["LOC · gargalo local", "O limite está numa linha ou subestação da própria região da usina."],
  ["Horas com produção reduzida", "Faixas de meia hora em que pelo menos um pátio do país produziu menos por ordem do ONS (contadas como 0,5 h cada)."],
  ["Pátio (conjunto)", "Grupo de usinas vizinhas ligadas ao mesmo ponto da rede, que o ONS comanda como se fosse uma só."],
  ["Submercado", "As quatro grandes regiões elétricas do ONS: Nordeste, Sudeste/Centro-Oeste, Sul e Norte (aqui, só o Maranhão)."],
  ["CMO · custo marginal de operação", "Quanto custaria produzir mais 1 MWh naquela meia hora, calculado pelo ONS para cada região. É a base do preço de curto prazo da energia (o PLD é o CMO limitado por um piso e um teto da ANEEL)."],
  ["Valor a preço fixo", "A energia não gerada multiplicada pelo preço médio de jan–out na região: quanto ela valeria num dia comum."],
  ["Valor no momento do corte", "A energia cortada multiplicada pelo preço daquela meia hora. Fica baixo porque o corte acontece justamente quando sobra energia e o preço despenca."],
];

function Block({ title, note, guide, children }: { title: string; note?: string; guide?: string; children: ReactNode }) {
  return (
    <section className="detail__section" data-guide={guide}>
      <h3>
        {title} {note && <span className="muted">· {note}</span>}
      </h3>
      {children}
    </section>
  );
}

/** Horizontal bars: label, share bar, value. */
function Bars({ rows }: { rows: { key: string; label: string; hint?: string; value: number; color?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  return (
    <ul className="bars">
      {rows.map((row) => (
        <li key={row.key}>
          <div className="bars__head">
            <span>
              {row.label}
              {row.hint && <small>{row.hint}</small>}
            </span>
            <strong>
              {energy(row.value)} <small>{percent(row.value / total, 0)}</small>
            </strong>
          </div>
          <div className="bars__track">
            <span style={{ width: `${(row.value / max) * 100}%`, background: row.color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The two families of reasons, in plain words: nobody to consume vs. the grid could not carry it. */
function ReasonGroups({ summary }: { summary: Summary }) {
  const e = summary.curtailedByReason;
  const h = summary.curtailedHoursByReason;
  const total = summary.curtailedMwh;
  const grid = e.CNF + e.REL;
  return (
    <div className="reason-groups">
      <div className="reason-group reason-group--ene">
        <div className="reason-group__head">
          <span>Não tinha para quem mandar</span>
          <strong>{percent(e.ENE / total, 0)}</strong>
        </div>
        <div className="reason-group__value">
          {energy(e.ENE)} <small>{hours(h.ENE)} com ordem ativa</small>
        </div>
        <p>
          Sobra de energia: mesmo depois de reduzir as outras usinas que podiam ser reduzidas, o país gerava mais do que consumia. A
          energia até tinha por onde passar, mas não tinha quem usasse. <code>ENE</code>
        </p>
      </div>
      <div className="reason-group reason-group--grid">
        <div className="reason-group__head">
          <span>A rede não deu conta</span>
          <strong>{percent(grid / total, 0)}</strong>
        </div>
        <div className="reason-group__value">{energy(grid)}</div>
        <ul>
          <li>
            <b>Limite de segurança</b> · {energy(e.CNF)} · {hours(h.CNF)}
            <small>A linha estava no limite seguro; passar mais arriscaria um apagão se algo falhasse. <code>CNF</code></small>
          </li>
          <li>
            <b>Equipamento indisponível</b> · {energy(e.REL)} · {hours(h.REL)}
            <small>Uma linha ou equipamento estava desligado, e a energia não tinha por onde sair. <code>REL</code></small>
          </li>
        </ul>
      </div>
      <div className="reason-groups__bar" aria-hidden>
        <span style={{ width: `${(e.ENE / total) * 100}%`, background: REASON_COLOR.ENE }} />
        <span style={{ width: `${(e.CNF / total) * 100}%`, background: REASON_COLOR.CNF }} />
        <span style={{ width: `${(e.REL / total) * 100}%`, background: REASON_COLOR.REL }} />
      </div>
      <p className="hint">As horas se sobrepõem: em muitos momentos havia ordens de mais de um tipo ao mesmo tempo, em pátios diferentes.</p>
    </div>
  );
}

function SheetRow({ label, detail, value, hot }: { label: string; detail: string; value: string; hot?: boolean }) {
  return (
    <div className={hot ? "sheet__row sheet__row--hot" : "sheet__row"}>
      <span>
        {label}
        <small>{detail}</small>
      </span>
      <strong>{value}</strong>
    </div>
  );
}

function Fact({ label, value, note, hot, guide }: { label: string; value: string; note: string; hot?: boolean; guide?: string }) {
  return (
    <div className={hot ? "fact fact--hot" : "fact"} data-guide={guide}>
      <span>{label}</span>
      <strong>{value}</strong>
      <small>{note}</small>
    </div>
  );
}

interface Props {
  summary: Summary;
  conjuntos: Conjunto[];
  /** In presentation mode the first → opens the guided reading instead of leaving the stage. */
  presenting: boolean;
}

/** Stage 02: the whole country at once — where, when and why clean energy is thrown away. */
export function Panorama({ summary, conjuntos, presenting }: Props) {
  const n = useMemo(() => nationalInsights(summary, conjuntos), [summary, conjuntos]);
  const value = summary.value;
  const beats = useMemo(() => panoramaBeats(summary, n), [summary, n]);
  const [step, setStep] = useState<number | null>(null);
  const [guided, setGuided] = useState(false);

  useEffect(() => {
    if (!presenting || step !== null || guided) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setStep(0);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [presenting, step, guided]);

  const closeGuide = () => {
    setStep(null);
    setGuided(true);
  };
  const states = Object.entries(summary.byUf).sort(([, a], [, b]) => b.curtailedMwh - a.curtailedMwh);
  const topConjuntos = [...conjuntos].sort((a, b) => b.curtailedMwh - a.curtailedMwh).slice(0, 8);
  const peakHour = n.hourlyOfficial.indexOf(Math.max(...n.hourlyOfficial));

  return (
    <>
      <div className="hero" data-guide="hero">
        <span className="hero__kicker">Brasil · jan–out 2026 · dado oficial ONS</span>
        <strong className="hero__value">{energy(summary.curtailedMwh)}</strong>
        <span className="hero__text">
          de energia limpa <b>deixaram de ser gerados</b>: {percent(n.wastedShare, 0)} do que as eólicas e solares operadas pelo ONS
          podiam produzir com o vento e o sol disponíveis
        </span>
      </div>

      <div className="facts-row">
        <Fact
          hot
          label="Maior corte num só instante"
          value={power(summary.peakCurtailmentMw)}
          note={`${dateTime(summary.peakCurtailmentAt)} · ${percent(n.peakShareOfFleet, 0)} do parque`}
        />
        <Fact
          label="Horas com produção reduzida"
          value={percent(n.curtailedHoursShare, 0)}
          note={`${hours(summary.curtailedHours)} de ${hours(n.periodHours)} · média de ${power(summary.avgCurtailmentMwWhileCutting)} cortados`}
        />
        <Fact
          guide="scale"
          label="Como se ficassem desligados"
          value={power(n.continuousMw)}
          note={`o período todo · ≈ ${percent(n.consumptionShare, 0)} do consumo do Brasil em 2025`}
        />
        <Fact
          hot
          label="Valor que deixou de ser gerado"
          value={money(value.lostAtFixedBrl)}
          note={`a preço médio jan–out · ${money(value.lostAtMomentBrl)} pelo preço da hora`}
        />
      </div>

      <aside className="panel panel--left panel--wide">
        <div className="panel__header">
          <h2>Visão geral</h2>
        </div>
        <div className="panel__body">
          <Block title="Geração do país" note="jan–out 2026" guide="split">
            <div className="flow">
              <div className="flow__item flow__item--gen">
                <span className="flow__label">
                  Gerado e entregue à rede <i className="badge badge--measured">medido</i>
                </span>
                <strong>{energy(summary.generatedMwh)}</strong>
                <small>Energia que de fato virou eletricidade e foi usada.</small>
              </div>
              <div className="flow__item">
                <span className="flow__label">
                  Potencial sem cortes <i className="badge">estimado pelo ONS</i>
                </span>
                <strong>{energy(n.potentialMwh)}</strong>
                <small>O que o vento e o sol daquele momento permitiam gerar, se ninguém mandasse reduzir.</small>
              </div>
              <div className="flow__item flow__item--cut">
                <span className="flow__label">
                  Deixou de ser gerado <i className="badge">oficial ONS</i>
                </span>
                <strong>
                  {energy(summary.curtailedMwh)} <em>{percent(n.wastedShare)} do potencial</em>
                </strong>
                <small>O vento e o sol estavam lá, mas o ONS mandou reduzir: essa energia nunca chegou a existir.</small>
              </div>
            </div>
            <EnergySplit generatedMwh={summary.generatedMwh} curtailedMwh={summary.curtailedMwh} barOnly />
            <div className="sheet">
              <SheetRow
                label="Tempo com produção reduzida"
                detail={`${percent(n.curtailedHoursShare, 0)} das horas · corte em ${summary.curtailedDays} dias`}
                value={hours(summary.curtailedHours)}
              />
              <SheetRow
                hot
                label="Valor do que deixou de ser gerado"
                detail={`a preço médio jan–out · ${money(value.lostAtMomentBrl)} pelo preço da hora`}
                value={money(value.lostAtFixedBrl)}
              />
              <SheetRow
                label="Fator de capacidade"
                detail={`seria ${percent(n.capacityFactorPotential)} sem cortes · usinas novas contam desde que começaram a gerar`}
                value={percent(n.capacityFactorDelivered)}
              />
              <SheetRow
                label="Parque monitorado"
                detail={`${summary.conjuntoCount} pátios · ${power(summary.capacityMw)} instalados`}
                value={`${integer(summary.plantCount)} usinas`}
              />
              <SheetRow label="Período" detail={`${hours(n.periodHours)} · intervalos de 30 min`} value="1/jan a 31/out" />
            </div>
          </Block>

          <Block title="Deixou de ser gerado · por região" note="submercados do ONS">
            <Bars
              rows={REGIONS.map((region) => {
                const r = summary.byRegion[region];
                return {
                  key: region,
                  label: REGION_NAME[region],
                  hint: `gerou ${energy(r.generatedMwh)} · perdeu ${percent(r.curtailedMwh / (r.generatedMwh + r.curtailedMwh), 0)} do potencial · ${integer(r.plants)} usinas`,
                  value: r.curtailedMwh,
                };
              })}
            />
          </Block>

          <Block title="Deixou de ser gerado · por fonte">
            <Bars
              rows={SOURCES.map((source) => {
                const s = summary.bySource[source];
                return {
                  key: source,
                  label: SOURCE_LABEL[source],
                  hint: `gerou ${energy(s.generatedMwh)} · perdeu ${percent(s.curtailedMwh / (s.generatedMwh + s.curtailedMwh), 0)} do potencial · ${integer(s.plants)} usinas`,
                  value: s.curtailedMwh,
                  color: SOURCE_COLOR[source],
                };
              })}
            />
          </Block>

          <Block title="Deixou de ser gerado · por estado">
            <Bars
              rows={states.map(([uf, s]) => ({
                key: uf,
                label: uf,
                hint: `gerou ${energy(s.generatedMwh)} · perdeu ${percent(s.curtailedMwh / (s.generatedMwh + s.curtailedMwh), 0)} do potencial · ${integer(s.plants)} usinas`,
                value: s.curtailedMwh,
              }))}
            />
          </Block>

          <Block title="Pátios que mais deixaram de gerar" guide="conjuntos">
            <Bars
              rows={topConjuntos.map((c) => ({
                key: c.id,
                label: c.name.replace(/^Conj\.\s*/, ""),
                hint: `${c.uf} · ${SOURCE_LABEL[c.source]} · perdeu ${percent(c.curtailedMwh / (c.generatedMwh + c.curtailedMwh), 0)} do potencial`,
                value: c.curtailedMwh,
                color: SOURCE_COLOR[c.source],
              }))}
            />
            <p className="hint">
              Os 10 maiores somam só {percent(n.topTenShare, 0)} do total. {n.heavyLossConjuntos} pátios perderam mais de 30% do
              potencial; {n.conjuntosWithCut} de {summary.conjuntoCount} tiveram corte.
            </p>
          </Block>
        </div>
      </aside>

      <aside className="panel panel--right panel--wide">
        <div className="panel__header">
          <h2>A energia que deixou de ser gerada</h2>
        </div>
        <div className="panel__body">
          <h4 className="group">
            <span>1</span> Por que deixou de ser gerada
          </h4>
          <Block title="Os dois motivos" note="energia · horas com ordem ativa" guide="reasons">
            <ReasonGroups summary={summary} />
          </Block>

          <h4 className="group">
            <span>2</span> Onde a rede travou
          </h4>
          <Block title="Gargalo do sistema ou local">
            <OriginSplit values={summary.curtailedByOrigin} />
          </Block>
          <Block title="Os maiores gargalos do país" note="texto oficial do ONS" guide="bottlenecks">
            <RestrictionList items={summary.topRestrictions} />
          </Block>

          <h4 className="group">
            <span>3</span> Quando acontece
          </h4>
          <Block title="Mês a mês" note="% do potencial perdido embaixo">
            <MonthlyChart generated={summary.monthly.generated} curtailed={summary.monthly.curtailed} months={ALL_MONTHS} />
          </Block>
          <Block title="Dia da semana" note="média por dia" guide="weekday">
            <StackedColumns
              labels={WEEKDAYS}
              curtailed={n.dailyByWeekday}
              highlight={[5, 6]}
              height={70}
              tooltip={(i) => `${WEEKDAYS[i]}: ${energy(n.dailyByWeekday[i] ?? 0)} por dia, em média`}
            />
            <p className="hint">
              Fim de semana: {energy(n.weekendDailyMwh)} por dia, contra {energy(n.weekdayDailyMwh)} nos dias úteis. Pior mês:{" "}
              {MONTHS[n.worstMonth.index]} ({percent(n.worstMonth.rate, 0)}); melhor: {MONTHS[n.bestMonth.index]} (
              {percent(n.bestMonth.rate, 0)}).
            </p>
          </Block>
          <Block title="Hora do dia" note="soma oficial por hora">
            <StackedColumns
              labels={n.hourlyOfficial.map((_, h) => `${h}h`)}
              curtailed={n.hourlyOfficial}
              height={70}
              showEvery={3}
              tooltip={(h) => `${h}h–${h + 1}h: ${energy(n.hourlyOfficial[h] ?? 0)} no período`}
            />
            <p className="hint">
              Pior horário: {peakHour}h–{peakHour + 1}h. {percent(n.solarWindowShare, 0)} cai entre {n.solarWindow.from}h e{" "}
              {n.solarWindow.to + 1}h, quando o sol se soma ao vento.
            </p>
          </Block>

          <h4 className="group">
            <span>4</span> Quanto valia
          </h4>
          <Block title="Valor da energia que deixou de ser gerada" note="preço oficial (CMO do ONS)" guide="value">
            <div className="value-pair">
              <div>
                <span>A preço médio (jan–out)</span>
                <strong>{money(value.lostAtFixedBrl)}</strong>
                <small>quanto valeria num dia comum</small>
              </div>
              <div>
                <span>Pelo preço da hora do corte</span>
                <strong>{money(value.lostAtMomentBrl)}</strong>
                <small>média de {pricePerMwh(value.avgPriceWhileCutting)}</small>
              </div>
            </div>
            <p className="hint">
              {percent(value.zeroPriceShare, 0)} foi cortada com preço praticamente zero: sobrava tanta energia que, naquela hora, ela
              não valia nada para o sistema.
            </p>
            <table className="price-table">
              <thead>
                <tr>
                  <th>Região</th>
                  <th>Preço médio</th>
                  <th>No corte</th>
                  <th>Valor no corte</th>
                </tr>
              </thead>
              <tbody>
                {REGIONS.map((region) => (
                  <tr key={region}>
                    <td>{REGION_NAME[region]}</td>
                    <td>{integer(value.cmoPeriodAvg[region])}</td>
                    <td>{integer(value.cmoWhileCutting[region])}</td>
                    <td>{money(value.byRegionBrl[region])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Preços em R$/MWh: CMO médio do ONS em cada região.</p>
          </Block>

          <Block title="Glossário">
            <dl className="glossary">
              {GLOSSARY.map(([term, meaning]) => (
                <div key={term}>
                  <dt>{term}</dt>
                  <dd>{meaning}</dd>
                </div>
              ))}
            </dl>
          </Block>

          <p className="footnote">
            Fontes: ONS (restrição por constrained-off de eólicas e solares, intervalos de 30 min) e ANEEL SIGA. Só usinas despachadas
            pelo ONS; geração distribuída (telhados) fora. Gerado = medido; potencial e corte = apuração oficial do ONS, somada por
            pátio. Potência instalada: cadastro do ONS (ANEEL como reserva). A soma das estimativas por usina ({energy(summary.plantEstimatedCurtailedMwh)}) difere{" "}
            {percent(summary.plantEstimatedCurtailedMwh / summary.curtailedMwh - 1)}. Valor em reais: CMO semi-horário do ONS por
            submercado
            {value.imputedDays.length > 0 &&
              ` (${value.imputedDays.length} dias sem CMO publicado, preenchidos com a média dos dias vizinhos)`}
            . Cobertura: {summary.operatorCount} empresas operadoras, {summary.connectionPointCount} pontos de conexão e{" "}
            {summary.restrictionTextCount} tipos de restrição registrados. Consumo de 2025 (MME, ~562 TWh) usado só como escala.
          </p>
        </div>
      </aside>

      <div className="hud hud--panorama" data-guide="heatmap">
        <div className="hud__caption">
          <strong>Todas as horas de jan a out</strong>
          <span>
            cada pixel é uma hora · pior dia {n.worstDay.date.getDate()}/{MONTHS[n.worstDay.date.getMonth()]} ({energy(n.worstDay.mwh)}) · dia
            mediano {energy(n.medianDayMwh)} · {n.bigDays} dias acima de 10 GWh
          </span>
          {step === null && (
            <button className="btn btn--primary guide-start" onClick={() => setStep(0)}>
              ▶ Entender os dados, passo a passo
            </button>
          )}
        </div>
        <Heatmap values={summary.heatmapMwh} start={summary.heatmapStart} />
      </div>

      {step !== null && <Guide beats={beats} step={step} onStep={setStep} onClose={closeGuide} />}
    </>
  );
}
