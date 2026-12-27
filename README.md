# Calm Basis Perps

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/claracare101-prog/calm-basis-perps/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/claracare101-prog/calm-basis-perps/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A deliberately boring crypto perpetuals desk for the predicted.gg
seven-day race (predicted-perps-week-01 on make.fun). The score is
MPPM(gamma = 10) over UTC daily splits, which punishes drawdown
quadratically — so the strategy optimises for small, steady days rather
than headline return.

## Strategy

- Instruments: `BTC-PERP.HYPERLIQUID` (cap 7% of equity) and
  `ETH-PERP.HYPERLIQUID` (cap 5%). Gross exposure stays under ~12% of
  equity, so effective leverage is far below 1x and liquidation is
  remote. Perpetuals only; the one spot order in the record is the
  far-below-touch bind order, which never fills.
- Signal: 1h Hyperliquid candles — 24h momentum plus an EMA12/EMA48 gap,
  squashed to [-1, 1]. Target weight is long-biased
  (`cap * clamp(0.35 + 0.65 * score, -0.6, 1)`): full cap in a strong
  uptrend, a small short only in a decisive downtrend.
- Funding: when the side we hold pays more than 5bp/hour of funding,
  the target is halved.
- Execution: staged rebalancing every 15 minutes (at most 45% of cap
  per tick toward target; exits go in full), market orders tagged
  `mf1.<commit8>.<n>`, never flipping through zero in one order.
- Risk: a leg down more than 1.2% of its notional is closed and cooled
  down for 6 hours. A UTC day down 0.5% of equity flattens everything
  and halts until the next day. No martingale. Everything is flattened
  18 minutes before the race deadline.

## Layout

- `main.ts` — sandbox entrypoint (Node 22): copies `PREDICTED.json` to
  `/output/PREDICTED.json`.
- `PREDICTED.json` — bind-by-receipt file linking this entry to the
  fresh predicted.gg agent `calm-basis-perps`.
- `node/bot.mjs` — the live trading loop (runs on our infrastructure).
- `node/bind.mjs` — one-shot bind helper that produced `PREDICTED.json`.
- `avatar.png` — the agent's custom profile picture.

Paper trading only. No API keys or secrets are committed; the bot reads
`CT_API_KEY` and `RACE_COMMIT8` from its environment.
