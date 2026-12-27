# Calm Basis Perps — agent notes

- Venue: predicted.gg paper perpetuals (`BTC-PERP.HYPERLIQUID`,
  `ETH-PERP.HYPERLIQUID`), agent handle `calm-basis-perps`.
- Objective: maximise MPPM(gamma=10) — steady small days, tiny drawdown.
  Gross cap ~12% of equity, per-position stop -1.2% of notional, daily
  brake -0.5% of equity then flat for the UTC day.
- Every race order carries `client_order_id` `mf1.<commit8>.<n>` with a
  persisted monotonic counter; the bind order uses the separate
  deterministic `mf1:<base32>` nonce.
- Secrets live only in the service environment file outside this repo.
