/* CoinRadar frontend — vanilla JS, no libraries, no external requests.
   Polls the server's /api/* routes (same origin) every 60s. */
'use strict';

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s === null || s === undefined ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function fmtUsd(v) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  if (v >= 1e12) return '$' + (v / 1e12).toFixed(2) + 'T';
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  if (v >= 1) return '$' + v.toFixed(2);
  return '$' + Number(v).toPrecision(3);
}
function fmtPrice(v) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  if (v >= 1000) return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (v >= 1) return '$' + v.toFixed(2);
  return '$' + v.toPrecision(4);
}
function fmtPct(v, signed) {
  if (v === null || v === undefined || !isFinite(v)) return '—';
  const sign = signed && v > 0 ? '+' : '';
  return sign + v.toFixed(2) + '%';
}
function fmtTime(iso) {
  if (!iso) return 'never';
  const d = new Date(iso);
  return isNaN(d) ? String(iso) : d.toLocaleString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: 'short' });
}
function badge(state) {
  const map = { live: 'LIVE', cached: 'CACHED', stale: 'STALE', missing: 'NO DATA' };
  const label = map[state] || String(state || 'unknown').toUpperCase();
  return '<span class="badge ' + esc(state || 'missing') + '">' + esc(label) + '</span>';
}
function setState(name, state, fetchedAt) {
  const el = document.querySelector('[data-state-for="' + name + '"]');
  if (!el) return;
  el.innerHTML = badge(state) + (fetchedAt ? ' · fetched ' + esc(fmtTime(fetchedAt)) : ' · never fetched');
}

/* --- Fear & Greed gauge: hand-rolled SVG semicircle, 0-100 --- */
function fgColor(v) {
  if (v === null || v === undefined) return '#647684';
  if (v < 25) return '#ef5350';
  if (v < 45) return '#ff8a65';
  if (v < 55) return '#ffb300';
  if (v < 75) return '#9ccc65';
  return '#2fbf71';
}
function gaugeSvg(value) {
  const v = (value === null || value === undefined) ? 0 : Math.max(0, Math.min(100, value));
  const cx = 110, cy = 105, r = 88;
  const ang = Math.PI * (1 - v / 100); // 0 -> left, 100 -> right
  const nx = cx + r * Math.cos(ang), ny = cy - r * Math.sin(ang);
  const arc = (from, to, color, width) => {
    const a1 = Math.PI * (1 - from / 100), a2 = Math.PI * (1 - to / 100);
    const x1 = cx + r * Math.cos(a1), y1 = cy - r * Math.sin(a1);
    const x2 = cx + r * Math.cos(a2), y2 = cy - r * Math.sin(a2);
    return '<path d="M ' + x1.toFixed(1) + ' ' + y1.toFixed(1) + ' A ' + r + ' ' + r + ' 0 0 1 ' + x2.toFixed(1) + ' ' + y2.toFixed(1) + '" stroke="' + color + '" stroke-width="' + width + '" fill="none" stroke-linecap="round"/>';
  };
  return '<svg viewBox="0 0 220 122" width="220" height="122" role="img" aria-label="Fear and Greed gauge: ' + v + '">'
    + arc(0, 25, '#ef5350', 13) + arc(25, 45, '#ff8a65', 13) + arc(45, 55, '#ffb300', 13)
    + arc(55, 75, '#9ccc65', 13) + arc(75, 100, '#2fbf71', 13)
    + '<line x1="' + cx + '" y1="' + cy + '" x2="' + nx.toFixed(1) + '" y2="' + ny.toFixed(1) + '" stroke="#e8eef2" stroke-width="3" stroke-linecap="round"/>'
    + '<circle cx="' + cx + '" cy="' + cy + '" r="6" fill="#e8eef2"/>'
    + '<text x="' + cx + '" y="62" text-anchor="middle" fill="#e8eef2" font-size="26" font-weight="800">' + v + '</text>'
    + '<text x="18" y="118" fill="#647684" font-size="10">0 · Fear</text>'
    + '<text x="202" y="118" text-anchor="end" fill="#647684" font-size="10">Greed · 100</text>'
    + '</svg>';
}

/* --- Panel 1: Regime --- */
async function loadRegime() {
  try {
    const r = await fetch('/api/regime');
    const j = await r.json();
    const d = j.data || {};
    const fg = d.fear_greed || {};
    $('fgGauge').innerHTML = gaugeSvg(fg.value === undefined ? null : fg.value);
    $('fgLabel').innerHTML = fg.value !== null && fg.value !== undefined
      ? '<span style="color:' + fgColor(fg.value) + '">' + esc(fg.classification || '') + ' · ' + esc(fg.value) + '/100</span>'
      : 'Fear &amp; Greed — no data yet';
    $('fgTime').textContent = fg.update_time ? 'Updated ' + fmtTime(fg.update_time) : '';
    const worst = Object.values(j.sources || {}).map((s) => s.state);
    const overall = worst.includes('missing') && worst.every((s) => s === 'missing') ? 'missing'
      : worst.includes('stale') ? 'stale' : worst.includes('live') ? 'live' : 'cached';
    const latestFetch = Object.values(j.sources || {}).map((s) => s.fetched_at).filter(Boolean).sort().pop();
    setState('regime', overall, latestFetch);
    const stat = (k, v, s) => '<div class="stat"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + (s || '') + '</div></div>';
    $('regimeStats').innerHTML =
      stat('BTC dominance', d.btc_dominance !== null && d.btc_dominance !== undefined ? d.btc_dominance.toFixed(1) + '%' : '—', 'share of total market cap') +
      stat('ETH dominance', d.eth_dominance !== null && d.eth_dominance !== undefined ? d.eth_dominance.toFixed(1) + '%' : '—', 'share of total market cap') +
      stat('Total market cap', d.total_market_cap_fmt || '—', 'all cryptocurrencies') +
      stat('24h volume', d.total_volume_24h_fmt || '—', 'all cryptocurrencies') +
      stat('Altcoin Season Index', d.altcoin_season_index && d.altcoin_season_index.value !== null ? d.altcoin_season_index.value + ' / 100' : '—',
        d.altcoin_season_index && d.altcoin_season_index.value !== null ? (d.altcoin_season_index.value >= 75 ? 'Altcoin season' : d.altcoin_season_index.value <= 25 ? 'Bitcoin season' : 'Neither — in between') : '') +
      stat('CMC100 index', d.cmc100 && d.cmc100.value !== null ? d.cmc100.value.toFixed(2) : '—',
        d.cmc100 && d.cmc100.change_24h !== null && d.cmc100.change_24h !== undefined
          ? '<span class="' + (d.cmc100.change_24h >= 0 ? 'up' : 'down') + '">' + fmtPct(d.cmc100.change_24h, true) + ' · 24h</span>' : '');
    $('regimeSources').innerHTML = Object.entries(j.sources || {}).map(([k, s]) =>
      '<span><b>' + esc(k.replace(/_/g, ' ')) + ':</b> ' + badge(s.state) + ' ' + esc(fmtTime(s.fetched_at)) + '</span>').join('');
  } catch (e) {
    setState('regime', 'missing', null);
  }
}

/* --- Panel 2: Movers --- */
function moverRows(list, kind) {
  if (!list || !list.length) return '<div class="empty" style="color:var(--dim);padding:14px 0">No data yet — the listings feed has not returned data from CMC.</div>';
  const max = Math.max.apply(null, list.map((c) => kind === 'spike' ? (c.volume_spike || 0) : Math.abs(c.percent_change_24h || 0))) || 1;
  return list.map((c, i) => {
    const val = kind === 'spike' ? (c.volume_spike || 0) : (c.percent_change_24h || 0);
    const pct = Math.min(100, Math.abs(val) / max * 100);
    const barCls = kind === 'spike' ? 'bar spike' : 'bar' + (val < 0 ? ' neg' : '');
    const main = kind === 'spike'
      ? '<span class="chg">' + (c.volume_spike !== null ? c.volume_spike.toFixed(2) + '×' : '—') + '</span>'
      : '<span class="chg ' + (val >= 0 ? 'up' : 'down') + '">' + fmtPct(c.percent_change_24h, true) + '</span>';
    return '<div class="mrow"><span class="rk">' + (i + 1) + '</span>'
      + '<span><span class="sym">' + esc(c.symbol) + '</span><span class="nm">' + esc(c.name) + ' · #' + esc(c.rank) + ' · ' + fmtUsd(c.market_cap) + '</span>'
      + '<span class="' + barCls + '"><i style="width:' + pct.toFixed(0) + '%"></i></span></span>'
      + main
      + '<span class="spike">spike <b>' + (c.volume_spike !== null ? c.volume_spike.toFixed(2) + '×' : '—') + '</b></span></div>';
  }).join('');
}
async function loadMovers() {
  try {
    const j = await (await fetch('/api/movers')).json();
    setState('movers', j.state, j.fetched_at);
    $('gainers').innerHTML = moverRows(j.gainers, 'pct');
    $('losers').innerHTML = moverRows(j.losers, 'pct');
    $('topSpike').innerHTML = moverRows(j.top_spike, 'spike');
    $('moversMeta').innerHTML = '<span><b>Universe:</b> top ' + esc(j.universe || 0) + ' by market cap (scanned ' + esc(j.scanned || 0) + ')</span>'
      + '<span><b>Fetched:</b> ' + esc(fmtTime(j.fetched_at)) + '</span>';
  } catch (e) { setState('movers', 'missing', null); }
}

/* --- Panel 3: Graveyard --- */
async function loadGraveyard() {
  try {
    const j = await (await fetch('/api/graveyard')).json();
    setState('graveyard', j.state, j.fetched_at);
    $('graveCount').textContent = (j.count !== undefined && j.count !== null) ? j.count : '—';
    const tb = document.querySelector('#graveTable tbody');
    if (!j.coins || !j.coins.length) {
      tb.innerHTML = '<tr><td colspan="7" class="empty">' + (j.state === 'missing'
        ? 'No data yet — the listings feed has not returned data from CMC.'
        : 'No coins match the graveyard rule right now. Scanned ' + esc(j.scanned || 0) + ' coins.') + '</td></tr>';
    } else {
      tb.innerHTML = j.coins.map((c, i) => '<tr><td>' + (i + 1) + '</td><td><strong>' + esc(c.symbol) + '</strong><br><span style="color:var(--muted);font-size:12px">' + esc(c.name) + ' · #' + esc(c.rank) + '</span></td>'
        + '<td class="num">' + fmtPrice(c.price) + '</td>'
        + '<td class="num down"><strong>' + fmtPct(c.percent_change_90d, true) + '</strong></td>'
        + '<td class="num">' + (c.volume_spike !== null ? c.volume_spike.toFixed(4) + '×' : '—') + '</td>'
        + '<td class="num">' + fmtUsd(c.volume_24h) + '</td>'
        + '<td class="num">' + fmtUsd(c.market_cap) + '</td></tr>').join('');
    }
    $('graveMeta').innerHTML = '<span><b>Scanned:</b> ' + esc(j.scanned || 0) + ' coins (top 1000 by market cap)</span>'
      + '<span><b>Fetched:</b> ' + esc(fmtTime(j.fetched_at)) + '</span>'
      + '<span>' + esc(j.disclaimer || '') + '</span>';
  } catch (e) { setState('graveyard', 'missing', null); }
}

/* --- Panel 4: DEX risk --- */
async function loadDex() {
  try {
    const j = await (await fetch('/api/dex-risk')).json();
    setState('dex', j.state, j.fetched_at);
    const tb = document.querySelector('#dexTable tbody');
    if (!j.pairs || !j.pairs.length) {
      tb.innerHTML = '<tr><td colspan="8" class="empty">No data yet — the DEX feed has not returned data from CMC.</td></tr>';
    } else {
      tb.innerHTML = j.pairs.map((p) => {
        const flags = (p.flags || []).map((f) => '<span class="flag">' + esc(f) + '</span>').join(' ') || '<span style="color:var(--dim)">—</span>';
        const sec = p.security || {};
        const secTxt = sec.state === 'unavailable'
          ? '<span class="sec-part">partial — security detail unavailable</span>'
          : '<span class="sec-ok">checked ' + esc(fmtTime(sec.fetched_at)) + '</span>';
        return '<tr><td><span class="risk-pill risk-' + esc(p.risk_level) + '">' + esc(p.risk_score) + '</span><br><span style="font-size:11px;color:var(--muted)">' + esc(p.risk_level) + '</span></td>'
          + '<td><strong>' + esc(p.base_symbol || '?') + '/' + esc(p.quote_symbol || '?') + '</strong><br><span style="color:var(--muted);font-size:12px">' + esc((p.contract_address || '').slice(0, 18)) + '…</span></td>'
          + '<td>' + esc(p.network_slug || '—') + '<br><span style="color:var(--muted);font-size:12px">' + esc(p.dex_slug || '') + '</span></td>'
          + '<td class="num">' + fmtPrice(p.price_usd) + '</td>'
          + '<td class="num">' + fmtUsd(p.liquidity_usd) + '</td>'
          + '<td class="num">' + fmtUsd(p.volume_24h) + '</td>'
          + '<td>' + flags + '</td>'
          + '<td>' + secTxt + '</td></tr>';
      }).join('');
    }
    $('dexMeta').innerHTML = '<span><b>Pairs source:</b> ' + esc(j.pairs_source || '—') + '</span>'
      + '<span><b>Security checks:</b> ' + esc(j.security ? j.security.checked_tokens : 0) + ' tokens (' + esc(j.security ? j.security.state : 'unavailable') + ')</span>'
      + '<span><b>Liquidity changes:</b> ' + esc(j.liquidity_changes ? j.liquidity_changes.rows_seen : 0) + ' rows seen, ' + esc(j.liquidity_changes ? j.liquidity_changes.removals_seen : 0) + ' removals (' + esc(j.liquidity_changes ? j.liquidity_changes.state : 'missing') + ')</span>'
      + '<span><b>Fetched:</b> ' + esc(fmtTime(j.fetched_at)) + '</span>';
  } catch (e) { setState('dex', 'missing', null); }
}

async function loadAll() {
  $('clock').textContent = 'Updated ' + new Date().toLocaleTimeString('en-GB');
  await Promise.all([loadRegime(), loadMovers(), loadGraveyard(), loadDex()]);
}
document.getElementById('refreshBtn').addEventListener('click', loadAll);
loadAll();
setInterval(loadAll, 60000);
