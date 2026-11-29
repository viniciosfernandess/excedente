"""Download every raw input the engine needs. Idempotent: existing files are kept.

Sources (public open data):
  - ONS open data bucket (2025-2026): curtailment summary and per-plant detail, hourly load curve,
    subsystem energy balance, interchange between subsystems and with Argentina/Uruguay, half-hourly CMO,
    the daily programme (programação diária), the ONS forecast vs programme of every wind/solar plant
    (programação × previsão), the DESSEM programmed balance, turbinable spilled hydro energy, daily
    reservoir storage (EAR) and inflows (ENA), and the line, substation and capacity registries.
  - Open-Meteo Previous Runs API: archived *day-ahead* weather forecasts (what was forecast on
    D-1 for day D), so replayed forecasts only use information available at the time.

Usage: .venv/bin/python -m engine.fetch
"""

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Tuple

from .config import DATA, HISTORY_START, ONS, SIM_END, TIMEZONE, WEATHER

ONS_BUCKET = "https://ons-aws-prod-opendata.s3.amazonaws.com/dataset"
WEATHER_API = "https://previous-runs-api.open-meteo.com/v1/forecast"
WEATHER_VARS = (
    "wind_speed_100m_previous_day1",
    "wind_direction_100m_previous_day1",
    "shortwave_radiation_previous_day1",
    "temperature_2m_previous_day1",
    "cloud_cover_previous_day1",
)
# Population centres used as weather drivers of each subsystem's load.
LOAD_CITIES: Dict[str, List[Tuple[str, float, float]]] = {
    "SE": [("sao_paulo", -23.55, -46.63), ("rio_de_janeiro", -22.91, -43.20), ("belo_horizonte", -19.92, -43.94)],
    "S": [("porto_alegre", -30.03, -51.23), ("curitiba", -25.43, -49.27)],
    "NE": [("salvador", -12.97, -38.50), ("recife", -8.05, -34.90), ("fortaleza", -3.73, -38.52)],
    "N": [("belem", -1.46, -48.50), ("manaus", -3.10, -60.02), ("sao_luis", -2.53, -44.30)],
}
GRID_DEG = 0.25  # weather cells: pátio centroids snapped to a 0.25° grid
USER_AGENT = "excedente-engine/0.1"


def _download(url: str, target: Path) -> None:
    if target.exists() and target.stat().st_size > 0:
        return
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=120) as response:
        data = response.read()
    target.write_bytes(data)
    print(f"downloaded {target.name} ({len(data) / 1e6:.1f} MB)")


def _days(start: date, end: date) -> List[date]:
    return [start + timedelta(days=i) for i in range((end - start).days + 1)]


def _download_optional(url: str, target: Path) -> None:
    """Daily files the ONS sometimes skips (holidays, publication gaps): a missing day is not an error."""
    try:
        _download(url, target)
    except urllib.error.HTTPError as error:
        if error.code not in (403, 404):
            raise


def fetch_ons() -> None:
    ONS.mkdir(parents=True, exist_ok=True)
    months = [(y, m) for y in (2025, 2026) for m in range(1, 13) if not (y == 2026 and m > SIM_END.month)]
    for year, month in months:
        for source in ("EOLICA", "FOTOVOLTAICA"):
            name = f"RESTRICAO_COFF_{source}_{year}_{month:02d}.parquet"
            _download(f"{ONS_BUCKET}/restricao_coff_{source.lower()}_tm/{name}", ONS / name)
            if year == 2026:  # per-plant detail, used by the stage 01 map (scripts/export_map_data.py)
                name = f"RESTRICAO_COFF_{source}_DETAIL_{year}_{month:02d}.parquet"
                _download(f"{ONS_BUCKET}/restricao_coff_{source.lower()}_detail_tm/{name}", ONS / name)
        name = f"ENERGIA_VERTIDA_TURBINAVEL_{year}_{month:02d}.parquet"
        _download(f"{ONS_BUCKET}/energia_vertida_turbinavel_ho/{name}", ONS / "vertimento" / name)
    for year in (2025, 2026):
        for dataset, prefix in (
            ("balanco_energia_subsistema_ho", "BALANCO_ENERGIA_SUBSISTEMA"),
            ("curva-carga-ho", "CURVA_CARGA"),
            ("intercambio_nacional_ho", "INTERCAMBIO_NACIONAL"),
            ("intercambio_internacional_ho", "INTERCAMBIO_INTERNACIONAL"),
            ("cmo_tm", "CMO_SEMIHORARIO"),
            ("ear_subsistema_di", "EAR_DIARIO_SUBSISTEMA"),
            ("ena_subsistema_di", "ENA_DIARIO_SUBSISTEMA"),
        ):
            _download(f"{ONS_BUCKET}/{dataset}/{prefix}_{year}.parquet", ONS / f"{prefix}_{year}.parquet")
    _download(f"{ONS_BUCKET}/linha_transmissao/LINHA_TRANSMISSAO.parquet", ONS / "LINHA_TRANSMISSAO.parquet")
    _download(f"{ONS_BUCKET}/subestacao/SUBESTACAO.csv", ONS / "SUBESTACAO.csv")
    _download(f"{ONS_BUCKET}/capacidade-geracao/CAPACIDADE_GERACAO.csv", ONS / "CAPACIDADE_GERACAO.csv")
    # Daily files: programme, ONS forecast vs programme per plant, DESSEM balance (published from 2025-05-23).
    daily = []
    for day in _days(HISTORY_START, SIM_END):
        key = f"{day:%Y_%m_%d}"
        daily.append((f"{ONS_BUCKET}/programacao_diaria/PROGRAMACAO_DIARIA_{key}.parquet", ONS / "programacao" / f"PROGRAMACAO_DIARIA_{key}.parquet"))
        daily.append((f"{ONS_BUCKET}/programacao_x_previsao/PROGRAMACAO_X_PREVISAO_{key}.parquet", ONS / "prog_x_prev" / f"PROGRAMACAO_X_PREVISAO_{key}.parquet"))
        daily.append((f"{ONS_BUCKET}/balanco_dessem_geral/BALANCO_DESSEM_GERAL_{key}.parquet", ONS / "dessem" / f"BALANCO_DESSEM_GERAL_{key}.parquet"))
    for folder in ("programacao", "prog_x_prev", "dessem", "vertimento"):
        (ONS / folder).mkdir(exist_ok=True)
    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(lambda job: _download_optional(*job), daily))


def weather_points() -> List[Tuple[str, float, float]]:
    """Weather cells for every pátio (snapped centroids) plus the load cities."""
    conjuntos = json.loads((ONS.parent.parent / "public" / "data" / "conjuntos.json").read_text())
    cells = {}
    for c in conjuntos:
        lat = round(round(c["lat"] / GRID_DEG) * GRID_DEG, 2)
        lon = round(round(c["lon"] / GRID_DEG) * GRID_DEG, 2)
        cells[f"cell_{lat}_{lon}"] = (lat, lon)
    points = [(key, lat, lon) for key, (lat, lon) in sorted(cells.items())]
    for cities in LOAD_CITIES.values():
        points.extend(cities)
    return points


def _fetch_point(point: Tuple[str, float, float]) -> str:
    name, lat, lon = point
    query = urllib.parse.urlencode(
        {
            "latitude": lat,
            "longitude": lon,
            "hourly": ",".join(WEATHER_VARS),
            "start_date": HISTORY_START.isoformat(),
            "end_date": SIM_END.isoformat(),
            "timezone": TIMEZONE,
            "wind_speed_unit": "ms",
        }
    )
    for attempt in range(6):
        try:
            request = urllib.request.Request(f"{WEATHER_API}?{query}", headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(request, timeout=240) as response:
                result = json.loads(response.read())
            break
        except Exception as error:  # rate limit or transient network error: back off and retry
            time.sleep(30 * (attempt + 1))
            last = error
    else:
        raise RuntimeError(f"weather download failed for {name}: {last}")
    if result.get("utc_offset_seconds") != -10800:
        raise RuntimeError(f"unexpected timezone for {name}: {result.get('utc_offset_seconds')}")
    (WEATHER / f"{name}.json").write_text(json.dumps({"name": name, "lat": lat, "lon": lon, "hourly": result["hourly"]}))
    return name


IBGE = "https://servicodados.ibge.gov.br/api/v3/malhas/paises/BR?formato=application/vnd.geo%2Bjson&qualidade=minima&intrarregiao=municipio"
SIDRA = "https://apisidra.ibge.gov.br/values"


def fetch_ibge() -> None:
    """Municipal economy for the consumer agents (engine/market/clients.py): value added by sector (PIB dos
    Municípios, SIDRA table 5938: agriculture 513, industry 517, services 6575, public administration 525),
    population (table 6579) and the municipal mesh (for each municipality's position)."""
    target = DATA / "ibge"
    target.mkdir(parents=True, exist_ok=True)
    _download(IBGE, target / "municipios.geojson")
    _download(f"{SIDRA}/t/5938/n6/all/v/513,517,6575,525/p/2021", target / "pib_municipios.json")
    _download(f"{SIDRA}/t/6579/n6/all/v/9324/p/last%201", target / "populacao.json")


def fetch_weather(workers: int = 6) -> None:
    """Archived day-ahead forecasts, hourly, Brasília time, one JSON per point."""
    from concurrent.futures import as_completed

    WEATHER.mkdir(parents=True, exist_ok=True)
    pending = [p for p in weather_points() if not (WEATHER / f"{p[0]}.json").exists()]
    print(f"weather: {len(pending)} points to fetch", flush=True)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_fetch_point, p) for p in pending]
        for done, future in enumerate(as_completed(futures), start=1):
            print(f"  {done}/{len(pending)} {future.result()}", flush=True)


if __name__ == "__main__":
    fetch_ons()
    fetch_weather()
    fetch_ibge()
