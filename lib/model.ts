// 📡 Trading signals: https://194-242-56-10.sslip.io/m/gh
// Token Radar model: rank pre-token protocols by implied launch value.
//
// Everything here is derived from the sealed snapshot and nothing else:
// no name is special-cased, no price is fetched, no external data is used.
// The value model reads the market the snapshot itself records: for every
// category, the median market-cap-to-TVL ratio of the protocols in that
// category whose token already trades. A pre-token protocol is then worth
// its own TVL times its category's median ratio, adjusted for how fast it
// grew in the last 7 days and for how long it has run with no token.
//
//   implied = TVL x category_multiple x growth_mult x maturity_mult
//
//   category_multiple  median(mcap / TVL) over token protocols in the
//                      category with at least 3 samples; the global median
//                      otherwise; clamped to [0.02, 2.0] so one outlier
//                      category cannot price the whole board.
//   growth_mult        1 + clamp(change_7d, -60, +120) / 100 x 0.5
//   maturity_mult      0.6 + min(age_days, 1095) / 1095 x 0.4
//                      (age unknown: 365 days, a neutral prior)
//   implied            max(1, round(...))
//
// A protocol is rankable when the snapshot records no token for it
// (mcap, gecko_id and symbol are all null) and it is not a wrapped or
// staked product of a token that trades: not a bridge, liquid staking or
// restaking product, not a centralised exchange, not a versioned copy of
// another protocol (a name ending in V2, v3, 1.2 ...), no whole word
// "wrapped", "staked" or "staking" in its name, and not named after a
// centralised exchange. The watchlist is the floor: every watchlist slug
// is on the board, and the early radar adds every other rankable protocol
// below the floor, so the board is the watchlist plus the early catches.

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

export interface CategoryMultiple {
  // The multiple the model actually uses for this category: the category's
  // own median when at least min_category_samples token protocols were
  // sampled, otherwise the global median (see multiple_source on the row).
  multiple: number;
  // The category's own median mcap/TVL, before any fallback or clamp.
  category_median: number;
  samples: number;
}

export interface ModelParams {
  growth_cap: number;
  growth_floor: number;
  growth_weight: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  multiple_floor: number;
  multiple_cap: number;
  min_category_samples: number;
}

export const MODEL_VERSION = 'radar-v2';

export const MODEL: ModelParams = {
  growth_cap: 120,
  growth_floor: -60,
  growth_weight: 0.5,
  maturity_floor: 0.6,
  maturity_range: 0.4,
  maturity_days: 1095,
  unknown_age_days: 365,
  multiple_floor: 0.02,
  multiple_cap: 2.0,
  min_category_samples: 3,
};

export interface ModelBreakdown {
  multiple: number;
  // 'category' when the multiple is the category's own median (at least
  // min_category_samples token protocols sampled), 'global' when the
  // category had too few and the global median was used instead.
  multiple_source: 'category' | 'global';
  multiple_samples: number;
  base_usd: number;
  growth_mult: number;
  maturity_mult: number;
  age_days: number | null;
  implied_value_usd: number;
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

// A board row plus the figures the dashboard shows for it. board.json
// carries only the five fields the gate allows; the extra figures live
// in data.js, where the dashboard reads them.
export interface DashboardRow extends BoardRow {
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  multiple_source: 'category' | 'global';
  multiple_samples: number;
  base_usd: number;
  growth_mult: number;
  maturity_mult: number;
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  change_7d: number | null;
}

const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isExcludedProduct(p: SnapshotProtocol): boolean {
  if (EXCLUDED_CATEGORIES.has(p.category || '')) return true;
  if (VERSIONED_NAME.test(p.name)) return true;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return true;
  for (const prefix of EXCHANGE_PREFIXES) {
    if (p.name.startsWith(prefix)) return true;
  }
  return false;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isExcludedProduct(p);
}

export function ageDays(p: SnapshotProtocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const listed = Date.parse(p.listed_at + 'T00:00:00Z');
  const ref = Date.parse(asOf + 'T00:00:00Z');
  if (!isFinite(listed) || !isFinite(ref)) return null;
  return Math.max(0, Math.round((ref - listed) / 86400000));
}

export function computeMultiples(protocols: SnapshotProtocol[]): { byCategory: Record<string, CategoryMultiple>; global: number; samples: number } {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of protocols) {
    // A market cap must be a positive number to be a market: the snapshot
    // records one protocol (autofinance) with mcap_usd -1, a data quirk
    // that is excluded here rather than priced.
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      const ratio = p.mcap_usd / p.tvl_usd;
      allRatios.push(ratio);
      const cat = p.category || 'Other';
      if (!ratiosByCategory.has(cat)) ratiosByCategory.set(cat, []);
      ratiosByCategory.get(cat)!.push(ratio);
    }
  }
  const global = median(allRatios);
  const byCategory: Record<string, CategoryMultiple> = {};
  for (const [cat, ratios] of ratiosByCategory) {
    const categoryMedian = median(ratios);
    const multiple = ratios.length >= MODEL.min_category_samples ? categoryMedian : global;
    byCategory[cat] = {
      multiple: clamp(multiple, MODEL.multiple_floor, MODEL.multiple_cap),
      category_median: categoryMedian,
      samples: ratios.length,
    };
  }
  return { byCategory, global, samples: allRatios.length };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function impliedOf(
  p: SnapshotProtocol,
  multiples: Record<string, CategoryMultiple>,
  globalMultiple: number,
  asOf: string,
): ModelBreakdown {
  const entry = multiples[p.category || 'Other'];
  const useCategory = entry !== undefined && entry.samples >= MODEL.min_category_samples;
  const multiple = useCategory
    ? entry.multiple
    : clamp(globalMultiple, MODEL.multiple_floor, MODEL.multiple_cap);
  const multipleSamples = entry ? entry.samples : 0;
  const change = p.change_7d === null || p.change_7d === undefined ? 0 : p.change_7d;
  const growth = clamp(change, MODEL.growth_floor, MODEL.growth_cap);
  const growthMult = 1 + (growth / 100) * MODEL.growth_weight;
  const age = ageDays(p, asOf);
  const ageForModel = age === null ? MODEL.unknown_age_days : age;
  const maturityMult =
    MODEL.maturity_floor +
    (Math.min(Math.max(ageForModel, 0), MODEL.maturity_days) / MODEL.maturity_days) * MODEL.maturity_range;
  const base = p.tvl_usd * multiple;
  const implied = Math.max(1, Math.round(base * growthMult * maturityMult));
  return {
    multiple,
    multiple_source: useCategory ? 'category' : 'global',
    multiple_samples: multipleSamples,
    base_usd: Math.round(base),
    growth_mult: roundTo(growthMult, 4),
    maturity_mult: roundTo(maturityMult, 4),
    age_days: age,
    implied_value_usd: implied,
  };
}

function roundTo(n: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(n * factor) / factor;
}

// ---------------------------------------------------------------------------
// Farm plans. Every step is derived from the protocol's own category,
// chains, TVL and age: no name is special-cased. Capital scales with TVL,
// gas notes follow the protocol's main chain, the hold follows its age.
// ---------------------------------------------------------------------------

function chainOf(p: SnapshotProtocol): string {
  return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain';
}

function capitalFor(tvl: number): number {
  if (tvl >= 5e9) return 250;
  if (tvl >= 1e9) return 150;
  if (tvl >= 1e8) return 100;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

// Gas is the one cost that changes by chain: Ethereum and Bitcoin
// transactions cost dollars, most L2s and alt-L1s cost cents.
const CHEAP_CHAINS = new Set([
  'Base', 'Arbitrum', 'Optimism', 'Polygon', 'Solana', 'Binance', 'Avalanche',
  'Sonic', 'Berachain', 'Blast', 'Linea', 'Scroll', 'zkSync Era', 'Mantle',
  'Mode', 'Sei', 'Sui', 'Aptos', 'Near', 'Fantom', 'Cronos', 'Gnosis',
  'Celo', 'Kava', 'Harmony', 'Moonbeam', 'Moonriver', 'Fraxtal', 'Unichain',
  'Ink', 'Katana', 'Stable', 'Tempo', 'Monad', 'Plasma', 'Hyperliquid L1',
  'BOB', 'Corn', 'Citrea', 'Mezo', 'Fluent', 'Pharos', 'Hemi', 'Bitlayer',
  'CORE', 'Arc', 'Robinhood Chain', 'Stellar', 'Flare', 'Tron', 'Bittensor',
]);
function gasNote(chain: string): string {
  if (chain === 'Ethereum' || chain === 'Bitcoin') return 'about $8 of gas';
  if (CHEAP_CHAINS.has(chain)) return 'under $1 of gas';
  return 'about $2 of gas';
}

interface CategoryActions {
  main: string;
  second: string;
}

function actionsFor(p: SnapshotProtocol, capital: number, chain: string): CategoryActions {
  const c = (p.category || '').toLowerCase();
  const name = p.name;
  const deposit = `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return {
      main: `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`,
      second: `Borrow $10 against the deposit and repay it within the week, so the wallet shows both sides of the market.`,
    };
  }
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm') || c.includes('liquidity manager')) {
    return {
      main: `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`,
      second: `Swap $10 through ${name}'s own router on ${chain} and keep the receipt.`,
    };
  }
  if (c.includes('bridge')) {
    return {
      main: `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds inside its app.`,
      second: `Bridge $25 back the other way a week later, so the wallet shows repeated use.`,
    };
  }
  if (c.includes('staking') || c.includes('restak')) {
    return {
      main: `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt token.`,
      second: `Restake or top up $25 of the position a week later from the same wallet.`,
    };
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option') || c.includes('basis')) {
    return {
      main: `Deposit $${capital} of USDC as margin on ${name} and open one small hedge on ${chain}.`,
      second: `Close the hedge and open a second small position in the opposite direction a week later.`,
    };
  }
  if (c.includes('prediction')) {
    return {
      main: `Fund $${capital} and place one market position on ${name} on ${chain}.`,
      second: `Place a second position on a different market a week later.`,
    };
  }
  if (c.includes('allocator') || c.includes('curator') || c.includes('risk')) {
    return {
      main: `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`,
      second: `Deposit $25 into a second ${name} vault from the same wallet a week later.`,
    };
  }
  if (c.includes('stable')) {
    return {
      main: `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it.`,
      second: p.chains.length > 1
        ? `Move $25 of the position to a second chain ${name} supports, so the wallet is active on more than one chain.`
        : `Redeem and re-mint $25 of the position a week later to refresh the activity.`,
    };
  }
  if (c.includes('rwa')) {
    return {
      main: `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it.`,
      second: `Buy $25 more of the yield asset a week later from the same wallet.`,
    };
  }
  if (c.includes('insurance')) {
    return {
      main: `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`,
      second: `Renew or extend $25 of the cover a week later.`,
    };
  }
  if (c.includes('payment')) {
    return {
      main: `Move $${capital} through ${name} on ${chain} as a real payment and keep the receipt.`,
      second: `Send a second $25 payment through ${name} a week later.`,
    };
  }
  if (c.includes('launchpad')) {
    return {
      main: `Join a $${capital} allocation on ${name} on ${chain} and hold the allocation.`,
      second: `Join a second, smaller allocation a week later from the same wallet.`,
    };
  }
  if (c.includes('nft')) {
    return {
      main: `Use $${capital} to buy or list on ${name} on ${chain} and keep the position.`,
      second: `Place a second bid or listing of $25 a week later.`,
    };
  }
  if (c.includes('index')) {
    return {
      main: `Buy $${capital} of the ${name} index on ${chain} and hold it.`,
      second: `Buy $25 more of the index a week later from the same wallet.`,
    };
  }
  if (c.includes('locker')) {
    return {
      main: `Lock $${capital} of tokens through ${name} on ${chain} for the shortest lock it offers.`,
      second: `Lock a further $25 a week later from the same wallet.`,
    };
  }
  if (c.includes('governance')) {
    return {
      main: `Deposit $${capital} into ${name} on ${chain} and delegate the voting power.`,
      second: `Vote on ${name}'s latest proposal from the wallet that holds the position.`,
    };
  }
  if (c.includes('privacy') || c.includes('ai agent') || c.includes('decentralized ai')) {
    return {
      main: `Use $${capital} inside ${name} on ${chain} for its core action and keep the position open.`,
      second: `Repeat the core action with $25 a week later from the same wallet.`,
    };
  }
  return {
    main: deposit,
    second: `Make a second, different action — a swap, a borrow, or a vote — so the wallet's activity is not a single deposit.`,
  };
}

function stepText(text: string, cost: string, time: string): string {
  let s = `${text} Cost: ${cost}. Time: ${time}.`;
  if (s.length > 600) s = s.slice(0, 596) + '...';
  if (s.length < 20) s += " Hold the position and check the protocol's own page.";
  return s;
}

export function farmSteps(p: SnapshotProtocol, asOf: string): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p.tvl_usd);
  const gas = gasNote(chain);
  const hold = holdDaysFor(ageDays(p, asOf));
  const actions = actionsFor(p, capital, chain);
  return [
    stepText(
      'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
      'no capital, ' + gas + ' for the first transaction',
      '5 minutes',
    ),
    stepText(actions.main, `$${capital} of capital and ${gas}`, '15 minutes to set up'),
    stepText(actions.second, gas + ' plus the amount moved', '10 minutes'),
    stepText(
      'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.',
      gas + ' a week',
      '10 minutes a week',
    ),
    stepText(
      `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      `the $${capital} stays in the position`,
      `${hold} days`,
    ),
    stepText(
      "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
      'no fee to check, and never pay to claim',
      '10 minutes',
    ),
    stepText(
      'Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.',
      'nothing but the log',
      '5 minutes',
    ),
  ];
}

// ---------------------------------------------------------------------------
// Board construction.
// ---------------------------------------------------------------------------

export interface BuiltBoard {
  rows: BoardRow[];
  dashboardRows: DashboardRow[];
  live: LiveRow[];
  multiples: Record<string, CategoryMultiple>;
  globalMultiple: number;
  globalSamples: number;
  watchlistSize: number;
  earlySize: number;
  boardSize: number;
  liveSize: number;
  excludedCount: number;
  noTokenCount: number;
  withTokenCount: number;
}

export function buildBoard(snapshot: Snapshot): BuiltBoard {
  const { byCategory, global, samples } = computeMultiples(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const ranked = snapshot.protocols
    .filter(isRankable)
    .map((p) => ({ p, model: impliedOf(p, byCategory, global, snapshot.as_of) }))
    .sort((a, b) => {
      if (b.model.implied_value_usd !== a.model.implied_value_usd) return b.model.implied_value_usd - a.model.implied_value_usd;
      if (b.p.tvl_usd !== a.p.tvl_usd) return b.p.tvl_usd - a.p.tvl_usd;
      return a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0;
    });

  const rows: BoardRow[] = [];
  const dashboardRows: DashboardRow[] = [];
  ranked.forEach(({ p, model }, index) => {
    const steps = farmSteps(p, snapshot.as_of);
    rows.push({
      slug: p.slug,
      name: p.name,
      rank: index + 1,
      implied_value_usd: model.implied_value_usd,
      farm_steps: steps,
    });
    dashboardRows.push({
      slug: p.slug,
      name: p.name,
      rank: index + 1,
      implied_value_usd: model.implied_value_usd,
      farm_steps: steps,
      category: p.category || 'Other',
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: model.age_days,
      watchlist: watchlist.has(p.slug),
      multiple: model.multiple,
      multiple_source: model.multiple_source,
      multiple_samples: model.multiple_samples,
      base_usd: model.base_usd,
      growth_mult: model.growth_mult,
      maturity_mult: model.maturity_mult,
    });
  });

  const live = snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number))
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category || 'Other',
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      ratio: roundTo((p.mcap_usd as number) / p.tvl_usd, 4),
      change_7d: p.change_7d,
    }));

  const noToken = snapshot.protocols.filter(isPreToken).length;
  const excluded = snapshot.protocols.filter((p) => isPreToken(p) && isExcludedProduct(p)).length;

  return {
    rows,
    dashboardRows,
    live,
    multiples: byCategory,
    globalMultiple: roundTo(global, 4),
    globalSamples: samples,
    watchlistSize: snapshot.watchlist.length,
    earlySize: rows.length - snapshot.watchlist.length,
    boardSize: rows.length,
    liveSize: live.length,
    excludedCount: excluded,
    noTokenCount: noToken,
    withTokenCount: snapshot.protocols.length - noToken,
  };
}

// ---------------------------------------------------------------------------
// Snapshot parsing and the gate's own self-check, so main.ts fails loudly
// instead of handing in a board the gate refuses.
// ---------------------------------------------------------------------------

export class SnapshotError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSnapshot(text: string): Snapshot {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not valid JSON');
  }
  if (!isRecord(parsed)) throw new SnapshotError('snapshot is not an object');
  if (typeof parsed.as_of !== 'string' || parsed.as_of.length === 0) {
    throw new SnapshotError('snapshot.as_of is missing');
  }
  if (typeof parsed.source !== 'string') throw new SnapshotError('snapshot.source is missing');
  if (typeof parsed.floor_usd !== 'number' || !isFinite(parsed.floor_usd)) {
    throw new SnapshotError('snapshot.floor_usd is missing');
  }
  if (!Array.isArray(parsed.protocols) || parsed.protocols.length === 0) {
    throw new SnapshotError('snapshot.protocols is empty');
  }
  if (!Array.isArray(parsed.watchlist)) throw new SnapshotError('snapshot.watchlist is missing');
  for (const p of parsed.protocols as unknown[]) {
    if (!isRecord(p)) throw new SnapshotError('a protocol entry is not an object');
    if (typeof p.slug !== 'string' || typeof p.name !== 'string') {
      throw new SnapshotError('a protocol entry has no slug or name');
    }
    if (typeof p.tvl_usd !== 'number' || !isFinite(p.tvl_usd)) {
      throw new SnapshotError(`protocol ${p.slug} has no numeric tvl_usd`);
    }
    if (!Array.isArray(p.chains)) throw new SnapshotError(`protocol ${p.slug} has no chains array`);
  }
  return parsed as unknown as Snapshot;
}

// The gate's board checks, run locally before anything is written:
// 100-4,000 rows, every row's slug in the snapshot, name non-empty, rank
// exactly 1..N once each, implied_value_usd a positive integer <= 1e14,
// farm_steps 3-12 strings of 20-600 chars trimmed, implied values
// non-increasing with rank and not all equal, every watchlist slug covered.
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board has ${board.length} rows: hand in at least 100`;
  if (board.length > 4000) return `board has ${board.length} rows: hand in at most 4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seenRanks = new Set<number>();
  let previous: number | null = null;
  let allEqual = board.length > 0;
  for (const row of board) {
    if (!slugs.has(row.slug)) return `board row ${row.slug} is not in the snapshot`;
    if (typeof row.name !== 'string' || row.name.trim().length === 0) {
      return `board row ${row.slug} has no name`;
    }
    if (!Number.isInteger(row.rank) || row.rank < 1 || row.rank > board.length || seenRanks.has(row.rank)) {
      return `board row ${row.slug} has a bad or duplicate rank ${row.rank}`;
    }
    seenRanks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > 1e14) {
      return `board row ${row.slug} has an implied value outside 1..1e14`;
    }
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `board row ${row.slug} has ${Array.isArray(row.farm_steps) ? row.farm_steps.length : 0} farm steps: hand in 3-12`;
    }
    for (const step of row.farm_steps) {
      if (typeof step !== 'string') return `board row ${row.slug} has a non-string farm step`;
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        return `board row ${row.slug} has a farm step of ${trimmed.length} chars: keep 20-600`;
      }
      if (trimmed !== step) return `board row ${row.slug} has a farm step with leading or trailing space`;
    }
    if (previous !== null) {
      if (row.implied_value_usd > previous) return `board is not sorted by value at rank ${row.rank}`;
      if (row.implied_value_usd !== previous) allEqual = false;
    }
    previous = row.implied_value_usd;
  }
  if (allEqual) return 'board values are all equal: the ranking says nothing';
  const covered = new Set(board.map((r) => r.slug));
  for (const slug of snapshot.watchlist) {
    if (!covered.has(slug)) return `board misses watchlist protocol ${slug}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// data.js: the dashboard's whole dataset, written beside dashboard/.
// ---------------------------------------------------------------------------

export function dataScript(snapshot: Snapshot, board: BuiltBoard): string {
  const data = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: {
      growth_cap: MODEL.growth_cap,
      growth_floor: MODEL.growth_floor,
      growth_weight: MODEL.growth_weight,
      maturity_floor: MODEL.maturity_floor,
      maturity_range: MODEL.maturity_range,
      maturity_days: MODEL.maturity_days,
      unknown_age_days: MODEL.unknown_age_days,
      multiple_floor: MODEL.multiple_floor,
      multiple_cap: MODEL.multiple_cap,
      min_category_samples: MODEL.min_category_samples,
      global_multiple: board.globalMultiple,
      global_samples: board.globalSamples,
    },
    multiples: board.multiples,
    watchlist_size: board.watchlistSize,
    early_size: board.earlySize,
    board_size: board.boardSize,
    live_size: board.liveSize,
    protocols: snapshot.protocols.length,
    no_token: board.noTokenCount,
    with_token: board.withTokenCount,
    excluded_products: board.excludedCount,
    rows: board.dashboardRows,
    live: board.live,
  };
  return `window.RADAR = ${JSON.stringify(data, null, 2)};\n`;
}
