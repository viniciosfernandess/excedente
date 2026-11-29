export const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out"] as const;
export const MONTH_NAMES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro"] as const;

const nf = (digits: number) =>
  new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const nf0 = nf(0);
const nf1 = nf(1);
const nf2 = nf(2);

/** Formats an energy amount given in MWh using the most readable unit. */
export function energy(mwh: number): string {
  const abs = Math.abs(mwh);
  if (abs >= 1e6) return `${nf2.format(mwh / 1e6)} TWh`;
  if (abs >= 1e3) return `${nf1.format(mwh / 1e3)} GWh`;
  return `${nf0.format(mwh)} MWh`;
}

export function power(mw: number): string {
  return mw >= 1000 ? `${nf1.format(mw / 1000)} GW` : `${nf1.format(mw)} MW`;
}

export function percent(ratio: number, digits = 1): string {
  return `${nf(digits).format(ratio * 100)}%`;
}

export function hours(value: number): string {
  return `${nf0.format(value)} h`;
}

export function integer(value: number): string {
  return nf0.format(value);
}

export function decimal(value: number, digits = 1): string {
  return nf(digits).format(value);
}

/** "2026-08-24T09:00:00" → "24/ago, 09:00" (ONS timestamps are local time). */
export function dateTime(iso: string): string {
  const [date = "", time = ""] = iso.split("T");
  const [, month = "1", day = "1"] = date.split("-");
  return `${Number(day)}/${MONTHS[Number(month) - 1] ?? month}, ${time.slice(0, 5)}`;
}

/** Reais in the most readable unit: "R$ 5,53 bi", "R$ 7,3 mi", "R$ 51". */
export function money(brl: number): string {
  const abs = Math.abs(brl);
  if (abs >= 1e9) return `R$ ${nf2.format(brl / 1e9)} bi`;
  if (abs >= 1e6) return `R$ ${nf1.format(brl / 1e6)} mi`;
  if (abs >= 1e3) return `R$ ${nf0.format(brl / 1e3)} mil`;
  return `R$ ${nf0.format(brl)}`;
}

export function pricePerMwh(brl: number): string {
  return `R$ ${nf0.format(brl)}/MWh`;
}
