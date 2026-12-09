"""Assemble the static demo site (DC and AC N-1-1 screening) in docs/ from the sibling checkouts.

    python build.py

Copies, without changing the sources:
- gridview's renderer (gridview.js, colors.js, gridview.css) into docs/gridview/;
- the DC viewer maintained in p6-linear-demo (docs/ctg.js: branch and generator pairs, pro-rata pickup);
- contingency-suite's helper modules (ctg_assume.js, ctg_sso.js), with the renderer import made relative so
  the site works under a GitHub Pages sub-path;
- the exported case118 data from contingency-suite gui/static/data/ctg/: the DC export with the Part A
  mixed bounding set (case118_mixed.json -> case118.json) and the AC exports (case118_ac*.json), with
  the SSO screen's fields removed (that screen is separate work). The fixed-PV AC export gets the P6 pairs
  under corrective redispatch (case118_ac_corrective_pairs.json, from the suite's
  scripts/export_ctg_ac_corrective_pairs.py) merged in as ``p6_corr``, with their states.

docs/index.html and docs/ctg_ac.js are maintained here by hand. ctg_ac.js started as the suite's
gui/static/ctg_ac.js (footer line removed, renderer import relative) and adds the P6 pairs under corrective
redispatch; the build checks it and never overwrites it. docs/BUILD.txt records the source commits.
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
LINEAR = DEV / "p6-linear-demo"
OUT = HERE / "docs"
CASE = "case118"
AC_TAGS = ("ac", "ac_qlim", "ac_sections_tapped", "ac_sections_breakers")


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
    for fam in ("p1", "p6", "p6_first", "no_solution", "p6_mixed"):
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
        raise RuntimeError("docs/ctg_ac.js is not the p6-demo copy (no p6_corr family)")
    dc = relative_import((LINEAR / "docs" / "ctg.js").read_text(encoding="utf-8"), "ctg.js")
    (OUT / "ctg.js").write_text(dc, encoding="utf-8", newline="\n")

    d = json.loads((DATA / f"{CASE}_mixed.json").read_text(encoding="utf-8"))
    if "p6_mixed" not in d:
        raise RuntimeError("run contingency-suite scripts/export_ctg_viz_mixed.py first")
    d = strip_sso(d)
    for row in d["options_table"]:  # the suite's run covers branches; the mixed export adds generators
        if row["option"] == "Elements":
            row.update(value="branches and generators",
                       meaning="P1: every branch, generator and shunt. P6 with no redispatch: pairs of branches "
                               "and generators (Part A); a lost unit's output is picked up by the others pro "
                               "rata to base output. P6 corrective: branch first outages")
    (OUT / "data" / "ctg" / f"{CASE}.json").write_text(json.dumps(d, separators=(",", ":")), encoding="utf-8")
    sizes = {}
    for tag in AC_TAGS:
        a = strip_sso(json.loads((DATA / f"{CASE}_{tag}.json").read_text(encoding="utf-8")))
        if tag == "ac":  # the P6 pairs under corrective redispatch
            cp = json.loads((DATA / f"{CASE}_ac_corrective_pairs.json").read_text(encoding="utf-8"))
            if cp["lam"] != a["lam"]:
                raise RuntimeError("corrective pairs and the AC export are at different loadings")
            a["p6_corr"] = cp["p6_corr"]
            a["states"].update({k: v for k, v in cp["states"].items() if k not in a["states"]})
            a["summary"]["p6_corr"] = cp["summary"]
        dst = OUT / "data" / "ctg" / f"{CASE}_{tag}.json"
        dst.write_text(json.dumps(a, separators=(",", ":")), encoding="utf-8")
        sizes[tag] = dst.stat().st_size // 1024

    (OUT / ".nojekyll").write_text("", encoding="utf-8")
    (OUT / "BUILD.txt").write_text(
        f"gridview          {commit(DEV / 'gridview')}\n"
        f"contingency-suite {commit(SUITE)}\n"
        f"p6-linear-demo    {commit(LINEAR)} (docs/ctg.js, the DC viewer)\n"
        f"data              contingency-suite gui/static/data/ctg/{CASE}_mixed.json, {CASE}_ac*.json and "
        f"{CASE}_ac_corrective_pairs.json (merged into {CASE}_ac.json), SSO fields removed\n"
        f"ctg_ac.js         maintained in p6-demo (from the suite's gui/static/ctg_ac.js; adds the P6 pairs "
        f"under corrective redispatch)\n",
        encoding="utf-8", newline="\n")
    print(f"built {OUT}; AC data kB: {sizes}")


if __name__ == "__main__":
    main()
