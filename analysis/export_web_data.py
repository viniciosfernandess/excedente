"""Export plant and conjunto curtailment data (Jan–Oct 2026) as JSON for the web app.

Sources (public, open data):
  - ONS constrained-off summary (per conjunto, 30 min) and detail (per plant, 30 min)
  - ANEEL SIGA plant registry (coordinates, municipality, capacity)

Outputs (public/data):
  - plants.json     one entry per plant (estimated curtailment, see below)
  - conjuntos.json  one entry per ONS dispatch unit (official curtailment)
  - summary.json    national totals, by region, state, month and reason (official)
  - states.json     Brazilian state outlines (IBGE malhas API, data/ibge/br_uf.geojson)

Energy: ONS values are average MW per 30-minute interval, so MWh = MW * 0.5.
Plant curtailment is an estimate: during the intervals in which the plant's conjunto
was restricted, max(reference generation - verified generation, 0). The reason of the
conjunto's restriction in that interval is attributed to the plant.
Official curtailment (val_geracaonaorealizadaapurada) exists only per conjunto.
"""

import json
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List

import duckdb

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OUT = ROOT / "public" / "data"
HALF_HOUR_H = 0.5
MONTHS = 10
REASONS = ("ENE", "CNF", "REL")
CUT_THRESHOLD_MW = 0.01
IBGE_UF = {
    "11": ("RO", "Rondônia"), "12": ("AC", "Acre"), "13": ("AM", "Amazonas"), "14": ("RR", "Roraima"),
    "15": ("PA", "Pará"), "16": ("AP", "Amapá"), "17": ("TO", "Tocantins"), "21": ("MA", "Maranhão"),
    "22": ("PI", "Piauí"), "23": ("CE", "Ceará"), "24": ("RN", "Rio Grande do Norte"), "25": ("PB", "Paraíba"),
    "26": ("PE", "Pernambuco"), "27": ("AL", "Alagoas"), "28": ("SE", "Sergipe"), "29": ("BA", "Bahia"),
    "31": ("MG", "Minas Gerais"), "32": ("ES", "Espírito Santo"), "33": ("RJ", "Rio de Janeiro"),
    "35": ("SP", "São Paulo"), "41": ("PR", "Paraná"), "42": ("SC", "Santa Catarina"),
    "43": ("RS", "Rio Grande do Sul"), "50": ("MS", "Mato Grosso do Sul"), "51": ("MT", "Mato Grosso"),
    "52": ("GO", "Goiás"), "53": ("DF", "Distrito Federal"),
}


def r1(value: Any) -> float:
    return round(float(value or 0), 1)


def setup(con: duckdb.DuckDBPyConnection) -> None:
    con.sql(f"""
        CREATE VIEW summary AS
        SELECT *, CASE WHEN filename LIKE '%EOLICA%' THEN 'eolica' ELSE 'solar' END AS fonte
        FROM read_parquet('{DATA}/ons/RESTRICAO_COFF_*_2026_??.parquet', filename = true, union_by_name = true)
        WHERE filename NOT LIKE '%DETAIL%'
    """)
    con.sql(f"""
        CREATE VIEW detail AS
        SELECT *, coalesce(id_ons_conjuntousina, id_ons) AS id_conjunto,
               CASE WHEN filename LIKE '%EOLICA%' THEN 'eolica' ELSE 'solar' END AS fonte
        FROM read_parquet('{DATA}/ons/RESTRICAO_COFF_*_DETAIL_2026_??.parquet', filename = true, union_by_name = true)
    """)
    con.sql(f"""
        CREATE VIEW registry AS
        SELECT IdeNucleoCEG AS nucleo,
               any_value(DscMuninicpios) AS municipio,
               any_value(nullif(try_cast(replace(NumCoordNEmpreendimento, ',', '.') AS DOUBLE), 0)) AS lat,
               any_value(nullif(try_cast(replace(NumCoordEEmpreendimento, ',', '.') AS DOUBLE), 0)) AS lon,
               any_value(try_cast(replace(MdaPotenciaFiscalizadaKw, ',', '.') AS DOUBLE)) / 1000 AS capacity_mw
        FROM read_csv('{DATA}/aneel/siga-empreendimentos-geracao.csv', delim = ';', header = true, all_varchar = true)
        GROUP BY IdeNucleoCEG
    """)
    # Installed capacity: ONS registry (effective power of active units, by CEG) first; the ANEEL
    # registry is the fallback. ANEEL still lacks some new plants (e.g. Serra da Palmeira, PB).
    con.sql(f"""
        CREATE VIEW ons_capacity AS
        SELECT trim(ceg) AS ceg, sum(try_cast(val_potenciaefetiva AS DOUBLE)) AS capacity_mw
        FROM read_csv('{DATA}/ons/CAPACIDADE_GERACAO.csv', delim = ';', header = true, all_varchar = true)
        WHERE dat_desativacao IS NULL OR trim(dat_desativacao) = ''
        GROUP BY 1
    """)
    con.sql("""
        CREATE TABLE restricted AS
        SELECT id_ons AS id_conjunto, din_instante,
               any_value(cod_razaorestricao) AS reason,
               any_value(cod_origemrestricao) AS origin,
               any_value(dsc_restricao) AS description
        FROM summary
        WHERE cod_razaorestricao IS NOT NULL
        GROUP BY id_ons, din_instante
    """)
    con.sql(f"""
        CREATE TABLE plant_interval AS
        SELECT d.id_ons, d.fonte, d.id_subsistema AS region, d.din_instante, r.reason, r.origin, r.description,
               coalesce(d.val_geracaoverificada, 0) AS generated_mw,
               CASE WHEN r.reason IS NULL THEN 0
                    ELSE greatest(coalesce(d.val_geracaoreferenciafinal, d.val_geracaoestimada) - d.val_geracaoverificada, 0)
               END AS cut_mw,
               CASE WHEN d.fonte = 'eolica' AND d.flg_dadoventoinvalido = 0 THEN d.val_ventoverificado
                    WHEN d.fonte = 'solar' AND d.flg_dadoirradianciainvalido = 0 THEN d.val_irradianciaverificado
               END AS weather
        FROM detail d
        LEFT JOIN restricted r USING (id_conjunto, din_instante)
    """)
    # An interval counts as "curtailed" when the plant lost more than this (MW).
    con.sql(f"CREATE MACRO is_cut(mw) AS mw > {CUT_THRESHOLD_MW}")

    # ONS half-hourly marginal operation cost (CMO, R$/MWh) per submarket: the basis of the short-term
    # price (PLD). A few days are missing from the ONS file; they are filled with the average CMO of the
    # same submarket and half hour over the three days before and after, and listed in summary.json.
    con.sql(f"""
        CREATE TABLE cmo_published AS
        SELECT id_subsistema AS region, din_instante, try_cast(val_cmo AS DOUBLE) AS cmo
        FROM read_parquet('{DATA}/ons/CMO_SEMIHORARIO_2026.parquet')
        WHERE try_cast(val_cmo AS DOUBLE) IS NOT NULL
    """)
    con.sql("""
        CREATE TABLE cmo AS
        WITH slots AS (
            SELECT DISTINCT r.region, s.din_instante
            FROM (SELECT DISTINCT din_instante FROM summary) s
            CROSS JOIN (SELECT DISTINCT region FROM cmo_published) r
        )
        SELECT sl.region, sl.din_instante,
               coalesce(p.cmo, (
                   SELECT avg(n.cmo) FROM cmo_published n
                   WHERE n.region = sl.region
                     AND n.din_instante::TIME = sl.din_instante::TIME
                     AND abs(datediff('day', n.din_instante, sl.din_instante)) BETWEEN 1 AND 3
               )) AS cmo,
               p.cmo IS NULL AS imputed
        FROM slots sl
        LEFT JOIN cmo_published p USING (region, din_instante)
    """)
    # Fixed reference price: each submarket's average CMO over the period.
    con.sql("""
        CREATE TABLE cmo_fixed AS
        SELECT region, avg(cmo) AS cmo FROM cmo GROUP BY region
    """)


def top_restrictions(rows: List[Any], limit: int = 6) -> Dict[str, List[Dict[str, Any]]]:
    """rows: (owner_id, reason, origin, description, mwh, hours), already sorted by mwh desc."""
    out: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for owner, reason, origin, description, mwh, hours in rows:
        if len(out[owner]) < limit and mwh and mwh > 0:
            out[owner].append({
                "reason": reason,
                "origin": origin,
                "description": " ".join((description or "").split()),
                "mwh": r1(mwh),
                "hours": r1(hours),
            })
    return out


def export_plants(con: duckdb.DuckDBPyConnection, period_hours: float) -> List[Dict[str, Any]]:
    period_end = con.sql("SELECT max(din_instante) FROM summary").fetchone()[0]
    rows = con.sql(f"""
        WITH agg AS (
            SELECT id_ons,
                   sum(generated_mw) * {HALF_HOUR_H} AS generated_mwh,
                   sum(cut_mw) * {HALF_HOUR_H} AS cut_mwh,
                   count(*) FILTER (WHERE is_cut(cut_mw)) * {HALF_HOUR_H} AS cut_hours,
                   count(*) FILTER (WHERE reason IS NOT NULL) * {HALF_HOUR_H} AS restricted_hours,
                   sum(cut_mw) FILTER (WHERE reason = 'ENE') * {HALF_HOUR_H} AS cut_ene,
                   sum(cut_mw) FILTER (WHERE reason = 'CNF') * {HALF_HOUR_H} AS cut_cnf,
                   sum(cut_mw) FILTER (WHERE reason = 'REL') * {HALF_HOUR_H} AS cut_rel,
                   count(*) FILTER (WHERE is_cut(cut_mw) AND reason = 'ENE') * {HALF_HOUR_H} AS hours_ene,
                   count(*) FILTER (WHERE is_cut(cut_mw) AND reason = 'CNF') * {HALF_HOUR_H} AS hours_cnf,
                   count(*) FILTER (WHERE is_cut(cut_mw) AND reason = 'REL') * {HALF_HOUR_H} AS hours_rel,
                   sum(cut_mw) FILTER (WHERE origin = 'SIS') * {HALF_HOUR_H} AS cut_sis,
                   sum(cut_mw) FILTER (WHERE origin = 'LOC') * {HALF_HOUR_H} AS cut_loc,
                   count(DISTINCT din_instante::DATE) FILTER (WHERE is_cut(cut_mw)) AS days_cut,
                   max(cut_mw) AS peak_cut_mw,
                   arg_max(din_instante, cut_mw) AS peak_cut_at,
                   max(generated_mw) AS peak_generated_mw,
                   min(din_instante) FILTER (WHERE generated_mw > 0) AS first_generation,
                   avg(weather) AS avg_weather
            FROM plant_interval
            GROUP BY id_ons
        ),
        runs AS (
            SELECT id_ons, max(n) * {HALF_HOUR_H} AS longest_cut_hours
            FROM (
                SELECT id_ons, count(*) AS n
                FROM (
                    SELECT id_ons,
                           epoch(din_instante) / 1800 - row_number() OVER (PARTITION BY id_ons ORDER BY din_instante) AS grp
                    FROM plant_interval
                    WHERE is_cut(cut_mw)
                )
                GROUP BY id_ons, grp
            )
            GROUP BY id_ons
        ),
        meta AS (
            SELECT id_ons,
                   any_value(nom_usina) AS name,
                   arg_max(id_conjunto, din_instante) AS id_conjunto,
                   any_value(fonte) AS fonte,
                   any_value(id_subsistema) AS region,
                   any_value(id_estado) AS uf,
                   any_value(nom_modalidadeoperacao) AS modality,
                   any_value(trim(ceg)) AS ceg,
                   any_value(regexp_extract(ceg, '\\.(\\d{{6}})-', 1)) AS nucleo
            FROM detail
            GROUP BY id_ons
        )
        SELECT m.id_ons, m.name, m.id_conjunto, m.fonte, m.region, m.uf, m.modality, m.ceg,
               g.municipio, g.lat, g.lon, coalesce(oc.capacity_mw, g.capacity_mw) AS capacity_mw,
               a.generated_mwh, a.cut_mwh, a.cut_hours, a.restricted_hours,
               a.cut_ene, a.cut_cnf, a.cut_rel, a.hours_ene, a.hours_cnf, a.hours_rel,
               a.cut_sis, a.cut_loc, a.days_cut, a.peak_cut_mw, a.peak_cut_at, a.peak_generated_mw,
               a.avg_weather, coalesce(r.longest_cut_hours, 0), a.first_generation
        FROM meta m
        JOIN agg a USING (id_ons)
        LEFT JOIN runs r USING (id_ons)
        LEFT JOIN registry g USING (nucleo)
        LEFT JOIN ons_capacity oc ON oc.ceg = m.ceg
        ORDER BY a.cut_mwh DESC
    """).fetchall()

    monthly: Dict[str, Dict[str, List[Any]]] = defaultdict(
        lambda: {
            "generated": [0.0] * MONTHS,
            "curtailed": [0.0] * MONTHS,
            "curtailedHours": [0.0] * MONTHS,
            "weather": [None] * MONTHS,
        }
    )
    for plant_id, month, gen, cut, hours, weather in con.sql(f"""
        SELECT id_ons, month(din_instante),
               sum(generated_mw) * {HALF_HOUR_H}, sum(cut_mw) * {HALF_HOUR_H},
               count(*) FILTER (WHERE is_cut(cut_mw)) * {HALF_HOUR_H}, avg(weather)
        FROM plant_interval GROUP BY ALL
    """).fetchall():
        slot = monthly[plant_id]
        slot["generated"][month - 1] = r1(gen)
        slot["curtailed"][month - 1] = r1(cut)
        slot["curtailedHours"][month - 1] = float(hours)
        slot["weather"][month - 1] = round(weather, 2) if weather is not None else None

    hourly: Dict[str, Dict[str, List[float]]] = defaultdict(
        lambda: {"generated": [0.0] * 24, "curtailed": [0.0] * 24}
    )
    for plant_id, hour, gen, cut in con.sql(f"""
        SELECT id_ons, hour(din_instante), sum(generated_mw) * {HALF_HOUR_H}, sum(cut_mw) * {HALF_HOUR_H}
        FROM plant_interval GROUP BY ALL
    """).fetchall():
        hourly[plant_id]["generated"][hour] = r1(gen)
        hourly[plant_id]["curtailed"][hour] = r1(cut)

    values = {pid: (moment, fixed) for pid, moment, fixed in con.sql(f"""
        SELECT i.id_ons,
               sum(i.cut_mw * {HALF_HOUR_H} * c.cmo),
               sum(i.cut_mw * {HALF_HOUR_H} * f.cmo)
        FROM plant_interval i
        JOIN cmo c ON c.region = i.region AND c.din_instante = i.din_instante
        JOIN cmo_fixed f ON f.region = i.region
        GROUP BY 1
    """).fetchall()}

    restrictions = top_restrictions(con.sql(f"""
        SELECT id_ons, reason, origin, description,
               sum(cut_mw) * {HALF_HOUR_H}, count(*) FILTER (WHERE is_cut(cut_mw)) * {HALF_HOUR_H}
        FROM plant_interval
        WHERE reason IS NOT NULL
        GROUP BY ALL
        ORDER BY 1, 5 DESC
    """).fetchall())

    plants = []
    for (pid, name, conjunto, fonte, region, uf, modality, ceg, municipio, lat, lon, cap,
         gen, cut, cut_hours, restricted_hours, ene, cnf, rel, h_ene, h_cnf, h_rel,
         sis, loc, days_cut, peak_cut, peak_cut_at, peak_gen, weather, longest, first_gen) in rows:
        cap = float(cap or 0)
        wind = fonte == "eolica"
        plants.append({
            "id": pid,
            "name": name,
            "conjuntoId": conjunto,
            "source": "wind" if wind else "solar",
            "region": region,
            "uf": uf,
            "modality": modality,
            "ceg": ceg,
            "municipality": municipio,
            "lat": round(lat, 5) if lat is not None else None,
            "lon": round(lon, 5) if lon is not None else None,
            "locationApproximate": False,
            "capacityMw": round(cap, 2),
            "generatedMwh": r1(gen),
            "curtailedMwh": r1(cut),
            "curtailedHours": float(cut_hours),
            "restrictedHours": float(restricted_hours),
            "curtailedDays": int(days_cut),
            "longestCurtailmentHours": float(longest),
            "peakCurtailmentMw": r1(peak_cut),
            "peakCurtailmentAt": peak_cut_at.isoformat() if peak_cut and peak_cut > CUT_THRESHOLD_MW else None,
            "peakGenerationMw": r1(peak_gen),
            "curtailedByReason": {"ENE": r1(ene), "CNF": r1(cnf), "REL": r1(rel)},
            "curtailedHoursByReason": {"ENE": float(h_ene), "CNF": float(h_cnf), "REL": float(h_rel)},
            "curtailedByOrigin": {"SIS": r1(sis), "LOC": r1(loc)},
            "lostValueBrl": round(values.get(pid, (0, 0))[0] or 0),
            "lostValueFixedBrl": round(values.get(pid, (0, 0))[1] or 0),
            # Plants that started operating during the year are measured from their first generation.
            "operatingHours": operating_hours(first_gen, period_end),
            "capacityFactor": round(gen / (cap * operating_hours(first_gen, period_end)), 4) if cap and first_gen else None,
            "avgWindMs": round(weather, 2) if wind and weather is not None else None,
            "avgIrradianceWm2": round(weather, 1) if not wind and weather is not None else None,
            "monthly": monthly[pid],
            "hourly": hourly[pid],
            "topRestrictions": restrictions[pid],
        })
    fill_missing_locations(plants)
    return plants


def operating_hours(first_generation: Any, period_end: Any) -> float:
    if first_generation is None:
        return 0.0
    return (period_end - first_generation).total_seconds() / 3600 + HALF_HOUR_H


def fill_missing_locations(plants: List[Dict[str, Any]]) -> None:
    """A few registry entries have no coordinates (0, 0): use the centroid of the plant's conjunto."""
    located: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for plant in plants:
        if plant["lat"] is not None:
            located[plant["conjuntoId"]].append(plant)
    for plant in plants:
        if plant["lat"] is None and located[plant["conjuntoId"]]:
            group = located[plant["conjuntoId"]]
            plant["lat"] = round(sum(p["lat"] for p in group) / len(group), 5)
            plant["lon"] = round(sum(p["lon"] for p in group) / len(group), 5)
            plant["locationApproximate"] = True


def export_conjuntos(con: duckdb.DuckDBPyConnection, plants: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    rows = con.sql(f"""
        SELECT id_ons,
               any_value(nom_usina), any_value(fonte), any_value(id_subsistema), any_value(id_estado),
               any_value(nom_pontoconexao), arg_max(nom_agenteoperador, din_instante),
               sum(val_geracao) * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) FILTER (WHERE cod_razaorestricao = 'ENE') * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) FILTER (WHERE cod_razaorestricao = 'CNF') * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) FILTER (WHERE cod_razaorestricao = 'REL') * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) FILTER (WHERE cod_origemrestricao = 'SIS') * {HALF_HOUR_H},
               sum(val_geracaonaorealizadaapurada) FILTER (WHERE cod_origemrestricao = 'LOC') * {HALF_HOUR_H},
               sum(num_minutos_restricao) / 60.0,
               sum(num_minutos_ene) / 60.0, sum(num_minutos_cnf) / 60.0, sum(num_minutos_rel) / 60.0,
               count(DISTINCT din_instante::DATE) FILTER (WHERE num_minutos_restricao > 0)
        FROM summary
        GROUP BY id_ons
        ORDER BY 9 DESC
    """).fetchall()

    monthly: Dict[str, Dict[str, List[float]]] = defaultdict(
        lambda: {"generated": [0.0] * MONTHS, "curtailed": [0.0] * MONTHS}
    )
    for cid, month, gen, cut in con.sql(f"""
        SELECT id_ons, month(din_instante),
               sum(val_geracao) * {HALF_HOUR_H}, sum(val_geracaonaorealizadaapurada) * {HALF_HOUR_H}
        FROM summary GROUP BY ALL
    """).fetchall():
        monthly[cid]["generated"][month - 1] = r1(gen)
        monthly[cid]["curtailed"][month - 1] = r1(cut)

    values = {cid: (moment, fixed) for cid, moment, fixed in con.sql(f"""
        SELECT s.id_ons,
               sum(s.val_geracaonaorealizadaapurada * {HALF_HOUR_H} * c.cmo),
               sum(s.val_geracaonaorealizadaapurada * {HALF_HOUR_H} * f.cmo)
        FROM summary s
        JOIN cmo c ON c.region = s.id_subsistema AND c.din_instante = s.din_instante
        JOIN cmo_fixed f ON f.region = s.id_subsistema
        GROUP BY 1
    """).fetchall()}

    restrictions = top_restrictions(con.sql(f"""
        SELECT id_ons, cod_razaorestricao, cod_origemrestricao, dsc_restricao,
               sum(val_geracaonaorealizadaapurada) * {HALF_HOUR_H}, sum(num_minutos_restricao) / 60.0
        FROM summary
        WHERE cod_razaorestricao IS NOT NULL
        GROUP BY ALL
        ORDER BY 1, 5 DESC
    """).fetchall())

    # Some plants were moved between conjuntos during the year; a conjunto lists every
    # plant that belonged to it at any time, while each plant points to its latest conjunto.
    by_id = {p["id"]: p for p in plants}
    members: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for cid, pid in con.sql("SELECT DISTINCT id_conjunto, id_ons FROM detail ORDER BY 1, 2").fetchall():
        members[cid].append(by_id[pid])

    conjuntos = []
    for (cid, name, fonte, region, uf, connection, operator, gen, cut, ene, cnf, rel, sis, loc,
         hours, h_ene, h_cnf, h_rel, days) in rows:
        group = members[cid]
        conjuntos.append({
            "id": cid,
            "name": name,
            "source": "wind" if fonte == "eolica" else "solar",
            "region": region,
            "uf": uf,
            "connectionPoint": connection,
            "operator": operator,
            "plantIds": [p["id"] for p in group],
            "lat": round(sum(p["lat"] for p in group) / len(group), 5),
            "lon": round(sum(p["lon"] for p in group) / len(group), 5),
            "capacityMw": round(sum(p["capacityMw"] for p in group), 1),
            "generatedMwh": r1(gen),
            "curtailedMwh": r1(cut),
            "curtailedByReason": {"ENE": r1(ene), "CNF": r1(cnf), "REL": r1(rel)},
            "curtailedByOrigin": {"SIS": r1(sis), "LOC": r1(loc)},
            "lostValueBrl": round(values.get(cid, (0, 0))[0] or 0),
            "lostValueFixedBrl": round(values.get(cid, (0, 0))[1] or 0),
            "restrictedHours": r1(hours),
            "restrictedHoursByReason": {"ENE": r1(h_ene), "CNF": r1(h_cnf), "REL": r1(h_rel)},
            "restrictedDays": int(days),
            "monthly": monthly[cid],
            "topRestrictions": restrictions[cid],
        })
    return conjuntos


def export_summary(con: duckdb.DuckDBPyConnection, plants: List[Dict[str, Any]],
                   conjuntos: List[Dict[str, Any]]) -> Dict[str, Any]:
    """National view. Energy figures are official (per conjunto); the daily profile sums plant estimates."""

    def grouped(key: str) -> Dict[str, Dict[str, float]]:
        out: Dict[str, Dict[str, float]] = defaultdict(
            lambda: {"generatedMwh": 0.0, "curtailedMwh": 0.0, "plants": 0, "capacityMw": 0.0}
        )
        for c in conjuntos:
            out[c[key]]["generatedMwh"] += c["generatedMwh"]
            out[c[key]]["curtailedMwh"] += c["curtailedMwh"]
        for p in plants:
            out[p[key]]["plants"] += 1
            out[p[key]]["capacityMw"] += p["capacityMw"]
        return {k: {m: (v if m == "plants" else r1(v)) for m, v in vals.items()} for k, vals in out.items()}

    monthly_cut = [0.0] * MONTHS
    monthly_gen = [0.0] * MONTHS
    for c in conjuntos:
        for i in range(MONTHS):
            monthly_cut[i] += c["monthly"]["curtailed"][i]
            monthly_gen[i] += c["monthly"]["generated"][i]

    hourly_gen = [0.0] * 24
    hourly_cut = [0.0] * 24
    for p in plants:
        for h in range(24):
            hourly_gen[h] += p["hourly"]["generated"][h]
            hourly_cut[h] += p["hourly"]["curtailed"][h]

    # Official national curtailment for every half hour: drives the day x hour heatmap and the peak.
    series = con.sql("""
        SELECT din_instante, sum(val_geracaonaorealizadaapurada) AS mw
        FROM summary
        GROUP BY din_instante
        ORDER BY din_instante
    """).fetchall()
    start_day = series[0][0].date()
    days = (series[-1][0].date() - start_day).days + 1
    heatmap = [[0.0] * 24 for _ in range(days)]
    for instant, mw in series:
        heatmap[(instant.date() - start_day).days][instant.hour] += (mw or 0) * HALF_HOUR_H
    peak_at, peak_mw = max(series, key=lambda row: row[1] or 0)
    half_hours_with_cut = sum(1 for _, mw in series if mw and mw > CUT_THRESHOLD_MW)
    days_with_cut = sum(1 for day in heatmap if sum(day) > 0)

    hours_by_reason = dict(con.sql(f"""
        SELECT cod_razaorestricao, count(DISTINCT din_instante) * {HALF_HOUR_H}
        FROM summary WHERE cod_razaorestricao IS NOT NULL GROUP BY 1
    """).fetchall())
    hours_by_origin = dict(con.sql(f"""
        SELECT cod_origemrestricao, count(DISTINCT din_instante) * {HALF_HOUR_H}
        FROM summary WHERE cod_origemrestricao IS NOT NULL GROUP BY 1
    """).fetchall())
    # ISO weekday: 1 = Monday ... 7 = Sunday.
    weekday = [0.0] * 7
    for day, mwh in con.sql(f"""
        SELECT isodow(din_instante), sum(val_geracaonaorealizadaapurada) * {HALF_HOUR_H}
        FROM summary GROUP BY 1
    """).fetchall():
        weekday[day - 1] = r1(mwh)
    cutting = [mw for _, mw in series if mw and mw > CUT_THRESHOLD_MW]

    value_rows = con.sql(f"""
        SELECT s.id_subsistema, s.cod_razaorestricao, month(s.din_instante),
               sum(s.val_geracaonaorealizadaapurada * {HALF_HOUR_H} * c.cmo),
               sum(s.val_geracaonaorealizadaapurada * {HALF_HOUR_H} * f.cmo)
        FROM summary s
        JOIN cmo c ON c.region = s.id_subsistema AND c.din_instante = s.din_instante
        JOIN cmo_fixed f ON f.region = s.id_subsistema
        WHERE s.cod_razaorestricao IS NOT NULL
        GROUP BY ALL
    """).fetchall()
    value_moment = sum(r[3] or 0 for r in value_rows)
    value_fixed = sum(r[4] or 0 for r in value_rows)
    value_by_region: Dict[str, float] = defaultdict(float)
    value_by_reason: Dict[str, float] = defaultdict(float)
    value_monthly = [0.0] * MONTHS
    for region, reason, month, moment, _ in value_rows:
        value_by_region[region] += moment or 0
        value_by_reason[reason] += moment or 0
        value_monthly[month - 1] += moment or 0
    cmo_period = dict(con.sql("SELECT region, avg(cmo) FROM cmo GROUP BY 1").fetchall())
    cmo_while_cutting = dict(con.sql(f"""
        SELECT s.id_subsistema,
               sum(s.val_geracaonaorealizadaapurada * c.cmo) / nullif(sum(s.val_geracaonaorealizadaapurada), 0)
        FROM summary s JOIN cmo c ON c.region = s.id_subsistema AND c.din_instante = s.din_instante
        GROUP BY 1
    """).fetchall())
    imputed_days = [d.isoformat() for (d,) in con.sql(
        "SELECT DISTINCT din_instante::DATE FROM cmo WHERE imputed ORDER BY 1"
    ).fetchall()]
    zero_price_share = con.sql(f"""
        SELECT sum(s.val_geracaonaorealizadaapurada) FILTER (WHERE c.cmo < 1) / sum(s.val_geracaonaorealizadaapurada)
        FROM summary s JOIN cmo c ON c.region = s.id_subsistema AND c.din_instante = s.din_instante
    """).fetchone()[0]

    hourly_by_source: Dict[str, List[float]] = {"wind": [0.0] * 24, "solar": [0.0] * 24}
    for p in plants:
        for h in range(24):
            hourly_by_source[p["source"]][h] += p["hourly"]["curtailed"][h]

    restrictions = con.sql(f"""
        SELECT cod_razaorestricao, cod_origemrestricao, dsc_restricao,
               sum(val_geracaonaorealizadaapurada) * {HALF_HOUR_H},
               count(DISTINCT din_instante) * {HALF_HOUR_H},
               count(DISTINCT id_ons)
        FROM summary
        WHERE cod_razaorestricao IS NOT NULL
        GROUP BY ALL
        ORDER BY 4 DESC
        LIMIT 8
    """).fetchall()

    return {
        "period": {"start": "2026-01-01", "end": "2026-10-31"},
        "sources": [
            "ONS — Restrição de operação por constrained-off de usinas eólicas e fotovoltaicas (dados abertos)",
            "ANEEL — SIGA, Sistema de Informações de Geração (coordenadas, município, potência)",
            "ONS — Custo Marginal de Operação semi-horário por submercado (CMO, R$/MWh)",
        ],
        "plantCount": len(plants),
        "conjuntoCount": len(conjuntos),
        "operatorCount": con.sql("SELECT count(DISTINCT nom_agenteoperador) FROM summary").fetchone()[0],
        "connectionPointCount": con.sql("SELECT count(DISTINCT id_pontoconexao) FROM summary").fetchone()[0],
        "restrictionTextCount": con.sql("SELECT count(DISTINCT dsc_restricao) FROM summary").fetchone()[0],
        "capacityMw": r1(sum(p["capacityMw"] for p in plants)),
        # Capacity x hours each plant was operating: the denominator of the national capacity factor.
        "capacityHoursMwh": r1(sum(p["capacityMw"] * p["operatingHours"] for p in plants)),
        "generatedMwh": r1(sum(c["generatedMwh"] for c in conjuntos)),
        "curtailedMwh": r1(sum(c["curtailedMwh"] for c in conjuntos)),
        "plantEstimatedCurtailedMwh": r1(sum(p["curtailedMwh"] for p in plants)),
        "curtailedByReason": {r: r1(sum(c["curtailedByReason"][r] for c in conjuntos)) for r in REASONS},
        "curtailedByOrigin": {o: r1(sum(c["curtailedByOrigin"][o] for c in conjuntos)) for o in ("SIS", "LOC")},
        "bySource": grouped("source"),
        "byRegion": grouped("region"),
        "byUf": grouped("uf"),
        "monthly": {"generated": [r1(v) for v in monthly_gen], "curtailed": [r1(v) for v in monthly_cut]},
        "hourly": {"generated": [r1(v) for v in hourly_gen], "curtailed": [r1(v) for v in hourly_cut]},
        "heatmapStart": start_day.isoformat(),
        "heatmapMwh": [[r1(v) for v in day] for day in heatmap],
        "peakCurtailmentMw": r1(peak_mw),
        "peakCurtailmentAt": peak_at.isoformat(),
        "curtailedHours": half_hours_with_cut * HALF_HOUR_H,
        "curtailedHoursByReason": {r: float(hours_by_reason.get(r, 0)) for r in REASONS},
        "curtailedHoursByOrigin": {o: float(hours_by_origin.get(o, 0)) for o in ("SIS", "LOC")},
        "avgCurtailmentMwWhileCutting": r1(sum(cutting) / len(cutting)) if cutting else 0,
        "weekdayCurtailedMwh": weekday,
        "hourlyCurtailedBySource": {k: [r1(v) for v in vals] for k, vals in hourly_by_source.items()},
        "value": {
            "lostAtMomentBrl": round(value_moment),
            "lostAtFixedBrl": round(value_fixed),
            "avgPriceWhileCutting": r1(value_moment / sum(c["curtailedMwh"] for c in conjuntos)),
            "byRegionBrl": {k: round(v) for k, v in value_by_region.items()},
            "byReasonBrl": {k: round(v) for k, v in value_by_reason.items()},
            "monthlyBrl": [round(v) for v in value_monthly],
            "cmoPeriodAvg": {k: r1(v) for k, v in cmo_period.items()},
            "cmoWhileCutting": {k: r1(v) for k, v in cmo_while_cutting.items()},
            "zeroPriceShare": round(zero_price_share or 0, 4),
            "imputedDays": imputed_days,
        },
        "curtailedDays": days_with_cut,
        "topRestrictions": [
            {
                "reason": reason,
                "origin": origin,
                "description": " ".join((description or "").split()),
                "mwh": r1(mwh),
                "hours": r1(hours),
                "conjuntos": int(count),
            }
            for reason, origin, description, mwh, hours, count in restrictions
        ],
    }


def export_states() -> List[Dict[str, Any]]:
    geo = json.loads((DATA / "ibge" / "br_uf.geojson").read_text(encoding="utf-8"))
    states = []
    for feature in geo["features"]:
        uf, name = IBGE_UF[feature["properties"]["codarea"]]
        geometry = feature["geometry"]
        polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
        rings = [[[round(x, 3), round(y, 3)] for x, y in polygon[0]] for polygon in polygons]
        states.append({"uf": uf, "name": name, "rings": rings})
    return states


def write(name: str, payload: Any) -> None:
    path = OUT / name
    path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{name}: {path.stat().st_size / 1024:.0f} KB")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect()
    setup(con)
    period_hours = float(con.sql("SELECT count(DISTINCT din_instante) * 0.5 FROM summary").fetchone()[0])

    plants = export_plants(con, period_hours)
    missing = [p["id"] for p in plants if p["lat"] is None or not (-34 < p["lat"] < 6 and -75 < p["lon"] < -28)]
    if missing:
        raise SystemExit(f"plants without coordinates: {missing[:10]}")
    no_capacity = [p["id"] for p in plants if not p["capacityMw"]]
    if no_capacity:
        raise SystemExit(f"plants without capacity: {no_capacity[:10]}")
    conjuntos = export_conjuntos(con, plants)
    summary = export_summary(con, plants, conjuntos)

    write("plants.json", plants)
    write("conjuntos.json", conjuntos)
    write("summary.json", summary)
    write("states.json", export_states())
    print(f"plants={summary['plantCount']} conjuntos={summary['conjuntoCount']} "
          f"official={summary['curtailedMwh'] / 1e6:.2f} TWh "
          f"estimated={summary['plantEstimatedCurtailedMwh'] / 1e6:.2f} TWh")


if __name__ == "__main__":
    main()
