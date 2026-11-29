# Excedente

Interactive presentation about Brazil's wasted clean energy: wind and solar output that the
grid operator (ONS) curtails. Stage 01 is a holographic 3D map of every ONS-dispatched wind
and solar plant with its Jan–Oct 2026 data.

## Run

```bash
npm install
npm run dev
```

## Data

All numbers come from public open data:

- ONS — constrained-off of wind and solar plants (summary per conjunto and detail per plant, 30 min)
- ANEEL SIGA — plant registry (coordinates, municipality, capacity)
- IBGE — state outlines (malhas API)

`npm run data` rebuilds `public/data/*.json` from `data/` (needs `.venv` with `duckdb`).
Official curtailment exists per conjunto ("pátio"); per-plant curtailment is an estimate that
adds up to the official total within ~2%. See `analysis/export_web_data.py`.

## Stage 03 · Solution 1 (ONS console + client portal)

A software for the grid operator that forecasts the surplus that would be curtailed and sells it
in advance to flexible clients, replayed hour by hour over January–October 2026 with real data.

In stage 03 the map is gone and the screen is the software itself (`src/software`), frozen at one moment
(12/ago/2026 21:00, after the day-ahead cycle of 20:00) for the audience to browse. The control centre is
built around the day: now (live state of the 244 parks), the decisions to take with the reason for each
one, the next hours, tomorrow (published plan) and the day after (indicative), and the results of a chosen
period (today by default, 7 or 30 days, 2026 to date) with the log of past days. It only shows what the
software could know at that moment (`src/software/ops.ts`). The other screens follow the same rule and the
same period switch: the park list and one screen per park (now, tomorrow's forecast, period results), the
market (today's and tomorrow's offers, last-minute locks, bottlenecks, clients), forecasts scored on closed
months with their Outcome Engines, and results by period.

## Stages 04, 05 and 06 · the 2026 results, how we built it, and the software running

Stages 04 and 05 are full-screen animated presentations over the software (`src/software/Presentation.tsx`), which
stays underneath. Stage 04 ("Reproduzimos 2026 com o software") brings in the real 2026 of the ONS on the left and,
row by row, arrows draw to the same year with the software on the right: energy thrown away and sold, new plant
revenue, company savings, energy price, curtailment hours. Then the value created appears, with homes supplied and
the sectors that saved most; the year or any month can be picked (per-month detail in `overview.json`). Stage 05 is a
left-to-right flow: the 2025 ONS data, the four mini models (variables, trees, 2026 accuracy), the weekly Outcome
cycle (guard, evaluator, Claude as architect, tester, judge) and what it changed in 2026.

Stage 06 (`src/software/Player.tsx`) is the software itself, playing the recorded 2026 replay hour by hour from a
chosen moment (a bottleneck night, the biggest curtailment day, the day with most locks, a day-ahead plan followed
by an Outcome Monday, the week Claude Opus steps in), with play, pause, speed and a time scrubber. Every forecast,
offer, purchase and lock comes from the replay, which never saw the future; reductions of past hours count as
approved by the operator. On Mondays a panel shows each Outcome cycle as it happened: the architect, its reasoning
in its own words, every change tested and the judge's verdict (`validation.log` in `engines.json`).

"⚡ refazer ao vivo" redoes the chosen window on the server, from real ONS data and nothing pre-computed
(`engine/live/window.py`): the four champions active that week are trained on data up to the day before at 20:00
and forecast the window (scored against what the ONS measured); the surplus model's weekly Outcome cycle runs with
a real call to Claude and the tester and judge on the eight weeks before; and the market replays the window with
the fresh forecasts. The page shows each step as it happens and then plays the fresh hours in the software. A run
takes about three minutes (most of it training the congestion model) and about 2.5 GB of memory.

```bash
npm run build && PORT=8787 .venv/bin/python -m engine.live.server   # site + live runs on http://localhost:8787
```

The server (`engine/live/server.py`, standard library only) serves `dist/` and `/api/live/*`. The Claude key is
read on the server only (`ANTHROPIC_API_KEY`); live runs keep their own ledger (`data/engine/live/api_ledger.jsonl`)
and budget (`LIVE_BUDGET_USD`, default US$ 2.00; past it the heuristic architect takes over); one run at a time, a
short queue, one new run per address a minute. Python dependencies: `requirements.txt`.

Deploy (Railway): the `Dockerfile` builds the site and the Python server. The real data the live runs read (~680 MB
packed) is not in git: `scripts/pack_live_data.sh` packs it, it is uploaded as the asset of the `live-data-v1` GitHub
release, and the image downloads it at build time. Set `ANTHROPIC_API_KEY` (and optionally `LIVE_BUDGET_USD`) on the
service; app sleeping keeps it off when nobody is using it. The ledger lives in the container, so each deploy starts a
fresh live budget.

## Market: prices, consumer agents and the bottleneck side

- Prices (`engine/market/prices.py`, R$/MWh, energy only): normal contract 230, firm surplus 100, extra and reinforcement
  75, energy trapped behind a bottleneck forecast the day before (only for consumers behind it) 57.31, the 2026 PLD
  floor, and a bottleneck that appears at the last minute 40 (below the floor: a direct contract for energy that would
  otherwise be lost). In curtailment hours the spot price usually sits at the floor, so the surplus competes with the contract the
  company already pays; the plant earns instead of nothing.
- Consumer agents (`engine/market/clients.py`): built from real data, not acceptance rates. ONS 2025 load per subsystem,
  split by class with EPE national shares and spread over municipalities by IBGE municipal value added (2021) and
  population (`engine/fetch.py` downloads them), times a flexible share per sector (irrigation, water pumping, electric
  boilers, shiftable industry, cold storage, data centers); plus announced new loads (green hydrogen at Pecém, Suape
  and Açu, storage, electric fleets), labelled as simulated projects. On top of that, an adoption scenario: the ONS
  recruits and trains consumers where the surplus is (whole technical potential joins, Northeast flexibility ×3,
  adapted loads cover the 10-hour solar block) and new loads sit beside the plants (batteries, electrolysers, data
  centers: 0.4 × the mean 2025 local curtailment of each 1.5° cell, at least 20 MW, intraday). 589 agents, 13.0 GW,
  about a sixth of the mean load. Each
  agent takes an offer by rule: price at or below its value, hour inside its window, notice it can handle, daily energy
  budget left; offers are shared pro rata among the agents that can take them. Each day has its own room: shiftable
  industry stops on Sundays and holidays (half on Saturdays), irrigation needs little water in its region's rainy season,
  5% of agent-days have no room (maintenance, full production), and agents reacting within the day need 5–50 minutes to
  ramp up, so they use only part of the first hour of a last-minute offer.
- Bottleneck side (`engine/grid.py`): consumers within 250 km of a bottleneck, in the same subsystem, count as connected
  on the plants' side of the congested line (the substation-level map is a later refinement).
- 2026 replay with these rules and the Outcome forecasts: 17.41 TWh of the 33.46 TWh curtailed sold (52.0%: 55% of
  the national surplus, 61% of the systemic regional limits, 34% behind bottlenecks, where fewer consumers reach the
  plants), R$ 1.36 billion to the plants, R$ 2.67 billion saved by the companies, 79.9 thousand extra full-load hours
  and 117,937 of the 592,844 pátio-hours with curtailment fully sold. 16.05 TWh still wasted: no flexible consumer at
  that hour and place. Without the adoption scenario (today's 3.1 GW) the same year sells 11%.

## Weekly Outcome Engine in the full 2026 replay

Mean weekly day-ahead accuracy over the 43 weeks, Outcome champion against the 2025 champion kept fixed:

| Engine | Promotions | Rolled back | Outcome | Fixed champion | Weeks ahead or equal |
|---|---|---|---|---|---|
| Load | 3 | 1 | 97.56% | 97.51% | 31 of 43 |
| Generation | 0 | 0 | 74.08% | 74.08% | 43 of 43 (unchanged) |
| Congestion (F1) | 5 | 1 | 51.79% | 51.23% | 33 of 43 |
| Surplus | 10 | 2 | 65.28% | 65.05% | 32 of 43 |

Next hour: load 98.85% vs 98.83%, congestion equal, surplus 82.75% vs 82.84% (inside the guard's tolerance).
API cost: US$ 2.89 of the US$ 5.00 cap. Small but consistent day-ahead gains on three engines and no engine worse; the
first design (four-week judge, no guard) lost 1.4 points on surplus. The guard undid four promotion chains that had
started to lose, and generation found no change that passed the judge.
- Data coverage (engine tables, 2025-01-01 to 2026-10-31): curtailment, weather, spill and interchange complete; ONS
  publication gaps of a few days in the CMO and DESSEM (6 days of 2026), the daily programme (1 day of 2025), the
  programme × forecast per plant (2 days of 2025) and international interchange (13 days of 2025), treated as missing.

## Open points (to adjust later)

The agreed plan for the next stage (real price table, consumer agents from real regional data, bottleneck side) is
in `docs/next-stage-consumers.md`.

Gaps between the market simulation and the real world, kept on purpose for now:

1. **Clients are simulated agents.** Sized from real regional data with rules per sector (see above); real companies and
   their own decisions (consumer-side software) replace them later.
2. **Prices are a proposed table.** Anchored on real references (contract price, PLD floor); in the real world settlement
   goes through CCEE rules and contracts.
3. **Bottleneck side by distance.** 250 km around each bottleneck stands for the plants' side of the congested line until
   each consumer is mapped to its substation.
