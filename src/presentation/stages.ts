export type StageId = "inicio" | "panorama" | "solucao" | "resultados" | "modelos" | "aovivo";

export interface Stage {
  id: StageId;
  index: string;
  title: string;
  subtitle: string;
}

/** Presentation stages, in order. New stages are appended here as they are built. */
export const STAGES: Stage[] = [
  { id: "inicio", index: "01", title: "Tela inicial", subtitle: "O mapa da energia limpa jogada fora" },
  { id: "panorama", index: "02", title: "O problema como um todo", subtitle: "Brasil inteiro, jan–out 2026" },
  { id: "solucao", index: "03", title: "Solução 1 · Software do ONS", subtitle: "Prever a sobra e vender antes de cortar" },
  { id: "resultados", index: "04", title: "2026 com o software", subtitle: "Resultado do ano simulado × 2026 real" },
  { id: "modelos", index: "05", title: "Como chegamos lá", subtitle: "Mini modelos de previsão e Outcome Engine" },
  { id: "aovivo", index: "06", title: "O software rodando", subtitle: "Escolha um momento de 2026 e veja hora a hora" },
];

export function stageIndex(id: StageId): number {
  return STAGES.findIndex((stage) => stage.id === id);
}
