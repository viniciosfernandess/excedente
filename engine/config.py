"""Paths and constants shared by the whole engine."""

from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
ONS = DATA / "ons"
WEATHER = DATA / "weather"
WORK = DATA / "engine"  # derived tables (gitignored)
WEB_OUT = ROOT / "public" / "data" / "solution"

# ONS timestamps are Brasília time; Brazil has had no daylight saving since 2019, so UTC-3 all year.
TIMEZONE = "America/Sao_Paulo"

HISTORY_START = date(2025, 1, 1)  # training history
SIM_START = date(2026, 1, 1)  # replayed period
SIM_END = date(2026, 10, 31)  # inclusive, last month fully covered by the curtailment report

# Day-ahead forecasts and firm offers for day D are issued at this hour of D-1, after the ONS day-ahead
# programme (programação diária) is out. They use measured data up to that moment: the software runs
# inside the ONS, where dispatch and curtailment are measured in real time.
DAY_AHEAD_ISSUE_HOUR = 20
# ONS publishes measured generation with a lag; intraday updates may use data up to this many hours old.
INTRADAY_LAG_HOURS = 1

SUBSYSTEMS = ("N", "NE", "SE", "S")

SEED = 2026
