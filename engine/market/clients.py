"""Consumer agents built from real data: who could absorb surplus energy, where, when and up to what price.

The flexible demand of each region comes from public data, not from an acceptance rate:

  1. Load of each subsystem: the ONS measured load of 2025 (engine/panel.py), average MW.
  2. Split by consumer class with the national shares of the EPE electricity yearbook (industrial, commercial,
     rural, public services); residential load is left out (not addressed by this market).
  3. Spread over the municipalities of the subsystem in proportion to the matching IBGE municipal value added
     of 2021, the latest municipal year (industry, services, agriculture) or population (public services, mostly water pumping).
  4. A flexible share per sector, from demand-response studies: how much of that load can move to the hours of
     surplus, with what notice, for how many hours a day and up to what price (its value of the energy).
  5. Adoption programme (a scenario, stated as such): the operator recruits and trains consumers where the surplus
     is and they adapt, adding flexible equipment (water and thermal storage, hybrid boilers, larger pumps) and
     moving shifts into the solar block. ADOPTION scales the technical potential per subsystem and shiftable loads
     run at least SOLAR_BLOCK_HOURS a day. The values are calibrated so the 2026 replay sells about half of the
     surplus: the size of flexible demand that result needs is an assumption shown on the screens.
  6. Announced new loads made for cheap clean energy (green hydrogen hubs, storage, electric fleets), clearly
     labelled as simulated projects.
  7. Loads beside the plants (simulated): storage, electrolysers and data centers built on the plants' side of the
     bottlenecks, where 2025 had local grid curtailment (known before the replay), sized on that curtailment.

Agents are aggregated per sector and 1.5° cell (about 160 km) inside each subsystem and anchored at the nearest
ONS substation. Their decisions are rules (engine/market/simulate.py): price at or below their value, hour inside
their window, notice they can handle, daily energy budget not used up, and being on the right side of a locked
bottleneck. Each day also has its own room to shift (`day_availability`): shiftable industry stops on Sundays and
holidays and runs half on Saturdays, irrigation needs little water in the rainy season of its region, and any agent
can have a day without room (maintenance or a full production day, seeded draw). Agents that react within the day
need some minutes to ramp up (`reaction_min`), so they use only part of the first hour of a last-minute offer.
Names are descriptions of the cluster; no real company is represented.
"""

import json
from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from ..config import DATA, ONS
from ..grid import GridMap
from ..panel import load_panel
from .prices import NORMAL_PRICE

# National consumption shares by class (EPE, Anuário Estatístico de Energia Elétrica, base year 2024, rounded).
CLASS_SHARE = {"industrial": 0.36, "commercial": 0.17, "rural": 0.07, "public": 0.08}
PARTICIPATION = 1.0  # with the adoption programme the whole technical potential of each sector joins
# Flexible capacity per unit of technical potential after the adoption programme (calibrated scenario, see above).
ADOPTION = {"NE": 3.0, "N": 1.0, "SE": 1.0, "S": 1.0}
SOLAR_BLOCK_HOURS = 10  # adapted loads run across the solar block (07–17h), where 80% of the surplus falls
PLANT_SIDE_SHARE = 0.4  # loads beside the plants, as a share of the mean local curtailment of 2025 in its hours
PLANT_SIDE_MIN_MW = 20.0
CELL_DEG = 1.5
MIN_AGENT_MW = 3.0
BASE_OVER_FLEX = 1.2  # normal load of the metered flexible equipment, relative to its extra capacity
ALL_HOURS = [1] * 24
DAYTIME_SHIFT = [1 if 6 <= h < 22 else 0 for h in range(24)]
NIGHT = [1 if h >= 22 or h < 6 else 0 for h in range(24)]


@dataclass(frozen=True)
class Sector:
    label: str
    source: str  # consumer class it comes from
    weight: str  # IBGE series that spreads it over municipalities
    flex_share: float  # flexible share of the class load (technical potential)
    value_brl: float  # highest price it pays for the extra energy (R$/MWh): the value of shifting
    notice: str  # "day-ahead" (needs the offer the day before) or "intraday" (can react within the hour)
    daily_hours: float  # hours a day it can run the flexible load at full power
    hours: List[int]
    reliability: float  # share of an accepted commitment it actually consumes
    reaction_min: int  # minutes to ramp the flexible load up after a last-minute offer
    rest_days: bool  # stops on Sundays and holidays and runs half on Saturdays


SECTORS: Dict[str, Sector] = {
    "irrigation": Sector("Irrigação agrícola", "rural", "agro", 0.30, 160, "intraday", 10, ALL_HOURS, 0.95, 50, False),
    "pumping": Sector("Bombeamento de água e saneamento", "public", "population", 0.35, 150, "intraday", 8, ALL_HOURS, 0.95, 40, False),
    "boilers": Sector("Caldeiras elétricas na indústria", "industrial", "industry", 0.03, 120, "intraday", 16, ALL_HOURS, 0.97, 15, True),
    "industry": Sector("Indústria com turno deslocável", "industrial", "industry", 0.04, 140, "day-ahead", 8, DAYTIME_SHIFT, 0.95, 120, True),
    "cold": Sector("Frigoríficos e câmaras frias", "commercial", "services", 0.05, 170, "intraday", 6, ALL_HOURS, 0.95, 20, False),
    "datacenter": Sector("Data centers com carga ajustável", "commercial", "services", 0.02, 160, "day-ahead", 24, ALL_HOURS, 0.98, 60, False),
}
# Announced loads made for cheap clean energy (simulated projects):
# sector, label, UF, lat, lon, MW, value, notice, hours/day, hours, reaction minutes.
NEW_LOADS = [
    ("h2", "Hidrogênio verde · polo do Pecém", "CE", -3.53, -38.81, 300, 110, "intraday", 20, ALL_HOURS, 15),
    ("h2", "Hidrogênio verde · polo de Suape", "PE", -8.39, -34.97, 150, 110, "intraday", 20, ALL_HOURS, 15),
    ("h2", "Hidrogênio verde · Porto do Açu", "RJ", -21.83, -41.00, 150, 110, "intraday", 20, ALL_HOURS, 15),
    ("battery", "Baterias de armazenamento · Bahia", "BA", -12.25, -40.50, 100, 80, "intraday", 4, ALL_HOURS, 5),
    ("battery", "Baterias de armazenamento · Rio Grande do Norte", "RN", -5.80, -36.50, 100, 80, "intraday", 4, ALL_HOURS, 5),
    ("battery", "Baterias de armazenamento · Piauí", "PI", -7.40, -41.40, 80, 80, "intraday", 4, ALL_HOURS, 5),
    ("fleet", "Recarga de frotas elétricas · São Paulo", "SP", -23.55, -46.63, 80, 180, "intraday", 6, NIGHT, 30),
    ("fleet", "Recarga de frotas elétricas · Rio de Janeiro", "RJ", -22.90, -43.20, 40, 180, "intraday", 6, NIGHT, 30),
]
# Rainy months of each subsystem (little irrigation water needed): general climate pattern of the regions.
RAINY_MONTHS = {"NE": (2, 3, 4, 5), "SE": (11, 12, 1, 2, 3), "N": (1, 2, 3, 4, 5), "S": ()}
RAINY_IRRIGATION = 0.4  # irrigation room in the rainy season, relative to the dry season
INCIDENT_RATE = 0.05  # share of agent-days without room (maintenance, full production day)
SUBSYSTEM_OF_UF = {
    **{uf: "N" for uf in ("AM", "PA", "AP", "TO", "MA", "RR")},
    **{uf: "NE" for uf in ("PI", "CE", "RN", "PB", "PE", "AL", "SE", "BA")},
    **{uf: "SE" for uf in ("SP", "RJ", "MG", "ES", "GO", "DF", "MT", "MS", "AC", "RO")},
    **{uf: "S" for uf in ("PR", "SC", "RS")},
}
UF_OF_CODE = {"11": "RO", "12": "AC", "13": "AM", "14": "RR", "15": "PA", "16": "AP", "17": "TO", "21": "MA", "22": "PI",
              "23": "CE", "24": "RN", "25": "PB", "26": "PE", "27": "AL", "28": "SE", "29": "BA", "31": "MG", "32": "ES",
              "33": "RJ", "35": "SP", "41": "PR", "42": "SC", "43": "RS", "50": "MS", "51": "MT", "52": "GO", "53": "DF"}
VA_VARIABLE = {"513": "agro", "517": "industry", "6575": "services"}


@dataclass
class AutoRule:
    """Accept urgent offers automatically when the price is at or below max_price (share of the normal price), up to max_mw."""

    max_price: float
    max_mw: float


@dataclass
class Client:
    id: str
    name: str
    kind: str
    kind_label: str
    substation: str
    uf: str
    region: str
    lat: float
    lon: float
    base_mw: float  # normal consumption of the metered flexible equipment (not discounted)
    flex_mw: float  # extra consumption it can switch on when energy is cheap
    price_cap_share: float  # highest price it accepts, as a share of the normal price
    reliability: float  # share of an accepted commitment it actually consumes
    intraday: bool  # reacts within the hour (reinforcements, urgent offers); otherwise needs the day-ahead offer
    auto: Optional[AutoRule]
    daily_hours: float  # hours a day it can run the flexible load at full power
    hours: List[int]  # 24 flags: hours of the day it can take extra energy
    municipalities: int  # municipalities aggregated in the agent (0 for an announced project)
    source: str  # where its size comes from
    reaction_min: int  # minutes to ramp the flexible load up after a last-minute offer
    rest_days: bool  # stops on Sundays and holidays and runs half on Saturdays
    zones: List[str] = field(default_factory=list)  # bottleneck zones it sits behind (updated monthly)

    def to_json(self) -> Dict:
        data = asdict(self)
        data["auto"] = asdict(self.auto) if self.auto else None
        return data


def substations() -> pd.DataFrame:
    frame = pd.read_csv(ONS / "SUBESTACAO.csv", sep=";")
    frame = frame.dropna(subset=["val_latitude", "val_longitude"])
    frame = frame.drop_duplicates("id_subestacao")
    frame["region"] = frame["id_subsistema"].str.strip()
    return frame


def municipalities() -> pd.DataFrame:
    """IBGE municipalities: position (mean of the mesh vertices), UF, subsystem, value added by sector, population."""
    ibge = DATA / "ibge"
    rows = []
    for feature in json.loads((ibge / "municipios.geojson").read_text())["features"]:
        geometry = feature["geometry"]
        outer = [geometry["coordinates"][0]] if geometry["type"] == "Polygon" else [poly[0] for poly in geometry["coordinates"]]
        points = np.concatenate([np.asarray(ring, dtype=float) for ring in outer])
        rows.append({"code": feature["properties"]["codarea"], "lon": float(points[:, 0].mean()), "lat": float(points[:, 1].mean())})
    frame = pd.DataFrame(rows)
    va = pd.DataFrame(json.loads((ibge / "pib_municipios.json").read_text())[1:])
    va = va[va["D2C"].isin(VA_VARIABLE)].assign(V=lambda d: pd.to_numeric(d["V"], errors="coerce"))
    va = va.pivot_table(index="D1C", columns="D2C", values="V", aggfunc="sum").rename(columns=VA_VARIABLE)
    pop = pd.DataFrame(json.loads((ibge / "populacao.json").read_text())[1:])
    pop = pop.assign(population=pd.to_numeric(pop["V"], errors="coerce")).set_index("D1C")["population"]
    frame = frame.join(va, on="code").join(pop, on="code").fillna(0.0)
    frame["uf"] = frame["code"].str[:2].map(UF_OF_CODE)
    frame["region"] = frame["uf"].map(SUBSYSTEM_OF_UF)
    return frame.dropna(subset=["region"])


def subsystem_load_mw() -> Dict[str, float]:
    """Average measured load of 2025 per subsystem (MW)."""
    load = load_panel()
    load = load[(load["ts"] >= "2025-01-01") & (load["ts"] < "2026-01-01")]
    return load.groupby("subsystem")["load_mwh"].mean().to_dict()


def _anchor(subs: pd.DataFrame, region: str, lat: float, lon: float) -> pd.Series:
    cands = subs[subs["region"] == region]
    d = (cands["val_latitude"] - lat) ** 2 + ((cands["val_longitude"] - lon) * np.cos(np.radians(lat))) ** 2
    return cands.loc[d.idxmin()]


def plant_side_loads() -> List[tuple]:
    """Simulated loads built beside the plants that had local grid curtailment in 2025, one per 1.5° cell."""
    from ..prepare import query_df

    cut = query_df("""
        SELECT m.id, m.region, m.uf, m.lat, m.lon, avg(h.cut_grid_loc) AS mw
        FROM conjunto_hour h JOIN conjunto_meta m USING (id)
        WHERE h.ts >= '2025-01-01' AND h.ts < '2026-01-01' AND h.cut_grid_loc > 0
        GROUP BY 1, 2, 3, 4, 5""")
    cut["cell"] = (cut["lat"] // CELL_DEG).astype(int).astype(str) + "_" + (cut["lon"] // CELL_DEG).astype(int).astype(str)
    out = []
    for _, cell in cut.groupby(["region", "cell"]):
        mw = PLANT_SIDE_SHARE * float(cell["mw"].sum())
        if mw < PLANT_SIDE_MIN_MW:
            continue
        top = cell.loc[cell["mw"].idxmax()]
        lat, lon = float(np.average(cell["lat"], weights=cell["mw"])), float(np.average(cell["lon"], weights=cell["mw"]))
        out.append(("plantside", "Carga junto aos parques · baterias, eletrolisador, data center", top["region"], lat, lon, mw, mw * 0.05,
                    100, "intraday", 12, ALL_HOURS, 0.97, 0, "corte local de 2025 dos parques vizinhos (ONS) · projeto simulado",
                    top["uf"], 10, False))
    return out


def generate_clients(grid: Optional[GridMap] = None) -> List[Client]:
    """The consumer agents of the whole country (grid is kept for the call sites; zones are assigned monthly)."""
    towns = municipalities()
    load = subsystem_load_mw()
    subs = substations()
    agents = []
    for kind, sector in SECTORS.items():
        for region, part in towns.groupby("region"):
            weight = part[sector.weight]
            if weight.sum() <= 0:
                continue
            flex = load[region] * CLASS_SHARE[sector.source] * sector.flex_share * PARTICIPATION * ADOPTION[region] * weight / weight.sum()
            daily = max(sector.daily_hours, SOLAR_BLOCK_HOURS)
            cells = part.assign(flex=flex, cell=(part["lat"] // CELL_DEG).astype(int).astype(str) + "_" + (part["lon"] // CELL_DEG).astype(int).astype(str))
            for _, cell in cells.groupby("cell"):
                total = float(cell["flex"].sum())
                if total < MIN_AGENT_MW:
                    continue
                lat = float(np.average(cell["lat"], weights=cell["flex"]))
                lon = float(np.average(cell["lon"], weights=cell["flex"]))
                # The metered load is the flexible equipment itself (pumps, boilers, cold rooms...), not the whole site.
                agents.append((kind, sector.label, region, lat, lon, total, total * BASE_OVER_FLEX, sector.value_brl, sector.notice,
                               daily, sector.hours, sector.reliability, int(len(cell)),
                               f"carga ONS 2025 × classe {sector.source} (EPE) × {sector.weight} municipal (IBGE) × programa de adesão",
                               cell.loc[cell["flex"].idxmax(), "uf"], sector.reaction_min, sector.rest_days))
    for kind, label, uf, lat, lon, mw, value, notice, daily, hours, reaction in NEW_LOADS:
        agents.append((kind, label, SUBSYSTEM_OF_UF[uf], lat, lon, mw * PARTICIPATION, mw * 0.05, value, notice, daily, hours, 0.97, 0,
                       "projeto anunciado (simulado)", uf, reaction, False))
    agents += plant_side_loads()
    clients = []
    for i, (kind, label, region, lat, lon, flex, base, value, notice, daily, hours, reliability, towns_n, source, uf, reaction, rest) in enumerate(
            sorted(agents, key=lambda a: -a[5]), start=1):
        sub = _anchor(subs, region, lat, lon)
        share = value / NORMAL_PRICE
        intraday = notice == "intraday"
        clients.append(Client(
            id=f"C{i:03d}", name=f"{label} · região de {str(sub['nom_subestacao']).title()} ({uf})", kind=kind, kind_label=label,
            substation=str(sub["nom_subestacao"]).title(), uf=uf, region=region, lat=round(lat, 4), lon=round(lon, 4),
            base_mw=round(base, 1), flex_mw=round(flex, 1), price_cap_share=round(share, 3), reliability=reliability,
            intraday=intraday, auto=AutoRule(max_price=round(share, 3), max_mw=round(flex, 1)) if intraday else None,
            daily_hours=daily, hours=hours, municipalities=towns_n, source=source, reaction_min=reaction, rest_days=rest))
    return clients


def day_availability(clients: List[Client], day: pd.Timestamp, holiday: bool, rng: np.random.Generator) -> np.ndarray:
    """Share of each agent's flexible room available on this day: calendar, rainy season, incidents."""
    rest = day.dayofweek == 6 or holiday
    out = np.ones(len(clients))
    for i, c in enumerate(clients):
        if c.rest_days:
            out[i] = 0.0 if rest else 0.5 if day.dayofweek == 5 else 1.0
        if c.kind == "irrigation" and day.month in RAINY_MONTHS[c.region]:
            out[i] *= RAINY_IRRIGATION
    out[rng.random(len(clients)) < INCIDENT_RATE] = 0.0
    return out


def assign_zones(clients: List[Client], grid: GridMap) -> None:
    for client in clients:
        client.zones = grid.zones_for_point(client.lat, client.lon, client.region)

