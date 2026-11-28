# CoinRadar — DoraHacks Submission Pack (ready to paste)

**Hackathon:** Build with CMC: API Hackathon (Round 2) — https://dorahacks.io/hackathon/coinmarketcap-api-202611
**Deadline:** 9 Dec 2026 23:59 UTC (= 10 Dec 2026 07:00 WIB)
**Status when this pack was written (29 Nov 2026 ~00:15 WIB):** everything below is prepared. What still needs Wahyu in the morning is listed at the bottom — nothing else.

---

## 1. Project title

**CoinRadar — Live Crypto Anomaly & Risk Radar**

## 2. Description (copy-paste for the BUIDL form)

CoinRadar is a live dashboard that answers a question no CoinMarketCap page answers directly: what is weird in crypto right now, and what looks dangerous? Four panels, one data source — the CoinMarketCap API. The Market Regime strip shows the Fear & Greed index, BTC/ETH dominance, total market cap, 24h volume, Altcoin Season Index and the CMC100 index. The Unusual Movers radar ranks the top 24h gainers and losers from the top 300 coins by a transparent volume-spike score (volume_24h / market_cap, defined on the page). The Graveyard is a dead-coin detector: coins down 90%+ in 90 days with near-zero trading — labelled exactly as that pattern, never claimed as fact that a coin is dead. The DEX Risk radar lists the newest DEX spot pairs with token security detail and a transparent 0–100 risk score (honeypot, mintable, holder concentration, low liquidity, liquidity removals, vendor security level). Every panel shows LIVE / CACHED / STALE / NO DATA with an exact fetch time — the dashboard never presents cached data as live and never invents numbers. Built with Node.js, zero npm dependencies.

## 3. Track

**Data and Visualisation**

## 4. GitHub repo (public, live)

https://github.com/poppycoder91/coinradar

- Branch `main`, commit `49e96f2` — "CoinRadar: live crypto anomaly & risk radar dashboard (Build with CMC, Data and Visualisation track)"
- 9 files: `server.js`, `public/index.html`, `public/style.css`, `public/app.js`, `scripts/seed.js`, `README.md`, `data/api-status.md`, `.env.example`, `.gitignore`
- No secrets in the repo (verified by grep before push): the CMC API key is read only from the `CMC_API_KEY` environment variable, never committed. `run-keyed.py` (the local launcher that fetches the key from the Secure Vault) is gitignored and stays local only.

## 5. Demo

**No deployed link yet — deploy needs a host login, which only Wahyu can do (see §9).**
The submission rules accept a screen recording instead of a deployed link, and the demo video below is the submission demo:

- **Demo video (real screen recording, verified):** `~/workspace/dorahacks/cmc-api-hackathon/demo/coinradar-demo.mp4`
  - 85 seconds, 1280×720, 25 fps, H.264, 7.0 MB — recorded with Playwright driving headless Chromium at http://localhost:3000, smooth scroll through all four panels. True screen recording, NOT assembled from screenshots.
  - Recorded with the server in **keyed mode, all sources LIVE** (Fear & Greed 9 — Extreme fear, BTC dominance 58.6%, total market cap $2.05T, Altcoin Season Index 58/100, CMC100 116.01). On-page badges read CACHED during the recording only because the data had been fetched live from CMC ~1 minute earlier and was served from cache inside its TTL — the numbers are real, freshly-fetched CMC data.
  - Frames verified at t=5s (Regime), t=25s (Movers), t=45s (Graveyard), t=65s (DEX Risk), t=80s (closing) — none blank.
  - To attach/upload it: the file is at `demo/coinradar-demo.mp4` in the project folder (and the same file is what the X post will link to as the demo video).

**Local demo (for Wahyu to re-run / re-record if needed):**
```bash
cd ~/workspace/dorahacks/cmc-api-hackathon
python3 run-keyed.py   # keyed mode (fetches the key from the Secure Vault; never prints it)
# then open http://localhost:3000
```
If the keyed launcher ever fails (surrogate expired), re-running `python3 run-keyed.py` fetches a fresh one. Without a key the server still works keyless (`node server.js`).

## 6. CMC API endpoints used (exact — as required by the rules)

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

**Visible evidence of real API calls (required by the rules):**
- `data/api-status.md` in the repo — which endpoints returned 200 vs 429/500 and when.
- `data/api-evidence.jsonl` — one JSON line per API attempt the server makes (`{ ts, endpoint, status, error_code, credit_count }`). Note: this log file itself is gitignored (it grows with every call); the evidence summary in `data/api-status.md` is committed, and `GET /api/status` on the running server exposes per-endpoint cache health plus the evidence tail.
- `scripts/seed.js` saves only real HTTP 200 + `error_code: 0` responses as demo seeds.

## 7. API feedback note (copy-paste for the form — "what the API made possible and where it got in the way")

**What the API made possible:** The Keyless Public API made this project possible at all: no sign-up, no key to manage, the same response envelope as the keyed API, and genuinely useful endpoints available without a key — Fear & Greed, the CMC100 index and the Altcoin Season Index are exactly the kind of macro signals a small dashboard needs, and the DEX security detail (with its third-party scan items) is richer than expected. The keyed Startup-tier upgrade (same email on the CMC account and the DoraHacks registration) then made the live demo stable for judging.

**Where it got in the way:** the anonymous-access pool. From a shared-IP sandbox the heavier endpoints (`listings/latest`, `global-metrics`, DEX pairs) return 429 with error code 1022, "You've reached the limit for anonymous access", after only a handful of calls — and `fear-and-greed` and `liquidity-change/list` intermittently return 500 with no further detail (`dex/liquidity-change/list` never succeeded once during the build, so the dashboard treats it as an honest "no data" sub-source). The limit appears to be per egress IP rather than per project, so one noisy neighbour drains the pool for everyone behind that IP. The dashboard is built around that reality (cache + stale labelling + evidence log), but for hackathon builders the fix would be a higher anonymous quota, or a per-client allowance keyed to something lighter than a full API key — e.g. a free, no-approval app identifier — so a demo can survive a judging session.

**Real API-shape discoveries (documented in the README, found by calling the API, not from docs alone):**
- In the v3 API, `quote` is a LIST (USD entry by `convert_id` 2781), not a `{ USD: {...} }` dict.
- In global-metrics, BTC/ETH dominance live at `data` top level, not inside `quote.USD`.
- `spot-pairs/latest` needs a `dex_slug` as well as a `network_slug` — with only `network_slug=solana` it returns HTTP 400, "Please provide either a dex id or dex slug".
- Security detail returns `data` as an ARRAY whose first element has `securityLevel` and a `securityItems` list.

## 8. X post (copy-paste — fill in the submission URL after step 1 of §9)

> I built CoinRadar — a live crypto anomaly & risk radar on the @CoinMarketCap API: market regime, unusual movers, a dead-coin detector (The Graveyard) and a DEX risk radar. Real data, zero mock numbers.
>
> Demo: [PASTE DEMO VIDEO LINK / or attach demo/coinradar-demo.mp4]
> Build: [PASTE DORAHACKS SUBMISSION URL]
> Repo: https://github.com/poppycoder91/coinradar
>
> #BuildwithCMC

Notes: post from Wahyu's own X account. The rules require the post to link to the DoraHacks submission + demo video and carry #BuildwithCMC, and the post URL goes into the Submit Build form. Post AFTER the DoraHacks submission exists, so the submission URL is real. (Shorter alt if needed: "CoinRadar is live — a crypto anomaly & risk radar on the @CoinMarketCap API. Fear & Greed, unusual movers, The Graveyard dead-coin detector, DEX risk radar. Demo + build: [LINKS] #BuildwithCMC".)

## 9. Morning checklist for Wahyu (only these need him)

1. **(Optional but recommended) Deploy for a live demo link** — Vercel free tier is the easiest path (the server is plain Node.js, no build step; set `CMC_API_KEY` in the host's env vars for stable live data). This needs a host login — KAI cannot do it without him. If skipped, the demo video (§5) fully covers the submission.
2. **Submit Build on DoraHacks** — open https://dorahacks.io/hackathon/coinmarketcap-api-202611 (logged in as poppywahyu91 — already registered, confirmed by the "Congratulations!" screen) → click **Submit Build** → fill in: project title (§1), description (§2), track **Data and Visualisation**, repo URL (§4), demo video (upload `demo/coinradar-demo.mp4` or paste the deployed link if step 1 was done), endpoints used (§6), API-feedback note (§7). Submit before **9 Dec 2026 23:59 UTC**.
3. **X post** — post the text in §8 from his own X account (after step 2, so the submission URL is real), then paste the post URL into the submission form if the form asks for it (or edit the submission to add it).
4. **Nothing else** — no new accounts, no keys to re-enter (the CMC key is already in the Secure Vault and verified working).

## 10. What was done overnight (29 Nov 2026, while Wahyu slept)

- ✅ CoinRadar built, verified live in keyed mode (all sources LIVE).
- ✅ CMC API key verified working (HTTP 200, real data) — stored in the Secure Vault only.
- ✅ Public GitHub repo created + pushed: https://github.com/poppycoder91/coinradar (main, commit 49e96f2, 9 files, no secrets).
- ✅ DoraHacks registration completed by Wahyu himself (poppywahyu91).
- ✅ Deploy attempt (account-free paths only): **no account-free deploy worked.** Vercel on this VM is an MCP OAuth wrapper, not the deploy CLI, and it reports not_connected; Railway/Render/Fly CLIs are not installed and all require a login. No account was created, no login attempted. The screen recording covers the submission instead.
- ✅ Demo video recorded + verified: `demo/coinradar-demo.mp4` (85s, 1280×720, 25 fps, H.264, 7.0 MB), true screen recording, keyed mode, real data.
- ✅ This submission pack — everything paste-ready for the morning.
- ❌ NOT done (needs Wahyu): deploy host login, DoraHacks Submit Build, X post.
