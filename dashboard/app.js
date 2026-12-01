"use strict";
/* Token Launch Radar dashboard — reads window.RADAR from ../data.js. No network. */

const D = window.RADAR || { rows: [], live: [], model: {}, universe: {} };
const $ = (id) => document.getElementById(id);
const money = (n) => (n === null || n === undefined ? "—" : "$" + Math.round(n).toLocaleString("en-US"));
const pct = (n) => (n === null || n === undefined ? "—" : Math.round(n * 100) + "%");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const rows = D.rows || [];
const live = D.live || [];
const model = D.model || {};
const universe = D.universe || {};
const validation = model.validation || {};

/* ------------------------------------------------------------ headline */
const aggregate = rows.reduce((s, r) => s + (r.implied_value_usd || 0), 0);
$("headline").textContent =
  rows.length + " pre-token launch candidates ranked by implied launch value · " +
  (universe.watchlist ?? 0) + " watchlist protocols · " + money(aggregate) + " aggregate implied value";
$("subline").textContent =
  "Sealed snapshot as of " + (D.as_of || "—") + " · source: " + (D.source || "—") +
  " · " + (universe.protocols ?? 0) + " protocols in universe · model " + (model.version || "—");

/* ---------------------------------------------------------------- KPIs */
const farmCount = rows.filter((r) => r.farm_verdict === "farm").length;
$("kpis").innerHTML = [
  [universe.protocols ?? 0, "protocols in snapshot"],
  [universe.pre_token ?? 0, "record no token"],
  [universe.watchlist ?? 0, "watchlist (all ranked)"],
  [rows.length, "ranked candidates"],
  [money(aggregate), "aggregate implied value"],
  [farmCount, "farm verdicts"],
].map(([v, l]) => `<div class="kpi"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");

/* --------------------------------------------------------------- model */
$("formula").textContent =
  "log(mcap) = " + (model.intercept ?? "—") + " + " + (model.slope ?? "—") + " × log(TVL)" +
  "  ·  R² " + (model.r2 ?? "—") + "  ·  " + (model.comps ?? 0) + " comparables";
const bucketLabels = ["0–6 months", "6–12 months", "1–2 years", "2–3 years", "3+ years"];
$("odds-bars").innerHTML = (model.odds_bucket_rates || []).map((r, i) =>
  `<div class="bar"><span class="lab">${esc(bucketLabels[i] || "bucket " + i)}</span>` +
  `<span class="track"><span class="fill" style="width:${Math.round(r * 100)}%"></span></span>` +
  `<span class="val">${pct(r)}</span></div>`).join("");
$("validation-table").innerHTML = [
  ["Leave-one-out median |log error| (curve)", validation.loo_median_abs_log_error],
  ["Leave-one-out within 2× share", validation.loo_within_2x_share],
  ["Leave-one-out median |log error| (flat median baseline)", validation.loo_flat_median_abs_log_error],
  ["Walk-forward median |log error| (old → new)", validation.walk_forward_median_abs_log_error],
  ["Odds Brier score (cohort table, in-sample)", validation.odds_brier],
  ["Odds Brier score (flat base rate, in-sample)", validation.odds_brier_base_rate],
  ["Odds Brier score (out-of-sample, temporal split)", validation.odds_brier_oos],
  ["Odds Brier score (flat base rate, out-of-sample)", validation.odds_brier_oos_base_rate],
  ["Slope under 5/95 TVL winsorization", validation.slope_winsorized_5_95],
  ["Neighbor-median alternative, LOO |log error| (tested, not used for ranking)", validation.neighbor_loo_median_abs_log_error],
  ["Odds cohort size / global token rate", (model.odds_cohort ?? "—") + " / " + pct(model.odds_global_rate)],
  ["Uncertainty band (× implied, LOO quartiles)", "×" + (validation.band_low_mult ?? "—") + " … ×" + (validation.band_high_mult ?? "—")],
].map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v ?? "—")}</td></tr>`).join("");

/* ------------------------------------------------------------- scatter */
(function scatter() {
  const el = $("scatter");
  const pts = (D.comps || []).filter((p) => p.tvl_usd > 0 && p.mcap_usd > 0);
  if (!el || pts.length < 5 || typeof model.intercept !== "number" || typeof model.slope !== "number") return;
  const W = 520, H = 300, padL = 46, padR = 10, padT = 10, padB = 34;
  const xs = pts.map((p) => Math.log10(p.tvl_usd)), ys = pts.map((p) => Math.log10(p.mcap_usd));
  const x0 = Math.floor(Math.min(...xs)), x1 = Math.ceil(Math.max(...xs));
  const y0 = Math.floor(Math.min(...ys)), y1 = Math.ceil(Math.max(...ys));
  const X = (v) => padL + ((v - x0) / (x1 - x0)) * (W - padL - padR);
  const Y = (v) => H - padB - ((v - y0) / (y1 - y0)) * (H - padT - padB);
  const fitY = (lx) => (model.intercept + model.slope * lx * Math.LN10) / Math.LN10;
  const lo = Math.log10(validation.band_low_mult || 1), hi = Math.log10(validation.band_high_mult || 1);
  const line = (off) => `M${X(x0).toFixed(1)},${Y(fitY(x0) + off).toFixed(1)} L${X(x1).toFixed(1)},${Y(fitY(x1) + off).toFixed(1)}`;
  let g = "";
  for (let e = x0; e <= x1; e++) g += `<text x="${X(e).toFixed(1)}" y="${H - 18}" class="ax" text-anchor="middle">10^${e}</text><line x1="${X(e).toFixed(1)}" y1="${padT}" x2="${X(e).toFixed(1)}" y2="${H - padB}" class="grid"/>`;
  for (let e = y0; e <= y1; e++) g += `<text x="${padL - 6}" y="${(Y(e) + 3).toFixed(1)}" class="ax" text-anchor="end">10^${e}</text><line x1="${padL}" y1="${Y(e).toFixed(1)}" x2="${W - padR}" y2="${Y(e).toFixed(1)}" class="grid"/>`;
  const dots = pts.map((p) => `<circle cx="${X(Math.log10(p.tvl_usd)).toFixed(1)}" cy="${Y(Math.log10(p.mcap_usd)).toFixed(1)}" r="2.4" class="dot"><title>${esc(p.name)} — TVL ${money(p.tvl_usd)}, mcap ${money(p.mcap_usd)}</title></circle>`).join("");
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" class="scatter" role="img" aria-label="Scatter of comparables against the fitted curve">${g}` +
    `<path d="${line(hi)}" class="bandline"/><path d="${line(lo)}" class="bandline"/><path d="${line(0)}" class="fitline"/>${dots}` +
    `<text x="${W - padR}" y="${H - 4}" class="ax" text-anchor="end">TVL (USD, log)</text>` +
    `<text x="${padL}" y="${H - 4}" class="ax">mcap (USD, log) ↑</text></svg>`;
})();

/* ----------------------------------------------------------- integrity */
(function integrity() {
  const el = $("integrity");
  const samples = [rows[0], rows[Math.floor(rows.length / 2)], rows[rows.length - 1]].filter(Boolean);
  let ok = samples.length > 0 && typeof model.intercept === "number" && typeof model.slope === "number";
  for (const r of samples) {
    const recomputed = Math.max(1, Math.round(Math.exp(model.intercept + model.slope * Math.log(r.tvl_usd))));
    if (Math.abs(recomputed - r.implied_value_usd) > Math.max(2, r.implied_value_usd * 0.01)) ok = false;
  }
  el.textContent = ok ? "integrity: PASS — values recompute from the published curve" : "integrity: FAIL";
  el.className = "integrity " + (ok ? "pass" : "fail");
})();

/* ------------------------------------------------------------ top picks */
$("picks").innerHTML = rows.slice(0, 15).map((r) =>
  `<div class="pick" data-slug="${esc(r.slug)}"><div class="pick-head"><span class="pick-rank">#${r.rank}</span>` +
  `<b>${esc(r.name)}</b>${r.watchlist ? '<span class="badge">watchlist</span>' : ""}<span class="chip ${esc(r.farm_verdict)}">${esc(r.farm_verdict)}</span></div>` +
  `<div class="pick-grid">` +
  `<div><span>Implied</span><b>${money(r.implied_value_usd)}</b></div>` +
  `<div><span>Band</span><b>${money(r.implied_low_usd)} … ${money(r.implied_high_usd)}</b></div>` +
  `<div><span>Odds</span><b>${pct(r.launch_odds)}</b></div>` +
  `<div><span>Expected</span><b>${money(r.expected_value_usd)}</b></div>` +
  `<div><span>TVL</span><b>${money(r.tvl_usd)}</b></div>` +
  `<div><span>Neighbor median</span><b>${money(r.neighbor_median_usd)}</b></div>` +
  `</div><p class="pick-comps">Nearest live-token comps: ${esc((r.nearest_comps || []).slice(0, 3).map((c) => c.name + " (" + money(c.mcap_usd) + ")").join(" · ") || "—")}</p></div>`
).join("");
for (const el of $("picks").querySelectorAll(".pick")) {
  el.addEventListener("click", () => showDetail(el.dataset.slug));
}

/* ------------------------------------------------------------- filters */
const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort();
const chains = [...new Set(rows.flatMap((r) => r.chains || []))].sort();
for (const c of cats) $("f-cat").insertAdjacentHTML("beforeend", `<option>${esc(c)}</option>`);
for (const c of chains) $("f-chain").insertAdjacentHTML("beforeend", `<option>${esc(c)}</option>`);

const params = new URLSearchParams(location.search);
$("f-q").value = params.get("q") || "";
$("f-cat").value = params.get("cat") || "";
$("f-chain").value = params.get("chain") || "";
$("f-verdict").value = params.get("verdict") || "";
$("f-wl").checked = params.get("wl") === "1";
$("f-sort").value = params.get("sort") || "rank";

function filtered() {
  const q = $("f-q").value.trim().toLowerCase();
  const cat = $("f-cat").value, chain = $("f-chain").value, verdict = $("f-verdict").value;
  const wl = $("f-wl").checked, sort = $("f-sort").value;
  let out = rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.toLowerCase().includes(q)) &&
    (!cat || r.category === cat) &&
    (!chain || (r.chains || []).includes(chain)) &&
    (!verdict || r.farm_verdict === verdict) &&
    (!wl || r.watchlist));
  const key = { rank: (r) => r.rank, expected: (r) => -r.expected_value_usd, odds: (r) => -r.launch_odds, tvl: (r) => -r.tvl_usd }[sort] || ((r) => r.rank);
  return out.sort((a, b) => key(a) - key(b) || a.rank - b.rank);
}

function renderBoard() {
  const list = filtered();
  $("count").textContent = list.length + " of " + rows.length + " shown";
  $("board-body").innerHTML = list.map((r) =>
    `<tr data-slug="${esc(r.slug)}"><td>${r.rank}</td>` +
    `<td><b>${esc(r.name)}</b>${r.watchlist ? '<span class="badge">watchlist</span>' : ""}<br><small>${esc(r.slug)}</small></td>` +
    `<td>${esc(r.category ?? "—")}</td><td>${esc((r.chains || []).slice(0, 3).join(", "))}${(r.chains || []).length > 3 ? " +" + ((r.chains || []).length - 3) : ""}</td>` +
    `<td class="num">${money(r.tvl_usd)}</td><td class="num"><b>${money(r.implied_value_usd)}</b></td>` +
    `<td class="num">${pct(r.launch_odds)}</td><td class="num">${money(r.expected_value_usd)}</td>` +
    `<td><span class="chip ${esc(r.farm_verdict)}">${esc(r.farm_verdict)}</span></td></tr>`).join("");
  for (const tr of $("board-body").querySelectorAll("tr")) {
    tr.addEventListener("click", () => showDetail(tr.dataset.slug));
  }
}
for (const id of ["f-q", "f-cat", "f-chain", "f-verdict", "f-wl", "f-sort"]) {
  $(id).addEventListener("input", renderBoard);
  $(id).addEventListener("change", renderBoard);
}
renderBoard();

/* -------------------------------------------------------------- detail */
function showDetail(slug) {
  const r = rows.find((x) => x.slug === slug);
  if (!r) return;
  $("detail-panel").hidden = false;
  $("detail-title").textContent = "#" + r.rank + " " + r.name + (r.watchlist ? " (watchlist)" : "");
  const curveMath = typeof model.intercept === "number"
    ? "exp(" + model.intercept + " + " + model.slope + " × log(" + r.tvl_usd.toLocaleString("en-US") + ")) = " + money(r.implied_value_usd)
    : "—";
  $("detail-body").innerHTML =
    `<div class="kv">` +
    [["Category", r.category ?? "—"], ["Chains", (r.chains || []).join(", ") || "—"],
     ["TVL", money(r.tvl_usd)], ["7d change", r.change_7d === null ? "—" : r.change_7d.toFixed(1) + "%"],
     ["Listed", r.listed_at ?? "—"], ["Age (days)", r.age_days ?? "—"],
     ["Implied value", money(r.implied_value_usd)],
     ["Uncertainty band", money(r.implied_low_usd) + " … " + money(r.implied_high_usd)],
     ["Neighbor median (cross-check)", money(r.neighbor_median_usd)],
     ["Launch odds", pct(r.launch_odds)],
     ["Expected value", money(r.expected_value_usd)],
     ["Farm verdict", r.farm_verdict], ["Farm capital", money(r.farm_capital_usd)], ["Farm gas (est.)", money(r.farm_gas_usd)],
    ].map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("") + `</div>` +
    `<p class="note">Curve arithmetic for this row: ${esc(curveMath)}. The band is the leave-one-out residual interquartile range (×${validation.band_low_mult ?? "—"} … ×${validation.band_high_mult ?? "—"}): the middle half of comparables landed inside it, so treat the point value as the centre of a wide, honest range. Expected value = implied × launch odds (${pct(r.launch_odds)} from its age×category×size cohort). Verdict: <b>${esc(r.farm_verdict)}</b> — skip when expected value is under $1M or gas exceeds capital; thin when implied is under $10M or gas exceeds half the capital; farm otherwise.</p>` +
    `<h3>Nearest live-token comparables</h3><table class="mini"><tr><th>Protocol</th><th class="num">TVL</th><th class="num">Market cap</th></tr>` +
    (r.nearest_comps || []).map((c) => `<tr><td>${esc(c.name)}</td><td class="num">${money(c.tvl_usd)}</td><td class="num">${money(c.mcap_usd)}</td></tr>`).join("") + `</table>` +
    `<p class="note">Neighbor median ${money(r.neighbor_median_usd)} is the median market cap of these five — a cross-check only; the ranking value stays the curve's, which beat the neighbor model in leave-one-out testing (see validation table).</p>` +
    `<h3>Farm plan (${(r.farm_steps || []).length} steps)</h3><ol class="steps">` +
    (r.farm_steps || []).map((s) => `<li>${esc(s)}</li>`).join("") + `</ol>`;
  $("detail-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}
if (params.get("detail")) showDetail(params.get("detail"));

/* ---------------------------------------------------------------- live */
$("live-body").innerHTML = live.map((p) => {
  const chg = p.change_7d === null || p.change_7d === undefined ? "—" :
    `<span class="${p.change_7d >= 0 ? "pos" : "neg"}">${p.change_7d >= 0 ? "+" : ""}${p.change_7d.toFixed(1)}%</span>`;
  return `<tr><td><b>${esc(p.name)}</b><br><small>${esc(p.slug)}</small></td><td>${esc(p.category ?? "—")}</td>` +
    `<td>${esc((p.chains || []).slice(0, 3).join(", "))}</td><td class="num">${money(p.tvl_usd)}</td>` +
    `<td class="num">${money(p.mcap_usd)}</td><td class="num">${chg}</td></tr>`;
}).join("");

/* -------------------------------------------------------------- funnel */
const stages = [
  [universe.protocols ?? 0, "in sealed snapshot"],
  [universe.pre_token ?? 0, "record no token"],
  [rows.length, "ranked (watchlist + rankable)"],
  [universe.watchlist ?? 0, "watchlist, all covered"],
  [live.length, "live-token shown separately"],
];
$("funnel").innerHTML = `<div class="funnel">` + stages.map(([v, l], i) =>
  (i > 0 ? `<span class="arrow">→</span>` : "") + `<div class="stage"><b>${esc(v)}</b><span>${esc(l)}</span></div>`
).join("") + `</div>`;
const ex = universe.exclusions || {};
$("funnel").insertAdjacentHTML("beforeend",
  `<p class="note">Pre-token protocols kept off the board, by reason: exchanges (CEX) ${ex.cex ?? 0} · pure-wrapper categories ${ex.derivative_category ?? 0} · versioned names ${ex.versioned_name ?? 0} · wrapped/staked names ${ex.wrapped_name ?? 0} · exchange-prefixed names ${ex.exchange_prefix ?? 0}. Watchlist slugs bypass the screen and are always ranked.</p>`);
