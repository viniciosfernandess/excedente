# Excedente

Software for Brazil's grid operator (ONS) that forecasts the wind and solar output about to be curtailed and sells
it in advance to flexible companies, instead of throwing it away. It is replayed hour by hour over January–October
2026 with real ONS data, and wrapped in an interactive presentation.

**Live:** https://excedente-production.up.railway.app

## What is in the repository

| Part | Where | What it is |
|---|---|---|
| Engine | `engine/` | The software's core, in Python: data preparation, four forecast models (load, generation of the 244 parks, grid congestion, total surplus), the weekly Outcome Engine that improves them, the market (offers, simulated companies, settlement) and the live server |
| Software | `src/software/` | The operator's console: control centre, parks, market, forecasts and results. It only shows what could be known at the moment on screen |
| Client app | `src/client/`, `cliente.html` | The portal of a company buying surplus, following the console's clock |
| Presentation | `src/presentation/`, `index.html` | The stages around the software: the 3D map of curtailment (01), the national panorama (02), the software (03), the 2026 results (04), how it was built (05) and the software running a chosen period (06) |
| Shared | `src/shared/` | Number formatting and the ONS dataset types used by both apps |
| Data for the screens | `public/data/` | Exported by the engine and by `scripts/export_map_data.py` |
| Tests | `tests/` | Engine, market, Outcome and live-run checks |

## How it works

1. **Forecasts.** Each model is a gradient-boosted tree trained on 2025–2026 ONS data and weather. Every day at 20:00
   it forecasts the next day using only data measured up to then (`engine/clock.py`), and corrects the next hour as
   measurements arrive.
2. **Outcome Engine** (`engine/outcome/`). Every Monday, per model: an evaluator reports where it is failing, Claude
   (as architect) proposes changes, a tester retrains with them and a judge in code accepts only changes that beat the
   current champion over the previous eight weeks; a guard rolls back chains that start to lose.
3. **Market** (`engine/market/`). The day-ahead surplus becomes firm and extra offers; intraday reinforcements and
   urgent offers cover what changes. 589 simulated companies, sized from real regional data (ONS load, EPE, IBGE),
   take them by price, hour, notice and daily room. Prices in `engine/market/prices.py`.
4. **Live runs** (`engine/live/`). Stage 06 can redo a chosen window on the server from real data: the four models
   are trained again, the Outcome cycle calls Claude, and the market runs with the fresh forecasts (about three
   minutes). Retraining peaks at about 10.6 GB, so the deployed server keeps it off (`LIVE_RUNS` unset) and stage 06
   says so; the replay it plays is the recorded one.

## 2026 results (replay, Jan–Oct)

- 17.41 TWh of the 33.46 TWh curtailed sold (52.0%), R$ 1.36 billion to the plants, R$ 2.67 billion saved by the
  companies; 117,937 of the 592,844 park-hours with curtailment fully sold.
- Mean weekly day-ahead accuracy, Outcome champion vs. the 2025 champion kept fixed:

| Model | Promotions | Rolled back | Outcome | Fixed |
|---|---|---|---|---|
| Load | 3 | 1 | 97.56% | 97.51% |
| Generation | 0 | 0 | 74.08% | 74.08% |
| Congestion (F1) | 5 | 1 | 51.79% | 51.23% |
| Surplus | 10 | 2 | 65.28% | 65.05% |

Simulated on purpose: the companies (agents built from real data), the price table and the bottleneck side (consumers
within 250 km of a congested line). Everything else is real ONS, ANEEL and IBGE open data.

## Run

```bash
npm install
npm run dev                     # presentation and software on http://localhost:5173
```

Engine (Python 3.9, `requirements.txt` in a `.venv`):

```bash
.venv/bin/python -m engine.fetch            # download ONS, weather and IBGE data into data/
.venv/bin/python -m engine.run_all          # prepare tables, train the 2025 champions, replay, export
.venv/bin/python -m engine.outcome.replay   # the 2026 replay with the weekly Outcome Engines
.venv/bin/python -m unittest discover -s tests -v
```

Live runs locally (the Claude key is read from `ANTHROPIC_API_KEY` or `.env.local`, on the server only):

```bash
npm run build && PORT=8787 LIVE_RUNS=1 .venv/bin/python -m engine.live.server   # site + live runs on http://localhost:8787
```

## Deploy

The `Dockerfile` builds the site and the Python server. The data the live runs read (~680 MB packed) is not in git:
`scripts/pack_live_data.sh` packs it, it is published as the `live-data-v1` release asset, and the image downloads it
at build time. Live runs need `LIVE_RUNS=1` and about 11 GB of memory, more than the Railway Hobby plan's 8 GB, so
they are off there. With them on, the service needs `ANTHROPIC_API_KEY` (optionally `LIVE_BUDGET_USD`, default US$ 2.00;
past it a heuristic architect takes over); one live run at a time, a short queue, one new run per address a minute. The
service sleeps when nobody is using it.
