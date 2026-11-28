'use strict';
/**
 * CoinRadar — Crypto Anomaly & Risk Radar
 * DoraHacks "Build with CMC: API Hackathon (Round 2)" — Track: Data and Visualisation
 *
 * Zero-dependency Node.js server (stdlib http/fs/path + global fetch only).
 * ALL market data comes from the CoinMarketCap Keyless Public API
 * (https://pro-api.coinmarketcap.com/public-api). If CMC_API_KEY is set in the
 * environment, the keyed base (https://pro-api.coinmarketcap.com) with the
 * X-CMC_PRO_API_KEY header is used instead — same response shape.
 *
 * Honesty rules (by design, not by accident):
 *  - Every CMC response is cached to data/cache/<key>.json with a TTL.
 *  - A panel served from cache inside its TTL is labelled CACHED, never LIVE.
 *  - On 429/5xx the last-good cache is served and labelled STALE with its
 *    exact fetched_at timestamp. If there is no data at all, the panel says
 *    "no data yet" — numbers are never invented.
 *  - Every CMC call is appended to data/api-evidence.jsonl (one JSON line
 *    per attempt: ts, endpoint, status, error_code, credit_count).
 *  - 429/5xx retries use exponential backoff: 1s, 2s, 4s (max 3 retries).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '3000', 10);
const CMC_API_KEY = (process.env.CMC_API_KEY || '').trim();
const KEYLESS_BASE = 'https://pro-api.coinmarketcap.com/public-api';
const KEYED_BASE = 'https://pro-api.coinmarketcap.com';
const BASE = CMC_API_KEY ? KEYED_BASE : KEYLESS_BASE;
const MODE = CMC_API_KEY ? 'keyed' : 'keyless';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const EVIDENCE_PATH = path.join(DATA_DIR, 'api-evidence.jsonl');
const PUBLIC_DIR = path.join(ROOT, 'public');
fs.mkdirSync(CACHE_DIR, { recursive: true });

// TTLs (ms): listings 120s, regime 300s, DEX 180s.
const TTL = { listings: 120 * 1000, regime: 300 * 1000, dex: 180 * 1000 };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const pick = (obj, names) => {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const n of names) {
    if (obj[n] !== undefined && obj[n] !== null) return obj[n];
  }
  return undefined;
};
// DEX v4 quotes arrive as a LIST; the USD entry has convert_id "2781".
function usdQuote(entry) {
  if (!entry) return null;
  if (Array.isArray(entry)) return entry.find((q) => String(q.convert_id) === '2781') || entry[0] || null;
  if (typeof entry === 'object') return entry.USD || entry.usd || entry;
  return null;
}
function fmtUsd(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
  if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  if (n >= 1) return '$' + n.toFixed(2);
  return '$' + n.toPrecision(3);
}

// ---------------------------------------------------------------------------
// Evidence log — one JSON line per CMC attempt. Visible proof of real calls.
// ---------------------------------------------------------------------------
function appendEvidence(entry) {
  try {
    fs.appendFileSync(EVIDENCE_PATH, JSON.stringify(entry) + '\n');
  } catch (e) {
    console.error('[evidence] write failed:', e.message);
  }
}

// ---------------------------------------------------------------------------
// Cache: data/cache/<key>.json  ->  { fetched_at, ttl_ms, envelope }
// In-memory copy so a burst of panel requests costs one disk read.
// ---------------------------------------------------------------------------
const memCache = new Map(); // key -> { fetched_at, ttl_ms, envelope }
function cachePath(key) {
  return path.join(CACHE_DIR, key.replace(/[^a-z0-9_-]/gi, '_') + '.json');
}
function readCache(key) {
  const readDisk = () => {
    try {
      const raw = JSON.parse(fs.readFileSync(cachePath(key), 'utf8'));
      if (raw && raw.envelope && raw.fetched_at) {
        memCache.set(key, raw);
        return raw;
      }
    } catch (_) { /* no cache yet */ }
    return null;
  };
  if (memCache.has(key)) {
    const mem = memCache.get(key);
    if (Date.now() - Date.parse(mem.fetched_at) <= (mem.ttl_ms || 0)) return mem;
    // Expired in memory — the disk file may hold a fresher seed written by
    // scripts/seed.js, so re-read it before falling back to the stale entry.
    return readDisk() || mem;
  }
  return readDisk();
}
function writeCache(key, ttlMs, envelope) {
  const entry = { fetched_at: nowIso(), ttl_ms: ttlMs, envelope };
  memCache.set(key, entry);
  try {
    fs.writeFileSync(cachePath(key), JSON.stringify(entry));
  } catch (e) {
    console.error('[cache] write failed for', key, e.message);
  }
  return entry;
}
function cacheAgeMs(entry) {
  return Date.now() - Date.parse(entry.fetched_at);
}

// ---------------------------------------------------------------------------
// CMC fetch with exponential backoff on 429/5xx (1s, 2s, 4s; max 3 retries).
// Returns { ok, httpStatus, envelope } — never throws.
// ---------------------------------------------------------------------------
async function cmcFetch(cmcPath) {
  const url = BASE + cmcPath;
  const headers = { Accept: 'application/json', 'User-Agent': UA };
  if (CMC_API_KEY) headers['X-CMC_PRO_API_KEY'] = CMC_API_KEY;
  const delays = [0, 1000, 2000, 4000]; // attempt 0 + 3 retries
  let last = { ok: false, httpStatus: 0, envelope: null, error_code: null };
  for (let i = 0; i < delays.length; i++) {
    if (delays[i]) await sleep(delays[i]);
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      const text = await res.text();
      let envelope = null;
      try { envelope = JSON.parse(text); } catch (_) { envelope = null; }
      const statusObj = (envelope && envelope.status) || {};
      const errorCode = statusObj.error_code !== undefined ? statusObj.error_code : null;
      const creditCount = statusObj.credit_count !== undefined ? statusObj.credit_count : null;
      appendEvidence({
        ts: nowIso(), endpoint: cmcPath, status: res.status,
        error_code: errorCode, credit_count: creditCount,
      });
      if (res.ok && envelope && Number(errorCode) === 0) {
        return { ok: true, httpStatus: res.status, envelope, error_code: errorCode };
      }
      last = { ok: false, httpStatus: res.status, envelope, error_code: errorCode };
      // Only retry on rate-limit / server errors.
      if (!(res.status === 429 || res.status >= 500)) break;
      console.warn(`[cmc] ${cmcPath} -> HTTP ${res.status} error_code ${errorCode} (attempt ${i + 1}/${delays.length})`);
    } catch (e) {
      appendEvidence({ ts: nowIso(), endpoint: cmcPath, status: 'network_error', error_code: String(e && e.name || e), credit_count: null });
      last = { ok: false, httpStatus: 0, envelope: null, error_code: String(e && e.message || e) };
      console.warn(`[cmc] ${cmcPath} network error (attempt ${i + 1}/${delays.length}):`, e.message);
    }
  }
  return last;
}

// ---------------------------------------------------------------------------
// getData: cache-first with honest state labelling.
//   live   — fetched from CMC in this request
//   cached — served from cache inside its TTL (labelled CACHED, never LIVE)
//   stale  — TTL expired, refresh failed, last-good cache served
//   missing— no cache at all and the fetch failed
// In-flight requests for the same key are deduplicated.
// ---------------------------------------------------------------------------
const inflight = new Map();
async function getData(cacheKey, ttlMs, cmcPath) {
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);
  const job = (async () => {
    const cached = readCache(cacheKey);
    if (cached && cacheAgeMs(cached) <= (cached.ttl_ms || ttlMs)) {
      return { state: 'cached', fetched_at: cached.fetched_at, envelope: cached.envelope, age_ms: cacheAgeMs(cached) };
    }
    const res = await cmcFetch(cmcPath);
    if (res.ok) {
      const entry = writeCache(cacheKey, ttlMs, res.envelope);
      return { state: 'live', fetched_at: entry.fetched_at, envelope: res.envelope, age_ms: 0 };
    }
    if (cached) {
      return { state: 'stale', fetched_at: cached.fetched_at, envelope: cached.envelope, age_ms: cacheAgeMs(cached), last_error: res.error_code, last_http: res.httpStatus };
    }
    return { state: 'missing', fetched_at: null, envelope: null, age_ms: null, last_error: res.error_code, last_http: res.httpStatus };
  })();
  inflight.set(cacheKey, job);
  try { return await job; } finally { inflight.delete(cacheKey); }
}

// ---------------------------------------------------------------------------
// CMC endpoint catalogue (keyless public API; same paths work keyed)
// ---------------------------------------------------------------------------
const EP = {
  listings: '/v3/cryptocurrency/listings/latest?start=1&limit=1000&convert=USD',
  globalMetrics: '/v1/global-metrics/quotes/latest?convert=USD',
  fearGreed: '/v3/fear-and-greed/latest',
  altcoinSeason: '/v1/altcoin-season-index/latest',
  cmc100: '/v3/index/cmc100-latest',
  dexPairsSolana: '/v4/dex/spot-pairs/latest?network_slug=solana&dex_slug=raydium',
  dexPairsBase: '/v4/dex/spot-pairs/latest?network_slug=base&dex_slug=baseswap',
  dexLiquidity: '/v1/dex/liquidity-change/list',
};
const securityPath = (platformName, address) =>
  `/v1/dex/security/detail?platformName=${encodeURIComponent(platformName)}&address=${encodeURIComponent(address)}`;

// ---------------------------------------------------------------------------
// Panel 1 — Market Regime
// ---------------------------------------------------------------------------
async function handleRegime() {
  const [g, f, a, c] = await Promise.all([
    getData('global-metrics', TTL.regime, EP.globalMetrics),
    getData('fear-greed', TTL.regime, EP.fearGreed),
    getData('altcoin-season', TTL.regime, EP.altcoinSeason),
    getData('cmc100', TTL.regime, EP.cmc100),
  ]);
  const sources = {
    global_metrics: { state: g.state, fetched_at: g.fetched_at },
    fear_greed: { state: f.state, fetched_at: f.fetched_at },
    altcoin_season: { state: a.state, fetched_at: a.fetched_at },
    cmc100: { state: c.state, fetched_at: c.fetched_at },
  };
  const gData = g.envelope && g.envelope.data;
  // NOTE: btc/eth dominance live at data top level, NOT inside quote.USD.
  const q = gData && gData.quote && gData.quote.USD;
  const fgRaw = f.envelope && f.envelope.data;
  const fg = Array.isArray(fgRaw) ? fgRaw[0] : fgRaw;
  const alt = a.envelope && a.envelope.data;
  const idx = c.envelope && c.envelope.data;
  return {
    generated_at: nowIso(),
    mode: MODE,
    sources,
    data: {
      btc_dominance: gData ? num(gData.btc_dominance) : null,
      eth_dominance: gData ? num(gData.eth_dominance) : null,
      total_market_cap: q ? num(q.total_market_cap) : null,
      total_market_cap_fmt: q ? fmtUsd(q.total_market_cap) : null,
      total_volume_24h: q ? num(q.total_volume_24h) : null,
      total_volume_24h_fmt: q ? fmtUsd(q.total_volume_24h) : null,
      altcoin_market_cap: q ? num(q.altcoin_market_cap) : null,
      fear_greed: fg ? {
        value: num(fg.value),
        classification: fg.value_classification || null,
        update_time: fg.update_time || null,
      } : null,
      altcoin_season_index: alt ? {
        value: num(alt.altcoin_index),
        snapshot_time: alt.snapshot_time || null,
        yearly_high: num(alt.yearly_high),
        yearly_low: num(alt.yearly_low),
      } : null,
      cmc100: idx ? {
        value: num(idx.value),
        change_24h: num(idx.value_24h_percentage_change),
        last_update: idx.last_update || null,
      } : null,
    },
  };
}

// ---------------------------------------------------------------------------
// Shared listings parsing (movers + graveyard share ONE cached fetch)
// ---------------------------------------------------------------------------
function parseListings(envelope) {
  if (!envelope || !Array.isArray(envelope.data)) return [];
  return envelope.data.map((c) => {
    // NOTE: in the v3 API, quote is a LIST (USD entry: id/convert_id 2781),
    // not a { USD: {...} } dict — use usdQuote() to pick the USD entry.
    const q = usdQuote(c.quote) || {};
    const mcap = num(q.market_cap);
    const vol = num(q.volume_24h);
    return {
      id: c.id, rank: c.cmc_rank, name: c.name, symbol: c.symbol,
      price: num(q.price), market_cap: mcap, volume_24h: vol,
      percent_change_1h: num(q.percent_change_1h),
      percent_change_24h: num(q.percent_change_24h),
      percent_change_7d: num(q.percent_change_7d),
      percent_change_90d: num(q.percent_change_90d),
      // Volume spike: 24h trading volume divided by market cap.
      // 0.50 means one day's volume equalled half the coin's market cap.
      volume_spike: (mcap && mcap > 0 && vol !== null) ? vol / mcap : null,
    };
  }).filter((c) => c.market_cap !== null && c.market_cap > 0);
}

// ---------------------------------------------------------------------------
// Panel 2 — Unusual Movers radar (top 300 by market cap)
// ---------------------------------------------------------------------------
async function handleMovers() {
  const res = await getData('listings-latest', TTL.listings, EP.listings);
  const all = parseListings(res.envelope);
  const universe = [...all].sort((x, y) => y.market_cap - x.market_cap).slice(0, 300);
  const withPct = universe.filter((c) => c.percent_change_24h !== null);
  const gainers = [...withPct].sort((x, y) => y.percent_change_24h - x.percent_change_24h).slice(0, 10);
  const losers = [...withPct].sort((x, y) => x.percent_change_24h - y.percent_change_24h).slice(0, 10);
  const topSpike = [...universe].filter((c) => c.volume_spike !== null)
    .sort((x, y) => y.volume_spike - x.volume_spike).slice(0, 10);
  return {
    generated_at: nowIso(), mode: MODE,
    state: res.state, fetched_at: res.fetched_at,
    universe: universe.length, scanned: all.length,
    definition: 'volume_spike = volume_24h / market_cap. A score of 1.00 means 24h trading volume equalled the entire market cap; a high score on a big 24h move means the move was backed by unusually heavy trading relative to the coin\'s size.',
    gainers, losers, top_spike: topSpike,
  };
}

// ---------------------------------------------------------------------------
// Panel 3 — The Graveyard (dead-coin detector)
// Rule: percent_change_90d <= -90% AND volume_24h / market_cap < 0.01.
// Labelled as "down 90%+ in 90 days with near-zero trading" — never stated
// as fact that a coin is dead.
// ---------------------------------------------------------------------------
async function handleGraveyard() {
  const res = await getData('listings-latest', TTL.listings, EP.listings);
  const all = parseListings(res.envelope);
  const dead = all.filter((c) =>
    c.percent_change_90d !== null && c.percent_change_90d <= -90 &&
    c.volume_spike !== null && c.volume_spike < 0.01
  ).sort((x, y) => x.percent_change_90d - y.percent_change_90d);
  return {
    generated_at: nowIso(), mode: MODE,
    state: res.state, fetched_at: res.fetched_at,
    scanned: all.length,
    count: dead.length,
    criteria: 'percent_change_90d <= -90% AND volume_24h / market_cap < 0.01, among the top 1000 coins by market cap.',
    disclaimer: 'These coins are down 90%+ over 90 days with near-zero trading volume relative to their market cap. That is a warning pattern, not proof a coin is dead — a coin can be delisted, migrated, or simply illiquid. Do your own research.',
    coins: dead,
  };
}

// ---------------------------------------------------------------------------
// Panel 4 — DEX Risk radar
// Risk score 0–100 (higher = riskier). Formula (documented, capped at 100):
//   honeypot flag ................. +40
//   mintable ........................ +15
//   high holder concentration ...... +15  (top-10 holders > 50%, or one holder > 20%, when reported)
//   liquidity < $10,000 ............ +15  ($10k–$50k: +8)
//   liquidity-removal event ........ +15
//   each extra flag (transfer pausable, blacklisted, buy/sell tax > 10%) ... +5
// Security flags come from CMC's third-party scan (Go+); CMC does not verify
// them. When the security endpoint is unavailable the score is computed from
// pair data only and marked "partial".
// ---------------------------------------------------------------------------
const RISK_FORMULA = 'score = min(100, 40*honeypot + 15*mintable + 15*high_holder_concentration + 15*(liquidity<$10k) [8 if <$50k] + 15*liquidity_removal + 10*(vendor security level highRisk) + 5 per extra flag (transfer pausable, blacklisted, unusual buy/sell tax, any other vendor hit item)). Higher = riskier.';

function riskLevel(score) {
  if (score >= 85) return 'CRITICAL';
  if (score >= 60) return 'HIGH';
  if (score >= 30) return 'MEDIUM';
  return 'LOW';
}

function parsePair(p) {
  const q = usdQuote(p.quote);
  const baseAddr = pick(p, ['base_asset_contract_address', 'base_contract_address']) ||
    (p.base_token && p.base_token.address) || (p.base_asset && p.base_asset.contract_address) || null;
  const quoteAddr = pick(p, ['quote_asset_contract_address', 'quote_contract_address']) ||
    (p.quote_token && p.quote_token.address) || null;
  const baseSym = pick(p, ['base_asset_symbol', 'base_symbol']) ||
    (p.base_token && p.base_token.symbol) || (p.base_asset && p.base_asset.symbol) || null;
  const quoteSym = pick(p, ['quote_asset_symbol', 'quote_symbol']) ||
    (p.quote_token && p.quote_token.symbol) || null;
  return {
    contract_address: pick(p, ['contract_address', 'pair_address', 'address']) || null,
    network_slug: p.network_slug || null,
    dex_slug: pick(p, ['dex_slug', 'dex']) || null,
    base_symbol: baseSym,
    quote_symbol: quoteSym,
    base_contract_address: baseAddr,
    quote_contract_address: quoteAddr,
    price_usd: q ? num(pick(q, ['price', 'price_usd'])) ?? num(p.price_usd) ?? num(p.price) : (num(p.price_usd) ?? num(p.price)),
    liquidity_usd: q ? num(pick(q, ['liquidity', 'liquidity_usd'])) ?? num(p.liquidity_usd) ?? num(p.liquidity) : (num(p.liquidity_usd) ?? num(p.liquidity)),
    volume_24h: q ? num(pick(q, ['volume_24h', 'volume'])) ?? num(p.volume_24h) : num(p.volume_24h),
    created_at: pick(p, ['pair_created_at', 'created_at', 'pub_at', 'timestamp']) || null,
    txns_24h: num(pick(p, ['no_of_transactions_24h', 'transactions_24h'])) || null,
  };
}

async function handleDexRisk() {
  // Newest spot pairs: Solana first (most new-pair flow), Base fallback.
  let pairsRes = await getData('dex-pairs', TTL.dex, EP.dexPairsSolana);
  let pairsSource = 'solana';
  if (pairsRes.state === 'missing') {
    const fb = await getData('dex-pairs-base', TTL.dex, EP.dexPairsBase);
    if (fb.state !== 'missing') { pairsRes = fb; pairsSource = 'base/baseswap'; }
  }
  const rawPairs = (pairsRes.envelope && Array.isArray(pairsRes.envelope.data))
    ? pairsRes.envelope.data : [];
  let pairs = rawPairs.map(parsePair);
  // Newest first (created_at desc); keep CMC order when no timestamp.
  pairs.sort((a, b) => {
    const ta = a.created_at ? Date.parse(a.created_at) : 0;
    const tb = b.created_at ? Date.parse(b.created_at) : 0;
    return tb - ta;
  });
  pairs = pairs.slice(0, 12);

  // Liquidity changes (best effort; endpoint may 500/429 under keyless).
  const liqRes = await getData('dex-liquidity', TTL.dex, EP.dexLiquidity);
  const liqRows = (liqRes.envelope && Array.isArray(liqRes.envelope.data))
    ? liqRes.envelope.data : [];
  const removedByAddress = new Set();
  let liquidityRemovals = 0;
  for (const row of liqRows) {
    const type = String(pick(row, ['change_type', 'type', 'event', 'action']) || '').toLowerCase();
    const amount = num(pick(row, ['liquidity_change', 'change', 'amount', 'liquidity']));
    const addr = pick(row, ['contract_address', 'pair_address', 'address', 'base_asset_contract_address']);
    const isRemoval = type.includes('remov') || type.includes('burn') || (amount !== null && amount < 0);
    if (isRemoval) {
      liquidityRemovals++;
      if (addr) removedByAddress.add(String(addr).toLowerCase());
    }
  }

  // Security detail for up to 3 newest pairs with a known base contract.
  // Sequential + cached, to spend as little of the anonymous pool as possible.
  const securityByAddress = {};
  let securityState = 'unavailable';
  let securityChecked = 0;
  for (const pair of pairs) {
    if (securityChecked >= 3) break;
    if (!pair.base_contract_address || !pair.network_slug) continue;
    securityChecked++;
    const key = `dex-security-${pair.network_slug}-${pair.base_contract_address.slice(0, 12)}`;
    const sec = await getData(key, TTL.dex, securityPath(pair.network_slug, pair.base_contract_address));
    // Real response shape (verified 2026-11-28): data is an ARRAY whose first
    // element carries securityLevel ('safe' | 'highRisk' | ...) and a
    // securityItems list: { code, riskCode, riskyLevel ('g'|'y'|'r'),
    // isHit, des }. Flags live in that list, NOT as top-level fields.
    const secData = sec.envelope && sec.envelope.data;
    const d = Array.isArray(secData) ? secData[0] : secData;
    if (d) {
      securityState = sec.state;
      const items = Array.isArray(d.securityItems) ? d.securityItems : [];
      const hits = items.filter((it) => it && it.isHit === true);
      const has = (...codes) => hits.some((it) =>
        codes.includes(it.riskCode) || codes.includes(it.code));
      const MAPPED = new Set(['honeypot', 'mintable', 'pausable_transfer', 'blacklist_function', 'unusual_buy_tax', 'unusual_sell_tax']);
      const extraHits = hits
        .filter((it) => !MAPPED.has(it.riskCode))
        .map((it) => it.code || it.riskCode)
        .filter(Boolean);
      securityByAddress[pair.base_contract_address.toLowerCase()] = {
        state: sec.state, fetched_at: sec.fetched_at,
        security_level: d.securityLevel || null,
        category_level: d.categoryLevel || null,
        honeypot: has('honeypot'),
        mintable: has('mintable'),
        transfer_pausable: has('pausable_transfer'),
        blacklisted: has('blacklist_function'),
        high_tax: has('unusual_buy_tax', 'unusual_sell_tax'),
        holder_concentration: num(pick(d, ['holder_concentration', 'top10_holders_share', 'holders_top10_share'])) ?? null,
        hit_items: hits.map((it) => it.code || it.riskCode).filter(Boolean),
        extra_hit_items: extraHits,
        raw_note: 'Security scan by third-party provider (Go+/W3W via CMC); CMC does not verify accuracy.',
      };
    }
  }

  const scored = pairs.map((pair) => {
    const sec = pair.base_contract_address
      ? securityByAddress[pair.base_contract_address.toLowerCase()] : null;
    const breakdown = [];
    const flags = [];
    let score = 0;
    const add = (label, pts) => { if (pts) { score += pts; breakdown.push({ component: label, points: pts }); } };
    if (sec) {
      if (sec.honeypot === true) { add('honeypot', 40); flags.push('honeypot'); }
      if (sec.mintable === true) { add('mintable', 15); flags.push('mintable'); }
      if (sec.transfer_pausable === true) { add('transfer pausable', 5); flags.push('transfer pausable'); }
      if (sec.blacklisted === true) { add('blacklisted', 5); flags.push('blacklisted'); }
      if (sec.high_tax === true) { add('unusual buy/sell tax', 5); flags.push('high tax'); }
      if (sec.holder_concentration !== null && sec.holder_concentration > 0.5) {
        add('high holder concentration', 15); flags.push('holder concentration > 50%');
      }
      if (sec.security_level === 'highRisk') { add('vendor security level: high risk', 10); flags.push('vendor: high risk'); }
      for (const extra of (sec.extra_hit_items || [])) {
        add('vendor flag: ' + extra, 5); flags.push(extra);
      }
    }
    if (pair.liquidity_usd !== null && pair.liquidity_usd !== undefined) {
      if (pair.liquidity_usd < 10000) { add('liquidity < $10k', 15); flags.push('very low liquidity'); }
      else if (pair.liquidity_usd < 50000) { add('liquidity < $50k', 8); flags.push('low liquidity'); }
    }
    const addrKey = (pair.contract_address || pair.base_contract_address || '').toLowerCase();
    if (addrKey && removedByAddress.has(addrKey)) {
      add('liquidity removal event', 15); flags.push('liquidity removed');
    }
    score = Math.min(100, score);
    return {
      ...pair,
      risk_score: score,
      risk_level: riskLevel(score),
      flags,
      score_breakdown: breakdown,
      security: sec || { state: 'unavailable', note: 'Security detail not returned (endpoint throttled or no scan for this token). Score uses pair data only — partial.' },
    };
  });
  scored.sort((a, b) => b.risk_score - a.risk_score);

  return {
    generated_at: nowIso(), mode: MODE,
    state: pairsRes.state, fetched_at: pairsRes.fetched_at,
    pairs_source: pairsSource,
    risk_formula: RISK_FORMULA,
    security: { state: securityState, checked_tokens: securityChecked },
    liquidity_changes: {
      state: liqRes.state, fetched_at: liqRes.fetched_at,
      rows_seen: liqRows.length, removals_seen: liquidityRemovals,
    },
    pairs: scored,
    note: 'Risk scores are screening signals from public CMC data, not investment advice and not a guarantee a token is safe or a scam. Security scans come from a third party (Go+) and CMC does not verify them.',
  };
}

// ---------------------------------------------------------------------------
// /api/status — per-endpoint cache health + evidence-log tail
// ---------------------------------------------------------------------------
function cacheHealth(key, ttlMs) {
  const c = readCache(key);
  if (!c) return { state: 'missing', fetched_at: null, age_s: null };
  const ageMs = cacheAgeMs(c);
  const state = ageMs <= (c.ttl_ms || ttlMs) ? 'cached' : 'stale';
  return { state, fetched_at: c.fetched_at, age_s: Math.round(ageMs / 1000) };
}
function handleStatus() {
  let evidenceLines = [];
  try {
    const raw = fs.readFileSync(EVIDENCE_PATH, 'utf8').trim();
    evidenceLines = raw ? raw.split('\n').slice(-10).map((l) => { try { return JSON.parse(l); } catch (_) { return null; } }).filter(Boolean) : [];
  } catch (_) { /* no evidence yet */ }
  return {
    generated_at: nowIso(), mode: MODE, base: MODE === 'keyless' ? 'keyless public API (no key)' : 'keyed API',
    endpoints: {
      listings_latest: cacheHealth('listings-latest', TTL.listings),
      global_metrics: cacheHealth('global-metrics', TTL.regime),
      fear_greed: cacheHealth('fear-greed', TTL.regime),
      altcoin_season: cacheHealth('altcoin-season', TTL.regime),
      cmc100: cacheHealth('cmc100', TTL.regime),
      dex_pairs: cacheHealth('dex-pairs', TTL.dex),
      dex_liquidity: cacheHealth('dex-liquidity', TTL.dex),
    },
    evidence_count: evidenceLines.length ? undefined : 0,
    evidence_tail: evidenceLines,
    note: 'States: live = fetched from CMC in this request; cached = inside TTL; stale = TTL expired and refresh failed, last-good data served; missing = no data yet.',
  };
}

// ---------------------------------------------------------------------------
// HTTP server + static files (public/ only, no external URLs anywhere)
// ---------------------------------------------------------------------------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function sendFile(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;
  console.log(`[${nowIso()}] ${req.method} ${p}`);
  try {
    if (p === '/') return sendFile(res, path.join(PUBLIC_DIR, 'index.html'));
    if (p === '/style.css') return sendFile(res, path.join(PUBLIC_DIR, 'style.css'));
    if (p === '/app.js') return sendFile(res, path.join(PUBLIC_DIR, 'app.js'));
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); }
    if (p === '/api/regime') return sendJson(res, 200, await handleRegime());
    if (p === '/api/movers') return sendJson(res, 200, await handleMovers());
    if (p === '/api/graveyard') return sendJson(res, 200, await handleGraveyard());
    if (p === '/api/dex-risk') return sendJson(res, 200, await handleDexRisk());
    if (p === '/api/status') return sendJson(res, 200, handleStatus());
    if (p === '/api/health') return sendJson(res, 200, { ok: true, mode: MODE, time: nowIso() });
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
  } catch (e) {
    console.error('[server] error:', e);
    sendJson(res, 500, { error: 'internal error', detail: String(e && e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`CoinRadar listening on http://localhost:${PORT} (mode: ${MODE})`);
  console.log(`CMC base: ${BASE}`);
});
