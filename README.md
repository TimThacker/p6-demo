# Certified AC N-1-1 contingency screening: live demo

An interactive, browser-only demo of *Certified AC N-1-1 Contingency Screening Using Guaranteed Bounds on the Error of the Linear Prediction* on the public IEEE 118-bus test system (fixed generator voltages, branch outages).

Two P6 assumptions, two separate result sets:

- **No redispatch:** the outages back to back. 13,238 of 15,502 pairs are proven within limits without a power flow; the rest are solved. The list holds the 88 pairs that set the worst case of each limit that is exceeded.
- **Corrective redispatch:** generators may move after the first outage, within a ramp limit. The list holds the 131 pairs that need action. Each plays the first outage, the second with no action and, when the first outage is proven secure, the proven redispatch and the second outage again at that redispatch: 15 corrected, 102 not secured, 14 undecided.

The AC states were solved ahead of time and are replayed as exported; the page runs no power flow. The export replays every worst pair's certified criteria, and checks every state at a proven redispatch inside every limit, and stops if either fails.

The linear-model demo (branch and generator pairs) is in [p6-linear-demo](https://github.com/TimThacker/p6-linear-demo).

## Layout

- `docs/`: the site GitHub Pages serves (`main`, `/docs`).
- `docs/index.html` and `docs/ctg_ac.js`: the page and its viewer, maintained here.
- `build.py`: copies the renderer, the helper modules and the exported AC data (from contingency-suite) into `docs/`. `docs/BUILD.txt` records the source commits.

Rebuild after any source changes, and preview locally:

```
python build.py
python serve.py 8769
```

three.js is loaded from unpkg, so the page needs an internet connection.
