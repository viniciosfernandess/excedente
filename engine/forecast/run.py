"""Rolling, leak-free forecasts for every hour from March 2025 to October 2026.

Each month M is forecast by models trained only on data before training_cutoff(M) (the day
before M starts). 2025 months give out-of-sample history (to train the combiner, the nowcast and
the firm band); 2026 months are the replay. Every engine uses its champion config.

Order:
  1. load (per subsystem) and generation (per pátio), day-ahead
  2. congestion v2: grid pools (systemic limits R:, mapped bottlenecks Z:), day-ahead
  3. surplus: national ENE day-ahead with the ONS day-ahead programme; total = ENE + grid pools
  4. nowcast: next-hour operational forecast for every pool (BR, R:, Z:, U:)
  5. firm band per pool kind, calibrated on past out-of-sample hours

With `use_outcome`, the weeks of 2026 the weekly Outcome Engine has already forecast (engine/outcome/weekly.py,
FORECASTS) replace the monthly forecasts of the 2025 champions: that is the software at work, each week's champion
publishing the day-ahead forecasts of its week. Engines feed each other (generation and load into congestion,
congestion into surplus), so engine/outcome/replay.py runs them in that order.

Usage: .venv/bin/python -m engine.forecast.run
"""

import json
import time
from datetime import date
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

from ..clock import assert_trained_before, training_cutoff
from ..config import WORK
from ..grid import build_grid_map
from ..outcome.registry import champion_config
from ..panel import add_lags, add_recent, calendar, conjunto_panel, dispatch_features, load_panel, ons_signals
from ..prepare import query_df
from .engines import CONGESTION, GENERATION, LOAD, SURPLUS
from .pools import EVENT_MWH, build_pool_frame, f1, fit_nowcast, nowcast_frame, predict_congestion, predict_nowcast

FIRST_OOS_MONTH = date(2025, 3, 1)
FIRST_SURPLUS_MONTH = date(2025, 6, 1)
FIRST_NOWCAST_MONTH = date(2025, 9, 1)
FIRST_REPLAY_MONTH = date(2026, 1, 1)
LAST_MONTH = date(2026, 10, 1)
NATIONAL_SCALE = 10_000.0
# Share of the firm energy that must actually exist (energy-weighted, not share of hours): an
# hour-level 90% guarantee is not achievable day-ahead, and a shortfall is covered by the price guarantee.
FIRM_RELIABILITY = 0.90


def months(start: date, end: date) -> List[date]:
    out, current = [], start
    while current <= end:
        out.append(current)
        current = date(current.year + (current.month == 12), current.month % 12 + 1, 1)
    return out


def month_mask(frame: pd.DataFrame, month: date) -> pd.Series:
    start = pd.Timestamp(month)
    return (frame["ts"] >= start) & (frame["ts"] < start + pd.offsets.MonthBegin(1))


def with_region_weather(panel: pd.DataFrame) -> pd.DataFrame:
    region = panel.groupby(["region", "ts"])[["wind_ms", "radiation"]].mean().rename(
        columns={"wind_ms": "region_wind_fc", "radiation": "region_radiation_fc"}
    )
    return panel.merge(region.reset_index(), on=["region", "ts"], how="left")


def programme() -> pd.DataFrame:
    return query_df("SELECT * FROM prog_hour")


# ---------------------------------------------------------------- 1. load and generation
def rolling_base(panel: pd.DataFrame, loads: pd.DataFrame, configs: Dict[str, Dict], log: List[dict]) -> None:
    panel["potential_fc"] = np.nan
    loads["load_fc"] = np.nan
    for month in months(FIRST_OOS_MONTH, LAST_MONTH):
        cutoff = pd.Timestamp(training_cutoff(month))
        t0 = time.time()
        train_l = loads[loads["ts"] < cutoff]
        assert_trained_before(train_l, cutoff)
        mask = month_mask(loads, month)
        loads.loc[mask, "load_fc"] = LOAD.predict(LOAD.fit(train_l, configs["load"]), loads[mask], configs["load"])
        train_p = panel[panel["ts"] < cutoff]
        assert_trained_before(train_p, cutoff)
        mask = month_mask(panel, month)
        model = GENERATION.fit(train_p, configs["generation"])
        panel.loc[mask, "potential_fc"] = GENERATION.predict(model, panel[mask], configs["generation"])
        log.append({"month": month.isoformat(), "step": "load+generation", "seconds": round(time.time() - t0, 1)})
        print(f"load+generation {month:%Y-%m} ({time.time() - t0:.0f}s)", flush=True)


# ---------------------------------------------------------------- 2. congestion per pool
def unmapped_pools(panel: pd.DataFrame, zone_of: Dict[str, str], month: date) -> pd.DataFrame:
    """Local grid curtailment of pátios outside every known bottleneck: unknown the day before."""
    m = panel[month_mask(panel, month) & ~panel["id"].isin(list(zone_of))]
    m = m[m.groupby("id")["cut_grid_loc"].transform("sum") > 0]
    return pd.DataFrame({"pool": "U:" + m["id"], "ts": m["ts"], "actual": m["cut_grid_loc"], "fc": 0.0, "proba": 0.0,
                         "event_da": False, "cap": m["capacity_mw"], "region": m["region"]})


def rolling_congestion(panel: pd.DataFrame, loads: pd.DataFrame, prog: pd.DataFrame, config: Dict, log: List[dict]) -> pd.DataFrame:
    parts = []
    for month in months(FIRST_OOS_MONTH, LAST_MONTH):
        t0 = time.time()
        cutoff = pd.Timestamp(training_cutoff(month))
        grid = build_grid_map(cutoff.to_pydatetime())
        frame = build_pool_frame(panel, grid, prog, loads, cutoff)
        train = frame[frame["ts"] < cutoff].dropna(subset=["ev_d2"])
        assert_trained_before(train, cutoff)
        models = CONGESTION.fit(train, config)
        target = frame[month_mask(frame, month)].copy()
        target["fc"], target["proba"], target["event_da"] = predict_congestion(models, target, config)
        parts.append(target[["pool", "ts", "actual", "fc", "proba", "event_da", "cap", "region"]])
        known = set(frame["pool"].unique())
        new = unmapped_pools(panel, grid.zone_of, month)
        parts.append(new[~new["pool"].isin(known)])  # restrictions never seen before: unknown the day before
        log.append({"month": month.isoformat(), "step": "congestion", "threshold": models["threshold"],
                    "zones": len(grid.zones), "seconds": round(time.time() - t0, 1)})
        print(f"congestion {month:%Y-%m}: {len(grid.zones)} zones, threshold {models['threshold']:.2f} ({time.time() - t0:.0f}s)", flush=True)
    return pd.concat(parts, ignore_index=True)


# ---------------------------------------------------------------- 3. national surplus
def national_frame(panel: pd.DataFrame, loads: pd.DataFrame, prog: pd.DataFrame, pools: pd.DataFrame) -> pd.DataFrame:
    p = panel[panel["ts"] >= pd.Timestamp(FIRST_OOS_MONTH)]
    agg = p.groupby("ts").agg(cut_ene=("cut_ene", "sum"), cut_grid=("cut_grid", "sum"), cut_total=("cut_mwh", "sum"),
                              potential_fc_total=("potential_fc", "sum"))
    agg["wind_fc_total"] = p[p["is_wind"] == 1].groupby("ts")["potential_fc"].sum()
    agg["solar_fc_total"] = p[p["is_wind"] == 0].groupby("ts")["potential_fc"].sum()
    region_pot = p.pivot_table(index="ts", columns="region", values="potential_fc", aggfunc="sum").add_prefix("pot_fc_")
    agg = agg.join(region_pot)
    lf = loads.pivot(index="ts", columns="subsystem", values="load_fc")
    agg["load_fc_total"] = lf.sum(axis=1)
    agg["load_fc_NE"] = lf["NE"]
    agg["net_fc"] = agg["potential_fc_total"] - 0.25 * agg["load_fc_total"]
    wide = prog.pivot(index="ts", columns="subsystem", values=["prog_wind", "prog_solar", "prog_hydro", "prog_thermal"])
    wide.columns = [f"{a}_{b}" for a, b in wide.columns]
    wide["prog_ren"] = wide.filter(like="prog_wind").sum(axis=1) + wide.filter(like="prog_solar").sum(axis=1)
    wide["prog_hydro_tot"] = wide.filter(like="prog_hydro").sum(axis=1)
    wide["prog_thermal_tot"] = wide.filter(like="prog_thermal").sum(axis=1)
    wide["prog_total"] = wide["prog_ren"] + wide["prog_hydro_tot"] + wide["prog_thermal_tot"]
    agg = agg.join(wide)
    agg["gap_ren"] = agg["potential_fc_total"] - agg["prog_ren"]
    agg["prog_minus_load"] = agg["prog_total"] - agg["load_fc_total"]
    agg["prog_ren_share"] = agg["prog_ren"] / agg["prog_total"]
    for region in ("NE", "SE"):
        agg[f"gap_{region}"] = agg[f"pot_fc_{region}"] - (agg[f"prog_wind_{region}"] + agg[f"prog_solar_{region}"])
    grid_pools = pools[~pools["pool"].str.startswith("U:")]
    agg["cut_grid_fc"] = grid_pools.groupby("ts")["fc"].sum()
    agg = agg.reset_index().merge(dispatch_features()[1], on="ts", how="left").merge(ons_signals(), on="ts", how="left")
    ene = panel.groupby("ts")[["cut_ene", "cut_grid"]].sum().reset_index().assign(key="BR")
    ene = add_lags(ene, ["key"], "cut_ene", "ene")
    ene = add_recent(ene, ["key"], "cut_ene", "ene")
    ene = add_recent(ene, ["key"], "cut_grid", "grid")[["ts", "ene_d2", "ene_mean7", "ene_d1", "ene_last", "grid_d1", "grid_last"]]
    return calendar(agg.merge(ene, on="ts", how="left"))


def rolling_surplus(national: pd.DataFrame, config: Dict, log: List[dict]) -> None:
    national["cut_ene_fc"] = np.nan
    for month in months(FIRST_SURPLUS_MONTH, LAST_MONTH):
        cutoff = pd.Timestamp(training_cutoff(month))
        train = national[national["ts"] < cutoff].dropna(subset=["cut_ene", "potential_fc_total"])
        assert_trained_before(train, cutoff)
        mask = month_mask(national, month)
        national.loc[mask, "cut_ene_fc"] = SURPLUS.predict(SURPLUS.fit(train, config), national[mask], config)
        log.append({"month": month.isoformat(), "step": "surplus"})


# ---------------------------------------------------------------- 4. nowcast and 5. firm band
def firm_policy(actual: np.ndarray, forecast: np.ndarray) -> Tuple[float, float]:
    """Firm band = k * forecast, only in hours where the forecast is at least `threshold`.

    Chooses (threshold, k) that maximise the firm energy while at least FIRM_RELIABILITY of it
    actually existed in the history. Low forecasts are noisy, so they are offered only as extra.
    """
    best = (float("inf"), 0.0, 0.0)  # threshold, k, firm energy
    positive = forecast[forecast > 0]
    if positive.size == 0:
        return best[0], best[1]
    for threshold in np.unique(np.quantile(positive, np.linspace(0, 0.95, 20))):
        mask = forecast >= threshold
        for k in np.arange(0.05, 1.001, 0.05):
            firm = k * forecast[mask]
            total = firm.sum()
            if total > best[2] and np.minimum(actual[mask], firm).sum() / total >= FIRM_RELIABILITY:
                best = (float(threshold), float(k), float(total))
    return best[0], best[1]


def apply_firm(forecast, threshold: float, k: float):
    return np.where(np.asarray(forecast) >= threshold, np.asarray(forecast) * k, 0.0)


def all_pools(pools: pd.DataFrame, national: pd.DataFrame) -> pd.DataFrame:
    br = national[national["cut_ene_fc"].notna()][["ts", "cut_ene", "cut_ene_fc"]].rename(columns={"cut_ene": "actual", "cut_ene_fc": "fc"})
    br = br.assign(pool="BR", proba=np.nan, event_da=False, cap=NATIONAL_SCALE, region="BR")
    return pd.concat([pools, br[pools.columns]], ignore_index=True)


def rolling_nowcast_and_firm(frame: pd.DataFrame, config: Dict, log: List[dict]) -> pd.DataFrame:
    frame = frame.copy()
    frame["kind_code"] = frame["pool"].str[0].map({"B": 0, "R": 1, "Z": 2, "U": 3})
    nc = nowcast_frame(frame, frame["cap"].replace(0, np.nan).fillna(1.0))
    nc["now"] = np.nan
    nc["event_now"] = False
    nc["firm"] = 0.0
    is_br = nc["pool"] == "BR"
    for month in months(FIRST_NOWCAST_MONTH, LAST_MONTH):
        cutoff = pd.Timestamp(training_cutoff(month))
        mask = month_mask(nc, month)
        history = nc[(nc["ts"] < cutoff) & nc["fc"].notna()]
        assert_trained_before(history, cutoff)
        firm_log = {}
        for name, selector in (("national", is_br), ("grid", ~is_br)):
            hist = history[selector.loc[history.index]]
            model = fit_nowcast(hist, config)
            rows = mask & selector
            nc.loc[rows, "now"] = predict_nowcast(model, nc[rows])
            if name == "grid":
                # Lock decision for the next hour. Two candidates, chosen on 60 days the probe model did not
                # see: the nowcast above a tuned threshold, or "it locked in the last measured hour".
                split = cutoff - pd.Timedelta(days=60)
                probe = fit_nowcast(hist[hist["ts"] < split], config)
                tune = hist[hist["ts"] >= split]
                tuned = predict_nowcast(probe, tune)
                locked = tune["actual"].to_numpy() >= EVENT_MWH
                model_f1, threshold = max(((f1(locked, tuned >= th), th) for th in np.arange(1.0, EVENT_MWH * 1.5, 0.5)))
                previous = (tune["act_prev"] * tune["scale"]).fillna(0).to_numpy()
                persistence_f1 = f1(locked, previous >= EVENT_MWH)
                if persistence_f1 >= model_f1:
                    prev_rows = (nc.loc[rows, "act_prev"] * nc.loc[rows, "scale"]).fillna(0)
                    nc.loc[rows, "event_now"] = prev_rows >= EVENT_MWH
                    firm_log["lockMethod"] = {"method": "persistence", "tuneF1": persistence_f1, "modelF1": model_f1}
                else:
                    nc.loc[rows, "event_now"] = nc.loc[rows, "now"] >= threshold
                    firm_log["lockMethod"] = {"method": "nowcast", "threshold": float(threshold), "tuneF1": model_f1,
                                              "persistenceF1": persistence_f1}
            threshold, k = firm_policy(hist["actual"].to_numpy(), hist["fc"].to_numpy())
            nc.loc[rows, "firm"] = apply_firm(nc.loc[rows, "fc"], threshold, k)
            firm_log[name] = {"threshold": threshold, "k": k}
        log.append({"month": month.isoformat(), "step": "nowcast+firm", "firm": firm_log})
    return nc


# ---------------------------------------------------------------- scores and run
def monthly_scores(panel, loads, pools_fc: pd.DataFrame, national: pd.DataFrame) -> Dict[str, List[dict]]:
    out: Dict[str, List[dict]] = {"load": [], "generation": [], "congestion": [], "surplus": []}
    grid = pools_fc[pools_fc["pool"] != "BR"]
    for month in months(FIRST_OOS_MONTH, LAST_MONTH):
        key = month.isoformat()
        out["load"].append({"month": key, **LOAD.score(loads[month_mask(loads, month)])})
        out["generation"].append({"month": key, **GENERATION.score(panel[month_mask(panel, month)])})
        g = grid[month_mask(grid, month)]
        if month >= FIRST_NOWCAST_MONTH and g["now"].notna().all():
            out["congestion"].append({"month": key, **CONGESTION.score(g)})
            out["surplus"].append({"month": key, **SURPLUS.score(national[month_mask(national, month)])})
    return out


def outcome_forecast(frame: pd.DataFrame, engine: str, columns: Dict[str, str]) -> pd.DataFrame:
    """Replaces the forecast columns of `frame` by the weekly Outcome champion's forecasts where they exist."""
    from ..outcome.weekly import FORECASTS, SAVED

    path = FORECASTS / f"{engine}.parquet"
    if not path.exists():
        return frame
    key = SAVED[engine][0]
    weekly = pd.read_parquet(path).rename(columns={src: f"{dst}__outcome" for src, dst in columns.items()})
    weekly = weekly.rename(columns={"key": "_key"}) if key == "key" else weekly
    on = ["ts"] if key == "key" else [key, "ts"]
    merged = frame.merge(weekly[on + [f"{dst}__outcome" for dst in columns.values()]], on=on, how="left")
    for dst in columns.values():
        merged[dst] = merged[f"{dst}__outcome"].where(merged[f"{dst}__outcome"].notna(), merged[dst])
    print(f"outcome forecasts used for {engine}: {int(merged[f'{list(columns.values())[0]}__outcome'].notna().sum()):,} rows", flush=True)
    return merged.drop(columns=[f"{dst}__outcome" for dst in columns.values()])


def run(use_outcome: bool = False) -> None:
    configs = {name: champion_config(name) for name in ("load", "generation", "congestion", "surplus")}
    t0 = time.time()
    panel = with_region_weather(conjunto_panel())
    loads = load_panel()
    prog = programme()
    print(f"panels ready ({time.time() - t0:.0f}s): {len(panel):,} pátio-hours", flush=True)
    log: List[dict] = []
    rolling_base(panel, loads, configs, log)
    if use_outcome:
        loads = outcome_forecast(loads, "load", {"da": "load_fc"})
        panel = outcome_forecast(panel, "generation", {"da": "potential_fc"})
    pools = rolling_congestion(panel, loads, prog, configs["congestion"], log)
    if use_outcome:
        pools = outcome_forecast(pools, "congestion", {"da": "fc", "proba": "proba", "event_da": "event_da"})
        pools["event_da"] = pools["event_da"].astype(bool)
    national = national_frame(panel, loads, prog, pools)
    rolling_surplus(national, configs["surplus"], log)
    if use_outcome:
        national = outcome_forecast(national, "surplus", {"ene": "cut_ene_fc"})
    pools_fc = rolling_nowcast_and_firm(all_pools(pools, national), configs["congestion"], log)

    totals = pools_fc.groupby("ts").agg(cut_total_now=("now", "sum"), firm_total_fc=("firm", "sum"))
    national = national.merge(totals.reset_index(), on="ts", how="left")
    national["cut_total_fc"] = national["cut_ene_fc"] + national["cut_grid_fc"]

    WORK.mkdir(parents=True, exist_ok=True)
    keep = ["id", "ts", "region", "source", "capacity_mw", "observed", "gen_mwh", "potential_mwh", "cut_mwh", "cut_ene",
            "cut_grid_sis", "cut_grid_loc", "cut_grid", "grid_dsc", "lim_mw", "minutes_restricted", "potential_fc", "wind_ms", "radiation"]
    panel.loc[panel["ts"] >= pd.Timestamp(FIRST_REPLAY_MONTH), keep].to_parquet(WORK / "forecast_conjunto.parquet", index=False)
    pools_fc[["pool", "ts", "actual", "fc", "firm", "now", "event_now", "proba", "event_da", "cap"]].to_parquet(WORK / "forecast_pools.parquet", index=False)
    national.to_parquet(WORK / "forecast_national.parquet", index=False)
    loads[["subsystem", "ts", "load_mwh", "load_fc", "temperature"]].to_parquet(WORK / "forecast_load.parquet", index=False)
    oos = panel[panel["ts"] >= pd.Timestamp(FIRST_OOS_MONTH)]
    oos[["id", "ts", "observed", "potential_mwh", "potential_fc"]].to_parquet(WORK / "forecast_oos.parquet", index=False)
    scores = monthly_scores(panel, loads, pools_fc, national)
    (WORK / "forecast_scores.json").write_text(json.dumps({"configs": configs, "scores": scores, "log": log}, indent=2, default=str))
    for name in ("congestion", "surplus"):
        rows = [s for s in scores[name] if s["month"] >= FIRST_REPLAY_MONTH.isoformat()]
        print(name, {k: round(float(np.mean([r[k] for r in rows])), 3) for k in rows[0] if k != "month"})
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    import sys

    run(use_outcome="--outcome" in sys.argv)
