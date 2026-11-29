"""Build the engine's canonical hourly tables from the raw ONS and weather files.

Everything is hourly, Brasília time, timestamp = start of the hour. ONS curtailment values are
average MW per half-hour, so energy per hour = sum(MW * 0.5) over the two half-hours.

Tables (DuckDB file data/engine/engine.duckdb):
  conjunto_meta   one row per pátio replayed in 2026 (from the stage 01/02 export)
  conjunto_hour   per pátio and hour: generation, official curtailment by reason/origin, ONS limit,
                  minutes restricted and the bottleneck text that applied
  load_hour       per subsystem and hour: load, hydro, thermal, wind, solar, interchange
  cmo_hour        per subsystem and hour: CMO (R$/MWh)
  weather_hour    per weather point and hour: archived day-ahead forecast
  prog_hour       per subsystem and hour: ONS day-ahead programme (programação diária, issued on D-1)
                  of wind, solar, hydro and thermal generation, inflexible thermal and thermal for export
  interchange_hour per pair of subsystems and hour: measured and programmed interchange (MWmed; the
                  programmed value is published from 2026 only)
  intl_hour       per country (Argentina, Uruguay) and hour: measured and programmed export (MWmed)
  ons_plan_plant  per wind/solar plant of the ONS programme and hour: the ONS forecast and the programmed
                  generation for day D (published with the D-1 programme). Forecast - programmed = the cut the
                  ONS already programmed the day before
  ons_plan_map    programme plant code -> pátio id (code suffix, then normalised name)
  spill_hour      per subsystem and hour: turbinable spilled hydro energy (water that could have generated)
  hydro_day       per subsystem and day: reservoir storage (EAR, % of max) and natural inflow (ENA, % of average)
  dessem_hour     per subsystem and hour: DESSEM programmed balance (demand = the ONS load forecast,
                  renewables), published from 2025-05-23

Usage: .venv/bin/python -m engine.prepare
"""

import json
import re
import unicodedata

import duckdb
import pandas as pd

from .config import ONS, ROOT, WEATHER, WORK

DB_PATH = WORK / "engine.duckdb"


def coff_summary(years: str) -> str:
    """DuckDB file list of the official curtailment summaries (per conjunto), never the per-plant detail files."""
    return ", ".join(f"'{ONS}/RESTRICAO_COFF_{source}_{years}_??.parquet'" for source in ("EOLICA", "FOTOVOLTAICA"))


def connect(read_only: bool = False) -> duckdb.DuckDBPyConnection:
    WORK.mkdir(parents=True, exist_ok=True)
    return duckdb.connect(str(DB_PATH), read_only=read_only)


def query_df(sql: str, params=None) -> pd.DataFrame:
    """Run a read-only query and return a DataFrame (keeps the connection open while fetching)."""
    con = connect(read_only=True)
    try:
        return con.sql(sql, params=params).df() if params else con.sql(sql).df()
    finally:
        con.close()


def build(con: duckdb.DuckDBPyConnection) -> None:
    conjuntos = json.loads((ROOT / "public" / "data" / "conjuntos.json").read_text())
    meta = [
        (c["id"], c["name"], c["source"], c["region"], c["uf"], c["lat"], c["lon"], c["capacityMw"], c["connectionPoint"], c["operator"])
        for c in conjuntos
    ]
    con.sql("""CREATE OR REPLACE TABLE conjunto_meta (id VARCHAR PRIMARY KEY, name VARCHAR, source VARCHAR, region VARCHAR,
               uf VARCHAR, lat DOUBLE, lon DOUBLE, capacity_mw DOUBLE, connection_point VARCHAR, operator VARCHAR)""")
    con.executemany("INSERT INTO conjunto_meta VALUES (?,?,?,?,?,?,?,?,?,?)", meta)

    con.sql(f"""
        CREATE OR REPLACE TABLE conjunto_hour AS
        WITH raw AS (
            SELECT id_ons AS id, din_instante AS ts30, val_geracao AS gen_mw, val_geracaolimitada AS lim_mw,
                   coalesce(val_geracaonaorealizadaapurada, 0) AS cut_mw, cod_razaorestricao AS reason,
                   cod_origemrestricao AS origin, nullif(trim(dsc_restricao), '') AS dsc,
                   coalesce(num_minutos_restricao, 0) AS minutes
            FROM read_parquet([{coff_summary('202[56]')}], union_by_name = true)
            WHERE id_ons IN (SELECT id FROM conjunto_meta)
        )
        SELECT id, date_trunc('hour', ts30) AS ts,
               sum(gen_mw) * 0.5 AS gen_mwh,
               sum(cut_mw) * 0.5 AS cut_mwh,
               sum(CASE WHEN reason = 'ENE' THEN cut_mw ELSE 0 END) * 0.5 AS cut_ene,
               sum(CASE WHEN reason IN ('CNF', 'REL') AND origin = 'SIS' THEN cut_mw ELSE 0 END) * 0.5 AS cut_grid_sis,
               sum(CASE WHEN reason IN ('CNF', 'REL') AND origin = 'LOC' THEN cut_mw ELSE 0 END) * 0.5 AS cut_grid_loc,
               sum(minutes) AS minutes_restricted,
               avg(CASE WHEN reason IS NOT NULL THEN lim_mw END) AS lim_mw,
               arg_max(dsc, cut_mw) FILTER (WHERE reason IN ('CNF', 'REL')) AS grid_dsc,
               arg_max(origin, cut_mw) FILTER (WHERE reason IN ('CNF', 'REL')) AS grid_origin
        FROM raw GROUP BY 1, 2
    """)
    con.sql("ALTER TABLE conjunto_hour ADD COLUMN potential_mwh DOUBLE")
    con.sql("UPDATE conjunto_hour SET potential_mwh = gen_mwh + cut_mwh")

    con.sql(f"""
        CREATE OR REPLACE TABLE load_hour AS
        SELECT trim(b.id_subsistema) AS subsystem, b.din_instante AS ts,
               c.val_cargaenergiahomwmed AS load_mwh,
               b.val_gerhidraulica AS hydro_mwh, b.val_gertermica AS thermal_mwh,
               b.val_gereolica AS wind_mwh, b.val_gersolar AS solar_mwh, b.val_intercambio AS interchange_mwh
        FROM read_parquet('{ONS}/BALANCO_ENERGIA_SUBSISTEMA_202[56].parquet') b
        JOIN read_parquet('{ONS}/CURVA_CARGA_202[56].parquet') c
          ON trim(c.id_subsistema) = trim(b.id_subsistema) AND c.din_instante = b.din_instante
        WHERE trim(b.id_subsistema) IN ('N', 'NE', 'SE', 'S')
    """)

    con.sql(f"""
        CREATE OR REPLACE TABLE cmo_hour AS
        SELECT trim(id_subsistema) AS subsystem, date_trunc('hour', din_instante) AS ts, avg(try_cast(val_cmo AS DOUBLE)) AS cmo
        FROM read_parquet('{ONS}/CMO_SEMIHORARIO_202[56].parquet')
        WHERE try_cast(val_cmo AS DOUBLE) IS NOT NULL
        GROUP BY 1, 2
    """)

    con.sql(f"""
        CREATE OR REPLACE TABLE prog_hour AS
        SELECT trim(id_subsistema) AS subsystem,
               date_trunc('hour', date_trunc('day', coalesce(try_cast(CAST(din_programacaodia AS VARCHAR) AS TIMESTAMP), try_strptime(CAST(din_programacaodia AS VARCHAR), '%d/%m/%Y'))) + to_minutes(CAST((CAST(num_patamar AS INTEGER) - 1) * 30 AS BIGINT))) AS ts,
               sum(CASE WHEN tip_geracao ILIKE 'E_LICA' THEN g END) / 2 AS prog_wind,
               sum(CASE WHEN tip_geracao = 'SOLAR' THEN g END) / 2 AS prog_solar,
               sum(CASE WHEN tip_geracao ILIKE 'HIDR%' THEN g END) / 2 AS prog_hydro,
               sum(CASE WHEN tip_geracao ILIKE 'T%RMICA' THEN g END) / 2 AS prog_thermal,
               sum(CASE WHEN tip_geracao ILIKE 'T%RMICA' THEN inflex END) / 2 AS prog_inflex,
               sum(CASE WHEN tip_geracao ILIKE 'T%RMICA' THEN export END) / 2 AS prog_export
        FROM (SELECT *, try_cast(replace(CAST(val_geracaoprogramada AS VARCHAR), ',', '.') AS DOUBLE) AS g,
                     try_cast(replace(CAST(val_inflexibilidade AS VARCHAR), ',', '.') AS DOUBLE) AS inflex,
                     try_cast(replace(CAST(val_exportacao AS VARCHAR), ',', '.') AS DOUBLE) AS export
              FROM read_parquet('{ONS}/programacao/PROGRAMACAO_DIARIA_*.parquet', union_by_name = true))
        WHERE trim(id_subsistema) IN ('N', 'NE', 'SE', 'S')
        GROUP BY 1, 2
    """)

    # Canonical direction per pair (as in the 2025 files); 2026 files swap origin and destination when the
    # flow reverses, so those rows are flipped back with the sign changed.
    con.sql(f"""
        CREATE OR REPLACE TABLE interchange_hour AS
        WITH raw AS (
            SELECT din_instante AS ts, trim(id_subsistema_origem) AS o, trim(id_subsistema_destino) AS d,
                   try_cast(replace(CAST(val_intercambiomwmed AS VARCHAR), ',', '.') AS DOUBLE) AS v,
                   try_cast(replace(CAST(val_intercambioprogmwmed AS VARCHAR), ',', '.') AS DOUBLE) AS vp
            FROM read_parquet('{ONS}/INTERCAMBIO_NACIONAL_202[56].parquet', union_by_name = true)
        ), canon AS (
            SELECT ts,
                   CASE WHEN (o, d) IN (('SE', 'N'), ('SE', 'NE'), ('S', 'SE'), ('NE', 'N')) THEN d ELSE o END AS src,
                   CASE WHEN (o, d) IN (('SE', 'N'), ('SE', 'NE'), ('S', 'SE'), ('NE', 'N')) THEN o ELSE d END AS dst,
                   CASE WHEN (o, d) IN (('SE', 'N'), ('SE', 'NE'), ('S', 'SE'), ('NE', 'N')) THEN -v ELSE v END AS flow_mw,
                   CASE WHEN (o, d) IN (('SE', 'N'), ('SE', 'NE'), ('S', 'SE'), ('NE', 'N')) THEN -vp ELSE vp END AS flow_prog_mw
            FROM raw
        )
        -- flow_prog_mw: the ONS programmed flow (published from 2026 only; null in 2025)
        SELECT ts, src, dst, avg(flow_mw) AS flow_mw, avg(flow_prog_mw) AS flow_prog_mw FROM canon GROUP BY 1, 2, 3
    """)

    num = lambda col: f"try_cast(replace(CAST({col} AS VARCHAR), ',', '.') AS DOUBLE)"
    con.sql(f"""
        CREATE OR REPLACE TABLE intl_hour AS
        SELECT din_instante AS ts, trim(nom_paisdestino) AS country,
               avg({num('val_intercambiomwmed')}) AS flow_mw, avg({num('val_intercambioprogmwmed')}) AS flow_prog_mw
        FROM read_parquet('{ONS}/INTERCAMBIO_INTERNACIONAL_202[56].parquet', union_by_name = true) GROUP BY 1, 2
    """)
    con.sql(f"""
        CREATE OR REPLACE TABLE ons_plan_plant AS
        SELECT trim(cod_usinapdp) AS plant,
               date_trunc('hour', strptime(CAST(dat_programacao AS VARCHAR), '%Y%m%d') + to_minutes(CAST((CAST(num_patamar AS INTEGER) - 1) * 30 AS BIGINT))) AS ts,
               any_value(trim(nom_usinapdp)) AS name,
               sum({num('val_previsao')}) / 2 AS ons_fc, sum({num('val_programado')}) / 2 AS ons_prog
        FROM read_parquet('{ONS}/prog_x_prev/*.parquet', union_by_name = true) GROUP BY 1, 2
    """)
    plants = con.sql("SELECT plant, any_value(name) AS name FROM ons_plan_plant GROUP BY 1").df()
    ids = con.sql("SELECT id, name FROM conjunto_meta").df()
    mapping = pd.DataFrame({"plant": plants["plant"], "id": [match_plant(p, n, ids) for p, n in zip(plants["plant"], plants["name"])]})
    con.register("map_df", mapping)
    con.sql("CREATE OR REPLACE TABLE ons_plan_map AS SELECT * FROM map_df")
    con.unregister("map_df")
    con.sql(f"""
        CREATE OR REPLACE TABLE spill_hour AS
        SELECT trim(id_subsistema) AS subsystem, din_instante AS ts, sum({num('val_energiavertidaturbinavel')}) AS spill_mwh
        FROM read_parquet('{ONS}/vertimento/*.parquet', union_by_name = true) GROUP BY 1, 2
    """)
    con.sql(f"""
        CREATE OR REPLACE TABLE hydro_day AS
        SELECT e.subsystem, e.day, e.ear_pct, n.ena_pct FROM
          (SELECT trim(id_subsistema) AS subsystem, CAST(ear_data AS DATE) AS day, avg({num('ear_verif_subsistema_percentual')}) AS ear_pct
           FROM read_parquet('{ONS}/EAR_DIARIO_SUBSISTEMA_202[56].parquet') GROUP BY 1, 2) e
          LEFT JOIN
          (SELECT trim(id_subsistema) AS subsystem, CAST(ena_data AS DATE) AS day, avg({num('ena_bruta_regiao_percentualmlt')}) AS ena_pct
           FROM read_parquet('{ONS}/ENA_DIARIO_SUBSISTEMA_202[56].parquet') GROUP BY 1, 2) n
          USING (subsystem, day)
    """)
    con.sql(f"""
        CREATE OR REPLACE TABLE dessem_hour AS
        SELECT trim(cod_subsistema) AS subsystem,
               date_trunc('hour', CAST(din_programacaodia AS TIMESTAMP) + to_minutes(CAST((CAST(num_patamar AS INTEGER) - 1) * 30 AS BIGINT))) AS ts,
               avg({num('val_demanda')}) AS demand_mw, avg({num('val_geracao_renovavel')}) AS renewable_mw
        FROM read_parquet('{ONS}/dessem/*.parquet', union_by_name = true)
        WHERE trim(cod_subsistema) IN ('N', 'NE', 'SE', 'S') GROUP BY 1, 2
    """)

    frames = []
    for path in sorted(WEATHER.glob("*.json")):
        payload = json.loads(path.read_text())
        h = payload["hourly"]
        frames.append(
            pd.DataFrame(
                {
                    "point": payload["name"],
                    "ts": pd.to_datetime(h["time"]),
                    "wind_ms": h["wind_speed_100m_previous_day1"],
                    "wind_dir": h["wind_direction_100m_previous_day1"],
                    "radiation": h["shortwave_radiation_previous_day1"],
                    "temperature": h["temperature_2m_previous_day1"],
                    "cloud": h["cloud_cover_previous_day1"],
                }
            )
        )
    weather = pd.concat(frames) if frames else pd.DataFrame(
        {"point": pd.Series(dtype=str), "ts": pd.Series(dtype="datetime64[ns]"),
         **{c: pd.Series(dtype=float) for c in ("wind_ms", "wind_dir", "radiation", "temperature", "cloud")}}
    )
    con.register("weather_df", weather)
    con.sql("CREATE OR REPLACE TABLE weather_hour AS SELECT * FROM weather_df")
    con.unregister("weather_df")


def _norm(name: str) -> str:
    text = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    text = re.sub(r"\b(cje|cjf|cjs|cj|conj|conjunto|eolico|solar)\b", " ", text)
    text = re.sub(r"\bexp\b", "expansao", text)
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


def match_plant(code: str, name: str, ids: pd.DataFrame):
    """Pátio of a programme plant: our ids are CJU_<UF><code>, programme codes <2 letters><code>; else by name."""
    by_code = ids[ids["id"].str[6:] == code[2:]]
    if len(by_code) == 1:
        return by_code["id"].iloc[0]
    by_name = ids[ids["name"].map(_norm) == _norm(name)]
    return by_name["id"].iloc[0] if len(by_name) == 1 else None


def report(con: duckdb.DuckDBPyConnection) -> dict:
    """Data quality report: coverage and reconciliation with the official 2026 total."""
    q = lambda sql: con.sql(sql).fetchone()
    official_2026 = q(f"""SELECT sum(val_geracaonaorealizadaapurada) * 0.5 / 1e6
                         FROM read_parquet([{coff_summary('2026')}], union_by_name = true)
                         WHERE din_instante < '2026-11-01'""")[0]
    engine_2026 = q("SELECT sum(cut_mwh) / 1e6 FROM conjunto_hour WHERE ts >= '2026-01-01' AND ts < '2026-11-01'")[0]
    weather_points, weather_hours, weather_nulls = q(
        "SELECT count(DISTINCT point), count(DISTINCT ts), count(*) FILTER (WHERE wind_ms IS NULL OR radiation IS NULL) FROM weather_hour"
    )
    load_hours, load_min, load_max = q("SELECT count(DISTINCT ts), min(ts), max(ts) FROM load_hour")
    result = {
        "curtailment2026TwhOfficial": round(official_2026, 4),
        "curtailment2026TwhEngine": round(engine_2026, 4),
        "curtailment2025TwhEngine": round(q("SELECT sum(cut_mwh) / 1e6 FROM conjunto_hour WHERE ts < '2026-01-01'")[0], 4),
        "conjuntos": q("SELECT count(*) FROM conjunto_meta")[0],
        "conjuntosWith2025History": q("SELECT count(DISTINCT id) FROM conjunto_hour WHERE ts < '2026-01-01'")[0],
        "weatherPoints": weather_points,
        "weatherHours": weather_hours,
        "weatherMissingValues": weather_nulls,
        "loadHours": load_hours,
        "loadRange": [str(load_min), str(load_max)],
        "onsPlanPlants": q("SELECT count(*) FROM ons_plan_map")[0],
        "onsPlanPlantsMatched": q("SELECT count(id) FROM ons_plan_map")[0],
        "onsPlanEnergyMatchedShare": round(q("""SELECT sum(ons_fc) FILTER (WHERE m.id IS NOT NULL) / sum(ons_fc)
                                              FROM ons_plan_plant p JOIN ons_plan_map m USING (plant)""")[0], 4),
    }
    return result


if __name__ == "__main__":
    con = connect()
    build(con)
    print(json.dumps(report(con), indent=2))
