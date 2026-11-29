"""Backtest of a forecast engine recipe: trained before a window starts, scored on that window.

Used by the 2025 champion search (engine/outcome/search.py).
"""

from typing import Dict, Optional

import numpy as np
import pandas as pd

from ..clock import assert_trained_before, training_cutoff
from ..config import WORK
from ..forecast.engines import Engine
from ..forecast.pools import build_pool_frame, fit_nowcast, nowcast_frame, predict_congestion, predict_nowcast
from ..forecast.run import programme, with_region_weather
from ..grid import build_grid_map
from ..panel import conjunto_panel, load_panel

BACKTEST_TRAIN_ROWS = 250_000


class Backtest:
    """Trains a config before a window starts and scores its forecasts on that window."""

    def __init__(self) -> None:
        self.panel: Optional[pd.DataFrame] = None
        self.loads: Optional[pd.DataFrame] = None
        self.pool_frames: Dict[pd.Timestamp, pd.DataFrame] = {}  # congestion inputs per cutoff (config-independent)

    def _data(self):
        if self.panel is None:
            self.panel = with_region_weather(conjunto_panel())
            self.loads = load_panel()
        return self.panel, self.loads

    def score(self, engine: Engine, config: Dict, window) -> Dict[str, float]:
        # Champion and challenger train on the same smaller sample, so the comparison is fair and fast.
        config = {**config, "train_rows": BACKTEST_TRAIN_ROWS} if engine.name == "generation" else dict(config)
        return {k: float(v) for k, v in self._score(engine, config, window).items()}

    def _score(self, engine: Engine, config: Dict, window) -> Dict[str, float]:
        panel, loads = self._data()
        start, end = (pd.Timestamp(d) for d in window)
        cutoff = pd.Timestamp(training_cutoff(window[0]))
        if engine.name == "load":
            train, test = loads[loads["ts"] < cutoff], loads[(loads["ts"] >= start) & (loads["ts"] < end)].copy()
            assert_trained_before(train, cutoff)
            test["load_fc"] = engine.predict(engine.fit(train, config), test, config)
            return engine.score(test)
        if engine.name == "generation":
            train, test = panel[panel["ts"] < cutoff], panel[(panel["ts"] >= start) & (panel["ts"] < end)].copy()
            assert_trained_before(train, cutoff)
            test["potential_fc"] = engine.predict(engine.fit(train, config), test, config)
            return engine.score(test)
        stored = pd.read_parquet(WORK / "forecast_pools.parquet")
        national = pd.read_parquet(WORK / "forecast_national.parquet")
        if engine.name == "congestion":
            if cutoff not in self.pool_frames:
                # Inputs as the replay had them: out-of-sample generation and load forecasts of the champions.
                oos = pd.read_parquet(WORK / "forecast_oos.parquet")[["id", "ts", "potential_fc"]]
                loads_fc = loads.merge(pd.read_parquet(WORK / "forecast_load.parquet")[["subsystem", "ts", "load_fc"]], on=["subsystem", "ts"], how="left")
                data = panel.drop(columns=["potential_fc"], errors="ignore").merge(oos, on=["id", "ts"], how="left")
                grid = build_grid_map(cutoff.to_pydatetime())
                self.pool_frames[cutoff] = build_pool_frame(data, grid, programme(), loads_fc, cutoff)
            frame = self.pool_frames[cutoff]
            train = frame[frame["ts"] < cutoff].dropna(subset=["ev_d2"])
            assert_trained_before(train, cutoff)
            test = frame[(frame["ts"] >= start) & (frame["ts"] < end)].copy()
            test["fc"], test["proba"], test["event_da"] = predict_congestion(engine.fit(train, config), test, config)
            # Operational score with the nowcast trained on the stored history before the cutoff.
            hist = stored[(stored["ts"] < cutoff) & (stored["pool"] != "BR")]
            cols = ["pool", "ts", "actual", "fc", "cap"]
            both = pd.concat([hist[cols], test[cols]], ignore_index=True).assign(kind_code=lambda d: d["pool"].str[0].map({"R": 1, "Z": 2, "U": 3}))
            nc = nowcast_frame(both, both["cap"].replace(0, np.nan).fillna(1.0))
            model = fit_nowcast(nc[nc["ts"] < cutoff], config)
            window = nc[nc["ts"] >= start].copy()
            window["now"] = predict_nowcast(model, window)
            # Same lock rule the replay selected (persistence when it wins on the past window).
            window["event_now"] = (window["act_prev"] * window["scale"]).fillna(0) >= 10.0
            return engine.score(window.merge(test[["pool", "ts", "event_da"]], on=["pool", "ts"]))
        # surplus: challenger ENE model on the stored national frame (out-of-sample inputs)
        tr = national[(national["ts"] < cutoff)].dropna(subset=["cut_ene", "potential_fc_total"])
        te = national[(national["ts"] >= start) & (national["ts"] < end)].copy()
        assert_trained_before(tr, cutoff)
        te["cut_ene_fc"] = engine.predict(engine.fit(tr, config), te, config)
        te["cut_total_fc"] = te["cut_ene_fc"] + te["cut_grid_fc"]
        return engine.score(te)
