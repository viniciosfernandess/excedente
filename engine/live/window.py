"""Live run of one stretch of 2026: the software redoing a chosen period from real ONS data, on demand.

For a preset window (whole days) it does what the software does every day, with nothing pre-computed:
  1. each of the four mini models is trained on real data up to the day before the window at 20:00 (the clock of
     engine/clock.py), with the Outcome champion recipe active that week, and forecasts the window hour by hour;
     the forecast is scored against what really happened
  2. the weekly Outcome cycle of the surplus model runs for that week: the evaluator report, a real call to Claude
     as the architect (its own ledger and budget, engine/outcome/architect.py), and the tester and judge on the eight
     weeks before, all with data known at that Monday
  3. the market replays the window with these fresh forecasts: day-ahead offers, the simulated companies taking
     them, reinforcements and urgent offers hour by hour, settlement
The output has the shape of the software's hour rows and offers, so the stage 06 player plays it as it plays the
recorded replay.

Switched off on the deployed server (engine/live/server.py, LIVE_RUNS): retraining the four models here peaks at about
10.6 GB and the Railway Hobby plan gives 8 GB. Nothing below was changed for that; it runs as is with LIVE_RUNS=1.

Inputs between models (the generation and load forecasts inside the congestion and surplus frames) come from the
published day-ahead forecasts of the replay, which the same recipes produced; the market uses the fresh forecasts.
"""

import json
import time
from datetime import date, timedelta
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ..config import WORK
from ..export import hour_rows
from ..forecast.run import apply_firm, firm_policy
from ..market.clients import generate_clients
from ..market.pools import Pools, build_pools
from ..market.simulate import simulate
from ..outcome.architect import ClaudeArchitect, HeuristicArchitect, spent_usd
from ..outcome.weekly import JUDGE_WEEKS, OUT, Data, Models, accuracy, catalog, evaluate, judge, known, load_data

ENGINES = ("load", "generation", "congestion", "surplus")
NAME = {"load": "Carga", "generation": "Geração dos 244 parques", "congestion": "Rede (congestionamento)", "surplus": "Sobra total"}


def pct(x: float) -> str:
    return f"{x * 100:.1f}%".replace(".", ",")
FIRST = date(2026, 1, 1)
LEDGER = WORK / "live" / "api_ledger.jsonl"  # the live server's own spending, apart from the replay's
LIVE_OFFER_ID = 1_000_000  # live offers are numbered apart from the replay's, which the page also holds

# Moments with a lot going on (same ids and hours as the stage 06 player).
PRESETS: Dict[str, Tuple[date, int, int]] = {  # first day, first hour shown, hours shown
    "gargalo": (date(2026, 8, 12), 6, 42),
    "pico": (date(2026, 8, 16), 5, 30),
    "travas": (date(2026, 3, 11), 5, 30),
    "venda": (date(2026, 8, 2), 17, 36),
    "opus": (date(2026, 3, 29), 18, 30),
}

Progress = Callable[[str], None]
_DATA: Dict[str, Data] = {}  # each engine's real data, read once per server (the training is redone every run)


def data_of(engine: str) -> Data:
    if engine not in _DATA:
        _DATA[engine] = load_data(engine)
    return _DATA[engine]


def window_days(preset: str) -> Tuple[date, date]:
    """Whole days covering the hours the player shows: [first, end)."""
    first, hour, hours = PRESETS[preset]
    last = first + timedelta(days=(hour + hours - 1) // 24)
    return first, last + timedelta(days=1)


def monday_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


def champion_at(engine: str, week: date) -> Tuple[Dict, int, List[str], List[Dict]]:
    """The Outcome champion of `engine` active in `week`, rebuilt from the recorded weekly cycles (promotions and
    rollbacks up to that Monday), its version, the changes since 2025 and the rows before that week."""
    run = json.loads((OUT / f"{engine}_claude.json").read_text())
    start = run["summary"]["start"]
    config, lineage, version, before = dict(start), [], 1, []
    for row in run["weeks"]:
        if row["week"] > week.isoformat():
            break
        if row["rollback"]:
            config, lineage = dict(start), []
        if row["promoted"]:
            config = {**config, **catalog(engine, config)[row["promoted"]]}
            lineage.append(row["promoted"])
        version = row["version"]
        if row["week"] < week.isoformat():
            before.append(row)
    return config, version, lineage, before


def forecast_models(first: date, end: date, progress: Progress) -> Tuple[Dict[str, pd.DataFrame], Dict[str, Dict]]:
    """Step 1: train each champion at the cutoff of the window and forecast it."""
    week = monday_of(first)
    forecasts, scores = {}, {}
    for engine in ENGINES:
        t0 = time.time()
        config, version, _, _ = champion_at(engine, week)
        progress(f"{NAME[engine]}: treinando o campeão v{version} com dados reais até {first - timedelta(days=1):%d/%m} 20:00")
        data = data_of(engine)
        fc = Models(engine, data).forecast(config, first, end, scored_only=False)
        da, nh = accuracy(fc[data.scored(fc)], data.actual)
        forecasts[engine] = fc
        scores[engine] = {"version": version, "dayAhead": round(da, 4), "nextHour": round(nh, 4), "seconds": round(time.time() - t0, 1)}
        progress(f"{NAME[engine]}: previsão pronta em {time.time() - t0:.0f}s · acerto da véspera {pct(da)}")
    return forecasts, scores


def outcome_cycle(first: date, progress: Progress, claude: Optional[ClaudeArchitect]) -> Dict:
    """Step 2: the surplus model's weekly cycle for the window's week, with a real call to the architect."""
    engine, week = "surplus", monday_of(first)
    config, version, lineage, before = champion_at(engine, week)
    data = data_of(engine)
    models = Models(engine, data)
    progress(f"Outcome: avaliando a sobra nas {JUDGE_WEEKS} semanas antes de {week:%d/%m}")
    champ_test, report = evaluate(engine, data, models, config, version, lineage, week, before)
    memory = [{"week": r["week"], "change": t["change"], "verdict": t["verdict"]} for r in before for t in r["tested"]]
    moves = catalog(engine, config)
    architect = claude or HeuristicArchitect()
    progress(f"Outcome: {'Claude Haiku 5.5' if claude else 'arquiteto heurístico'} lendo o relatório e propondo mudanças")
    ids, rationale = architect.propose(report, moves, memory)
    tested = []
    test_start = week - timedelta(weeks=JUDGE_WEEKS)
    for move in ids:
        progress(f"Outcome: o juiz testa '{move}' nas {JUDGE_WEEKS} semanas anteriores")
        test = known(models.forecast({**config, **moves[move]}, test_start, week), week)
        h = 1 if set(moves[move]) == {"nh_gain"} else 0
        result = judge(test, champ_test, data.actual, test_start, h)
        tested.append({"change": move, "accepted": bool(result["accepted"]), "verdict": result["verdict"], "gain": result["gain"]})
    winners = [t for t in tested if t["accepted"]]
    return {"engine": engine, "week": week.isoformat(), "architect": "Claude Haiku 5.5" if claude else "heurístico",
            "rationale": rationale, "tested": tested, "promoted": max(winners, key=lambda t: t["gain"])["change"] if winners else None,
            "report": {k: report[k] for k in ("lastEightWeeks", "lastFourWeeks", "gapToTarget")}}


def window_pools(pools: Pools, first: date, end: date, fresh: Dict[str, pd.DataFrame]) -> Tuple[Pools, int]:
    """The market's pools for the window, with the fresh day-ahead forecasts in place of the published ones.
    The firm band is re-calibrated on history before the window; the next-hour forecast keeps its correction by
    the last measured hour on top of the fresh day-ahead forecast."""
    idx = np.where((pools.hours >= pd.Timestamp(first)) & (pools.hours < pd.Timestamp(end)))[0]
    i0, i1 = int(idx[0]), int(idx[-1]) + 1
    hours = pools.hours[i0:i1]
    new_fc: Dict[str, np.ndarray] = {}
    grid = fresh["congestion"].set_index(["pool", "ts"])["da"]
    surplus = fresh["surplus"].set_index("ts")["ene"]
    for pool in pools.actual:
        old = pools.forecast[pool][i0:i1]
        if pool == "BR":
            fc = surplus.reindex(hours).to_numpy()
        elif pool.startswith(("R:", "Z:")) and pool in grid.index.get_level_values(0):
            fc = grid.loc[pool].reindex(hours).to_numpy()
        else:
            fc = None  # restrictions never seen before: no day-ahead forecast, as in the replay
        new_fc[pool] = old if fc is None else np.where(np.isnan(fc), old, np.clip(fc, 0, None))
    firm, now = {}, {}
    for name, members in (("national", ["BR"]), ("grid", [p for p in pools.actual if p != "BR"])):
        hist_a = np.concatenate([pools.actual[p][:i0] for p in members])
        hist_f = np.concatenate([pools.forecast[p][:i0] for p in members])
        threshold, k = firm_policy(hist_a, hist_f)
        for p in members:
            firm[p] = apply_firm(new_fc[p], threshold, k)
            now[p] = np.clip(pools.now[p][i0:i1] - pools.forecast[p][i0:i1] + new_fc[p], 0, None)
    members = pools.members[(pools.members["ts"] >= hours[0]) & (pools.members["ts"] <= hours[-1])]
    sliced = Pools(hours=hours, actual={p: a[i0:i1] for p, a in pools.actual.items()}, forecast=new_fc, firm=firm, now=now,
                   members=members, grids={k: v for k, v in pools.grids.items() if k in set(hours.strftime("%Y-%m"))})
    return sliced, i0


def run_window(preset: str, progress: Progress, claude: Optional[ClaudeArchitect], pools: Pools) -> Dict:
    t0 = time.time()
    first, end = window_days(preset)
    progress(f"Janela {first:%d/%m} a {end - timedelta(days=1):%d/%m}: lendo os dados reais do ONS")
    forecasts, scores = forecast_models(first, end, progress)
    outcome = outcome_cycle(first, progress, claude)
    progress("Mercado: publicando ofertas da véspera e rodando as empresas hora a hora")
    sliced, offset = window_pools(pools, first, end, forecasts)
    clients = generate_clients()
    result = simulate(sliced, clients)
    rows: List[Dict] = []
    months = sliced.hours.strftime("%Y-%m")
    for month in sorted(set(months)):
        rows += hour_rows(sliced, result, clients, np.where(months == month)[0], t_offset=offset)
    actual = sum(a.sum() for a in sliced.actual.values())
    rescued = sum(a.sum() for a in result.rescued.values())
    progress(f"Pronto em {time.time() - t0:.0f}s")
    return {
        "preset": preset, "first": first.isoformat(), "end": end.isoformat(), "seconds": round(time.time() - t0),
        "engines": scores, "outcome": outcome,
        "totals": {"actualMwh": round(float(actual), 1), "rescuedMwh": round(float(rescued), 1),
                   "revenueBrl": round(float(result.plant_revenue.sum())), "savingsBrl": round(float(result.client_savings.sum())),
                   "urgentEvents": len(result.urgent_events), "offers": len(result.offers)},
        "hours": {"clients": [c.id for c in clients], "rows": rows},
        "offers": [{**o, "id": LIVE_OFFER_ID + o["id"]} for o in result.offers],
        "apiSpentUsd": round(spent_usd(LEDGER), 4),
    }


def load_pools() -> Pools:
    """The year's pools (measured surplus and the published forecasts), built once per server."""
    return build_pools()
