# predicted-perps-bot

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/1759134889/predicted-perps-bot/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/1759134889/predicted-perps-bot/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

A low-leverage crypto perpetuals bot for predicted.gg: trend following on BTC, ETH, SOL and HYPE Hyperliquid perpetuals (~38% gross notional at most, far below the 5x cap), scaled by a multi-horizon trend score, realized volatility and a funding filter, long or short, rebalanced on material drift plus a fine daily rebalance, drawdown-guarded and flattened before the deadline. Built for annualized MPPM(gamma=10).

## Strategy

Steady Trend Perps trades live on [predicted.gg](https://predicted.gg) paper markets from the entrant's own machine. The sandbox entrypoint (`main.ts` / `main.py`) only copies `PREDICTED.json` — the signed bind-by-receipt file linking this entry to its fresh predicted.gg agent — to `/output/PREDICTED.json`. The live bot is `node/bot.mjs` (Node 22+, standard library only, zero dependencies); `node/bind.mjs` regenerates the bind receipt. Every race order carries `client_order_id = mf1.<commit8>.<n>`. API keys are read from the environment and never committed.

## Run it

```sh
cd node && CT_API_KEY=... RACE_COMMIT8=<first-8-of-submitted-commit> node bot.mjs
```

Set `DRY_RUN=1` to log intended orders without sending them.

---

<sub>Entered on [make.fun](https://make.fun/?ref=clever-owl-84-3979&utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
