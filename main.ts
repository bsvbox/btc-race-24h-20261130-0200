// DipRide — swing mean-reversion bot for "Race a BTC trading bot live for 24 hours"
// (btc-race-24h-20261130-0200), built in the build session on 30 Nov 2026.
//
// Idea, measured on the frozen 24h dev window before any code was written:
// the window drifts only +0.15% overall, so buy-and-hold loses money after the
// ~40 bps full-size round trip. What pays is the window's shape: a few big
// V-swings (a 1%+ fall is followed by a recovery within ~3 hours, 90%+ of the
// time at 180-bar scale). So this bot holds no permanent core. It buys dips
// in $200 tranches, up to 5 lots, and sells each lot when it has recovered
// 150 bps over its fill price, or after 120 bars, whichever comes first.
// No stop-loss: on this data a stop cuts lots that would have recovered.
// A 10% equity-drawdown brake stops new buys (exits still run) so a sustained
// downtrend in the unseen race window cannot keep adding lots.
//
// Revision (30 Nov 2026, after the first grade-local): a trailing take-profit
// exit. On the dev window every lot that reached +100 bps went on to +150 bps,
// so this exit never fires there and the dev score is unchanged. But in the
// unseen race window a lot can spike and fade without ever reaching +150 bps;
// locking in the gain when a lot gives back 50 bps from a +100 bps peak keeps
// that profit instead of riding it back down to the 120-bar hold exit. Tested
// in the exact-replica simulator first: full window, both halves, and fees
// all identical to the base config, so it is pure race-window insurance.
//
// Everything is integer math on closed bars only: no clock, no network, no
// randomness, no environment. Two runs on the same data give the same orders.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Strategy parameters (tuned on the frozen dev window with an exact replica
// simulator, validated to the unit against the kit harness on the baselines).
const LOOK_BARS = 120; // trailing-high window, in bars
const DIP_BPS = 40n; // buy when the close is this far below the trailing high
const TRANCHE_QUOTE_UNITS = 200_000_000n; // $200 per lot (1e6 units per USDC)
const MAX_LOTS = 5; // at most 5 lots open, $1,000 max invested
const TP_BPS = 150n; // sell a lot at +150 bps over its fill price
const TRAIL_TRIGGER_BPS = 100n; // trailing exit arms once a lot is up this far
const TRAIL_GIVEBACK_BPS = 50n; // ...and sells if it gives back this much from its peak
const HOLD_BARS = 120; // or after 120 bars, whichever comes first
const COOLDOWN_BARS = 5; // bars between one buy decision and the next
const NO_BUY_AFTER_SEQ = 1260; // no new buys in the last 180 bars of a 1440-bar window
const DD_STOP_BPS = 1000n; // 10% equity drawdown blocks new buys
const MAX_SLIPPAGE_BPS = 300; // fills move a few bps; 300 never binds on this data

interface Lot {
  qty: bigint;
  entry: bigint; // fill price (scale 5), from the fill report
  peak: bigint; // highest close seen since the fill (scale 5)
  seq: number; // batch seq of the bar the fill landed on
}

const closes: bigint[] = [];
const lots = new Map<string, Lot>();
const pendingBuys = new Set<string>();
const selling = new Map<string, string>(); // sell client id -> buy client id
let lastBuySeq = -1_000_000_000;
let nextId = 1;
let equityPeak: bigint | null = null;

function trailingHigh(): bigint {
  let hi = 0n;
  const from = closes.length - LOOK_BARS - 1 > 0 ? closes.length - LOOK_BARS - 1 : 0;
  for (let i = from; i < closes.length; i++) {
    if (closes[i] > hi) hi = closes[i];
  }
  return hi;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  const close = state.close(SYMBOL);

  // 1. Fold this batch's fills into the lots.
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL) continue;
    if (fill.status !== 'filled') {
      if (fill.side === 'buy') pendingBuys.delete(fill.client_id);
      if (fill.side === 'sell') selling.delete(fill.client_id);
      continue;
    }
    if (fill.side === 'buy') {
      pendingBuys.delete(fill.client_id);
      lots.set(fill.client_id, {
        qty: BigInt(fill.qty),
        entry: BigInt(fill.price),
        peak: BigInt(fill.price),
        seq: state.seq,
      });
    } else {
      const buyId = selling.get(fill.client_id);
      if (buyId !== undefined) {
        lots.delete(buyId);
        selling.delete(fill.client_id);
      }
    }
  }

  // 2. Record this bar's close (a missing bar leaves the last close standing).
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar !== undefined) closes.push(BigInt(bar.c));
  if (close === null || closes.length === 0) return orders;
  const now = closes[closes.length - 1];

  // 3. Drawdown brake on new buys (exits still run).
  if (equityPeak === null || state.equity > equityPeak) equityPeak = state.equity;
  const brake =
    equityPeak > 0n && ((equityPeak - state.equity) * 10000n) / equityPeak >= DD_STOP_BPS;

  // 4. Exits: take profit, trailing take-profit, or the hold cap, per lot.
  const busy = new Set(selling.values());
  for (const [buyId, lot] of lots) {
    if (now > lot.peak) lot.peak = now;
    if (busy.has(buyId)) continue;
    const hitTp = now * 10000n >= lot.entry * (10000n + TP_BPS);
    const hitTrail =
      lot.peak * 10000n >= lot.entry * (10000n + TRAIL_TRIGGER_BPS) &&
      now * 10000n <= lot.peak * (10000n - TRAIL_GIVEBACK_BPS);
    const hitHold = state.seq - lot.seq >= HOLD_BARS;
    if (hitTp || hitTrail || hitHold) {
      const sellId = `s${nextId++}`;
      selling.set(sellId, buyId);
      orders.push({
        side: 'sell',
        symbol: SYMBOL,
        qty: lot.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: sellId,
      });
    }
  }

  // 5. Entry: one $200 dip-buy per batch at most.
  if (!state.warmingUp && !brake && state.seq >= LOOK_BARS && state.seq <= NO_BUY_AFTER_SEQ) {
    const high = trailingHigh();
    const dip = (now * 10000n) / high - 10000n;
    const openLots = lots.size + pendingBuys.size;
    if (
      dip <= -DIP_BPS &&
      openLots < MAX_LOTS &&
      state.seq - lastBuySeq >= COOLDOWN_BARS &&
      state.cash >= TRANCHE_QUOTE_UNITS
    ) {
      const buyId = `b${nextId++}`;
      pendingBuys.add(buyId);
      lastBuySeq = state.seq;
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: TRANCHE_QUOTE_UNITS,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: buyId,
      });
    }
  }

  return orders;
}

await runBars({ onBatch });
