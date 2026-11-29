import { useEffect, useMemo } from "react";
import { energy, percent } from "../../shared/format";
import { project } from "../lib/geo";
import { REGION_LABEL } from "../lib/palette";
import type { Region, Totals } from "../../shared/ons";
import { createLabel, disposeLabel } from "./labels";

const LABEL_HEIGHT = 0.06;
const REGIONS: Region[] = ["NE", "SE", "S", "N"];
/**
 * Where each tag floats ([lon, lat], height). Norte's plants sit in Maranhão, right next to the
 * Nordeste ones, so tags are anchored by hand over each submarket instead of at plant centroids.
 */
const ANCHORS: Record<Region, { lon: number; lat: number; height: number }> = {
  NE: { lon: -33.5, lat: -9.5, height: 2.4 },
  N: { lon: -50, lat: -3.5, height: 2.4 },
  SE: { lon: -47.5, lat: -18.5, height: 2.4 },
  S: { lon: -57, lat: -26, height: 2 },
};

interface Props {
  totals: Record<Region, Totals>;
}

/** Floating holographic tags with each ONS submarket's official curtailment. */
export function RegionLabels({ totals }: Props) {
  const labels = useMemo(() => {
    const national = REGIONS.reduce((sum, r) => sum + totals[r].curtailedMwh, 0);
    return REGIONS.map((region) => {
      const anchor = ANCHORS[region];
      const [x, z] = project(anchor.lon, anchor.lat);
      const t = totals[region];
      return {
        region,
        position: [x, anchor.height, z] as const,
        label: createLabel(
          [
            { text: REGION_LABEL[region].toUpperCase(), color: "#c9fbff", size: 26, weight: 600 },
            { text: energy(t.curtailedMwh), color: "#ffd0e2", size: 40, weight: 600, mono: true },
            { text: `${percent(t.curtailedMwh / national, 0)} do corte do país`, color: "#bdf6ff", size: 20 },
          ],
          { panel: true },
        ),
      };
    });
  }, [totals]);
  useEffect(() => () => labels.forEach(({ label }) => disposeLabel(label)), [labels]);

  return (
    <group>
      {labels.map(({ region, position, label }) => (
        <sprite
          key={region}
          material={label.material}
          position={position}
          scale={[LABEL_HEIGHT * label.aspect, LABEL_HEIGHT, 1]}
          renderOrder={10}
          raycast={() => null}
        />
      ))}
    </group>
  );
}
