"""Replay of January–October 2026 with the surplus market switched on.

For each day D (the clock rules are in engine/clock.py):
  1. D-1 20:00  day-ahead forecasts per pool (after the ONS programme) -> firm offers (90% band) and extra offers
  2. consumer agents (engine/market/clients.py) take them by rule: price at or below their value, hour inside
     their window, daily energy budget left; the offer is shared pro rata among the agents that can take it
  3. every hour of D: the operational forecast (nowcast, with the last measured hour); if more surplus is
     coming, reinforcements are offered to agents that react within the hour; if a grid pool jumps above its
     forecast (an unforeseen restriction), an urgent offer goes to that zone at the regional price, taken by the
     agents behind it that react within the hour, and agents already consuming there are repriced
  4. settlement: the measured surplus of each pool is allocated (firm -> urgent -> reinforcement
     -> extra), each agent consuming its reliability share of what it took; a firm shortfall keeps the agreed
     price (the platform pays the difference);
     surplus nobody takes is curtailed as before (the "reduce rotation" decision)
  5. a baseline estimate turns each client's meter reading into billable extra consumption

Prices: engine/market/prices.py (R$/MWh table anchored on the normal contract price and the PLD floor).
"""

from collections import defaultdict
from dataclasses import dataclass, field
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

from ..config import SEED
from ..grid import ZONE_REACH_KM, haversine_km
from ..prepare import query_df
from ..panel import HOLIDAYS
from .clients import Client, assign_zones, day_availability
from .pools import Pools
from .prices import NORMAL_PRICE, offer_price, price_share

MIN_OFFER_MWH = 10.0
MIN_ACCEPT_MW = 1.0
KIND_ORDER = ("firm", "urgent", "reinforcement", "extra")
URGENT_MIN_MWH = 20.0
URGENT_REL_JUMP = 0.5
BASELINE_DAYS = 10


@dataclass
class Commitment:
    client: int
    pool: str
    kind: str
    mw: float
    price_share: float
    offer: int


@dataclass
class Result:
    hours: pd.DatetimeIndex
    rescued: Dict[str, np.ndarray]
    client_consumed: np.ndarray  # clients x hours, MWh of rescued energy
    client_firm_short: np.ndarray  # clients x hours, firm MWh consumed without surplus (price guaranteed)
    client_billed: np.ndarray  # clients x hours, R$
    client_savings: np.ndarray
    client_measured: np.ndarray
    client_baseline: np.ndarray
    client_true_extra: np.ndarray
    guarantee_cost: np.ndarray  # per hour, R$
    plant_revenue: np.ndarray  # per hour, R$
    offers: List[dict]
    urgent_events: List[dict]
    forecast_updates: Dict[str, np.ndarray] = field(default_factory=dict)


def eligibility(clients: List[Client], pools: Pools) -> Dict[str, List[int]]:
    conj_pos = query_df("SELECT id, lat, lon, region FROM conjunto_meta").set_index("id")
    out: Dict[str, List[int]] = {}
    for pool in pools.actual:
        if pool == "BR":
            out[pool] = list(range(len(clients)))
        elif pool.startswith("R:"):
            out[pool] = [i for i, c in enumerate(clients) if c.region == pool[2:]]
        elif pool.startswith("Z:"):
            out[pool] = [i for i, c in enumerate(clients) if pool[2:] in c.zones]
        else:
            row = conj_pos.loc[pool[2:]]
            out[pool] = [i for i, c in enumerate(clients) if c.region == row["region"]
                         and haversine_km(c.lat, c.lon, row["lat"], row["lon"]) <= ZONE_REACH_KM]
    return out


def _windows(mask: np.ndarray) -> List[Tuple[int, int]]:
    out, start = [], None
    for i, on in enumerate(mask):
        if on and start is None:
            start = i
        if not on and start is not None:
            out.append((start, i))
            start = None
    if start is not None:
        out.append((start, len(mask)))
    return out


def _pool_order(pool: str) -> int:
    return {"Z": 0, "U": 0, "R": 1, "BR": 2}[pool.split(":")[0]]


def _share(caps: np.ndarray, amount: float) -> np.ndarray:
    """Split `amount` among agents pro rata to what each can take (none takes more than its cap)."""
    total = float(caps.sum())
    return caps * min(1.0, amount / total) if total > 0 else caps * 0.0


def simulate(pools: Pools, clients: List[Client], seed: int = SEED) -> Result:
    rng = np.random.default_rng(seed)
    hours = pools.hours
    n_h, n_c = len(hours), len(clients)
    flex = np.array([c.flex_mw for c in clients])
    value = np.array([c.price_cap_share for c in clients])  # highest price share each agent pays
    reliability = np.array([c.reliability for c in clients])
    intraday = np.array([c.intraday for c in clients])
    window = np.array([c.hours for c in clients], dtype=bool)  # agent x hour of day it can take energy
    day_budget = flex * np.array([c.daily_hours for c in clients])  # MWh a day of extra consumption
    # Share of the first hour of a last-minute offer an agent can use while it ramps its load up.
    first_hour = np.clip((60 - np.array([c.reaction_min for c in clients])) / 60, 0, 1)
    holidays = set(HOLIDAYS)

    rescued = {p: np.zeros(n_h) for p in pools.actual}
    consumed = np.zeros((n_c, n_h))
    firm_short = np.zeros((n_c, n_h))
    billed = np.zeros((n_c, n_h))
    savings = np.zeros((n_c, n_h))
    true_extra = np.zeros((n_c, n_h))
    measured = np.zeros((n_c, n_h))
    baseline = np.zeros((n_c, n_h))
    event = np.zeros((n_c, n_h), dtype=bool)
    guarantee = np.zeros(n_h)
    revenue = np.zeros(n_h)
    offers: List[dict] = []
    urgent_events: List[dict] = []
    updated_fc = {p: np.zeros(n_h) for p in pools.actual}

    # Normal consumption profile of each client (what the meter shows without our offers).
    hour_of_day = hours.hour.to_numpy()
    base_profile = np.array([c.base_mw for c in clients])[:, None] * (1 + 0.08 * np.sin(2 * np.pi * (hour_of_day - 14) / 24))[None, :]
    base_profile *= 1 + rng.normal(0, 0.03, size=base_profile.shape)

    pool_names = sorted(pools.actual, key=_pool_order)
    days = sorted(set(hours.normalize()))
    elig: Dict[str, List[int]] = {}
    current_month = None
    open_urgent: Dict[str, dict] = {}

    for day in days:
        month = f"{day:%Y-%m}"
        if month != current_month:
            current_month = month
            assign_zones(clients, pools.grids[month])
            elig = eligibility(clients, pools)
        idx = np.where(hours.normalize() == day)[0]
        h0, h1 = int(idx[0]), int(idx[-1]) + 1
        room = day_availability(clients, day, day in holidays, np.random.default_rng(seed + day.toordinal()))
        spare = (flex * room)[:, None] * window[:, hours.hour.to_numpy()[h0:h1]]  # flex MW still free per agent and hour of the day
        budget = day_budget * room  # MWh still free per agent today
        commits: Dict[int, List[Commitment]] = defaultdict(list)  # hour -> commitments

        # ---- 1-2. day-ahead offers and acceptances
        for pool in pool_names:
            for kind, series in (("firm", pools.firm[pool][h0:h1]), ("extra", (pools.forecast[pool] - pools.firm[pool])[h0:h1])):
                for a, b in _windows(series >= MIN_OFFER_MWH):
                    remaining = series[a:b].copy()
                    share = price_share(kind, pool)
                    offer = {"id": len(offers), "day": f"{day:%Y-%m-%d}", "pool": pool, "kind": kind,
                             "start": a, "end": b, "mwh": float(series[a:b].sum()), "peakMw": float(series[a:b].max()),
                             "priceShare": share, "price": offer_price(kind, pool), "accepted": []}
                    able = np.array([ci for ci in elig.get(pool, []) if value[ci] >= share], dtype=int)
                    if able.size:
                        caps = np.minimum(spare[able, a:b].min(axis=1), budget[able] / (b - a))
                        mws = _share(caps, float(remaining.min()))
                        for ci, mw in zip(able, mws):
                            if mw < MIN_ACCEPT_MW:
                                continue
                            spare[ci, a:b] -= mw
                            budget[ci] -= mw * (b - a)
                            remaining -= mw
                            for k in range(a, b):
                                commits[h0 + k].append(Commitment(int(ci), pool, kind, float(mw), share, offer["id"]))
                            offer["accepted"].append({"client": clients[ci].id, "mw": round(float(mw), 1)})
                    offers.append(offer)

        # ---- 3-4. hour by hour
        for t in range(h0, h1):
            k = t - h0
            for pool in pool_names:
                upd = max(0.0, float(pools.now[pool][t]))  # operational next-hour forecast (nowcast)
                updated_fc[pool][t] = upd
                committed = sum(c.mw for c in commits[t] if c.pool == pool)
                grid_pool = pool != "BR"
                prev_actual = pools.actual[pool][t - 1] if t > 0 else 0.0
                prev_fc = pools.forecast[pool][t - 1] if t > 0 else 0.0
                surprise = grid_pool and prev_actual >= URGENT_MIN_MWH and prev_actual - prev_fc >= max(URGENT_MIN_MWH, URGENT_REL_JUMP * prev_fc)
                if surprise or (pool in open_urgent and pools.actual[pool][t - 1] >= URGENT_MIN_MWH):
                    event_info = open_urgent.get(pool)
                    starting = event_info is None  # first hour of the event: agents are still ramping up
                    if event_info is None:
                        event_info = {"pool": pool, "startedAt": str(hours[t - 1]), "detectedAt": str(hours[t]),
                                      "reactionMinutes": 60, "hours": 0, "peakMwh": 0.0, "clients": set(), "rescuedMwh": 0.0}
                        open_urgent[pool] = event_info
                    event_info["hours"] += 1
                    event_info["peakMwh"] = max(event_info["peakMwh"], float(prev_actual))
                    # Agents already consuming in this pool now pay the urgent price.
                    urgent_share = price_share("urgent", pool)
                    for c in commits[t]:
                        if c.pool == pool:
                            c.price_share = min(c.price_share, urgent_share)
                    able = np.array([ci for ci in elig.get(pool, []) if intraday[ci] and value[ci] >= urgent_share], dtype=int)
                    if able.size:
                        ramp = first_hour[able] if starting else 1.0
                        mws = _share(np.minimum(spare[able, k] * ramp, budget[able]), upd - committed)
                        for ci, mw in zip(able, mws):
                            if mw < MIN_ACCEPT_MW:
                                continue
                            spare[ci, k] -= mw
                            budget[ci] -= mw
                            commits[t].append(Commitment(int(ci), pool, "urgent", float(mw), urgent_share, -1))
                            event_info["clients"].add(clients[ci].id)
                    continue
                if pool in open_urgent:
                    ev = open_urgent.pop(pool)
                    ev["clients"] = sorted(ev["clients"])
                    urgent_events.append(ev)
                # Reinforcement: more surplus than committed is now expected for this hour.
                available = upd - committed
                if available >= MIN_OFFER_MWH and k > 0:
                    taken = []
                    share = price_share("reinforcement", pool)
                    able = np.array([ci for ci in elig.get(pool, []) if intraday[ci] and value[ci] >= share], dtype=int)
                    if able.size:
                        mws = _share(np.minimum(spare[able, k] * first_hour[able], budget[able]), available)  # announced for this hour
                        for ci, mw in zip(able, mws):
                            if mw < MIN_ACCEPT_MW:
                                continue
                            spare[ci, k] -= mw
                            budget[ci] -= mw
                            commits[t].append(Commitment(int(ci), pool, "reinforcement", float(mw), share, -2))
                            taken.append({"client": clients[ci].id, "mw": round(float(mw), 1)})
                    if taken:
                        offers.append({"id": len(offers), "day": f"{day:%Y-%m-%d}", "pool": pool, "kind": "reinforcement",
                                       "start": k, "end": k + 1, "mwh": float(available), "peakMw": float(available),
                                       "priceShare": share, "price": offer_price("reinforcement", pool), "accepted": taken})

            # ---- settlement of hour t
            avail = {p: float(pools.actual[p][t]) for p in pool_names}
            ordered = sorted(commits[t], key=lambda c: KIND_ORDER.index(c.kind))
            for c in ordered:
                client = clients[c.client]
                need = c.mw * reliability[c.client]  # the share of the commitment the agent actually consumes
                got = 0.0
                sources = [c.pool] + [p for p in ("Z:" + z for z in client.zones) if p != c.pool and p in avail]
                sources += [p for p in ("R:" + client.region, "BR") if p != c.pool and p in avail]
                for p in sources:
                    take = min(need - got, avail.get(p, 0.0))
                    if take > 0:
                        avail[p] -= take
                        rescued[p][t] += take
                        got += take
                    if got >= need - 1e-9:
                        break
                price = c.price_share * NORMAL_PRICE
                consumed[c.client, t] += got
                short = need - got if c.kind == "firm" else 0.0
                firm_short[c.client, t] += short
                billed[c.client, t] += price * (got + short)
                savings[c.client, t] += (NORMAL_PRICE - price) * (got + short)
                guarantee[t] += short * (NORMAL_PRICE - price)
                revenue[t] += price * got
                event[c.client, t] = True
            true_extra[:, t] = consumed[:, t] + firm_short[:, t]
            measured[:, t] = base_profile[:, t] + true_extra[:, t]

        # ---- 5. baseline estimate (same hour, last BASELINE_DAYS event-free days) for the day just settled
        for t in range(h0, h1):
            past = np.arange(t - 24, max(-1, t - 24 * (BASELINE_DAYS * 3)), -24)
            for ci in range(n_c):
                clean = [p for p in past if not event[ci, p]][:BASELINE_DAYS]
                baseline[ci, t] = measured[ci, clean].mean() if clean else clients[ci].base_mw

    for ev in open_urgent.values():
        ev["clients"] = sorted(ev["clients"])
        urgent_events.append(ev)
    return Result(hours=hours, rescued=rescued, client_consumed=consumed, client_firm_short=firm_short, client_billed=billed,
                  client_savings=savings, client_measured=measured, client_baseline=baseline, client_true_extra=true_extra,
                  guarantee_cost=guarantee, plant_revenue=revenue, offers=offers, urgent_events=urgent_events,
                  forecast_updates=updated_fc)
