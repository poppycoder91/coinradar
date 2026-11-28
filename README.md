# CoinRadar — Crypto Anomaly & Risk Radar

**DoraHacks "Build with CMC: API Hackathon (Round 2)" — Track: Data and Visualisation**

One live dashboard that answers a question no CMC page answers directly: *what is weird in crypto right now, and what looks dangerous?* Four panels, one data source — the **CoinMarketCap Keyless Public API** (no API key needed).

## The four panels

1. **Market Regime strip** — Fear & Greed index + classification, BTC/ETH dominance, total market cap, 24h volume, Altcoin Season Index, CMC100 index. The weather report for crypto.
2. **Unusual Movers radar** — top 24h gainers and losers from the top 300 coins by market cap, ranked alongside a transparent **volume spike** score (see formula below). A big move on a high spike was backed by unusually heavy trading for that coin's size; a big move on a tiny spike moved on thin volume.
3. **The Graveyard (dead-coin detector)** — the memorable twist: coins in the top 1000 that are **down 90%+ in 90 days with near-zero trading volume**. Labelled exactly that way — never claimed as fact that a coin is "dead". A coin can be delisted, migrated, or simply illiquid; the panel is a warning pattern, not a verdict.
4. **DEX Risk radar** — newest DEX spot pairs with token security detail and liquidity changes, each with a transparent 0–100 risk score (see formula below). Flags honeypots, mintable contracts, holder concentration, low liquidity and liquidity removals.

## How to run

```bash
node server.js            # listens on http://localhost:3000
PORT=4000 node server.js  # custom port (default 3000)
```

Requirements: **Node.js 18+** (built and tested on Node 24). **Zero npm dependencies** — Node stdlib `http`/`fs`/`path` plus the global `fetch` only. There is nothing to install.

Optional: set `CMC_API_KEY` to use a keyed CMC plan instead of the keyless public API (same response shape, higher limits). See `.env.example`. **Never commit a key** — `.env` and `data/cache/*.json` are gitignored.

```bash
CMC_API_KEY=your_key_here node server.js
```

## Endpoints used (CoinMarketCap Keyless Public API)

Base (keyless): `https://pro-api.coinmarketcap.com/public-api`
Base (keyed, when `CMC_API_KEY` is set): `https://pro-api.coinmarketcap.com`

| Purpose | Endpoint |
|---|---|
| Movers + Graveyard | `GET /v3/cryptocurrency/listings/latest?start=1&limit=1000&convert=USD` |
| Regime: dominance, totals | `GET /v1/global-metrics/quotes/latest?convert=USD` |
| Regime: Fear & Greed | `GET /v3/fear-and-greed/latest` |
| Regime: Altcoin Season | `GET /v1/altcoin-season-index/latest` |
| Regime: CMC100 | `GET /v3/index/cmc100-latest` |
| DEX: newest spot pairs | `GET /v4/dex/spot-pairs/latest?network_slug=solana&dex_slug=raydium` (fallback: `?network_slug=base&dex_slug=baseswap`) |
| DEX: token security | `GET /v1/dex/security/detail?platformName=<network_slug>&address=<token_contract>` |
| DEX: liquidity changes | `GET /v1/dex/liquidity-change/list` |

Notes from building against the real API (not the docs alone):

- In the **v3 API, `quote` is a LIST** (USD entry: `id`/`convert_id` 2781), not a `{ USD: {...} }` dict. The server picks the USD entry by `convert_id`.
- In **global-metrics, BTC/ETH dominance live at `data` top level**, not inside `quote.USD`.
- **DEX v4 quotes are also lists** (same `convert_id` 2781 rule).
- **Security detail returns `data` as an ARRAY** whose first element has `securityLevel` (`safe` / `highRisk` / …) and a `securityItems` list (`{ code, riskCode, riskyLevel: g|y|r, isHit }`). Flags are read from the hit items in that list.
- `spot-pairs/latest` needs a `dex_slug` as well as a `network_slug` — calling it with only `network_slug=solana` returns HTTP 400, "Please provide either a dex id or dex slug" (found 2026-11-28 16:19, once the pool stopped 429-ing long enough to see the real error). Solana is queried with `dex_slug=raydium`.

## Scoring formulas

### Volume spike (Movers)

```
volume_spike = volume_24h / market_cap
```

Dimensionless. `1.00` means one day's trading volume equalled the coin's entire market cap. Shown next to every gainer, loser and top-spike row, and defined on the page itself.

### Graveyard rule

```
percent_change_90d <= -90%  AND  volume_24h / market_cap < 0.01
```

Applied to the top 1000 coins by market cap. Real snapshot, 2026-11-28 16:17 UTC: **1 coin matched — REAL, −90.99% in 90 days, vol/mcap 0.0087×**.

### DEX risk score (0–100, higher = riskier)

```
score = min(100,
  40 × honeypot
+ 15 × mintable
+ 15 × high holder concentration   (top-10 holders > 50%, or one holder > 20%, when reported)
+ 15 × liquidity < $10,000          (8 if $10,000–$50,000)
+ 15 × liquidity-removal event
+ 10 × vendor security level "highRisk"
+  5 × each extra flag             (transfer pausable, blacklisted, unusual buy/sell tax,
                                     any other vendor hit item, e.g. malicious creator)
)
```

Levels: LOW < 30, MEDIUM 30–59, HIGH 60–84, CRITICAL ≥ 85. Security flags come from CMC's third-party scan (Go+/W3W); CMC does not verify them, and the dashboard says so. When the security endpoint is unavailable the score is computed from pair data only and marked **partial**. Scores are screening signals, not investment advice.

## LIVE vs CACHED vs STALE vs NO DATA — the honesty system

| Badge | Meaning |
|---|---|
| **LIVE** | Fetched from CoinMarketCap in this request. |
| **CACHED** | Served from cache inside its TTL (listings 120s, regime 300s, DEX 180s). Labelled as cached — **never shown as live**. |
| **STALE** | TTL expired and the refresh failed (usually the anonymous-access limit, error 1022). The last-good value is shown with its exact `fetched_at` timestamp. |
| **NO DATA** | Nothing has ever been fetched successfully for that panel. The panel says "no data yet" — numbers are never invented. |

Every panel shows its state badge and fetch time. Every CMC call the server makes is appended to `data/api-evidence.jsonl` — one JSON line per attempt: `{ ts, endpoint, status, error_code, credit_count }`. That log is the submission's visible evidence of real API use. `GET /api/status` exposes per-endpoint cache health plus the evidence tail.

Retries use exponential backoff on 429/5xx: 1s, 2s, 4s (max 3 retries). In-flight requests for the same key are deduplicated, and at most 3 security-detail calls are made per DEX refresh, to spend as little of the anonymous pool as possible.

## API feedback note (required by the hackathon)

The Keyless Public API made this project possible at all: no sign-up, no key to manage, the same response envelope as the keyed API, and genuinely useful endpoints available without a key — Fear & Greed, the CMC100 index and the Altcoin Season Index are exactly the kind of macro signals a small dashboard needs, and the DEX security detail (with its third-party scan items) is richer than expected. Where it got in the way is the anonymous-access pool: from a shared-IP sandbox the heavier endpoints (`listings/latest`, `global-metrics`, DEX pairs) return 429 with error code 1022, "You've reached the limit for anonymous access", after only a handful of calls — and `fear-and-greed` and `liquidity-change/list` intermittently return 500 with no further detail. The limit appears to be per egress IP rather than per project, so one noisy neighbour drains the pool for everyone behind that IP. The dashboard is built around that reality (cache + stale labelling + evidence log), but for hackathon builders the fix would be a higher anonymous quota, or a per-client allowance keyed to something lighter than a full API key — e.g. a free, no-approval app identifier — so a demo can survive a judging session.

## Project structure

```
server.js            — zero-dependency server: CMC client, cache, evidence log, 4 API routes
public/
  index.html         — the dashboard (4 panels, no external URLs, no CDN)
  style.css          — dark radar theme
  app.js             — vanilla JS; fetches /api/*, renders SVG gauge + bars, refreshes every 60s
scripts/
  seed.js            — one careful pass over the CMC API; saves successful responses
                       into data/cache/ as demo seeds (run spaced 10–15 min apart)
data/
  api-status.md      — which endpoints returned 200 vs 429/500, and when
  api-evidence.jsonl — every CMC attempt, one JSON line each (gitignored)
  cache/             — live cache files, incl. real seeds captured 2026-11-28 (gitignored)
```

API routes: `GET /api/regime`, `GET /api/movers`, `GET /api/graveyard`, `GET /api/dex-risk`, `GET /api/status`, `GET /api/health`.

## What works right now (verified 2026-11-28, from this sandbox)

Real snapshots captured and serving from cache, with live refreshes succeeding intermittently between throttle windows:

- **Regime live**: Fear & Greed **9 — Extreme fear** (2026-11-28 16:08 UTC), BTC dominance **58.56%**, ETH **9.87%**, total market cap **$2.04T**, 24h volume **$45.85B**, Altcoin Season Index **58**, CMC100 **115.86 (−0.88% 24h)**.
- **Movers live** (1000-coin snapshot 16:17 UTC): top gainer **O +74.69%** (spike 0.75×); top loser **WLFI −54.45%** (spike 1.40×); highest spike **W 2.57×**.
- **Graveyard live**: **1 coin — REAL (−90.99%, vol/mcap 0.0087×)**.
- **DEX risk live** (Solana/Raydium pairs, 100-pair snapshot 16:23 UTC; Base/BaseSwap as fallback): 12 pairs scored; **BTC 2.0/USDT.Z flagged high-risk** by the vendor scan (malicious creator + high-risk flag, score 20) and several new Solana pairs flagged for very low liquidity (< $10k).
- **Not yet captured**: `dex/liquidity-change/list` — HTTP 500 in every attempt across 3 spaced seed passes (16:19, 16:23, 16:35 UTC) plus all server verification calls; it has never returned 200 from this sandbox. The dashboard handles it as an honest "no data" sub-source (pair-level risk scoring does not depend on it) and keeps retrying via the normal cache/refresh path.

## Submission checklist

- [x] Entry built: CoinRadar, track Data and Visualisation, keyless CMC API only
- [x] README, formulas, LIVE/CACHED/STALE documentation, API feedback note
- [x] Evidence log (`data/api-evidence.jsonl`) + API status file (`data/api-status.md`)
- [ ] GitHub repo created (code only — `data/cache/` and `data/api-evidence.jsonl` are gitignored; `data/api-status.md` is committed)
- [ ] Deployed link (e.g. Vercel/Render/Railway free tier, or any host with Node) — **or** a screen recording of the live dashboard as fallback
- [ ] X post about the entry with **#BuildwithCMC**
- [ ] DoraHacks submission form completed (deadline **9 Dec 2026 23:59 UTC**)
- [ ] If deploying: set `CMC_API_KEY` on the host for stable live data (optional — keyless works, but the anonymous pool is shared per egress IP, so a keyed plan is far more reliable for judging)

## License

MIT — do what you want with it; not financial advice.
