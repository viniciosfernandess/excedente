import { useCallback, useEffect, useRef, useState } from "react";

/** Simulated hours advanced per real second, per speed step. */
export const SPEEDS = [1, 4, 12, 24] as const;
const CHANNEL = "excedente-replay";

interface ReplayMessage {
  t: number;
}

/**
 * The replay clock of 2026, hour by hour. The ONS console drives it and broadcasts every change,
 * so a client app open in another tab shows the same moment.
 */
export function useReplay(totalHours: number, initial: number) {
  const [t, setTState] = useState(initial);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(4);
  const channel = useRef<BroadcastChannel | null>(null);
  const exact = useRef(initial);

  useEffect(() => {
    channel.current = new BroadcastChannel(CHANNEL);
    return () => channel.current?.close();
  }, []);

  const setT = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(totalHours - 1, Math.floor(next)));
      exact.current = clamped;
      setTState(clamped);
      channel.current?.postMessage({ t: clamped } satisfies ReplayMessage);
    },
    [totalHours],
  );

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last = performance.now();
    const tick = (now: number) => {
      exact.current += ((now - last) / 1000) * speed;
      last = now;
      const whole = Math.floor(exact.current);
      if (whole >= totalHours - 1) {
        setT(totalHours - 1);
        setPlaying(false);
        return;
      }
      setTState((prev) => {
        if (prev !== whole) channel.current?.postMessage({ t: whole } satisfies ReplayMessage);
        return whole;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, totalHours, setT]);

  return { t, setT, playing, setPlaying, speed, setSpeed };
}

/** Follows the console's clock from another tab (client app). */
export function useFollowReplay(initial: number): number {
  const [t, setT] = useState(initial);
  useEffect(() => {
    const channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<ReplayMessage>) => setT(event.data.t);
    return () => channel.close();
  }, []);
  return t;
}
