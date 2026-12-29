# Pravah twin

**Live demo:** https://tushararorata.github.io/pravah-twin/

A small digital twin of a battery-swap cluster, built as the prototype for my Hacksmart 2.0 idea-round entry, **Pravah: closed-loop battery flow for swap networks**.

It runs one synthetic day (96 × 15-minute steps, 14 fictional stations) twice on the *same* random demand:

| | Today's rules | Pravah |
|---|---|---|
| Charging | start as soon as a charger is free | tariff-aware: in the 18:00-22:00 peak, charge only what the forecast needs |
| Stock balance | none | hourly 2-hour look-ahead, van moves charged packs from surplus to deficit stations |
| Drivers | go to their usual station | nudged to the nearest station with stock (within 3 km) |

The page shows swaps lost, average wait, peak-tariff energy, energy cost per swap, van km and nudges. It also has a side-by-side map you can play through the day and a grounded Hinglish copilot that only phrases numbers the twin supplies.

Default scenario (seed 42, demand 1.0×, 2 vans, 70% nudge compliance):
lost swaps 80 → 9, average wait 1.9 → 0.4 min, peak-tariff energy 524 → 293 kWh, energy cost per swap Rs 14.82 → Rs 12.53, for 114 van-km.
These numbers are illustrative. The baseline has no coordination at all, so real gains will be smaller and should be measured in a shadow-mode pilot.

## Run locally
No build step. Serve the folder and open it:
```
python3 -m http.server 8000
```
`sim.js` also runs under Node: `node -e 'console.log(require("./sim.js").simulate({seed:42}).pravah.k)'`.

## Full design (beyond this prototype)
LightGBM quantile forecasts per station, Google OR-Tools for the charging schedule (MILP) and van routing (CVRP), a SimPy discrete-event twin that also acts as the regression gate for planner changes, a FastAPI + React/MapLibre ops dashboard, and a WhatsApp/voice copilot that uses LLM tool calling (the LLM writes the words, the tools supply every number).

All data here is synthetic. MIT licence.
