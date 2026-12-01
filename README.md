# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/momo1904/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/momo1904/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Ranks every pre-token protocol in the sealed DefiLlama snapshot by implied launch value from a fitted log-log comps curve, with cohort launch odds, held-out validation, costed farm plans, and a static dashboard.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|directory>
```

Node 22.18 or later, standard library only, no network. The program reads the sealed snapshot (`/input/snapshot.json` in the grader, or `--input`), fits the curve on the protocols that already trade, and writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json` to the output directory. Two runs on the same snapshot write the same bytes.

## Method

- **Implied value**: ordinary-least-squares fit of log(market cap) on log(TVL) over the snapshot's live-token protocols; every pre-token protocol is priced by the same function. No hand-set multiples, no special-cased names.
- **Launch odds**: share of protocols that already trade, by age bucket × category × TVL size tier, shrunk toward the bucket rate. Expected value = implied × odds. Each implied value carries an uncertainty band from the leave-one-out residual quartiles, and the dashboard draws the fitted curve against all 128 comparables.
- **Validation**: leave-one-out and walk-forward (older half fits, newer half tests) against a flat median-multiple baseline, plus Brier scores for the odds table — all computed from the same snapshot and shown on the dashboard.
- **Board**: every watchlist slug plus every rankable pre-token protocol (not an exchange, not a versioned pool, not a wrapped/staked/bridged product), ranked by implied value.
- **Farm plans**: six costed steps per protocol (capital by TVL tier, gas by chain, hold weeks by age) with a farm / thin / skip verdict.

## Layout

- `main.ts` — the whole program (parse, model, board, outputs, dossier via `vendor/`)
- `dashboard/` — static page (`index.html`, `app.css`, `app.js`) reading `../data.js`
- `screenshots/` — board, detail and filtered views (1280×800)
- `vendor/` — make.fun's dossier library, copied unchanged from the kit

---

Entered on [make.fun](https://make.fun/?ref=bp4nq6g3&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards
