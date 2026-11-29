"""Weekly Outcome Engine over the 2026 replay: one loop around each champion, chasing its targets.

Every Monday of 2026 (simulated clock, before the week's first day-ahead forecast) and for each engine:

  1. Guard      if the champion promoted by the loop trailed the 2025 recipe on the last GUARD_WEEKS weeks it
                actually forecast (measured, out of sample), it is rolled back and its changes are banned
  2. Evaluator  scores the champion on the past weeks (day-ahead and next hour) and writes a short report:
                trend against the targets and where the errors are (hour band, region, source)
  3. Architect  picks up to three changes from the catalog (engine/outcome/architect.py); changes refused in
                the last BAN_WEEKS weeks and changes undone by the guard are not offered
  4. Tester     retrains the champion and each challenger once, with the knowledge cutoff of JUDGE_WEEKS weeks
                ago, and scores both horizons on those weeks up to the decision time (hours the models never saw)
  5. Judge      promotes the best challenger only if, on the horizon the change touches, it beats the champion by
                at least MIN_GAIN_SHARE of the champion's error, in at least MIN_WEEKS_WON of the weeks, with a mean
                weekly gain at least MIN_T standard errors above zero (beyond the week-to-week noise), not worse
                on the last RECENT_WEEKS weeks nor on the other horizon
  6. Forecast   the champion (new or not) is retrained with everything before the week and forecasts it

The decision is taken at the week's first day-ahead issue (Sunday 20:00): every score stops there.

Next to it runs the *static* champion: the same weekly retraining with the 2025 recipe frozen. The gap between
the two curves, on weeks no decision had seen, is what the Outcome Engine adds. Nothing here touches the
2025 champion registry: the replay keeps its own state in engine/outcome/state/weekly/.

Next hour: the live update of engine/forecast/live.py (measured error of the last hours carried one hour ahead,
window and gain fitted on 2025; the architect may change the gain).

Usage: .venv/bin/python -m engine.outcome.weekly [--claude] [--weeks N] [--sabotage] engine ...
"""

import argparse
import json
import time
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Callable, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from ..clock import assert_trained_before, training_cutoff
from ..forecast.engines import ENGINES, wape_accuracy
from ..forecast.live import LIVE_FILE
from ..config import SEED, WORK
from ..forecast.pools import EVENT_MWH, build_pool_frame, f1, predict_congestion
from ..forecast.run import programme, with_region_weather
from ..grid import build_grid_map
from ..panel import conjunto_panel, load_panel
from .architect import ESCALATE_AFTER, ClaudeArchitect, HeuristicArchitect, spent_usd
from .registry import REGISTRY, champion_config
from .search import moves

FIRST_WEEK = date(2026, 1, 5)
LAST_WEEK = date(2026, 10, 26)
JUDGE_WEEKS = 8  # evidence for a change: weekly accuracy swings a lot, four weeks were too few
RECENT_WEEKS = 4  # recent window: not worse there, and the window adaptive settings are fitted on
MIN_GAIN_SHARE = 0.03
MIN_WEEKS_WON = 6  # of the JUDGE_WEEKS: a change must win most weeks, not a lucky stretch
MIN_T = 2.0  # mean weekly gain over its standard error
GUARD_WEEKS = 4  # weeks a promoted champion must have forecast before the guard can judge it
BAN_WEEKS = 8  # a refused change is not offered again for this many weeks
BIAS_LIMITS = (0.85, 1.15)  # weekly level correction of the day-ahead forecast
NH_GAINS = [0.6, 0.7, 0.8, 0.9, 1.0]  # next-hour gain of the live update (no retraining needed)
MAX_OPUS_CALLS = 2  # per engine and run
REFERENCE = {"load": "ons_load_fc", "generation": "ons_fc", "surplus": "ons_cut_tot"}  # the ONS's own forecast for D
TARGETS = {name: engine.targets for name, engine in ENGINES.items()}  # (day-ahead, next hour)
TRAIN_DAYS = [None, 365, 180]  # training window the architect may change (None = all history)
ADAPTIVE = ("nh_gain", "blend_ons", "bias_fix", "recent_threshold", "ensemble")  # applied to the forecast, not model settings
ENSEMBLE_WINDOWS = (None, 365, 180)  # ensemble=True: mean of the recipe trained on all history, one year and six months
ENSEMBLE_ENGINES = ("load", "surplus")  # cheap enough to fit three times a week
GEN_TRAIN_ROWS = 200_000
CONGESTION_TRAIN_ROWS = 600_000
OUT = REGISTRY.parent / "weekly"
FORECASTS = OUT / "forecasts"  # the week-by-week forecasts of the Outcome champions (2026 replay, engine/forecast/run.py)
# What each engine's weekly forecast replaces in the replay: key column, forecast columns.
SAVED = {"load": ("subsystem", ["da"]), "generation": ("id", ["da"]), "congestion": ("pool", ["da", "proba", "event_da"]),
         "surplus": ("key", ["da", "ene"])}


@dataclass
class Data:
    """One engine's hourly series: what is forecast, by which key, and how it is scored."""
    frame: Callable[[pd.Timestamp], pd.DataFrame]  # the series as known at a knowledge cutoff
    key: str
    actual: str
    scored: Callable[[pd.DataFrame], pd.Series]  # rows that count in the score
    slices: Dict[str, Callable[[pd.DataFrame], pd.Series]]
    train_rows: Callable[[pd.DataFrame], pd.Series] = lambda d: d.index == d.index  # usable training rows


def _hour_band(f: pd.DataFrame) -> pd.Series:
    return (f["ts"].dt.hour // 6).map({0: "00-05h", 1: "06-11h", 2: "12-17h", 3: "18-23h"})


def _pool_frames() -> Callable[[pd.Timestamp], pd.DataFrame]:
    """Congestion pools rebuilt at each month's cutoff (grid map and unmapped pátios known then); a fit with
    knowledge cutoff X uses the latest monthly frame built at or before X, so nothing after X leaks in."""
    loads, panel = load_panel(), with_region_weather(conjunto_panel())
    oos = pd.read_parquet(WORK / "forecast_oos.parquet")[["id", "ts", "potential_fc"]]
    loads_fc = loads.merge(pd.read_parquet(WORK / "forecast_load.parquet")[["subsystem", "ts", "load_fc"]], on=["subsystem", "ts"], how="left")
    data = panel.drop(columns=["potential_fc"], errors="ignore").merge(oos, on=["id", "ts"], how="left")
    built: Dict[pd.Timestamp, pd.DataFrame] = {}

    def frame(cutoff: pd.Timestamp) -> pd.DataFrame:
        first = (cutoff + pd.Timedelta(days=1)).date().replace(day=1)  # month of the first forecast day
        month = pd.Timestamp(training_cutoff(first))
        if month > cutoff:  # that month's cutoff is later: use the previous month's
            month = pd.Timestamp(training_cutoff((first - timedelta(days=1)).replace(day=1)))
        if month not in built:
            built[month] = build_pool_frame(data, build_grid_map(month.to_pydatetime()), programme(), loads_fc, month)
        return built[month]
    return frame


def load_data(engine: str) -> Data:
    if engine == "load":
        f = load_panel()
        return Data(lambda c: f, "subsystem", "load_mwh", lambda d: d["load_mwh"].notna(),
                    {"hour": _hour_band, "subsystem": lambda d: d["subsystem"]})
    if engine == "generation":
        f = with_region_weather(conjunto_panel())
        return Data(lambda c: f, "id", "potential_mwh", lambda d: d["observed"] & (d["capacity_mw"] > 0),
                    {"hour": _hour_band, "region": lambda d: d["region"], "source": lambda d: d["source"]})
    if engine == "surplus":
        f = pd.read_parquet(WORK / "forecast_national.parquet").assign(key="BR")
        return Data(lambda c: f, "key", "cut_total", lambda d: d["cut_total"].notna() & d["cut_grid_fc"].notna(),
                    {"hour": _hour_band, "month": lambda d: d["ts"].dt.month},
                    lambda d: d["cut_ene"].notna() & d["potential_fc_total"].notna())
    return Data(_pool_frames(), "pool", "actual", lambda d: d["actual"].notna(),
                {"hour": _hour_band, "kind": lambda d: d["pool"].str[0].map({"R": "sistêmico", "Z": "gargalo", "U": "pátio fora de gargalo"})},
                lambda d: d["ev_d2"].notna())


def catalog(engine: str, config: Dict) -> Dict[str, Dict]:
    out = dict(moves(engine, config))
    if not config.get("ensemble"):  # the ensemble already uses every window
        out.update({f"train_days={d}": {"train_days": d} for d in TRAIN_DAYS if d != config.get("train_days")})
    if engine in ENSEMBLE_ENGINES:
        out.update({f"ensemble={e}": {"ensemble": e} for e in [None, True] if e != config.get("ensemble")})
    if engine == "congestion":  # the lock threshold re-tuned on the last four weeks (drift of the lock pattern)
        out.update({f"recent_threshold={t}": {"recent_threshold": t} for t in [None, True] if t != config.get("recent_threshold")})
    else:  # the congestion next hour is the measured lock of the last hour (no gain)
        out.update({f"nh_gain={g}": {"nh_gain": g} for g in NH_GAINS if g != config.get("nh_gain")})
        out.update({f"blend_ons={b}": {"blend_ons": b} for b in [None, True] if b != config.get("blend_ons")})
        out.update({f"bias_fix={b}": {"bias_fix": b} for b in [None, True] if b != config.get("bias_fix")})
    return out


class Models:
    """Fits a config with a knowledge cutoff and forecasts any later period; keeps recent fits."""

    def __init__(self, engine: str, data: Data):
        self.engine, self.data, self.cache, self.weights, self.biases = ENGINES[engine], data, {}, {}, {}
        live = json.loads(LIVE_FILE.read_text())[engine]
        self.window, self.gain = live["window"], live["gains"][0]

    def _fit(self, config: Dict, cutoff: pd.Timestamp):
        config = {k: v for k, v in config.items() if k not in ADAPTIVE}  # not model settings
        key = (json.dumps(config, sort_keys=True), cutoff)
        if key not in self.cache:
            f = self.data.frame(cutoff)
            train = f[(f["ts"] < cutoff) & self.data.train_rows(f)]
            if config.get("train_days"):
                train = train[train["ts"] >= cutoff - pd.Timedelta(days=config["train_days"])]
            assert_trained_before(train, cutoff)
            fit_config = {k: v for k, v in config.items() if k != "train_days"}
            if self.engine.name == "generation":
                fit_config["train_rows"] = GEN_TRAIN_ROWS
            if self.engine.name == "congestion" and len(train) > CONGESTION_TRAIN_ROWS:  # same sample for every config
                train = train.sample(CONGESTION_TRAIN_ROWS, random_state=SEED).sort_values("ts")
            self.cache[key] = (self.engine.fit(train.dropna(subset=[self.data.actual]), fit_config), fit_config, f)
            if len(self.cache) > 24:
                self.cache.pop(next(iter(self.cache)))
        return self.cache[key]

    def forecast(self, config: Dict, start: date, end: date, scored_only: bool = True) -> pd.DataFrame:
        """Day-ahead and next-hour forecasts for [start, end), with models trained before `start`."""
        model, fit_config, f = self._fit(config, pd.Timestamp(training_cutoff(start)))
        out = f[(f["ts"] >= pd.Timestamp(start)) & (f["ts"] < pd.Timestamp(end))].copy().sort_values([self.data.key, "ts"])
        if self.engine.name == "congestion":
            out["da"], out["proba"], out["event_da"] = predict_congestion(model, out, fit_config)
            if config.get("recent_threshold"):
                past = self.recent({k: v for k, v in config.items() if k != "recent_threshold"}, start)
                locked, proba = past["actual"].to_numpy() >= EVENT_MWH, past["proba"].to_numpy()
                threshold = max((f1(locked, proba >= t), t) for t in np.arange(0.1, 0.8, 0.02))[1]
                out["event_da"] = out["proba"] >= threshold
            out["event_nh"] = out.groupby("pool")["actual"].shift(1).fillna(0) >= EVENT_MWH  # lock seen in the last hour
            out["nh"] = out.groupby("pool")["actual"].shift(1).fillna(0)
            return out[self.data.scored(out)] if scored_only else out
        windows = ENSEMBLE_WINDOWS if config.get("ensemble") else [config.get("train_days")]
        out["da"] = np.mean([self._predict({**config, "train_days": d}, start, out) for d in windows], axis=0)
        if config.get("blend_ons"):
            ref = out[REFERENCE[self.engine.name]]
            w = self.blend_weight(config, start)
            out["da"] = np.where(ref.notna(), (1 - w) * out["da"] + w * ref.fillna(0), out["da"])
        if config.get("bias_fix"):
            out["da"] = out["da"] * self.bias_factor(config, start)
        prev_error = (out[self.data.actual] - out["da"]).groupby(out[self.data.key]).shift(1)
        out["nh"] = np.clip(out["da"] + config.get("nh_gain", self.gain) * prev_error.fillna(0), 0, None)  # live update, window of 1 hour
        if self.engine.name == "surplus":
            out["ene"] = np.clip(out["da"] - out["cut_grid_fc"], 0, None)  # the national part the replay offers
        return out[self.data.scored(out)] if scored_only else out


    def _predict(self, config: Dict, start: date, rows: pd.DataFrame) -> np.ndarray:
        model, fit_config, _ = self._fit(config, pd.Timestamp(training_cutoff(start)))
        da = np.asarray(self.engine.predict(model, rows, fit_config), dtype=float)
        if self.engine.name == "surplus":  # the engine forecasts the national part; the total adds the grid forecast
            da = da + rows["cut_grid_fc"].to_numpy()
        return da

    def recent(self, config: Dict, start: date) -> pd.DataFrame:
        """The config's forecast of the RECENT_WEEKS weeks before `start`, from a model trained before them,
        up to the moment the forecast for `start` is issued (out of sample, nothing unknown at that moment)."""
        past = self.forecast(config, start - timedelta(weeks=RECENT_WEEKS), start)
        return known(past, start)

    def bias_factor(self, config: Dict, start: date) -> float:
        """Level correction: measured over forecast energy on the recent weeks (out of sample), bounded."""
        key = (json.dumps(config, sort_keys=True), start)
        if key not in self.biases:
            past = self.recent({k: v for k, v in config.items() if k != "bias_fix"}, start)
            total = float(past["da"].sum())
            self.biases[key] = float(np.clip(past[self.data.actual].sum() / total, *BIAS_LIMITS)) if total > 0 else 1.0
        return self.biases[key]

    def blend_weight(self, config: Dict, start: date) -> float:
        """Weight of the ONS forecast that would have scored best on the recent weeks before `start`, with our
        forecast from a model trained before those weeks (out of sample)."""
        key = (json.dumps(config, sort_keys=True), start)
        if key not in self.weights:
            past = self.recent({k: v for k, v in config.items() if k != "blend_ons"}, start)
            past = past[past[REFERENCE[self.engine.name]].notna()]
            a, ours, ref = (past[c].to_numpy() for c in (self.data.actual, "da", REFERENCE[self.engine.name]))
            self.weights[key] = max((wape_accuracy(a, (1 - w) * ours + w * ref), w) for w in np.arange(0, 1.01, 0.1))[1] if len(a) else 0.0
        return self.weights[key]


def known(frame: pd.DataFrame, week: date) -> pd.DataFrame:
    """Rows measured before the decision for `week` (its first day-ahead issue, Sunday 20:00)."""
    return frame[frame["ts"] < pd.Timestamp(training_cutoff(week))]


def accuracy(frame: pd.DataFrame, actual: str) -> Tuple[float, float]:
    a = frame[actual].to_numpy()
    if "event_da" in frame:  # congestion: F1 of "the pool locks this hour"
        locked = a >= EVENT_MWH
        return f1(locked, frame["event_da"].to_numpy().astype(bool)), f1(locked, frame["event_nh"].to_numpy().astype(bool))
    return wape_accuracy(a, frame["da"].to_numpy()), wape_accuracy(a, frame["nh"].to_numpy())


def weekly(frame: pd.DataFrame, actual: str, start: date, weeks: int) -> List[Tuple[float, float]]:
    return [accuracy(frame[(frame["ts"] >= pd.Timestamp(start + timedelta(weeks=i))) & (frame["ts"] < pd.Timestamp(start + timedelta(weeks=i + 1)))], actual)
            for i in range(weeks)]


def judge(test: pd.DataFrame, champ: pd.DataFrame, actual: str, start: date, h: int) -> Dict:
    """Paired weekly comparison of a challenger with the champion on the JUDGE_WEEKS weeks (horizon h)."""
    n8, c8 = accuracy(test, actual), accuracy(champ, actual)
    gains = np.array([n[h] - c[h] for n, c in zip(weekly(test, actual, start, JUDGE_WEEKS), weekly(champ, actual, start, JUDGE_WEEKS))])
    spread = gains.std(ddof=1) / np.sqrt(len(gains))
    t = gains.mean() / spread if spread > 0 else (np.inf if gains.mean() > 0 else 0.0)
    gain, won, recent = n8[h] - c8[h], int((gains > 0).sum()), float(gains[-RECENT_WEEKS:].mean())
    other = n8[1 - h] - c8[1 - h]
    if gain < MIN_GAIN_SHARE * (1 - c8[h]) or won < MIN_WEEKS_WON:
        verdict = "não melhorou o suficiente"
    elif t < MIN_T:
        verdict = "ganho dentro do ruído semanal"
    elif recent < 0:
        verdict = "piorou nas últimas semanas"
    elif other < -0.0005:
        verdict = "piorou o outro horizonte"
    else:
        verdict = "aprovado"
    return {"weeksWon": won, "gain": round(float(gain), 4), "t": round(float(min(t, 99.0)), 2), "gainRecent": round(recent, 4),
            "gainOtherHorizon": round(float(other), 4), "accepted": verdict == "aprovado", "verdict": verdict}


def guard(rows: List[Dict], version: int) -> bool:
    """True when the current champion trailed the 2025 recipe on the last GUARD_WEEKS weeks it forecast. The
    week just finished is left out: its last hours are measured only after the decision."""
    live = [r for r in rows[:-1] if r["version"] == version][-GUARD_WEEKS:]
    if len(live) < GUARD_WEEKS:
        return False
    deltas = np.array([[r["outcome"][h] - r["static"][h] for h in ("dayAhead", "nextHour")] for r in live])
    return bool(deltas[:, 0].mean() < 0 and (deltas[:, 0] < 0).sum() >= GUARD_WEEKS - 1) or bool(deltas[:, 1].mean() < -0.002)


def worst_slices(frame: pd.DataFrame, data: Data) -> Dict[str, List[Dict]]:
    if "event_da" in frame:  # congestion: wrong lock calls (missed or false)
        err = (frame["event_da"].astype(bool) != (frame[data.actual] >= EVENT_MWH)).astype(float)
        frame = frame.assign(**{data.actual: (frame[data.actual] >= EVENT_MWH).astype(float)})
    else:
        err = (frame[data.actual] - frame["da"]).abs()
    out = {}
    for name, fn in data.slices.items():
        g = pd.DataFrame({"s": fn(frame), "err": err, "act": frame[data.actual]}).groupby("s").sum()
        g = g.assign(accuracy=1 - g["err"] / g["act"], errorShare=g["err"] / g["err"].sum()).sort_values("errorShare", ascending=False)
        out[name] = [{"slice": str(i), "accuracy": round(r.accuracy, 4), "errorShare": round(r.errorShare, 3)} for i, r in g.head(4).iterrows()]
    return out


def evaluate(engine: str, data: Data, models: Models, champion: Dict, version: int, lineage: List[str], week: date,
             rows: List[Dict]) -> Tuple[pd.DataFrame, Dict]:
    """The evaluator: the champion's forecasts of the JUDGE_WEEKS weeks before `week` (up to the decision time) and
    the report the architect reads. Also used by the live server (engine/live)."""
    target_da, target_nh = TARGETS[engine]
    test_start = week - timedelta(weeks=JUDGE_WEEKS)
    recent_start = pd.Timestamp(week - timedelta(weeks=RECENT_WEEKS))
    last_start = pd.Timestamp(week - timedelta(weeks=1))
    champ_test = known(models.forecast(champion, test_start, week), week)
    c8 = accuracy(champ_test, data.actual)
    c4 = accuracy(champ_test[champ_test["ts"] >= recent_start], data.actual)
    c1 = accuracy(champ_test[champ_test["ts"] >= last_start], data.actual)
    history = [{"week": r["week"], "dayAhead": r["outcome"]["dayAhead"], "nextHour": r["outcome"]["nextHour"],
                "static2025": r["static"]["dayAhead"]} for r in rows[-8:]]
    report = {"engine": engine, "week": week.isoformat(), "targets": {"dayAhead": target_da, "nextHour": target_nh},
              "champion": {"version": version, "config": champion, "changesSince2025": lineage},
              "lastEightWeeks": {"dayAhead": round(c8[0], 4), "nextHour": round(c8[1], 4)},
              "lastFourWeeks": {"dayAhead": round(c4[0], 4), "nextHour": round(c4[1], 4)},
              "lastWeek": {"dayAhead": round(c1[0], 4), "nextHour": round(c1[1], 4)},
              "gapToTarget": {"dayAhead": round(target_da - c4[0], 4), "nextHour": round(target_nh - c4[1], 4)},
              "recentWeeks": history, "errorsLastFourWeeks": worst_slices(champ_test[champ_test["ts"] >= recent_start], data)}
    return champ_test, report


def run(engine: str, use_claude: bool, weeks: Optional[int] = None, sabotage: bool = False) -> Dict:
    t0 = time.time()
    data = load_data(engine)
    models = Models(engine, data)
    start = champion_config(engine)
    if sabotage:  # validation: a crippled champion the loop has to repair
        start = {**start, "features": start["features"][:4], "max_iter": 40, "learning_rate": 0.05}
    heuristic = HeuristicArchitect()
    claude = ClaudeArchitect(heuristic) if use_claude else None
    champion, static, version = dict(start), dict(start), 1
    memory: List[Dict] = []
    rows: List[Dict] = []
    saved: List[pd.DataFrame] = []  # the champion's forecast of each week, as published
    lineage: List[str] = []  # changes promoted since the 2025 recipe (undone together by the guard)
    banned: set = set()  # changes the guard undid: never offered again in this run
    streak = opus_calls = 0
    week_starts = [FIRST_WEEK + timedelta(weeks=i) for i in range((LAST_WEEK - FIRST_WEEK).days // 7 + 1)][:weeks]
    for week in week_starts:
        t_week = time.time()
        # 1. guard: a promoted champion that trails the 2025 recipe where it actually forecast goes back
        rollback = champion != static and guard(rows, version)
        undone = list(lineage) if rollback else []
        if rollback:
            banned.update(lineage)
            memory.append({"week": week.isoformat(), "change": " + ".join(lineage), "verdict": "desfeito: perdeu para o campeão de 2025 nas semanas que previu"})
            champion, version, lineage, streak = dict(static), version + 1, [], 0
        # 2. evaluator: the champion on the weeks before now, up to the decision time
        test_start = week - timedelta(weeks=JUDGE_WEEKS)
        champ_test, report = evaluate(engine, data, models, champion, version, lineage, week, rows)
        # 3. architect: refused recently or undone by the guard are not offered
        recently_refused = {m["change"] for m in memory if m["verdict"] != "aprovado" and date.fromisoformat(m["week"]) > week - timedelta(weeks=BAN_WEEKS)}
        moves_now = {k: v for k, v in catalog(engine, champion).items() if k not in banned and k not in recently_refused}
        tier = "opus" if streak >= ESCALATE_AFTER and opus_calls < MAX_OPUS_CALLS else "haiku"
        if claude:
            ids, rationale = claude.propose(report, moves_now, memory, tier)
            opus_calls += tier == "opus"
            who = f"Claude {'Opus 5.5' if tier == 'opus' else 'Haiku 5.5'}"
        else:
            ids, rationale = heuristic.propose(report, moves_now, memory)
            who = "heurístico"
        # 4. tester and 5. judge
        tested = []
        for move in ids:
            challenger = {**champion, **moves_now[move]}
            test = known(models.forecast(challenger, test_start, week), week)
            # The change is judged on the horizon it touches (a next-hour setting leaves the day-ahead as it is).
            h = 1 if set(moves_now[move]) == {"nh_gain"} else 0
            result = judge(test, champ_test, data.actual, test_start, h)
            tested.append({"change": move, "horizon": "nextHour" if h else "dayAhead", **result, "config": challenger})
            memory.append({"week": week.isoformat(), "change": move, "gain8w": result["gain"], "t": result["t"], "verdict": result["verdict"]})
        winners = [t for t in tested if t["accepted"]]
        promoted = max(winners, key=lambda t: t["gain"]) if winners else None
        if promoted:
            champion, version, streak = promoted["config"], version + 1, 0
            lineage.append(promoted["change"])
        else:
            streak += 1
        if tier == "opus":
            streak = 0
        # 5. forecast the week with the champion and with the static recipe
        week_fc = models.forecast(champion, week, week + timedelta(weeks=1), scored_only=False)
        key, columns = SAVED[engine]
        saved.append(week_fc[[key, "ts"] + columns])
        outcome = accuracy(week_fc[data.scored(week_fc)], data.actual)
        frozen = outcome if static == champion else accuracy(models.forecast(static, week, week + timedelta(weeks=1)), data.actual)
        rows.append({"week": week.isoformat(), "version": version, "architect": who, "rationale": rationale,
                     "tested": [{k: v for k, v in t.items() if k != "config"} for t in tested],
                     "promoted": promoted["change"] if promoted else None, "rollback": rollback, "undone": undone,
                     "outcome": {"dayAhead": round(outcome[0], 4), "nextHour": round(outcome[1], 4)},
                     "static": {"dayAhead": round(frozen[0], 4), "nextHour": round(frozen[1], 4)},
                     "seconds": round(time.time() - t_week, 1)})
        _save(engine, use_claude, sabotage, start, champion, version, rows)  # progress survives an interrupted run
        if not sabotage:
            FORECASTS.mkdir(parents=True, exist_ok=True)
            pd.concat(saved, ignore_index=True).to_parquet(FORECASTS / f"{engine}.parquet", index=False)
        print(f"[{engine}] {week} v{version} {who:<16} {'rollback ' if rollback else ''}{'+' + promoted['change'] if promoted else '-':<34} "
              f"outcome {outcome[0]:.4f}/{outcome[1]:.4f} static {frozen[0]:.4f}/{frozen[1]:.4f} ({time.time() - t_week:.0f}s)", flush=True)
    return _save(engine, use_claude, sabotage, start, champion, version, rows, time.time() - t0)


def _save(engine: str, use_claude: bool, sabotage: bool, start: Dict, champion: Dict, version: int, rows: List[Dict],
          seconds: float = 0.0) -> Dict:
    target_da, target_nh = TARGETS[engine]
    mean = lambda who, k: round(float(np.mean([r[who][k] for r in rows])), 4)
    summary = {"engine": engine, "architect": "claude" if use_claude else "heuristic", "sabotage": sabotage,
               "targets": {"dayAhead": target_da, "nextHour": target_nh}, "start": start, "final": champion, "versions": version, "rollbacks": sum(r["rollback"] for r in rows),
               "weeks": len(rows), "outcome": {"dayAhead": mean("outcome", "dayAhead"), "nextHour": mean("outcome", "nextHour")},
               "static": {"dayAhead": mean("static", "dayAhead"), "nextHour": mean("static", "nextHour")},
               "apiSpentTotalUsd": round(spent_usd(), 4), "seconds": round(seconds)}
    OUT.mkdir(parents=True, exist_ok=True)
    name = f"{engine}{'_sabotage' if sabotage else ''}{'_claude' if use_claude else ''}"
    (OUT / f"{name}.json").write_text(json.dumps({"summary": summary, "weeks": rows}, indent=1, default=str))
    if seconds:
        print(json.dumps(summary, default=str), flush=True)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("engines", nargs="+")
    parser.add_argument("--claude", action="store_true")
    parser.add_argument("--sabotage", action="store_true")
    parser.add_argument("--weeks", type=int)
    args = parser.parse_args()
    for name in args.engines:
        run(name, args.claude, args.weeks, args.sabotage)
