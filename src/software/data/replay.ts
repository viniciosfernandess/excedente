import { useEffect, useRef, useState } from "react";

const CHANNEL = "excedente-replay";

interface ReplayMessage {
  t: number;
}

/** Broadcasts the console's replay hour, so a client app open in another tab shows the same moment. */
export function useBroadcastReplay(t: number): void {
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    channel.current = new BroadcastChannel(CHANNEL);
    return () => channel.current?.close();
  }, []);
  useEffect(() => {
    channel.current?.postMessage({ t } satisfies ReplayMessage);
  }, [t]);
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
