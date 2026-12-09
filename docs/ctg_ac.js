// Contingency viewer, AC model: replays the AC-exact N-1-1 (P6) bounding pairs, the pairs without an
// AC solution, the corrective redispatch after each first contingency, the P6 pairs under that redispatch and
// AC N-1 from solved AC states (the page does not run Newton). Data: data/ctg/<case>_<tag>.json, written by
// contingency-suite scripts/export_ctg_ac_viz.py, with the pairs of export_ctg_ac_corrective_pairs.py merged in
// by p6-demo/build.py. This copy is maintained in p6-demo (the P6 pairs under corrective redispatch).
import { GridView, PALETTE, mountScopeControl, mountSchemeControl, mountLegend } from "./gridview/gridview.js";
import { ssoCheck, ssoLede, ssoMetrics, ssoPanel, ssoPill, ssoScreenMetrics } from "./ctg_sso.js";
import { initialAssumption, mountAssumption } from "./ctg_assume.js";

const $ = (id) => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const CASE = Q.get("case") || "case118";
const VARIANTS = { ac: "Fixed PV", ac_qlim: "Reactive limits", ac_sections_tapped: "Sections", ac_sections_breakers: "Node-breaker" };
const TAG = VARIANTS[Q.get("variant")] ? Q.get("variant") : "ac";
// event families per P6 assumption (see ctg.js)
const FAMILIES = {
  p6: { label: "AC bounding", assume: ["none"], hint: "Pairs of outages that set the worst AC value of some bus voltage or line flow over its limit, with no adjustment between the outages. Each is replayed from its solved AC states." },
  p6_corr: { label: "P6 pairs", assume: ["corrective"], hint: "The P6 pairs that need action: every pair that violates a limit with no adjustment, and the witness pair of every insecure first outage. Each plays the first outage, the second with no action, then, when the first outage is proven secure, the proven redispatch after it and the same second outage again at that redispatch. The redispatch is chosen after the first outage and before the second is known, so it must cover every second outage." },
  p6_first: { label: "P6 first outages", assume: ["corrective"], hint: "Every first outage of a P6 event: is there a redispatch within the ramp limit that keeps the post-outage state and every second outage inside all limits? Proven secure (with a guaranteed bracket on the least redispatch), proven insecure (with a witness second outage), or undecided." },
  no_solution: { label: "No AC solution", assume: ["none"], hint: "Pairs where Newton from the base point does not converge and the screening test proves no solution: typically voltage collapse. Not excluded; these need study." },
  p1: { label: "P1 (AC)", assume: ["none", "corrective"], hint: "Single outages, solved in AC. The ratings and voltage bands are calibrated from the branch outages, so those are within limits at this loading." },
};
const pct = (x) => (x === null || !isFinite(x) ? "–" : `${(100 * x).toFixed(0)} %`);
const pu = (x, d = 3) => (x == null ? "–" : `${x.toFixed(d)} pu`);
const mwf = (x) => (x == null ? "–" : `${x.toFixed(1)} MW`);

let D, nl, nb, rate, vlo, vhi, pq, assume, fam = Q.get("fam") || "p6", ev = null, steps = [], si = 0, playing = true, whatIf = [];
let shown = null; // the state drawn now (interpolated)
let anim = null, timer = null, focused = false, autoFocus = true;

// ------------------------------------------------------------------ elements and solved AC states
const branchesOf = (o) => (D.elements ? D.elements[o] : [o]);
const outOf = (els) => [...new Set(els.flatMap(branchesOf))];
function stateOf(els, ctl = false) { // the state with the elements ``els`` out (at the first's control if ctl)
  if (!els.length) return D.states.base;
  if (ctl === "pair") return D.states[`${Math.min(...els)},${Math.max(...els)}|u${els[0]}`];
  if (ctl) return D.states[`${els.join(",")}|u`];
  if (els.length === 1) return D.states[`${els[0]}`];
  return D.states[`${Math.min(...els)},${Math.max(...els)}`];
}
const loadingOf = (st, out = []) => st.s.map((s, k) => (out.includes(k) ? 0 : s / rate[k]));
const maxLoading = (st, out = []) => Math.max(...loadingOf(st, out));
const argmaxLoading = (st, out = []) => { const l = loadingOf(st, out); return l.indexOf(Math.max(...l)); };
const excess = (st, i) => Math.max(vlo[i] - st.vm[i], st.vm[i] - vhi[i]); // > 0 outside the bus's band
function worstBus(st) {
  let b = pq[0];
  for (const i of pq) if (excess(st, i) > excess(st, b)) b = i;
  return b;
}
// the SSO screen's record of an event (a first contingency's is its N-1 event's)
const firstOf = (k) => D.p6_first?.find((f) => f.k === k);
const ssoOf = (e) => (!e || e.whatIf || fam === "p6_corr" ? null : fam === "p6_first" ? D.p1.find((x) => x.k === e.k)?.sso_detail : e.sso_detail);
function compName(id) { // a planted series-compensated line "from-to-ckt" (external numbers)
  const [a, b, c] = id.split("-"), k = D.branches.findIndex((x) => busNo(x.f) === +a && busNo(x.t) === +b && x.ckt === c);
  return k >= 0 ? brName(k) : id;
}

// ------------------------------------------------------------------ labels
const busNo = (i) => D.buses[i].id;
function brName(k) {
  const b = D.branches[k];
  return `${b.xfmr ? "T " : ""}${busNo(b.f)}–${busNo(b.t)}${b.ckt !== "1" ? ` (${b.ckt})` : ""}`;
}
const elName = (o) => { const br = branchesOf(o); return br.length === 1 ? brName(br[0]) : `[${br.map(brName).join(" + ")}]`; };
const evName = (e) => (fam === "p1" || fam === "p6_first" ? elName(e.k) : `${elName(e.k)} → ${elName(e.j)}`);
function critName(c) {
  return c.kind === "flow" ? `${brName(c.m)} at ${pct(c.loading)} of its MVA rating`
    : `Bus ${busNo(c.bus)}${c.part === "split" ? " (split-off part)" : ""} ${c.dir} at ${c.vm.toFixed(3)} pu (limit ${c.limit.toFixed(3)})`;
}
// node-breaker layout: what the breakers' opening did beyond taking the zones' own branches out
function topoNote(st, els) {
  const t = st?.topo;
  if (!t) return "";
  const own = new Set(outOf(els)), extra = t.out.filter((k) => !own.has(k));
  const bits = [`${t.opened} breakers open`];
  if (extra.length) bits.push(`also lost: ${extra.map(brName).join(", ")} (left open at one end)`);
  if (t.dead.length) bits.push(`bus${t.dead.length > 1 ? "es" : ""} ${t.dead.map(busNo).join(", ")} isolated with ${t.dead.length > 1 ? "their" : "its"} load or unit`);
  if (t.split.length) bits.push(`bus ${t.split.map(busNo).join(", ")} split (${t.extra.map(([b, v]) => `part at ${v.toFixed(3)} pu`).join(", ")})`);
  if (t.inj_lost.length) bits.push(`injection at bus ${t.inj_lost.map(busNo).join(", ")} isolated and lost`);
  return ` · ${bits.join("; ")}`;
}
const TAG_PILL = { "breakers:split": "bus split", "breakers:isolated_injection": "injection lost", "breakers:extra_branch": "extra branch" };
const critShort = (c) => (c.kind === "flow" ? pct(c.loading) : `${c.vm.toFixed(3)} pu`);
const critSeverity = (c) => (c.kind === "flow" ? c.loading - 1 : Math.abs(c.vm - c.limit) / c.limit);
const bracketText = (b) => (!b ? "–" : b.upper_mw === 0 ? "0 MW" : `[${b.lower_mw.toFixed(1)}, ${b.upper_mw.toFixed(1)}] MW`);
function firstPill(f) {
  if (!f) return "";
  return { secure_no_action: `<span class="pill secure">no action</span>`, secure_redispatch: `<span class="pill secure">redispatch</span>`,
    insecure: `<span class="pill insecure">insecure</span>`, undecided: `<span class="pill shed">undecided</span>` }[f.status] ?? "";
}
function statusPill(e) {
  const sp = ssoPill(ssoOf(e));
  return [statusPill0(e), sp].filter(Boolean).join(" ");
}
function statusPill0(e) {
  if (fam === "no_solution") return `<span class="pill insecure">no AC solution</span>`;
  if (fam === "p6_first") return firstPill(e);
  if (fam === "p6_corr") return CORR_PILL[e.outcome] + (e.witness.includes(e.j) ? ` <span class="pill" title="the second outage of the insecurity proof">witness</span>` : "");
  if (fam === "p6") {
    const nv = e.criteria.filter((c) => c.kind === "voltage").length, nf = e.criteria.length - nv;
    return [nv ? `<span class="pill shed">${nv} V</span>` : "", nf ? `<span class="pill insecure">${nf} MVA</span>` : "",
      ...(e.tags ?? []).map((t) => `<span class="pill" title="node-breaker event: not the outage of its two zones; solved on its own post-event network">${TAG_PILL[t] ?? t}</span>`)].join(" ");
  }
  return e.converged ? "" : `<span class="pill insecure">no AC solution</span>`;
}
const CORR_PILL = { corrected: `<span class="pill secure">corrected</span>`, no_action: `<span class="pill secure">no action</span>`,
  not_secured: `<span class="pill insecure">not secured</span>`, undecided: `<span class="pill shed">undecided</span>` };
function worstSub(st, out) {
  const k = argmaxLoading(st, out), b = worstBus(st), x = excess(st, b);
  return `Most loaded: ${brName(k)} at ${pct(st.s[k] / rate[k])} · bus ${busNo(b)} at ${st.vm[b].toFixed(3)} pu, ${x > 0 ? `${x.toFixed(3)} pu outside` : `${(-x).toFixed(3)} pu inside`} its band`;
}
function redispatchVec(f) {
  const u = new Array(nb).fill(0);
  for (const [b, v] of Object.entries(f?.redispatch ?? {})) u[+b] += v;
  return u;
}

// ------------------------------------------------------------------ steps for an event
function buildSteps(e) {
  const base = D.states.base;
  const S = [{ chip: "Base case", title: "Base case", sub: `${D.title}, ${nl} circuits, AC power flow at loading ${D.lam} (${D.variant})`, st: base, out: [], mark: [], reveal: true }];
  const step = (chip, title, els, extra = {}) => {
    const st = extra.st ?? stateOf(els, extra.ctl), out = st?.topo?.out ?? outOf(els);
    S.push({ chip, title, sub: (extra.sub ?? worstSub(st, out)) + (extra.noSolution ? "" : topoNote(st, els)), st, out, mark: extra.mark ?? [argmaxLoading(st, out)], buses: extra.buses, u: extra.u, noSolution: extra.noSolution });
  };
  if (e.whatIf) {
    const [k, j] = e.whatIf;
    step("Outage 1", `${elName(k)} out`, [k]);
    if (j !== undefined) step("Outage 2", `${elName(j)} out too`, [k, j]);
  } else if (fam === "p6") {
    const { k, j } = e, c = e.criteria[0];
    const m = e.criteria.filter((x) => x.kind === "flow").map((x) => x.m);
    const buses = e.criteria.filter((x) => x.kind === "voltage").map((x) => x.bus);
    step("Outage 1", `${elName(k)} out`, [k], { mark: m, buses });
    step("Outage 2", `${elName(j)} out, no adjustment`, [k, j], { mark: m, buses, sub: `${critName(c)}: the certified worst case${e.criteria.length > 1 ? `, and ${e.criteria.length - 1} more` : ""}` });
  } else if (fam === "p6_first") {
    const k = e.k;
    step("Outage", `${elName(k)} out`, [k]);
    if (e.status === "secure_redispatch" && stateOf([k], true)) {
      step("Redispatch", `Redispatch ${e.bracket.upper_mw.toFixed(1)} MW`, [k], { ctl: true, u: redispatchVec(e), sub: `Proven secure for every second outage; least redispatch in ${bracketText(e.bracket)}` });
    } else if (e.status === "insecure" && e.witness.length) {
      const j = e.witness[0], st = stateOf([k, j]);
      if (st) step("Witness", `${elName(j)} out too (the witness)`, [k, j], { sub: `No redispatch within the ramp limit keeps this second outage inside every limit (Theorems D2–D3) · ${worstSub(st, outOf([k, j]))}` });
    }
  } else if (fam === "p6_corr") {
    const { k, j } = e, f = firstOf(k);
    step("Outage 1", `${elName(k)} out`, [k]);
    if (stateOf([k, j])) step("No action", `${elName(j)} out, no adjustment`, [k, j]);
    else step("No action", `${elName(j)} out, no adjustment: no AC solution`, [k, j], { st: stateOf([k]), mark: [], noSolution: true, sub: "Newton from the base point does not converge: no AC operating point after both outages without action. Shown: the state before the second outage." });
    if (e.outcome === "corrected" && stateOf([k], true) && stateOf([k, j], "pair")) {
      step("Redispatch", `After ${elName(k)}: redispatch ${f.bracket.upper_mw.toFixed(1)} MW`, [k], { ctl: true, u: redispatchVec(f), sub: `A control proven to keep every second outage inside every limit (Theorem D1); least redispatch in ${bracketText(f.bracket)}` });
      step("Outage 2", `${elName(j)} out, at the redispatch`, [k, j], { ctl: "pair", u: redispatchVec(f) });
    }
  } else if (fam === "no_solution") {
    const { k, j } = e;
    step("Outage 1", `${elName(k)} out`, [k]);
    step("Outage 2", `${elName(j)} out too: no AC solution`, [k, j], { st: stateOf([k]), mark: [], noSolution: true, sub: "Newton from the base point does not converge and the screening test proves no solution, typically voltage collapse. Shown: the state before the second outage." });
  } else if (stateOf([e.k])) {
    step("Outage", `${elName(e.k)} out`, [e.k]);
  }
  S.push({ chip: "Verdict", verdict: true });
  return S;
}

// ------------------------------------------------------------------ rendering a step
function drawStep(i, animate = true) {
  si = i;
  const s = steps[i], last = steps.filter((x) => !x.verdict).at(-1);
  const sv = s.verdict ? last : s;
  [...$("timeline").children].forEach((b, j) => { b.classList.toggle("on", j === i); b.classList.toggle("done", j < i); });
  $("progress").style.width = `${(100 * (i + 1)) / steps.length}%`;
  const v = s.verdict ? verdict() : s;
  $("title").textContent = v.title;
  $("subtitle").textContent = v.sub;
  $("sOut").textContent = sv.out.length;
  const mx = sv.noSolution ? null : maxLoading(sv.st, sv.out);
  $("sMax").textContent = sv.noSolution ? "no solution" : pct(mx);
  $("sMax").style.color = sv.noSolution || mx > 1 + 1e-9 ? "var(--bad)" : "";
  if (s.reveal) { if (focused) { gv.fit(); focused = false; } }
  else if (!s.verdict && autoFocus) {
    const near = new Set(sv.buses ?? []);
    for (const k of [...sv.out, ...sv.mark]) { near.add(D.branches[k].f); near.add(D.branches[k].t); }
    (sv.u ?? []).forEach((x, b) => { if (Math.abs(x) > 0.05) near.add(b); });
    if (near.size) { gv.focus([...near]); focused = true; }
  }
  cancelAnimationFrame(anim);
  const to = sv.st, from = shown && animate ? shown.st : to, t0 = performance.now(), dur = 900;
  const um = sv.u ? Math.max(1e-6, ...sv.u.map(Math.abs)) : 1;
  const lerp = (a, b, e) => b.map((x, k) => a[k] + (x - a[k]) * e);
  const go = () => {
    const a = Math.min(1, (performance.now() - t0) / dur), e = a * a * (3 - 2 * a);
    const st = { vm: lerp(from.vm, to.vm, e), pf: lerp(from.pf, to.pf, e), s: lerp(from.s, to.s, e) };
    st.pf = st.pf.map((x, k) => (sv.out.includes(k) ? 0 : x));
    gv.setState({ vm: st.vm, pf: st.pf, loading: loadingOf(st, sv.out), out: sv.out, mark: sv.mark,
      busValue: sv.u ? sv.u.map((x) => x / um) : undefined, busHalf: 1 });
    if (a < 1) anim = requestAnimationFrame(go);
  };
  go();
  shown = { st: to, out: sv.out, u: sv.u };
  renderTable();
}
function play(from = 0) {
  clearTimeout(timer);
  playing = true;
  $("play").textContent = "❚❚";
  let i = from;
  const speed = +$("speed").value;
  const next = () => {
    if (steps[i].reveal) gv.setReveal(0);
    drawStep(i);
    if (steps[i].reveal) {
      const t0 = performance.now();
      const grow = () => { const p = (performance.now() - t0) / (2200 / speed); gv.setReveal(p); if (p < 1) requestAnimationFrame(grow); };
      grow();
    }
    if (i < steps.length - 1 && playing) timer = setTimeout(() => { i++; next(); }, (steps[i].reveal ? 3200 : 2600) / speed);
  };
  next();
}

// ------------------------------------------------------------------ verdict and result panel
// limits to the precision of the exported states (|V| to 1e-5 pu, MVA to 0.01): a proven control may sit on a limit
const TOL_LD = 1e-3, TOL_V = 2e-5;
function within(s) {
  const mx = maxLoading(s.st, s.out), b = worstBus(s.st), x = excess(s.st, b);
  return { ok: mx <= 1 + TOL_LD && x <= TOL_V, mx, b, x };
}
const FIRST_VERDICT = {
  secure_no_action: (f) => ({ title: "Secure with no action", sub: "Every second outage stays inside every limit without redispatch (Theorem D1).", ok: true }),
  secure_redispatch: (f) => ({ title: `Secured by redispatch: ${bracketText(f.bracket)}`, sub: `The least redispatch within the ramp limit is in this bracket (guaranteed upper bound from a proven control; lower bound from the guaranteed-sensitivity LP${f.bracket.stage === "cover" ? " and its cover" : ""}).${f.qlim_lower_mw != null ? ` With generator reactive limits it is at least ${f.qlim_lower_mw.toFixed(1)} MW.` : ""}`, ok: true }),
  insecure: (f) => ({ title: "Insecure: no redispatch secures it", sub: `No control within the ramp limit keeps every second outage inside its limits (Theorems D2–D3)${f.witness.length ? `; witness: ${f.witness.map(elName).join(", ")}` : ""}.`, ok: false }),
  undecided: () => ({ title: "Undecided", sub: "Neither proved secure nor insecure within the time budget; likely insecure.", ok: false }),
};
const CORR_VERDICT = {
  corrected: (e) => ({ title: "Corrected by redispatch", sub: `After ${elName(e.k)}, the proven redispatch (least redispatch in ${bracketText(e.bracket)}) keeps this second outage, and every other one, inside every limit (Theorem D1).`, ok: true }),
  no_action: (e) => ({ title: "Secure with no action", sub: `${elName(e.k)} is proven secure for every second outage without redispatch (Theorem D1).`, ok: true }),
  not_secured: (e) => ({ title: "Not secured by redispatch", sub: `No single redispatch within the ramp limit, chosen after ${elName(e.k)} and before the second outage is known, keeps every second outage inside its limits (Theorems D2–D3)${e.witness.includes(e.j) ? "; this pair is the proof's witness" : e.witness.length ? `; witness: ${elName(e.k)} → ${e.witness.map(elName).join(", ")}` : ""}. Needs another measure (operating guide, load shed, a planned fix).`, ok: false }),
  undecided: (e) => ({ title: "Undecided", sub: `Neither proof closed for ${elName(e.k)} within the time budget; likely not secured.`, ok: false }),
};
function verdict() {
  const e = ev, last = steps.filter((x) => !x.verdict).at(-1);
  if (fam === "no_solution" && !e.whatIf) return { title: "No AC solution", sub: `After ${elName(e.k)}, the outage of ${elName(e.j)} leaves no AC operating point the method can find. Study it (P-V/Q-V margins, reactive support).`, ok: false };
  if (fam === "p6_first" && !e.whatIf) return FIRST_VERDICT[e.status](e);
  if (fam === "p6_corr" && !e.whatIf) return CORR_VERDICT[e.outcome](e);
  if (fam === "p6" && !e.whatIf) {
    const nv = e.criteria.filter((c) => c.kind === "voltage").length, nf = e.criteria.length - nv;
    const parts = [nv ? `${nv} voltage` : "", nf ? `${nf} thermal` : ""].filter(Boolean).join(" and ");
    return { title: `Sets the worst case of ${parts} criteri${e.criteria.length > 1 ? "a" : "on"}`, sub: `${critName(e.criteria[0])}, with no adjustment between the outages.`, ok: false };
  }
  const w = within(last);
  const what = `worst loading ${pct(w.mx)}, bus ${busNo(w.b)} ${w.x > 0 ? `${w.x.toFixed(3)} pu outside` : `${(-w.x).toFixed(3)} pu inside`} its band`;
  return { title: w.ok ? "Within limits" : "Over a limit", sub: `${e.whatIf ? "A what-if outage, no adjustment" : "Single contingency, AC"}: ${what}.`, ok: w.ok };
}

function renderResult() {
  const e = ev, v = verdict(), real = steps.filter((s) => !s.verdict && !s.noSolution);
  $("rTitle").textContent = e.whatIf ? `What-if: ${e.whatIf.map(elName).join(" → ")}` : evName(e);
  $("verdictText").textContent = `${v.title}. ${v.sub}`;
  const badges = [`<span class="badge ${v.ok ? "ok" : "bad"}">${v.ok ? "✓" : "✗"} ${v.title}</span>`];
  const checks = [];
  if (fam === "p6" && !e.whatIf) {
    const st = stateOf([e.k, e.j]);
    let all = true;
    for (const c of e.criteria) {
      const replay = c.kind === "flow" ? st.s[c.m] / rate[c.m] : st.vm[c.bus];
      const ok = Math.abs(replay - (c.kind === "flow" ? c.loading : c.vm)) < 2e-3;
      all &&= ok;
      checks.push([`Certified ${critName(c)}; replayed ${c.kind === "flow" ? pct(replay) : pu(replay)}`, ok]);
    }
    if (all) badges.push(`<span class="badge ok">✓ Certificate reproduced</span>`);
  } else {
    checks.push([v.title, v.ok]);
  }
  const sc = ssoCheck(ssoOf(e));
  if (sc) checks.splice(Math.min(checks.length, 7), 0, sc);
  $("badges").innerHTML = badges.join("");
  $("checks").innerHTML = checks.slice(0, 8).map(([t, ok]) => `<div class="check ${ok ? "ok" : "bad"}">${t}<b>${ok ? "✓" : "✗"}</b></div>`).join("")
    + (checks.length > 8 ? `<div class="check ok">… and ${checks.length - 8} more criteria, all in the Certificate tab</div>` : "");
  const metric = (label, val, small = "") => `<div class="metric"><span>${label}</span><b>${val}${small ? `<small>${small}</small>` : ""}</b></div>`;
  const ms = real.map((s) => metric(s.chip, pct(maxLoading(s.st, s.out)), "max"));
  ms.push(...real.map((s) => { const b = worstBus(s.st); return metric(`${s.chip}, worst |V|`, s.st.vm[b].toFixed(3), `pu · bus ${busNo(b)}`); }));
  const f = fam === "p6_first" ? e : fam === "p6_corr" ? firstOf(e.k) : null;
  if (f && !e.whatIf && f.bracket) { ms.push(metric("Least redispatch", bracketText(f.bracket))); ms.push(metric("Bracket gap", pct(f.bracket.gap))); }
  if (f && !e.whatIf && f.qlim_lower_mw != null) ms.push(metric("With reactive limits, at least", f.qlim_lower_mw.toFixed(1), "MW"));
  if (fam === "p6" && !e.whatIf) ms.push(metric("Tied worst pairs", Math.max(...e.criteria.map((c) => c.tied_pairs))));
  ms.push(...ssoMetrics(ssoOf(e), metric));
  $("metrics").innerHTML = ms.join("");
  const S = D.summary, p6 = S.p6, bf = S.brute_force, cr = S.corrective;
  const scr = [];
  if (assume === "none") {
    scr.push(metric("Non-islanding pairs", p6.pairs.toLocaleString()),
      metric("Bounding set", p6.bounding_set),
      metric("Proved without a power flow", p6.proved_by_direct_test.toLocaleString()),
      metric("Newton solves", p6.newton_solves.toLocaleString(), `vs ${p6.pairs.toLocaleString()}`),
      metric("Violated voltage criteria", p6.violated_voltage),
      metric("Violated thermal criteria", p6.violated_flow),
      metric("No AC solution", p6.no_solution));
    if (bf) {
      scr.push(metric("CPU, screen vs brute force", `${bf.cpu_screen.toFixed(0)} / ${bf.cpu_brute.toFixed(0)}`, "s"));
      scr.push(metric("Faster than brute force", `${bf.speedup}×`));
      scr.push(metric("Unsafe exclusions", bf.unsafe_exclusions));
    } else scr.push(metric("Search time", (p6.seconds.setup + p6.seconds.search).toFixed(0), "s"));
  } else {
    const st = cr.statuses;
    scr.push(metric("First outages", cr.first_contingencies));
    scr.push(metric("Secure, no action", st.secure_no_action ?? 0));
    scr.push(metric("Secure with redispatch", st.secure_redispatch ?? 0));
    scr.push(metric("Proven insecure", st.insecure ?? 0));
    scr.push(metric("Undecided", st.undecided ?? 0));
    scr.push(metric("Median bracket gap", pct(cr.median_gap)));
    const pc = S.p6_corr;
    if (pc) {
      scr.push(metric("P6 pairs needing action", pc.pairs));
      scr.push(metric("Pairs corrected by redispatch", pc.outcomes.corrected ?? 0));
      scr.push(metric("Pairs not secured", pc.outcomes.not_secured ?? 0));
    }
  }
  $("screenLabel").textContent = assume === "none" ? "THE SCREEN THAT FOUND IT · NO REDISPATCH" : "THE STUDY THAT DECIDED IT · CORRECTIVE REDISPATCH";
  scr.push(...ssoScreenMetrics(S.sso, metric));
  $("screen").innerHTML = scr.join("");
  stageChart(real);
  voltageChart(real);
}

function stageChart(real) {
  const svg = $("stageChart"), W = 520, H = 220, M = { l: 44, r: 12, t: 26, b: 42 };
  const vals = real.map((s) => maxLoading(s.st, s.out));
  const ymax = Math.max(1.3, ...vals) * 1.08, x0 = M.l, x1 = W - M.r, y = (v) => H - M.b - (v / ymax) * (H - M.t - M.b);
  const bw = (x1 - x0) / Math.max(1, vals.length);
  let h = "";
  for (const t of [0, 0.5, 1, 1.5, 2, 2.5, 3].filter((t) => t <= ymax)) h += `<line x1="${x0}" x2="${x1}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${x0 - 6}" y="${y(t) + 3}" text-anchor="end">${t * 100}</text>`;
  h += `<line x1="${x0}" x2="${x1}" y1="${y(1)}" y2="${y(1)}" stroke="var(--bad)" stroke-dasharray="4 3"/><text x="${x0 + 4}" y="${y(1) - 4}">MVA rating</text>`;
  vals.forEach((v, i) => {
    const xa = x0 + i * bw + bw * 0.18, w = bw * 0.64, c = v > 1 + TOL_LD ? "var(--bad)" : v > 0.9 ? "var(--warn)" : "var(--accent)";
    h += `<rect x="${xa}" y="${y(v)}" width="${w}" height="${H - M.b - y(v)}" rx="3" fill="${c}" opacity="0.85"/>`;
    h += `<text x="${xa + w / 2}" y="${y(v) - 4}" text-anchor="middle" style="fill:var(--ink)">${(100 * v).toFixed(0)}</text>`;
    real[i].chip.replace(", ", ",\n").split("\n").forEach((l, j) => (h += `<text x="${xa + w / 2}" y="${H - M.b + 14 + j * 11}" text-anchor="middle">${l}</text>`));
  });
  svg.innerHTML = h;
}
function voltageChart(real) {
  // lowest and highest PQ-bus |V| at each stage, against the 0.95–1.05 floor every band contains
  const svg = $("rdChart"), W = 520, H = 220, M = { l: 44, r: 12, t: 20, b: 42 };
  const rng = real.map((s) => { const v = pq.map((i) => s.st.vm[i]); return [Math.min(...v), Math.max(...v)]; });
  const lo = Math.min(0.94, ...rng.map((r) => r[0])) - 0.01, hi = Math.max(1.06, ...rng.map((r) => r[1])) + 0.01;
  const x0 = M.l, x1 = W - M.r, y = (v) => H - M.b - ((v - lo) / (hi - lo)) * (H - M.t - M.b), bw = (x1 - x0) / Math.max(1, rng.length);
  let h = "";
  for (const t of [0.9, 0.95, 1, 1.05, 1.1].filter((t) => t > lo && t < hi)) h += `<line x1="${x0}" x2="${x1}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/><text x="${x0 - 6}" y="${y(t) + 3}" text-anchor="end">${t.toFixed(2)}</text>`;
  for (const t of [0.95, 1.05]) h += `<line x1="${x0}" x2="${x1}" y1="${y(t)}" y2="${y(t)}" stroke="var(--warn)" stroke-dasharray="4 3"/>`;
  h += `<text x="${x0 + 4}" y="${y(1.05) - 4}">each bus's band includes 0.95–1.05</text>`;
  rng.forEach(([a, b], i) => {
    const s = real[i], bad = pq.some((k) => excess(s.st, k) > TOL_V), xa = x0 + i * bw + bw * 0.38, w = bw * 0.24;
    h += `<rect x="${xa}" y="${y(b)}" width="${w}" height="${Math.max(2, y(a) - y(b))}" rx="3" fill="${bad ? "var(--bad)" : "var(--accent)"}" opacity="0.85"/>`;
    h += `<text x="${xa + w / 2}" y="${y(b) - 4}" text-anchor="middle" style="fill:var(--ink)">${b.toFixed(3)}</text>`;
    h += `<text x="${xa + w / 2}" y="${y(a) + 12}" text-anchor="middle" style="fill:var(--ink)">${a.toFixed(3)}</text>`;
    s.chip.replace(", ", ",\n").split("\n").forEach((l, j) => (h += `<text x="${xa + w / 2}" y="${H - M.b + 22 + j * 11}" text-anchor="middle">${l}</text>`));
  });
  svg.innerHTML = h;
}

let tab = "lines";
function renderTable() {
  const el = $("table"), s = steps[si]?.verdict ? steps.filter((x) => !x.verdict).at(-1) : steps[si];
  if (!s) return;
  const row = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  const head = (cells) => `<tr>${cells.map((c) => `<th>${c}</th>`).join("")}</tr>`;
  const st = s.st;
  if (tab === "lines") {
    const ld = loadingOf(st, s.out), idx = [...ld.keys()].sort((a, b) => ld[b] - ld[a]).slice(0, 25);
    el.innerHTML = `<table>${head(["Circuit", "MW (from end)", "MVA", "Base MVA", "Rating (MVA)", "Loading", "Note"])}${idx.map((k) => row([brName(k), st.pf[k].toFixed(1), st.s[k].toFixed(1), D.states.base.s[k].toFixed(1), rate[k].toFixed(1), pct(ld[k]), s.mark.includes(k) ? "monitored" : ""])).join("")}</table>`;
  } else if (tab === "redispatch") {
    const idx = pq.slice().sort((a, b) => excess(st, b) - excess(st, a)).slice(0, 25);
    el.innerHTML = `<table>${head(["Bus", "|V| (pu)", "Base |V|", "Band low", "Band high", "Margin (pu)"])}${idx.map((i) => row([busNo(i), st.vm[i].toFixed(4), D.states.base.vm[i].toFixed(4), vlo[i].toFixed(3), vhi[i].toFixed(3), (-excess(st, i)).toFixed(4)])).join("")}</table>`;
  } else if (tab === "moves") {
    const f = fam === "p6_first" ? ev : fam === "p6_corr" ? firstOf(ev.k) : null;
    const ent = Object.entries(f?.redispatch ?? {}).sort((a, b) => b[1] - a[1]);
    el.innerHTML = ent.length ? `<table>${head(["Bus", "Move (MW)"])}${ent.map(([b, v]) => row([busNo(+b), v.toFixed(2)])).join("")}</table>`
      : `<div class="empty">${f ? (f.status === "secure_redispatch" ? "No control stored for this first outage." : "No redispatch in this verdict.") : "No adjustment in this event."}</div>`;
  } else if (tab === "sso") {
    el.innerHTML = ssoPanel(ssoOf(ev), D.summary.sso, compName);
  } else if (tab === "cert") {
    const c = ev.whatIf ? { whatIf: ev.whatIf.map(elName) } : { ...ev, ...(fam === "p6" ? { exclusion_certificate: D.summary.exclusion_certificate } : {}) };
    el.innerHTML = `<pre>${JSON.stringify(c, null, 1).replace(/[<>&]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[ch])}</pre>`;
  } else {
    const col = { p6: ["Worst criterion", (e) => critName(e.criteria[0])], p1: ["Max loading", (e) => pct(e.max_loading)],
      p6_first: ["Least redispatch", (e) => bracketText(e.bracket)], no_solution: ["", () => ""],
      p6_corr: ["Least redispatch after the first outage", (e) => bracketText(e.bracket)] }[fam];
    el.innerHTML = `<table>${head(["Event", "Status", col[0]])}${D[fam].map((e) => row([evName(e), statusPill(e) || e.status, col[1](e)])).join("")}</table>`;
  }
}

// ------------------------------------------------------------------ event list
function worstOf(e) {
  if (fam === "p6") return Math.max(...e.criteria.map(critSeverity));
  if (fam === "p1") return e.max_loading ?? Infinity;
  if (fam === "p6_first") return RANKS[e.status] * 1e4 + (e.bracket?.upper_mw ?? 0);
  if (fam === "p6_corr") return RANKS[e.first_status] * 1e4 + (e.before?.max_loading ?? (stateOf([e.k, e.j]) ? maxLoading(stateOf([e.k, e.j]), outOf([e.k, e.j])) : 0));
  return Infinity;
}
const RANKS = { insecure: 3, undecided: 2, secure_redispatch: 1, secure_no_action: 0 };
function renderList() {
  const q = $("search").value.trim();
  let list = D[fam].filter((e) => !q || evName(e).split(/[^0-9]+/).includes(q) || evName(e).includes(q));
  list = list.slice().sort($("sort").value === "load" ? (a, b) => worstOf(b) - worstOf(a) : (a, b) => evName(a).localeCompare(evName(b), undefined, { numeric: true }));
  $("evlist").innerHTML = list.map((e) => {
    const val = fam === "p6" ? critShort(e.criteria[0]) : fam === "p1" ? pct(e.max_loading) : fam === "p6_first" ? (e.bracket ? bracketText(e.bracket) : "") : fam === "p6_corr" ? (e.after ? pct(e.after.max_loading) : stateOf([e.k, e.j]) ? pct(maxLoading(stateOf([e.k, e.j]), outOf([e.k, e.j]))) : "") : "";
    return `<button data-id="${e.id}" class="${ev?.id === e.id ? "on" : ""}"><span>${evName(e)}</span><span>${statusPill(e)}</span><span class="ld ${fam === "p6" || fam === "no_solution" ? "over" : ""}">${val}</span></button>`;
  }).join("");
  [...$("evlist").children].forEach((b) => (b.onclick = () => select(D[fam].find((e) => e.id === b.dataset.id))));
  const note = { p6: "Shown: the most severe certified criterion, without adjustment (MVA loading, or |V|).", p1: "Loading is the worst MVA loading after the outage.",
    p6_first: "Shown: the guaranteed bracket on the least redispatch (MW, sum of |moves|).", no_solution: "",
    p6_corr: "Shown: max MVA loading after both outages, at the proven redispatch when there is one, otherwise with no action." }[fam];
  $("listNote").textContent = `${list.length} of ${D[fam].length} events. ${note}`;
}
function families() { return Object.keys(FAMILIES).filter((k) => D[k]?.length && FAMILIES[k].assume.includes(assume)); }
function renderFamily() {
  if (!families().includes(fam)) fam = families()[0];
  mountAssumption(D, assume, (a) => { assume = a; whatIf = []; renderFamily(); select(defaultEvent()); });
  const moves = [...$("tabs").children].find((b) => b.dataset.t === "moves");
  moves.style.display = assume === "none" ? "none" : "";
  if (assume === "none" && tab === "moves") $("tabs").children[0].click();
  lede();
  $("family").innerHTML = families().map((k) => `<button data-f="${k}" class="${k === fam ? "on" : ""}">${FAMILIES[k].label} (${D[k].length})</button>`).join("");
  [...$("family").children].forEach((b) => (b.onclick = () => { fam = b.dataset.f; whatIf = []; renderFamily(); select(defaultEvent()); }));
  $("familyHint").textContent = FAMILIES[fam].hint;
  $("kicker").textContent = `${FAMILIES[fam].label.toUpperCase()} · ${assume === "none" ? "NO REDISPATCH" : "CORRECTIVE REDISPATCH"} · AC · ${D.variant.toUpperCase()}`;
}
const defaultEvent = () => (fam === "p6_corr" ? D[fam].filter((e) => e.outcome === "corrected") : D[fam]).slice().sort((a, b) => (fam === "p6_corr" ? worstOf(b) % 1e4 - worstOf(a) % 1e4 : worstOf(b) - worstOf(a)))[0];
function select(e, autoplay = true) {
  ev = e;
  steps = buildSteps(e);
  $("timeline").innerHTML = steps.map((s) => `<button>${s.chip}</button>`).join("");
  [...$("timeline").children].forEach((b, i) => (b.onclick = () => { playing = false; clearTimeout(timer); $("play").textContent = "▶"; gv.setReveal(1); drawStep(i); }));
  renderList();
  renderResult();
  const url = new URL(location.href);
  url.searchParams.set("case", CASE); url.searchParams.set("model", "ac"); url.searchParams.set("fam", fam); url.searchParams.set("assume", assume);
  if (TAG !== "ac") url.searchParams.set("variant", TAG); else url.searchParams.delete("variant");
  if (e.whatIf) url.searchParams.delete("ev"); else url.searchParams.set("ev", e.id);
  history.replaceState(null, "", url);
  if (autoplay) play(0); else { gv.setReveal(1); drawStep(steps.length - 1, false); }
}

// ------------------------------------------------------------------ setup
const toast = (msg = "Pinch or Ctrl + scroll to zoom") => { $("toast").textContent = msg; $("toast").classList.add("show"); clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").classList.remove("show"), 1800); };
const elOfBranch = (k) => (D.elements ? D.elements.findIndex((b) => b.includes(k)) : k);
const gv = new GridView($("view"), {
  onWheelHint: () => toast(),
  onHover: (bus, xy, br) => {
    const tip = $("tip");
    if (!shown || (bus === null && br === null)) { tip.style.display = "none"; return; }
    const st = shown.st;
    if (bus !== null) {
      const b = D.buses[bus], mv = shown.u?.[bus];
      tip.innerHTML = `<b>Bus ${b.id}</b> · ${b.type}<br>|V| ${st.vm[bus].toFixed(4)} pu${b.vlo != null ? `<br>band ${b.vlo.toFixed(3)}–${b.vhi.toFixed(3)}` : "<br>held by its generator"}${b.pd > 0 ? `<br>load ${b.pd} MW` : ""}${mv ? `<br>redispatch ${mwf(mv)}` : ""}`;
    } else {
      const out = shown.out.includes(br), o = elOfBranch(br);
      tip.innerHTML = `<b>${brName(br)}</b>${D.elements && branchesOf(o).length > 1 ? `<br>section ${elName(o)}` : ""}${out ? " · out of service" : `<br>${st.pf[br].toFixed(1)} MW, ${st.s[br].toFixed(1)} of ${rate[br].toFixed(0)} MVA · ${pct(st.s[br] / rate[br])}`}<br><i>click to take out</i>`;
    }
    Object.assign(tip.style, { display: "block", left: xy[0] + 14 + "px", top: xy[1] + 10 + "px" });
  },
  onPick: (h) => {
    if (h.branch === undefined) return;
    const k = elOfBranch(h.branch);
    if (k < 0 || !stateOf([k])) { toast("No solved AC state for this outage (it islands buses)"); return; }
    let next = whatIf.includes(k) ? whatIf.filter((x) => x !== k) : [...whatIf, k].slice(-2);
    if (next.length && !stateOf(next)) {
      // AC states are solved ahead of time: single outages, the bounding pairs and the witness pairs
      toast("No solved AC state for this pair: the export holds single outages and the pairs the study names");
      next = [k];
    }
    whatIf = next;
    if (!whatIf.length) { select(defaultEvent()); return; }
    select({ id: "whatif", whatIf: whatIf.slice() }, false);
  },
});

for (const b of $("modes").children) b.onclick = () => {
  [...$("modes").children].forEach((x) => x.classList.toggle("on", x === b));
  gv.setMode(b.dataset.m);
  const url = new URL(location.href); url.searchParams.set("view", b.dataset.m); history.replaceState(null, "", url);
};
$("zin").onclick = () => gv.zoomBy(1.25);
$("zout").onclick = () => gv.zoomBy(0.8);
$("zfit").onclick = () => { gv.fit(); focused = false; };
const spinBtn = $("zspin");
spinBtn.classList.toggle("on", gv.autoRotate);
spinBtn.onclick = () => { gv.setAutoRotate(!gv.autoRotate); spinBtn.classList.toggle("on", gv.autoRotate); };
mountScopeControl($("scope"), gv);
mountSchemeControl($("schemes"), gv);
mountLegend($("legend"), gv, { extra: (g) => {
  const p = PALETTE[g.theme ?? "dark"];
  return `<div>dots = real power, faster = more MW</div>
    <div>out of service<i class="bar" style="background:${p.out}"></i></div>
    <div>monitored element<i class="bar" style="background:${p.mark}"></i></div>
    <div>redispatch down<i class="grad" style="background:linear-gradient(90deg,${p.vlow},${p.vmid},${p.vhigh})"></i>up</div>
    <div>transformer<i style="background:${p.xfmr}"></i></div><div>generator<i style="background:${p.gen}"></i></div>`;
} });
$("zfull").onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $("stage").requestFullscreen());
$("play").onclick = () => {
  if (playing) { playing = false; clearTimeout(timer); $("play").textContent = "▶"; }
  else play(si >= steps.length - 1 ? 0 : si + 1);
};
$("replay").onclick = () => play(0);
$("run").onclick = () => play(0);
$("search").oninput = renderList;
$("sort").onchange = renderList;
$("clearWhatif").onclick = (e) => { e.preventDefault(); whatIf = []; select(defaultEvent()); };
$("copyLink").onclick = () => navigator.clipboard?.writeText(location.href);
$("theme").onclick = () => {
  const th = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = th;
  gv.setTheme(th);
};

// the texts that differ from the DC page
$("tab2").textContent = "Bus voltages";
$("tab2").insertAdjacentHTML("afterend", `<button data-t="moves">Redispatch</button>`);
for (const b of $("tabs").children) b.onclick = () => { tab = b.dataset.t; [...$("tabs").children].forEach((x) => x.classList.toggle("on", x === b)); renderTable(); };
$("chart1Label").textContent = "WORST LOADING AT EACH STAGE · % of MVA rating";
$("chart2Label").textContent = "PQ BUS VOLTAGES AT EACH STAGE · lowest to highest |V|";
$("how").innerHTML = `
  <div><div class="k">01 · prove</div><b>Most pairs never need a power flow</b><p>A screening test on each pair proves an AC solution exists inside a box that bounds every PQ voltage and line flow. If the box cannot reach a criterion's worst value, the pair is excluded for it. Pairs the test cannot settle are solved by Newton; a pair without a solution is listed, not excluded.</p></div>
  <div><div class="k">02 · adjust, or not</div><b>Two assumptions, two answers</b><p>With no redispatch the outages run back to back and the bounding set is the answer. With corrective redispatch, after each first outage: a control proven secure for every second outage (Theorem D1), or a proof that none exists within the ramp limit (Theorems D2–D3). The least redispatch is bracketed by a guaranteed-sensitivity LP whose remainders hold uniformly over the controls.</p></div>
  <div><div class="k">03 · verdict</div><b>Certified, then written to .con</b><p>No redispatch: the bounding set and the pairs without an AC solution (no_redispatch/). Corrective redispatch: the insecure, undecided and redispatch-secured first outages (redispatch/). Each event keeps the certificate that set its status.</p></div>`;

const resp = await fetch(`data/ctg/${CASE}_${TAG}.json`);
if (!resp.ok) { $("lede").textContent = `No ${VARIANTS[TAG]} export for ${CASE}: run scripts/export_ctg_ac_viz.py ${CASE} --tag ${TAG}.`; throw new Error("no data"); }
D = await resp.json();
nl = D.branches.length; nb = D.buses.length; rate = D.branches.map((b) => b.rate);
vlo = D.buses.map((b) => b.vlo); vhi = D.buses.map((b) => b.vhi);
pq = D.buses.flatMap((b, i) => (b.vlo != null ? [i] : []));

// variant switch: the AC runs exported for this case
const avail = await Promise.all(Object.keys(VARIANTS).map(async (t) => [t, t === TAG || (await fetch(`data/ctg/${CASE}_${t}.json`, { method: "HEAD" })).ok]));
$("family").insertAdjacentHTML("beforebegin", `<div class="seg small" id="variant" style="margin-bottom:8px">${avail.filter(([, ok]) => ok).map(([t]) => `<button data-v="${t}" class="${t === TAG ? "on" : ""}">${VARIANTS[t]}</button>`).join("")}</div>`);
for (const b of $("variant").children) b.onclick = () => {
  if (b.dataset.v === TAG) return;
  const u = new URL(location.href);
  u.searchParams.set("variant", b.dataset.v);
  for (const k of ["fam", "ev", "assume"]) u.searchParams.delete(k);
  location.href = u;
};

const modelText = { ac: "polar Newton, generators held at their voltage set points, no reactive limits",
  ac_qlim: "polar Newton with generator reactive limits: a generator at a limit holds its Q and lets its voltage go (switching); only the voltage criteria are screened in this model, so line loading is shown for reference",
  ac_sections_tapped: "polar Newton, fixed PV; each element is a breaker-to-breaker section (a line with a breakerless tap goes out with its tap)",
  ac_sections_breakers: "polar Newton, fixed PV, on a synthetic node-breaker layout (rings up to six positions, breaker-and-a-half beyond, breakerless taps and radial units; the public case has no breaker data). Each element is a breaker-to-breaker zone; every event is solved on the network its breakers leave, so a pair can lose a branch neither outage loses alone, split a bus, or isolate a load or unit" }[TAG];
$("shown").innerHTML = `Solved AC power flows (${modelText}) at loading ${D.lam}, exported ahead of time for the base case, every single outage, every bounding pair and, with the corrective study, the states at each proven control; the page does not solve anything. Ratings: ${D.rating_rule}. Voltage: ${D.band_rule}; PV and slack buses are held by their generators and not monitored. Line colours are MVA loading (amber from 90 %, red past 100 %); bus colours are |V| against each bus's own band, or the redispatch on steps that have one. Corrective redispatch follows Part D's setting: normal ratings in both stages, a ramp limit of 10 % of Pmax, no second-stage action. Every bounding pair's certified criteria are replayed from the exported states when the data is written, every state at a proven control is checked inside every limit, and the export stops if either fails. Bus layout is Kamada-Kawai, since the case has no coordinates.`;
$("dlJson").href = `data/ctg/${CASE}_${TAG}.json`;
$("sBuses").textContent = nb; $("sCircuits").textContent = nl;
function lede() {
const p6 = D.summary.p6, bf = D.summary.brute_force, cr = D.summary.corrective;
if (assume === "corrective") {
  $("lede").textContent = `With corrective redispatch after the first outage (AC, ${D.variant}): of ${cr.first_contingencies} first outages of ${D.title}, ${(cr.statuses.secure_no_action ?? 0) + (cr.statuses.secure_redispatch ?? 0)} are proven secure, ${cr.statuses.insecure ?? 0} proven insecure and ${cr.statuses.undecided ?? 0} undecided.${D.summary.p6_corr ? ((pc) => ` Of the ${pc.pairs} P6 pairs that need action, ${pc.outcomes.corrected ?? 0} are corrected by a proven redispatch, ${pc.outcomes.not_secured ?? 0} are not (their first outage is proven insecure) and ${pc.outcomes.undecided ?? 0} are undecided.`)(D.summary.p6_corr) : ""}` + ssoLede(D.summary.sso);
  return;
}
$("lede").textContent = `With no redispatch between the outages, AC screening of ${D.title} (${D.variant}) found ${p6.bounding_set} pairs, out of ${p6.pairs.toLocaleString()}, that set the worst value of every violated ${D.qlim ? "voltage" : "voltage and thermal"} criterion; ${p6.proved_by_direct_test.toLocaleString()} pairs were excluded without a power flow.${bf ? ` Screening plus the remaining solves took ${bf.cpu_screen.toFixed(0)} s of CPU against ${bf.cpu_brute.toFixed(0)} s for Newton on every pair (${bf.speedup}×), with ${bf.unsafe_exclusions} unsafe exclusions.` : ""}${D.summary.breakers ? ((b) => ` Node-breaker events: ${b.p1_valid} P1 zones (${b.layout.multi_branch_elements} take out several branches); ${(b.pair_kinds["extra branch"] ?? 0) + (b.pair_kinds.split ?? 0) + (b.pair_kinds["isolated injection"] ?? 0)} pairs are not the outage of their two zones (${b.pair_kinds.split ?? 0} split a bus, ${b.pair_kinds["isolated injection"] ?? 0} isolate an injection, ${b.pair_kinds["extra branch"] ?? 0} lose an extra branch) and are always solved, never excluded.`)(D.summary.breakers) : ""}`;
$("lede").textContent += ssoLede(D.summary.sso);
}
gv.setLimits({ loading: { warn: 0.9, viol: 1, max: 1.5 }, vm: { lo: vlo, hi: vhi, warn: 0.01, max: 0.05 } });
gv.setNetwork({ buses: D.buses.map((b) => ({ ...b, label: String(b.id) })), branches: D.branches, gens: D.gens.map((g) => ({ bus: g.bus })) });
const view = Q.get("view");
if (view) [...$("modes").children].find((b) => b.dataset.m === view)?.click();
assume = initialAssumption(D, Q.get("assume"));
renderFamily();
select(D[fam].find((e) => e.id === Q.get("ev")) ?? defaultEvent());
