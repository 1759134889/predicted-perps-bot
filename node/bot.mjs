// Steady Trend Perps — live crypto perpetuals bot for predicted-perps-week-01.
//
// Strategy (built for annualized MPPM(gamma=10) over UTC day splits):
// low-leverage trend following on BTC/ETH/SOL/HYPE Hyperliquid perpetuals.
// Each coin's target notional is a fixed equity weight (~38% gross at most,
// far below the 5x cap, so liquidation is not a practical risk) scaled by a
// multi-horizon trend score (price vs EMA50/EMA200 on 1h candles, 24h and 7d
// returns), a realized-volatility scaler, and a funding filter that halves
// positions paying expensive funding. Long or short, rebalanced only on
// material drift, drawdown-guarded, flattened before the deadline.
// Every order is tagged mf1.<commit8>.<n>. Spot is never traded.
//
// predicted.gg serves no quotes; prices/candles/funding come from
// Hyperliquid's public API. Orders go to https://api.predicted.gg
// (PREDICTED_API_URL / CT_API_URL override) with CT_API_KEY. RACE_COMMIT8 is
// the first 8 hex chars of the submitted commit. DRY_RUN=1 logs only.

const BASE = (process.env.PREDICTED_API_URL || process.env.CT_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const API_KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const DRY_RUN = process.env.DRY_RUN === '1';
if (!API_KEY && !DRY_RUN) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const COINS = [
  { coin: 'BTC', symbol: 'BTC-PERP.HYPERLIQUID', weight: 0.14, qtyDecimals: 5 },
  { coin: 'ETH', symbol: 'ETH-PERP.HYPERLIQUID', weight: 0.10, qtyDecimals: 4 },
  { coin: 'SOL', symbol: 'SOL-PERP.HYPERLIQUID', weight: 0.08, qtyDecimals: 2 },
  { coin: 'HYPE', symbol: 'HYPE-PERP.HYPERLIQUID', weight: 0.06, qtyDecimals: 2 },
];
const DEADLINE = Date.parse('2027-01-02T23:48:00Z');
const FLATTEN_AT = Date.parse('2027-01-02T22:45:00Z');
const MAX_CHUNK = 20000;
const MIN_TRADE_FRAC = 0.018;
const COOLDOWN_MS = 20 * 60_000;

let seq = Date.now();
const lastOrderAt = new Map();
let peakEquity = 0;
let haltUntil = 0;
let lastDailyRebalance = '';

const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, init = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const res = await fetch(BASE + path, {
        ...init,
        signal: AbortSignal.timeout(30_000),
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${API_KEY}`,
          ...(init.headers || {}),
        },
      });
      const text = await res.text();
      let body; try { body = JSON.parse(text); } catch { body = text; }
      if (res.status === 429 || res.status === 503) { await sleep(2000 * (attempt + 1)); continue; }
      return { status: res.status, body };
    } catch (err) { lastErr = err; await sleep(1500 * (attempt + 1)); }
  }
  throw lastErr || new Error(`api ${path} failed`);
}

async function hl(body) {
  const res = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`hyperliquid HTTP ${res.status}`);
  return res.json();
}

async function placeOrder(req) {
  seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'crypto', time_in_force: 'gtc', ...req };
  if (DRY_RUN) { log('DRY_RUN order', JSON.stringify(body)); return { dry: true }; }
  const { status, body: resp } = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  if (status !== 202 && status !== 200) {
    log(`order refused ${status} ${req.side} ${req.symbol}:`, JSON.stringify(resp).slice(0, 300));
    return null;
  }
  const order = resp.order || {};
  log(`order ${req.side} ${req.symbol} ${req.notional ? '$' + req.notional : 'qty ' + req.qty} id=${clientOrderId} status=${order.status} filled=${order.filled_qty}`);
  lastOrderAt.set(req.symbol, Date.now());
  await sleep(4000);
  const check = await api(`/v1/orders/${order.id}`);
  if (check.status === 200) {
    const o = check.body;
    log(`  -> ${o.symbol} status=${o.status} filled_qty=${o.filled_qty} avg=${o.avg_fill_price ?? '-'} fees=${o.fees}`);
  }
  return order;
}

function ema(xs, n) {
  const k = 2 / (n + 1);
  let e = xs[0];
  for (const x of xs) e = x * k + e * (1 - k);
  return e;
}

function trendScore(closes) {
  const last = closes[closes.length - 1];
  let score = 0;
  if (last > ema(closes, 50)) score += 1; else score -= 1;
  if (ema(closes, 50) > ema(closes, 200)) score += 1; else score -= 1;
  const r24 = last / closes[closes.length - 25] - 1;
  if (r24 > 0.004) score += 1; else if (r24 < -0.004) score -= 1;
  const r7d = last / closes[closes.length - 169] - 1;
  if (r7d > 0.01) score += 1; else if (r7d < -0.01) score -= 1;
  // Realized daily volatility from the last 72 hourly returns.
  const rets = [];
  for (let i = closes.length - 72; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sdHourly = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
  const dailyVol = sdHourly * Math.sqrt(24);
  return { score, r24, r7d, dailyVol };
}

async function step() {
  const now = Date.now();
  if (now > DEADLINE) { log('past deadline; idle'); return 3600; }

  const [acct, pos, mids, metaCtx] = await Promise.all([
    api('/v1/account'), api('/v1/positions'), hl({ type: 'allMids' }), hl({ type: 'metaAndAssetCtxs' }),
  ]);
  if (acct.status !== 200) throw new Error(`account ${acct.status}`);
  const equity = Number(acct.body.equity);
  peakEquity = Math.max(peakEquity, equity);
  const positions = new Map((pos.body.items || []).map((p) => [p.symbol, p]));
  const funding = {};
  metaCtx[0].universe.forEach((u, i) => { funding[u.name] = Number(metaCtx[1][i].funding); });
  log(`equity=${equity.toFixed(2)} cash=${acct.body.cash} fees=${acct.body.fees_total} funding_total=${acct.body.funding_total ?? '-'} positions=${[...positions.keys()].join(',') || 'none'}`);

  if (equity < 95_000 && haltUntil < now) { haltUntil = now + 24 * 3600_000; log('equity below 95k: halting new risk for 24h'); }
  const flatten = now >= FLATTEN_AT || now < haltUntil;
  // One fine rebalance a day (00:00-00:20 UTC) keeps targets honest and the
  // trade count comfortably above the race minimum; same near the deadline.
  const today = new Date(now).toISOString().slice(0, 10);
  const utcMinutes = new Date(now).getUTCHours() * 60 + new Date(now).getUTCMinutes();
  const fineRebalance = (utcMinutes < 20 && lastDailyRebalance !== today) || now > Date.parse('2027-01-02T12:00:00Z');
  if (fineRebalance && utcMinutes < 20) lastDailyRebalance = today;
  const ddScale = peakEquity > 0 && equity < peakEquity * 0.965 ? 0.4 : 1;

  for (const { coin, symbol, weight, qtyDecimals } of COINS) {
    const price = Number(mids[coin]);
    if (!Number.isFinite(price) || price <= 0) { log(`no price ${coin}`); continue; }
    const held = positions.get(symbol);
    const heldQty = Number(held?.qty || 0);
    const currentValue = heldQty * price;

    let target = 0;
    if (!flatten) {
      const end = now, start = now - 14 * 86400_000;
      const candles = await hl({ type: 'candleSnapshot', req: { coin, interval: '1h', startTime: start, endTime: end } });
      const closes = candles.map((c) => Number(c.c)).filter(Number.isFinite);
      if (closes.length < 200) { log(`${coin} only ${closes.length} candles; skip`); continue; }
      const t = trendScore(closes);
      const direction = Math.max(-1, Math.min(1, t.score / 3)); // -1..1 in thirds
      const volScale = Math.max(0.45, Math.min(1.1, 0.028 / Math.max(t.dailyVol, 0.005)));
      let fundScale = 1;
      const f = funding[coin] ?? 0;
      if ((direction > 0 && f > 0.0005) || (direction < 0 && f < -0.0005)) fundScale = 0.5;
      target = equity * weight * direction * volScale * fundScale * ddScale;
      log(`${coin} px=${price} score=${t.score} r24=${(t.r24 * 100).toFixed(2)}% r7d=${(t.r7d * 100).toFixed(2)}% vol=${(t.dailyVol * 100).toFixed(2)}% funding=${f} target=$${target.toFixed(0)} current=$${currentValue.toFixed(0)}`);
    } else {
      log(`${coin} flatten current=$${currentValue.toFixed(0)}`);
    }

    const delta = target - currentValue;
    const minTrade = fineRebalance ? 250 : Math.max(1200, equity * MIN_TRADE_FRAC);
    if (Math.abs(delta) < minTrade && !(flatten && heldQty !== 0)) continue;
    if (!flatten && !fineRebalance && now - (lastOrderAt.get(symbol) || 0) < COOLDOWN_MS && Math.sign(delta) === Math.sign(currentValue || delta)) continue;

    if (delta > 0) {
      // Buy: closes/adds long by notional, or covers a short by exact qty.
      if (heldQty < 0 && target >= 0) {
        await placeOrder({ symbol, side: 'buy', type: 'market', qty: String(Math.abs(heldQty)), position_effect: 'close' });
        if (target > minTrade) await placeOrder({ symbol, side: 'buy', type: 'market', notional: Math.min(target, MAX_CHUNK).toFixed(2), position_effect: 'open' });
      } else if (heldQty < 0) {
        const cover = Math.min(-delta, MAX_CHUNK, -currentValue);
        const qty = Math.floor((cover / price) * 10 ** qtyDecimals) / 10 ** qtyDecimals;
        if (qty > 0) await placeOrder({ symbol, side: 'buy', type: 'market', qty: qty.toFixed(qtyDecimals), position_effect: 'close' });
      } else {
        await placeOrder({ symbol, side: 'buy', type: 'market', notional: Math.min(delta, MAX_CHUNK).toFixed(2), position_effect: 'open' });
      }
    } else {
      if (heldQty > 0 && target <= 0) {
        await placeOrder({ symbol, side: 'sell', type: 'market', qty: String(held.qty), position_effect: 'close' });
        if (target < -minTrade) await placeOrder({ symbol, side: 'sell', type: 'market', notional: Math.min(-target, MAX_CHUNK).toFixed(2), position_effect: 'open' });
      } else if (heldQty > 0) {
        const trim = Math.min(-delta, MAX_CHUNK, currentValue);
        const qty = Math.floor((trim / price) * 10 ** qtyDecimals) / 10 ** qtyDecimals;
        if (qty > 0) await placeOrder({ symbol, side: 'sell', type: 'market', qty: qty.toFixed(qtyDecimals), position_effect: 'close' });
      } else {
        await placeOrder({ symbol, side: 'sell', type: 'market', notional: Math.min(-delta, MAX_CHUNK).toFixed(2), position_effect: 'open' });
      }
    }
    await sleep(1500);
  }
  return 300;
}

log(`starting Steady Trend Perps commit8=${COMMIT8} dry=${DRY_RUN}`);
while (true) {
  let wait = 300;
  try { wait = await step(); } catch (err) { log('cycle error:', err.message); }
  if (process.env.ONCE === '1') break;
  await sleep(wait * 1000);
}
