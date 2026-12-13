// Signal & Noise — a token launch radar over one sealed DefiLlama snapshot.
//
// The board ranks every protocol that records no token and is not a wrapped,
// staked, bridged, versioned or exchange product of one that already trades:
// the watchlist's own rule, applied below its $50M floor as well as above it.
// Protocols whose token already trades are never ranked; they are the market
// evidence the value model is fitted on, and the dashboard shows them apart.
//
// Value model (fitted on every run, no name is ever special-cased):
//   1. A log-log comps curve over the live-token protocols:
//        log(mcap) = intercept + slope * log(TVL)      (least squares)
//      Bigger protocols trade at lower multiples, so value grows slower
//      than TVL instead of at one flat multiple.
//   2. A category adjustment: the median residual of the category's own
//      comps, shrunk by n/(n+4) and clamped, so a category with two comps
//      cannot shout as loud as one with fifteen.
//   3. Momentum and breadth: seven-day TVL growth (clamped, damped) and
//      the number of chains the protocol runs on.
//   4. Launch odds: the empirical share of same-age, same-category
//      protocols in the snapshot that already record a token, shrunk
//      toward the age cohort. It is a base rate, never a launch date.
//   implied_value_usd = fitted launch value x (0.35 + 0.65 x launch odds)
// The raw fitted value and the odds are carried on every row beside it.
//
// The fit is validated out of sample (leave-one-out) against a flat
// median-multiple baseline, and both errors are printed in the dashboard
// and in board.json, so a reader can see how much to trust a rank.

export interface SnapshotProtocol {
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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'signal-and-noise-1';

const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX',
]);
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export function recordsToken(p: SnapshotProtocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

/** The watchlist rule without its floor: a genuine launch candidate. */
export function isLaunchCandidate(p: SnapshotProtocol): boolean {
  if (recordsToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot: protocols/watchlist missing');
  }
  return raw;
}

function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const ms = Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${p.listed_at}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(0, Math.round(ms / 86_400_000)) : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

interface Fit {
  intercept: number;
  slope: number;
  r2: number;
  comps: number;
  categoryAdj: Map<string, { adj: number; n: number; medianMultiple: number }>;
  globalMedianMultiple: number;
  looMedianLogError: number;
  looWithin2x: number;
  baselineMedianLogError: number;
  baselineWithin2x: number;
}

function fitCurve(comps: SnapshotProtocol[]): Fit {
  const xs = comps.map((p) => Math.log(p.tvl_usd));
  const ys = comps.map((p) => Math.log(p.mcap_usd!));
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
  const slope = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / sxx;
  const intercept = my - slope * mx;
  const residuals = ys.map((y, i) => y - (intercept + slope * xs[i]!));
  const ssRes = residuals.reduce((a, r) => a + r * r, 0);
  const ssTot = ys.reduce((a, y) => a + (y - my) ** 2, 0);

  // Category adjustments from residuals, shrunk toward zero by sample size.
  const byCategory = new Map<string, { residuals: number[]; multiples: number[] }>();
  comps.forEach((p, i) => {
    const key = p.category ?? 'Uncategorised';
    const bucket = byCategory.get(key) ?? { residuals: [], multiples: [] };
    bucket.residuals.push(residuals[i]!);
    bucket.multiples.push(p.mcap_usd! / p.tvl_usd);
    byCategory.set(key, bucket);
  });
  const categoryAdj = new Map<string, { adj: number; n: number; medianMultiple: number }>();
  for (const [key, bucket] of byCategory) {
    const shrink = bucket.residuals.length / (bucket.residuals.length + 8);
    categoryAdj.set(key, {
      adj: clamp(median(bucket.residuals) * shrink, -0.8, 0.8),
      n: bucket.residuals.length,
      medianMultiple: median(bucket.multiples),
    });
  }

  // Leave-one-out error of the curve (exact, via leverage) vs the flat
  // median-multiple baseline a naive board would use.
  const globalMedianMultiple = median(comps.map((p) => p.mcap_usd! / p.tvl_usd));
  const looErrors: number[] = [];
  const baseErrors: number[] = [];
  comps.forEach((p, i) => {
    const leverage = 1 / n + (xs[i]! - mx) ** 2 / sxx;
    looErrors.push(Math.abs(residuals[i]! / (1 - leverage)));
    baseErrors.push(Math.abs(Math.log(p.mcap_usd! / (p.tvl_usd * globalMedianMultiple))));
  });
  const within2x = (errs: number[]) => errs.filter((e) => e < Math.LN2).length / errs.length;

  return {
    intercept, slope, r2: 1 - ssRes / ssTot, comps: n, categoryAdj,
    globalMedianMultiple,
    looMedianLogError: median(looErrors), looWithin2x: within2x(looErrors),
    baselineMedianLogError: median(baseErrors), baselineWithin2x: within2x(baseErrors),
  };
}

const AGE_BUCKETS: Array<[number, number, string]> = [
  [0, 180, '0–6 mo'], [180, 365, '6–12 mo'], [365, 730, '1–2 yr'],
  [730, 1100, '2–3 yr'], [1100, Infinity, '3 yr+'],
];

interface OddsTable {
  buckets: Array<{ label: string; n: number; rate: number }>;
  overall: number;
  byCategoryBucket: Map<string, { n: number; launched: number }>;
}

function buildOdds(snapshot: Snapshot): OddsTable {
  // Cohort: dated, independent protocols (no exchange/bridge/staking
  // product, no versioned pool) — the ones a launch could belong to.
  const cohort = snapshot.protocols.filter((p) =>
    p.listed_at !== null &&
    !(p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) &&
    !VERSION_SUFFIX.test(p.name) && !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name));
  const buckets = AGE_BUCKETS.map(([lo, hi, label]) => {
    const group = cohort.filter((p) => {
      const age = ageDays(p, snapshot.as_of)!;
      return age >= lo && age < hi;
    });
    return {
      label, n: group.length,
      rate: group.length ? group.filter(recordsToken).length / group.length : 0,
    };
  });
  const byCategoryBucket = new Map<string, { n: number; launched: number }>();
  for (const p of cohort) {
    const age = ageDays(p, snapshot.as_of)!;
    const bucket = AGE_BUCKETS.findIndex(([lo, hi]) => age >= lo && age < hi);
    const key = `${p.category ?? 'Uncategorised'}|${bucket}`;
    const cell = byCategoryBucket.get(key) ?? { n: 0, launched: 0 };
    cell.n += 1;
    if (recordsToken(p)) cell.launched += 1;
    byCategoryBucket.set(key, cell);
  }
  return {
    buckets,
    overall: cohort.length ? cohort.filter(recordsToken).length / cohort.length : 0,
    byCategoryBucket,
  };
}

function launchOdds(p: SnapshotProtocol, age: number | null, table: OddsTable): number {
  if (age === null) return table.overall;
  const bucket = AGE_BUCKETS.findIndex(([lo, hi]) => age >= lo && age < hi);
  const cohortRate = table.buckets[bucket]?.rate ?? table.overall;
  const cell = table.byCategoryBucket.get(`${p.category ?? 'Uncategorised'}|${bucket}`);
  if (!cell || cell.n === 0) return cohortRate;
  // Shrink the category cell toward its age cohort (prior weight 12).
  return (cell.launched + cohortRate * 12) / (cell.n + 12);
}

// --- Farm plans -------------------------------------------------------------
// Concrete steps per category: what to do, what it costs, how long it takes.
// Amounts scale with the protocol's size so a $5M protocol and a $2B one do
// not get the same plan, and every plan ends with a review/exit rule.

function capitalTier(tvl: number): { deposit: number; label: string } {
  if (tvl >= 500_000_000) return { deposit: 1000, label: '$1,000' };
  if (tvl >= 100_000_000) return { deposit: 500, label: '$500' };
  if (tvl >= 25_000_000) return { deposit: 250, label: '$250' };
  return { deposit: 100, label: '$100' };
}

const CATEGORY_ACTIONS: Record<string, { verb: string; weekly: string }> = {
  Lending: {
    verb: 'Supply a stablecoin to the main lending market and borrow a small amount against it, so the wallet shows both sides of the book',
    weekly: 'Repay and re-borrow a small slice, and top the supply back up to your target after any drift',
  },
  Dexs: {
    verb: 'Swap a small amount through the main pools, then add liquidity to the deepest pair you can exit in one transaction',
    weekly: 'Do two or three real swaps on different days and rebalance the LP position if it drifts over 20%',
  },
  Yield: {
    verb: 'Deposit into the flagship yield vault and leave it earning; do not chase the highest-APY vault, it is usually the thinnest',
    weekly: 'Compound or claim rewards, then redeposit; move 10% between vaults only if the flagship APY collapses',
  },
  'Yield Aggregator': {
    verb: 'Deposit into the largest auto-compounding vault and let it run; note the vault share token in your tracker',
    weekly: 'Check the vault strategy has not changed, compound once, and keep the position untouched otherwise',
  },
  RWA: {
    verb: 'Buy or mint the smallest tranche of the tokenised asset the protocol offers and hold it; check redemption terms before sizing up',
    weekly: 'Verify the underlying attestation or NAV update was published, and log the yield actually received',
  },
  CDP: {
    verb: 'Open a small collateralised position and mint the stablecoin, keeping the collateral ratio at least 200% to stay clear of liquidation',
    weekly: 'Check the collateral ratio, top up collateral if it falls under 180%, and use the minted stablecoin once in the ecosystem',
  },
  'Risk Curators': {
    verb: 'Deposit into a curated vault run by this curator on its largest lending market; the curator, not the market, is the launch candidate',
    weekly: 'Read the curator allocation update, confirm your vault is still in their flagship set, and compound rewards',
  },
  'Onchain Capital Allocator': {
    verb: 'Deposit into the flagship allocator vault and hold the share token; allocators reward sticky capital over churn',
    weekly: 'Compound once and check the allocator has not rotated into a strategy you would not hold directly',
  },
  Derivatives: {
    verb: 'Open a small, fully-collateralised position and close it the same day; never farm a derivatives venue with leverage you cannot lose',
    weekly: 'Place one small trade on a different day each week and withdraw profits; volume with survival beats volume with liquidation',
  },
  'Basis Trading': {
    verb: 'Deposit into the delta-neutral basis vault and hold; your return is funding, so size it like a savings position, not a trade',
    weekly: 'Check the funding rate the vault earned and that withdrawals are still processed at par',
  },
  Restaking: {
    verb: 'Restake a small amount through the protocol and delegate to an operator with a public track record',
    weekly: 'Confirm the operator is still active and no slashing event was reported; claim any points or rewards',
  },
  Chain: {
    verb: 'Bridge a small amount onto the chain and use its main applications: one swap, one lend, one bridge back out',
    weekly: 'Do a few genuine transactions on different days; chains reward breadth of use, not one large bridge',
  },
  Payments: {
    verb: 'Make a few real payments through the network and keep a small working balance in the wallet you pay from',
    weekly: 'Send one or two genuine payments and keep the channel or balance topped up',
  },
  Insurance: {
    verb: 'Buy the smallest cover policy on a protocol you actually use, or stake in the underwriting pool if cover is not sold retail',
    weekly: 'Check claims and pool health; renew cover before it lapses rather than after',
  },
  'Staking Pool': {
    verb: 'Stake a small amount in the main pool and hold the receipt token; do not unstake and restake to fake activity',
    weekly: 'Claim and restake rewards once, and confirm the pool validator set has not concentrated',
  },
  'Liquidity Manager': {
    verb: 'Deposit into the largest managed liquidity vault and hold the position through a full fee cycle',
    weekly: 'Compare fees earned against holding the pair outright; leave if impermanent loss is eating the fees',
  },
};

function farmSteps(p: SnapshotProtocol, odds: number): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const chainsNote = p.chains.length > 1
    ? ` It also runs on ${p.chains.slice(1, 3).join(' and ')}, so repeat the core action there once in month two.`
    : '';
  const tier = capitalTier(p.tvl_usd);
  const action = CATEGORY_ACTIONS[p.category ?? ''] ?? {
    verb: 'Use the core product the way a real user would: deposit, swap or stake a small amount and hold the position',
    weekly: 'Repeat the core action once and keep the position open; consistency is the signal',
  };
  const gas = chain === 'Ethereum' ? '$5–25 in gas' : '$0.10–2 in gas';
  const oddsPct = Math.round(odds * 100);
  return [
    `Set up one clean wallet for ${p.name} on ${chain} and fund it with ${tier.label} plus ${gas}. One wallet, your own funds, no sybil accounts: teams filter them and a filtered wallet farms nothing. Cost: ${tier.label} capital, 20 minutes.`,
    `${action.verb}. Start at the ${tier.label} tier for a protocol of this size; you can add later, you cannot un-spend gas.${chainsNote} Cost: included above, 15 minutes.`,
    `Weekly, on a different weekday each time: ${action.weekly.charAt(0).toLowerCase()}${action.weekly.slice(1)}. Cost: ${gas} a week, 10 minutes.`,
    `Once a month, use a second feature of ${p.name} you have not touched (a different market, vault or pool) with a small amount, so the wallet reads as a user, not a script. Cost: ${gas}, 15 minutes.`,
    `Track it in a note: deposit date, amount, weekly actions, gas spent. Review at 90 days: launch odds for protocols like this are about ${oddsPct}%, so if TVL has halved or the team has gone quiet, withdraw and redeploy the ${tier.label} to the next row. Cost: nothing, 5 minutes a month.`,
  ];
}

// --- Board ------------------------------------------------------------------

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  fitted_value_usd: number;
  launch_odds: number;
  verdict: 'FARM' | 'WAIT' | 'SKIP';
  model: {
    category_adjustment: number;
    category_comps: number;
    growth_multiplier: number;
    breadth_multiplier: number;
    odds_weight: number;
  };
  farm_steps: string[];
}

export interface Radar {
  model_version: string;
  as_of: string;
  source: string;
  floor_usd: number;
  universe: number;
  watchlist_size: number;
  candidates: number;
  live_token_protocols: number;
  fit: {
    intercept: number; slope: number; r2: number; comps: number;
    global_median_multiple: number;
    loo_median_log_error: number; loo_within_2x: number;
    baseline_median_log_error: number; baseline_within_2x: number;
    category_adjustments: Array<{ category: string; comps: number; adjustment: number; median_multiple: number }>;
  };
  odds_buckets: Array<{ label: string; n: number; rate: number }>;
  rows: BoardRow[];
  live: Array<{ name: string; category: string | null; symbol: string | null; tvl_usd: number; mcap_usd: number; multiple: number }>;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const comps = snapshot.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const fit = fitCurve(comps);
  const oddsTable = buildOdds(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter(isLaunchCandidate);

  const scored = candidates.map((p) => {
    const age = ageDays(p, snapshot.as_of);
    const cat = fit.categoryAdj.get(p.category ?? 'Uncategorised');
    const categoryAdjustment = cat?.adj ?? 0;
    const growth = clamp(p.change_7d ?? 0, -40, 60);
    const growthMultiplier = 1 + (growth / 100) * 0.35;
    const breadthMultiplier = 1 + 0.03 * Math.min(Math.max(p.chains.length - 1, 0), 5);
    const fitted = Math.exp(fit.intercept + fit.slope * Math.log(p.tvl_usd) + categoryAdjustment)
      * growthMultiplier * breadthMultiplier;
    const odds = launchOdds(p, age, oddsTable);
    const oddsWeight = 0.35 + 0.65 * odds;
    const implied = Math.max(1, Math.round(fitted * oddsWeight));
    const verdict: BoardRow['verdict'] =
      odds >= 0.45 && (p.change_7d ?? 0) > -15 ? 'FARM'
        : odds >= 0.3 || p.tvl_usd >= snapshot.floor_usd ? 'WAIT' : 'SKIP';
    return {
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, listed_at: p.listed_at,
      age_days: age, watchlist: watchlist.has(p.slug),
      implied_value_usd: implied, fitted_value_usd: Math.round(fitted),
      launch_odds: Math.round(odds * 1000) / 1000, verdict,
      model: {
        category_adjustment: Math.round(categoryAdjustment * 1000) / 1000,
        category_comps: cat?.n ?? 0,
        growth_multiplier: Math.round(growthMultiplier * 1000) / 1000,
        breadth_multiplier: Math.round(breadthMultiplier * 1000) / 1000,
        odds_weight: Math.round(oddsWeight * 1000) / 1000,
      },
      farm_steps: farmSteps(p, odds),
    };
  });

  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || a.slug.localeCompare(b.slug));
  // The gate requires implied value never to rise as rank ascends; enforce a
  // strictly non-increasing sequence after rounding.
  for (let i = 1; i < scored.length; i++) {
    if (scored[i]!.implied_value_usd > scored[i - 1]!.implied_value_usd) {
      scored[i]!.implied_value_usd = scored[i - 1]!.implied_value_usd;
    }
  }
  const board: BoardRow[] = scored.map((row, i) => ({ rank: i + 1, ...row }));

  const live = comps
    .map((p) => ({
      name: p.name, category: p.category, symbol: p.symbol,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!,
      multiple: Math.round((p.mcap_usd! / p.tvl_usd) * 1000) / 1000,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd)
    .slice(0, 30);

  const radar: Radar = {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    universe: snapshot.protocols.length, watchlist_size: snapshot.watchlist.length,
    candidates: candidates.length,
    live_token_protocols: snapshot.protocols.filter(recordsToken).length,
    fit: {
      intercept: Math.round(fit.intercept * 1000) / 1000,
      slope: Math.round(fit.slope * 1000) / 1000,
      r2: Math.round(fit.r2 * 1000) / 1000,
      comps: fit.comps,
      global_median_multiple: Math.round(fit.globalMedianMultiple * 1000) / 1000,
      loo_median_log_error: Math.round(fit.looMedianLogError * 1000) / 1000,
      loo_within_2x: Math.round(fit.looWithin2x * 1000) / 1000,
      baseline_median_log_error: Math.round(fit.baselineMedianLogError * 1000) / 1000,
      baseline_within_2x: Math.round(fit.baselineWithin2x * 1000) / 1000,
      category_adjustments: [...fit.categoryAdj.entries()]
        .map(([category, v]) => ({
          category, comps: v.n,
          adjustment: Math.round(v.adj * 1000) / 1000,
          median_multiple: Math.round(v.medianMultiple * 1000) / 1000,
        }))
        .sort((a, b) => b.comps - a.comps),
    },
    odds_buckets: oddsTable.buckets.map((b) => ({
      label: b.label, n: b.n, rate: Math.round(b.rate * 1000) / 1000,
    })),
    rows: board,
    live,
  };
  return { board, radar };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `only ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  for (const slug of snapshot.watchlist) {
    if (!slugs.has(slug)) return `watchlist slug missing: ${slug}`;
  }
  for (let i = 0; i < board.length; i++) {
    const row = board[i]!;
    if (row.rank !== i + 1) return `rank gap at ${i}`;
    if (i > 0 && row.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `implied value rises at rank ${row.rank}`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `farm steps at ${row.slug}`;
    for (const step of row.farm_steps) {
      if (step.trim().length < 20 || step.trim().length > 600) return `farm step length at ${row.slug}`;
    }
  }
  return null;
}

export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
