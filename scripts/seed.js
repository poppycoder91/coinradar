'use strict';
/**
 * seed.js — one careful pass over the CMC Keyless Public API.
 *
 * Tries each endpoint ONCE (listings first — it is the most valuable seed),
 * and on success (HTTP 200 + error_code 0) writes the raw envelope into
 * data/cache/<key>.json in the exact format server.js reads:
 *   { fetched_at, ttl_ms, envelope }
 * so the dashboard can demo from that seed while the anonymous pool is
 * throttled. Every attempt is appended to data/api-evidence.jsonl.
 *
 * Run it spaced out (10–15 min apart) — the keyless pool is shared per
 * egress IP and drains after a handful of calls, then returns 429/1022.
 * Never fabricates data: on failure it writes nothing.
 *
 *   node scripts/seed.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CACHE_DIR = path.join(ROOT, 'data', 'cache');
const EVIDENCE_PATH = path.join(ROOT, 'data', 'api-evidence.jsonl');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const BASE = process.env.CMC_API_KEY
  ? 'https://pro-api.coinmarketcap.com'
  : 'https://pro-api.coinmarketcap.com/public-api';
fs.mkdirSync(CACHE_DIR, { recursive: true });

const ENDPOINTS = [
  // key, ttl_ms, path — listings first: it powers movers + graveyard.
  ['listings-latest', 120 * 1000, '/v3/cryptocurrency/listings/latest?start=1&limit=1000&convert=USD'],
  ['global-metrics', 300 * 1000, '/v1/global-metrics/quotes/latest?convert=USD'],
  ['fear-greed', 300 * 1000, '/v3/fear-and-greed/latest'],
  ['altcoin-season', 300 * 1000, '/v1/altcoin-season-index/latest'],
  ['cmc100', 300 * 1000, '/v3/index/cmc100-latest'],
  ['dex-pairs', 180 * 1000, '/v4/dex/spot-pairs/latest?network_slug=solana&dex_slug=raydium'],
  ['dex-liquidity', 180 * 1000, '/v1/dex/liquidity-change/list'],
];

function log(entry) {
  fs.appendFileSync(EVIDENCE_PATH, JSON.stringify(entry) + '\n');
}

(async () => {
  const results = [];
  for (const [key, ttlMs, p] of ENDPOINTS) {
    const headers = { Accept: 'application/json', 'User-Agent': UA };
    if (process.env.CMC_API_KEY) headers['X-CMC_PRO_API_KEY'] = process.env.CMC_API_KEY;
    try {
      const res = await fetch(BASE + p, { headers, signal: AbortSignal.timeout(25000) });
      const envelope = await res.json();
      const st = envelope.status || {};
      log({ ts: new Date().toISOString(), endpoint: p, status: res.status, error_code: st.error_code ?? null, credit_count: st.credit_count ?? null, source: 'seed.js' });
      if (res.ok && Number(st.error_code) === 0) {
        const entry = { fetched_at: new Date().toISOString(), ttl_ms: ttlMs, envelope };
        fs.writeFileSync(path.join(CACHE_DIR, key + '.json'), JSON.stringify(entry));
        const n = Array.isArray(envelope.data) ? envelope.data.length : (envelope.data ? 1 : 0);
        results.push(`${key}: 200 OK, saved (${n} rows)`);
        console.log(`OK   ${key} (${n} rows)`);
      } else {
        results.push(`${key}: HTTP ${res.status} error_code ${st.error_code}`);
        console.log(`FAIL ${key}: HTTP ${res.status} error_code ${st.error_code} — ${st.error_message || ''}`);
      }
    } catch (e) {
      log({ ts: new Date().toISOString(), endpoint: p, status: 'network_error', error_code: String(e.message), credit_count: null, source: 'seed.js' });
      results.push(`${key}: network error ${e.message}`);
      console.log(`FAIL ${key}: network error ${e.message}`);
    }
    // Small pause between calls so we don't burn the pool in one burst.
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log('\n' + results.join('\n'));
})();
