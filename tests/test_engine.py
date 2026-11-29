"""Engine checks: data reconciliation, time alignment, leak guard and energy conservation.

Run after the pipeline: .venv/bin/python -m unittest discover -s tests -v
"""

import json
import unittest
from datetime import date, datetime

import numpy as np
import pandas as pd

from engine.clock import DayAhead, LeakageError, MIN_LAG_HOURS, assert_trained_before, training_cutoff
from engine.config import WEB_OUT, WORK
from engine.panel import DAYS_BACK
from engine.prepare import coff_summary, connect


class Reconciliation(unittest.TestCase):
    def test_engine_tables_match_official_ons_total(self):
        con = connect(read_only=True)
        official = con.sql(f"""SELECT sum(val_geracaonaorealizadaapurada) * 0.5 FROM read_parquet([{coff_summary('2026')}],
                              union_by_name = true) WHERE din_instante < '2026-11-01'""").fetchone()[0]
        engine = con.sql("SELECT sum(cut_mwh) FROM conjunto_hour WHERE ts >= '2026-01-01' AND ts < '2026-11-01'").fetchone()[0]
        con.close()
        self.assertAlmostEqual(official, engine, delta=1.0)

    def test_pools_add_up_to_curtailment(self):
        conj = pd.read_parquet(WORK / "forecast_conjunto.parquet")
        hours = json.loads((WEB_OUT / "overview.json").read_text())
        self.assertAlmostEqual(hours["totals"]["curtailedMwh"], conj["cut_mwh"].sum(), delta=5.0)


class OnsProgramme(unittest.TestCase):
    def test_programme_plants_are_matched_to_patios(self):
        con = connect(read_only=True)
        share = con.sql("""SELECT sum(ons_fc) FILTER (WHERE m.id IS NOT NULL) / sum(ons_fc)
                           FROM ons_plan_plant p JOIN ons_plan_map m USING (plant)""").fetchone()[0]
        twice = con.sql("SELECT count(*) FROM (SELECT plant FROM ons_plan_map GROUP BY 1 HAVING count(*) > 1)").fetchone()[0]
        con.close()
        self.assertGreater(share, 0.8)
        self.assertEqual(twice, 0)


class TimeAlignment(unittest.TestCase):
    def test_weather_is_local_time(self):
        """Solar radiation must be ~zero at local night and peak around local noon."""
        con = connect(read_only=True)
        profile = con.sql("SELECT hour(ts) AS h, avg(radiation) AS r FROM weather_hour WHERE point LIKE 'cell_%' GROUP BY 1 ORDER BY 1").df()
        con.close()
        night = profile[profile["h"].isin([0, 1, 2, 3, 4, 22, 23])]["r"].max()
        peak_hour = int(profile.loc[profile["r"].idxmax(), "h"])
        self.assertLess(night, 5.0)
        self.assertIn(peak_hour, (11, 12, 13))

    def test_ons_solar_potential_peaks_around_local_noon(self):
        # Potential (generation + curtailment), not measured generation: curtailment hollows out midday.
        con = connect(read_only=True)
        peak = con.sql("""SELECT hour(h.ts) FROM conjunto_hour h JOIN conjunto_meta m USING (id) WHERE m.source = 'solar'
                          GROUP BY 1 ORDER BY avg(h.potential_mwh) DESC LIMIT 1""").fetchone()[0]
        con.close()
        self.assertIn(peak, (10, 11, 12, 13))


class LeakGuard(unittest.TestCase):
    def test_day_ahead_cutoff(self):
        forecast = DayAhead(date(2026, 8, 12))
        self.assertEqual(forecast.issued_at, datetime(2026, 8, 11, 20))
        self.assertEqual(forecast.knowledge_cutoff, datetime(2026, 8, 11, 20))
        self.assertEqual(training_cutoff(date(2026, 8, 1)), datetime(2026, 7, 31, 20))

    def test_lags_never_reach_the_issue_day(self):
        self.assertGreaterEqual(min(DAYS_BACK) * 24, MIN_LAG_HOURS)
        # Lag of 2 days for day D is the same hour on D-2: before D-1 00:00, the knowledge cutoff.
        self.assertGreaterEqual(MIN_LAG_HOURS, 24 + 23 + 1)

    def test_guard_raises(self):
        frame = pd.DataFrame({"ts": pd.to_datetime(["2026-07-31 19:00", "2026-07-31 20:00"])})
        with self.assertRaises(LeakageError):
            assert_trained_before(frame, datetime(2026, 7, 31, 20))
        assert_trained_before(frame.iloc[:1], datetime(2026, 7, 31, 20))

    def test_recent_features_only_use_hours_before_the_issue(self):
        from engine.panel import add_recent
        ts = pd.date_range("2026-07-01", periods=72, freq="h")
        frame = add_recent(pd.DataFrame({"k": "x", "ts": ts, "v": range(72)}), ["k"], "v", "v").set_index("ts")
        # Day 3 (2026-07-03): same hour of day 2 is known before 20:00, unknown from 20:00 on.
        self.assertEqual(frame.loc["2026-07-03 10:00", "v_d1"], frame.loc["2026-07-02 10:00", "v"])
        self.assertTrue(np.isnan(frame.loc["2026-07-03 21:00", "v_d1"]))
        # The last measured hour of day 2 is 19:00.
        self.assertEqual(frame.loc["2026-07-03 05:00", "v_last"], frame.loc["2026-07-02 19:00", "v"])


class LiveForecasts(unittest.TestCase):
    def test_update_uses_only_measured_hours_before_the_target(self):
        from engine.forecast.live import bias, updated

        ts = pd.date_range("2025-01-01", periods=6, freq="h")
        frame = pd.DataFrame({"key": "A", "ts": ts, "actual": [10.0, 12, 14, 99, 99, 99], "da": [10.0] * 6})
        b = bias(frame, 2)
        # Hour 3 knows hours 1 and 2 (errors 2 and 4), never its own measurement (89).
        self.assertAlmostEqual(b.iloc[3], 3.0)
        gains = np.ones(24) * 0.5
        # Updated two hours ahead for hour 3 = issued at hour 2, which knows hours 0 and 1 (errors 0 and 2).
        self.assertAlmostEqual(updated(frame, b, gains, 2)[3], 10 + 0.5 * 1.0)

    def test_live_gains_are_fitted_before_the_replay(self):
        live = json.loads((WORK / "live.json").read_text())
        for name, params in live.items():
            self.assertLess(params["calibration"]["period"].split("..")[1], "2026-01-01", name)
            self.assertTrue(all(0 <= g <= 1 for g in params["gains"]), name)


class MarketConservation(unittest.TestCase):
    def test_rescued_never_exceeds_surplus(self):
        for path in sorted(WEB_OUT.glob("hours-*.json")):
            rows = json.loads(path.read_text())["rows"]
            for row in rows:
                for pool, actual, _fc, _firm, _upd, rescued, *_reach in row["pools"]:
                    self.assertLessEqual(rescued, actual + 0.2, f"{path.name} t={row['t']} {pool}")
                self.assertLessEqual(row["rescued"], row["actual"] + 0.5)

    def test_client_consumption_matches_rescued_plus_guaranteed(self):
        overview = json.loads((WEB_OUT / "overview.json").read_text())
        clients = json.loads((WEB_OUT / "clients.json").read_text())
        rescued = sum(c["totals"]["rescuedMwh"] for c in clients)
        self.assertAlmostEqual(rescued, overview["totals"]["rescuedMwh"], delta=max(5.0, rescued * 1e-4))

    def test_firm_offers_are_within_forecast(self):
        for path in sorted(WEB_OUT.glob("hours-*.json")):
            for row in json.loads(path.read_text())["rows"]:
                self.assertLessEqual(row["firm"], row["forecast"] + 0.5)


if __name__ == "__main__":
    unittest.main()
