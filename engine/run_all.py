"""End-to-end pipeline: data -> forecasts (2025 champions) -> benchmarks -> market replay -> screens.

The champions are chosen before the replay (engine/outcome/search.py) and improved week by week inside it by
the Outcome Engine (engine/outcome/weekly.py), which runs on its own.

Usage: .venv/bin/python -m engine.run_all
"""

import json
import time

from . import export, fetch, prepare
from .forecast import live as forecast_live
from .forecast import run as forecast_run
from .outcome import benchmarks


def main() -> None:
    t0 = time.time()
    fetch.fetch_ons()
    fetch.fetch_weather()
    con = prepare.connect()
    prepare.build(con)
    report = prepare.report(con)
    con.close()
    print(json.dumps(report, indent=1))
    if abs(report["curtailment2026TwhOfficial"] - report["curtailment2026TwhEngine"]) > 1e-3:
        raise SystemExit("engine tables do not reconcile with the official ONS total")
    forecast_run.run()
    forecast_live.run()
    benchmarks.build()
    export.run()
    print(f"pipeline done in {(time.time() - t0) / 60:.1f} min")


if __name__ == "__main__":
    main()
