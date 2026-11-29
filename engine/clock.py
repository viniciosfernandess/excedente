"""Simulated clock: what the system is allowed to know at each moment of the 2026 replay.

The replay walks through 2026 as if live. A day-ahead forecast for day D is issued at
D-1 20:00 (after the ONS day-ahead programme) and may only use data whose timestamp is before the
*knowledge cutoff*, that same moment: measured hours up to D-1 19:00, the ONS programme for D and
the weather forecast archived for D (issued on D-1). Every training set and lag feature is checked against
this rule; a violation raises instead of silently producing a flattering score.
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta

import pandas as pd

from .config import DAY_AHEAD_ISSUE_HOUR

# Lag features are built from data at least this old relative to the forecast target hour.
MIN_LAG_HOURS = 48


class LeakageError(RuntimeError):
    """Raised when a forecast would use information from its own future."""


@dataclass(frozen=True)
class DayAhead:
    target_day: date

    @property
    def issued_at(self) -> datetime:
        return datetime.combine(self.target_day - timedelta(days=1), datetime.min.time()) + timedelta(hours=DAY_AHEAD_ISSUE_HOUR)

    @property
    def knowledge_cutoff(self) -> datetime:
        """Measured data strictly before this instant is known when the forecast is issued."""
        return self.issued_at


def training_cutoff(first_target_day: date) -> datetime:
    """Latest timestamp (exclusive) usable to train a model whose first forecast targets this day."""
    return DayAhead(first_target_day).knowledge_cutoff


def assert_trained_before(frame: pd.DataFrame, cutoff: datetime, column: str = "ts") -> None:
    latest = frame[column].max()
    if pd.notna(latest) and latest >= pd.Timestamp(cutoff):
        raise LeakageError(f"training data reaches {latest}, cutoff is {cutoff}")
