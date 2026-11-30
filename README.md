# DipRide — BTC swing bot for make.fun

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/bsvbox/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/bsvbox/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

Entry for "Race a BTC trading bot live for 24 hours"
(`btc-race-24h-20261130-0200`), built 30 Nov 2026.
Bounty: https://make.fun/bounty/btc-race-24h-20261130-0200

## Strategy

No permanent core. The bot buys dips in $200 tranches (up to 5 lots) and
sells each lot when it has recovered 150 bps over its fill price, or after
120 bars, whichever comes first.

Why this shape: on the frozen 24h dev window BTC drifts only +0.15% overall,
so buy-and-hold loses money after the ~40 bps full-size round trip. What pays
is the window's V-swings: a 1%+ fall is followed by a recovery within ~3
hours. The bot only trades those dips, with no stop-loss (a stop cuts lots
that would have recovered) and a 10% equity-drawdown brake that stops new
buys, so a sustained downtrend in the race window cannot keep adding lots.

## Parameters

| Parameter | Value |
|---|---|
| Trailing-high window | 120 bars |
| Buy dip | 40 bps below the 120-bar trailing high |
| Tranche | $200 per lot, max 5 lots ($1,000) |
| Take profit | +150 bps over the lot's fill price |
| Trailing take-profit | arms at +100 bps, sells on a 50 bps give-back from the peak (never fired on dev; race-window insurance) |
| Max hold | 120 bars |
| Cooldown | 5 bars between buys |
| No new buys | last 180 bars of the 1,440-bar window |
| Drawdown brake | 10% equity drawdown blocks new buys |
| Max slippage | 300 bps per order |

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, integer math only).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, copied byte for byte.

## Dev grade (local, kit `grade-local`, process driver)

Net PnL **+$16.28**, 64 trades, max drawdown 2.04%, 0 rejected orders, on the
frozen 24h dev window (1,440 one-minute CBBTC bars, 28–29 Nov 2026). The
trailing take-profit exit added in the revision was verified in the
exact-replica simulator to leave this score unchanged (it never fires on dev).

## Rules the bot follows

- Deterministic: closed bars only, no clock, no network, no randomness, no
  environment. Two runs on the same data give the same orders.
- Long only, at most one open position, every buy at least $100, at most 16
  orders per reply (it sends at most 6).
