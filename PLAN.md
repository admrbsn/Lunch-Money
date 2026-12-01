# Lunch Money: Plan (summary)

The full plan is in `docs/plan.md` (live doc: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu).
This file is the short version, current as of Nov 30, 2026.

## What it is

A small-bets trading bot experiment. Many small directional bets across six sector ETFs,
long and short, each risking about $10 at full size. Scorecard: beat buy-and-hold of the
same ETFs, and beat cash, after all costs including Claude tokens.

## Stack (about $0/month)

| Piece | Choice |
|---|---|
| Broker | Alpaca (official API, free paper trading, news feed) |
| Runtime | Cloudflare Worker on a personal account, D1 database |
| Alerts and approvals | Telegram bot, optional email summary |
| Dashboard | Static page served by the Worker, behind Cloudflare Access |
| AI | Claude API: one daily brief, weekly review, $5/month cap |

## Money and limits

- Fund $2,500, held as cash at Alpaca (shorting needs $2,000 equity). No borrowed money.
- Ramp: stage 1 = $100 per bet, 2 open, $4 risk. Stage 2 = $175, 3 open, $7.
  Stage 3 = $250, 4 open, $10. Move up after 20 closed trades, net positive. Changed by hand.
- Weekly loss limit $60. Kill switch at $300 below peak. No new shorts under $2,100 equity.
- Limit orders only. Any data, database, or API error means "don't trade."

## Universe

Oil: JETS, XLE, XOP. Rates: ITB, KRE. Consumer: XRT.

## Rule sets ("sleeves")

1. Pullback (long): ETF in an uptrend dips about 3 days, buy the bounce.
2. Fade (short): ETF in a downtrend rallies about 3 days, short it.
3. Driver lag: crude moves hard, airlines haven't reacted, trade JETS the other way.
4. Earnings drift (half size): follow a sector leader's earnings gap the next day.
5. Claude side bets: news-driven ideas, $150 cap, 2 a week, approved in Telegram.

Decide once a day on daily bars. Every position has a stop, a target, and a 5-day time
limit. Thresholds are placeholders until the backtest. A sleeve that is net negative
after 20 trades is switched off.

## Claude's role

- Daily brief: per ETF, one of OK / reduce size / stand aside. Can only reduce exposure.
- Fixed output form, so news text can't steer the bot.
- Graded against a shadow book of what the rules alone would have done.
- Weekly review proposes changes; a human approves each one.

## News and data

Code polls free feeds and filters by `config/watchlist.json` (zero tokens). Matches alert
Telegram; only matched headlines go to a small Claude model for scoring.
Feeds: Alpaca news, Google Alerts RSS, SEC filings, EIA, FRED, TSA counts.

## Build phases

1. Skeleton: cron Worker, D1 tables, Alpaca client, Telegram alerts. Paper only.
2. Guardrails.
3. Backtest gate: no edge on held-back data means stop or rethink.
4. Dashboard (`dashboard/index.html` is the design, on sample data).
5. Paper trade 2 to 4 weeks (proves plumbing, not edge).
6. Live at ramp stage 1.
7. Review after 40+ closed trades or 3 months.

## Parked

Kalshi event bets. Clear Street as a second broker.
