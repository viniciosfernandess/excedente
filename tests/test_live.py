"""Live runs of stage 06: the champion of a week is rebuilt exactly from the recorded cycles, and each preset covers
whole days that hold every hour the player shows.

Run: .venv/bin/python -m unittest discover -s tests -v
"""

import json
import re
import unittest
from datetime import date, timedelta

from engine.config import ROOT
from engine.live.window import PRESETS, champion_at, monday_of, window_days
from engine.outcome.weekly import OUT


class Champion(unittest.TestCase):
    def test_rebuilt_champion_at_the_last_week_is_the_recorded_final_one(self):
        for engine in ("load", "generation", "congestion", "surplus"):
            run = json.loads((OUT / f"{engine}_claude.json").read_text())
            last = date.fromisoformat(run["weeks"][-1]["week"])
            config, version, _, before = champion_at(engine, last)
            self.assertEqual(config, run["summary"]["final"], engine)
            self.assertEqual(version, run["weeks"][-1]["version"], engine)
            self.assertTrue(all(r["week"] < last.isoformat() for r in before))

    def test_first_week_is_the_2025_recipe(self):
        run = json.loads((OUT / "surplus_claude.json").read_text())
        config, version, lineage, before = champion_at("surplus", date.fromisoformat(run["weeks"][0]["week"]))
        self.assertEqual(config, run["summary"]["start"])
        self.assertEqual((version, lineage, before), (1, [], []))


class Windows(unittest.TestCase):
    def test_presets_cover_the_hours_shown_with_whole_days(self):
        for preset, (first, hour, hours) in PRESETS.items():
            start, end = window_days(preset)
            last_day = first + timedelta(days=(hour + hours - 1) // 24)  # day of the last hour shown
            self.assertEqual((start, end), (first, last_day + timedelta(days=1)), preset)
            self.assertLessEqual((end - start).days, 3, preset)  # a short window keeps a live run within minutes

    def test_server_presets_match_the_player(self):
        source = (ROOT / "src" / "presentation" / "Player.tsx").read_text()
        player = {m[0]: (int(m[1]), int(m[2]), int(m[3])) for m in re.findall(r'id: "(\w+)".*?day: (\d+), hour: (\d+), hours: (\d+)', source)}
        server = {k: ((first - date(2026, 1, 1)).days, hour, hours) for k, (first, hour, hours) in PRESETS.items()}
        self.assertEqual(player, server)

    def test_monday_of(self):
        self.assertEqual(monday_of(date(2026, 8, 12)), date(2026, 8, 10))
        self.assertEqual(monday_of(date(2026, 8, 10)), date(2026, 8, 10))


if __name__ == "__main__":
    unittest.main()
