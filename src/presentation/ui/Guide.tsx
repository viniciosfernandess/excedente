import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { screenProjector } from "../scene/projector";

type GuideTarget =
  | { kind: "dom"; selector: string }
  | { kind: "map"; lon: number; lat: number; height: number; radius: number };

export interface Beat {
  id: string;
  target: GuideTarget;
  headline: string;
  text: string;
  /** Technical line for people from the power sector. */
  insider?: string;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PADDING = 8;
const CALLOUT_WIDTH = 340;
const GAP = 70;

function targetRect(target: GuideTarget): Rect | null {
  if (target.kind === "dom") {
    const element = document.querySelector(target.selector);
    if (!element) return null;
    const r = element.getBoundingClientRect();
    // Long blocks inside a scrolling panel: spotlight only the part that is actually visible.
    const viewport = element.closest(".panel__body")?.getBoundingClientRect();
    const top = Math.max(r.top, viewport?.top ?? -Infinity);
    const bottom = Math.min(r.bottom, viewport?.bottom ?? Infinity);
    return { x: r.left - PADDING, y: top - PADDING, width: r.width + PADDING * 2, height: Math.max(0, bottom - top) + PADDING * 2 };
  }
  const point = screenProjector.project?.(target.lon, target.lat, target.height);
  if (!point) return null;
  return { x: point[0] - target.radius, y: point[1] - target.radius, width: target.radius * 2, height: target.radius * 2 };
}

/** Place the callout on the roomier side of the target, clamped to the viewport. */
function calloutPosition(rect: Rect, height: number): { left: number; top: number; anchor: [number, number]; from: [number, number] } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const clampY = (y: number) => Math.min(vh - height - 16, Math.max(80, y));
  const clampX = (x: number) => Math.min(vw - CALLOUT_WIDTH - 16, Math.max(16, x));

  if (rect.width < vw * 0.55 && cx < vw / 2) {
    const left = clampX(rect.x + rect.width + GAP);
    const top = clampY(cy - height / 2);
    return { left, top, anchor: [rect.x + rect.width, cy], from: [left, top + height / 2] };
  }
  if (rect.width < vw * 0.55) {
    const left = clampX(rect.x - GAP - CALLOUT_WIDTH);
    const top = clampY(cy - height / 2);
    return { left, top, anchor: [rect.x, cy], from: [left + CALLOUT_WIDTH, top + height / 2] };
  }
  // Wide targets (hero, bottom strip): above or below.
  const below = cy < vh / 2;
  const top = below ? Math.min(vh - height - 16, rect.y + rect.height + GAP) : Math.max(80, rect.y - GAP - height);
  const left = clampX(cx - CALLOUT_WIDTH / 2);
  return {
    left,
    top,
    anchor: [cx, below ? rect.y + rect.height : rect.y],
    from: [left + CALLOUT_WIDTH / 2, below ? top : top + height],
  };
}

interface Props {
  beats: Beat[];
  step: number;
  onStep: (step: number) => void;
  onClose: () => void;
}

/**
 * Guided reading: dims the stage, spotlights one element at a time and ties it to a plain-language
 * callout with a curved arrow. ← → move between beats and Esc closes; while open, those keys are
 * captured so they do not also change the presentation stage.
 */
export function Guide({ beats, step, onStep, onClose }: Props) {
  const beat = beats[step]!;
  const calloutRef = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<Rect | null>(null);
  const [calloutHeight, setCalloutHeight] = useState(180);

  useEffect(() => {
    // On a phone the panels are stacked under the map and the callout sits at the bottom of the screen.
    const phone = window.matchMedia("(max-width: 900px)").matches;
    if (beat.target.kind !== "dom") {
      if (phone) document.querySelector(".stage")?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    document.querySelector(beat.target.selector)?.scrollIntoView({ block: phone ? "start" : "center", behavior: "smooth" });
  }, [beat]);

  // Targets move (smooth scroll, camera, resize): track them every frame.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const next = targetRect(beat.target);
      setRect((prev) =>
        prev && next && Math.abs(prev.x - next.x) < 0.5 && Math.abs(prev.y - next.y) < 0.5 && prev.width === next.width && prev.height === next.height
          ? prev
          : next,
      );
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [beat]);

  useLayoutEffect(() => {
    if (calloutRef.current) setCalloutHeight(calloutRef.current.offsetHeight);
  }, [beat, rect]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement) return;
      switch (event.key) {
        case "ArrowRight":
          if (step < beats.length - 1) onStep(step + 1);
          else onClose();
          break;
        case "ArrowLeft":
          if (step > 0) onStep(step - 1);
          break;
        case "Escape":
          onClose();
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [step, beats.length, onStep, onClose]);

  const position = rect ? calloutPosition(rect, calloutHeight) : null;
  const round = beat.target.kind === "map";

  return (
    <div className="guide" role="dialog" aria-label="Leitura guiada">
      {rect && (
        <div
          className={round ? "guide__spot guide__spot--round" : "guide__spot"}
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        />
      )}
      {!rect && <div className="guide__dim" />}
      {position && (
        <svg className="guide__arrow" aria-hidden>
          <defs>
            <marker id="guide-head" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="#ffd0e2" />
            </marker>
          </defs>
          <path
            d={`M${position.from[0]},${position.from[1]} Q${(position.from[0] + position.anchor[0]) / 2},${
              Math.min(position.from[1], position.anchor[1]) - 40
            } ${position.anchor[0]},${position.anchor[1]}`}
            markerEnd="url(#guide-head)"
          />
        </svg>
      )}
      <div
        ref={calloutRef}
        className="guide__callout"
        key={beat.id}
        style={position ? { left: position.left, top: position.top } : { left: "50%", top: "40%", transform: "translateX(-50%)" }}
      >
        <div className="guide__meta">
          <span>
            {step + 1} / {beats.length}
          </span>
          <button className="icon-btn" aria-label="Fechar leitura guiada" onClick={onClose}>
            ×
          </button>
        </div>
        <strong className="guide__headline">{beat.headline}</strong>
        <p className="guide__text">{beat.text}</p>
        {beat.insider && <p className="guide__insider">{beat.insider}</p>}
        <div className="guide__nav">
          <button className="btn btn--ghost" disabled={step === 0} onClick={() => onStep(step - 1)}>
            ‹ Anterior
          </button>
          <div className="guide__dots" aria-hidden>
            {beats.map((b, i) => (
              <i key={b.id} className={i === step ? "on" : i < step ? "done" : ""} />
            ))}
          </div>
          {step < beats.length - 1 ? (
            <button className="btn btn--primary" onClick={() => onStep(step + 1)}>
              Próximo ›
            </button>
          ) : (
            <button className="btn btn--primary" onClick={onClose}>
              Concluir
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
