import { type CSSProperties, useState } from "react";
import { energy, integer, MONTHS, percent } from "../../shared/format";
import { DEFAULT_FILTERS, type Filters, isDefault } from "../lib/filters";
import { REGION_LABEL, SOURCE_COLOR, SOURCE_LABEL } from "../lib/palette";
import type { Region, Source } from "../../shared/ons";

export type ColorMode = "curtailment" | "source";

export interface RankedPlant {
  id: string;
  name: string;
  uf: string;
  source: Source;
  curtailedMwh: number;
  rate: number;
  color: string;
}

interface Props {
  filters: Filters;
  onChange: (filters: Filters) => void;
  ufs: { uf: string; plants: number }[];
  ranked: RankedPlant[];
  matchCount: number;
  selectedId: string | null;
  onSelectPlant: (id: string) => void;
  colorMode: ColorMode;
  onColorMode: (mode: ColorMode) => void;
}

const SOURCES: Source[] = ["wind", "solar"];
const REGIONS: Region[] = ["NE", "SE", "S", "N"];
const LIST_LIMIT = 60;

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function FilterPanel(props: Props) {
  const { filters, onChange, ufs, ranked, matchCount, selectedId, onSelectPlant, colorMode, onColorMode } = props;
  const [collapsed, setCollapsed] = useState(false);
  const set = (patch: Partial<Filters>) => onChange({ ...filters, ...patch });
  const [from, to] = filters.months;

  return (
    <aside className={collapsed ? "panel panel--left panel--collapsed" : "panel panel--left"}>
      <div className="panel__header">
        <h2>Filtros</h2>
        <div className="panel__header-actions">
          {!isDefault(filters) && (
            <button className="link" onClick={() => onChange(DEFAULT_FILTERS)}>
              limpar
            </button>
          )}
          <button className="icon-btn" aria-label={collapsed ? "Abrir filtros" : "Recolher filtros"} onClick={() => setCollapsed((v) => !v)}>
            {collapsed ? "›" : "‹"}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="panel__body">
          <input
            className="search"
            type="search"
            placeholder="Buscar usina, pátio ou município"
            value={filters.search}
            onChange={(event) => set({ search: event.target.value })}
          />

          <section className="field">
            <h3>Fonte</h3>
            <div className="chips">
              {SOURCES.map((source) => (
                <button
                  key={source}
                  className={filters.sources.includes(source) ? "chip chip--on" : "chip"}
                  style={{ "--chip": SOURCE_COLOR[source] } as CSSProperties}
                  onClick={() => set({ sources: toggle(filters.sources, source) })}
                >
                  {SOURCE_LABEL[source]}
                </button>
              ))}
            </div>
          </section>

          <section className="field">
            <h3>Região (submercado)</h3>
            <div className="chips">
              {REGIONS.map((region) => (
                <button
                  key={region}
                  className={filters.regions.includes(region) ? "chip chip--on" : "chip"}
                  title={REGION_LABEL[region]}
                  onClick={() => set({ regions: toggle(filters.regions, region) })}
                >
                  {region}
                </button>
              ))}
            </div>
          </section>

          <section className="field">
            <h3>Estado {filters.ufs.length > 0 && <span className="muted">· {filters.ufs.length} selecionado(s)</span>}</h3>
            <div className="chips chips--dense">
              {ufs.map(({ uf, plants }) => (
                <button
                  key={uf}
                  className={filters.ufs.includes(uf) ? "chip chip--on" : "chip"}
                  title={`${plants} usinas`}
                  onClick={() => set({ ufs: toggle(filters.ufs, uf) })}
                >
                  {uf}
                </button>
              ))}
            </div>
          </section>

          <section className="field">
            <h3>
              Período <span className="muted">· {from === to ? MONTHS[from] : `${MONTHS[from]}–${MONTHS[to]}`} 2026</span>
            </h3>
            <div className="months">
              {MONTHS.map((label, month) => {
                const inRange = month >= from && month <= to;
                return (
                  <button
                    key={label}
                    className={inRange ? "month month--on" : "month"}
                    onClick={(event) => {
                      // Click picks a single month; shift-click extends the range.
                      if (event.shiftKey) set({ months: [Math.min(from, month), Math.max(to, month)] });
                      else set({ months: from === month && to === month ? DEFAULT_FILTERS.months : [month, month] });
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p className="hint">Clique num mês para isolar · Shift+clique para um intervalo</p>
          </section>

          <section className="field field--row">
            <label className="toggle">
              <input type="checkbox" checked={filters.onlyCurtailed} onChange={(event) => set({ onlyCurtailed: event.target.checked })} />
              Só usinas com corte
            </label>
            <div className="segmented" role="radiogroup" aria-label="Cor das usinas">
              <button aria-pressed={colorMode === "curtailment"} onClick={() => onColorMode("curtailment")}>
                % corte
              </button>
              <button aria-pressed={colorMode === "source"} onClick={() => onColorMode("source")}>
                fonte
              </button>
            </div>
          </section>

          <section className="field field--list">
            <h3>
              Ranking de desperdício <span className="muted">· {integer(matchCount)} usinas</span>
            </h3>
            <ol className="ranking">
              {ranked.slice(0, LIST_LIMIT).map((plant, position) => (
                <li key={plant.id}>
                  <button className={plant.id === selectedId ? "ranking__item ranking__item--on" : "ranking__item"} onClick={() => onSelectPlant(plant.id)}>
                    <span className="ranking__pos">{position + 1}</span>
                    <i className="dot" style={{ background: plant.color }} />
                    <span className="ranking__name">
                      {plant.name}
                      <small>
                        {SOURCE_LABEL[plant.source]} · {plant.uf}
                      </small>
                    </span>
                    <span className="ranking__value">
                      {energy(plant.curtailedMwh)}
                      <small>{percent(plant.rate, 0)}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            {matchCount > LIST_LIMIT && <p className="hint">Mostrando as {LIST_LIMIT} maiores. Use a busca para achar qualquer usina.</p>}
          </section>
        </div>
      )}
    </aside>
  );
}
