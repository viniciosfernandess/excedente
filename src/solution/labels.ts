import type { OfferKind, PoolKind, Zone } from "./types";

export const REGION_NAME: Record<string, string> = { N: "Norte", NE: "Nordeste", SE: "Sudeste/Centro-Oeste", S: "Sul" };

export const OFFER_LABEL: Record<OfferKind, string> = {
  firm: "Firme",
  extra: "Extra",
  reinforcement: "Reforço",
  urgent: "Urgente",
};

export const OFFER_HINT: Record<OfferKind, string> = {
  firm: "Preço garantido: se a sobra vier menor, o cliente paga o combinado e a plataforma cobre a diferença.",
  extra: "Acima da faixa firme. Vale o desconto se a sobra acontecer; se não, o cliente é avisado antes.",
  reinforcement: "Durante o dia a previsão subiu: mais energia, mesmo preço.",
  urgent: "A rede travou sem previsão: energia presa na região, desconto máximo, aceite automático primeiro.",
};

export const OFFER_COLOR: Record<OfferKind, string> = {
  firm: "#4de8ff",
  extra: "#8fb8ff",
  reinforcement: "#5dffb0",
  urgent: "#ff4f97",
};

export const POOL_KIND_LABEL: Record<PoolKind, string> = {
  national: "Sobra nacional (ENE)",
  regional: "Limite entre regiões",
  zone: "Gargalo local",
};

export function poolKind(pool: string): PoolKind {
  if (pool === "BR") return "national";
  return pool.startsWith("R:") ? "regional" : "zone";
}

export function poolLabel(pool: string, zones: Map<string, Zone>, conjuntoName: (id: string) => string): string {
  if (pool === "BR") return "Sobra nacional · todo o Brasil";
  if (pool.startsWith("R:")) return `Limite entre regiões · ${REGION_NAME[pool.slice(2)] ?? pool.slice(2)}`;
  if (pool.startsWith("Z:")) {
    const zone = zones.get(pool.slice(2));
    if (!zone) return "Gargalo local";
    return zone.line ? `Gargalo · ${zone.line}` : `Gargalo · ${titleCase(zone.key).slice(0, 60)}`;
  }
  return `Restrição nova · ${conjuntoName(pool.slice(2))}`;
}

function titleCase(text: string): string {
  return text.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
}

export const KIND_ICON: Record<string, string> = {
  h2: "H₂",
  battery: "⚡",
  datacenter: "DC",
  irrigation: "IR",
  pumping: "H₂O",
  boilers: "CA",
  cold: "❄",
  industry: "IN",
  fleet: "EV",
  plantside: "PQ",
};
