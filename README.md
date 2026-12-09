# N-1-1 contingency screening: live demo (DC and AC)

An interactive, browser-only demo of the N-1-1 bounding-set method on the public IEEE 118-bus test system, covering:

- *Minimum Bounding Sets for N-1-1 Branch Contingencies Under Thermal and Voltage Limits in Linear Network Models*
- *N-1-1 Bounding Sets Beyond Branches in Linear Network Models: Injection Elements, Adjustment, and Corrective Redispatch*
- *Certified AC N-1-1 Contingency Screening Using Guaranteed Bounds on the Error of the Linear Prediction*

The **DC / AC** switch in the top bar picks the model.

- **DC:** the bounding set over pairs of branches and generators (103 of 26,491 pairs), with no redispatch, and every branch first outage under corrective redispatch. A lost unit's output is picked up by the remaining units pro rata to base output. Flows are computed in the browser from the exported base flows, LODF and PTDF matrices.
- **AC:** the certified AC screening, with four variants: fixed generator voltages (with the corrective-redispatch study: every first outage's verdict, and the 131 P6 pairs that need action, each played through the redispatch after the first outage and the second outage at that redispatch, or shown as not secured when no redispatch covers every second outage), generator reactive limits, breaker-to-breaker sections, and a synthetic node-breaker layout. The AC states were solved ahead of time and are replayed as exported; the page runs no power flow. Each export replays every bounding pair's certified criteria and stops if any differs.

The two P6 assumptions (no redispatch, corrective redispatch) are separate result sets and are never shown together.

A smaller demo of the linear extension alone is in [p6-linear-demo](https://github.com/TimThacker/p6-linear-demo).

## Layout

- `docs/`: the site GitHub Pages serves (`main`, `/docs`).
- `docs/index.html`: the page, maintained here.
- `build.py`: copies the renderer, the DC viewer (from p6-linear-demo), the AC viewer and helpers (from contingency-suite) and the exported case data into `docs/`. `docs/BUILD.txt` records the source commits.

Rebuild after any source changes, and preview locally:

```
python build.py
python serve.py 8769
```

three.js is loaded from unpkg, so the page needs an internet connection.
