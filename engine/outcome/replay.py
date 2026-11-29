"""The 2026 replay with the software at work: weekly Outcome Engines feeding the forecasts the market runs on.

Engines feed each other, so they run in order, each week of 2026 forecast by that week's champion:

  1. load and generation   weekly Outcome over the 43 weeks (in parallel)
  2. pipeline              2026 forecasts of load and generation replaced by theirs (forecast_oos, forecast_load)
  3. congestion            weekly Outcome, its inputs now the Outcome load and generation forecasts
  4. pipeline              grid forecasts replaced too (the national frame's grid forecast)
  5. surplus               weekly Outcome on that national frame
  6. pipeline + live + benchmarks + market replay and screens (engine/export.py), all four replaced

A step whose weekly forecasts already exist is skipped (`--resume`), so an interrupted run continues.

Usage: .venv/bin/python -m engine.outcome.replay [--resume]
"""

import subprocess
import sys
import time

from ..export import run as export_run
from ..forecast import live as forecast_live
from ..forecast import run as forecast_run
from . import benchmarks
from .weekly import FORECASTS


def weekly(*engines: str, resume: bool) -> None:
    todo = [e for e in engines if not (resume and (FORECASTS / f"{e}.parquet").exists() and _complete(e))]
    procs = [subprocess.Popen([sys.executable, "-u", "-m", "engine.outcome.weekly", "--claude", e]) for e in todo]
    for engine, proc in zip(todo, procs):
        if proc.wait() != 0:
            raise SystemExit(f"weekly Outcome of {engine} failed")


def _complete(engine: str) -> bool:
    import json

    from .weekly import FIRST_WEEK, LAST_WEEK, OUT

    path = OUT / f"{engine}_claude.json"
    return path.exists() and json.loads(path.read_text())["summary"]["weeks"] == (LAST_WEEK - FIRST_WEEK).days // 7 + 1


def main(resume: bool) -> None:
    t0 = time.time()
    weekly("load", "generation", resume=resume)
    forecast_run.run(use_outcome=True)
    weekly("congestion", resume=resume)
    forecast_run.run(use_outcome=True)
    weekly("surplus", resume=resume)
    forecast_run.run(use_outcome=True)
    forecast_live.run()
    benchmarks.build()
    export_run()
    print(f"2026 replay with the Outcome Engines done in {(time.time() - t0) / 3600:.1f} h", flush=True)


if __name__ == "__main__":
    main("--resume" in sys.argv)
