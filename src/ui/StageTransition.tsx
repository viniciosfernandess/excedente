import type { Stage } from "../stages";

/**
 * Full-screen hologram wipe played on every stage change: a light sweep crosses the screen
 * and the stage title materializes, then everything fades so the new stage shows through.
 * Remount it (via `key`) to replay.
 */
export function StageTransition({ stage }: { stage: Stage }) {
  return (
    <div className="transition" aria-hidden>
      <div className="transition__veil" />
      <div className="transition__sweep" />
      <div className="transition__grid" />
      <div className="transition__title">
        <span>{stage.index}</span>
        <strong>{stage.title}</strong>
        <em>{stage.subtitle}</em>
      </div>
    </div>
  );
}
