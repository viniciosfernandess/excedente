import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { dateTime, decimal, energy, hours, integer, money, MONTHS, percent, power } from "../../shared/format";
import { ALL_MONTHS, plantMetrics } from "../lib/filters";
import { REGION_LABEL, SOURCE_COLOR, SOURCE_LABEL } from "../lib/palette";
import type { Conjunto, Plant } from "../../shared/ons";
import { DailyProfile, EnergySplit, MonthlyChart, OriginSplit, ReasonBreakdown, RestrictionList } from "./charts";

interface Common {
  months: [number, number];
  periodHours: number;
  onClose: () => void;
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "cut" | "gen" }) {
  return (
    <div className={tone ? `kpi kpi--${tone}` : "kpi"}>
      <span className="kpi__label">{label}</span>
      <strong className="kpi__value">{value}</strong>
      {hint && <span className="kpi__hint">{hint}</span>}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="detail__section">
      <h3>
        {title} {note && <span className="muted">· {note}</span>}
      </h3>
      {children}
    </section>
  );
}

function Shell({ tag, color, title, subtitle, onClose, children }: {
  tag: string;
  color: string;
  title: string;
  subtitle: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  // On a phone the panels are stacked under the map: bring the chosen plant's detail into view.
  useEffect(() => {
    if (window.matchMedia("(max-width: 900px)").matches) ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [title]);

  return (
    <aside ref={ref} className="panel panel--right detail" style={{ "--accent": color } as CSSProperties}>
      <div className="detail__header">
        <span className="tag">{tag}</span>
        <button className="icon-btn" aria-label="Fechar" onClick={onClose}>
          ×
        </button>
      </div>
      <h2 className="detail__title">{title}</h2>
      <div className="detail__subtitle">{subtitle}</div>
      <div className="panel__body">{children}</div>
    </aside>
  );
}

const periodLabel = ([from, to]: [number, number]) => (from === to ? MONTHS[from] : `${MONTHS[from]}–${MONTHS[to]}`);
const isFullPeriod = ([from, to]: [number, number]) => from === ALL_MONTHS[0] && to === ALL_MONTHS[1];

export function PlantDetail({ plant, conjunto, months, periodHours, onClose, onSelectConjunto }: Common & {
  plant: Plant;
  conjunto: Conjunto | undefined;
  onSelectConjunto: (id: string) => void;
}) {
  const wind = plant.source === "wind";
  const filtered = plantMetrics(plant, months);
  const periodDays = Math.round(periodHours / 24);
  const avgGenerationMw = plant.generatedMwh / periodHours;
  const weather = wind
    ? plant.avgWindMs !== null && { label: "Vento médio medido", value: `${decimal(plant.avgWindMs)} m/s` }
    : plant.avgIrradianceWm2 !== null && { label: "Irradiância média medida", value: `${integer(plant.avgIrradianceWm2)} W/m²` };

  return (
    <Shell
      tag={`Usina ${SOURCE_LABEL[plant.source].toLowerCase()} · ${power(plant.capacityMw)}`}
      color={SOURCE_COLOR[plant.source]}
      title={plant.name}
      onClose={onClose}
      subtitle={
        <>
          <span>
            {plant.municipality} · {REGION_LABEL[plant.region]}
          </span>
          {conjunto && (
            <>
              <span>Operadora {conjunto.operator}</span>
              <button className="link" onClick={() => onSelectConjunto(conjunto.id)}>
                Ver pátio {conjunto.name} →
              </button>
            </>
          )}
        </>
      }
    >
      <Section title="Resumo jan–out 2026">
        <EnergySplit generatedMwh={plant.generatedMwh} curtailedMwh={plant.curtailedMwh} />
        {!isFullPeriod(months) && (
          <p className="callout">
            Só em {periodLabel(months)}: entregou {energy(filtered.generatedMwh)} e desperdiçou {energy(filtered.curtailedMwh)} (
            {percent(filtered.rate)} do que podia).
          </p>
        )}
      </Section>

      <Section title={wind ? "Quanto tempo as pás ficaram freadas" : "Quanto tempo a geração ficou limitada"}>
        <div className="kpis">
          <Kpi
            tone="cut"
            label={wind ? "Horas com pás freadas" : "Horas com geração limitada"}
            value={hours(plant.curtailedHours)}
            hint={`${percent(plant.curtailedHours / periodHours)} de todas as horas do período`}
          />
          <Kpi label="Dias com corte" value={`${plant.curtailedDays} de ${periodDays}`} hint={percent(plant.curtailedDays / periodDays, 0)} />
          <Kpi label="Maior corte seguido" value={hours(plant.longestCurtailmentHours)} hint="sem parar" />
          <Kpi label="Horas sob ordem do ONS" value={hours(plant.restrictedHours)} hint="pátio com restrição ativa" />
          {plant.peakCurtailmentAt && (
            <Kpi
              label="Maior corte num instante"
              value={power(plant.peakCurtailmentMw)}
              hint={`${dateTime(plant.peakCurtailmentAt)} · ${percent(plant.peakCurtailmentMw / plant.capacityMw, 0)} da potência`}
            />
          )}
        </div>
      </Section>

      <Section title="Energia">
        <div className="kpis">
          <Kpi tone="gen" label="Entregue à rede" value={energy(plant.generatedMwh)} hint={`média de ${power(avgGenerationMw)}`} />
          <Kpi
            tone="cut"
            label="Desperdiçada"
            value={energy(plant.curtailedMwh)}
            hint={`${percent(plant.curtailedMwh / (plant.generatedMwh + plant.curtailedMwh))} do potencial`}
          />
          <Kpi
            label="Fator de capacidade"
            value={plant.capacityFactor === null ? "—" : percent(plant.capacityFactor)}
            hint={
              plant.operatingHours < periodHours * 0.95
                ? `entregue ÷ máximo teórico · em operação há ${hours(plant.operatingHours)}`
                : "entregue ÷ máximo teórico"
            }
          />
          <Kpi
            tone="cut"
            label="Valor perdido"
            value={money(plant.lostValueFixedBrl)}
            hint={`a preço médio jan–out · ${money(plant.lostValueBrl)} pelo preço da hora`}
          />
          <Kpi label="Pico de geração" value={power(plant.peakGenerationMw)} hint={`potência instalada ${power(plant.capacityMw)}`} />
          {weather && <Kpi label={weather.label} value={weather.value} hint="média do período" />}
        </div>
      </Section>

      <Section title="Mês a mês" note="% desperdiçado embaixo">
        <MonthlyChart
          generated={plant.monthly.generated}
          curtailed={plant.monthly.curtailed}
          curtailedHours={plant.monthly.curtailedHours}
          months={months}
        />
        <div className="chart__legend">
          <span>
            <i className="dot dot--gen" /> entregue
          </span>
          <span>
            <i className="dot dot--cut" /> desperdiçado
          </span>
          <span className="muted">linha de baixo: horas com corte</span>
        </div>
      </Section>

      <Section title="Dia típico" note="energia por hora, soma jan–out">
        <DailyProfile generated={plant.hourly.generated} curtailed={plant.hourly.curtailed} />
      </Section>

      <Section title="Por que o ONS cortou">
        <ReasonBreakdown energyBy={plant.curtailedByReason} hoursBy={plant.curtailedHoursByReason} />
      </Section>

      <Section title="Onde estava o gargalo">
        <OriginSplit values={plant.curtailedByOrigin} />
      </Section>

      <Section title="Restrições registradas pelo ONS" note="texto oficial">
        <RestrictionList items={plant.topRestrictions} />
      </Section>

      <Section title="Ficha técnica">
        <dl className="facts">
          <dt>Código ONS</dt>
          <dd>{plant.id}</dd>
          <dt>CEG (ANEEL)</dt>
          <dd>{plant.ceg}</dd>
          <dt>Modalidade</dt>
          <dd>{plant.modality}</dd>
          <dt>Pátio (conjunto)</dt>
          <dd>{conjunto ? `${conjunto.name} · ${conjunto.id}` : plant.conjuntoId}</dd>
          <dt>Subestação</dt>
          <dd>{conjunto?.connectionPoint ?? "—"}</dd>
          <dt>Submercado</dt>
          <dd>
            {REGION_LABEL[plant.region]} ({plant.region})
          </dd>
          <dt>Coordenadas</dt>
          <dd>
            {decimal(plant.lat, 4)}, {decimal(plant.lon, 4)}
            {plant.locationApproximate && <span className="muted"> · aproximada (centro do pátio)</span>}
          </dd>
        </dl>
        <p className="footnote">
          Fontes: ONS (restrição por constrained-off, intervalos de 30 min; CMO semi-horário para o valor em reais) e ANEEL SIGA. O ONS publica o corte oficial por pátio;
          o corte desta usina é estimado nos intervalos em que o pátio estava restrito, pela diferença entre o que ela podia gerar
          (geração de referência) e o que gerou. A soma das usinas bate com o total oficial com cerca de 2% de diferença.
        </p>
      </Section>
    </Shell>
  );
}

export function ConjuntoDetail({ conjunto, plants, months, periodHours, onClose, onSelectPlant }: Common & {
  conjunto: Conjunto;
  plants: Plant[];
  onSelectPlant: (id: string) => void;
}) {
  const estimated = plants.reduce((sum, p) => sum + p.curtailedMwh, 0);
  const members = [...plants].sort((a, b) => b.curtailedMwh - a.curtailedMwh);
  const periodDays = Math.round(periodHours / 24);

  return (
    <Shell
      tag={`Pátio ${SOURCE_LABEL[conjunto.source].toLowerCase()} · dado oficial ONS`}
      color={SOURCE_COLOR[conjunto.source]}
      title={conjunto.name}
      onClose={onClose}
      subtitle={
        <>
          <span>
            {REGION_LABEL[conjunto.region]} · {conjunto.uf} · {plants.length} usinas · {power(conjunto.capacityMw)}
          </span>
          <span>Operadora {conjunto.operator}</span>
          <span>Subestação {conjunto.connectionPoint}</span>
        </>
      }
    >
      <Section title="Resumo jan–out 2026">
        <EnergySplit generatedMwh={conjunto.generatedMwh} curtailedMwh={conjunto.curtailedMwh} />
      </Section>

      <Section title="Tempo sob restrição">
        <div className="kpis">
          <Kpi tone="cut" label="Horas com restrição" value={hours(conjunto.restrictedHours)} hint={percent(conjunto.restrictedHours / periodHours)} />
          <Kpi label="Dias com restrição" value={`${conjunto.restrictedDays} de ${periodDays}`} />
          <Kpi
            tone="cut"
            label="Valor perdido"
            value={money(conjunto.lostValueFixedBrl)}
            hint={`a preço médio jan–out · ${money(conjunto.lostValueBrl)} pelo preço da hora`}
          />
        </div>
      </Section>

      <Section title="Mês a mês" note="% desperdiçado embaixo">
        <MonthlyChart generated={conjunto.monthly.generated} curtailed={conjunto.monthly.curtailed} months={months} />
      </Section>

      <Section title="Por que o ONS cortou">
        <ReasonBreakdown energyBy={conjunto.curtailedByReason} hoursBy={conjunto.restrictedHoursByReason} />
      </Section>

      <Section title="Onde estava o gargalo">
        <OriginSplit values={conjunto.curtailedByOrigin} />
      </Section>

      <Section title="Restrições registradas pelo ONS" note="texto oficial">
        <RestrictionList items={conjunto.topRestrictions} />
      </Section>

      <Section title="Usinas do pátio" note={`soma estimada ${energy(estimated)} · oficial ${energy(conjunto.curtailedMwh)}`}>
        <ol className="ranking">
          {members.map((plant) => {
            const potential = plant.generatedMwh + plant.curtailedMwh;
            return (
              <li key={plant.id}>
                <button className="ranking__item" onClick={() => onSelectPlant(plant.id)}>
                  <i className="dot" style={{ background: SOURCE_COLOR[plant.source] }} />
                  <span className="ranking__name">
                    {plant.name}
                    <small>
                      {power(plant.capacityMw)} · {hours(plant.curtailedHours)} com corte
                    </small>
                  </span>
                  <span className="ranking__value">
                    {energy(plant.curtailedMwh)}
                    <small>{percent(potential ? plant.curtailedMwh / potential : 0, 0)}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </Section>
    </Shell>
  );
}
