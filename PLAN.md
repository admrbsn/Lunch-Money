# Lunch Money: Plan (summary)

The full plan is in [`docs/plan.md`](docs/plan.md). Live doc: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu

Current as of Dec 1, 2026.

**What it is:** a small-bets trading bot built around a context engine. For a stock that is moving, it gathers the news, the calendar, and how the stock behaved in similar moments before. Claude makes a call, and every call is scored. One tested price rule runs underneath as the baseline.

**Where it stands:** paper trading, live on Cloudflare since Dec 1, 2026. No real money.

**Two kinds of bet**

| | Rule C | News bets |
|---|---|---|
| What | Buy 3-day dips in an uptrend | Claude's daily call from news, calendar, and history |
| On | 20 broad ETFs | 151 watched stocks |
| Size | $100 | $100 |
| Exit | Bounce above 5-day average, 8% stop, or 10 days | 5% stop, or 1 to 5 days as Claude chose |
| A day | Up to 3 | Up to 3 |

**Limits:** 10 open at most. Weekly loss limit $60. Kill switch at $300 below peak. Long only unless the Shorting switch is on. Limit orders only.

**Stack:** Alpaca, one Cloudflare Worker with a D1 database, Telegram alerts, Claude API (a morning call plus up to 3 midday looks), Finnhub and FRED for the calendar, the market backdrop, a second news source and SEC filings. Merging to `main` deploys.

**Before real money:** 40+ closed paper trades, reviewed against the backtest.

**Backtests:** twelve ideas tested, one passed (rule C). See [`docs/backtest-results.md`](docs/backtest-results.md).
