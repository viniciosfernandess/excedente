"""Benchmarks of the champions: day-ahead and next-hour accuracy, 2025 (before the replay) and 2026 (replay).

Both horizons are out of sample. Day-ahead: every month forecast by models trained before it (rolling
forecasts of engine/forecast/run.py). Next hour: for congestion and surplus the operation's next-hour
model, scored month by month; for load and generation the live update one hour ahead (engine/forecast/live.py,
gains fitted on 2025 and frozen for 2026). The Outcome Engine reads these as the reference to beat.

Usage: .venv/bin/python -m engine.outcome.benchmarks   (after engine.forecast.live)
"""

import json
from typing import Dict, List

import numpy as np

from ..config import SIM_START, WORK
from ..forecast.live import LIVE_FILE
from .registry import REGISTRY, champion_version

BENCHMARKS = REGISTRY.parent / "benchmarks.json"
ENGINES = ("load", "generation", "congestion", "surplus")
# Score of each engine's next-hour forecast in the monthly scores (load and generation use the live update).
NEXT_HOUR_METRIC = {"congestion": "operationalAccuracy", "surplus": "operationalAccuracy"}


def _period(rows: List[Dict], key: str) -> Dict:
    values = [r[key] for r in rows if r.get(key) is not None and np.isfinite(r[key])]
    return {"months": f"{rows[0]['month'][:7]}..{rows[-1]['month'][:7]}", "mean": round(float(np.mean(values)), 4)} if values else {}


def build() -> Dict:
    scores = json.loads((WORK / "forecast_scores.json").read_text())["scores"]
    live = json.loads(LIVE_FILE.read_text())
    replay_start = SIM_START.isoformat()
    out: Dict[str, Dict] = {}
    for name in ENGINES:
        rows = scores[name]
        years = {"2025": [r for r in rows if r["month"] < replay_start], "2026": [r for r in rows if r["month"] >= replay_start]}
        entry: Dict = {"version": champion_version(name)}
        for year, part in years.items():
            entry[year] = {"dayAhead": _period(part, "accuracy")}
            if name in NEXT_HOUR_METRIC:
                entry[year]["nextHour"] = _period(part, NEXT_HOUR_METRIC[name])
            else:
                block = live[name]["calibration" if year == "2025" else "replay"]
                months = block.get("period") or entry[year]["dayAhead"].get("months")
                entry[year]["nextHour"] = {"months": months, "mean": block["updated"][0]}
        out[name] = entry
    BENCHMARKS.write_text(json.dumps(out, indent=1))
    return out


if __name__ == "__main__":
    for engine, b in build().items():
        print(f"{engine:<11} v{b['version']}  2025 day-ahead {b['2025']['dayAhead'].get('mean', float('nan')):.3f} next-hour {b['2025']['nextHour'].get('mean', float('nan')):.3f}"
              f" | 2026 day-ahead {b['2026']['dayAhead'].get('mean', float('nan')):.3f} next-hour {b['2026']['nextHour'].get('mean', float('nan')):.3f}")
