"""The deployed server: the built site (dist/) plus the live runs of stage 06 (engine/live/window.py).

  GET  /api/live/health          whether live runs are on, presets, whether Claude is on, spending against the budget
  POST /api/live/run             {"preset": id} -> {"job": id}; one run at a time, a short queue behind it
  GET  /api/live/job/<id>        status, progress lines and, when done, the result
  POST /api/track                {"event", "preset"?, "visitor", "internal"?} -> 204; one line in the server log
                                 (Railway logs, prefix "[visita]") each time someone opens or uses stage 06
  GET  /<anything else>          a file of dist/, or a folder's index.html (404 for a missing file, index.html for
                                 other unknown paths); byte ranges are answered, so video plays on Safari
  HEAD                           the same answers as GET, without the body

Safety: the Claude key is read on the server only (ANTHROPIC_API_KEY, never sent to the page or logged); the live
runs have their own ledger and budget (LIVE_BUDGET_USD, default 2.00; over it the heuristic architect takes over);
one run at a time, at most QUEUE_MAX waiting, one new run per client address every COOLDOWN_S seconds.

Live runs retrain the four models on the server and peak at about 10.6 GB, over the 8 GB of the Railway Hobby plan, so
they are off unless LIVE_RUNS=1; without them the server only serves the site (stage 06 plays the recorded replay).

Run: PORT=8787 LIVE_RUNS=1 .venv/bin/python -m engine.live.server
"""

import hashlib
import json
import mimetypes
import os
import queue
import threading
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import PurePosixPath
from typing import Dict, List, Optional, Tuple, Union

from ..config import ROOT
from ..outcome.architect import ClaudeArchitect, HeuristicArchitect, spent_usd
from .window import LEDGER, PRESETS, load_pools, run_window

DIST = ROOT / "dist"
QUEUE_MAX = 4
COOLDOWN_S = 60
MAX_JOBS_KEPT = 40
CHUNK = 1 << 20  # bytes per write when streaming a file
TRACK_EVENTS = {"open": "abriu a etapa 06", "preset": "trocou o momento", "play": "deu play", "live": "clicou em refazer ao vivo"}
TRACK_PER_MIN = 30  # visit lines per client address per minute; past it they are dropped
BRT = timezone(timedelta(hours=-3))
BUDGET_USD = float(os.environ.get("LIVE_BUDGET_USD", "2.00"))
LIVE_RUNS = os.environ.get("LIVE_RUNS") == "1"


class Jobs:
    """A single worker runs the queued windows in order; the pools of the year are built once, on first use."""

    def __init__(self) -> None:
        self.jobs: Dict[str, Dict] = {}
        self.queue: "queue.Queue[str]" = queue.Queue()
        self.lock = threading.Lock()
        self.last_start: Dict[str, float] = {}
        self.pools = None
        try:
            self.claude: Optional[ClaudeArchitect] = ClaudeArchitect(HeuristicArchitect(), ledger=LEDGER, budget_usd=BUDGET_USD)
        except RuntimeError:  # no key: the heuristic architect runs the Outcome cycle
            self.claude = None
        threading.Thread(target=self.work, daemon=True).start()

    def submit(self, preset: str, client: str) -> Dict:
        with self.lock:
            running = [j for j in self.jobs.values() if j["status"] in ("queued", "running")]
            same = next((j for j in running if j["preset"] == preset), None)
            if same:  # someone already asked for this window: watch the same run
                return {"job": same["id"]}
            if len(running) > QUEUE_MAX:
                return {"error": "fila cheia, tente em instantes", "status": HTTPStatus.TOO_MANY_REQUESTS}
            if time.time() - self.last_start.get(client, 0) < COOLDOWN_S:
                return {"error": "aguarde um minuto entre execuções", "status": HTTPStatus.TOO_MANY_REQUESTS}
            self.last_start[client] = time.time()
            job = {"id": uuid.uuid4().hex[:12], "preset": preset, "status": "queued", "log": [], "result": None, "created": time.time()}
            self.jobs[job["id"]] = job
            for old in sorted(self.jobs.values(), key=lambda j: j["created"])[:-MAX_JOBS_KEPT]:
                if old["status"] not in ("queued", "running"):
                    self.jobs.pop(old["id"], None)
        self.queue.put(job["id"])
        return {"job": job["id"]}

    def view(self, job_id: str) -> Optional[Dict]:
        job = self.jobs.get(job_id)
        if not job:
            return None
        ahead = sum(1 for j in self.jobs.values() if j["status"] == "queued" and j["created"] < job["created"])
        return {k: job[k] for k in ("id", "preset", "status", "log", "result")} | {"ahead": ahead}

    def work(self) -> None:
        while True:
            job = self.jobs.get(self.queue.get())
            if not job:
                continue
            job["status"] = "running"
            say = lambda line: job["log"].append({"s": round(time.time() - job["created"], 1), "line": line})  # noqa: E731
            try:
                if self.pools is None:
                    say("Carregando a sobra medida e os parques de 2026 (uma vez por servidor)")
                    self.pools = load_pools()
                job["result"] = run_window(job["preset"], say, self.claude, self.pools)
                job["status"] = "done"
            except Exception as exc:  # the page shows the failure; the trace stays in the server log
                traceback.print_exc()
                say(f"Falhou: {type(exc).__name__}")
                job["status"] = "error"


JOBS: Optional[Jobs] = None
TRACK_SEEN: Dict[str, List[float]] = {}
TRACK_LOCK = threading.Lock()


def track(payload: Dict, client: str, agent: str) -> None:
    """Prints one "[visita]" line for an event of stage 06. Only known values are kept; the address goes out as a
    short hash (enough to tell visitors apart, not to recover it) and the browser only as phone or computer."""
    event, preset, visitor = payload.get("event"), payload.get("preset"), payload.get("visitor")
    if event not in TRACK_EVENTS:
        return
    now = time.time()
    with TRACK_LOCK:
        recent = [s for s in TRACK_SEEN.get(client, []) if now - s < 60]
        if len(recent) >= TRACK_PER_MIN:
            return
        TRACK_SEEN[client] = recent + [now]
        if len(TRACK_SEEN) > 5000:  # forget idle addresses
            for key in [k for k, v in TRACK_SEEN.items() if now - v[-1] >= 60]:
                TRACK_SEEN.pop(key, None)
    parts = [
        f"[visita] {datetime.now(BRT):%d/%m %H:%M:%S}",
        TRACK_EVENTS[event] + (f" · {preset}" if preset in PRESETS else ""),
        f"visitante {visitor}" if isinstance(visitor, str) and len(visitor) == 8 and visitor.isalnum() else "visitante ?",
        f"rede {hashlib.sha256(client.encode()).hexdigest()[:6]}",
        "celular" if "Mobi" in agent else "computador",
    ]
    if payload.get("internal") is True:
        parts.append("INTERNO")
    print(" · ".join(parts), flush=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "excedente"

    def log_message(self, fmt: str, *args) -> None:  # request lines only, never bodies or headers
        print(f"{self.address_string()} {fmt % args}", flush=True)

    def _json(self, payload: Dict, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False, default=str).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/live/health":
            if JOBS is None:
                return self._json({"ok": True, "live": False})
            return self._json({"ok": True, "live": True, "presets": list(PRESETS), "claude": JOBS.claude is not None,
                               "spentUsd": round(spent_usd(LEDGER), 4), "budgetUsd": BUDGET_USD})
        if path.startswith("/api/live/job/") and JOBS is not None:
            view = JOBS.view(path.rsplit("/", 1)[-1])
            return self._json(view) if view else self._json({"error": "execução não encontrada"}, HTTPStatus.NOT_FOUND)
        if path.startswith("/api/"):
            return self._json({"error": "rota desconhecida"}, HTTPStatus.NOT_FOUND)
        self._static(path)

    def do_HEAD(self) -> None:  # same answer as GET without the body, for uptime checks and link previews
        self.do_GET()

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path not in ("/api/live/run", "/api/track"):
            return self._json({"error": "rota desconhecida"}, HTTPStatus.NOT_FOUND)
        length = int(self.headers.get("Content-Length") or 0)
        if length > 1024:
            return self._json({"error": "pedido grande demais"}, HTTPStatus.REQUEST_ENTITY_TOO_LARGE)
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
            payload = payload if isinstance(payload, dict) else {}
        except ValueError:
            payload = {}
        client = (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()
        if path == "/api/track":
            track(payload, client, self.headers.get("User-Agent", ""))
            self.send_response(HTTPStatus.NO_CONTENT)
            return self.end_headers()
        if JOBS is None:
            return self._json({"error": "execuções ao vivo desligadas neste servidor"}, HTTPStatus.SERVICE_UNAVAILABLE)
        preset = payload.get("preset")
        if preset not in PRESETS:
            return self._json({"error": "período desconhecido"}, HTTPStatus.BAD_REQUEST)
        out = JOBS.submit(preset, client)
        status = out.pop("status", HTTPStatus.ACCEPTED if "job" in out else HTTPStatus.BAD_REQUEST)
        self._json(out, status)

    def _static(self, path: str) -> None:
        target = (DIST / path.lstrip("/")).resolve()
        inside = target.is_relative_to(DIST.resolve())
        if inside and target.is_dir() and (target / "index.html").is_file():  # a page of its own, e.g. /apresentacao
            target = target / "index.html"
        if not inside or not target.is_file():
            if PurePosixPath(path).suffix:  # a missing file (data, script, image): say so instead of serving the page
                return self.send_error(HTTPStatus.NOT_FOUND)
            target = DIST / "index.html"
        size = target.stat().st_size
        start, end = 0, size - 1
        part = self._range(size)
        if part == "invalid":
            self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        if part:
            start, end = part
        self.send_response(HTTPStatus.PARTIAL_CONTENT if part else HTTPStatus.OK)
        self.send_header("Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if part:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Cache-Control", "public, max-age=3600" if "/assets/" in path else "no-cache")
        self.end_headers()
        if self.command == "HEAD":
            return
        with target.open("rb") as f:  # streamed in chunks: the presentation video is far too big to hold in memory
            f.seek(start)
            left = end - start + 1
            while left > 0:
                chunk = f.read(min(CHUNK, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def _range(self, size: int) -> Union[None, str, Tuple[int, int]]:
        """The single byte range asked for ("bytes=a-b", "bytes=a-", "bytes=-n"), None for the whole file, or
        "invalid" when it lies outside the file. Safari only plays video when the server answers ranges."""
        header = self.headers.get("Range", "")
        if not header.startswith("bytes=") or "," in header:
            return None
        first, _, last = header[6:].strip().partition("-")
        try:
            if first:
                start, end = int(first), int(last) if last else size - 1
            else:  # the last n bytes
                start, end = max(0, size - int(last)), size - 1
        except ValueError:
            return None
        if start >= size or start > end:
            return "invalid"
        return start, min(end, size - 1)


def main() -> None:
    global JOBS
    port = int(os.environ.get("PORT", "8787"))
    if LIVE_RUNS:
        JOBS = Jobs()
        print(f"excedente on :{port} · live runs on · Claude {'on' if JOBS.claude else 'off (heuristic architect)'} · budget US$ {BUDGET_USD:.2f}", flush=True)
    else:
        print(f"excedente on :{port} · live runs off (set LIVE_RUNS=1)", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
