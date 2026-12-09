"""Assemble the static demo site (certified AC N-1-1 screening, IEEE 118) in docs/ from the sibling checkouts.

    python build.py

The demo shows the AC study only (fixed generator voltages, the run with both P6 assumptions). It copies:
- gridview's renderer (gridview.js, colors.js, gridview.css) into docs/gridview/;
- contingency-suite's helper modules (ctg_assume.js, ctg_sso.js), with the renderer import made relative so
  the site works under a GitHub Pages sub-path;
- contingency-suite's AC export gui/static/data/ctg/case118_ac.json, with the SSO screen's fields removed (that
  screen is separate work) and the P6 pairs under corrective redispatch merged in as ``p6_corr``, with their
  states (case118_ac_corrective_pairs.json, from the suite's scripts/export_ctg_ac_corrective_pairs.py).

docs/index.html and docs/ctg_ac.js are maintained here by hand. ctg_ac.js started as the suite's
gui/static/ctg_ac.js and is cut down to two lists (the worst pairs with no redispatch, the P6 pairs under
corrective redispatch); the build checks it and never overwrites it. Files from the earlier DC and AC demo that
the page no longer uses are removed from docs/. docs/BUILD.txt records the source commits.
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEV = HERE.parent
GRIDVIEW = DEV / "gridview" / "src" / "gridview" / "static"
SUITE = DEV / "contingency-suite"
VIEWER = SUITE / "gui" / "static"
DATA = VIEWER / "data" / "ctg"
OUT = HERE / "docs"
CASE = "case118"
STALE = ("ctg.js", f"data/ctg/{CASE}.json", f"data/ctg/{CASE}_ac_qlim.json",
         f"data/ctg/{CASE}_ac_sections_tapped.json", f"data/ctg/{CASE}_ac_sections_breakers.json")


def commit(repo: Path) -> str:
    try:
        sha = subprocess.run(["git", "-C", str(repo), "rev-parse", "--short", "HEAD"],
                             capture_output=True, text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "-C", str(repo), "status", "--porcelain"],
                               capture_output=True, text=True, check=True).stdout.strip()
        return sha + (" (with uncommitted changes)" if dirty else "")
    except (subprocess.CalledProcessError, FileNotFoundError):
        return "unknown"


def strip_sso(d: dict) -> dict:
    for fam in ("p1", "p6", "p6_first", "no_solution"):
        for e in d.get(fam, []):
            e.pop("sso", None)
            e.pop("sso_detail", None)
            if "tags" in e:
                e["tags"] = [t for t in e["tags"] if not str(t).startswith("sso")]
    d.get("summary", {}).pop("sso", None)
    d["options_table"] = [r for r in d.get("options_table", []) if not r["option"].startswith("SSO")]
    return d


def relative_import(text: str, name: str) -> str:
    text = text.replace('from "/gridview/gridview.js"', 'from "./gridview/gridview.js"')
    assert "/gridview/" not in text.replace("./gridview/", ""), f"absolute gridview path left in {name}"
    return text


def main() -> None:
    (OUT / "gridview").mkdir(parents=True, exist_ok=True)
    (OUT / "data" / "ctg").mkdir(parents=True, exist_ok=True)

    for name in ("gridview.js", "colors.js", "gridview.css"):
        shutil.copy2(GRIDVIEW / name, OUT / "gridview" / name)
    for name in ("ctg_assume.js", "ctg_sso.js"):
        text = relative_import((VIEWER / name).read_text(encoding="utf-8"), name)
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
    ac = (OUT / "ctg_ac.js").read_text(encoding="utf-8")  # maintained here; check it, never overwrite it
    relative_import(ac, "ctg_ac.js")
    if "p6_corr" not in ac:
        raise RuntimeError("docs/ctg_ac.js is not the p6-demo copy (no p6_corr list)")

    a = strip_sso(json.loads((DATA / f"{CASE}_ac.json").read_text(encoding="utf-8")))
    cp = json.loads((DATA / f"{CASE}_ac_corrective_pairs.json").read_text(encoding="utf-8"))
    if cp["lam"] != a["lam"]:
        raise RuntimeError("corrective pairs and the AC export are at different loadings")
    a["p6_corr"] = cp["p6_corr"]
    a["states"].update({k: v for k, v in cp["states"].items() if k not in a["states"]})
    a["summary"]["p6_corr"] = cp["summary"]
    dst = OUT / "data" / "ctg" / f"{CASE}_ac.json"
    dst.write_text(json.dumps(a, separators=(",", ":")), encoding="utf-8")

    for rel in STALE:
        (OUT / rel).unlink(missing_ok=True)
    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    (OUT / "BUILD.txt").write_text(
        f"gridview          {commit(DEV / 'gridview')}\n"
        f"contingency-suite {commit(SUITE)}\n"
        f"data              contingency-suite gui/static/data/ctg/{CASE}_ac.json and "
        f"{CASE}_ac_corrective_pairs.json (merged), SSO fields removed\n"
        f"ctg_ac.js         maintained in p6-demo (from the suite's gui/static/ctg_ac.js, cut down to the AC demo)\n",
        encoding="utf-8", newline="\n")
    print(f"built {OUT}; {dst.name} {dst.stat().st_size // 1024} kB")


if __name__ == "__main__":
    main()
