import { Color } from "three";
import type { Origin, Reason, Region, Source } from "../../shared/ons";

export const SOURCE_COLOR: Record<Source, string> = { wind: "#4de8ff", solar: "#ffcb47" };
export const SOURCE_LABEL: Record<Source, string> = { wind: "Eólica", solar: "Solar" };

export const REGION_LABEL: Record<Region, string> = {
  NE: "Nordeste",
  SE: "Sudeste/Centro-Oeste",
  S: "Sul",
  N: "Norte",
};

export const REASON_COLOR: Record<Reason, string> = { ENE: "#ff3d8b", CNF: "#b17bff", REL: "#ff9a3d" };
export const REASON_LABEL: Record<Reason, string> = {
  ENE: "Sobra de energia",
  CNF: "Limite de segurança da rede",
  REL: "Equipamento da rede indisponível",
};
export const REASON_HINT: Record<Reason, string> = {
  ENE: "Havia mais geração do que consumo no país naquele momento.",
  CNF: "A rede não conseguia escoar com segurança (confiabilidade elétrica).",
  REL: "Linha ou equipamento de transmissão fora de operação (indisponibilidade externa).",
};

export const ORIGIN_LABEL: Record<Origin, string> = { SIS: "Gargalo do sistema", LOC: "Gargalo local" };
export const ORIGIN_HINT: Record<Origin, string> = {
  SIS: "limite da rede nacional (ex.: intercâmbio Nordeste→Sudeste)",
  LOC: "limite na linha ou subestação da região",
};

/** Share of the potential that was curtailed → color, from calm cyan to hot pink. */
const RAMP: [number, Color][] = [
  [0, new Color("#29f0ff")],
  [0.12, new Color("#4dffa6")],
  [0.25, new Color("#ffe14d")],
  [0.4, new Color("#ff8a3d")],
  [0.55, new Color("#ff2d78")],
];

export const RAMP_STOPS = RAMP.map(([stop, color]) => ({ stop, color: `#${color.getHexString()}` }));

export function curtailmentColor(rate: number, target = new Color()): Color {
  const first = RAMP[0]!;
  const last = RAMP[RAMP.length - 1]!;
  if (rate <= first[0]) return target.copy(first[1]);
  if (rate >= last[0]) return target.copy(last[1]);
  for (let i = 1; i < RAMP.length; i++) {
    const [stop, color] = RAMP[i]!;
    const [prevStop, prevColor] = RAMP[i - 1]!;
    if (rate <= stop) return target.copy(prevColor).lerp(color, (rate - prevStop) / (stop - prevStop));
  }
  return target.copy(last[1]);
}
