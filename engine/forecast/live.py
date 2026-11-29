"""Live forecasts: every agent corrects its next hours as soon as a measured hour arrives.

One rule for every forecast (load, generation per pátio, grid congestion per pool, total surplus):

    bias(t)            = mean of (measured - day-ahead) over the last L measured hours before t
    updated(t + k - 1) = max(0, day-ahead(t + k - 1) + gain[k] * bias(t))      k = 1 .. HORIZON

The day-ahead forecast stays the published plan; the updated curve is what the operator sees for the
rest of the day, and it moves every hour. `gain[k]` (how much of the recent error survives k hours
ahead) and L are fitted on 2025 out-of-sample hours only and then frozen for the 2026 replay, so the
accuracy reported for 2026 is measured on hours the rule never saw. A gain of zero means "the recent
error says nothing about that horizon": the updated forecast is then the day-ahead one.

Grid pools and total surplus also have the next-hour model of the operation (`now`, chosen by the
Outcome Engine); it is kept for k = 1 and the rule covers k >= 2.

Usage: .venv/bin/python -m engine.forecast.live   (after engine.forecast.run)
"""

import json
from dataclasses import dataclass
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from ..config import INTRADAY_LAG_HOURS, SIM_END, SIM_START, WORK
from .engines import wape_accuracy
from .pools import EVENT_MWH

HORIZON = 24
WINDOWS = (1, 3, 6)
CALIBRATION_END = pd.Timestamp(SIM_START)  # gains are fitted on hours before the replay
LIVE_FILE = WORK / "live.json"


@dataclass(frozen=True)
class Family:
    name: str
    label: str
    frame: pd.DataFrame  # columns: key, ts, actual, da (and optionally now)


def families() -> List[Family]:
    load = pd.read_parquet(WORK / "forecast_load.parquet").rename(columns={"subsystem": "key", "load_mwh": "actual", "load_fc": "da"})
    gen = pd.read_parquet(WORK / "forecast_oos.parquet")
    gen = gen.assign(actual=gen["potential_mwh"].where(gen["observed"].astype(bool))).rename(columns={"id": "key", "potential_fc": "da"})
    pools = pd.read_parquet(WORK / "forecast_pools.parquet")
    grid = pools[pools["pool"] != "BR"].rename(columns={"pool": "key", "fc": "da"})
    national = pd.read_parquet(WORK / "forecast_national.parquet")
    total = national.assign(key="BR").rename(columns={"cut_total": "actual", "cut_total_fc": "da", "cut_total_now": "now"})
    return [
        Family("load", "Carga", load[["key", "ts", "actual", "da"]].dropna(subset=["da"])),
        Family("generation", "Geração por pátio", gen[["key", "ts", "actual", "da"]].dropna(subset=["da"])),
        Family("congestion", "Congestionamento", grid[["key", "ts", "actual", "da", "now", "event_da", "event_now"]]),
        Family("surplus", "Sobra total", total[["key", "ts", "actual", "da", "now"]].dropna(subset=["da"])),
    ]


def bias(frame: pd.DataFrame, window: int) -> pd.Series:
    """Mean error of the last `window` measured hours before each row (per series); measured data arrives
    INTRADAY_LAG_HOURS after the hour ends."""
    frame = frame.sort_values(["key", "ts"])
    err = (frame["actual"] - frame["da"]).groupby(frame["key"], sort=False)
    return err.transform(lambda e: e.shift(INTRADAY_LAG_HOURS).rolling(window, min_periods=1).mean())


def shifted(frame: pd.DataFrame, values: pd.Series, k: int) -> np.ndarray:
    """values(t - k + 1) aligned on row t: the bias known when the forecast for t was updated k hours ahead."""
    return values.groupby(frame["key"], sort=False).shift(k - 1).to_numpy()


def fit_gains(frame: pd.DataFrame, b: pd.Series) -> np.ndarray:
    """Least-squares share of the recent error that survives each horizon, clipped to [0, 1]."""
    residual = (frame["actual"] - frame["da"]).to_numpy()
    gains = np.zeros(HORIZON)
    for k in range(1, HORIZON + 1):
        x = shifted(frame, b, k)
        ok = ~np.isnan(x) & ~np.isnan(residual)
        denom = float((x[ok] ** 2).sum())
        gains[k - 1] = float(np.clip((x[ok] * residual[ok]).sum() / denom, 0, 1)) if denom else 0.0
    return gains


def updated(frame: pd.DataFrame, b: pd.Series, gains: np.ndarray, k: int) -> np.ndarray:
    x = np.nan_to_num(shifted(frame, b, k))
    return np.clip(frame["da"].to_numpy() + gains[k - 1] * x, 0, None)


def horizon_accuracy(frame: pd.DataFrame, b: pd.Series, gains: np.ndarray) -> Dict[str, List[float]]:
    ok = frame["actual"].notna().to_numpy()
    actual = frame["actual"].to_numpy()[ok]
    day_ahead = wape_accuracy(actual, frame["da"].to_numpy()[ok])
    return {"dayAhead": round(day_ahead, 4),
            "updated": [round(wape_accuracy(actual, updated(frame, b, gains, k)[ok]), 4) for k in range(1, HORIZON + 1)]}


def calibrate(family: Family) -> Dict:
    frame = family.frame.sort_values(["key", "ts"]).reset_index(drop=True)
    calib = frame[frame["ts"] < CALIBRATION_END].reset_index(drop=True)
    best: Optional[Dict] = None
    for window in WINDOWS:
        b = bias(calib, window)
        gains = fit_gains(calib, b)
        acc = horizon_accuracy(calib, b, gains)
        score = float(np.mean(acc["updated"]))
        if best is None or score > best["score"]:
            best = {"window": window, "gains": gains, "score": score, "calibration": acc}
    assert best is not None
    replay = frame[(frame["ts"] >= CALIBRATION_END) & (frame["ts"] <= pd.Timestamp(SIM_END) + pd.Timedelta(hours=23))].reset_index(drop=True)
    return {"label": family.label, "window": best["window"], "gains": [round(g, 4) for g in best["gains"]],
            "calibration": {"period": f"{calib['ts'].min():%Y-%m-%d}..{calib['ts'].max():%Y-%m-%d}", **best["calibration"]},
            "replay": horizon_accuracy(replay, bias(replay, best["window"]), best["gains"])}


def hourly(family: Family, params: Dict) -> pd.DataFrame:
    """Per replay hour, summed over the family's series: measured, day-ahead, updated one hour ahead, and
    the error sums that make any period's accuracy exact (1 - sum of errors / sum of measured)."""
    frame = family.frame.sort_values(["key", "ts"]).reset_index(drop=True)
    gains = np.array(params["gains"])
    next_hour = updated(frame, bias(frame, params["window"]), gains, 1)
    if "now" in frame:  # the operation's next-hour model, where it exists
        next_hour = np.where(frame["now"].notna(), frame["now"].fillna(0).to_numpy(), next_hour)
    frame = frame.assign(upd=next_hour)
    frame = frame[(frame["ts"] >= CALIBRATION_END) & frame["actual"].notna()]
    out = frame.assign(err_da=(frame["actual"] - frame["da"]).abs(), err_now=(frame["actual"] - frame["upd"]).abs())
    cols = {"actual": "sum", "da": "sum", "upd": "sum", "err_da": "sum", "err_now": "sum"}
    if family.name == "congestion":
        locked = out["actual"] >= EVENT_MWH
        for name, col in (("da", "event_da"), ("now", "event_now")):
            said = out[col].astype(bool)
            out = out.assign(**{f"tp_{name}": locked & said, f"fp_{name}": ~locked & said, f"fn_{name}": locked & ~said})
            cols.update({f"tp_{name}": "sum", f"fp_{name}": "sum", f"fn_{name}": "sum"})
    return out.groupby("ts").agg(cols)


def run() -> Dict:
    params = {}
    for family in families():
        params[family.name] = calibrate(family)
        p = params[family.name]
        print(f"live {family.name}: window {p['window']}h, gain k1 {p['gains'][0]:.2f} k6 {p['gains'][5]:.2f} k24 {p['gains'][-1]:.2f} | "
              f"2026 day-ahead {p['replay']['dayAhead']:.3f} -> 1h {p['replay']['updated'][0]:.3f}, 6h {p['replay']['updated'][5]:.3f}", flush=True)
    LIVE_FILE.write_text(json.dumps(params, indent=1))
    return params


if __name__ == "__main__":
    run()
