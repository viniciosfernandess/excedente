"""Weekly Outcome Engine rules: the judge needs evidence beyond weekly noise, the guard undoes losing champions,
and every score stops at the decision time.

Run: .venv/bin/python -m unittest discover -s tests -v
"""

import unittest
from datetime import date, timedelta

import numpy as np
import pandas as pd

from engine.clock import training_cutoff
from engine.outcome.weekly import GUARD_WEEKS, JUDGE_WEEKS, guard, judge, known

START = date(2026, 3, 2)


def frame(errors_by_week, seed=0):
    """Hourly frame over JUDGE_WEEKS weeks with a given relative error per week."""
    rng = np.random.default_rng(seed)
    ts = pd.date_range(pd.Timestamp(START), periods=JUDGE_WEEKS * 168, freq="h")
    actual = 100 + rng.random(len(ts))
    err = np.repeat(errors_by_week, 168)
    return pd.DataFrame({"ts": ts, "y": actual, "da": actual * (1 + err), "nh": actual})


class Judge(unittest.TestCase):
    def test_a_steady_gain_is_approved(self):
        champ = frame(np.full(JUDGE_WEEKS, 0.20))
        test = frame(np.array([0.10, 0.12, 0.09, 0.11, 0.10, 0.12, 0.10, 0.11]))
        self.assertTrue(judge(test, champ, "y", START, 0)["accepted"])

    def test_one_lucky_stretch_is_refused(self):
        champ = frame(np.full(JUDGE_WEEKS, 0.20))
        test = frame(np.array([0.02, 0.02, 0.21, 0.22, 0.21, 0.22, 0.21, 0.22]))  # better overall, loses most weeks
        self.assertFalse(judge(test, champ, "y", START, 0)["accepted"])

    def test_a_gain_that_fades_in_the_recent_weeks_is_refused(self):
        champ = frame(np.full(JUDGE_WEEKS, 0.20))
        test = frame(np.array([0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.21, 0.60]))  # wins six weeks, then breaks
        self.assertFalse(judge(test, champ, "y", START, 0)["accepted"])


class Guard(unittest.TestCase):
    @staticmethod
    def rows(deltas, version=2):
        return [{"version": version, "outcome": {"dayAhead": 0.7 + d, "nextHour": 0.85}, "static": {"dayAhead": 0.7, "nextHour": 0.85}}
                for d in deltas]

    def test_rolls_back_a_champion_that_keeps_losing(self):
        self.assertTrue(guard(self.rows([-0.02, -0.01, 0.005, -0.03, 0.0]), 2))  # the last week is still open

    def test_keeps_a_champion_that_wins_or_is_too_new(self):
        self.assertFalse(guard(self.rows([0.01, -0.01, 0.02, 0.0, 0.0]), 2))
        self.assertFalse(guard(self.rows([-0.02] * GUARD_WEEKS), 2))  # only GUARD_WEEKS - 1 weeks are closed


class DecisionTime(unittest.TestCase):
    def test_scores_stop_at_the_sunday_issue(self):
        week = date(2026, 3, 9)
        f = pd.DataFrame({"ts": pd.date_range(pd.Timestamp(week) - timedelta(days=2), periods=72, freq="h")})
        self.assertLess(known(f, week)["ts"].max(), pd.Timestamp(training_cutoff(week)))
        self.assertEqual(pd.Timestamp(training_cutoff(week)).hour, 20)


if __name__ == "__main__":
    unittest.main()
