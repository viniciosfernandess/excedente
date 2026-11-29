import { useEffect, useMemo, useRef, useState } from "react";
import { Color } from "three";
import { energy, MONTHS } from "../../shared/format";

/** Dark → cyan → yellow → hot pink. */
const STOPS = ["#0b2a55", "#1f7fd1", "#4de8ff", "#ffe14d", "#ff4f97"].map((hex) => new Color(hex));

function colorAt(t: number): Color {
  const scaled = Math.min(0.9999, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.floor(scaled);
  return STOPS[i]!.clone().lerp(STOPS[i + 1]!, scaled - i);
}

interface Props {
  /** MWh per day (rows) and hour (columns). */
  values: number[][];
  /** ISO date of the first row. */
  start: string;
}

interface Tip {
  x: number;
  label: string;
}

/**
 * Every hour of the year in one picture: days run left to right, hours of the day top to bottom,
 * color is the energy the ONS ordered cut nationwide in that hour.
 */
export function Heatmap({ values, start }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const days = values.length;
  const max = useMemo(() => Math.max(1, ...values.flat()), [values]);
  const startDate = useMemo(() => new Date(`${start}T00:00:00`), [start]);

  const monthTicks = useMemo(() => {
    const ticks: { label: string; left: number }[] = [];
    for (let d = 0; d < days; d++) {
      const date = new Date(startDate.getTime() + d * 86_400_000);
      if (date.getDate() === 1) ticks.push({ label: MONTHS[date.getMonth()] ?? "", left: (d / days) * 100 });
    }
    return ticks;
  }, [days, startDate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    canvas.width = days;
    canvas.height = 24;
    const image = context.createImageData(days, 24);
    values.forEach((row, day) =>
      row.forEach((value, hour) => {
        // Square root keeps the many medium hours visible next to the extreme peaks.
        const color = colorAt(Math.sqrt(value / max));
        const offset = (hour * days + day) * 4;
        image.data[offset] = color.r * 255;
        image.data[offset + 1] = color.g * 255;
        image.data[offset + 2] = color.b * 255;
        image.data[offset + 3] = 255;
      }),
    );
    context.putImageData(image, 0, 0);
  }, [values, days, max]);

  return (
    <div className="heatmap">
      <div className="heatmap__hours" aria-hidden>
        <span>0h</span>
        <span>6h</span>
        <span>12h</span>
        <span>18h</span>
        <span>23h</span>
      </div>
      <div className="heatmap__body">
        <canvas
          ref={canvasRef}
          className="heatmap__canvas"
          role="img"
          aria-label="Corte nacional por dia e hora, janeiro a outubro de 2026"
          onMouseLeave={() => setTip(null)}
          onMouseMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const day = Math.min(days - 1, Math.floor(((event.clientX - rect.left) / rect.width) * days));
            const hour = Math.min(23, Math.floor(((event.clientY - rect.top) / rect.height) * 24));
            const date = new Date(startDate.getTime() + day * 86_400_000);
            setTip({
              x: event.clientX - rect.left,
              label: `${date.getDate()}/${MONTHS[date.getMonth()]} · ${hour}h–${hour + 1}h: ${energy(values[day]?.[hour] ?? 0)} cortados`,
            });
          }}
        />
        <div className="heatmap__months">
          {monthTicks.map((tick) => (
            <span key={tick.label} style={{ left: `${tick.left}%` }}>
              {tick.label}
            </span>
          ))}
        </div>
        {tip && (
          <div className="heatmap__tip" style={{ left: tip.x }}>
            {tip.label}
          </div>
        )}
      </div>
      <div className="heatmap__scale">
        <span>mais</span>
        <i style={{ background: `linear-gradient(0deg, ${STOPS.map((c) => `#${c.getHexString()}`).join(", ")})` }} />
        <span>menos</span>
      </div>
    </div>
  );
}
