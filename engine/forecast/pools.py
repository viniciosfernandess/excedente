"""Pool-level forecasting: congestion v2 (per bottleneck) and the intraday nowcast.

A *pool* is where surplus energy is trapped (see engine/market/pools.py):
  BR        national ENE curtailment
  R:<sub>   systemic grid curtailment (CNF/REL, origin SIS) in a subsystem
  Z:<zone>  local grid curtailment behind a mapped bottleneck (CNF/REL, origin LOC)
  U:<pátio> local grid curtailment of a pátio not mapped to any bottleneck yet

Congestion v2 forecasts the grid pools (R and Z) day-ahead with two models: a classifier for
"this bottleneck will lock this hour" (>= EVENT_MWH, the minimum for an offer) and a regressor
for how much energy will be trapped. The decision threshold of the classifier is tuned on the
60 days before the training cutoff with a model that never saw them. U pools are, by definition,
unknown the day before: their day-ahead forecast is zero and only the nowcast handles them.

The nowcast is the operational forecast for the next hour, made during the day with the last
measured hour (the software runs inside the ONS and sees the dispatch orders in real time).
"""

from typing import Dict, Tuple

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier, HistGradientBoostingRegressor

from ..config import SEED
from ..grid import GridMap
from ..panel import add_lags, add_recent, calendar, dispatch_features

EVENT_MWH = 10.0
THRESHOLD_TUNE_DAYS = 60
POOL_FEATURES = ["hour", "dow", "month", "holiday", "wind", "wind_cube", "rad", "cloud", "cf7", "cap", "pot_fc", "pot_ratio",
                 "ev_d1", "ev_last", "rate_d1", "rate_last", "ev_d2", "ev_mean7", "rate_d2", "rate_mean7", "evd_d2", "evd_mean7", "evd_mean28", "load7_NE", "load7_SE",
                 "load_fc_region", "prog_ren_region", "gap_region", "kind_code", "pool_code"]
# ONS dispatch signals of the pool's subsystem (CMO of the daily programme, inflexible thermal, measured net export).
POOL_DISPATCH_FEATURES = ["cmo_region", "inflex_region", "netx_last", "netx_d1", "netx_d2", "netx_mean7"]
# Recent bias of the ONS programme in the pool's subsystem (measured wind + solar minus programmed).
POOL_PLAN_FEATURES = ["devren_d1", "devren_last", "devren_mean7"]
# Cut the ONS already programmed for the pool's pátios on D (its forecast minus its programme, published on D-1).
POOL_ONS_FEATURES = ["ons_cut", "ons_cut_ratio"]
# Locks travel in groups (pátios of one area are cut together): how locked the pool's subsystem was recently,
# and the pool's own lock rate at this hour over four weeks.
POOL_CROSS_FEATURES = ["reg_ev_last", "reg_ev_mean7", "reg_evd_d2", "evh_mean28"]
NOWCAST_FEATURES = ["hour", "da", "da_prev", "act_prev", "act_prev2", "act_day", "err_prev", "kind_code"]


def build_pool_frame(panel: pd.DataFrame, grid: GridMap, prog: pd.DataFrame, loads: pd.DataFrame,
                     cutoff: pd.Timestamp) -> pd.DataFrame:
    """Grid pools hour by hour with day-ahead features, as known at the cutoff: systemic limits (R),
    mapped bottlenecks (Z) and pátios with local curtailment history outside any bottleneck (U)."""
    zone = panel["id"].map(grid.zone_of).astype(object)
    cols = {"wind_ms": "mean", "wind_cube": "mean", "radiation": "mean", "cloud": "mean", "cf_mean7": "mean",
            "capacity_mw": "sum", "potential_fc": "sum", "ons_cut": "sum"}
    mapped = zone.notna()
    loc = panel[mapped].assign(pool="Z:" + zone[mapped].astype(str), actual=panel["cut_grid_loc"], kind_code=1)
    sis = panel.assign(pool="R:" + panel["region"], actual=panel["cut_grid_sis"], kind_code=0)
    history = panel[(panel["ts"] < cutoff) & ~mapped]
    with_history = history.loc[history["cut_grid_loc"] > 0, "id"].unique()
    unmapped = panel[panel["id"].isin(with_history)]
    unmapped = unmapped.assign(pool="U:" + unmapped["id"], actual=unmapped["cut_grid_loc"], kind_code=2)
    frames = []
    for part in (loc, sis, unmapped):
        if part.empty:
            continue
        agg = part.groupby(["pool", "ts"]).agg(actual=("actual", "sum"), region=("region", "first"),
                                               kind_code=("kind_code", "first"), **{k: (k, v) for k, v in cols.items()})
        frames.append(agg.reset_index())
    pools = pd.concat(frames, ignore_index=True).rename(
        columns={"wind_ms": "wind", "radiation": "rad", "cf_mean7": "cf7", "capacity_mw": "cap", "potential_fc": "pot_fc"})
    pools["pot_ratio"] = pools["pot_fc"] / pools["cap"].replace(0, np.nan)
    pools["ons_cut_ratio"] = pools["ons_cut"] / pools["cap"].replace(0, np.nan)
    pools["ev"] = (pools["actual"] >= EVENT_MWH).astype(float)
    pools["rate"] = pools["actual"] / pools["cap"].replace(0, np.nan)
    pools = add_lags(pools, ["pool"], "ev", "ev")
    pools = add_lags(pools, ["pool"], "rate", "rate")
    pools = add_recent(pools, ["pool"], "ev", "ev")
    pools = add_recent(pools, ["pool"], "rate", "rate")
    pools["day"] = pools["ts"].dt.normalize()
    day = pools.groupby(["pool", "day"])["ev"].mean().rename("evd").reset_index().sort_values(["pool", "day"])
    by_pool = day.groupby("pool")["evd"]
    day["evd_d2"] = by_pool.shift(2)
    day["evd_mean7"] = pd.concat([by_pool.shift(k) for k in range(2, 9)], axis=1).mean(axis=1)
    day["evd_mean28"] = pd.concat([by_pool.shift(k) for k in range(2, 30)], axis=1).mean(axis=1)
    pools = pools.merge(day.drop(columns="evd"), on=["pool", "day"], how="left")
    pools = pools.sort_values(["pool", "ts"])
    by_hour = pools.groupby(["pool", pools["ts"].dt.hour])["ev"]
    pools["evh_mean28"] = by_hour.transform(lambda s: s.shift(2).rolling(28, min_periods=7).mean())
    by_region = pools.groupby(["region", "ts"])
    for column in ("ev_last", "ev_mean7", "evd_d2"):
        pools[f"reg_{column}"] = by_region[column].transform("mean")
    load7 = loads.pivot(index="ts", columns="subsystem", values="load_mean7").add_prefix("load7_").reset_index()
    pools = pools.merge(load7[["ts", "load7_NE", "load7_SE"]], on="ts", how="left")
    load_fc = loads[["subsystem", "ts", "load_fc"]].rename(columns={"subsystem": "region", "load_fc": "load_fc_region"})
    pools = pools.merge(load_fc, on=["region", "ts"], how="left")
    pools = pools.merge(dispatch_features()[0], on=["region", "ts"], how="left")
    region_pot = panel.groupby(["region", "ts"])["potential_fc"].sum().rename("pot_fc_region").reset_index()
    prog_ren = prog.assign(prog_ren_region=prog["prog_wind"] + prog["prog_solar"]).rename(columns={"subsystem": "region"})
    pools = pools.merge(region_pot, on=["region", "ts"], how="left").merge(prog_ren[["region", "ts", "prog_ren_region"]],
                                                                       on=["region", "ts"], how="left")
    pools["gap_region"] = pools["pot_fc_region"] - pools["prog_ren_region"]
    pools["pool_code"] = pools["pool"].astype("category").cat.codes
    return calendar(pools)


def _classifier(config: Dict) -> HistGradientBoostingClassifier:
    return HistGradientBoostingClassifier(
        learning_rate=config.get("learning_rate", 0.06), max_iter=config.get("max_iter", 400),
        max_leaf_nodes=config.get("max_leaf_nodes", 31), min_samples_leaf=config.get("min_samples_leaf", 60),
        l2_regularization=config.get("l2", 0.0), categorical_features=[config["features"].index("pool_code")], random_state=SEED)


def _regressor(config: Dict) -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        learning_rate=config.get("learning_rate", 0.06), max_iter=config.get("max_iter", 400),
        max_leaf_nodes=config.get("max_leaf_nodes", 31), min_samples_leaf=config.get("min_samples_leaf", 60),
        l2_regularization=config.get("l2", 0.0), categorical_features=[config["features"].index("pool_code")], random_state=SEED)


def f1(actual: np.ndarray, predicted: np.ndarray) -> float:
    tp = float((actual & predicted).sum())
    denom = float(actual.sum() + predicted.sum())
    return 2 * tp / denom if denom else 0.0


def recency_weight(ts: pd.Series, config: Dict):
    """Sample weights halving every `half_life` days before the newest row (the grid changes over time)."""
    half_life = config.get("half_life")
    if not half_life:
        return None
    return 0.5 ** ((ts.max() - ts).dt.days.to_numpy() / half_life)


def fit_congestion(train: pd.DataFrame, config: Dict) -> Dict:
    """Classifier + regressor; the event threshold is tuned on the last days with a model that did not see them."""
    features = config["features"]
    split = train["ts"].max() - pd.Timedelta(days=THRESHOLD_TUNE_DAYS)
    early, tune = train[train["ts"] <= split], train[train["ts"] > split]
    threshold = 0.5  # too little history to tune (first months of the series)
    if early["ts"].nunique() >= 24 * 30 and tune["ev"].any():
        probe = _classifier(config).fit(early[features], early["ev"].astype(int), sample_weight=recency_weight(early["ts"], config))
        proba = probe.predict_proba(tune[features])[:, 1]
        actual = tune["ev"].to_numpy() > 0
        threshold = max(((f1(actual, proba >= th), th) for th in np.arange(0.1, 0.8, 0.02)))[1]
    weight = recency_weight(train["ts"], config)
    classifier = _classifier(config).fit(train[features], train["ev"].astype(int), sample_weight=weight)
    regressor = _regressor(config).fit(train[features], train["actual"], sample_weight=weight)
    return {"classifier": classifier, "regressor": regressor, "threshold": float(threshold)}


def predict_congestion(models: Dict, frame: pd.DataFrame, config: Dict) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Energy forecast (MWh), probability of locking and the lock decision, per pool-hour."""
    x = frame[config["features"]]
    proba = models["classifier"].predict_proba(x)[:, 1]
    event = proba >= models["threshold"]
    amount = np.clip(models["regressor"].predict(x), 0, None)
    # When the classifier says it will not lock, keep at most a small residual (it can still be wrong).
    return np.where(event, np.maximum(amount, EVENT_MWH), np.minimum(amount, EVENT_MWH * 0.5)), proba, event


# ---------------------------------------------------------------- nowcast (next hour, during the day)
def nowcast_frame(frame: pd.DataFrame, scale: pd.Series) -> pd.DataFrame:
    """Features known at the start of hour t: day-ahead forecast and the measured hours before t."""
    f = frame.sort_values(["pool", "ts"]).copy()
    g = f.groupby("pool", sort=False)
    s = scale.reindex(f.index).to_numpy()
    f["da"] = f["fc"] / s
    f["da_prev"] = g["fc"].shift(1) / s
    f["act_prev"] = g["actual"].shift(1) / s
    f["act_prev2"] = g["actual"].shift(2) / s
    f["act_day"] = g["actual"].shift(24) / s
    f["err_prev"] = f["act_prev"] - f["da_prev"]
    f["target"] = f["actual"] / s
    f["scale"] = s
    f["hour"] = f["ts"].dt.hour
    return f


def fit_nowcast(train: pd.DataFrame, config: Dict) -> HistGradientBoostingRegressor:
    data = train.dropna(subset=["act_prev", "da"])
    model = HistGradientBoostingRegressor(learning_rate=config.get("learning_rate", 0.08), max_iter=config.get("max_iter", 300),
                                          max_leaf_nodes=config.get("max_leaf_nodes", 31), min_samples_leaf=40, random_state=SEED)
    return model.fit(data[NOWCAST_FEATURES], data["target"])


def predict_nowcast(model, frame: pd.DataFrame) -> np.ndarray:
    pred = np.clip(model.predict(frame[NOWCAST_FEATURES]), 0, None) * frame["scale"].to_numpy()
    # Without the previous measured hour (first hour of the series), fall back to the day-ahead forecast.
    return np.where(frame["act_prev"].isna(), frame["fc"].to_numpy(), pred)
