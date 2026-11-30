# Token Launch Radar

A research board of every DeFi protocol that **still has no token** — ranked by
what a token launch would plausibly be worth, with a concrete farm plan for
each. Built for the make.fun bounty **"Build the best token launch radar"**
(deadline Mon 14 Dec 2026, 10:00 UTC).

## What it does

1. Reads a snapshot of every protocol [DefiLlama](https://defillama.com) tracks
   (9,141 protocols in the bundled snapshot).
2. Keeps the ones that record **no token** and are **not** a wrapped/staked
   product of one that trades.
3. Estimates an **implied launch FDV** for each, with stated assumptions.
4. Ranks them with a transparent 0–100 score.
5. Generates a **farm plan** (steps to position for a potential airdrop) from
   each protocol's own attributes.
6. Writes `board.json` (the full watchlist) and `dashboard/data.js`, and ships
   a static dashboard (`dashboard/index.html`) that renders the board, a
   per-protocol detail view, and working filters — with **zero network
   requests** at render time.

## How to run

Requires Node ≥ 22.18 (TypeScript runs natively; no build step, no deps).

```bash
node main.ts          # or: npm start
```

Data source resolution, in order:

1. `$SNAPSHOT` (path to a JSON array in DefiLlama `/protocols` shape)
2. `./snapshot.json`
3. `./data/protocols.json` (bundled snapshot — used by default)
4. Live fetch of `https://api.llama.fi/protocols` (then cached to
   `data/protocols.json` for reproducible offline re-runs)

If the fetch fails and no snapshot exists, the script exits with a clear
error telling you where to place a snapshot.

Then open `dashboard/index.html` in any browser (works from `file://`).
Deep links for screenshots/sharing: `?detail=<slug>`, `?q=`, `?cat=`,
`?chain=`, `?minTvl=`, `?minScore=`, `?sort=<key>&dir=asc|desc`.

## Filtering methodology

**Tokenless** — DefiLlama records no traded token for the protocol:

- `gecko_id` is null/absent, **and**
- `symbol` is missing, `"-"` or `"—"` (DefiLlama's placeholders), **and**
- no positive `mcap`.

**Wrapped/staked derivatives excluded** (the bounty explicitly excludes
products of a token that already trades):

- Categories: `Liquid Staking`, `Liquid Restaking`, `Restaked BTC`,
  `Anchor BTC`, `Decentralized BTC`, `Stablecoin Wrapper`,
  `Canonical Bridge`, `Bridge`, `Cross Chain Bridge`,
  `Bridge Aggregator(s)` — these are escrow/wrapper products (WBTC, stETH,
  cbBTC, USDT0, canonical bridge deposits…).
- Name heuristics: contains *wrapped / staked / restaked / liquid staking /
  liquid restaking*, or a known wrapped-asset ticker (wBTC, stETH, cbETH,
  tBTC, USDT0, …).

**Non-candidates excluded** (documented, principled — not hand-picked):

- `CEX` — centralized custodial exchange wallets tracked on-chain.
- `Interface` — front-end skins of an underlying protocol (double count).
- `Chain` — chain-level TVL aggregates (double-counts every protocol on it).
- `Ponzi` — DefiLlama's own label.

Filter funnel on the bundled snapshot:
9,141 tracked → 4,412 tokenless → 3,951 non-derivative → **3,521 on the board**.

## Valuation & ranking methodology

**Implied FDV** (per protocol, assumptions printed on every row):

```
impliedFdv = TVL × categoryMultiple × momentumFactor
momentumFactor = 1 + clamp(change_7d, −50, +100) / 400      (−12.5% … +25%)
```

Category multiples are FDV/TVL assumptions calibrated to how launched
governance tokens in each vertical have traded relative to the TVL they
govern (e.g. Lending 0.45×, Dexs 0.35×, Derivatives 0.50×, Restaking 0.60×,
Prediction Market 2.00× because those trade on volume, not TVL). The full
table is `CATEGORY_MULTIPLES` in `main.ts`. These are ranking estimates, not
price predictions.

**Rank score (0–100)** — weighted blend across the watchlist:

| Component | Weight | Basis |
|---|---|---|
| Implied value | 40% | 60% log-minmax + 40% percentile of implied FDV |
| Size | 25% | 60% log-minmax + 40% percentile of TVL |
| Momentum | 15% | percentile of avg(1d, 7d TVL change) |
| Chain reach | 10% | percentile of chain count |
| Maturity | 10% | percentile of days since `listedAt` |

Log-minmax is blended in so absolute magnitude matters: pure percentiles
would let a $2M protocol outrank a $2B one on age alone.

**Farm plans** are generated per protocol from its category template plus its
own attributes (name, top chain by TVL, other chains, TVL tier, URL, X
handle): deposit/borrow/trade/LP actions on the chains it actually runs on,
points-program and snapshot hygiene, and risk notes (audit status from
DefiLlama, thin-TVL and negative-momentum warnings).

## Repository layout

```
main.ts                  # data pipeline (Node built-ins + fetch only)
board.json               # full ranked watchlist (generated)
data/protocols.json      # bundled DefiLlama snapshot (input)
dashboard/
  index.html             # static research-terminal UI (no network at render)
  data.js                # top 500 rows embedded for the dashboard (generated)
screenshots/             # board / detail / filtered PNGs
vendor/                  # PLACEHOLDER for make.fun kit files (see below)
LICENSE                  # MIT
package.json
```

## Submission notes — what remains for the owner

This repository is a **local build only**. Nothing has been submitted,
pushed, or registered anywhere. Before entering the bounty, the owner still
needs to:

1. **Add the make.fun kit files** — `vendor/makefun-board.ts` and
   `vendor/dossier.json` — from the official bounty kit, and wire them up
   per the kit's instructions. (`vendor/` currently holds only a README
   placeholder.)
2. **Transcripts** — produce the AI session transcript bundle the bounty
   requires, in the format the kit specifies.
3. **GitHub** — create the public repository, push this code as a single
   commit (the bounty grades the repo at one commit), and confirm the
   LICENSE is detected as MIT.
4. **Wallet** — link the payout Solana wallet to the make.fun account so
   any prize can be claimed.
5. **Re-run `node main.ts`** on submission day so the snapshot, board and
   dashboard reflect the freshest DefiLlama data, then retake the
   screenshots if numbers changed materially.

## Disclaimer

Research tooling, not financial advice. Implied values are model estimates
with stated assumptions. No token launch or airdrop is guaranteed for any
protocol listed, and interacting with any protocol carries smart-contract
and market risk.
