"""Hourly surplus pools of the 2026 replay: measured surplus, day-ahead forecast, firm band and
the operational (next-hour) forecast, all produced by engine/forecast/run.py.

  BR        national ENE curtailment
  R:<sub>   CNF/REL curtailment of origin SIS in a subsystem
  Z:<zone>  CNF/REL curtailment of origin LOC behind a mapped bottleneck
  U:<pátio> local grid curtailment of a pátio not yet mapped to a bottleneck (new restriction)

Zones are rebuilt at the start of every month from history before the training cutoff only.
`members` attributes each pool's curtailment to its pátios, so rescued energy can be credited back.
"""

from dataclasses import dataclass
from typing import Dict, List

import numpy as np
import pandas as pd

from ..clock import training_cutoff
from ..config import WORK
from ..forecast.run import FIRST_REPLAY_MONTH, LAST_MONTH, months
from ..grid import GridMap, build_grid_map


@dataclass
class Pools:
    hours: pd.DatetimeIndex
    actual: Dict[str, np.ndarray]
    forecast: Dict[str, np.ndarray]
    firm: Dict[str, np.ndarray]
    now: Dict[str, np.ndarray]  # operational next-hour forecast
    members: pd.DataFrame  # conjunto, pool, ts, actual
    grids: Dict[str, GridMap]  # month (YYYY-MM) -> grid map used that month

    def kind(self, pool: str) -> str:
        return {"BR": "national", "R": "regional", "Z": "zone", "U": "zone"}[pool.split(":")[0]]


def build_pools() -> Pools:
    conj = pd.read_parquet(WORK / "forecast_conjunto.parquet")
    fc = pd.read_parquet(WORK / "forecast_pools.parquet")
    fc = fc[fc["ts"] >= pd.Timestamp(FIRST_REPLAY_MONTH)]
    hours = pd.DatetimeIndex(sorted(conj["ts"].unique()))
    grids: Dict[str, GridMap] = {}
    parts: List[pd.DataFrame] = []
    for month in months(FIRST_REPLAY_MONTH, LAST_MONTH):
        grid = build_grid_map(training_cutoff(month))
        grids[f"{month:%Y-%m}"] = grid
        m = conj[(conj["ts"] >= pd.Timestamp(month)) & (conj["ts"] < pd.Timestamp(month) + pd.offsets.MonthBegin(1))]
        zone_pool = ["Z:" + grid.zone_of[i] if i in grid.zone_of else "U:" + i for i in m["id"]]
        parts += [
            pd.DataFrame({"id": m["id"], "ts": m["ts"], "pool": zone_pool, "actual": m["cut_grid_loc"]}),
            pd.DataFrame({"id": m["id"], "ts": m["ts"], "pool": "R:" + m["region"], "actual": m["cut_grid_sis"]}),
            pd.DataFrame({"id": m["id"], "ts": m["ts"], "pool": "BR", "actual": m["cut_ene"]}),
        ]
    long = pd.concat(parts, ignore_index=True)
    actual_by_pool = long.groupby(["pool", "ts"])["actual"].sum()
    fc_by_pool = fc.set_index(["pool", "ts"])[["fc", "firm", "now"]]
    actual, forecast, firm, now = {}, {}, {}, {}
    for pool in sorted(set(actual_by_pool.index.get_level_values(0)) | set(fc_by_pool.index.get_level_values(0))):
        a = actual_by_pool.get(pool, pd.Series(dtype=float)).reindex(hours, fill_value=0.0)
        f = fc_by_pool.loc[pool].reindex(hours) if pool in fc_by_pool.index.get_level_values(0) else pd.DataFrame(index=hours)
        if a.sum() <= 0 and f.get("fc", pd.Series(0.0, index=hours)).fillna(0).sum() <= 0:
            continue
        actual[pool] = a.to_numpy()
        forecast[pool] = f.get("fc", pd.Series(0.0, index=hours)).fillna(0.0).to_numpy()
        firm[pool] = np.minimum(f.get("firm", pd.Series(0.0, index=hours)).fillna(0.0).to_numpy(), forecast[pool])
        # Hours without an operational forecast (pool not tracked that hour) fall back to the day-ahead one.
        now[pool] = f.get("now", pd.Series(np.nan, index=hours)).fillna(pd.Series(forecast[pool], index=hours)).to_numpy()
    members = long[long["actual"] > 0][["id", "pool", "ts", "actual"]]
    return Pools(hours=hours, actual=actual, forecast=forecast, firm=firm, now=now, members=members, grids=grids)
