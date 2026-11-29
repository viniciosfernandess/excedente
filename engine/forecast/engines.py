"""The four forecast engines.

Each engine has a *config* (features and model hyper-parameters). The champion config of each
engine lives in the outcome registry (engine/outcome, chosen on 2025 by search.py) and is what the
replay uses; the weekly Outcome Engine (engine/outcome/weekly.py) improves it inside the replay.

  load        hourly load per subsystem                    accuracy = 1 - WAPE
  generation  hourly potential (no cut) per pátio          accuracy = 1 - WAPE
  congestion  hourly grid curtailment per bottleneck pool  accuracy = F1 of "pool locks (>= 10 MWh)"
  surplus     hourly total surplus (national ENE + pools)  accuracy = 1 - WAPE of total curtailment

Congestion and surplus are measured on two horizons: day-ahead (`accuracy`, what firm offers are
built on) and operational (`operationalAccuracy`, next hour during the day, which drives
reinforcements, urgent offers and the decision to reduce).
"""

from dataclasses import dataclass
from typing import Callable, Dict, List, Tuple

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

from ..config import SEED
from .pools import EVENT_MWH, POOL_FEATURES, f1, fit_congestion, predict_congestion, recency_weight

MAX_TRAIN_ROWS = 700_000


def wape_accuracy(actual: np.ndarray, predicted: np.ndarray) -> float:
    total = float(np.abs(actual).sum())
    return 1.0 - float(np.abs(actual - predicted).sum()) / total if total > 0 else float("nan")


def _model(config: Dict, categorical: List[int]) -> HistGradientBoostingRegressor:
    params = dict(
        loss=config.get("loss", "squared_error"),
        learning_rate=config.get("learning_rate", 0.08),
        max_iter=config.get("max_iter", 300),
        max_leaf_nodes=config.get("max_leaf_nodes", 63),
        l2_regularization=config.get("l2", 0.0),
        min_samples_leaf=config.get("min_samples_leaf", 40),
        categorical_features=categorical or None,
        random_state=SEED,
    )
    return HistGradientBoostingRegressor(**params)


def _sample(frame: pd.DataFrame, rows: int = MAX_TRAIN_ROWS) -> pd.DataFrame:
    return frame.sample(rows, random_state=SEED) if len(frame) > rows else frame


@dataclass
class Engine:
    name: str
    label: str
    metric: str
    default_config: Dict
    fit: Callable[[pd.DataFrame, Dict], object]
    predict: Callable[[object, pd.DataFrame, Dict], np.ndarray]
    score: Callable[[pd.DataFrame], Dict[str, float]]
    # Targets of the Outcome Engine (day-ahead, next hour): a little above the 2025 benchmark of each forecast.
    targets: Tuple[float, float]


# ---------------------------------------------------------------- load
LOAD_FEATURES = ["hour", "dow", "month", "doy_sin", "doy_cos", "holiday", "weekend", "temperature", "radiation",
                 "cloud", "load_d2", "load_mean7", "load_d7", "subsystem_code"]


def _fit_load(train: pd.DataFrame, config: Dict):
    features = config["features"]
    data = train.dropna(subset=["load_mwh"])
    model = _model(config, [features.index("subsystem_code")] if "subsystem_code" in features else [])
    return model.fit(data[features], data["load_mwh"])


def _predict_load(model, frame: pd.DataFrame, config: Dict) -> np.ndarray:
    return model.predict(frame[config["features"]])


def _score_load(frame: pd.DataFrame) -> Dict[str, float]:
    data = frame.dropna(subset=["load_mwh", "load_fc"])
    return {"accuracy": wape_accuracy(data["load_mwh"].to_numpy(), data["load_fc"].to_numpy())}


LOAD = Engine(
    name="load", label="Previsão de carga", metric="1 − erro percentual ponderado (WAPE)",
    default_config={"features": LOAD_FEATURES, "learning_rate": 0.08, "max_iter": 300, "max_leaf_nodes": 31},
    fit=_fit_load, predict=_predict_load, score=_score_load, targets=(0.978, 0.990),
)

# ---------------------------------------------------------------- generation
GEN_FEATURES = ["hour", "month", "doy_sin", "doy_cos", "wind_ms", "wind_u", "wind_v", "wind_cube", "radiation",
                "temperature", "cloud", "is_wind", "cf_d2", "cf_mean7", "region_code", "id_code"]


def _fit_generation(train: pd.DataFrame, config: Dict):
    features = config["features"]
    data = _sample(train[train["observed"] & (train["capacity_mw"] > 0)], config.get("train_rows", MAX_TRAIN_ROWS))
    categorical = [features.index("id_code")] if "id_code" in features else []
    return _model(config, categorical).fit(data[features], data["cf"].clip(0, 1.2))


def _predict_generation(model, frame: pd.DataFrame, config: Dict) -> np.ndarray:
    return np.clip(model.predict(frame[config["features"]]), 0, 1.2) * frame["capacity_mw"].to_numpy()


def _score_generation(frame: pd.DataFrame) -> Dict[str, float]:
    data = frame[frame["observed"]]
    return {"accuracy": wape_accuracy(data["potential_mwh"].to_numpy(), data["potential_fc"].to_numpy())}


GENERATION = Engine(
    name="generation", label="Previsão de geração por pátio", metric="1 − WAPE da geração possível por pátio e hora",
    default_config={"features": GEN_FEATURES, "learning_rate": 0.1, "max_iter": 250, "max_leaf_nodes": 63},
    fit=_fit_generation, predict=_predict_generation, score=_score_generation, targets=(0.77, 0.88),
)

# ---------------------------------------------------------------- congestion v2 (per bottleneck, see pools.py)
def _fit_congestion(train: pd.DataFrame, config: Dict):
    return fit_congestion(train, config)


def _predict_congestion(models, frame: pd.DataFrame, config: Dict) -> np.ndarray:
    return predict_congestion(models, frame, config)[0]


def _score_congestion(frame: pd.DataFrame) -> Dict[str, float]:
    """Grid pools (bottlenecks, systemic limits and unmapped new restrictions), hour by hour."""
    actual = frame["actual"].to_numpy()
    locked = actual >= EVENT_MWH
    scores = {
        "accuracy": f1(locked, frame["event_da"].to_numpy().astype(bool)),
        "operationalAccuracy": f1(locked, frame["event_now"].to_numpy().astype(bool)),
        "energyAccuracy": wape_accuracy(actual, frame["fc"].to_numpy()),
        "operationalEnergyAccuracy": wape_accuracy(actual, frame["now"].to_numpy()),
    }
    mapped = ~frame["pool"].str.startswith("U:")
    scores["mappedAccuracy"] = f1(locked[mapped.to_numpy()], frame["event_da"].to_numpy().astype(bool)[mapped.to_numpy()])
    return scores


CONGESTION = Engine(
    name="congestion", label="Previsão de congestionamento (rede)",
    metric="F1 de \"o gargalo vai travar nesta hora\" (≥ 10 MWh presos), por gargalo e hora",
    default_config={"features": POOL_FEATURES, "learning_rate": 0.06, "max_iter": 400, "max_leaf_nodes": 31,
                    "min_samples_leaf": 60},
    fit=_fit_congestion, predict=_predict_congestion, score=_score_congestion, targets=(0.55, 0.82),
    )

# ---------------------------------------------------------------- surplus (national ENE + grid pools)
SURPLUS_FEATURES = ["hour", "dow", "month", "holiday", "potential_fc_total", "wind_fc_total", "solar_fc_total",
                    "load_fc_total", "load_fc_NE", "net_fc", "ene_d2", "ene_mean7", "ene_d1", "ene_last", "grid_d1",
                    "grid_last", "prog_ren", "prog_hydro_tot",
                    "prog_thermal_tot", "prog_total", "gap_ren", "prog_minus_load", "prog_ren_share", "prog_wind_NE",
                    "prog_solar_NE", "prog_hydro_SE", "prog_hydro_N", "prog_hydro_NE", "gap_NE", "gap_SE"]

# ONS dispatch signals: CMO of the daily programme (DESSEM, D-1), inflexible and export thermal, measured net
# export of the renewable subsystems (lagged).
SURPLUS_DISPATCH_FEATURES = ["cmo_min", "cmo_mean", "cmo_NE", "cmo_SE", "cmo_S", "cmo_N", "prog_inflex_tot", "prog_export_tot",
                             "netx_last_NE", "netx_mean7_NE", "netx_last_N", "netx_mean7_N"]
# What the ONS itself already says on D-1: its programmed cut and wind + solar forecast for D, its load
# forecast (DESSEM), turbinable spilled hydro, hydrology (inflow, storage) and export to Argentina/Uruguay.
SURPLUS_ONS_FEATURES = ["ons_cut_tot", "ons_cut_NE", "ons_cut_SE", "ons_fc_tot", "dessem_tot", "spill_d1", "spill_last",
                        "spill_mean7", "ena_pct_NE", "ena_pct_SE", "ear_pct_SE", "ear_pct_NE", "export_last", "export_mean7"]
# Recent bias of the ONS programme (measured wind + solar minus programmed), per renewable subsystem and total.
SURPLUS_PLAN_FEATURES = ["devren_d1_NE", "devren_last_NE", "devren_mean7_NE", "devren_last_SE", "devren_mean7_SE",
                         "devren_last_tot", "devren_mean7_tot"]


# Surplus recipes may forecast the total surplus directly (`"target": "total"`) with the day-ahead grid
# forecast of the congestion engine as an input; the national (ENE) part is then what is left above the grid
# forecast. With `"ratio": true` the target is the share of the forecast wind + solar potential.
def _surplus_x(frame: pd.DataFrame, config: Dict) -> pd.DataFrame:
    features = config["features"] + (["cut_grid_fc"] if config.get("target") == "total" else [])
    return frame[features]


def _surplus_scale(frame: pd.DataFrame, config: Dict):
    return frame["potential_fc_total"].clip(lower=1.0).to_numpy() if config.get("ratio") else 1.0


def _fit_surplus(train: pd.DataFrame, config: Dict):
    target = train["cut_total"] if config.get("target") == "total" else train["cut_ene"]
    return _model(config, []).fit(_surplus_x(train, config), target / _surplus_scale(train, config),
                                  sample_weight=recency_weight(train["ts"], config))


def _predict_surplus(model, frame: pd.DataFrame, config: Dict) -> np.ndarray:
    """National (ENE) surplus forecast per hour."""
    forecast = np.clip(model.predict(_surplus_x(frame, config)), 0, None) * _surplus_scale(frame, config)
    if config.get("target") == "total":
        forecast = np.clip(forecast - frame["cut_grid_fc"].to_numpy(), 0, None)
    return forecast


def _score_surplus(frame: pd.DataFrame) -> Dict[str, float]:
    total = frame["cut_total"].to_numpy()
    total_fc = frame["cut_total_fc"].to_numpy()
    firm = frame["firm_total_fc"].to_numpy()
    return {
        "accuracy": wape_accuracy(total, total_fc),
        "operationalAccuracy": wape_accuracy(total, frame["cut_total_now"].to_numpy()),
        "eneAccuracy": wape_accuracy(frame["cut_ene"].to_numpy(), frame["cut_ene_fc"].to_numpy()),
        # Share of the firm energy that actually existed (target 90%).
        "firmReliability": float(np.minimum(total, firm).sum() / firm.sum()) if firm.sum() > 0 else float("nan"),
        "firmShareOfForecast": float(firm.sum() / total_fc.sum()) if total_fc.sum() > 0 else float("nan"),
    }


SURPLUS = Engine(
    name="surplus", label="Combinador de sobra (o que vai sobrar)", metric="1 − WAPE da sobra total por hora",
    default_config={"features": SURPLUS_FEATURES, "learning_rate": 0.05, "max_iter": 500, "max_leaf_nodes": 31,
                    "min_samples_leaf": 20},
    fit=_fit_surplus, predict=_predict_surplus, score=_score_surplus, targets=(0.70, 0.85),
    )

ENGINES = {e.name: e for e in (LOAD, GENERATION, CONGESTION, SURPLUS)}
