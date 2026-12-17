# Lunch Money: Plan

Current as of Dec 1, 2026. The original plan from Nov 30 is kept in [`archive/plan-2026-11-30.md`](archive/plan-2026-11-30.md); where the two differ, this one is right.

Live doc: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu

## What it is

A small-bets trading bot, run as an experiment with money that can be lost. It started as a set of price rules on six sector ETFs. Backtesting showed price rules alone mostly don't work, so the project changed shape.

**It is now a context engine.** For a stock that is moving, it gathers why (the news), what is coming (the calendar), and how the stock behaved in similar moments before. Claude makes a call from that, and every call is scored against what happened. One tested price rule runs underneath as the baseline the calls have to beat.

It is not an income plan, and nothing here is investment advice.

## Where it stands

| | |
|---|---|
| Mode | **Paper trading**, live on Cloudflare since Dec 1, 2026 |
| Running | Rule C on 20 ETFs, the news poll, the calendar, Claude's daily call |
| Real money | None. Not before 40+ closed paper trades have been reviewed |
| Address | `https://lunch-money.admrbsn.workers.dev`, behind Cloudflare Access |
| Deploys | Merging to `main` on GitHub deploys it |

## The two kinds of bet

### 1. Rule C: the mechanical baseline

**Names.** The app and Telegram use plain names: **Dip buys** (ETFs, stocks) and **Rally shorts** are the price rules, and **Claude's call** is the news bet. "Rule C" is the lab name for the dip rule: it was the third of three versions (A, B, C) in the second round of backtests, and the one that passed. The code, sleeves (`rule_c`, `rule_c_stocks`, `rule_c_short`) and backtest write-ups keep that name.

The one rule out of twelve that passed its backtest.

- **Universe:** 20 broad ETFs (JETS, XLE, XOP, ITB, KRE, XRT, XLU, XLP, XLV, XLK, XLF, XLI, XLY, XLB, XLRE, XLC, SPY, QQQ, IWM, SMH).
- **Buy when:** SPY is above its 200-day average, and the ETF is above its own 200-day average with three down closes in a row.
- **Sell when:** it closes back above its 5-day average (sell next morning), or it falls 8% from the fill, or 10 trading days pass.
- **Edge:** thin. About +0.25% a trade in the held-back test, and about half of that from one ETF (SMH). Expect roughly two trades a week.

### 1b. Candle buys: an experiment

Added Dec 9, 2026, on paper and before its backtest, by Adam's call. A hammer or bullish engulfing candle after a pullback, stock and market in uptrends, with rule C's exits. Its own sleeve and switch, so its score never mixes with the dip rule's. The version 5 backtest (each pattern alone, the live rule, and hammers as a filter on rule C dips) is ready to run locally. Paper only, like every untested rule.

### 2. News bets: Claude's daily call

Each market day, starting 15 minutes after the open:

1. **Grade** earlier calls against what the price did (same day, then 1, 3, and 5 trading days on).
2. **Pick candidates:** up to 8 of 151 watched stocks. Any with a watchlist headline since yesterday afternoon, plus the biggest movers of 2% or more.
3. **Build context** for each: similar past moves and what followed, recent headlines, earnings and economic dates in the next week, and where it sits in its trend.
4. **Ask Claude once.** A direction and confidence for every candidate, and up to 3 picks. "No bet" is expected on many days.
5. **Act.** Each pick is a $100 paper buy, 5% stop, held 1 to 5 days as Claude chose.
6. **Report** to Telegram: the call, the thesis, what would prove it wrong, the view on each stock.

**The score that matters:** do Claude's picks beat the stocks it passed on, and does it call direction right more often than not. Every view is recorded, picked or not, so both can be measured.

**Exit plans.** Each of Claude's picks names a target (1% to 15%), a stop (1.5% to 5%) and a last day (1 to 5). The bot checks both prices every minute and closes on whichever comes first, so a bet can open and close the same day. A pick needs a confidence of 3 or more out of 5. Rule C trades keep their tested exit, the bounce, and have no target.

**Midday looks.** After the morning call the bot checks the watched stocks every five minutes. A new alert-level headline, a sudden move (2% or more inside about 15 minutes), or a big move on the day (4% or more than the S&P 500's own move) in a stock not yet looked at starts another look: up to three stocks, one request to Claude. Headlines and sudden moves are looked at right away; big moves wait 45 minutes after the last look and are batched. Capped at 5 looks a day, with the last two kept for headlines and sudden moves. A trigger only decides when Claude is asked; it never buys by itself. Triggers that arrive after the cap are logged, so the thresholds can be tuned from what they would have caught.

**Rule C on stocks, and its mirror.** Two experiments on the 151 watched stocks, switched on for paper on Dec 1 before any backtest of them was run (Adam's call). Rule C on stocks buys the same dips rule C buys in ETFs. The mirror shorts three-day rallies in falling stocks while the market is falling, and needs the Shorting switch. Each has its own sleeve, switch and score. Their paper results are the test; the version 4 backtest can be run locally at any time.

**Shorting.** Off by default, switched on from the settings form. When on, Claude may bet on a stock falling. Rule C never shorts. Whole shares only, so with $100 bets nothing over $150 a share can be shorted. The stop sits 5% above the entry. Every short is checked against the switch, the account's equity, and Alpaca's easy-to-borrow list.

**Chart readings.** Each packet names a few textbook readings (moving averages and crosses, RSI, Bollinger Bands, MACD, 20-day breakout levels, the 52-week range). Claude may cite them, and is told they are descriptions, not forecasts.

## Money and limits

| Limit | Value |
|---|---|
| The bot's book | $2,500 (pretend, while on paper) |
| Bet size | $100 |
| Open positions | 10 at most |
| New bets a day | 3 rule C, 3 news bets |
| Weekly loss limit | $60, then no new bets until next week |
| Kill switch | Book falls $300 below its peak: no new bets until a human resets it |
| Direction | Long only by default. A Shorting switch lets news bets go short; it needs $2,000 of account equity, which the paper account has |
| Orders | Limit orders only. Unfilled after 5 minutes: cancelled |

Pause and the kill switch stop new bets. Open positions keep their stops and exits either way.

Bet size, the limits above, and which kinds of bet are on can all be changed from the dashboard, within hard bounds. Pause, resume, sell, and the kill switch reset also work from Telegram. News bets can be set to wait for an Approve tap; that is off on paper and is the intended setting for real money.

Real money needs two config changes that have not been made: `MODE="live"` and `ALLOW_LIVE="true"`. When that day comes, a few hundred dollars is enough, as long as shorting stays off: a real account under $2,000 cannot short, and the bot refuses to try.

## Stack

| Piece | Choice | Cost |
|---|---|---|
| Broker | Alpaca: paper and live trading, prices, news | Free |
| Runtime | One Cloudflare Worker, cron every minute, D1 database | Free plan |
| Dashboard | Static page from the same Worker, behind Cloudflare Access | Free |
| Alerts | Telegram bot | Free |
| AI | Claude API (Opus 5.5): the morning call plus up to 5 midday looks | Up to about 20 cents a day, covered by the Max plan's monthly API credit |
| Calendar | Finnhub (earnings), FRED (economic releases), the Fed's published meeting dates (`config/fomc.json`, updated by hand each year) | Free |
| Market backdrop | FRED end-of-day readings (10-year and 2-year yields, VIX, crude, the dollar, junk bond spread), plus SPY, QQQ and IWM today from Alpaca | Free |
| Second news source and SEC filings | Finnhub, asked only for the day's candidates. Filings show the form and date, not the contents | Free |
| Earnings, insiders and Reddit | Finnhub: last 4 quarters against estimates, and insider buys and sales over 90 days (open-market buys are the signal). ApeWisdom: Reddit mention rank and 24-hour change, hourly, no key (Reddit's own API is closed to new apps since Oct 31, 2026) | Free |
| Short interest | FINRA consolidated short interest, daily check, published twice a month. Blocks shorts at 5+ days to cover. May need a free FINRA "Public" API credential (`FINRA_CLIENT_ID`, `FINRA_CLIENT_SECRET`) | Free |
| Move before the open | Each candidate's move split at the 9:30 open, from Alpaca's snapshot: how much came overnight and pre-market (the main exchanges trade overnight since Dec 6, 2026) and how much since. Uses the IEX opening price, close to but not exactly the official open | Free |
| Code and deploys | GitHub `admrbsn/Lunch-Money`, Cloudflare Workers Builds | Free |

## What the backtests said

Four rounds, twelve ideas, one pass. Full numbers in [`backtest-results.md`](backtest-results.md).

| Round | Tested | Result |
|---|---|---|
| v1 | Pullback, fade, driver lag on 6 sector ETFs | All fail |
| v2 | Wider stop, deeper dips, market filter, sector momentum | Weak or fail |
| v3 | Following gaps on 58 stocks; rule C on 14 new ETFs | Gaps fail. **Rule C passes** (t-stat 2.81, 512 trades) |
| Intraday | Fading stretches from VWAP; opening-range breakouts | Fail and flat |

The lesson: buying dips in uptrends has a small edge on broad ETFs. Shorting rallies, following gaps, and day-trading patterns did not survive costs. That is why the effort moved to context.

## Safety rules

- The bot is off unless `BOT_ENABLED` is `"true"`. Tests always run with it off.
- Every order passes the guardrails first. A refused order is logged with the reason.
- Any error means "don't trade on this pass" and a Telegram message.
- Claude only sees the context packet: no account details, no keys. Its answer must fit a fixed form, and anything malformed becomes "no bet".
- A monthly spending guard on Claude ($20) and a daily cap on news alerts (12).
- **Real money only behind tested rules, enforced in code.** `TESTED_SLEEVES` in `src/lib/rules.ts` lists the rule sets that passed a backtest (today: the ETF dip rule only). In live mode every other rule set, and Claude's news bets, run as **shadow bets**: recorded at the market price, closed by the same exit rules, scored on the dashboard, never sent to the broker.
- **Live mode is held to the ramp stage** (stage 1: $100 bets, 2 open). The settings can make it smaller, never bigger.
- **Stops are held at Alpaca too** (`broker_stops`, on). Each open trade gets a stop order every morning, so a stop fires even if the bot or Cloudflare is down. Before any other exit the bot cancels that stop and waits for Alpaca to confirm, so the same shares are never sold twice. If Alpaca refuses a stop, the bot's own stop check still applies.
- Keys live in Worker secrets, never in the repo or in chat.

## What's next

| | |
|---|---|
| Soon | Loosen the watchlist if headlines rarely match. What an 8-K actually says (needs SEC's own feed). Expert sources |
| After a few weeks of calls | Weekly review: which kinds of context predicted anything. Tune candidate ranking |
| Until about Dec 30 | Paper scale-up for learning: 16 open (was 10) and 5 rule bets a day per rule (was 3), same $100 bet. Back to 10 and 3 after. Live mode ignores both |
| At 40+ closed trades (early January) | Compare paper results to the backtest. Decide on real money: live at stage 1 with the ETF dip rule only, everything else as shadow bets. Each other rule set moves to real money only after its own 20-bet review |
| Once shorts have a few weeks of results | Puts instead of shorts: when Claude calls a stock down and it can't be shorted (over $150 a share, hard to borrow), buy a put instead. Its own sleeve, switch and score, paper only |
| Parked | Kalshi, a second broker |

## Decisions on record

- Risk filters (Dec 16, 2026): at most 3 open bets per group of stocks that move together (`src/lib/sectors.ts`, setting `max_per_sector`). No shorts at 5+ days to cover (FINRA) or in a stock in Reddit's top 25 or with mentions tripling in a day (ApeWisdom). Claude also sees insider buying and Reddit chatter, the latter as a risk warning only. SEC 8-K details held back: they need a contact email on every request and the files can be large for the free plan's CPU limit.

- Getting ready for real money (Dec 16, 2026), after 19 closed paper bets (+$24.46, 15 won): four safety fixes before any live trade (tested rules only, stage limits, stops at Alpaca, shadow bets), and three changes to Claude's bets. **Volatility-aware stops:** two of its first four bets were stopped out by ordinary swings, so the stop now sits at least 1.5 times the stock's typical daily range away (up to 8%) and the bet shrinks so a stop-out still costs at most $5. **Its own record:** every call now shows Claude its hit rate, its picks against its passes, and its latest bets. **Earnings surprises:** each stock's last four quarters against estimates, for post-earnings drift. Rule C itself is unchanged: it is the tested rule.

- Alpaca over Robinhood and others: official API, free paper trading, built-in news.
- ETFs for the rule, individual stocks for the news bets.
- Paper before real money, with a 40-trade bar, not a time limit.
- Claude's paper bets execute automatically. Real-money bets will need a fresh decision.
- Pace: a trade or two a day across both kinds of bet.
- Intraday timing is not used. Both intraday rules failed their backtest.
- Shares only for now, no options (Dec 3, 2026). At $100 a bet, options mean cheap short-dated contracts that lose to time decay, wide spreads and the price drop after news. No backtest is possible without paid option history. The one fit kept for later: puts in place of shorts.
