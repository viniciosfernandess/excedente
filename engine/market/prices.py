"""Price table of the surplus market (R$/MWh, energy only: no wires, charges or taxes).

Anchored on real 2025–2026 references:
  - a company in the free market pays around R$ 230/MWh for a conventional energy contract: the NORMAL price,
    what its energy costs when there is no surplus (between the 2025 average operating cost of the subsystems,
    R$ 151–226 in engine data, and the contract premium for firm supply)
  - in curtailment hours the spot price (PLD) usually sits at the regulated floor, R$ 57.31/MWh in 2026
    (ANEEL; R$ 58.60 in 2025), so surplus energy competes with the contract, not with the spot price

  firm          surplus forecast the day before, guaranteed (90% band)          R$ 100  (57% below normal)
  extra         surplus forecast the day before, not guaranteed                  R$  75
  reinforcement more surplus confirmed during the day                            R$  75
  regional      energy trapped behind a bottleneck forecast the day before,       R$  57.31 (the PLD floor)
                offered only to consumers behind it
  urgent        energy trapped by a bottleneck that appeared at the last minute,  R$  40 (below the floor: a direct
                only for consumers behind it who react within the hour                   contract for energy that would
                                                                                         otherwise be lost)

The plant earns this price instead of nothing for energy it would curtail; settlement would go through CCEE as a
new mechanism (proposal).
"""

from typing import Dict

NORMAL_PRICE = 230.0
PLD_FLOOR_2026 = 57.31
PRICES: Dict[str, float] = {"firm": 100.0, "extra": 75.0, "reinforcement": 75.0, "urgent": 40.0}
REGIONAL_PRICE = PLD_FLOOR_2026


def is_bottleneck(pool: str) -> bool:
    """Pools of energy trapped behind a bottleneck (mapped zone or unmapped pátio)."""
    return pool.startswith(("Z:", "U:"))


def offer_price(kind: str, pool: str) -> float:
    """R$/MWh of an offer: urgent always at the urgent price, behind a bottleneck the regional price, the table otherwise."""
    if kind == "urgent":
        return PRICES["urgent"]
    return REGIONAL_PRICE if is_bottleneck(pool) else PRICES[kind]


def price_share(kind: str, pool: str) -> float:
    """The offer price as a share of the normal price (how the screens show it)."""
    return round(offer_price(kind, pool) / NORMAL_PRICE, 4)
