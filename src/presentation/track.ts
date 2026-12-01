/**
 * Visit log of stage 06: each event becomes one "[visita]" line in the server log (engine/live/server.py,
 * POST /api/track). No cookies: the visitor id lives in this tab's sessionStorage only. Opening any page with
 * "?interno=1" marks this browser as ours ("?interno=0" undoes it), so our own visits are flagged INTERNO.
 */
export type TrackEvent = "open" | "preset" | "play" | "live";

const INTERNAL_KEY = "excedente:internal";
const VISITOR_KEY = "excedente:visitor";

function internal(): boolean {
  try {
    const flag = new URLSearchParams(window.location.search).get("interno");
    if (flag === "1") localStorage.setItem(INTERNAL_KEY, "1");
    if (flag === "0") localStorage.removeItem(INTERNAL_KEY);
    return localStorage.getItem(INTERNAL_KEY) === "1";
  } catch {
    return false;
  }
}

function visitor(): string {
  try {
    let id = sessionStorage.getItem(VISITOR_KEY);
    if (!id) {
      id = Math.random().toString(36).slice(2, 10).padEnd(8, "0");
      sessionStorage.setItem(VISITOR_KEY, id);
    }
    return id;
  } catch {
    return "anonimo0";
  }
}

export function track(event: TrackEvent, preset?: string): void {
  if (import.meta.env.DEV) return;
  const body = JSON.stringify({ event, preset, visitor: visitor(), internal: internal() || undefined });
  fetch("/api/track", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => {});
}
