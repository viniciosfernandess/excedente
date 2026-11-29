"""Champion configs of each forecast engine, persisted so every run uses the latest winner."""

import json
from typing import Dict

from ..config import ROOT

REGISTRY = ROOT / "engine" / "outcome" / "state" / "registry.json"


def _load() -> Dict:
    return json.loads(REGISTRY.read_text()) if REGISTRY.exists() else {}


def champion_config(engine: str) -> Dict:
    from ..forecast.engines import ENGINES

    stored = _load().get(engine)
    return dict(stored["config"]) if stored else dict(ENGINES[engine].default_config)


def champion_version(engine: str) -> int:
    stored = _load().get(engine)
    return int(stored["version"]) if stored else 1


def promote(engine: str, config: Dict, reason: str) -> int:
    registry = _load()
    version = champion_version(engine) + 1
    registry[engine] = {"version": version, "config": config, "reason": reason}
    REGISTRY.parent.mkdir(parents=True, exist_ok=True)
    REGISTRY.write_text(json.dumps(registry, indent=2))
    return version
