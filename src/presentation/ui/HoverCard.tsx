import { energy, percent } from "../../shared/format";
import type { Hover } from "../scene/MapScene";

interface Props {
  hover: Hover;
  title: string;
  subtitle: string;
  curtailedMwh: number;
  /** Curtailed share of the potential; omitted for pátios. */
  rate?: number;
  official: boolean;
}

/** Tooltip that follows the pointer over plants and pátios. */
export function HoverCard({ hover, title, subtitle, curtailedMwh, rate, official }: Props) {
  return (
    <div className="hover-card" style={{ left: hover.x, top: hover.y }}>
      <strong>{title}</strong>
      <span>{subtitle}</span>
      <span className="hover-card__value">
        {energy(curtailedMwh)} {official ? "cortados (oficial ONS)" : "desperdiçados"}
        {rate !== undefined && ` · ${percent(rate)}`}
      </span>
    </div>
  );
}
