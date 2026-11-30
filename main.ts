/**
 * Token Launch Radar — make.fun bounty entry (local build)
 * ---------------------------------------------------------
 * Reads a snapshot of every protocol DefiLlama tracks, finds the ones that
 * still record NO token and are not a wrapped/staked product of one that
 * trades, ranks them by what a token launch would plausibly be worth, and
 * writes board.json + the data file the static dashboard reads.
 *
 * Run:  node main.ts            (Node >= 22.18, TypeScript runs natively)
 * Data: ./snapshot.json or ./data/protocols.json if present, otherwise
 *       https://api.llama.fi/protocols (cached to data/protocols.json).
 *
 * No dependencies. Node built-ins + global fetch only.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const API_URL = "https://api.llama.fi/protocols";

/* ------------------------------------------------------------------ types */

interface LlamaProtocol {
  id?: string;
  name: string;
  slug: string;
  symbol?: string | null;
  gecko_id?: string | null;
  cmcId?: string | null;
  mcap?: number | null;
  category?: string | null;
  chains?: string[];
  chain?: string;
  tvl?: number | null;
  chainTvls?: Record<string, number>;
  change_1h?: number | null;
  change_1d?: number | null;
  change_7d?: number | null;
  listedAt?: number | null;
  url?: string | null;
  twitter?: string | null;
  description?: string | null;
  audits?: string | null;
  logo?: string | null;
}

interface ScoreComponents {
  size: number; // blend of log-minmax + percentile of TVL
  value: number; // blend of log-minmax + percentile of implied FDV
  momentum: number; // percentile of blended 1d/7d change
  reach: number; // percentile of chain count
  maturity: number; // percentile of age since listedAt
}

interface BoardRow {
  rank: number;
  name: string;
  slug: string;
  category: string;
  chains: string[];
  chainCount: number;
  topChain: string | null;
  tvl: number;
  change1h: number | null;
  change1d: number | null;
  change7d: number | null;
  listedAt: number | null;
  ageDays: number | null;
  url: string | null;
  twitter: string | null;
  description: string;
  audits: string | null;
  categoryMultiple: number;
  momentumFactor: number;
  impliedFdvUsd: number;
  assumptions: string;
  score: number;
  scoreComponents: ScoreComponents;
  farmPlan: string[];
  riskNotes: string[];
}

/* ------------------------------------------------------- filtering rules */

/**
 * A protocol counts as TOKENLESS when DefiLlama records no traded token for
 * it: no CoinGecko id AND no symbol (DefiLlama writes "-" or "—" when there
 * is none), and no positive market cap.
 */
function isTokenless(p: LlamaProtocol): boolean {
  const sym = (p.symbol ?? "").trim();
  const noSymbol = sym === "" || sym === "-" || sym === "—";
  return !p.gecko_id && noSymbol && !(typeof p.mcap === "number" && p.mcap > 0);
}

/**
 * Categories that are, by construction, a wrapped or staked derivative of an
 * asset that already trades (WBTC, stETH, cbBTC, USDT0, canonical bridge
 * escrows, ...). The bounty explicitly excludes these.
 */
const DERIVATIVE_CATEGORIES = new Set([
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "Anchor BTC",
  "Decentralized BTC",
  "Stablecoin Wrapper",
  "Canonical Bridge",
  "Bridge",
  "Cross Chain Bridge",
  "Bridge Aggregator",
  "Bridge Aggregators",
]);

/**
 * Categories excluded for a different, documented reason: they are not
 * independent token-launch candidates.
 *  - CEX: centralized custodial exchange wallets tracked on-chain.
 *  - Interface: a front-end skin of an underlying protocol (double count).
 *  - Chain: chain-level TVL aggregates (double-counts every protocol on it).
 *  - Ponzi: labelled as such by DefiLlama itself.
 */
const NON_CANDIDATE_CATEGORIES = new Set(["CEX", "Interface", "Chain", "Ponzi"]);

/**
 * Name heuristics for wrapped/staked derivatives that slip past the category
 * filter: explicit words, plus the well-known wrapped-asset tickers.
 */
const DERIVATIVE_NAME_RE =
  /\b(wrapped|staked|restaked|liquid staking|liquid restaking)\b/i;
const WRAPPED_TICKER_RE =
  /\b(wBTC|wETH|wSOL|stETH|cbETH|cbBTC|tBTC|hBTC|eBTC|aBTC|zBTC|mBTC|fBTC|sBTC|kBTC|LBTC|solvBTC|pumpBTC|WBTC|WETH|USDT0|USDC\.e|bridged)\b/i;

function isDerivative(p: LlamaProtocol): boolean {
  const cat = p.category ?? "";
  if (DERIVATIVE_CATEGORIES.has(cat)) return true;
  if (DERIVATIVE_NAME_RE.test(p.name)) return true;
  if (WRAPPED_TICKER_RE.test(p.name)) return true;
  return false;
}

/* ------------------------------------------------- valuation assumptions */

/**
 * Implied-FDV multiples of TVL, by category. These are deliberately simple,
 * stated assumptions calibrated to how launched governance tokens in each
 * vertical have historically traded relative to the TVL they govern
 * (FDV/TVL). They are estimates for ranking, not price predictions.
 * Prediction markets trade on volume, not TVL, hence the higher multiple.
 */
const CATEGORY_MULTIPLES: Record<string, number> = {
  Lending: 0.45,
  Dexs: 0.35,
  Derivatives: 0.5,
  Yield: 0.3,
  "Yield Aggregator": 0.3,
  CDP: 0.4,
  Restaking: 0.6,
  "Prediction Market": 2.0,
  RWA: 0.6,
  "Basis Trading": 0.5,
  Options: 0.4,
  "Options Vault": 0.35,
  Insurance: 0.3,
  "NFT Marketplace": 0.5,
  "NFT Lending": 0.35,
  Launchpad: 0.4,
  SoFi: 0.5,
  Gaming: 0.5,
  "AI Agents": 1.0,
  Privacy: 0.6,
  Oracle: 0.8,
  Payments: 0.6,
  "Stablecoin Issuer": 0.25,
  "Algo-Stables": 0.25,
  "Partially Algorithmic Stablecoin": 0.25,
  "Dual-Token Stablecoin": 0.25,
  Synthetics: 0.4,
  "Leveraged Farming": 0.3,
  Farm: 0.25,
  "Staking Pool": 0.3,
  "Liquidity Manager": 0.35,
  "Liquidity Automation": 0.35,
  "DEX Aggregator": 0.6,
  "Perps Aggregator": 0.6,
  "Trading App": 0.5,
  "Risk Curators": 0.4,
  "Onchain Capital Allocator": 0.4,
  "Collateral Markets": 0.4,
  "Collateral Management": 0.4,
  "Uncollateralized Lending": 0.4,
  "Interest Rate Derivatives": 0.4,
  "Secondary Debt Markets": 0.35,
  "NFT Automated Strategies": 0.3,
  "DCA Tools": 0.4,
  "Treasury Manager": 0.35,
  Indexes: 0.4,
  Wallets: 0.7,
  Domains: 0.5,
  "Identity & Reputation": 0.6,
  "Developer Tools": 0.6,
  MEV: 0.5,
  "Block Builders": 0.5,
  "Telegram Bot": 0.6,
  "Luck Games": 0.4,
  "Gamified Mining": 0.4,
  "Yield Lottery": 0.3,
  "Token Locker": 0.3,
  "Governance Incentives": 0.3,
  "CDP Manager": 0.4,
  "NFT Launchpad": 0.4,
  "Physical TCG": 0.4,
  "Bug Bounty": 0.5,
  "Security Extension": 0.5,
  "Portfolio Tracker": 0.5,
  "Coins Tracker": 0.5,
  Services: 0.4,
  "DAO Service Provider": 0.4,
  "Crypto Card Issuer": 0.5,
  "Private Investment Platform": 0.4,
  "Mining Pools": 0.4,
  "Transaction Execution": 0.5,
  "Volume Boosting": 0.3,
  "Reserve Currency": 0.3,
  "OTC Marketplace": 0.4,
  CeDeFi: 0.35,
  NftFi: 0.4,
  "NFT Automated Strategies ": 0.3,
};
const DEFAULT_MULTIPLE = 0.35;

/**
 * Momentum adjustment: a protocol whose TVL is growing fast into a launch
 * window historically commands a richer FDV/TVL. We scale the implied FDV
 * by (1 + clamp(change_7d, -50, +100) / 400), i.e. -12.5% .. +25%.
 */
function momentumFactor(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 1;
  const clamped = Math.max(-50, Math.min(100, change7d));
  return 1 + clamped / 400;
}

/* ------------------------------------------------------------- farm plans */

/** Pick the chain holding the most TVL (falls back to first listed chain). */
function topChainOf(p: LlamaProtocol): string | null {
  if (p.chainTvls) {
    // DefiLlama's chainTvls also carries pseudo-keys ("borrowed",
    // "<Chain>-borrowed", "staking", "pool2", ...) that are not chains.
    // Only keys that appear in the canonical `chains` list count.
    const real = new Set((p.chains ?? []).filter(Boolean));
    let best: string | null = null;
    let bestVal = -1;
    for (const [chain, val] of Object.entries(p.chainTvls)) {
      if (real.size && !real.has(chain)) continue;
      if (typeof val === "number" && val > bestVal) {
        bestVal = val;
        best = chain;
      }
    }
    if (best) return best;
  }
  return p.chains?.[0] ?? p.chain ?? null;
}

function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

/**
 * Concrete, category-specific positioning steps generated from the
 * protocol's own attributes (name, top chain, chain list, TVL tier, URL,
 * Twitter). The goal is a plausible airdrop-farming playbook, not filler:
 * every step names an action on this protocol, on its actual chains.
 */
function buildFarmPlan(p: LlamaProtocol, topChain: string | null): string[] {
  const name = p.name;
  const cat = p.category ?? "DeFi";
  const chain = topChain ?? "its main chain";
  const chains = (p.chains ?? []).filter(Boolean);
  const otherChains = chains.filter((c) => c !== chain).slice(0, 2);
  const url = p.url ?? "the official app";
  const tw = p.twitter ? ` (@${p.twitter.replace(/^@/, "")} on X)` : "";
  const tvl = p.tvl ?? 0;
  const tier =
    tvl >= 1e8 ? "a large, competitive pool" : tvl >= 1e6 ? "a mid-size pool" : "a small, early pool";

  const head = `Use one dedicated wallet and keep activity organic over several weeks — ${name} has ${fmtUsd(tvl)} TVL (${tier}), so early, consistent usage stands out more than one large deposit.`;
  const tail = `Track ${name}${tw} and its governance/forum channels for a points program or token announcement; if a points system exists, favour the actions it weights most and avoid wash volume.`;
  const hygiene = `Keep records of your activity (tx hashes, dates) so you can prove usage at any future snapshot; do not sybil across wallets — most modern airdrops filter for it.`;

  const byCategory: Record<string, string[]> = {
    Lending: [
      `Supply a blue-chip asset (ETH/USDC) to ${name} on ${chain} via ${url} and leave it supplied across multiple weeks.`,
      `Borrow a small amount against the supplied collateral and repay it — a real borrow/repay history is the strongest signal lending airdrops reward.`,
      `Use more than one market on ${name} (supply on ${chain}${otherChains.length ? `, then repeat on ${otherChains.join(" and ")}` : ""}) to look like a genuine multi-chain user.`,
      `If ${name} offers vaults/curator markets, allocate a portion to the flagship vault rather than only the base market.`,
    ],
    Dexs: [
      `Swap on ${name} (${chain}) regularly with varied pairs and sizes — volume and trade count are the classic DEX airdrop inputs.`,
      `Provide liquidity to a core pair on ${name} and keep the LP position open through at least one full fee epoch.`,
      `Use advanced order types if offered (limit orders, TWAP) to signal power-user behaviour.`,
      `Repeat on ${otherChains.length ? otherChains.join(" and ") : "a second deployment"} if ${name} is live there — cross-chain users are usually weighted higher.`,
    ],
    Derivatives: [
      `Open and close small perpetual positions on ${name} (${chain}) across several days — realised volume, not open interest, is what gets counted.`,
      `Deposit into the liquidity/vault side of ${name} (the counterparty pool) and keep it there while you trade.`,
      `Trade more than one market (e.g. a major and a long-tail pair) and test both long and short sides.`,
      `If ${name} runs seasons/points, concentrate activity inside the active season window announced on X${tw}.`,
    ],
    "Prediction Market": [
      `Trade real markets on ${name} — buy and sell outcome shares on several unrelated events, not just one headline market.`,
      `Provide liquidity to order books on ${name} where the UI allows it; market makers are consistently rewarded in prediction-market distributions.`,
      `Build a track record: resolve positions, claim winnings, and keep a history across weeks rather than a single burst.`,
      `Create or curate markets if ${name} supports it — creators are a distinct reward cohort.`,
    ],
    Yield: [
      `Deposit into ${name}'s flagship yield strategy on ${chain} via ${url} and hold through at least one full compounding cycle.`,
      `Split deposits across two strategies on ${name} (e.g. a stablecoin vault and an ETH vault) to diversify your footprint.`,
      `Claim and restake rewards at least once so the wallet shows a complete deposit → earn → claim loop.`,
      `Rebalance once mid-period — protocols often snapshot active managers, not just passive deposits.`,
    ],
    "Yield Aggregator": [
      `Route a deposit through ${name} (${chain}) into its top strategy and leave it compounding for several weeks.`,
      `Use the auto-compound / zap features on ${name} rather than depositing to the underlying protocol directly — aggregator usage is what counts here.`,
      `Hold positions in two different vaults on ${name} to cover more than one strategy snapshot.`,
      `Withdraw a small amount and redeposit once, so the wallet is not flagged as a one-touch sybil.`,
    ],
    CDP: [
      `Open a vault/CDP on ${name} (${chain}), mint a modest amount of its stablecoin, and keep the position healthy (no liquidation).`,
      `Use the minted stablecoin inside ${name}'s ecosystem (LP, lending market) instead of immediately selling it.`,
      `Adjust collateral once (top up or partially repay) to show active position management.`,
      `Keep the CDP open across multiple weeks — duration-weighted snapshots reward sticky minters.`,
    ],
    Restaking: [
      `Restake ETH/LSTs through ${name} on ${chain} and delegate to an operator if the UI requires it.`,
      `Choose more than one AVS/service to secure if ${name} offers a menu — breadth of delegation is a common scoring input.`,
      `Keep the restaked position untouched through at least one rewards epoch; frequent exits dilute eligibility.`,
      `Bridge a second deposit from ${otherChains.length ? otherChains[0] : "another chain"} to show cross-chain commitment.`,
    ],
    RWA: [
      `Complete any KYC/onboarding ${name} requires early — RWA distributions routinely gate on verified accounts.`,
      `Buy/hold the tokenised asset on ${name} (${chain}) through at least one yield distribution date.`,
      `Redeem a small amount once to complete the full buy → hold → redeem loop on-chain.`,
      `Follow ${name}${tw} for jurisdiction-specific eligibility rules before sizing up.`,
    ],
    "Risk Curators": [
      `Allocate to a vault curated by ${name} on ${chain} — curator airdrops (when they happen) reward vault depositors, not the underlying market users.`,
      `Stay allocated through at least one curator reallocation so your deposit is present in multiple snapshots.`,
      `Use a second vault from the same curator with a different risk profile if available.`,
      `Monitor curator fee/parameter changes on X${tw}; curators that later launch tokens usually announce to depositors first.`,
    ],
    "Onchain Capital Allocator": [
      `Deposit into ${name}'s allocation vault on ${chain} via ${url} and hold through a full allocation cycle.`,
      `Keep a portion in the allocator's stablecoin strategy and a portion in its ETH strategy if both exist.`,
      `Claim any distributed yield once rather than letting it auto-compound silently.`,
      `Watch for governance votes by ${name} — allocator tokens, if launched, typically go to long-duration allocators.`,
    ],
    "Basis Trading": [
      `Deposit into ${name}'s basis/carry vault on ${chain} and hold through at least one funding-rate cycle.`,
      `If ${name} lets you choose leverage or market, run a second, smaller position with different parameters.`,
      `Avoid withdrawing during negative-funding weeks — sticky capital is what basis vaults score.`,
      `Track ${name}${tw} for season announcements; carry products often run points seasons.`,
    ],
    Options: [
      `Buy and sell options on ${name} (${chain}) across at least two expiries — both sides of the book count.`,
      `Provide liquidity to an options vault on ${name} if offered, and keep it through one expiry settlement.`,
      `Exercise or settle one position to completion instead of only opening trades.`,
      `Trade more than one underlying (e.g. ETH and BTC) to widen your footprint.`,
    ],
    Insurance: [
      `Buy cover on ${name} for a protocol you actually use, and keep the policy active to expiry.`,
      `Stake capital in ${name}'s underwriting pool if it exists — underwriters are the core cohort for insurance-token distributions.`,
      `File no claims you don't need; a clean, long-duration policy history reads as genuine usage.`,
      `Renew once so the wallet shows repeat custom rather than a single purchase.`,
    ],
    "NFT Marketplace": [
      `List and sell at least one NFT on ${name}, and buy one from a different collection — both sides of the book matter.`,
      `Use ${name}'s advanced features (offers, bundles, trait bids) rather than only instant buys.`,
      `Keep trading across several weeks with varied collections; marketplace airdrops weight sustained volume.`,
      `If ${name} has a loyalty/points dashboard, complete its quests on ${chain}.`,
    ],
    Launchpad: [
      `Participate in at least one launch on ${name} (${chain}) with a small, complete buy → claim cycle.`,
      `Hold any launchpad tier/stake position ${name} offers for the full lock period instead of flipping immediately.`,
      `Join a second launch in a different category to avoid looking like a single-sale farmer.`,
      `Follow ${name}${tw} for allocation rules — launchpad tokens usually reward repeat participants.`,
    ],
    "DEX Aggregator": [
      `Route swaps through ${name} on ${chain} instead of going direct to the underlying DEX — aggregator volume is the metric.`,
      `Use limit orders / DCA features on ${name} at least once each.`,
      `Swap across ${otherChains.length ? otherChains.join(" and ") : "a second chain"} through the same interface.`,
      `Keep weekly swap activity for a month; aggregator airdrops historically reward consistent routers.`,
    ],
    "Perps Aggregator": [
      `Open perp trades routed through ${name} on ${chain} and close them fully — routed volume is what's scored.`,
      `Trade on two different underlying venues via ${name} if it aggregates more than one.`,
      `Use both market and limit orders through the aggregator UI.`,
      `Maintain activity across several weeks rather than one high-volume day.`,
    ],
    "AI Agents": [
      `Use ${name}'s agent product on ${chain} for a real task (not a test ping) and keep the resulting on-chain footprint.`,
      `If ${name} has agent tokens/launch mechanics, create or back one agent and hold the position.`,
      `Repeat usage weekly — agent platforms snapshot active users, not one-time visitors.`,
      `Join ${name}'s community channels${tw} for early-user programmes.`,
    ],
    Privacy: [
      `Use ${name} on ${chain} for a genuine private transfer/deposit and complete the full deposit → withdraw cycle.`,
      `Keep amounts varied and human-sized; round-number, same-day in/out patterns are filtered as wash activity.`,
      `Hold a position across several weeks if ${name} offers shielded balances or staking.`,
      `Read ${name}'s compliance notes before sizing up — privacy tooling carries jurisdiction-specific risk.`,
    ],
    Payments: [
      `Make real payments through ${name} (${chain}) — pay a merchant, a freelancer, or top up a card if offered.`,
      `Receive a payment through ${name} as well; two-sided usage is weighted above send-only.`,
      `Use ${name} across multiple weeks with different counterparties.`,
      `Complete any identity tier ${name} offers — payments tokens are usually gated on verified users.`,
    ],
    Gaming: [
      `Play ${name} (${chain}) to a meaningful milestone (level, season rank) rather than idling in menus.`,
      `Hold the game's core asset/NFT through a full season if one is running.`,
      `Complete weekly quests/events on ${name} — game airdrops weight quest completion heavily.`,
      `Trade one in-game asset on the marketplace to complete the play → earn → trade loop.`,
    ],
    SoFi: [
      `Create a profile on ${name} and complete its onboarding quests on ${chain}.`,
      `Trade keys/shares or social assets on ${name} with several different accounts, not one.`,
      `Post/engage consistently for a few weeks — social-fi distributions weight real engagement graphs.`,
      `Link the social accounts ${name} asks for; unverified profiles are usually excluded.`,
    ],
    Oracle: [
      `Integrate or consume ${name}'s data feeds on ${chain} in a real contract/app if you build; oracle airdrops reward integrators.`,
      `Stake or bond collateral with ${name} if it runs a staking programme.`,
      `Run a node/operator for ${name} if the network is permissionless — operators are the core cohort.`,
      `Follow ${name}${tw} for testnet incentives; oracle networks often reward testnet operators first.`,
    ],
    Wallets: [
      `Use ${name} as your daily wallet on ${chain} for a month — swap, bridge, and hold through it.`,
      `Use ${name}'s built-in swap/bridge so volume routes through its own contracts.`,
      `Enable any rewards/points programme inside ${name} and complete its starter quests.`,
      `Hold a diversified balance in ${name} across snapshots instead of emptying it between uses.`,
    ],
    "Stablecoin Issuer": [
      `Mint and hold ${name}'s stablecoin on ${chain} through at least one yield/interest distribution.`,
      `Use the stablecoin in a lending market or LP on ${chain} so it shows productive usage.`,
      `Redeem a small amount once to complete the mint → hold → redeem loop.`,
      `Keep balances across multiple weeks; issuer airdrops weight duration-weighted holders.`,
    ],
    Synthetics: [
      `Mint a synthetic asset on ${name} (${chain}) with healthy collateral and hold it through one rebalancing.`,
      `Trade the synthetic on ${name}'s exchange/LP rather than only minting it.`,
      `Add collateral once mid-period to show active position management.`,
      `Close the position cleanly (burn + withdraw) so the wallet shows a full lifecycle.`,
    ],
    "Leveraged Farming": [
      `Open a leveraged farm position on ${name} (${chain}) with conservative leverage and keep it through one harvest.`,
      `Harvest and compound rewards at least once instead of leaving them unclaimed.`,
      `Run a second position in a different pair if ${name} offers one.`,
      `Avoid liquidation — liquidated farmers are routinely excluded from distributions.`,
    ],
    Farm: [
      `Stake in ${name}'s main farm on ${chain} via ${url} and harvest at least twice.`,
      `Compound harvested rewards back into the farm once.`,
      `Spread across two pools on ${name} (a stable pair and a volatile pair).`,
      `Stay staked through any announced snapshot windows on X${tw}.`,
    ],
    "Staking Pool": [
      `Stake in ${name}'s pool on ${chain} and keep the position through a full reward epoch.`,
      `Claim rewards and restake a portion to show compounding behaviour.`,
      `If ${name} has multiple pools, use two with different lock durations.`,
      `Avoid unstaking during announced snapshot windows.`,
    ],
    "Liquidity Manager": [
      `Deposit into a managed LP vault on ${name} (${chain}) and let it rebalance through at least one range change.`,
      `Use a second vault with a different pair/fee tier on ${name}.`,
      `Claim accrued fees once so the wallet shows a complete deposit → earn → claim loop.`,
      `Keep the position for several weeks; managed-LP airdrops weight time-in-range.`,
    ],
    "NFT Lending": [
      `Take or fund a small NFT-backed loan on ${name} (${chain}) and see it through to repayment.`,
      `List an NFT as collateral at a realistic LTV rather than max leverage.`,
      `Repeat with a second collection if ${name} supports it.`,
      `Avoid liquidation — repaid loans are the positive signal.`,
    ],
    "Trading App": [
      `Trade through ${name} on ${chain} weekly with varied sizes — app-level volume is the metric.`,
      `Use ${name}'s advanced orders (limit, stop, DCA) at least once each.`,
      `Hold a balance in ${name}'s smart account across snapshots.`,
      `Complete any in-app quests/referral milestones ${name} runs.`,
    ],
    "Telegram Bot": [
      `Use ${name} for real trades on ${chain} over several weeks, not a single test buy.`,
      `Use the bot's sniper/limit features at least once each so usage isn't one-dimensional.`,
      `Keep a working balance in the bot wallet across snapshots.`,
      `Join ${name}'s channel${tw} for season/points announcements.`,
    ],
    Domains: [
      `Register a name on ${name} (${chain}) and set it as your primary identity.`,
      `Add records (address, avatar, socials) so the name is actually used, not just held.`,
      `Renew or register a second name in a different TLD/chain if offered.`,
      `Use the name in transactions (send to it, receive on it) across several weeks.`,
    ],
    "Identity & Reputation": [
      `Complete ${name}'s verification/attestation flow on ${chain} to the highest tier available.`,
      `Collect stamps/credentials from more than one issuer inside ${name}.`,
      `Use the credential in a real gated action (vote, claim, access) if any app accepts it.`,
      `Refresh attestations before they expire so the profile stays valid at snapshot time.`,
    ],
    "Developer Tools": [
      `Build something real with ${name} on ${chain} and deploy it — tooling airdrops reward builders, not holders.`,
      `Publish the project/repo and link it in ${name}'s showcase or grants programme.`,
      `Use ${name}'s testnet/faucet and mainnet tiers both.`,
      `Apply for ${name}'s grants/hackathons; grantees are a distinct distribution cohort.`,
    ],
    MEV: [
      `Run or delegate to ${name}'s infrastructure on ${chain} (builder/relay/searcher) if permissionless.`,
      `If ${name} offers MEV-protected RPC, route your own transactions through it for a month.`,
      `Keep uptime through multiple epochs — infrastructure rewards are uptime-weighted.`,
      `Follow ${name}${tw} for operator incentive programmes.`,
    ],
    "Crypto Card Issuer": [
      `Order and activate a card from ${name} and complete KYC to the tier that unlocks cashback.`,
      `Spend through the card weekly on real purchases — spend volume is the scored metric.`,
      `Top up from ${chain} and keep a working balance across snapshots.`,
      `Refer one genuine user if ${name} runs a referral programme.`,
    ],
  };

  const specific = byCategory[cat] ?? [
    `Use ${name}'s core product on ${chain} via ${url} for its intended purpose, with real (if small) amounts.`,
    `Complete the full usage loop ${name} offers (deposit → use → withdraw/claim) at least once.`,
    `Repeat usage across ${otherChains.length ? otherChains.join(" and ") : "multiple sessions"} over several weeks.`,
    `Join ${name}'s community${tw} and complete any quests or early-user programmes it runs.`,
  ];

  return [head, ...specific, tail, hygiene];
}

function buildRiskNotes(p: LlamaProtocol): string[] {
  const notes: string[] = [];
  const audits = p.audits ?? "0";
  if (audits === "0" || audits === "") {
    notes.push("DefiLlama records no audits for this protocol — smart-contract risk is unmitigated; size accordingly.");
  } else {
    notes.push(`DefiLlama records ${audits} audit(s); still verify the audit scope covers the contracts you would touch.`);
  }
  notes.push("No token launch is guaranteed: many tokenless protocols never issue one, or issue equity/points that never convert.");
  if ((p.tvl ?? 0) < 1e6) {
    notes.push("TVL under $1M: liquidity is thin and the protocol may not survive to a launch window.");
  }
  if ((p.change_7d ?? 0) < -20) {
    notes.push("TVL is down more than 20% in 7 days — momentum is negative; treat any launch thesis cautiously.");
  }
  return notes;
}

/* ------------------------------------------------------------ percentiles */

/** Percentile rank (0..1) of each value within the array (average-rank). */
function percentiles(values: number[]): number[] {
  const idx = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length).fill(0);
  const n = values.length;
  if (n <= 1) return out.fill(1);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && idx[j + 1].v === idx[i].v) j++;
    const avgRank = (i + j) / 2;
    const pct = avgRank / (n - 1);
    for (let k = i; k <= j; k++) out[idx[k].i] = pct;
    i = j + 1;
  }
  return out;
}

/**
 * Min-max normalisation on a log10 scale. Percentiles alone compress the
 * difference between a $2M protocol and a $2B one into a few points, which
 * would let age/chain-count outweigh launch value. Blending log-minmax
 * (absolute magnitude) with percentile (relative standing) keeps the
 * ranking honest to "what would the launch be worth".
 */
function logMinMax(values: number[]): number[] {
  const logs = values.map((v) => Math.log10(Math.max(0, v) + 1));
  const min = Math.min(...logs);
  const max = Math.max(...logs);
  if (max === min) return logs.map(() => 1);
  return logs.map((l) => (l - min) / (max - min));
}

function blend(a: number[], b: number[], wa: number): number[] {
  return a.map((v, i) => wa * v + (1 - wa) * b[i]);
}

/* ------------------------------------------------------------------ input */

async function loadProtocols(): Promise<{ data: LlamaProtocol[]; source: string }> {
  const candidates = [
    process.env.SNAPSHOT,
    join(ROOT, "snapshot.json"),
    join(ROOT, "data", "protocols.json"),
  ].filter(Boolean) as string[];
  for (const path of candidates) {
    if (existsSync(path)) {
      const raw = readFileSync(path, "utf8");
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error(`Snapshot at ${path} is not a JSON array.`);
      return { data: parsed as LlamaProtocol[], source: `local snapshot: ${path}` };
    }
  }
  let res: Response;
  try {
    res = await fetch(API_URL, { headers: { accept: "application/json" } });
  } catch (err) {
    throw new Error(
      `Failed to reach DefiLlama API (${API_URL}): ${(err as Error).message}. ` +
        `Place a snapshot at ./snapshot.json or ./data/protocols.json and re-run.`
    );
  }
  if (!res.ok) {
    throw new Error(
      `DefiLlama API returned HTTP ${res.status}. ` +
        `Place a snapshot at ./snapshot.json or ./data/protocols.json and re-run.`
    );
  }
  const data = (await res.json()) as LlamaProtocol[];
  // Cache for reproducible offline re-runs.
  try {
    mkdirSync(join(ROOT, "data"), { recursive: true });
    writeFileSync(join(ROOT, "data", "protocols.json"), JSON.stringify(data));
  } catch {
    /* caching is best-effort */
  }
  return { data, source: `live fetch: ${API_URL}` };
}

/* ------------------------------------------------------------------- main */

async function main(): Promise<void> {
  const { data: all, source } = await loadProtocols();
  const now = Date.now();

  const stage = {
    total: all.length,
    tokenless: 0,
    afterDerivativeFilter: 0,
    afterCategoryFilter: 0,
    final: 0,
  };

  const tokenless = all.filter(isTokenless);
  stage.tokenless = tokenless.length;

  const nonDerivative = tokenless.filter((p) => !isDerivative(p));
  stage.afterDerivativeFilter = nonDerivative.length;

  const candidates = nonDerivative.filter(
    (p) => !NON_CANDIDATE_CATEGORIES.has(p.category ?? "")
  );
  stage.afterCategoryFilter = candidates.length;
  stage.final = candidates.length;

  // Per-protocol derived metrics.
  interface Draft {
    p: LlamaProtocol;
    tvl: number;
    multiple: number;
    mFactor: number;
    implied: number;
    topChain: string | null;
    ageDays: number | null;
    momentumRaw: number;
  }
  const drafts: Draft[] = candidates.map((p) => {
    const tvl = typeof p.tvl === "number" && Number.isFinite(p.tvl) ? Math.max(0, p.tvl) : 0;
    const multiple = CATEGORY_MULTIPLES[p.category ?? ""] ?? DEFAULT_MULTIPLE;
    const mFactor = momentumFactor(p.change_7d ?? null);
    const implied = tvl * multiple * mFactor;
    const ageDays =
      typeof p.listedAt === "number" && p.listedAt > 0
        ? Math.max(0, Math.floor((now / 1000 - p.listedAt) / 86400))
        : null;
    const d1 = p.change_1d ?? 0;
    const d7 = p.change_7d ?? 0;
    const momentumRaw = Math.max(-100, Math.min(200, (d1 + d7) / 2));
    return { p, tvl, multiple, mFactor, implied, topChain: topChainOf(p), ageDays, momentumRaw };
  });

  const ages = drafts.map((d) => d.ageDays ?? -1);
  const knownAges = ages.filter((a) => a >= 0).sort((a, b) => a - b);
  const medianAge = knownAges.length ? knownAges[Math.floor(knownAges.length / 2)] : 0;

  // Size and value blend absolute magnitude (log-minmax, 60%) with relative
  // standing (percentile, 40%); the rest are pure percentiles.
  const sizePct = blend(
    logMinMax(drafts.map((d) => d.tvl)),
    percentiles(drafts.map((d) => Math.log10(d.tvl + 1))),
    0.6
  );
  const valuePct = blend(
    logMinMax(drafts.map((d) => d.implied)),
    percentiles(drafts.map((d) => Math.log10(d.implied + 1))),
    0.6
  );
  const momentumPct = percentiles(drafts.map((d) => d.momentumRaw));
  const reachPct = percentiles(drafts.map((d) => (d.p.chains ?? []).length));
  const maturityPct = percentiles(drafts.map((d) => (d.ageDays === null ? medianAge : d.ageDays)));

  const rows: BoardRow[] = drafts.map((d, i) => {
    const components: ScoreComponents = {
      size: round3(sizePct[i]),
      value: round3(valuePct[i]),
      momentum: round3(momentumPct[i]),
      reach: round3(reachPct[i]),
      maturity: round3(maturityPct[i]),
    };
    const score =
      Math.round(
        (0.4 * components.value +
          0.25 * components.size +
          0.15 * components.momentum +
          0.1 * components.reach +
          0.1 * components.maturity) *
          1000
      ) / 10;
    const cat = d.p.category ?? "Uncategorised";
    return {
      rank: 0, // assigned after sort
      name: d.p.name,
      slug: d.p.slug,
      category: cat,
      chains: (d.p.chains ?? []).filter(Boolean),
      chainCount: (d.p.chains ?? []).filter(Boolean).length,
      topChain: d.topChain,
      tvl: Math.round(d.tvl),
      change1h: numOrNull(d.p.change_1h),
      change1d: numOrNull(d.p.change_1d),
      change7d: numOrNull(d.p.change_7d),
      listedAt: d.p.listedAt ?? null,
      ageDays: d.ageDays,
      url: d.p.url ?? null,
      twitter: d.p.twitter ?? null,
      description: (d.p.description ?? "").trim(),
      audits: d.p.audits ?? null,
      categoryMultiple: d.multiple,
      momentumFactor: Math.round(d.mFactor * 1000) / 1000,
      impliedFdvUsd: Math.round(d.implied),
      assumptions:
        `Implied FDV = TVL (${fmtUsd(d.tvl)}) × ${cat} multiple ${d.multiple}× ` +
        `(comparable launched tokens in this vertical) × momentum factor ${d.mFactor.toFixed(3)} ` +
        `(from 7d TVL change ${d.p.change_7d === null || d.p.change_7d === undefined ? "n/a" : d.p.change_7d.toFixed(1) + "%"}). ` +
        `Estimate for ranking only — not a price prediction.`,
      score,
      scoreComponents: components,
      farmPlan: buildFarmPlan(d.p, d.topChain),
      riskNotes: buildRiskNotes(d.p),
    };
  });

  rows.sort((a, b) => b.score - a.score || b.impliedFdvUsd - a.impliedFdvUsd || b.tvl - a.tvl);
  rows.forEach((r, i) => (r.rank = i + 1));

  const totalTvl = rows.reduce((s, r) => s + r.tvl, 0);
  const totalImplied = rows.reduce((s, r) => s + r.impliedFdvUsd, 0);
  const categories = [...new Set(rows.map((r) => r.category))].sort();
  const chains = [...new Set(rows.flatMap((r) => r.chains))].sort();

  const meta = {
    title: "Token Launch Radar — tokenless protocol watchlist",
    generatedAt: new Date(now).toISOString(),
    source,
    filterStages: stage,
    watchlistSize: rows.length,
    aggregateTvlUsd: totalTvl,
    aggregateImpliedFdvUsd: totalImplied,
    categories,
    chains,
    methodology: {
      tokenless:
        "No CoinGecko id AND no symbol (DefiLlama writes '-'/'—') AND no positive market cap.",
      derivativeExclusions:
        "Categories: Liquid Staking, Liquid Restaking, Restaked BTC, Anchor BTC, Decentralized BTC, Stablecoin Wrapper, Canonical Bridge, Bridge, Cross Chain Bridge, Bridge Aggregator(s); plus name heuristics (wrapped/staked/restaked/liquid-staking words and known wrapped tickers).",
      nonCandidateExclusions:
        "CEX (centralised custodial wallets), Interface (front-end skins), Chain (chain-level TVL aggregates), Ponzi (DefiLlama's own label).",
      impliedFdv:
        "TVL × category FDV/TVL multiple (stated per category in code) × momentum factor (1 + clamp(change_7d,-50,100)/400).",
      rankScore:
        "0–100 weighted blend across the watchlist: implied value 40% + size 25% (each 60% log-minmax absolute magnitude + 40% percentile), momentum (avg 1d/7d change) 15%, chain reach 10%, maturity (days since listedAt) 10% (percentiles).",
    },
    disclaimer:
      "Research tooling, not financial advice. Implied values are model estimates with stated assumptions; no token launch is guaranteed.",
  };

  writeFileSync(join(ROOT, "board.json"), JSON.stringify({ meta, protocols: rows }, null, 2));

  // Dashboard data: top 500 by rank score, embedded as JS so the page works
  // from file:// with zero network requests.
  const dashRows = rows.slice(0, 500);
  const dashPayload = { meta: { ...meta, dashboardRows: dashRows.length }, protocols: dashRows };
  mkdirSync(join(ROOT, "dashboard"), { recursive: true });
  writeFileSync(
    join(ROOT, "dashboard", "data.js"),
    `// Generated by main.ts — do not edit by hand.\nwindow.BOARD = ${JSON.stringify(dashPayload)};\n`
  );

  console.log(`Source: ${source}`);
  console.log(
    `Filters: ${stage.total} tracked → ${stage.tokenless} tokenless → ` +
      `${stage.afterDerivativeFilter} non-derivative → ${stage.final} on the board`
  );
  console.log(`Board written: board.json (${rows.length} rows), dashboard/data.js (${dashRows.length} rows)`);
  console.log(`Aggregate TVL ${fmtUsd(totalTvl)} · Aggregate implied FDV ${fmtUsd(totalImplied)}`);
  console.log("Top 10:");
  for (const r of rows.slice(0, 10)) {
    console.log(
      `  #${r.rank} ${r.name} [${r.category}] TVL ${fmtUsd(r.tvl)} → implied ${fmtUsd(r.impliedFdvUsd)} · score ${r.score}`
    );
  }
}

function numOrNull(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

main().catch((err: Error) => {
  console.error(`\nERROR: ${err.message}`);
  process.exit(1);
});
