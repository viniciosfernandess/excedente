# Next stage: consumer side, real prices and the bottleneck side

Agreed with the project owner on 2026-11-27. Build all of it in one go (whole country, not region by region),
then recreate 2026 with the software complete.

**Status (2026-11-28): implemented.** Final prices in `engine/market/prices.py` (normal 230, firm 100, extra and
reinforcement 75, regional 57.31, last minute 40), bottleneck side at 250 km in `engine/grid.py`, 280 consumer agents
from ONS, EPE and IBGE data in `engine/market/clients.py`, and the full 2026 replay done (see README). The proposal
below is kept as the record of what was agreed.

## 1. Price table (replaces PRICE_SHARE in engine/market/simulate.py)

Simulated but plausible, built from real public numbers (CCEE hourly PLD per submarket, PLD floor/ceiling of
2025–2026, free-market contract price indices, regulated industrial tariffs). R$/MWh, energy only (no wires or taxes).
First proposal, to calibrate with the real series:

| Situation | Who buys | Proposal | Logic |
|---|---|---|---|
| Normal | everyone, ordinary hours | ~220 | typical free-market contract: the reference |
| Surplus forecast on D-1 (firm) | partners nationwide | ~90 (~40%) | guaranteed energy agreed the day before |
| Extra and reinforcement | partners nationwide | ~65 (~30%) | not guaranteed or confirmed late |
| Regional "zebra" (locked bottleneck) | only consumers behind that bottleneck | ~40 (~18%) | energy that would be thrown away |

Key point for the pitch: in curtailment hours the PLD usually sits at the regulated floor, so the surplus competes
with the contract the company already pays, not with the spot price. Every MWh sold is new economic activity: the
plant earns instead of zero, companies get clean energy far cheaper, more companies can be served. Settlement in the
real world would go through CCEE as a new mechanism (presented as a proposal).

## 2. Bottleneck side (physical simplification)

Only consumers connected before the congested line (on the plants' side) can absorb trapped energy. Use real data
per plant/zone when available (line endpoints from engine/grid.py, substation of each consumer); otherwise a radius
of 200–300 km around the zone, inside the same subsystem (50 km is too small). The project owner accepts the radius
as the fallback.

## 3. Consumer software (replaces the 96 statistical clients of engine/market/clients.py)

Not a fixed acceptance rate. Demand is built from real data per region and each company is an agent with rules:

- Real data: ANEEL consumption by municipality/distributor, class (industrial, commercial, rural/irrigation, public
  service/water pumping) and voltage; CCEE free consumers and their consumption per submarket; ONS load per subsystem
  to check the totals; known clusters (irrigation in Petrolina–Juazeiro, western Bahia, Mossoró–Açu; data centers;
  hydrogen hubs at Pecém and Suape; cold chains; EV fleets).
- Flexibility per sector from demand-response studies (irrigation and pumping shift a lot, cold storage a few hours,
  data centers part of the load, continuous process industry almost nothing; hydrogen and EV fleets are new loads
  created for the surplus).
- Each agent: extra MW it can absorb and when, notice needed (D-1 or 1 hour), maximum price, daily budget, location
  and connection side. It accepts or refuses each offer (firm, extra, reinforcement, regional urgent) by those rules.
- Result: absorbed energy depends on where, when, notice and price. National surplus sees the whole country's demand;
  a locked bottleneck sees only the real demand behind it.
- Check against public estimates (ONS demand-response program, EPE studies) so it is not optimistic.
- Client portal (src/client): offers received, accepted, energy consumed, savings, firm reliability.

## 4. Then: recreate 2026

Software complete and connected: the four champions improving weekly with their Outcome Engines (engine/outcome/
weekly.py, Claude architect), the ONS offering, the consumer agents deciding, settlement with the new prices. Full 43
weeks. Remaining Outcome notes: generation found no improvement yet (protected, not improved); the architect sometimes
repeats refused changes (memory should block them); API spent so far US$ 1.72 of the US$ 4 budget.
