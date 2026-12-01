# Lunch Money: Plan & Strategy

Snapshot of the plan doc as of Nov 30, 2026. The live doc is the source of truth for
strategy and decisions: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu

## Overview

A small, fully automated trading bot that trades a handful of sector ETFs, runs 24/7 on free infrastructure, and pings me on Telegram for trades and approvals. It's a fun experiment, not an income plan.

- **Budget:** about $2,500 in the account (shorting needs $2,000), with only about $10 at risk per trade and a $300 total loss limit.
- **Goal:** originally ~$10/day. That's 1% a day on $1,000, a very high bar, so there is no dollar target now. A strong year would be 15 to 20%, which is under $1 a day on $1,000.
- **Scorecard:** beat simply buying and holding the core sector ETFs, and beat holding cash, after all costs including Claude tokens. If the bot can't beat doing nothing, it isn't working.
- **Project folder:** `~/Sites/lunch-money`, repo `admrbsn/Lunch-Money`.

## Review: what changed and why

The infrastructure plan is sound; the strategy was the soft part. The most likely outcome is roughly break-even minus costs, so the plan aims for cheap, honest learning and a clear test of whether any edge exists.

| Issue found | Why it matters | Change made |
| --- | --- | --- |
| Reacting to data releases isn't an edge | Faster traders reprice oil inventory and TSA numbers in milliseconds; a 1-minute bot on free data arrives last | Trade slower effects on daily bars, decide once a day |
| "Lean short" isn't possible under $2,000 | Alpaca requires $2,000 equity to short | Fund about $2,500 so shorts are allowed |
| The settlement limit was wrong | Alpaca has no cash accounts; under $2,000 is "limited margin" and proceeds are reusable right away | Removed the once-a-day cycling limit |
| A daily profit target hurts swing trades | It caps winners and does nothing about losers | Replaced with risk per trade and drawdown limits |
| Claude tokens are the biggest fee | $10 a month is 1% of a $1,000 account, every month | $5/month cap, brief can only reduce risk |
| 2 to 4 weeks of paper trading proves nothing about edge | About 10 trades is noise | Backtest gate first; paper tests plumbing; judge after 40+ trades |
| Single stocks add earnings-gap risk | The thesis is about sectors, not companies | ETFs for the core sleeves |
| Airlines and energy are the same bet | Both are driven by oil, in opposite directions | Six ETFs across three drivers: oil, rates, consumer |
| News feeds into the trade path | Web text is untrusted and could steer the bot | Brief output limited to a fixed form |

## Requirements

1. Free or near-free to run (excluding AI tokens).
2. Runs 24/7 somewhere other than my machine, and trades without my approval.
3. Notifies me (email, text, or push) when trades happen or big approvals are needed.
4. Connects directly to a broker to trade automatically.
5. Goals, spend, and settings are adjustable from a dashboard.

## Stack

One Cloudflare Worker on a personal account runs everything for about $0/month, in TypeScript.

| Piece | Role |
| --- | --- |
| Worker | Daily trading rules, minute-by-minute guardrails, receives Telegram approval taps |
| D1 database | Settings, trades, daily P/L, Claude briefs |
| Dashboard | Settings, kill switch, P/L, trade log; login via Cloudflare Access |
| Alpaca | Broker (paper and live), prices, orders, news |
| Claude API | Daily pre-market brief: vetoes and size cuts only |
| Telegram bot | Trade alerts, approve or reject taps |
| Email | Daily summary, backup alerts |

The Worker checks stops and guardrails every minute during market hours, runs the trading rules once a day, stores state in D1, calls Claude once a day for the brief, and sends alerts to Telegram and email.

- **Plan B runtime:** an Oracle Cloud Always Free VM, if we ever need a long-running process (streaming prices, heavy math).
- **Why Telegram:** free push alerts with tap-to-approve buttons. Real SMS costs money, and most free carrier email-to-text gateways no longer work.
- **Local dev:** Node 22, npm, Wrangler, Vitest. See the README.

## Broker choice: Alpaca

Alpaca wins for this build: an official API made for bots, free paper trading, and stocks plus crypto in one place.

| | Alpaca | Robinhood |
| --- | --- | --- |
| Official API for stock trading | Yes | No (crypto API only; stock libraries are reverse-engineered) |
| Paper trading | Free, unlimited | No |
| Runs headless on a server | Yes, API keys | Crypto API only |
| Stock commissions | $0 | $0 |
| Free market data | Real-time IEX, 15-min delayed SIP, crypto, 200 req/min | n/a |
| AI agent trading | Via API | "Agentic Trading" beta (May 2026): outside agents trade stocks in a separate account |

Robinhood's agentic beta has an AI agent make each call, costing tokens per decision. It could be a fun later experiment but isn't the foundation.

Sources: [Alpaca plans](https://apis.io/plans/alpaca-markets/alpaca-markets-plans-pricing/), [Robinhood API status](https://blog.traderspost.io/article/does-robinhood-have-an-api), [Robinhood agentic trading](https://www.eweek.com/news/robinhood-ai-agents-trading-stock/).

## Rules context

The $25k day-trading minimum is gone, and under $2,000 Alpaca keeps the account long-only with no leverage.

- **Pattern day trader rule replaced.** FINRA replaced the PDT rule and its $25,000 minimum with intraday margin standards, effective June 2026 ([FINRA](https://www.finra.org/rules-guidance/notices/26-10)).
- **Shorting needs $2,000 equity at Alpaca**, and it switches off if equity dips below that ([Alpaca](https://alpaca.markets/support/alpaca-cash-accounts)). Funding about $2,500 leaves a buffer.
- **Margin unlocks too, but stays unused.** The bot never holds more than the account's own cash.
- **Short risk:** a short can lose more than its stop if the price gaps up overnight, which is why shorts are ETFs or half-size.
- **Fractional shares are day orders only** ([Alpaca docs](https://docs.alpaca.markets/us/docs/fractional-trading)), so resting stops expire each night. The Worker manages exits itself and re-places stops each morning.
- **Taxes:** gains are short-term (taxed as ordinary income), and re-trading the same tickers triggers wash-sale adjustments on losses. Small dollars, but a long 1099.
- **Crypto:** charges trading fees on every trade. Out of scope for v1.

## Cost estimate

Cloudflare should cost $0/month: expected use is under 10% of every free limit. If we outgrow it, Workers Paid is $5/month.

| Resource | Expected use | Free limit |
| --- | --- | --- |
| Worker requests | ~1,500/day (1-min cron 24/7, dashboard, Telegram) | 100,000/day |
| D1 rows written | ~5,000 to 10,000/day | 100,000/day |
| D1 rows read | ~50,000 to 100,000/day | 5,000,000/day |
| D1 storage | a few MB | 5 GB |
| Cron triggers | 1 | 5 per account |
| Cloudflare Access | 1 user | free |

Real costs live elsewhere: crypto trading fees (if we ever trade crypto), Claude API tokens for the daily brief (the biggest fee in the system, capped at $5 a month), and Alpaca's $99/month real-time data plan, which we don't need.

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/).

## Strategy

Make many small directional bets across six sector ETFs, long and short, each risking about $10 to win $5 to $20. Five rule sets ("sleeves") run side by side, and any sleeve that loses gets switched off.

### Design: small bets, often

- **About $250 per position at full size** with a stop 3 to 4% away, so a wrong bet costs roughly $8 to $10.
- **Up to 4 positions at once**, never more than the account's own cash. Margin is unlocked at $2,000 but the bot doesn't borrow. At most about $1,000 is in trades; the other $1,500 or more sits as cash in the Alpaca account and still counts toward the $2,000.
- **Roughly 8 to 15 trades a month**, so results add up to real evidence in about 3 months.
- **Known shape:** these rules tend to win often and small, and lose less often but a bit bigger. An overnight gap can jump past a stop, so a $10 risk can occasionally become $20 to $30.

### Ramp: start small, earn the size

Live trading starts with about $200 in the market and steps up only after the results justify it. The full $2,500 still sits in the account as cash so shorting stays available.

| Stage | Position size | Max open | Max in trades | Risk per trade | Move up when |
| --- | --- | --- | --- | --- | --- |
| 1 | $100 | 2 | $200 | $4 | 20 closed trades, net positive after costs |
| 2 | $175 | 3 | $525 | $7 | 20 more closed trades, still net positive |
| 3 | $250 | 4 | $1,000 | $10 | Full size |

The stage is a dashboard setting I change by hand; the bot never promotes itself. Hitting the weekly loss limit twice in a month drops it back a stage. At stage 1, shorts (whole shares only) are limited to ETFs priced under about $100.

### Universe

| Driver | ETFs | Why these |
| --- | --- | --- |
| Oil | JETS, XLE, XOP | Airlines move against crude; XOP is a more volatile version of energy |
| Interest rates | ITB, KRE | Homebuilders and regional banks both swing on rates |
| Consumer | XRT | Retail, with holiday seasonality |

The list is wider than three sectors on purpose: the rules below don't depend on predicting a sector, and more ETFs means more small bets. The more volatile ones (XOP, KRE, JETS) supply the "slightly risky."

### Where an edge could exist

The sector idea came from a friend who traded airlines on oil and seasonality. Those drivers are real, but clear drivers get priced in fast.

| Idea | Verdict |
| --- | --- |
| React to scheduled releases (oil inventories, TSA counts) | No edge. Faster traders reprice these in milliseconds. |
| Predict the release | No edge without a better forecast than the market's. |
| Buy pullbacks in an uptrend, fade rallies in a downtrend | Plausible but small; a known effect that has weakened over time. |
| Driver lag (crude moves hard, airlines haven't moved yet) | Plausible, unproven. Kept only if the backtest supports it. |
| Seasonality (holiday travel, driving season) | Weak and widely known. A filter at most, not a signal. |
| Discipline, tiny size, freedom to sit in cash | Real. No emotions, no market impact, no pressure to trade. |

Expect any real edge to be a few percent a year.

### Strategy suite

| Sleeve | The bet | Direction | Hold | Size |
| --- | --- | --- | --- | --- |
| 1. Pullback | ETF in an uptrend (above its 200-day average) falls about 3 days in a row: buy, sell on the bounce | Long | 1 to 5 days | Full |
| 2. Fade | ETF in a downtrend rallies about 3 days in a row: short, cover on the drop | Short | 1 to 5 days | Full |
| 3. Driver lag | Crude moves hard over a few days and airlines haven't reacted: trade JETS the opposite way | Long or short | 2 to 5 days | Full |
| 4. Earnings drift | A sector leader (DAL, UAL, XOM, DHI) gaps on earnings: follow the gap the next day. Never held into earnings. | Long or short | 3 to 5 days | Half |
| 5. Claude side bets | News-driven idea outside the rules, sent to Telegram for approval | Long or short | Up to 5 days | $150 cap, 2 a week |

Sleeves 1 and 2 are the core and the best documented. Sleeves 3 to 5 are the riskier experiments. Every threshold above is a placeholder until the backtest sets it.

### Parked ideas

Kalshi event bets (yes/no contracts on Fed decisions, inflation reports, oil prices, with the loss capped at the price paid) are parked for now. Not in scope for the build; revisit once the five sleeves have a track record.

Clear Street stays on the list as a possible second stock broker later. It launched for individuals in May 2026 with a $100 minimum and an API, but it's new and I found no paper-trading sandbox.

### Rules for every trade

- **Decide once a day** after the close, on daily bars. Orders go in the next morning as limit orders, after the first 15 minutes.
- **Three exits on every position:** a stop, a target, and a 5-day time limit.
- **Shorts:** whole shares only, easy-to-borrow check before each order, and no new shorts if equity is under $2,100.
- **Each sleeve is scored separately.** A sleeve that is net negative after 20 trades is switched off.
- **Rules are fixed before the backtest** and tested on years held back. A sleeve with no edge on held-back data doesn't go live.

### Claude's role

- **Daily brief, once before the open.** For each ETF Claude returns OK, reduce size, or stand aside, with a one-line reason. On rule-based trades it can only reduce exposure.
- **Side bets (sleeve 5).** Claude proposes; I approve in Telegram. Proposals expire after 15 minutes and the price is re-checked on approval.
- **Fixed form, by design.** The brief reads news, which is untrusted text. The Worker accepts only the fixed answers for allowed symbols. A missing or malformed brief means the rules run unchanged.
- **Graded against a shadow book.** The bot logs what the rules alone would have done. Claude's calls can't be backtested (the model already knows the past), so only forward results count.

### Holding period

Hold 1 to 5 trading days. Intraday trading is allowed by the account, but free data and a one-minute timer can't compete there.

## News and data alerts

Plain code watches free feeds all day and filters by keyword; Claude only reads the handful of headlines that get through. Watching costs zero tokens.

1. **Collect (free, every 5 to 15 minutes).** The Worker polls the feeds below.
2. **Filter (free, in code).** Keep only items matching the watchlist. Drop duplicates.
3. **Alert.** Matches go straight to Telegram as a one-line headline with a link.
4. **Score (tokens, small).** Only matched headlines go to a small Claude model, batched, headline text only: relevant or not, which ETF, bullish or bearish. Expect 5 to 20 a day, pennies a month.
5. **Escalate (tokens, rare).** Anything scored high can become a side-bet proposal for approval (sleeve 5).

| Source | What it gives | Cost |
| --- | --- | --- |
| [Alpaca News API](https://alpaca.markets/docs/news-api) | Benzinga headlines, filterable by ticker, same API keys | Free at launch; confirm on signup |
| [Google Alerts](https://www.google.com/alerts) as RSS feeds | Any keyword across Google News, one feed per alert | Free |
| SEC EDGAR feeds | Company filings (8-Ks) for sleeve 4 names | Free |
| EIA API | Weekly oil inventories, crude and fuel prices | Free |
| FRED API | 10-year yield, mortgage rates | Free |
| TSA checkpoint page | Daily passenger counts | Free |

Number alerts work the same way without any AI: for example, "crude moved more than 4% in 3 days" or "10-year yield moved 0.15 in a day." The machine-readable list is `config/sources.json`.

### Watchlist

Keywords are grouped by driver, and a headline must match a keyword plus a sector word, company name, or ticker to count.

| Driver | ETFs | Supply and event words | Data and company words |
| --- | --- | --- | --- |
| Oil | XLE, XOP | OPEC, production cut, output hike, sanctions, Strait of Hormuz, refinery outage, pipeline, Gulf hurricane, strategic reserve | crude inventories, rig count, WTI, Brent, XOM, CVX, VLO |
| Airlines | JETS | FAA, ground stop, grounding, air traffic control, pilot strike, winter storm cancellations, government shutdown, merger, Chapter 11 | jet fuel, TSA record, capacity cut, fares, guidance, DAL, UAL, AAL, LUV |
| Rates: housing and banks | ITB, KRE | FOMC, rate cut, rate hike, Fed chair, bank failure, FDIC, stress test | CPI, payrolls, 10-year yield, mortgage rates, housing starts, new home sales, builder confidence, deposits, commercial real estate, DHI, LEN |
| Consumer | XRT | tariffs, port strike, holiday sales, Black Friday | retail sales, consumer sentiment, same-store sales, guidance, inventory, WMT, TGT |
| Any | All | war, ceasefire, shutdown, recession, downgrade | guidance cut, guidance raise, profit warning |

Two tiers keep it quiet: event words ping Telegram right away, data words only go into the daily brief. A mute list ("price target," "stocks to watch," "top picks") drops analyst chatter.

The full list is `config/watchlist.json`: five groups, 271 phrases, each tagged with its tier and the usual first reaction per ETF. The reaction tags are hints for scoring, never trade triggers. The filter itself is `src/lib/watchlist.ts`.

### Expert sources

Expert sources feed the daily brief as context and never trigger a trade alone. Each feed gets checked for a working free RSS feed or API when we build; paywalled sources are left out.

| Source | Covers | Used for |
| --- | --- | --- |
| Federal Reserve statements and speeches | Rates | Alerts on meeting days; context for ITB and KRE |
| EIA "Today in Energy" and "This Week in Petroleum" | Oil and fuel analysis from the government's own analysts | Context for XLE, XOP, JETS |
| OPEC and IEA monthly oil reports (free summaries) | Supply and demand outlook | Monthly context |
| CFTC Commitments of Traders | How big speculators are positioned in crude, weekly | Number alert when positioning is extreme |
| Calculated Risk (Bill McBride) | Housing and mortgage data, explained daily | Context for ITB |
| NAHB builder confidence, Mortgage Bankers weekly applications | Housing demand | Number alerts |
| Airlines for America, IATA releases | Airline traffic, capacity, fuel outlook | Context for JETS |
| Cranky Flier | Independent airline industry analysis | Context for JETS and sleeve 4 names |
| RBN Energy daily blog | Energy market fundamentals | Context for XLE, XOP |
| VIX level (via FRED) | Market-wide fear gauge | Rule filter: smaller size when it spikes |
| SEC insider filings (Form 4) | Executives buying their own stock | Flag for sleeve 4 names |
| Alpha Architect, Quantpedia | Published research on trading rules | Rule design and backtests, not daily alerts |

Ground rules: the bot stores headlines and links only, the brief reads at most about 10 items a day, and each source is tagged so we can see which ones actually helped and drop the rest. Market forecasts from pundits are deliberately absent; their track records are poor.

## Learning loop

The bot records the context of every trade, headline, and brief, and a weekly review turns that record into proposed changes that I approve. Claude has no memory between API calls, so everything it "learns" lives in the database and a short playbook file.

| Stored in D1 | What's recorded | Question it answers |
| --- | --- | --- |
| Trades | Sleeve, signal values at entry, stop and target, fill vs. expected price, exit reason, profit or loss | Which sleeves and settings work? |
| Headlines | Source, matched phrase, tier, Claude's score, and the ETF's move 1 and 3 days later | Which keywords and sources predict anything? |
| Briefs | Each verdict (OK, reduce, stand aside) with its reason, and what the trade did anyway | Do Claude's calls add value? |
| Shadow book | What the rules alone would have done | Rules with Claude vs. without |
| Side bets | Proposal, my approve or reject, outcome either way | Are the ideas good? Are my vetoes good? |
| Config history | Every settings change, with date and reason (also in git) | What changed before results changed? |

1. **Weekly scorecard (code, no tokens).** Win rate, average win and loss, and cost per sleeve; hit rate per keyword and source.
2. **Weekly review (one Claude call).** Claude reads the scorecard and sends a short Telegram summary with proposed changes: mute a phrase, retier a keyword, drop a source, adjust or switch off a sleeve.
3. **I approve or reject each change.** The bot never rewrites its own rules.
4. **Playbook.** Approved lessons go into a one-page `playbook.md` that every daily brief reads, so past lessons carry forward.

Guards against fooling ourselves: no rule change on fewer than 20 trades, no keyword verdict on fewer than 10 firings, and one change at a time so its effect is visible.

## Guardrails and dashboard controls

Guardrails get built before any strategy, and every one is adjustable from the dashboard.

| Control | Starting default | What it does |
| --- | --- | --- |
| Paper / live toggle | Paper | Switches Alpaca endpoint; separate trade history for each |
| Risk per trade | $10 | Sizes each position from the distance to its stop |
| Max position size | $300 | Cap per trade, whatever the stop distance |
| Max open positions | 4 | Limits total exposure |
| Max total exposure | 100% of equity | No borrowed money |
| Max new trades per day | 3 | Prevents runaway loops |
| Weekly loss limit | $60 | No new entries until the next week |
| Drawdown kill switch | $300 below peak | Bot pauses until I restart it |
| Short floor | $2,100 equity | No new shorts below this |
| Sleeve switches | All on | Turn each of the five sleeves on or off |
| Side-bet cap | $150, 2 a week | Limits Claude's approved ideas |
| Approval expiry | 15 minutes | Stale proposals can't execute |
| Allowed symbols | JETS, XLE, XOP, ITB, KRE, XRT | Core universe, plus earnings names for sleeve 4 |
| Trading window | Regular hours, after the first 15 minutes | Avoids thin, jumpy prices |
| Pause button | Off | Stops all new orders immediately |

The table shows full-size values. Live trading starts at stage 1 of the ramp, with a ramp-stage control on the dashboard.

The daily profit target is gone: for multi-day trades it caps winners and does nothing about losers.

Safety defaults in code: limit orders only, no trading on stale data, any database or API error means "don't trade," and failures send an alert. The Telegram webhook checks a secret token and my chat ID, so nobody else can approve. Only the experiment's money sits in the Alpaca account, which is the real cap on loss.

## Dashboard

Dark, near-black with an olive tint. Neon green means up, hot pink means down, sky blue marks outside reference data, amber marks caution and cost. Martian Mono for the wordmark, numbers and labels; Instrument Sans for everything else.

Sections: today's P/L, account, ramp progress, bot vs. buy-and-hold with drop from peak, win rate and key stats, rule-set cards, open and closed bets, where the money is, the morning brief, the calendar, filtered news, daily P/L, profit by ETF, Claude vs. rules alone, how bets ended, market drivers, and settings.

The page is `dashboard/index.html`. The design canvas is https://claude.ai/artifact/D5BphCnAUXuWXWDzSghUuU

## Setup checklist

See `docs/SETUP.md`.

## Build phases

1. **Skeleton:** cron Worker, D1 tables (settings, trades, briefs, headlines, events), Alpaca client, Telegram alerts. Paper only.
2. **Guardrails:** risk sizing, loss limits, kill switch, approvals, stale-data check, error alerts.
3. **Backtest gate:** write the rules down, test on daily bars with years held back, against buy-and-hold and cash. No edge on held-back data means stop or rethink before building more.
4. **Dashboard:** controls, P&L vs. benchmarks, trade log, brief history, shadow book.
5. **Paper, 2 to 4 weeks:** proves the plumbing (orders, stops, alerts, brief), not the edge.
6. **Live, small:** ramp stage 1, about $200 in the market.
7. **Review** after 40+ closed trades or 3 months: results vs. benchmarks after token costs, and Claude vs. the shadow book. Keep, change, or shut down.

## Decisions

Decided: fund $2,500, held as cash in the Alpaca account. Sleeve 4 (earnings drift) stays in. Kalshi is parked. Node and npm, not Bun.

Still open:

- [ ] Claude side bets: $150 cap and 2 a week OK?
- [ ] Claude brief budget of $5/month OK?
- [ ] Crypto: recommended no for v1 because of fees. Agree?
