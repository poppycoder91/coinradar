# CMC Keyless Public API — status log

Which endpoints returned 200 vs 429/500 from this sandbox (shared egress IP),
and when. The keyless pool is per-IP: a handful of calls succeed, then
everything returns 429 error_code 1022 until the pool resets. This is an
IP-pool limit, NOT a code bug — do not "fix" it by changing endpoints.

All times UTC, 2026-11-28. Full per-attempt record: `data/api-evidence.jsonl`.

## Successful captures (real snapshots saved in `data/cache/`)

| Endpoint | Cache file | Last 200 | Notes |
|---|---|---|---|
| `v3/cryptocurrency/listings/latest?start=1&limit=1000` | `listings-latest.json` (1,317,383 B, 1000 rows) | 16:17:07 | BTC $59,435.26, −0.92% 24h, −24.88% 90d, mcap $1.196T. Powers movers + graveyard. |
| `v1/global-metrics/quotes/latest` | `global-metrics.json` | 16:18:19 | Total mcap $2.04T, 24h vol $45.85B, BTC dom 58.56%, ETH dom 9.87%. |
| `v3/fear-and-greed/latest` | `fear-greed.json` | 16:18:16 | Value **9, Extreme fear**, update 16:08:10 UTC. (Was 200 earlier in the day, then 500 for a stretch.) |
| `v1/altcoin-season-index/latest` | `altcoin-season.json` | 16:17:01 | Index **58**, snapshot 16:08:03 UTC, yearly high 64 (2026-09-27), low 14 (2025-12-19). |
| `v3/index/cmc100-latest` | `cmc100.json` | 16:18:17 | Value **115.86**, −0.88% 24h, last update 16:15 UTC. BTC weight 68.07%. |
| `v4/dex/spot-pairs/latest?network_slug=base&dex_slug=baseswap` | `dex-pairs-base.json` (100 pairs) | 16:17 | Fallback after Solana pairs 429'd. Newest pairs incl. BTC 2.0/USDT.Z. |
| `v1/dex/security/detail` (×2 tokens) | `dex-security-Base-0x4200000000.json`, `dex-security-Base-0x5784f563a9.json` | 16:17 | WETH: `securityLevel: safe`. BTC 2.0: `securityLevel: highRisk` (malicious creator + high-risk hits). |

## Failures observed

| Endpoint | Failure | When |
|---|---|---|
| `v3/fear-and-greed/latest` | HTTP 500, `error_code: 500 INTERNAL_SERVER_ERROR` | 16:13–16:17 (intermittent; 200 again at 16:18) |
| `v1/global-metrics/quotes/latest` | HTTP 429, `error_code: 1022` "You've reached the limit for anonymous access" | 16:13, 16:16 (200 again at 16:18 after backoff) |
| `v1/altcoin-season-index/latest` | HTTP 429, `error_code: 1022` | 16:13 (200 again at 16:17) |
| `v3/index/cmc100-latest` | HTTP 429, `error_code: 1022` | 16:13 (200 again at 16:18) |
| `v3/cryptocurrency/listings/latest` (limit=1000) | HTTP 429, `error_code: 1022` | 16:13:54 (200 at 16:17:07) |
| `v4/dex/spot-pairs/latest?network_slug=solana` | HTTP 429, `error_code: 1022` | 16:13, 16:17 (fallback to Base worked) |
| `v1/dex/security/detail` | HTTP 429, `error_code: 1022` | 16:13 (200 for 2 tokens at 16:17) |
| `v1/dex/liquidity-change/list` | HTTP 500, then 429 | 16:13, 16:17 — **never returned 200 in any attempt so far** |

## Pattern

- ~16:12–16:13 UTC: first burst — global-metrics, altcoin-season, CMC100 and listings(limit=10) returned 200; the next burst of calls all 429'd (1022). The pool allows only a handful of calls per window.
- ~16:17–16:18 UTC: pool partially reset — listings(1000), global-metrics, fear-and-greed, CMC100, Base DEX pairs and 2 security details all returned 200 within ~2 minutes. Liquidity-change/list still 500/429.
- The server's exponential backoff (1s/2s/4s) does recover some calls once the pool resets; the dashboard serves last-good cache as STALE in between.

## Retry loop — pass 1 (16:19 UTC, `scripts/seed.js`)

Pool was open: **listings (fresh 1000 rows), global-metrics, altcoin-season, CMC100 all 200 and re-saved**. Fear & Greed 500 again (intermittent CMC-side error). Two new findings:

- `v4/dex/spot-pairs/latest?network_slug=solana` (no dex slug) returns **HTTP 400, error_code 400, "Please provide either a dex id or dex slug"** — the earlier 429s had hidden this real validation error. Fixed: server and seed now call Solana with `dex_slug=raydium`.
- `v1/dex/liquidity-change/list` still HTTP 500 — never returned 200 in any attempt so far.

Passes 2 and 3 run at ~16:31 and ~16:43 UTC. Results appended below when done.

## Retry loop — pass 2 (16:22:59 UTC)

Pool half-open: **listings (fresh 1000 rows) and fear-greed 200**; global-metrics, altcoin-season and CMC100 all HTTP 500. Big win: **`dex/spot-pairs/latest?network_slug=solana&dex_slug=raydium` returned 200 — 100 Solana/Raydium pairs saved** (`dex-pairs.json`, e.g. USDC/wSOL, liquidity $12.37M). The `dex_slug` fix worked. Liquidity-change/list still HTTP 500.

## Retry loop — pass 3 (16:35:24 UTC)

**Listings, global-metrics and fear-greed all 200 and re-saved** (listings 16:35:25, BTC $59,361.97; fear-greed still **9, Extreme fear**, update 16:23:10 UTC). Altcoin-season, CMC100 and DEX pairs then 429'd (1022) as the pool drained again. Liquidity-change/list still HTTP 500.

## Final state (16:36 UTC, 3 seed passes + server verification calls)

| Endpoint | Best result | Evidence |
|---|---|---|
| listings/latest (1000) | 200, fresh 16:35 UTC | `listings-latest.json` |
| global-metrics | 200, fresh 16:35 UTC | `global-metrics.json` |
| fear-and-greed | 200, fresh 16:35 UTC, value 9 Extreme fear | `fear-greed.json` |
| altcoin-season | 200 (16:19 + live again ~16:36, index 58) | `altcoin-season.json` |
| CMC100 | 200 (16:19 + live again ~16:36, 115.68, −1.57%) | `cmc100.json` |
| DEX spot pairs (Solana/Raydium) | 200, 100 pairs, 16:23 UTC | `dex-pairs.json` |
| DEX spot pairs (Base/BaseSwap) | 200, 100 pairs, 16:17 UTC (fallback) | `dex-pairs-base.json` |
| DEX security detail | 200 for 2 Base tokens (WETH safe, BTC 2.0 highRisk); Solana tokens checked live ~16:36 | `dex-security-Base-*.json` |
| DEX liquidity-change/list | **never returned 200 in any attempt (always 500, once 429)** | — (panel shows honest "no data" for that sub-source; pair-level risk scoring does not depend on it) |

Total evidence: 70 CMC attempts logged in `data/api-evidence.jsonl`. Cache files are only ever overwritten on a real 200 + `error_code: 0`; nothing is fabricated.
