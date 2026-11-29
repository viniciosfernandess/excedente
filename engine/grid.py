"""Electrical map: bottlenecks, zones and which clients can absorb which surplus.

Three pools of surplus exist every hour:
  national   ENE curtailment (too much energy in the whole system): any client in Brazil helps
  regional   CNF/REL curtailment of origin SIS (limits between subsystems): clients of that subsystem
  zone       CNF/REL curtailment of origin LOC (a local bottleneck): only clients behind that bottleneck

A zone is built from the official ONS restriction texts: every pátio whose local grid curtailment
was mostly attributed to the same bottleneck belongs to that bottleneck's zone. The map is built
*as of* a date (only history before it), so the replay never uses future restrictions. Line names
in the texts are matched to the ONS transmission line registry to show the line's capacity.

Baseline reader (no AI yet): text normalisation + rules. The "restriction reader" intelligence
(an LLM, later) will replace `bottleneck_key` and the line matching.
"""

import hashlib
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime
from typing import Dict, List, Optional, Tuple

import pandas as pd

from .config import ONS
from .prepare import connect

# Consumers within this distance of a bottleneck (and in the same subsystem) are taken as connected on the plants'
# side of the congested line, so they can absorb the trapped energy. Without the connection point of each consumer,
# a 250 km area stands for the region electrically before the lock (the substation-level map is a later refinement).
ZONE_REACH_KM = 250.0


def _plain(text: Optional[str]) -> str:
    if not text:
        return ""
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"\s+", " ", text.upper()).strip()


def bottleneck_key(description: str) -> str:
    """Stable key of a bottleneck from an ONS restriction text."""
    text = _plain(description)
    text = re.sub(r"^CONTROLE DE INEQUACAO:\s*", "", text)
    text = re.split(r"\s+CONFORME\s+|\s+\(|\s+-\s+C\d|\s+C\d\s*\(", text)[0]
    return text.strip(" .,-")


def line_name(key: str) -> Optional[str]:
    match = re.search(r"LTS?\s+(\d+)\s*KV\s+([A-Z0-9 ]+?)\s*/\s*([A-Z0-9 ]+?)(?:\s+-|\s+C\d|$|,)", key)
    if not match:
        return None
    def pretty(name: str) -> str:
        return " ".join(w if re.fullmatch(r"[IVX]+", w) else w.capitalize() if w not in ("DE", "DO", "DA", "DOS", "DAS") else w.lower() for w in name.split())

    return f"LT {match.group(1)} kV {pretty(match.group(2).strip())} / {pretty(match.group(3).strip())}"


def zone_id(key: str) -> str:
    """Stable id of a bottleneck zone, independent of the date the map is built."""
    return "Z" + hashlib.md5(key.encode()).hexdigest()[:6]


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(a))


@dataclass
class Zone:
    id: str
    key: str
    region: str
    conjuntos: List[str]
    lat: float
    lon: float
    radius_km: float
    cut_mwh: float
    line: Optional[str] = None
    line_capacity_a: Optional[float] = None
    line_kv: Optional[float] = None
    line_endpoints: List[Tuple[float, float]] = field(default_factory=list)


@dataclass
class GridMap:
    as_of: datetime
    zones: Dict[str, Zone]
    zone_of: Dict[str, str]  # conjunto -> zone id (only pátios with local bottleneck history)
    region_of: Dict[str, str]  # conjunto -> subsystem

    def zones_for_point(self, lat: float, lon: float, region: str) -> List[str]:
        out = []
        for zone in self.zones.values():
            if zone.region == region and haversine_km(lat, lon, zone.lat, zone.lon) <= max(zone.radius_km, ZONE_REACH_KM):
                out.append(zone.id)
        return out


def _line_registry() -> pd.DataFrame:
    con = connect(read_only=True)
    lines = con.sql(f"""
        SELECT nom_subestacao_de AS de, nom_subestacao_para AS para, val_niveltensao_kv AS kv,
               val_capacoperlongasemlimit AS capacity_a
        FROM read_parquet('{ONS}/LINHA_TRANSMISSAO.parquet') WHERE dat_desativacao IS NULL
    """).df()
    subs = con.sql(f"""SELECT nom_subestacao AS name, avg(val_latitude) AS lat, avg(val_longitude) AS lon
                       FROM read_csv('{ONS}/SUBESTACAO.csv', delim=';', header=true) GROUP BY 1""").df()
    con.close()
    lines["de_n"] = lines["de"].map(_plain)
    lines["para_n"] = lines["para"].map(_plain)
    subs["name_n"] = subs["name"].map(_plain)
    lines = lines.merge(subs[["name_n", "lat", "lon"]].rename(columns={"name_n": "de_n", "lat": "de_lat", "lon": "de_lon"}), on="de_n", how="left")
    lines = lines.merge(subs[["name_n", "lat", "lon"]].rename(columns={"name_n": "para_n", "lat": "para_lat", "lon": "para_lon"}), on="para_n", how="left")
    return lines


def _match_line(zone: Zone, lines: pd.DataFrame) -> None:
    if not zone.line:
        return
    m = re.match(r"LT (\d+) kV (.+) / (.+)", zone.line)
    if not m:
        return
    kv, a, b = float(m.group(1)), _plain(m.group(2)), _plain(m.group(3))
    hit = lines[(lines["kv"] == kv) & (((lines["de_n"] == a) & (lines["para_n"] == b)) | ((lines["de_n"] == b) & (lines["para_n"] == a)))]
    if hit.empty:
        return
    row = hit.iloc[0]
    zone.line_kv = kv
    zone.line_capacity_a = float(row["capacity_a"]) if pd.notna(row["capacity_a"]) else None
    zone.line_endpoints = [
        (float(row[f"{side}_lat"]), float(row[f"{side}_lon"])) for side in ("de", "para") if pd.notna(row[f"{side}_lat"])
    ]


def build_grid_map(as_of: datetime, min_share: float = 0.5) -> GridMap:
    con = connect(read_only=True)
    meta = con.sql("SELECT id, region, lat, lon FROM conjunto_meta").df()
    hist = con.sql(
        "SELECT id, grid_dsc, sum(cut_grid_loc) AS mwh FROM conjunto_hour WHERE ts < ? AND cut_grid_loc > 0 AND grid_dsc IS NOT NULL GROUP BY 1, 2",
        params=[as_of],
    ).df()
    con.close()
    hist["key"] = hist["grid_dsc"].map(bottleneck_key)
    by_key = hist.groupby(["id", "key"])["mwh"].sum().reset_index()
    total = by_key.groupby("id")["mwh"].transform("sum")
    by_key["share"] = by_key["mwh"] / total
    dominant = by_key.sort_values("mwh", ascending=False).drop_duplicates("id")
    dominant = dominant[dominant["share"] >= min_share]

    pos = meta.set_index("id")
    lines = _line_registry()
    zones: Dict[str, Zone] = {}
    zone_of: Dict[str, str] = {}
    ranked = dominant.groupby("key")["mwh"].sum().sort_values(ascending=False)
    for key, mwh in ranked.items():
        members = dominant[dominant["key"] == key]["id"].tolist()
        lat = float(pos.loc[members, "lat"].mean())
        lon = float(pos.loc[members, "lon"].mean())
        radius = max([haversine_km(lat, lon, pos.at[m, "lat"], pos.at[m, "lon"]) for m in members] + [25.0])
        region = pos.loc[members, "region"].mode().iat[0]
        zone = Zone(id=zone_id(key), key=key, region=region, conjuntos=members, lat=lat, lon=lon,
                    radius_km=radius, cut_mwh=float(mwh), line=line_name(key))
        _match_line(zone, lines)
        zones[zone.id] = zone
        for m in members:
            zone_of[m] = zone.id
    return GridMap(as_of=as_of, zones=zones, zone_of=zone_of, region_of=dict(zip(meta["id"], meta["region"])))
