"""Run the 2026 replay with the market on and export everything the screens need.

Outputs in public/data/solution/:
  overview.json         totals, forecast accuracy, monthly and daily series
  clients.json          simulated partner companies, eligibility, daily results, monthly invoices
  zones.json            bottleneck zones (map as of October), lines, pool results (total and per day)
  engines.json          champions, benchmarks and the weekly Outcome Engine validation of each forecast
  hours-YYYY-MM.json    hour by hour: national totals and money, active pools (with the flexible demand that
                        reaches each one), client consumption, urgent events
  offers-YYYY-MM.json   offers of the month with acceptances
  meter-YYYY-MM.json    per client and hour: meter, baseline estimate, rescued energy, bill
  parks.json            per park (conjunto): monthly and daily totals, forecast accuracy, pools
  parks-YYYY-MM.json    per park and hour, sparse: curtailment (ENE / grid), rescued energy, potential, the ONS
                        limit and the minutes under restriction
  parks/<id>.json       per park and hour, whole period: potential and day-ahead forecast potential
  live.json             live forecasts: update rule per agent (window, gains by horizon), accuracy by horizon,
                        and per day the sums that give any period's accuracy (day-ahead and updated)
  live-YYYY-MM.json     per hour and agent: measured, day-ahead, updated one hour ahead, error sums; and the
                        ONS plan next to what happened (wind + solar per subsystem, interchange per link)

Usage: .venv/bin/python -m engine.export
"""

import json
import time
from collections import defaultdict
from typing import Dict, List

import numpy as np
import pandas as pd

from .config import WEB_OUT, WORK
from .forecast.engines import ENGINES
from .forecast.live import LIVE_FILE, families, hourly
from .grid import ZONE_REACH_KM, haversine_km
from .market.clients import assign_zones, generate_clients
from .market.pools import Pools, build_pools
from .market.prices import NORMAL_PRICE, PLD_FLOOR_2026, PRICES, REGIONAL_PRICE
from .market.simulate import Result, eligibility, simulate
from .outcome.architect import BUDGET_CAP_USD, ESCALATE_AFTER, spent_usd
from .outcome.benchmarks import BENCHMARKS
from .outcome.registry import REGISTRY, champion_version
from .outcome.weekly import OUT as WEEKLY
from .panel import ons_plan_by_park
from .prepare import connect, query_df



def r(x: float, n: int = 1) -> float:
    return round(float(x), n)


def clean(value):
    """NaN/inf are not valid JSON: export them as null (no data)."""
    if isinstance(value, float):
        return value if np.isfinite(value) else None
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [clean(v) for v in value]
    return value


def write(name: str, payload) -> None:
    WEB_OUT.mkdir(parents=True, exist_ok=True)
    text = json.dumps(clean(payload), ensure_ascii=False, separators=(",", ":"), default=str, allow_nan=False)
    (WEB_OUT / name).write_text(text)


def pool_kind(pool: str) -> str:
    return {"BR": "national", "R": "regional", "Z": "zone", "U": "zone"}[pool.split(":")[0]]


def attribute_to_conjuntos(pools: Pools, result: Result) -> pd.DataFrame:
    """Rescued energy of each pool-hour split across its pátios in proportion to their curtailment."""
    m = pools.members.copy()
    t_index = {ts: i for i, ts in enumerate(pools.hours)}
    m["t"] = m["ts"].map(t_index)
    totals = m.groupby(["pool", "t"])["actual"].transform("sum")
    m["rescued"] = [result.rescued[p][t] if p in result.rescued else 0.0 for p, t in zip(m["pool"], m["t"])]
    m["rescued"] = m["rescued"] * m["actual"] / totals
    return m


def engines_section() -> Dict:
    """Champions, benchmarks and the weekly Outcome Engine validation of each forecast (engine/outcome)."""
    registry = json.loads(REGISTRY.read_text())
    benchmarks = json.loads(BENCHMARKS.read_text()) if BENCHMARKS.exists() else {}
    out = {}
    for name, engine in ENGINES.items():
        path = WEEKLY / f"{name}_claude.json"
        validation = None
        if path.exists():
            run = json.loads(path.read_text())
            weeks = run["weeks"]
            validation = {
                "weeks": len(weeks), "first": weeks[0]["week"], "last": weeks[-1]["week"],
                "outcome": run["summary"]["outcome"], "static": run["summary"]["static"],
                "weeksAhead": sum(w["outcome"]["dayAhead"] >= w["static"]["dayAhead"] for w in weeks),
                "promotions": [{"week": w["week"], "change": w["promoted"], "architect": w["architect"]} for w in weeks if w["promoted"]],
                "rollbacks": [{"week": w["week"], "changes": w.get("undone", [])} for w in weeks if w.get("rollback")],
                "curve": [{"week": w["week"], "outcome": w["outcome"], "static": w["static"]} for w in weeks],
                # Each Monday's cycle as it happened: who proposed, why, what the judge said (replayed in stage 06).
                "log": [{"week": w["week"], "architect": w["architect"], "rationale": w.get("rationale", ""),
                         "tested": [{"change": x["change"], "accepted": bool(x.get("accepted")), "verdict": x.get("verdict", "")} for x in w["tested"]],
                         "promoted": w["promoted"], "rollback": bool(w.get("rollback")), "undone": w.get("undone", [])} for w in weeks],
            }
        config = registry.get(name, {}).get("config", {})
        model = {"features": len(config.get("features", [])), "trees": config.get("max_iter"),
                 "leaves": config.get("max_leaf_nodes"), "learningRate": config.get("learning_rate")}
        out[name] = {"label": engine.label, "metric": engine.metric, "version": champion_version(name),
                     "targets": {"dayAhead": engine.targets[0], "nextHour": engine.targets[1]},
                     "reason": registry.get(name, {}).get("reason", ""), "benchmark": benchmarks.get(name), "validation": validation, "model": model}
    sabotage = None
    if (WEEKLY / "load_sabotage.json").exists():
        weeks = json.loads((WEEKLY / "load_sabotage.json").read_text())["weeks"]
        sabotage = {"engine": "load", "weeks": len(weeks), "start": weeks[0]["static"]["dayAhead"], "end": weeks[-1]["outcome"]["dayAhead"],
                    "staticEnd": weeks[-1]["static"]["dayAhead"]}
    return {"engines": out, "architect": {"weekly": "Claude Haiku 5.5", "reserve": "Claude Opus 5.5", "escalateAfter": ESCALATE_AFTER,
                                          "budgetUsd": BUDGET_CAP_USD, "spentUsd": r(spent_usd(), 2)},
            "sabotage": sabotage}


def forecast_section() -> Dict:
    scores = json.loads((WORK / "forecast_scores.json").read_text())
    out = {}
    for name, engine in ENGINES.items():
        monthly = [s for s in scores["scores"][name] if s["month"] >= "2026-01"]
        def mean_of(key: str):
            values = [s[key] for s in monthly if key in s and s[key] == s[key]]
            return r(np.mean(values), 4) if values else None

        out[name] = {
            "label": engine.label, "metric": engine.metric, "targets": {"dayAhead": engine.targets[0], "nextHour": engine.targets[1]},
            "accuracy": mean_of("accuracy"), "operationalAccuracy": mean_of("operationalAccuracy"),
            "firmReliability": mean_of("firmReliability"), "version": champion_version(name),
            "monthly": [{k: (r(v, 4) if isinstance(v, float) else v) for k, v in s.items()} for s in monthly],
        }
    return out


def daily_series(pools: Pools, result: Result, attributed: pd.DataFrame) -> Dict:
    """Day by day: energy (GWh), money (R$), offers by kind and park-hours without curtailment.
    The software filters these by period (today, 7 days, 30 days, year to date)."""
    n_h = len(pools.hours)
    day_of = np.arange(n_h) // 24
    n_days = int(day_of[-1]) + 1
    def per_day(hourly: np.ndarray) -> np.ndarray:
        return np.bincount(day_of, weights=hourly, minlength=n_days)

    out = {"start": f"{pools.hours[0]:%Y-%m-%d}"}
    for key, series in (("actual", pools.actual), ("forecast", pools.forecast), ("firm", pools.firm), ("rescued", result.rescued)):
        out[key] = [r(v / 1000, 2) for v in per_day(sum(series.values()))]
    out["revenue"] = [r(v, 0) for v in per_day(result.plant_revenue)]
    out["savings"] = [r(v, 0) for v in per_day(result.client_savings.sum(axis=0))]
    out["guarantee"] = [r(v, 0) for v in per_day(result.guarantee_cost)]
    per_conj_hour = attributed.groupby(["id", "t"])[["actual", "rescued"]].sum()
    avoided_t = per_conj_hour[per_conj_hour["rescued"] >= 0.95 * per_conj_hour["actual"]].index.get_level_values("t").to_numpy()
    out["avoidedHours"] = np.bincount(avoided_t // 24, minlength=n_days).astype(int).tolist()
    out["avoidedByHour"] = np.bincount(avoided_t, minlength=n_days * 24).astype(int).tolist()  # today, hour by hour
    day_index = {f"{d:%Y-%m-%d}": i for i, d in enumerate(pools.hours[::24])}
    offers = {k: {"offers": [0] * n_days, "accepted": [0] * n_days, "mwh": [0.0] * n_days} for k in ("firm", "extra", "reinforcement")}
    for o in result.offers:
        row = offers[o["kind"]]
        i = day_index[o["day"]]
        row["offers"][i] += 1
        row["accepted"][i] += int(bool(o["accepted"]))
        row["mwh"][i] += o["mwh"]
    for row in offers.values():
        row["mwh"] = [r(v, 0) for v in row["mwh"]]
    out["offers"] = offers
    return out


def weekly_indicative(pools: Pools) -> Dict:
    """Indicative surplus for the coming week, as known on each day: for target day T, the mean of
    the same weekday over the four previous weeks, using only days already measured (before today).
    Groups: national ENE pool and each subsystem's grid pools. Values in MWh per day."""
    members = pools.members.groupby("pool")["id"].first()
    region_of_conj = query_df("SELECT id, region FROM conjunto_meta").set_index("id")["region"]
    days = pools.hours.normalize()
    groups: Dict[str, np.ndarray] = {}
    for pool, series in pools.actual.items():
        if pool == "BR":
            group = "BR"
        elif pool.startswith("R:"):
            group = pool[2:]
        else:
            group = region_of_conj.get(members.get(pool), "NE")
        daily = pd.Series(series, index=days).groupby(level=0).sum().to_numpy()
        groups[group] = groups.get(group, 0) + daily
    n = len(next(iter(groups.values())))
    out = {g: [] for g in groups}
    for d in range(n):
        for g, daily in groups.items():
            row = []
            for target in range(d + 2, d + 8):
                past = [target - 7 * k for k in range(1, 5) if 0 <= target - 7 * k <= d - 1]
                row.append(r(np.mean(daily[past]) if past else 0.0))
            out[g].append(row)
    return {"offsets": [2, 3, 4, 5, 6, 7], "groups": out}


def export_parks(pools: Pools, result: Result) -> None:
    """Per-park data for the software's park screens. Energy in whole MWh to keep files small."""
    conj = pd.read_parquet(WORK / "forecast_conjunto.parquet",
                           columns=["id", "ts", "potential_mwh", "potential_fc", "cut_ene", "cut_grid", "lim_mw", "minutes_restricted"])
    t_index = pd.Series(np.arange(len(pools.hours)), index=pools.hours)
    conj["t"] = t_index.reindex(conj["ts"]).to_numpy()
    attributed = attribute_to_conjuntos(pools, result).groupby(["id", "t"])["rescued"].sum()
    conj = conj.merge(attributed.rename("rescued").reset_index(), on=["id", "t"], how="left").fillna({"rescued": 0.0})
    conj["cut"] = conj["cut_ene"] + conj["cut_grid"]
    conj["rescued"] = np.minimum(conj["rescued"], conj["cut"])
    conj["month"] = conj["ts"].dt.strftime("%Y-%m")
    conj["day"] = (conj["t"] // 24).astype(int)
    ids = sorted(conj["id"].unique())
    idx_of = {i: k for k, i in enumerate(ids)}
    month_keys = sorted(conj["month"].unique())
    n_days = len(pools.hours) // 24

    # Local bottleneck pool of each park per month (zone map changes monthly); BR and R:<region> are implicit.
    local_pool = pools.members[pools.members["pool"].str[0].isin(["Z", "U"])].assign(month=lambda d: d["ts"].dt.strftime("%Y-%m"))
    local_pool = local_pool.groupby(["month", "id"])["pool"].agg(lambda s: s.value_counts().index[0])

    monthly = conj.groupby(["id", "month"])[["potential_mwh", "potential_fc", "cut_ene", "cut_grid", "rescued"]].sum()
    err = conj.assign(e=(conj["potential_mwh"] - conj["potential_fc"]).abs()).groupby(["id", "month"])["e"].sum()
    daily = conj.groupby(["id", "day"])[["cut", "rescued"]].sum()
    parks = {}
    for i in ids:
        m = monthly.loc[i].reindex(month_keys).fillna(0.0)
        acc = [r(1 - err.get((i, mk), 0.0) / m.loc[mk, "potential_mwh"], 3) if m.loc[mk, "potential_mwh"] > 0 else None for mk in month_keys]
        d = daily.loc[i].reindex(range(n_days)).fillna(0.0)
        parks[i] = {
            "monthly": {"pot": [r(v, 0) for v in m["potential_mwh"]], "potFc": [r(v, 0) for v in m["potential_fc"]],
                        "cutEne": [r(v, 0) for v in m["cut_ene"]], "cutGrid": [r(v, 0) for v in m["cut_grid"]],
                        "rescued": [r(v, 0) for v in m["rescued"]], "acc": acc},
            "daily": {"cut": [r(v, 0) for v in d["cut"]], "rescued": [r(v, 0) for v in d["rescued"]]},
            "localPool": {mk: local_pool.get((mk, i)) for mk in month_keys if (mk, i) in local_pool.index},
        }
    write("parks.json", {"ids": ids, "months": month_keys, "parks": parks})

    for mk in month_keys:
        m = conj[(conj["month"] == mk) & ((conj["cut"] >= 0.5) | (conj["rescued"] >= 0.5))]
        # The ONS limit (MW the park was allowed to generate) and the minutes under restriction: -1 = no limit.
        rows = np.column_stack([m["t"].astype(int), m["id"].map(idx_of), m["cut_ene"].round(), m["cut_grid"].round(), m["rescued"].round(),
                                m["potential_mwh"].round(), m["lim_mw"].fillna(-1).round(), m["minutes_restricted"].fillna(0).round()]).astype(int)
        write(f"parks-{mk}.json", {"ids": ids, "rows": rows.tolist()})

    (WEB_OUT / "parks").mkdir(parents=True, exist_ok=True)
    for i, part in conj.sort_values("t").groupby("id"):
        series = part.set_index("t").reindex(range(len(pools.hours)))
        write(f"parks/{i}.json", {"pot": [None if v != v else int(round(v)) for v in series["potential_mwh"]],
                                  "potFc": [None if v != v else int(round(v)) for v in series["potential_fc"]]})


LINKS = (("NE", "SE"), ("N", "SE"), ("N", "NE"), ("SE", "S"))


def plan_vs_real(hours: pd.DatetimeIndex) -> Dict[str, Dict[str, np.ndarray]]:
    """The ONS programme (published D-1) next to what was measured, per hour of the replay."""
    con = connect(read_only=True)
    ren = con.sql("""SELECT l.subsystem, l.ts, l.wind_mwh + l.solar_mwh AS real, p.prog_wind + p.prog_solar AS plan
                     FROM load_hour l JOIN prog_hour p ON p.subsystem = l.subsystem AND p.ts = l.ts""").df()
    flows = con.sql("SELECT src, dst, ts, flow_mw AS real, flow_prog_mw AS plan FROM interchange_hour").df()
    con.close()
    out = {}
    for sub, g in ren.groupby("subsystem"):
        g = g.set_index("ts").reindex(hours)
        out[f"ren:{sub}"] = {"plan": g["plan"].to_numpy(), "real": g["real"].to_numpy()}
    for src, dst in LINKS:
        g = flows[(flows["src"] == src) & (flows["dst"] == dst)].set_index("ts").reindex(hours)
        out[f"link:{src}-{dst}"] = {"plan": g["plan"].to_numpy(), "real": g["real"].to_numpy()}
    con = connect(read_only=True)
    # Cut the ONS programmed on D-1 (its forecast minus its programme, every plant) against the cut that happened.
    cut = con.sql("""SELECT p.ts, sum(greatest(p.ons_fc - p.ons_prog, 0)) AS plan, any_value(c.real) AS real
                     FROM ons_plan_plant p
                     JOIN (SELECT ts, sum(cut_mwh) AS real FROM conjunto_hour GROUP BY 1) c USING (ts) GROUP BY 1""").df()
    intl = con.sql("SELECT ts, sum(flow_prog_mw) AS plan, sum(flow_mw) AS real FROM intl_hour GROUP BY 1").df()
    con.close()
    for key, frame in (("cut:BR", cut), ("intl:export", intl)):
        g = frame.set_index("ts").reindex(hours)
        out[key] = {"plan": g["plan"].to_numpy(), "real": g["real"].to_numpy()}
    return out


def ons_benchmark(hours: pd.DatetimeIndex) -> Dict[str, List[float]]:
    """Generation forecast of the ONS (programação × previsão, D-1) against ours, on the same pátio-hours
    (pátios matched to the programme, measured hours): per day, measured sum and absolute-error sums."""
    ours = pd.read_parquet(WORK / "forecast_oos.parquet")
    ours = ours[ours["observed"].astype(bool) & (ours["ts"] >= hours[0])]
    both = ours.merge(ons_plan_by_park()[["id", "ts", "ons_fc"]], on=["id", "ts"], how="inner").dropna(subset=["ons_fc", "potential_fc"])
    both["day"] = ((both["ts"] - hours[0]) / pd.Timedelta(hours=24)).astype(int)
    both["err_ons"] = (both["potential_mwh"] - both["ons_fc"]).abs()
    both["err_ours"] = (both["potential_mwh"] - both["potential_fc"]).abs()
    d = both.groupby("day")[["potential_mwh", "err_ons", "err_ours"]].sum().reindex(range(len(hours) // 24), fill_value=0)
    return {"actual": [r(v) for v in d["potential_mwh"]], "err_ons": [r(v) for v in d["err_ons"]], "err_ours": [r(v) for v in d["err_ours"]]}


def export_live(hours: pd.DatetimeIndex) -> None:
    params = json.loads(LIVE_FILE.read_text())
    n_days = len(hours) // 24
    series, daily = {}, {}
    for family in families():
        h = hourly(family, params[family.name]).reindex(hours)
        series[family.name] = h
        d = h.fillna(0).groupby(np.arange(len(hours)) // 24).sum()
        daily[family.name] = {c: [r(v) for v in d[c].to_numpy()[:n_days]] for c in d.columns if c not in ("da", "upd")}
    plan = plan_vs_real(hours)
    day = np.arange(len(hours)) // 24

    def per_day(values: np.ndarray) -> List[float]:
        return [r(v) for v in pd.Series(values).groupby(day).sum().to_numpy()[:n_days]]

    write("live.json", {
        "agents": {name: {**p, "daily": daily[name]} for name, p in params.items()},
        "plan": {key: {"plan": per_day(v["plan"]), "real": per_day(v["real"])} for key, v in plan.items()},
        "onsBenchmark": {"generation": ons_benchmark(hours)},
    })
    month_keys = hours.strftime("%Y-%m")
    for month in sorted(set(month_keys)):
        idx = np.where(month_keys == month)[0]
        write(f"live-{month}.json", {
            "start": int(idx[0]),
            "agents": {name: {c: [None if v != v else r(v) for v in h[c].to_numpy()[idx]] for c in h.columns} for name, h in series.items()},
            "plan": {key: {k: [None if x != x else r(x) for x in arr[idx]] for k, arr in v.items()} for key, v in plan.items()},
        })


def hour_rows(pools: Pools, result: Result, clients: List, idx: np.ndarray, t_offset: int = 0) -> List[Dict]:
    """The software's hour rows (hours-YYYY-MM.json) for hours `idx` of a market run. `t_offset` turns the run's
    hour index into the replay's (a live run of a window starts later than 1 January)."""
    pool_list = list(pools.actual)
    hours = pools.hours
    urgent_by_hour = defaultdict(list)
    t_of = {str(ts): i for i, ts in enumerate(hours)}
    for ev in result.urgent_events:
        start = t_of.get(ev["detectedAt"])
        if start is not None:
            for k in range(ev["hours"]):
                urgent_by_hour[start + k].append(ev["pool"])
    flex = np.array([c.flex_mw for c in clients])
    in_use = result.client_consumed + result.client_firm_short  # MWh in one hour = MW
    month = f"{hours[idx[0]]:%Y-%m}"
    assign_zones(clients, pools.grids[month])
    elig = eligibility(clients, pools)
    rows = []
    for t in idx:
        active = []
        for p in pool_list:
            a, f, res = pools.actual[p][t], pools.forecast[p][t], result.rescued[p][t]
            if a >= 1 or f >= 1:
                reach = elig.get(p, [])
                active.append([p, r(a), r(f), r(pools.firm[p][t]), r(result.forecast_updates[p][t]), r(res),
                               len(reach), r(flex[reach].sum(), 0), r(in_use[reach, t].sum(), 0)])
        consumption = [[ci, r(result.client_consumed[ci, t] + result.client_firm_short[ci, t])]
                       for ci in range(len(clients)) if result.client_consumed[ci, t] + result.client_firm_short[ci, t] > 0.05]
        rows.append({
            "t": int(t) + t_offset, "ts": f"{hours[t]:%Y-%m-%dT%H:%M}",
            "actual": r(sum(pools.actual[p][t] for p in pool_list)),
            "forecast": r(sum(pools.forecast[p][t] for p in pool_list)),
            "firm": r(sum(pools.firm[p][t] for p in pool_list)),
            "updated": r(sum(result.forecast_updates[p][t] for p in pool_list)),
            "rescued": r(sum(result.rescued[p][t] for p in pool_list)),
            "pools": active, "clients": consumption, "urgent": urgent_by_hour.get(int(t), []),
            "revenue": r(result.plant_revenue[t], 0),
            "savings": r(result.client_savings[:, t].sum(), 0),
            "guarantee": r(result.guarantee_cost[t], 0),
        })
    return rows


def run() -> None:
    t0 = time.time()
    pools = build_pools()
    print(f"pools: {len(pools.actual)} ({time.time() - t0:.0f}s)")
    clients = generate_clients()
    result = simulate(pools, clients)
    print(f"replay done ({time.time() - t0:.0f}s)")
    hours = pools.hours
    ref = {region: NORMAL_PRICE for region in ("N", "NE", "SE", "S")}  # what a company pays without surplus
    n_c = len(clients)

    # ---------------------------------------------------------------- totals
    actual_total = sum(float(a.sum()) for a in pools.actual.values())
    rescued_total = sum(float(a.sum()) for a in result.rescued.values())
    by_kind = defaultdict(lambda: {"actualMwh": 0.0, "rescuedMwh": 0.0})
    for p in pools.actual:
        by_kind[pool_kind(p)]["actualMwh"] += float(pools.actual[p].sum())
        by_kind[pool_kind(p)]["rescuedMwh"] += float(result.rescued[p].sum())
    attributed = attribute_to_conjuntos(pools, result)
    per_conj_hour = attributed.groupby(["id", "t"])[["actual", "rescued"]].sum()
    avoided_hours = int((per_conj_hour["rescued"] >= 0.95 * per_conj_hour["actual"]).sum())
    capacity = query_df("SELECT id, capacity_mw FROM conjunto_meta").set_index("id")["capacity_mw"]
    per_conj = attributed.groupby("id")[["actual", "rescued"]].sum()
    full_load_hours = float((per_conj["rescued"] / capacity.reindex(per_conj.index)).sum())
    region_of = query_df("SELECT id, region FROM conjunto_meta").set_index("id")["region"]
    by_region = per_conj.groupby(region_of.reindex(per_conj.index)).sum()
    by_sector = defaultdict(lambda: {"agents": 0, "flexMw": 0.0, "consumedMwh": 0.0, "billedBrl": 0.0, "savingsBrl": 0.0})
    for i, c in enumerate(clients):
        row = by_sector[c.kind_label]
        row["agents"] += 1
        row["flexMw"] += c.flex_mw
        row["consumedMwh"] += float(result.client_consumed[i].sum())
        row["billedBrl"] += float(result.client_billed[i].sum())
        row["savingsBrl"] += float(result.client_savings[i].sum())
    offers_by_kind = defaultdict(lambda: {"offers": 0, "accepted": 0, "mwh": 0.0})
    for o in result.offers:
        offers_by_kind[o["kind"]]["offers"] += 1
        offers_by_kind[o["kind"]]["accepted"] += int(bool(o["accepted"]))
        offers_by_kind[o["kind"]]["mwh"] += o["mwh"]
    extra_true = result.client_true_extra
    extra_billed = np.clip(result.client_measured - result.client_baseline, 0, None)
    mask = extra_true > 0
    baseline_accuracy = 1 - float(np.abs(extra_billed[mask] - extra_true[mask]).sum() / extra_true[mask].sum()) if mask.any() else None

    # Per month, so the stage 04 comparison can switch between the whole year and each month.
    conj_month = pd.Series(hours.strftime("%Y-%m"), index=range(len(hours)))
    ph = per_conj_hour.reset_index()
    ph["month"] = conj_month.reindex(ph["t"].to_numpy()).to_numpy()
    ph["full"] = ph["rescued"] / capacity.reindex(ph["id"]).to_numpy()
    month_parks = ph.groupby("month").agg(parkHours=("actual", lambda x: int((x > 0).sum())), fullLoadHours=("full", "sum"))
    month_avoided = ph[ph["rescued"] >= 0.95 * ph["actual"]].groupby("month").size()
    kind_of = {p: pool_kind(p) for p in pools.actual}
    month_region = attributed.assign(month=conj_month.reindex(attributed["t"].to_numpy()).to_numpy(),
                                     region=region_of.reindex(attributed["id"]).to_numpy()).groupby(["month", "region"])[["actual", "rescued"]].sum()
    sector_of = [c.kind_label for c in clients]
    monthly = []
    for month, idx in pd.Series(range(len(hours)), index=hours).groupby(hours.strftime("%Y-%m")):
        i = idx.to_numpy()
        kinds: Dict[str, List[float]] = defaultdict(lambda: [0.0, 0.0])
        for p_id, kind in kind_of.items():
            kinds[kind][0] += float(pools.actual[p_id][i].sum())
            kinds[kind][1] += float(result.rescued[p_id][i].sum())
        sectors: Dict[str, List[float]] = defaultdict(lambda: [0.0, 0.0, 0.0])
        for c_i, label in enumerate(sector_of):
            row = sectors[label]
            row[0] += float(result.client_consumed[c_i, i].sum())
            row[1] += float(result.client_billed[c_i, i].sum())
            row[2] += float(result.client_savings[c_i, i].sum())
        regions = month_region.loc[month] if month in month_region.index.get_level_values(0) else pd.DataFrame(columns=["actual", "rescued"])
        monthly.append({
            "parkHours": int(month_parks["parkHours"].get(month, 0)),
            "avoidedHours": int(month_avoided.get(month, 0)),
            "fullLoadHours": r(float(month_parks["fullLoadHours"].get(month, 0.0))),
            "byKind": {k: [r(a_), r(b_)] for k, (a_, b_) in kinds.items()},
            "byRegion": {str(k): [r(v["actual"]), r(v["rescued"])] for k, v in regions.iterrows()},
            "bySector": {k: [r(v[0]), r(v[1], 0), r(v[2], 0)] for k, v in sectors.items()},
            "month": month,
            "actualMwh": r(sum(a[i].sum() for a in pools.actual.values())),
            "rescuedMwh": r(sum(a[i].sum() for a in result.rescued.values())),
            "plantRevenueBrl": r(result.plant_revenue[i].sum(), 0),
            "clientSavingsBrl": r(result.client_savings[:, i].sum(), 0),
            "guaranteeCostBrl": r(result.guarantee_cost[i].sum(), 0),
        })


    overview = {
        "period": {"start": f"{hours[0]:%Y-%m-%d}", "end": f"{hours[-1]:%Y-%m-%d}", "hours": len(hours)},
        "referencePrices": {k: r(v, 2) for k, v in ref.items()},
        "priceShares": {kind: r(price / NORMAL_PRICE, 4) for kind, price in PRICES.items()},
        "prices": {"normal": NORMAL_PRICE, **PRICES, "regional": REGIONAL_PRICE, "pldFloor": PLD_FLOOR_2026},
        "flexMw": r(sum(c.flex_mw for c in clients)),
        "totals": {
            "curtailedMwh": r(actual_total), "rescuedMwh": r(rescued_total), "rescuedShare": r(rescued_total / actual_total, 4),
            "byKind": {k: {kk: r(vv) for kk, vv in v.items()} for k, v in by_kind.items()},
            "plantRevenueBrl": r(result.plant_revenue.sum(), 0), "clientSavingsBrl": r(result.client_savings.sum(), 0),
            "guaranteeCostBrl": r(result.guarantee_cost.sum(), 0), "firmShortMwh": r(result.client_firm_short.sum()),
            "avoidedCurtailmentHours": avoided_hours, "equivalentFullLoadHours": r(full_load_hours),
            "offers": {k: {kk: (r(vv) if isinstance(vv, float) else vv) for kk, vv in v.items()} for k, v in offers_by_kind.items()},
            "urgentEvents": len(result.urgent_events),
            "curtailedParkHours": int((per_conj_hour["actual"] > 0).sum()),
            "byRegion": {str(k): {"actualMwh": r(v["actual"]), "rescuedMwh": r(v["rescued"])} for k, v in by_region.iterrows()},
            "bySector": {k: {kk: (r(vv) if isinstance(vv, float) else vv) for kk, vv in v.items()} for k, v in sorted(by_sector.items(), key=lambda kv: -kv[1]["consumedMwh"])},
            "urgentRescuedClients": len({c for e in result.urgent_events for c in e["clients"]}),
            "baselineAccuracy": r(baseline_accuracy, 4) if baseline_accuracy is not None else None,
            "clients": n_c,
        },
        "forecasts": forecast_section(),
        "monthly": monthly,
        "daily": daily_series(pools, result, attributed),
    }
    write("overview.json", overview)

    # ---------------------------------------------------------------- clients
    month_keys = hours.strftime("%Y-%m")
    day_of = np.arange(len(hours)) // 24
    n_days = int(day_of[-1]) + 1
    def per_day(hourly: np.ndarray, digits: int = 1) -> List[float]:
        return [r(v, digits) for v in np.bincount(day_of, weights=hourly, minlength=n_days)]
    client_rows = []
    october = pools.grids["2026-10"]
    assign_zones(clients, october)
    for ci, c in enumerate(clients):
        invoices = []
        for month in sorted(set(month_keys)):
            i = np.where(month_keys == month)[0]
            invoices.append({"month": month, "rescuedMwh": r(result.client_consumed[ci, i].sum()),
                             "firmShortMwh": r(result.client_firm_short[ci, i].sum()),
                             "billedBrl": r(result.client_billed[ci, i].sum(), 0), "savingsBrl": r(result.client_savings[ci, i].sum(), 0)})
        client_rows.append({**c.to_json(), "referencePrice": r(ref[c.region], 2),
                            "totals": {"rescuedMwh": r(result.client_consumed[ci].sum()), "billedBrl": r(result.client_billed[ci].sum(), 0),
                                       "savingsBrl": r(result.client_savings[ci].sum(), 0)},
                            "daily": {"rescued": per_day(result.client_consumed[ci]), "savings": per_day(result.client_savings[ci], 0)},
                            "invoices": invoices})
    write("clients.json", client_rows)

    # ---------------------------------------------------------------- zones
    zone_rows = []
    all_zones = {}
    for month_key in sorted(pools.grids):  # every zone seen in the year, latest map wins
        all_zones.update(pools.grids[month_key].zones)
    for z in all_zones.values():
        pool = f"Z:{z.id}"
        zone_rows.append({
            "id": z.id, "key": z.key, "region": z.region, "lat": r(z.lat, 4), "lon": r(z.lon, 4), "radiusKm": r(z.radius_km),
            "line": z.line, "lineKv": z.line_kv, "lineCapacityA": z.line_capacity_a, "lineEndpoints": z.line_endpoints,
            "conjuntos": z.conjuntos,
            "clients": [c.id for c in clients if c.region == z.region and haversine_km(c.lat, c.lon, z.lat, z.lon) <= max(z.radius_km, ZONE_REACH_KM)],
            "actualMwh": r(pools.actual[pool].sum()) if pool in pools.actual else 0.0,
            "rescuedMwh": r(result.rescued[pool].sum()) if pool in result.rescued else 0.0,
            "daily": {"actual": per_day(pools.actual[pool]) if pool in pools.actual else [0.0] * n_days,
                      "rescued": per_day(result.rescued[pool]) if pool in result.rescued else [0.0] * n_days},
        })
    write("zones.json", sorted(zone_rows, key=lambda z: -z["actualMwh"]))

    # ---------------------------------------------------------------- engines
    write("engines.json", engines_section())

    # ---------------------------------------------------------------- monthly detail files
    client_ids = [c.id for c in clients]
    for month in sorted(set(month_keys)):
        idx = np.where(month_keys == month)[0]
        rows = hour_rows(pools, result, clients, idx)
        write(f"hours-{month}.json", {"clients": client_ids, "rows": rows})
        write(f"offers-{month}.json", [o for o in result.offers if o["day"].startswith(month)])
        write(f"meter-{month}.json", {
            "start": int(idx[0]),
            "clients": {
                c.id: {
                    "measured": [r(v) for v in result.client_measured[ci, idx]],
                    "baseline": [r(v) for v in result.client_baseline[ci, idx]],
                    "rescued": [r(v) for v in result.client_consumed[ci, idx]],
                    "firmShort": [r(v) for v in result.client_firm_short[ci, idx]],
                    "billed": [r(v, 0) for v in result.client_billed[ci, idx]],
                }
                for ci, c in enumerate(clients)
            },
        })
    write("urgent.json", result.urgent_events)
    write("weekly.json", weekly_indicative(pools))
    export_parks(pools, result)
    export_live(hours)
    print(json.dumps(overview["totals"], indent=1, ensure_ascii=False))
    print(f"export done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    run()
