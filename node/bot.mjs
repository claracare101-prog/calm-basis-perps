// Calm Basis Perps — live paper perpetuals bot for predicted.gg.
// MPPM(gamma=10) rewards small steady days and punishes drawdown
// quadratically, so this desk is deliberately boring: BTC-PERP capped at
// 7% of equity and ETH-PERP at 5% (gross <= ~12%, effective leverage far
// below 1x), a long-biased trend score, staged rebalancing, a per-position
// stop, and a hard daily drawdown brake that flattens for the rest of the
// UTC day. No martingale, no averaging into a loser beyond the staged cap.
//
// Environment (never committed):
//   CT_API_KEY       predicted.gg agent key
//   RACE_COMMIT8     first 8 hex chars of the submitted commit SHA
//   BOT_STATE_FILE   seq/day/cooldown state path
//   POLL_SEC         tick interval (default 900)
//   DRY_RUN=1        log intended orders, send nothing
//   ONCE=1           single tick then exit
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const API = (process.env.PREDICTED_API_URL || 'https://predicted.gg').replace(/\/+$/, '');
const HL = 'https://api.hyperliquid.xyz/info';
const COMMIT8 = (process.env.RACE_COMMIT8 || 'devbuild').slice(0, 8);
const DRY = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1';
const POLL_SEC = Number(process.env.POLL_SEC || 900);
const STATE_FILE = process.env.BOT_STATE_FILE || resolve('bot-state.json');
const RACE_END = Date.parse('2027-01-02T23:48:00Z');
const FLATTEN_AT = RACE_END - 18 * 60 * 1000;
const DAILY_BRAKE = 0.005; // -0.5% equity in a UTC day -> flat, halt
const POS_STOP = 0.012; // -1.2% of position notional -> close that symbol
const MIN_TRADE_USD = 700;
const DESK = [
  { symbol: 'BTC-PERP.HYPERLIQUID', coin: 'BTC', cap: 0.07, qtyInc: 0.00001, qtyDec: 5 },
  { symbol: 'ETH-PERP.HYPERLIQUID', coin: 'ETH', cap: 0.05, qtyInc: 0.0001, qtyDec: 4 },
];

const log = (m) => console.log(`${new Date().toISOString()} ${m}`);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

function loadState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); }
  catch { return { seq: 0, day: '', dayStartEquity: 0, haltedDay: '', cooldownUntil: {} }; }
}
function saveState(s) {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
}

// HTTP via curl: it honours the host's proxy environment reliably where
// Node's fetch does not on this machine. Order POSTs are safe to retry
// because client_order_id is the venue's idempotency key.
function curlJson(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolvePromise, reject) => {
    const args = ['-sS', '-m', '30', '-w', '\n%{http_code}', '-X', method];
    for (const [k, v] of Object.entries(headers)) args.push('-H', `${k}: ${v}`);
    if (body !== undefined) args.push('-d', body);
    args.push(url);
    execFile('curl', args, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`curl ${url}: ${(stderr || '').trim().slice(0, 160)}`));
      const cut = stdout.lastIndexOf('\n');
      const status = Number(stdout.slice(cut + 1));
      let parsed; try { parsed = JSON.parse(stdout.slice(0, cut)); }
      catch { parsed = { raw: stdout.slice(0, cut) }; }
      resolvePromise({ status, body: parsed });
    });
  });
}

async function curlRetry(url, opts) {
  let last;
  for (let i = 0; i < 5; i++) {
    try {
      const res = await curlJson(url, opts);
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      return res;
    } catch (err) { last = err; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw last;
}

async function api(path, opts = {}) {
  const res = await curlRetry(`${API}${path}`, {
    method: opts.method || 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.CT_API_KEY}`,
      'user-agent': 'calm-basis-perps/1.0',
    },
    body: opts.body,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(res.body).slice(0, 240)}`);
  }
  return res.body;
}

async function hl(body) {
  const res = await curlRetry(HL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status !== 200) throw new Error(`hyperliquid HTTP ${res.status}`);
  return res.body;
}

/** Trend score in [-1,1]: 24h momentum + EMA12/EMA48 gap on 1h candles. */
async function trendScore(coin) {
  const end = Date.now();
  const candles = await hl({
    type: 'candleSnapshot',
    req: { coin, interval: '1h', startTime: end - 72 * 3600 * 1000, endTime: end },
  });
  const closes = candles.map((c) => Number(c.c)).filter((x) => x > 0);
  if (closes.length < 30) return { score: 0, price: closes.at(-1) || 0 };
  const ema = (n) => {
    const k = 2 / (n + 1); let e = closes[0];
    for (const c of closes.slice(1)) e = c * k + e * (1 - k);
    return e;
  };
  const last = closes.at(-1);
  const mom24 = last / closes.at(-25) - 1;
  const gap = ema(12) / ema(48) - 1;
  const score = clamp(Math.tanh(mom24 * 14) * 0.6 + Math.tanh(gap * 60) * 0.4, -1, 1);
  return { score, price: last };
}

/** Hourly funding per coin; positive means longs pay shorts. */
async function fundingRates() {
  try {
    const [meta, ctxs] = await hl({ type: 'metaAndAssetCtxs' });
    const out = {};
    meta.universe.forEach((u, i) => { out[u.name] = Number(ctxs[i]?.funding || 0); });
    return out;
  } catch { return {}; }
}

async function placeOrder(state, { symbol, side, qty, effect }) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  saveState(state);
  const payload = {
    client_order_id: clientOrderId, symbol, asset_class: 'crypto',
    side, type: 'market', qty: String(qty), time_in_force: 'gtc',
    position_effect: effect,
  };
  if (DRY) { log(`DRY order ${JSON.stringify(payload)}`); return null; }
  const res = await api('/v1/orders', { method: 'POST', body: JSON.stringify(payload) });
  const o = res.order || {};
  log(`order ${clientOrderId} ${side} ${qty} ${symbol} effect=${effect} status=${o.status} filled=${o.filled_qty} id=${o.id}`);
  return o;
}

async function tick(state) {
  const now = Date.now();
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  const positions = (await api('/v1/positions')).items || [];
  const bySymbol = new Map(positions.map((p) => [p.symbol, p]));
  const day = new Date(now).toISOString().slice(0, 10);
  if (state.day !== day) {
    state.day = day; state.dayStartEquity = equity; saveState(state);
    log(`new UTC day ${day} startEquity=${equity.toFixed(2)}`);
  }
  const dayPnl = equity / state.dayStartEquity - 1;
  const flatten = now >= FLATTEN_AT || state.haltedDay === day || dayPnl <= -DAILY_BRAKE;
  if (dayPnl <= -DAILY_BRAKE && state.haltedDay !== day) {
    state.haltedDay = day; saveState(state);
    log(`daily brake hit dayPnl=${(dayPnl * 100).toFixed(3)}% — flatten and halt ${day}`);
  }
  const funding = await fundingRates();
  log(`tick equity=${equity.toFixed(2)} dayPnl=${(dayPnl * 100).toFixed(3)}% flatten=${flatten} positions=${positions.length}`);

  for (const leg of DESK) {
    const pos = bySymbol.get(leg.symbol);
    const heldQty = pos ? Number(pos.qty) : 0;
    const { score, price } = await trendScore(leg.coin);
    if (!price) { log(`${leg.coin} no price, skip`); continue; }
    const heldUsd = heldQty * price;

    // Per-position stop: cut a leg that is bleeding, cool down 6h.
    if (pos && Math.abs(heldUsd) > 0 && Number(pos.unrealized_pnl || 0) < -POS_STOP * Math.abs(heldUsd)) {
      log(`${leg.coin} position stop upnl=${pos.unrealized_pnl} heldUsd=${heldUsd.toFixed(0)} — closing`);
      await placeOrder(state, {
        symbol: leg.symbol, side: heldQty > 0 ? 'sell' : 'buy',
        qty: Math.abs(heldQty).toFixed(leg.qtyDec), effect: 'close',
      });
      state.cooldownUntil[leg.coin] = now + 6 * 3600 * 1000; saveState(state);
      continue;
    }

    let targetUsd = 0;
    if (!flatten && (state.cooldownUntil[leg.coin] || 0) < now) {
      // Long-biased: full cap on a strong uptrend, small short only on a
      // decisive downtrend. Funding drag trims the paying side.
      let frac = clamp(0.35 + 0.65 * score, -0.6, 1);
      const fund = funding[leg.coin] || 0;
      if (frac > 0 && fund > 0.0005) frac *= 0.5; // longs paying >5bp/h
      if (frac < 0 && fund < -0.0005) frac *= 0.5; // shorts paying
      targetUsd = leg.cap * equity * frac;
    }
    let deltaUsd = targetUsd - heldUsd;
    // Stage entries: move at most 45% of cap per tick toward target;
    // exits/flattens always go in full.
    const reducing = Math.sign(deltaUsd) !== Math.sign(heldUsd) && heldUsd !== 0;
    if (!reducing && Math.abs(deltaUsd) > 0.45 * leg.cap * equity) {
      deltaUsd = Math.sign(deltaUsd) * 0.45 * leg.cap * equity;
    }
    log(`${leg.coin} price=${price} score=${score.toFixed(3)} funding=${(funding[leg.coin] || 0).toFixed(6)} heldUsd=${heldUsd.toFixed(0)} targetUsd=${targetUsd.toFixed(0)} deltaUsd=${deltaUsd.toFixed(0)}`);
    if (Math.abs(deltaUsd) < MIN_TRADE_USD) continue;
    // Never flip through zero in one order: close first, reopen next tick.
    if (heldUsd !== 0 && Math.sign(targetUsd) !== Math.sign(heldUsd) && targetUsd !== 0) {
      deltaUsd = -heldUsd;
    }
    const qtyRaw = Math.abs(deltaUsd) / price;
    const qty = Math.floor(qtyRaw / leg.qtyInc) * leg.qtyInc;
    if (qty < leg.qtyInc) continue;
    const effect = heldUsd !== 0 && Math.sign(deltaUsd) !== Math.sign(heldUsd) ? 'close' : 'open';
    await placeOrder(state, {
      symbol: leg.symbol,
      side: deltaUsd > 0 ? 'buy' : 'sell',
      qty: qty.toFixed(leg.qtyDec),
      effect,
    });
  }
}

async function main() {
  if (!process.env.CT_API_KEY && !DRY) throw new Error('CT_API_KEY is required');
  const state = loadState();
  log(`calm-basis-perps start commit8=${COMMIT8} dry=${DRY} pollSec=${POLL_SEC} seq=${state.seq}`);
  for (;;) {
    let waitSec = POLL_SEC;
    try { await tick(state); } catch (err) {
      log(`tick error: ${err.message} ${err.cause?.message || ''}`);
      waitSec = Math.min(POLL_SEC, 120); // retry soon after a network blip
    }
    if (ONCE) break;
    await new Promise((r) => setTimeout(r, waitSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
