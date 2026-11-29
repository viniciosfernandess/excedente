import { energy, integer, percent, power } from "../../shared/format";
import { RAMP_STOPS, SOURCE_COLOR, SOURCE_LABEL } from "../lib/palette";
import type { ColorMode } from "./FilterPanel";

export interface HudTotals {
  plants: number;
  conjuntos: number;
  capacityMw: number;
  generatedMwh: number;
  estimatedCurtailedMwh: number;
  officialCurtailedMwh: number;
  /** Search or "only curtailed" narrow plants but not pátios, so the official sum no longer matches 1:1. */
  plantLevelOnly: boolean;
}

export function StatsHud({ totals, colorMode, periodLabel }: { totals: HudTotals; colorMode: ColorMode; periodLabel: string }) {
  const potential = totals.generatedMwh + totals.estimatedCurtailedMwh;
  const gap = totals.officialCurtailedMwh ? totals.estimatedCurtailedMwh / totals.officialCurtailedMwh - 1 : 0;

  return (
    <div className="hud">
      <div className="hud__stats">
        <div className="hud__stat">
          <span>Usinas</span>
          <strong>{integer(totals.plants)}</strong>
          <small>{integer(totals.conjuntos)} pátios · {power(totals.capacityMw)}</small>
        </div>
        <div className="hud__stat">
          <span>Energia gerada</span>
          <strong>{energy(totals.generatedMwh)}</strong>
          <small>{periodLabel}</small>
        </div>
        <div className="hud__stat hud__stat--accent">
          <span>Energia limpa desperdiçada</span>
          <strong>{energy(totals.estimatedCurtailedMwh)}</strong>
          <small>{percent(potential ? totals.estimatedCurtailedMwh / potential : 0)} do que podia gerar · soma das usinas</small>
        </div>
        <div className="hud__stat">
          <span>Relatório oficial ONS</span>
          <strong>{energy(totals.officialCurtailedMwh)}</strong>
          <small>
            {totals.plantLevelOnly
              ? "pátios do recorte (busca filtra só usinas)"
              : `soma dos pátios · diferença ${percent(gap)}`}
          </small>
        </div>
      </div>
      <div className="hud__legend">
        {colorMode === "curtailment" ? (
          <>
            <span>% do potencial desperdiçado</span>
            <div className="ramp" style={{ background: `linear-gradient(90deg, ${RAMP_STOPS.map((s) => s.color).join(", ")})` }} />
            <div className="ramp__ticks">
              {RAMP_STOPS.map((s) => (
                <span key={s.stop}>{s.stop === RAMP_STOPS[RAMP_STOPS.length - 1]!.stop ? `${Math.round(s.stop * 100)}%+` : `${Math.round(s.stop * 100)}%`}</span>
              ))}
            </div>
          </>
        ) : (
          <div className="hud__sources">
            {(["wind", "solar"] as const).map((source) => (
              <span key={source}>
                <i className="dot" style={{ background: SOURCE_COLOR[source] }} /> {SOURCE_LABEL[source]}
              </span>
            ))}
          </div>
        )}
        <span className="hud__help">arraste para mover · botão direito gira · role para aproximar · clique numa usina ou pátio</span>
      </div>
    </div>
  );
}
