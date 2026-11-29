"""Architects of the weekly Outcome Engine: they read the evaluator's report and choose changes to test.

An architect never writes code: it picks up to MAX_PROPOSALS changes from the engine's catalog (the moves of
engine/outcome/search.py plus the training window), by id. The tester and the judge are deterministic code.

  HeuristicArchitect  no AI: the untried catalog moves, in a fixed shuffled order (also the fallback)
  ClaudeArchitect     Claude Haiku 5.5 every week; Claude Opus 5.5 after ESCALATE_AFTER weeks without a
                      promotion. Structured output (the ids are an enum, so every answer is a valid move).
                      Every call is priced into a ledger and the API is not called once the ledger reaches
                      the budget cap; the heuristic architect takes over.

The API key is read from the ANTHROPIC_API_KEY environment variable or from `.env.local` at the project root
(never committed); it is never logged.
"""

import json
import os
import random
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from ..config import ROOT
from .registry import REGISTRY

MAX_PROPOSALS = 3
ESCALATE_AFTER = 3
BUDGET_CAP_USD = 5.00  # US$ 4 granted, plus US$ 1.50 approved on 2026-11-28; kept under the total
LEDGER = REGISTRY.parent / "api_ledger.jsonl"
MODELS = {"haiku": "claude-haiku-5-5", "opus": "claude-opus-5-5"}
PRICE_PER_MTOK = {"haiku": (0.10, 0.50), "opus": (4.0, 20.0)}  # input, output (USD), prompts under 100K tokens

Catalog = Dict[str, Dict]  # move id -> change to the champion config


class HeuristicArchitect:
    name = "heurístico"

    def __init__(self, seed: int = 7):
        self.seed = seed

    def propose(self, report: Dict, catalog: Catalog, memory: List[Dict]) -> Tuple[List[str], str]:
        tried = {m["change"] for m in memory}
        moves = [m for m in catalog if m not in tried] or list(catalog)
        random.Random(self.seed + len(memory)).shuffle(moves)
        return moves[:MAX_PROPOSALS], "próximos ajustes do catálogo ainda não testados"


def spent_usd(ledger: Path = LEDGER) -> float:
    if not ledger.exists():
        return 0.0
    return sum(json.loads(line)["usd"] for line in ledger.read_text().splitlines() if line.strip())


def _api_key() -> Optional[str]:
    if os.environ.get("ANTHROPIC_API_KEY"):
        return os.environ["ANTHROPIC_API_KEY"]
    env = ROOT / ".env.local"
    if env.exists():
        for line in env.read_text().splitlines():
            key, _, value = line.partition("=")
            if key.strip() == "ANTHROPIC_API_KEY" and value.strip():
                return value.strip().strip('"').strip("'")
    return None


SYSTEM = """You are the architect of a weekly improvement loop for one forecasting model of the Brazilian grid operator
(ONS). Each week you read how the current champion model did and choose changes to test from a fixed catalog.
A deterministic tester retrains the model with each change on the eight weeks before now and a judge promotes a
change only if it beats the champion in most of those weeks by more than the week-to-week noise, is not worse in
the last four weeks and does not lower the other horizon. A guard undoes promoted changes that then lose to the
2025 recipe in the weeks they actually forecast. Prefer changes that generalise over the next months (adaptive
settings re-fitted every week, robust model settings) to changes that only chase the latest weeks. Choose the
changes most likely to move the model towards its targets, using the report (errors by slice, trend against the
targets and against the 2025 recipe) and the memory of past attempts. Answer only with catalog ids."""


class ClaudeArchitect:
    def __init__(self, fallback: Optional[HeuristicArchitect] = None, ledger: Path = LEDGER, budget_usd: float = BUDGET_CAP_USD):
        """`ledger` and `budget_usd` let the live server (engine/live) keep its own spending apart from the replay's."""
        import anthropic

        key = _api_key()
        if not key:
            raise RuntimeError("ANTHROPIC_API_KEY not found (environment or .env.local)")
        self.client = anthropic.Anthropic(api_key=key)
        self.fallback = fallback or HeuristicArchitect()
        self.name = "Claude"
        self.ledger, self.budget_usd = ledger, budget_usd

    def propose(self, report: Dict, catalog: Catalog, memory: List[Dict], tier: str = "haiku") -> Tuple[List[str], str]:
        if spent_usd(self.ledger) >= self.budget_usd:
            ids, why = self.fallback.propose(report, catalog, memory)
            return ids, f"orçamento da API atingido; {why}"
        schema = {
            "type": "object",
            "properties": {
                "proposals": {"type": "array", "items": {"type": "string", "enum": list(catalog)}},
                "rationale": {"type": "string"},
            },
            "required": ["proposals", "rationale"],
            "additionalProperties": False,
        }
        prompt = json.dumps({"report": report, "catalog": catalog, "memory": memory[-30:],
                             "instructions": f"Pick 1 to {MAX_PROPOSALS} catalog ids, best first. Rationale: one or two sentences in Portuguese."},
                            ensure_ascii=False, default=str)
        response = self.client.messages.create(
            model=MODELS[tier], max_tokens=4000, system=SYSTEM, messages=[{"role": "user", "content": prompt}],
            output_config={"effort": "low" if tier == "haiku" else "medium",
                           "format": {"type": "json_schema", "schema": schema}})
        usd = (response.usage.input_tokens * PRICE_PER_MTOK[tier][0] + response.usage.output_tokens * PRICE_PER_MTOK[tier][1]) / 1e6
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        with self.ledger.open("a") as handle:
            handle.write(json.dumps({"engine": report["engine"], "week": report["week"], "model": MODELS[tier], "usd": round(usd, 6),
                                     "inputTokens": response.usage.input_tokens, "outputTokens": response.usage.output_tokens}) + "\n")
        if response.stop_reason in ("refusal", "max_tokens"):
            ids, why = self.fallback.propose(report, catalog, memory)
            return ids, f"resposta incompleta da API; {why}"
        data = json.loads(next(b.text for b in response.content if b.type == "text"))
        ids = list(dict.fromkeys(i for i in data["proposals"] if i in catalog))[:MAX_PROPOSALS]
        return ids, data["rationale"]
