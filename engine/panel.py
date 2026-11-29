"""Feature panels shared by the forecast engines.

Lag features only look back MIN_LAG_HOURS or more (same hour two to eight days earlier), so a
day-ahead forecast for day D never sees data from D-1 onwards. Weather features are the
archived day-ahead forecasts, never the measured weather.
"""

from functools import lru_cache
from typing import List, Tuple

import numpy as np
import pandas as pd

from .clock import MIN_LAG_HOURS
from .config import DAY_AHEAD_ISSUE_HOUR
from .fetch import GRID_DEG, LOAD_CITIES
from .prepare import connect

DAYS_BACK = (2, 3, 4, 5, 6, 7, 8)  # same hour, this many days earlier (all >= MIN_LAG_HOURS)
assert min(DAYS_BACK) * 24 >= MIN_LAG_HOURS

# National holidays in the replayed and training years (fixed and movable dates).
HOLIDAYS = pd.to_datetime(
    [
        "2025-01-01", "2025-03-03", "2025-03-04", "2025-04-18", "2025-04-21", "2025-05-01", "2025-06-19",
        "2025-09-07", "2025-10-12", "2025-11-02", "2025-11-15", "2025-11-20", "2025-12-25",
        "2026-01-01", "2026-02-16", "2026-02-17", "2026-04-03", "2026-04-21", "2026-05-01", "2026-06-04",
        "2026-09-07", "2026-10-12", "2026-11-02", "2026-11-15", "2026-11-20", "2026-12-25",
    ]
)


def _cell(lat: float, lon: float) -> str:
    return f"cell_{round(round(lat / GRID_DEG) * GRID_DEG, 2)}_{round(round(lon / GRID_DEG) * GRID_DEG, 2)}"


def calendar(frame: pd.DataFrame) -> pd.DataFrame:
    ts = frame["ts"]
    frame["hour"] = ts.dt.hour
    frame["dow"] = ts.dt.dayofweek
    frame["month"] = ts.dt.month
    frame["doy_sin"] = np.sin(2 * np.pi * ts.dt.dayofyear / 365.25)
    frame["doy_cos"] = np.cos(2 * np.pi * ts.dt.dayofyear / 365.25)
    frame["holiday"] = ts.dt.normalize().isin(HOLIDAYS).astype(int)
    frame["weekend"] = (frame["dow"] >= 5).astype(int)
    return frame


def add_lags(frame: pd.DataFrame, keys: List[str], column: str, prefix: str) -> pd.DataFrame:
    """Same-hour lags of `column`, per series identified by `keys`, on a complete hourly grid."""
    frame = frame.sort_values(keys + ["ts"])
    grouped = frame.groupby(keys, sort=False)[column]
    lags = [grouped.shift(d * 24) for d in DAYS_BACK]
    frame[f"{prefix}_d2"] = lags[0]
    frame[f"{prefix}_mean7"] = pd.concat(lags, axis=1).mean(axis=1)
    return frame


def add_recent(frame: pd.DataFrame, keys: List[str], column: str, prefix: str) -> pd.DataFrame:
    """What is already measured on D-1 when the day-ahead forecast is issued (D-1 DAY_AHEAD_ISSUE_HOUR:00):
    `_d1` same hour on D-1 (only for hours before the issue hour), `_last` the last measured hour of D-1."""
    frame = frame.sort_values(keys + ["ts"])
    grouped = frame.groupby(keys, sort=False)[column]
    hour = frame["ts"].dt.hour.to_numpy()
    frame[f"{prefix}_d1"] = grouped.shift(24).where(hour < DAY_AHEAD_ISSUE_HOUR)
    last = frame[frame["ts"].dt.hour == DAY_AHEAD_ISSUE_HOUR - 1][keys + ["ts", column]].copy()
    last["day"] = last["ts"].dt.normalize() + pd.Timedelta(days=1)
    last = last.drop(columns="ts").rename(columns={column: f"{prefix}_last"})
    frame["day_key"] = frame["ts"].dt.normalize()
    frame = frame.merge(last.rename(columns={"day": "day_key"}), on=keys + ["day_key"], how="left").drop(columns="day_key")
    return frame


def full_grid(frame: pd.DataFrame, key: str, start: str, end: str) -> pd.DataFrame:
    hours = pd.date_range(start, end, freq="h", inclusive="left")
    index = pd.MultiIndex.from_product([frame[key].unique(), hours], names=[key, "ts"])
    return frame.set_index([key, "ts"]).reindex(index).reset_index()


def conjunto_panel(start: str = "2025-01-01", end: str = "2026-11-01") -> pd.DataFrame:
    con = connect(read_only=True)
    meta = con.sql("SELECT * FROM conjunto_meta").df()
    hourly = con.sql("SELECT * FROM conjunto_hour").df()
    weather = con.sql("SELECT * FROM weather_hour").df()
    con.close()

    panel = full_grid(hourly, "id", start, end)
    panel["observed"] = panel["potential_mwh"].notna()
    for col in ("gen_mwh", "cut_mwh", "cut_ene", "cut_grid_sis", "cut_grid_loc", "potential_mwh", "minutes_restricted"):
        panel[col] = panel[col].fillna(0.0)
    panel["cut_grid"] = panel["cut_grid_sis"] + panel["cut_grid_loc"]

    panel = panel.merge(ons_plan_by_park(), on=["id", "ts"], how="left")
    meta["point"] = [_cell(a, b) for a, b in zip(meta["lat"], meta["lon"])]
    panel = panel.merge(meta[["id", "source", "region", "capacity_mw", "point"]], on="id", how="left")
    panel = panel.merge(weather, on=["point", "ts"], how="left")
    rad = np.deg2rad(panel["wind_dir"])
    panel["wind_u"] = panel["wind_ms"] * np.sin(rad)
    panel["wind_v"] = panel["wind_ms"] * np.cos(rad)
    panel["wind_cube"] = np.clip(panel["wind_ms"], 0, 25) ** 3
    panel["is_wind"] = (panel["source"] == "wind").astype(int)
    panel["cf"] = panel["potential_mwh"] / panel["capacity_mw"]
    panel["ons_cf"] = panel["ons_fc"] / panel["capacity_mw"]
    panel["grid_rate"] = np.where(panel["potential_mwh"] > 0, panel["cut_grid"] / panel["potential_mwh"].clip(lower=1e-6), 0.0)
    panel["ene_rate"] = np.where(panel["potential_mwh"] > 0, panel["cut_ene"] / panel["potential_mwh"].clip(lower=1e-6), 0.0)
    panel = add_lags(panel, ["id"], "cf", "cf")
    panel = add_recent(panel, ["id"], "cf", "cf")
    panel = add_lags(panel, ["id"], "grid_rate", "grid_rate")
    panel = add_lags(panel, ["id"], "ene_rate", "ene_rate")
    panel["id_code"] = panel["id"].astype("category").cat.codes
    panel["region_code"] = panel["region"].map({"N": 0, "NE": 1, "SE": 2, "S": 3})
    return calendar(panel)


def load_panel(start: str = "2025-01-01", end: str = "2026-11-01") -> pd.DataFrame:
    con = connect(read_only=True)
    load = con.sql("SELECT * FROM load_hour").df()
    weather = con.sql("SELECT * FROM weather_hour").df()
    dessem = con.sql("SELECT subsystem, ts, demand_mw FROM dessem_hour").df()
    con.close()
    panel = full_grid(load, "subsystem", start, end)
    temps = []
    for subsystem, cities in LOAD_CITIES.items():
        names = [c[0] for c in cities]
        t = weather[weather["point"].isin(names)].groupby("ts")[["temperature", "radiation", "cloud"]].mean().reset_index()
        t["subsystem"] = subsystem
        temps.append(t)
    panel = panel.merge(pd.concat(temps), on=["subsystem", "ts"], how="left")
    panel = panel.merge(dessem.rename(columns={"demand_mw": "ons_load_fc"}), on=["subsystem", "ts"], how="left")
    panel = add_lags(panel, ["subsystem"], "load_mwh", "load")
    panel = add_recent(panel, ["subsystem"], "load_mwh", "load")
    panel["load_d7"] = panel.sort_values(["subsystem", "ts"]).groupby("subsystem")["load_mwh"].shift(7 * 24)
    panel["subsystem_code"] = panel["subsystem"].map({"N": 0, "NE": 1, "SE": 2, "S": 3})
    return calendar(panel)


# Net export of each subsystem from the measured interchange between pairs (positive = sends energy out).
NET_EXPORT = {"N": {("N", "SE"): 1, ("N", "NE"): 1}, "NE": {("NE", "SE"): 1, ("N", "NE"): -1},
              "SE": {("N", "SE"): -1, ("NE", "SE"): -1, ("SE", "S"): 1}, "S": {("SE", "S"): -1}}


@lru_cache(maxsize=1)
def dispatch_features() -> Tuple[pd.DataFrame, pd.DataFrame]:
    """What the ONS dispatch tells about surplus, per subsystem and hour, as known when the day-ahead
    forecast is issued (D-1 20:00):
      cmo          CMO of the DESSEM run of the daily programme (published on D-1); near zero means surplus
      prog_inflex  inflexible thermal in the daily programme (must run, pushes renewables out)
      prog_export  thermal programmed for export
      netx_*       measured net export of the subsystem, lagged like every measured series
      devren_*     how far measured wind + solar came from the ONS programme (real - programmed), lagged:
                   the plan's recent bias, which the next plan tends to repeat
    Returns (per subsystem, national wide)."""
    con = connect(read_only=True)
    cmo = con.sql("SELECT subsystem, ts, cmo FROM cmo_hour").df()
    prog = con.sql("SELECT subsystem, ts, prog_inflex, prog_export FROM prog_hour").df()
    flows = con.sql("SELECT src, dst, ts, flow_mw FROM interchange_hour").df()
    dev = con.sql("""SELECT l.subsystem AS region, l.ts, (l.wind_mwh + l.solar_mwh) - (p.prog_wind + p.prog_solar) AS devren
                     FROM load_hour l JOIN prog_hour p ON p.subsystem = l.subsystem AND p.ts = l.ts""").df()
    con.close()
    dev = full_grid(dev, "region", "2025-01-01", "2026-11-01")
    dev = add_recent(add_lags(dev, ["region"], "devren", "devren"), ["region"], "devren", "devren").drop(columns="devren")
    pair = flows.pivot_table(index="ts", columns=["src", "dst"], values="flow_mw", aggfunc="mean")
    rows = []
    for region, terms in NET_EXPORT.items():
        net = sum(sign * pair[key] for key, sign in terms.items() if key in pair.columns)
        rows.append(pd.DataFrame({"region": region, "ts": pair.index, "netx": np.asarray(net, dtype=float)}))
    netx = pd.concat(rows, ignore_index=True)
    netx = full_grid(netx, "region", "2025-01-01", "2026-11-01")
    netx = add_lags(netx, ["region"], "netx", "netx")
    netx = add_recent(netx, ["region"], "netx", "netx")
    region = (netx.drop(columns="netx")
              .merge(dev, on=["region", "ts"], how="left")
              .merge(cmo.rename(columns={"subsystem": "region"}), on=["region", "ts"], how="left")
              .merge(prog.rename(columns={"subsystem": "region"}), on=["region", "ts"], how="left"))
    wide = region.pivot(index="ts", columns="region", values=["cmo", "prog_inflex", "prog_export", "netx_last", "netx_mean7",
                                                              "devren_d1", "devren_last", "devren_mean7"])
    wide.columns = [f"{a}_{b}" for a, b in wide.columns]
    cmo_cols = [c for c in wide.columns if c.startswith("cmo_")]
    wide["cmo_min"] = wide[cmo_cols].min(axis=1)
    wide["cmo_mean"] = wide[cmo_cols].mean(axis=1)
    wide["prog_inflex_tot"] = wide.filter(like="prog_inflex_").sum(axis=1)
    wide["prog_export_tot"] = wide.filter(like="prog_export_").sum(axis=1)
    region = region.rename(columns={"cmo": "cmo_region", "prog_inflex": "inflex_region"})
    for kind in ("d1", "last", "mean7"):
        wide[f"devren_{kind}_tot"] = wide.filter(like=f"devren_{kind}_").sum(axis=1, min_count=1)
    columns = ["region", "ts", "cmo_region", "inflex_region", "netx_last", "netx_d1", "netx_d2", "netx_mean7",
               "devren_d1", "devren_last", "devren_mean7"]
    return region[columns], wide.reset_index()


def ons_plan_by_park() -> pd.DataFrame:
    """The ONS day-ahead forecast and programmed cut (forecast - programmed) of each pátio and hour, from the
    programme of day D published on D-1 (plants matched to pátios; see prepare.ons_plan_map)."""
    con = connect(read_only=True)
    out = con.sql("""SELECT m.id, p.ts, sum(p.ons_fc) AS ons_fc, sum(greatest(p.ons_fc - p.ons_prog, 0)) AS ons_cut
                     FROM ons_plan_plant p JOIN ons_plan_map m USING (plant) WHERE m.id IS NOT NULL GROUP BY 1, 2""").df()
    con.close()
    return out


@lru_cache(maxsize=1)
def ons_signals() -> pd.DataFrame:
    """National ONS signals per hour, as known when the day-ahead forecast is issued (D-1 20:00):
      ons_cut_*    cut the ONS already programmed for D (forecast - programmed, every plant of the programme)
      ons_fc_tot   the ONS wind + solar forecast for D
      dessem_*     DESSEM programmed demand (the ONS load forecast) for D
      spill_*      turbinable spilled hydro energy, measured, lagged like every measured series
      ena_*, ear_* inflow (% of average) and storage (% of max) of D-2, the last full day known
      export_*     measured export to Argentina + Uruguay, lagged; export_prog = programmed (2026 only)"""
    con = connect(read_only=True)
    plan = con.sql("""SELECT p.ts, coalesce(c.region, 'XX') AS region, sum(p.ons_fc) AS ons_fc,
                             sum(greatest(p.ons_fc - p.ons_prog, 0)) AS ons_cut
                      FROM ons_plan_plant p JOIN ons_plan_map m USING (plant) LEFT JOIN conjunto_meta c ON c.id = m.id
                      GROUP BY 1, 2""").df()
    dessem = con.sql("SELECT subsystem, ts, demand_mw FROM dessem_hour").df()
    spill = con.sql("SELECT ts, sum(spill_mwh) AS spill FROM spill_hour GROUP BY 1").df()
    hydro = con.sql("SELECT subsystem, day, ear_pct, ena_pct FROM hydro_day").df()
    export = con.sql("SELECT ts, sum(flow_mw) AS export, sum(flow_prog_mw) AS export_prog FROM intl_hour GROUP BY 1").df()
    con.close()
    wide = plan.pivot_table(index="ts", columns="region", values="ons_cut", aggfunc="sum").add_prefix("ons_cut_")
    wide["ons_cut_tot"] = plan.groupby("ts")["ons_cut"].sum()
    wide["ons_fc_tot"] = plan.groupby("ts")["ons_fc"].sum()
    wide = wide.join(dessem.pivot_table(index="ts", columns="subsystem", values="demand_mw").add_prefix("dessem_"))
    wide["dessem_tot"] = wide.filter(regex="^dessem_(N|NE|SE|S)$").sum(axis=1, min_count=1)
    measured = spill.merge(export, on="ts", how="outer").assign(key="BR")
    measured = full_grid(measured, "key", "2025-01-01", "2026-11-01")
    for col in ("spill", "export"):
        measured = add_recent(add_lags(measured, ["key"], col, col), ["key"], col, col)
    measured = measured.drop(columns=["key", "spill", "export"])
    hydro["day"] = pd.to_datetime(hydro["day"]) + pd.Timedelta(days=2)  # D-2 is the last full day known on D-1
    h = hydro.pivot_table(index="day", columns="subsystem", values=["ena_pct", "ear_pct"])
    h.columns = [f"{a}_{b}" for a, b in h.columns]
    out = wide.reset_index().merge(measured, on="ts", how="outer")
    out["day"] = out["ts"].dt.normalize()
    out = out.merge(h.reset_index(), on="day", how="left").drop(columns="day")
    return out

