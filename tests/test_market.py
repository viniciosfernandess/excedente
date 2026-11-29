"""Market checks: price ladder, consumer agents built from real data and their daily rules.

Run: .venv/bin/python -m unittest discover -s tests -v
"""

import unittest

import numpy as np
import pandas as pd

from engine.market.clients import INCIDENT_RATE, RAINY_IRRIGATION, day_availability, generate_clients
from engine.market.prices import NORMAL_PRICE, PLD_FLOOR_2026, offer_price, price_share


class PriceLadder(unittest.TestCase):
    def test_last_minute_is_cheapest_and_everything_below_normal(self):
        firm, extra = offer_price("firm", "BR"), offer_price("extra", "BR")
        regional, urgent = offer_price("firm", "Z:any"), offer_price("urgent", "Z:any")
        self.assertLess(urgent, regional)
        self.assertEqual(regional, PLD_FLOOR_2026)
        self.assertLess(regional, extra)
        self.assertLess(extra, firm)
        self.assertLess(firm, NORMAL_PRICE)
        self.assertAlmostEqual(price_share("firm", "BR"), firm / NORMAL_PRICE, places=3)

    def test_planned_offers_behind_a_bottleneck_use_the_regional_price(self):
        for kind in ("firm", "extra", "reinforcement"):
            self.assertEqual(offer_price(kind, "U:pátio"), PLD_FLOOR_2026)


class Agents(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clients = generate_clients()

    def test_agents_cover_every_subsystem_with_plausible_sizes(self):
        regions = {c.region for c in self.clients}
        self.assertEqual(regions, {"N", "NE", "SE", "S"})
        flex = sum(c.flex_mw for c in self.clients)
        self.assertGreater(flex, 1000)  # a national market, not a handful of clients
        self.assertLess(flex, 20000)  # the adoption scenario: about 13 GW, a sixth of the average load
        self.assertTrue(all(c.flex_mw > 0 and 0 < c.reliability <= 1 for c in self.clients))

    def test_agents_from_data_say_where_their_size_comes_from(self):
        from_data = [c for c in self.clients if c.municipalities > 0]
        self.assertTrue(from_data)
        self.assertTrue(all("IBGE" in c.source for c in from_data))

    def test_day_ahead_agents_cannot_react_within_the_day(self):
        for c in self.clients:
            self.assertEqual(c.auto is not None, c.intraday)


class DailyRoom(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.clients = generate_clients()

    def room(self, day: str, holiday: bool = False, seed: int = 1) -> np.ndarray:
        return day_availability(self.clients, pd.Timestamp(day), holiday, np.random.default_rng(seed))

    def test_shiftable_industry_stops_on_sundays_and_holidays(self):
        rest = np.array([c.rest_days for c in self.clients])
        self.assertTrue(rest.any())
        self.assertTrue((self.room("2026-08-09")[rest] == 0).all())  # a Sunday
        self.assertTrue((self.room("2026-09-07", holiday=True)[rest] == 0).all())

    def test_irrigation_needs_less_water_in_the_rainy_season(self):
        irrigation = [i for i, c in enumerate(self.clients) if c.kind == "irrigation" and c.region == "NE"]
        rainy, dry = self.room("2026-03-11", seed=3), self.room("2026-09-09", seed=3)
        both = [i for i in irrigation if rainy[i] > 0 and dry[i] > 0]
        self.assertTrue(both)
        self.assertTrue(all(abs(rainy[i] - RAINY_IRRIGATION * dry[i]) < 1e-9 for i in both))

    def test_incidents_take_a_small_share_of_agent_days(self):
        always = [i for i, c in enumerate(self.clients) if not c.rest_days and c.kind != "irrigation"]
        out = np.mean([(self.room("2026-08-12", seed=s)[always] == 0).mean() for s in range(40)])
        self.assertAlmostEqual(out, INCIDENT_RATE, delta=0.02)


if __name__ == "__main__":
    unittest.main()
