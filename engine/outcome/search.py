"""Champion search on 2025: the best recipe of each forecast engine before the 2026 replay starts.

Each candidate recipe is scored month by month, walk-forward: trained on everything before the month
(knowledge cutoff of its first day) and scored on that month, never seen in training. The search is
greedy: every round tries each single change (add or remove a feature, change one model setting) on top
of the current best, keeps the best one if it raises the mean score by at least MIN_GAIN and wins at
least two thirds of the months, and stops when no change does.

November and December 2025 are the final exam: no search decision looks at them. The best recipe is
promoted only if it also is no worse than the starting champion on the exam, so a recipe that merely
memorised the search months does not reach 2026.

The objective is the day-ahead accuracy of each engine (1 - WAPE; F1 of "locks" for congestion). The
operational scores of congestion and surplus come from the intraday nowcast and do not depend on these
recipes; they are reported on the exam for reference.

Usage: .venv/bin/python -m engine.outcome.search [engine ...]
"""

import json
import sys
import time
from datetime import date
from typing import Dict, List, Optional, Tuple

import numpy as np
from joblib import Parallel, delayed
from threadpoolctl import threadpool_limits

from ..forecast.engines import (ENGINES, LOAD_FEATURES, SURPLUS_DISPATCH_FEATURES, SURPLUS_FEATURES,
                                SURPLUS_ONS_FEATURES, SURPLUS_PLAN_FEATURES)
from ..forecast.pools import POOL_CROSS_FEATURES, POOL_DISPATCH_FEATURES, POOL_ONS_FEATURES, POOL_PLAN_FEATURES
from .loop import Backtest
from .registry import REGISTRY, champion_config, champion_version, promote

Window = Tuple[date, date]

SEARCH_MONTHS = [(date(2025, m, 1), date(2025, m + 1, 1)) for m in range(5, 11)]  # May..October 2025
EXAM: Window = (date(2025, 11, 1), date(2026, 1, 1))
FOLDS: Dict[str, List[Window]] = {
    "load": SEARCH_MONTHS,
    "generation": SEARCH_MONTHS,
    "surplus": SEARCH_MONTHS,
    # Congestion rebuilds the grid map for each cutoff and is the slowest engine: the last three months.
    "congestion": SEARCH_MONTHS[-3:],
}
MIN_GAIN = 0.001
MAX_ROUNDS = {"load": 6, "generation": 4, "congestion": 3, "surplus": 8}
RESULTS = REGISTRY.parent / "search"

# Features each engine may gain or lose (all known at the day-ahead issue time, see engine/clock.py).
ADDABLE: Dict[str, List[str]] = {
    "load": ["ons_load_fc", "load_d1", "load_last", "load_d7"],
    "generation": ["ons_cf", "region_wind_fc", "region_radiation_fc", "wind_dir", "dow", "weekend", "cf_d1", "cf_last"],
    "congestion": POOL_DISPATCH_FEATURES + POOL_PLAN_FEATURES + POOL_ONS_FEATURES + POOL_CROSS_FEATURES,
    "surplus": SURPLUS_DISPATCH_FEATURES + SURPLUS_ONS_FEATURES + SURPLUS_PLAN_FEATURES
    + ["export_prog", "spill_d2", "dessem_NE", "dessem_SE", "pot_fc_NE", "pot_fc_SE", "prog_inflex_tot", "prog_export_tot"],
}
REMOVABLE: Dict[str, List[str]] = {
    "load": [f for f in LOAD_FEATURES if f not in ("hour", "subsystem_code")],
    "generation": ["wind_u", "wind_v", "temperature", "cloud", "doy_sin", "doy_cos", "month", "cf_d2"],
    "congestion": ["load7_NE", "load7_SE", "cloud", "evd_mean28", "rate_d2", "ev_d2"],
    "surplus": [f for f in SURPLUS_FEATURES if f not in ("hour", "potential_fc_total")],
}
SETTINGS: Dict[str, List] = {
    "learning_rate": [0.03, 0.05, 0.08, 0.12],
    "max_iter": [300, 500, 800],
    "max_leaf_nodes": [15, 31, 63, 127],
    "min_samples_leaf": [20, 40, 100, 200],
    "l2": [0.0, 1.0, 5.0],
}
# The slow engines try fewer settings per round.
SLOW_SETTINGS: Dict[str, List] = {"max_iter": [400, 800], "max_leaf_nodes": [15, 63], "min_samples_leaf": [40, 200], "l2": [0.0, 3.0]}

DEFAULTS = {"learning_rate": 0.08, "max_iter": 300, "max_leaf_nodes": 63, "min_samples_leaf": 40, "l2": 0.0}
# Structural changes: what the model learns (target, loss), not only how. Absolute error fits the median,
# which is what a WAPE score rewards.
STRUCTURE: Dict[str, List[Dict]] = {
    "load": [{"loss": "absolute_error"}],
    "generation": [{"loss": "absolute_error"}],
    "congestion": [],
    "surplus": [{"target": "total"}, {"loss": "absolute_error"}, {"ratio": True}, {"half_life": 90}, {"half_life": 180}],
}
# Candidates of a round scored in parallel processes (engines whose backtest data is small enough to copy).
JOBS = {"load": 5, "generation": 1, "congestion": 1, "surplus": 5}
_worker_backtest: Optional[Backtest] = None


def _months_job(engine: str, config: Dict, folds: List[Window]) -> List[float]:
    global _worker_backtest
    _worker_backtest = _worker_backtest or Backtest()
    with threadpool_limits(2):
        return [_worker_backtest.score(ENGINES[engine], config, w)["accuracy"] for w in folds]


def moves(engine: str, config: Dict) -> List[Tuple[str, Dict]]:
    """Every single change of the recipe tried in one round: (label, change)."""
    features = config["features"]
    out = [(f"+ {f}", {"features": features + [f]}) for f in ADDABLE[engine] if f not in features]
    out += [(f"- {f}", {"features": [x for x in features if x != f]}) for f in REMOVABLE[engine] if f in features]
    out += [(" ".join(f"{k}={v}" for k, v in c.items()), c) for c in STRUCTURE[engine] if any(config.get(k) != v for k, v in c.items())]
    grid = SLOW_SETTINGS if engine in ("generation", "congestion") else SETTINGS
    for key, values in grid.items():
        current = config.get(key, DEFAULTS[key])
        out += [(f"{key}={v}", {key: v}) for v in values if v != current]
    return out


class Scorer:
    """Mean walk-forward score of a recipe over the search months, with a cache per recipe."""

    def __init__(self, engine: str, backtest: Backtest):
        self.engine = ENGINES[engine]
        self.backtest = backtest
        self.folds = FOLDS[engine]
        self.cache: Dict[str, Dict] = {}

    def months(self, config: Dict) -> List[float]:
        key = json.dumps(config, sort_keys=True)
        if key not in self.cache:
            self.cache[key] = {"months": [self.backtest.score(self.engine, config, w)["accuracy"] for w in self.folds]}
        return self.cache[key]["months"]

    def prefetch(self, configs: List[Dict]) -> None:
        """Scores the configs not cached yet, in parallel when the engine allows it."""
        todo = list({json.dumps(c, sort_keys=True): c for c in configs if json.dumps(c, sort_keys=True) not in self.cache}.values())
        if JOBS[self.engine.name] <= 1 or len(todo) < 2:
            return
        results = Parallel(n_jobs=JOBS[self.engine.name])(delayed(_months_job)(self.engine.name, c, self.folds) for c in todo)
        for config, months in zip(todo, results):
            self.cache[json.dumps(config, sort_keys=True)] = {"months": months}

    def mean(self, config: Dict) -> float:
        return float(np.mean(self.months(config)))

    def exam(self, config: Dict) -> Dict[str, float]:
        return self.backtest.score(self.engine, config, EXAM)


def search(engine: str, backtest: Backtest) -> Dict:
    t0 = time.time()
    scorer = Scorer(engine, backtest)
    start = champion_config(engine)
    best, best_score = dict(start), scorer.mean(start)
    print(f"[{engine}] start v{champion_version(engine)}: {best_score:.4f} {np.round(scorer.months(start), 4).tolist()}", flush=True)
    history: List[Dict] = []
    for round_no in range(1, MAX_ROUNDS[engine] + 1):
        tried = []
        scorer.prefetch([{**best, **change} for _, change in moves(engine, best)])
        for label, change in moves(engine, best):
            candidate = {**best, **change}
            score = scorer.mean(candidate)
            won = sum(c > b for c, b in zip(scorer.months(candidate), scorer.months(best)))
            tried.append({"change": label, "score": round(score, 4), "gain": round(score - best_score, 4), "monthsWon": won})
            print(f"[{engine}] round {round_no} {label:<28} {score:.4f} ({score - best_score:+.4f})", flush=True)
        # A change must win most months, not just the mean (one lucky month is noise, not a better recipe).
        steady = [r for r in tried if r["monthsWon"] * 3 >= len(scorer.folds) * 2]
        winner = max(steady, key=lambda r: r["score"]) if steady else None
        history.append({"round": round_no, "tried": tried, "kept": None})
        if winner is None or winner["gain"] < MIN_GAIN:
            break
        change = dict(moves(engine, best))[winner["change"]]
        best, best_score = {**best, **change}, winner["score"]
        history[-1]["kept"] = winner["change"]
        print(f"[{engine}] round {round_no} keeps {winner['change']} -> {best_score:.4f}", flush=True)

    exam_start, exam_best = scorer.exam(start), (scorer.exam(best) if best != start else None)
    exam_best = exam_best or exam_start
    improved = best != start and exam_best["accuracy"] >= exam_start["accuracy"]
    result = {
        "engine": engine, "startVersion": champion_version(engine),
        "searchMonths": [f"{a:%Y-%m}" for a, _ in scorer.folds], "exam": f"{EXAM[0]:%Y-%m}..{EXAM[1]:%Y-%m}",
        "start": {"config": start, "months": scorer.months(start), "mean": round(scorer.mean(start), 4), "exam": exam_start},
        "best": {"config": best, "months": scorer.months(best), "mean": round(best_score, 4), "exam": exam_best},
        "history": history, "recipesTried": len(scorer.cache), "promoted": None, "seconds": round(time.time() - t0),
    }
    if improved:
        reason = (f"campeão de 2025: média dos meses de teste {result['start']['mean']:.1%} → {result['best']['mean']:.1%}, "
                  f"prova final nov–dez {exam_start['accuracy']:.1%} → {exam_best['accuracy']:.1%}")
        result["promoted"] = promote(engine, best, reason)
    elif best != start:
        result["refused"] = "piorou na prova final (nov–dez 2025)"
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / f"{engine}.json").write_text(json.dumps(result, indent=1, default=float))
    print(f"[{engine}] done in {result['seconds']}s: search {result['start']['mean']:.4f} -> {result['best']['mean']:.4f}, "
          f"exam {exam_start['accuracy']:.4f} -> {exam_best['accuracy']:.4f}, promoted {result['promoted']}", flush=True)
    return result


def main(names: Optional[List[str]] = None) -> None:
    backtest = Backtest()
    for name in names or ["load", "surplus", "generation", "congestion"]:
        search(name, backtest)


if __name__ == "__main__":
    main(sys.argv[1:])
