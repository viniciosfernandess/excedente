import { dateTime, energy, hours, money, MONTH_NAMES, MONTHS, percent, power, pricePerMwh } from "../../shared/format";
import type { NationalInsights } from "../lib/national";
import type { Summary } from "../../shared/ons";
import type { Beat } from "./Guide";

/** Short name of the transmission line in an ONS restriction text, e.g. "LT 500 kV Açu III / Jaguaruana II". */
function lineName(description: string): string | null {
  const match = /(LTS?\s+\d+\s*KV\s+[^–(\-]+)/i.exec(description);
  if (!match) return null;
  return match[1]!
    .trim()
    .split(/\s+/)
    .map((word) => {
      if (/^LTS?$/i.test(word) || /^[IVX]+$/i.test(word) || /^\d/.test(word) || word === "/") return word.toUpperCase();
      if (/^KV$/i.test(word)) return "kV";
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(" ");
}

const day = (date: Date) => `${date.getDate()}/${MONTHS[date.getMonth()]}`;

/** The guided reading of stage 02, every number computed from the official data. */
export function panoramaBeats(summary: Summary, n: NationalInsights): Beat[] {
  const ne = summary.byRegion.NE;
  const rn = summary.byUf["RN"];
  const reasons = summary.curtailedByReason;
  const grid = reasons.CNF + reasons.REL;
  const topLine = summary.topRestrictions.find((r) => r.reason !== "ENE");
  const topLineName = topLine ? lineName(topLine.description) : null;
  const weekendLift = n.weekendDailyMwh / n.weekdayDailyMwh - 1;

  return [
    {
      id: "hero",
      target: { kind: "dom", selector: "[data-guide=hero]" },
      headline: "Energia limpa que deixou de ser gerada",
      text: `Entre janeiro e outubro, ${energy(summary.curtailedMwh)} deixaram de ser gerados por ordem do ONS. O vento soprava e o sol brilhava, mas as usinas foram mandadas produzir menos: essa energia nunca chegou a existir.`,
      insider: "Soma oficial de val_geracaonaorealizadaapurada × 0,5 h, pátio por pátio.",
    },
    {
      id: "split",
      target: { kind: "dom", selector: "[data-guide=split]" },
      headline: `Gerou ${energy(summary.generatedMwh)}; podia ${energy(n.potentialMwh)}`,
      text: `Tudo o que foi gerado, ${energy(summary.generatedMwh)} (medido), chegou à rede e foi usado. Sem cortes, o vento e o sol permitiam ${energy(n.potentialMwh)}. A diferença, ${percent(n.wastedShare, 0)} do potencial, deixou de ser gerada.`,
      insider: `Fator de capacidade: potencial ${percent(n.capacityFactorPotential)} → realizado ${percent(n.capacityFactorDelivered)}.`,
    },
    {
      id: "nordeste",
      target: { kind: "map", lon: -37.8, lat: -7.2, height: 0.2, radius: 120 },
      headline: `${Math.round((ne.curtailedMwh / summary.curtailedMwh) * 10)} em cada 10 MWh cortados são do Nordeste`,
      text: `O Nordeste perdeu ${energy(ne.curtailedMwh)}. Só o Rio Grande do Norte jogou fora ${energy(rn?.curtailedMwh ?? 0)}, ${percent((rn?.curtailedMwh ?? 0) / ((rn?.generatedMwh ?? 0) + (rn?.curtailedMwh ?? 1)), 0)} do que podia gerar.`,
      insider: `Submercado NE: ${ne.plants} usinas, ${power(ne.capacityMw)} instalados.`,
    },
    {
      id: "scale",
      target: { kind: "dom", selector: "[data-guide=scale]" },
      headline: `Como ${power(n.continuousMw)} desligados o tempo todo`,
      text: `Espalhando o desperdício pelo período inteiro, é como se ${power(n.continuousMw)} de usinas (${percent(n.continuousShareOfFleet, 0)} do parque) ficassem paradas dia e noite. Equivale a cerca de ${percent(n.consumptionShare, 0)} de toda a eletricidade consumida no Brasil em 2025.`,
    },
    {
      id: "value",
      target: { kind: "dom", selector: "[data-guide=value]" },
      headline: `${money(summary.value.lostAtFixedBrl)} que deixaram de existir`,
      text: `A preço médio de janeiro a outubro, a energia não gerada valeria ${money(summary.value.lostAtFixedBrl)}. Pelo preço da hora exata do corte, só ${money(summary.value.lostAtMomentBrl)}: ${percent(summary.value.zeroPriceShare, 0)} dela foi cortada com preço quase zero. A energia sobra justamente quando ninguém paga por ela.`,
      insider: `CMO semi-horário do ONS por submercado; média ponderada no corte: ${pricePerMwh(summary.value.avgPriceWhileCutting)}.`,
    },
    {
      id: "heatmap",
      target: { kind: "dom", selector: "[data-guide=heatmap]" },
      headline: "Quase todo dia, quase toda manhã",
      text: `Cada pixel é uma hora. Houve corte em ${percent(n.curtailedHoursShare, 0)} das horas do período, e ${percent(n.solarWindowShare, 0)} do corte cai entre ${n.solarWindow.from}h e ${n.solarWindow.to + 1}h, quando o sol se soma ao vento. O pior dia foi ${day(n.worstDay.date)}, com ${energy(n.worstDay.mwh)}.`,
      insider: `Pico: ${power(summary.peakCurtailmentMw)} cortados ao mesmo tempo (${percent(n.peakShareOfFleet, 0)} do instalado), ${dateTime(summary.peakCurtailmentAt)}.`,
    },
    {
      id: "weekday",
      target: { kind: "dom", selector: "[data-guide=weekday]" },
      headline: "Piora no inverno e no fim de semana",
      text: `${MONTH_NAMES[n.bestMonth.index]} perdeu ${percent(n.bestMonth.rate, 0)} do potencial; ${MONTH_NAMES[n.worstMonth.index]?.toLowerCase()}, ${percent(n.worstMonth.rate, 0)}. No fim de semana o corte diário é ${percent(weekendLift, 0)} maior: o consumo cai, o vento e o sol continuam.`,
    },
    {
      id: "ene",
      target: { kind: "dom", selector: "[data-guide=reasons]" },
      headline: `${percent(reasons.ENE / summary.curtailedMwh, 0)}: não tinha para quem mandar`,
      text: `Em ${energy(reasons.ENE)}, mesmo com as outras usinas reduzidas ao mínimo, o país gerava mais do que consumia. Não faltava linha: faltava quem usasse a energia naquele momento. Para manter o sistema equilibrado, o ONS manda gerar menos.`,
      insider: `ENE · origem SIS · "Controle de frequência do SIN" · ${hours(summary.curtailedHoursByReason.ENE)} com ordem ativa.`,
    },
    {
      id: "grid",
      target: { kind: "dom", selector: "[data-guide=bottlenecks]" },
      headline: `${percent(grid / summary.curtailedMwh, 0)}: tinha quem usasse, mas a rede não deu conta`,
      text: `Limite de segurança (${energy(reasons.CNF)}): a linha está no limite seguro. Equipamento indisponível (${energy(reasons.REL)}): a linha está desligada.${
        topLine && topLineName ? ` Só a ${topLineName} causou ${energy(topLine.mwh)}.` : ""
      }`,
      insider: "CNF e REL, locais (LOC) ou do sistema (SIS); textos oficiais do ONS ao lado.",
    },
    {
      id: "system",
      target: { kind: "dom", selector: "[data-guide=conjuntos]" },
      headline: "Não é uma usina: é o sistema",
      text: `Os 10 maiores pátios somam só ${percent(n.topTenShare, 0)} do que deixou de ser gerado. ${n.heavyLossConjuntos} pátios perderam mais de 30% do que podiam gerar, e ${n.conjuntosWithCut} de ${summary.conjuntoCount} tiveram corte.`,
    },
  ];
}
