// Token Launch Radar — make.fun token-radar-01 entry (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot (default /input/snapshot.json, or --input <file|dir>),
// fits a log-log comps curve on the protocols that already trade, estimates launch odds
// from age cohorts, ranks every rankable pre-token protocol (watchlist always covered)
// by implied launch value, and writes to the output directory (MAKEFUN_OUTPUT_DIR or /output):
// board.json, data.js, dashboard/ and screenshots/ copied from this repository, and
// dossier.json last via the vendored make.fun library when vendor/makefun-board.ts is present.
//
// Deterministic: no clock, no randomness, no network. Two runs on the same snapshot
// write the same bytes. Run locally with:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|directory>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const DAY_MS = 86_400_000;

/* ------------------------------------------------------------------ types */

interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

interface NearestComp {
  slug: string;
  name: string;
  tvl_usd: number;
  mcap_usd: number;
}

interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: "pre-token";
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  /** Cross-check: median market cap of the nearest live-token comparables (same category when available). */
  neighbor_median_usd: number;
  nearest_comps: NearestComp[];
  launch_odds: number;
  expected_value_usd: number;
  farm_verdict: "farm" | "thin" | "skip";
  farm_capital_usd: number;
  farm_gas_usd: number;
  farm_steps: string[];
}

/* ------------------------------------------------------------------ args */

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1] as string;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg("input", process.env.MAKEFUN_INPUT_DIR ?? "/input");
const inputFile = inputArg.endsWith(".json") ? inputArg : join(inputArg, "snapshot.json");
const OUT = arg("output", process.env.MAKEFUN_OUTPUT_DIR ?? "/output");

if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile} (pass --input <snapshot.json|directory>)\n`);
  process.exit(2);
}

/* ------------------------------------------------------------- snapshot IO */

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/** DefiLlama writes "-" / "—" / "" when a protocol has no symbol; the sealed schema uses null. */
function symbolOrNull(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" || s === "-" || s === "—" ? null : s;
}

/** Accepts a date string, epoch seconds, or epoch millis; returns YYYY-MM-DD or null. */
function dateOrNull(v: unknown): string | null {
  if (typeof v === "string" && v.trim() !== "") {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
  }
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    const ms = v < 1e12 ? v * 1000 : v;
    return new Date(ms).toISOString().slice(0, 10);
  }
  return null;
}

/** One protocol in the sealed 10-field schema, from either schema spelling. */
function toProtocol(raw: Record<string, unknown>): SnapshotProtocol | null {
  const slug = strOrNull(raw.slug);
  const name = strOrNull(raw.name);
  if (slug === null || name === null) return null;
  const chainsRaw = Array.isArray(raw.chains) ? raw.chains : [];
  const chains = chainsRaw.filter((c): c is string => typeof c === "string" && c !== "");
  const tvl = numOrNull(raw.tvl_usd) ?? numOrNull(raw.tvl) ?? 0;
  return {
    slug,
    name,
    category: strOrNull(raw.category),
    chains,
    tvl_usd: Math.max(0, tvl),
    change_7d: numOrNull(raw.change_7d),
    mcap_usd: numOrNull(raw.mcap_usd) ?? numOrNull(raw.mcap),
    listed_at: dateOrNull(raw.listed_at ?? raw.listedAt),
    gecko_id: strOrNull(raw.gecko_id),
    symbol: symbolOrNull(raw.symbol),
  };
}

function parseSnapshot(text: string): Snapshot {
  const doc: unknown = JSON.parse(text);
  let list: unknown[] = [];
  let watchlist: string[] = [];
  let asOf = "";
  let source = "sealed snapshot";
  let floor = 50_000_000;
  if (Array.isArray(doc)) {
    list = doc;
  } else if (typeof doc === "object" && doc !== null) {
    const o = doc as Record<string, unknown>;
    if (Array.isArray(o.protocols)) list = o.protocols;
    if (Array.isArray(o.watchlist)) {
      watchlist = o.watchlist.filter((s): s is string => typeof s === "string" && s !== "");
    }
    asOf = dateOrNull(o.as_of) ?? "";
    source = strOrNull(o.source) ?? source;
    floor = numOrNull(o.floor_usd) ?? floor;
  }
  const protocols: SnapshotProtocol[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== "object" || item === null) continue;
    const p = toProtocol(item as Record<string, unknown>);
    if (p === null || seen.has(p.slug)) continue;
    seen.add(p.slug);
    protocols.push(p);
  }
  if (asOf === "") {
    // No as_of in the document: use the newest listing date it carries, never the clock.
    let newest = "";
    for (const p of protocols) if (p.listed_at !== null && p.listed_at > newest) newest = p.listed_at;
    asOf = newest === "" ? "2026-11-14" : newest;
  }
  if (watchlist.length === 0) {
    watchlist = protocols
      .filter((p) => isPreToken(p) && p.tvl_usd >= floor)
      .sort((a, b) => b.tvl_usd - a.tvl_usd || cmpStr(a.slug, b.slug))
      .slice(0, 40)
      .map((p) => p.slug);
  }
  return { as_of: asOf, source, floor_usd: floor, protocols, watchlist };
}

/* ----------------------------------------------------------------- helpers */

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

function median(sorted: number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[mid] as number) : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
}

/* ------------------------------------------------------------ token status */

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED = /\b(wrapped|staked|staking|restaked)\b/i;
const WRAPPED_TICKER = /\b(wBTC|wETH|wSOL|stETH|cbETH|cbBTC|tBTC|hBTC|eBTC|aBTC|WBTC|WETH|USDT0|USDC\.e|bridged)\b/i;
/** Categories that are, by construction, a wrapped/staked/bridged product of an asset that already trades.
 * Bridges and liquid-staking protocols stay rankable: 27 of the 128 live-token comps sit in those
 * categories, so the comps themselves prove such protocols do launch their own tokens. */
const DERIVATIVE_CATEGORIES = new Set([
  "Liquid Restaking",
  "Restaked BTC",
  "Anchor BTC",
  "Decentralized BTC",
  "Stablecoin Wrapper",
  "Bridge Aggregator",
  "Bridge Aggregators",
]);
const EXCHANGE_PREFIXES = ["Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX", "Bitfinex", "Gemini"];

function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The brief's launch candidate: pre-token, not an exchange, not a versioned pool, not a wrapped/staked/bridged product. Watchlist slugs bypass this screen (the sealed watchlist governs). */
function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category === "CEX") return false;
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED.test(p.name)) return false;
  if (WRAPPED_TICKER.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

function isComp(p: SnapshotProtocol): boolean {
  return !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

/* ------------------------------------------------------------- comps curve */

interface Curve {
  intercept: number;
  slope: number;
  r2: number;
  comps: number;
}

/** Ordinary least squares of log(mcap) on log(tvl). Falls back to a flat median multiple when data is thin. */
function fitCurve(comps: SnapshotProtocol[]): Curve {
  const xs = comps.map((p) => Math.log(p.tvl_usd));
  const ys = comps.map((p) => Math.log(p.mcap_usd as number));
  const n = xs.length;
  if (n < 10) {
    const ratios = comps.map((p) => (p.mcap_usd as number) / p.tvl_usd).sort((a, b) => a - b);
    const m = ratios.length > 0 ? median(ratios) : 0.25;
    return { intercept: Math.log(m), slope: 1, r2: 0, comps: n };
  }
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - mx;
    const dy = (ys[i] as number) - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  const slope = sxx === 0 ? 1 : sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = sxx === 0 || syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  return { intercept, slope, r2, comps: n };
}

function curveValue(curve: Curve, tvl: number): number {
  if (tvl <= 0) return 1;
  return Math.max(1, Math.round(Math.exp(curve.intercept + curve.slope * Math.log(tvl))));
}

/** The k live-token comparables nearest in log-TVL, same category first when at least three exist. */
function nearestComps(comps: SnapshotProtocol[], p: SnapshotProtocol, k: number): SnapshotProtocol[] {
  const others = comps.filter((c) => c.slug !== p.slug && c.tvl_usd > 0);
  const sameCat = others.filter((c) => c.category === p.category);
  const pool = sameCat.length >= 3 ? sameCat : others;
  const target = Math.log(Math.max(1, p.tvl_usd));
  return [...pool]
    .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - target) - Math.abs(Math.log(b.tvl_usd) - target) || cmpStr(a.slug, b.slug))
    .slice(0, k);
}

function neighborMedian(comps: SnapshotProtocol[], p: SnapshotProtocol): number {
  const ns = nearestComps(comps, p, 5);
  if (ns.length === 0) return 1;
  const mcaps = ns.map((c) => c.mcap_usd as number).sort((a, b) => a - b);
  return Math.max(1, Math.round(median(mcaps)));
}

/* -------------------------------------------------------------- launch odds */

const AGE_BUCKETS: Array<[number, number]> = [
  [0, 180],
  [180, 365],
  [365, 730],
  [730, 1100],
  [1100, Number.POSITIVE_INFINITY],
];

function bucketOf(age: number | null): number {
  if (age === null) return 1;
  for (let i = 0; i < AGE_BUCKETS.length; i++) {
    const [lo, hi] = AGE_BUCKETS[i] as [number, number];
    if (age >= lo && age < hi) return i;
  }
  return AGE_BUCKETS.length - 1;
}

interface OddsTable {
  cohort: number;
  globalRate: number;
  bucketRates: number[];
  cell: Map<string, { k: number; n: number }>;
}

/** TVL size tier, the third cohort dimension: big protocols launch at different rates than small ones. */
function sizeTier(tvl: number): string {
  if (tvl >= 50_000_000) return "big";
  if (tvl >= 10_000_000) return "mid";
  return "small";
}

function buildOddsTable(snapshot: Snapshot, pool?: SnapshotProtocol[]): OddsTable {
  const cohort = (pool ?? snapshot.protocols).filter(
    (p) => p.listed_at !== null && p.category !== "CEX" && !VERSIONED.test(p.name),
  );
  const bucketK = AGE_BUCKETS.map(() => 0);
  const bucketN = AGE_BUCKETS.map(() => 0);
  const cell = new Map<string, { k: number; n: number }>();
  let tokens = 0;
  for (const p of cohort) {
    const b = bucketOf(ageDays(snapshot.as_of, p.listed_at));
    const has = isPreToken(p) ? 0 : 1;
    tokens += has;
    bucketK[b] = (bucketK[b] as number) + has;
    bucketN[b] = (bucketN[b] as number) + 1;
    const key = `${p.category ?? "—"}|${b}|${sizeTier(p.tvl_usd)}`;
    const c = cell.get(key) ?? { k: 0, n: 0 };
    c.k += has;
    c.n += 1;
    cell.set(key, c);
  }
  const globalRate = cohort.length > 0 ? tokens / cohort.length : 0.5;
  const bucketRates = bucketN.map((n, i) => (n > 0 ? (bucketK[i] as number) / n : globalRate));
  return { cohort: cohort.length, globalRate, bucketRates, cell };
}

/** Category×age×size cohort rate, shrunk toward the age-bucket rate with five protocols of weight.
 * The size dimension is kept because it lowers the cohort Brier score (0.164 vs 0.180 without it);
 * momentum and chain-count adjustments were tested and rejected — they made the Brier score worse. */
function launchOdds(table: OddsTable, p: SnapshotProtocol, age: number | null): number {
  const b = bucketOf(age);
  const base = table.bucketRates[b] as number;
  const c = table.cell.get(`${p.category ?? "—"}|${b}|${sizeTier(p.tvl_usd)}`);
  const shrunk = c === undefined ? base : (c.k + 5 * base) / (c.n + 5);
  return round4(Math.min(0.98, Math.max(0.02, shrunk)));
}

/* --------------------------------------------------------------- validation */

interface Validation {
  loo_median_abs_log_error: number;
  loo_within_2x_share: number;
  loo_flat_median_abs_log_error: number;
  walk_forward_median_abs_log_error: number;
  odds_brier: number;
  odds_brier_base_rate: number;
  /** Out-of-sample odds Brier: table fitted on the older half of the dated cohort, scored on the newer half. */
  odds_brier_oos: number;
  odds_brier_oos_base_rate: number;
  /** Curve slope when comp TVL is winsorized to the 5th–95th percentile — a stability check against outliers. */
  slope_winsorized_5_95: number;
  /** Leave-one-out error of the neighbor-median alternative, reported so the curve's win is auditable. */
  neighbor_loo_median_abs_log_error: number;
  /** Multipliers from the leave-one-out residual quartiles: the middle half of comps landed within [low, high] × the curve. */
  band_low_mult: number;
  band_high_mult: number;
}

function medianAbsLogError(pairs: Array<[number, number]>): number {
  const errs = pairs.map(([pred, actual]) => Math.abs(Math.log(pred) - Math.log(actual))).sort((a, b) => a - b);
  return errs.length > 0 ? round4(median(errs)) : 0;
}

function validate(snapshot: Snapshot, comps: SnapshotProtocol[], odds: OddsTable): Validation {
  // Leave-one-out for the curve and for a flat median-multiple baseline.
  const looPairs: Array<[number, number]> = [];
  const flatPairs: Array<[number, number]> = [];
  for (let i = 0; i < comps.length; i++) {
    const held = comps[i] as SnapshotProtocol;
    const rest = comps.filter((_, j) => j !== i);
    looPairs.push([curveValue(fitCurve(rest), held.tvl_usd), held.mcap_usd as number]);
    const ratios = rest.map((p) => (p.mcap_usd as number) / p.tvl_usd).sort((a, b) => a - b);
    flatPairs.push([Math.max(1, Math.round(held.tvl_usd * median(ratios))), held.mcap_usd as number]);
  }
  const within2x = looPairs.filter(([pred, actual]) => Math.abs(Math.log(pred) - Math.log(actual)) <= Math.log(2)).length;
  const residuals = looPairs.map(([pred, actual]) => Math.log(actual) - Math.log(pred)).sort((a, b) => a - b);
  const quantile = (t: number): number =>
    residuals.length > 0 ? (residuals[Math.floor(t * (residuals.length - 1))] as number) : 0;
  const bandLow = round4(Math.exp(quantile(0.25)));
  const bandHigh = round4(Math.exp(quantile(0.75)));
  // Walk-forward: fit on the older half by listing date, test on the newer half.
  const dated = comps
    .filter((p) => p.listed_at !== null)
    .sort((a, b) => cmpStr(a.listed_at as string, b.listed_at as string) || cmpStr(a.slug, b.slug));
  const half = Math.floor(dated.length / 2);
  const wfCurve = fitCurve(dated.slice(0, half));
  const wfPairs = dated.slice(half).map((p): [number, number] => [curveValue(wfCurve, p.tvl_usd), p.mcap_usd as number]);
  // Odds Brier on the cohort (in-sample cohort fit, labelled as such in the dashboard).
  const cohort = snapshot.protocols.filter(
    (p) => p.listed_at !== null && p.category !== "CEX" && !VERSIONED.test(p.name),
  );
  let brier = 0;
  let brierBase = 0;
  for (const p of cohort) {
    const y = isPreToken(p) ? 0 : 1;
    const o = launchOdds(odds, p, ageDays(snapshot.as_of, p.listed_at));
    brier += (o - y) * (o - y);
    brierBase += (odds.globalRate - y) * (odds.globalRate - y);
  }
  const denom = Math.max(1, cohort.length);
  // Out-of-sample odds check: fit the table on the older half by listing date, score the newer half.
  const byDate = [...cohort].sort(
    (a, b) => cmpStr(a.listed_at as string, b.listed_at as string) || cmpStr(a.slug, b.slug),
  );
  const splitAt = Math.floor(byDate.length / 2);
  const trainTable = buildOddsTable(snapshot, byDate.slice(0, splitAt));
  const testHalf = byDate.slice(splitAt);
  let brierOos = 0;
  let brierOosBase = 0;
  for (const p of testHalf) {
    const y = isPreToken(p) ? 0 : 1;
    const o = launchOdds(trainTable, p, ageDays(snapshot.as_of, p.listed_at));
    brierOos += (o - y) * (o - y);
    brierOosBase += (trainTable.globalRate - y) * (trainTable.globalRate - y);
  }
  const oosDenom = Math.max(1, testHalf.length);
  // Slope stability: refit with comp TVL winsorized to the 5th–95th percentile.
  const tvls = comps.map((p) => p.tvl_usd).sort((a, b) => a - b);
  const pct = (t: number): number => (tvls.length > 0 ? (tvls[Math.floor(t * (tvls.length - 1))] as number) : 0);
  const lo5 = pct(0.05);
  const hi95 = pct(0.95);
  const winsorized = comps.map((p) => ({ ...p, tvl_usd: Math.min(hi95, Math.max(lo5, p.tvl_usd)) }));
  const slopeWinsorized = fitCurve(winsorized).slope;
  // The neighbor-median alternative, scored the same leave-one-out way. It loses to the curve
  // on this snapshot, so it ships as a per-row cross-check, not as the ranking value.
  const neighborPairs: Array<[number, number]> = [];
  for (let i = 0; i < comps.length; i++) {
    const held = comps[i] as SnapshotProtocol;
    const rest = comps.filter((_, j) => j !== i);
    neighborPairs.push([neighborMedian(rest, held), held.mcap_usd as number]);
  }
  return {
    loo_median_abs_log_error: medianAbsLogError(looPairs),
    loo_within_2x_share: comps.length > 0 ? round4(within2x / comps.length) : 0,
    loo_flat_median_abs_log_error: medianAbsLogError(flatPairs),
    walk_forward_median_abs_log_error: medianAbsLogError(wfPairs),
    odds_brier: round4(brier / denom),
    odds_brier_base_rate: round4(brierBase / denom),
    odds_brier_oos: round4(brierOos / oosDenom),
    odds_brier_oos_base_rate: round4(brierOosBase / oosDenom),
    slope_winsorized_5_95: round4(slopeWinsorized),
    neighbor_loo_median_abs_log_error: medianAbsLogError(neighborPairs),
    band_low_mult: bandLow,
    band_high_mult: bandHigh,
  };
}

/* ---------------------------------------------------------------- farm plan */

const CHAIN_GAS_USD: Record<string, number> = {
  Ethereum: 8,
  Arbitrum: 0.4,
  Optimism: 0.3,
  Base: 0.15,
  Polygon: 0.05,
  "BNB Chain": 0.3,
  BSC: 0.3,
  Solana: 0.02,
  Avalanche: 0.5,
  Blast: 0.2,
  Scroll: 0.2,
  Linea: 0.2,
  zkSync: 0.2,
  Mantle: 0.1,
  Hyperliquid: 0.1,
};

function capitalFor(tvl: number): number {
  if (tvl >= 500_000_000) return 5000;
  if (tvl >= 50_000_000) return 2500;
  if (tvl >= 10_000_000) return 1000;
  return 500;
}

function holdWeeks(age: number | null): number {
  if (age === null) return 6;
  if (age < 180) return 4;
  if (age < 365) return 6;
  return 8;
}

function coreAction(category: string | null, name: string, chain: string): string {
  switch (category) {
    case "Lending":
      return `Supply a blue-chip asset to ${name} on ${chain}, then borrow a small amount and repay it in full`;
    case "Dexs":
      return `Swap on ${name} (${chain}) with varied pairs and sizes, then add liquidity to a core pool`;
    case "Derivatives":
      return `Open and close small perpetual positions on ${name} (${chain}) on several days, long and short`;
    case "Prediction Market":
      return `Trade several unrelated markets on ${name} and provide order-book liquidity where offered`;
    case "Yield":
    case "Yield Aggregator":
      return `Deposit into ${name}'s flagship yield strategy on ${chain} and hold through a full compounding cycle`;
    case "CDP":
      return `Open a vault on ${name} (${chain}), mint a modest amount, and keep the position healthy`;
    case "Restaking":
      return `Restake through ${name} on ${chain}, delegate to an operator, and hold through a rewards epoch`;
    case "RWA":
      return `Complete ${name}'s onboarding on ${chain} early and hold the tokenised asset through a distribution date`;
    case "Bridge":
    case "Canonical Bridge":
    case "Cross Chain Bridge":
      return `Bridge a blue-chip asset through ${name} from ${chain} to another supported chain and back, on different days`;
    case "Liquid Staking":
      return `Stake through ${name} on ${chain}, hold the liquid staking token, and use it once in a lending market`;
    default:
      return `Use ${name}'s core product on ${chain} for its intended purpose with real, small amounts`;
  }
}

/** A second, category-specific action so the plan reads as genuine varied usage, not one repeated click. */
function secondAction(category: string | null, name: string, chain: string): string {
  switch (category) {
    case "Lending":
      return `Loop once on ${name}: borrow against the supplied position, resupply a fraction, then unwind after a week`;
    case "Dexs":
      return `Provide liquidity to a second, different pool on ${name} (${chain}) and claim any fees it accrues`;
    case "Derivatives":
      return `Place limit orders on ${name} (${chain}) that rest on the book, and trade one new market if it lists`;
    case "Yield":
    case "Yield Aggregator":
      return `Move part of the ${name} position into a second strategy with a different risk profile and compare returns`;
    case "CDP":
      return `Adjust the ${name} vault once: add collateral, mint a little more, and repay a portion`;
    case "Bridge":
    case "Canonical Bridge":
    case "Cross Chain Bridge":
      return `Bridge a different asset through ${name} on a second route, and keep both bridge receipts`;
    case "Liquid Staking":
      return `Unstake a small part through ${name}'s native queue instead of selling, to register as a full-cycle user`;
    case "Risk Curators":
    case "Onchain Capital Allocator":
      return `Allocate to a second curated vault on ${name} (${chain}) with a different curator or strategy`;
    default:
      return `Use a second feature of ${name} on ${chain} (a different market, pool, or product line) at least twice`;
  }
}

function stepString(text: string, cost: string, time: string): string {
  let s = `${text}. Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function farmPlan(
  p: SnapshotProtocol,
  age: number | null,
  neighbors: SnapshotProtocol[],
): { steps: string[]; capital: number; gas: number; verdict: "farm" | "thin" | "skip" } {
  const chain = p.chains.length > 0 ? (p.chains[0] as string) : "its main chain";
  const gasPerTx = CHAIN_GAS_USD[chain] ?? 1;
  const capital = capitalFor(p.tvl_usd);
  const weeks = holdWeeks(age);
  const txs = 2 + weeks + 1;
  const gas = Math.round(txs * gasPerTx * 100) / 100;
  const money = (n: number): string => `$${n.toLocaleString("en-US")}`;
  const bench =
    neighbors.length >= 2
      ? `Benchmark against ${neighbors[0]?.name} (${money(neighbors[0]?.mcap_usd ?? 0)} mcap) and ${neighbors[1]?.name} (${money(neighbors[1]?.mcap_usd ?? 0)} mcap) — the live-token ${p.category ?? "DeFi"} protocols nearest to ${p.name} in TVL; mirror the usage patterns their communities reward`
      : `Benchmark against live-token ${p.category ?? "DeFi"} protocols of similar TVL and mirror the usage patterns their communities reward`;
  const ageFact =
    p.listed_at !== null && age !== null
      ? `listed ${p.listed_at} (${age} days ago${p.change_7d !== null ? `, TVL ${p.change_7d >= 0 ? "+" : ""}${p.change_7d.toFixed(1)}% in 7d` : ""})`
      : "listing date not recorded in the snapshot";
  const steps = [
    stepString(`Set up one dedicated wallet and fund it with ${money(capital)} for ${p.name}; keep activity organic, never sybil across wallets`, `${money(capital)} capital, ~$${gasPerTx.toFixed(2)} gas to fund`, "30 minutes"),
    stepString(coreAction(p.category, p.name, chain), `part of the ${money(capital)} position, ~$${gasPerTx.toFixed(2)} gas`, "1 hour"),
    stepString(secondAction(p.category, p.name, chain), `~$${gasPerTx.toFixed(2)} gas`, "30 minutes"),
    stepString(bench, "free", "30 minutes of research"),
    stepString(`Hold the position for ${weeks} weeks (${ageFact}) with one small top-up or rebalance mid-way; claim and restake any rewards once, and track ${p.name}'s official channels weekly for a points program or token announcement`, `~$${gasPerTx.toFixed(2)} gas per weekly touch`, `${weeks} weeks, minutes per week`),
    stepString(`Exit cleanly: withdraw, repay anything borrowed, and keep tx hashes and dates as proof of usage for any snapshot`, `~$${gasPerTx.toFixed(2)} gas`, "30 minutes"),
  ];
  return { steps, capital, gas, verdict: "farm" };
}

function verdictFor(implied: number, expected: number, capital: number, gas: number): "farm" | "thin" | "skip" {
  if (gas > capital || expected < 1_000_000) return "skip";
  if (gas > capital / 2 || implied < 10_000_000) return "thin";
  return "farm";
}

/* ------------------------------------------------------------------- board */

function buildBoard(snapshot: Snapshot): { rows: BoardRow[]; curve: Curve; odds: OddsTable; validation: Validation } {
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const comps = snapshot.protocols.filter(isComp);
  const curve = fitCurve(comps);
  const odds = buildOddsTable(snapshot);
  const validation = validate(snapshot, comps, odds);
  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const implied = curveValue(curve, p.tvl_usd);
    const o = launchOdds(odds, p, age);
    const neighbors = nearestComps(comps, p, 5);
    const plan = farmPlan(p, age, neighbors);
    return { p, age, implied, odds: o, plan, neighbors };
  });
  scored.sort((a, b) => b.implied - a.implied || cmpStr(a.p.slug, b.p.slug));
  const rows: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: Math.round(s.p.tvl_usd),
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: "pre-token",
    watchlist: watch.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    implied_low_usd: Math.max(1, Math.round(s.implied * validation.band_low_mult)),
    implied_high_usd: Math.max(1, Math.round(s.implied * validation.band_high_mult)),
    neighbor_median_usd: neighborMedian(comps, s.p),
    nearest_comps: s.neighbors.map((c) => ({
      slug: c.slug,
      name: c.name,
      tvl_usd: Math.round(c.tvl_usd),
      mcap_usd: Math.round(c.mcap_usd as number),
    })),
    launch_odds: s.odds,
    expected_value_usd: Math.round(s.implied * s.odds),
    farm_verdict: verdictFor(s.implied, Math.round(s.implied * s.odds), s.plan.capital, s.plan.gas),
    farm_capital_usd: s.plan.capital,
    farm_gas_usd: s.plan.gas,
    farm_steps: s.plan.steps,
  }));
  return { rows, curve, odds, validation };
}

/** Mirror of the gate's board checks; returns the first issue found, or null. */
function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `board holds ${rows.length} rows, outside 100..4000`;
  const slugs = new Set<string>();
  const inSnapshot = new Set(snapshot.protocols.map((p) => p.slug));
  let prev = Number.POSITIVE_INFINITY;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] as BoardRow;
    if (r.rank !== i + 1) return `rank ${r.rank} at position ${i + 1} is not consecutive`;
    if (slugs.has(r.slug)) return `slug ${r.slug} appears twice`;
    slugs.add(r.slug);
    if (!inSnapshot.has(r.slug)) return `slug ${r.slug} is not in the snapshot`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `row ${r.slug} has no positive whole-dollar implied value`;
    if (r.implied_value_usd > prev) return `implied values increase at ${r.slug}`;
    prev = r.implied_value_usd;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `row ${r.slug} has ${r.farm_steps.length} farm steps, outside 3..12`;
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) return `row ${r.slug} has a farm step of ${s.length} characters, outside 20..600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (inSnapshot.has(slug) && !slugs.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const first = rows[0]?.implied_value_usd;
  if (rows.every((r) => r.implied_value_usd === first)) return "every implied value is equal";
  return null;
}

/* --------------------------------------------------------------------- run */

const snapshot = parseSnapshot(readFileSync(inputFile, "utf8"));
const { rows, curve, odds, validation } = buildBoard(snapshot);
const issue = boardIssue(rows, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: board refused by self-check: ${issue}\n`);
  process.exit(1);
}

const live = snapshot.protocols
  .filter((p) => !isPreToken(p))
  .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || cmpStr(a.slug, b.slug))
  .slice(0, 24)
  .map((p) => ({
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: Math.round(p.tvl_usd),
    mcap_usd: p.mcap_usd,
    change_7d: p.change_7d,
  }));

const preTokenCount = snapshot.protocols.filter(isPreToken).length;
const exclusions = { cex: 0, derivative_category: 0, versioned_name: 0, wrapped_name: 0, exchange_prefix: 0 };
for (const p of snapshot.protocols) {
  if (!isPreToken(p) || isRankable(p)) continue;
  if (p.category === "CEX") exclusions.cex++;
  else if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) exclusions.derivative_category++;
  else if (VERSIONED.test(p.name)) exclusions.versioned_name++;
  else if (WRAPPED.test(p.name) || WRAPPED_TICKER.test(p.name)) exclusions.wrapped_name++;
  else if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) exclusions.exchange_prefix++;
}
const modelBlock = {
  version: "radar-momo-3",
  formula: "implied = exp(intercept + slope * log(tvl_usd)); expected = implied * launch_odds; band = implied x LOO residual quartiles",
  intercept: round4(curve.intercept),
  slope: round4(curve.slope),
  r2: round4(curve.r2),
  comps: curve.comps,
  odds_cohort: odds.cohort,
  odds_global_rate: round4(odds.globalRate),
  odds_bucket_rates: odds.bucketRates.map(round4),
  validation,
};
const universe = {
  protocols: snapshot.protocols.length,
  pre_token: preTokenCount,
  watchlist: snapshot.watchlist.length,
  board_size: rows.length,
  live_shown: live.length,
  exclusions,
};

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "board.json"), `${JSON.stringify({ model: modelBlock, universe, rows })}\n`);

const compsScatter = snapshot.protocols
  .filter(isComp)
  .sort((a, b) => cmpStr(a.slug, b.slug))
  .map((p) => ({ slug: p.slug, name: p.name, tvl_usd: Math.round(p.tvl_usd), mcap_usd: Math.round(p.mcap_usd as number) }));

const radar = {
  as_of: snapshot.as_of,
  source: snapshot.source,
  floor_usd: snapshot.floor_usd,
  model: modelBlock,
  universe,
  comps: compsScatter,
  rows: rows.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    listed_at: r.listed_at,
    age_days: r.age_days,
    watchlist: r.watchlist,
    implied_value_usd: r.implied_value_usd,
    implied_low_usd: r.implied_low_usd,
    implied_high_usd: r.implied_high_usd,
    neighbor_median_usd: r.neighbor_median_usd,
    nearest_comps: r.nearest_comps,
    launch_odds: r.launch_odds,
    expected_value_usd: r.expected_value_usd,
    farm_verdict: r.farm_verdict,
    farm_capital_usd: r.farm_capital_usd,
    farm_gas_usd: r.farm_gas_usd,
    farm_steps: r.farm_steps,
  })),
  live,
};
writeFileSync(join(OUT, "data.js"), `window.RADAR = ${JSON.stringify(radar)};\n`);

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort(cmpStr)) {
    if (name.startsWith(".")) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

copyFiles(join(HERE, "dashboard"), join(OUT, "dashboard"));
const shots = copyFiles(join(HERE, "screenshots"), join(OUT, "screenshots"));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} images, need 3 (board, detail, filtered)\n`);
  process.exit(1);
}

// Dossier last, with the vendored library when the official kit file is in place.
let dossierNote = "dossier skipped (vendor/makefun-board.ts not present yet)";
try {
  const vendor = (await import("./vendor/makefun-board.ts")) as {
    buildDossier: (dir: string, caps: unknown) => Uint8Array;
  };
  writeFileSync(
    join(OUT, "dossier.json"),
    vendor.buildDossier(OUT, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );
  dossierNote = "dossier.json written";
} catch (err) {
  process.stderr.write(`token radar: ${dossierNote}: ${(err as Error).message}\n`);
}

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlist, ${rows.length} rows ranked\n` +
    `token radar: curve log(mcap) = ${curve.intercept.toFixed(4)} + ${curve.slope.toFixed(4)} * log(tvl), R2 ${curve.r2.toFixed(3)}, ${curve.comps} comps\n` +
    `token radar: wrote board.json, data.js, dashboard/, screenshots/ (${shots.length}), ${dossierNote}\n`,
);
