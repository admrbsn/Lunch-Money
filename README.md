# Lunch Money

A small-bets trading bot experiment. At its core it is a context engine: it gathers why a stock is moving (news, calendar, how it behaved before), makes a call, and keeps an honest score. A simple tested rule runs underneath as the baseline. Hard risk limits throughout.

It's a fun experiment with money I can afford to lose, not an income plan. Nothing here is investment advice.

## Status

**Four rounds of backtests, one pass.** Twelve ideas were tested, on daily prices back to 2016 and 5-minute prices back to 2024. One passed: buying 3-day dips in an uptrend, with a market filter and no tight stop ("rule C"), on 14 broad sector and index ETFs. Its edge is thin (about +0.25% a trade) and about half of it comes from one ETF, so it has earned paper trading, not real money. Everything else failed or came out flat, including following gaps on 58 individual stocks and both day-trading rules. See [`docs/backtest-results.md`](docs/backtest-results.md).

The deployed bot is **on, in paper mode**, since Dec 1, 2026. It runs rule C on 20 ETFs, polls news, keeps a calendar, and makes Claude's daily call on 151 stocks, all against the Alpaca paper account. It cannot touch real money without two more config changes (see the switches).

| Phase | What | State |
|---|---|---|
| 1 | Skeleton: Worker, database, Alpaca client, Telegram alerts | Done |
| 2 | Guardrails: master switch, entry and exit checks, kill switch, sizing | Done; every order passes them |
| 3 | Backtest gate | Four rounds on Nov 30, 2026: **rule C passes on broad ETFs**, everything else fails or is flat |
| 4 | Dashboard on real data | Done. Open positions are not priced on the page yet |
| 5 | Paper trade until 40+ closed trades | Running since Dec 1, 2026 |
| 5b | Context engine: news, calendar, history lookup, Claude's daily call, scoring | Running since Dec 1, 2026 |
| 6 | Real money, small | Needs 40+ closed paper trades, reviewed against the backtest |
| 7 | Weekly review of which context predicted anything | Not built |

## Run it locally

Needs **Node 22.12 or newer**. The repo has an `.nvmrc`, so with nvm:

```
nvm install 22   # first time only
nvm use
npm install
npm run dev
```

Then open http://localhost:8787.

The first run asks to apply a database migration. Say yes: it creates the tables in a local SQLite file under `.wrangler/`, which is not in git. Delete `.wrangler/` any time to reset to an empty database.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the Worker, local database, and dashboard at localhost:8787 |
| `npm run tick` | Fires the every-minute job once, without waiting (dev must be running) |
| `npm test` | Runs the tests inside the real Workers runtime |
| `npm run typecheck` | Regenerates types from `wrangler.jsonc` and type-checks |
| `npm run db:migrate` | Applies database migrations to the local database |
| `npm run deploy` | Deploys by hand. Normally merging to `main` deploys (see Deploying) |

Local runs are paper mode only.

### What works today

- The dashboard loads, on sample data, and shows whether the bot is switched off, paused, or running.
- The **Pause** button is real: it saves to the database, sends a Telegram alert, and the scheduled job respects it.
- **Edit settings** on the dashboard changes bet size, limits, and which kinds of bet are on. Each change is checked against hard bounds, saved to the history, and sent to Telegram.
- Each open position has a **Sell** button (two clicks, so a stray click sells nothing).
- `GET /api/health`, `GET /api/state`, `POST /api/pause`, `POST /api/kill-switch/reset`.
- `GET /api/check/alpaca`: confirms your Alpaca paper keys work (account, market clock, news) without showing them.
- `GET /api/check/telegram`: walks Telegram setup (token, chat ID, test message) without showing the token.
- **The backtest:** open http://localhost:8787/backtest.html. It pulls about ten years of daily prices with your Alpaca keys and judges each rule set. It only runs locally.
- The scheduled job records a heartbeat each minute. When switched on, it also tracks the book and the kill switch, runs the paper trading engine, and polls news every 10 minutes.

### What the bot does when switched on

Once a minute, while the market is open:

1. **Checks orders it already sent.** Fills become open trades (Telegram alert). An order still unfilled after 5 minutes is cancelled.
2. **Checks every open trade's stop**, and sells near the close on the 10th trading day.
3. **From 15 minutes after the open, scans the 20 ETFs** (five per minute). If SPY is above its 200-day average and an ETF is in an uptrend with three down closes in a row, it buys $100 of it. If a held ETF closed back above its 5-day average yesterday, it sells.

Every buy passes the guardrails first: allowed symbol, at most 10 open, at most 3 new a day per kind of bet, weekly loss limit, fresh data, and all the switches. A refused buy is written to the event log with the reason.

Every 10 minutes, around the clock, it pulls new headlines from Alpaca for about 160 company tickers (in two groups, taking turns), runs them through the keyword watchlist (plain code, no AI cost), stores the matches, and sends the important ones to Telegram (at most 12 a day).

### The context engine: Claude's daily call

This is the point of the project. A price rule can't see why a stock is moving. The context engine gathers that, asks Claude for a call, and keeps an honest score.

Each market day, starting 15 minutes after the open:

1. **Grade.** Earlier calls are scored against what the price did: same day, then 1, 3, and 5 trading days on.
2. **Pick candidates.** Up to eight of the 151 watched stocks (`WATCHED` in `src/lib/rules.ts`): any with a watchlist headline since yesterday afternoon, plus the biggest movers of 2% or more today.
3. **Build context,** one stock a minute:
   - *How it behaved before:* past days with a similar move, and what the stock did over the next 1, 3, and 5 days (`src/lib/history.ts`, plain arithmetic).
   - *The news:* its latest headlines.
   - *The calendar:* its earnings date and any big economic release in the next week.
   - *The trend:* above or below its 50 and 200-day averages, and how far off its high.
4. **Ask Claude once.** It must give a direction and confidence for every candidate, and may pick up to three to buy (`news_bets_per_day`). The limit is a ceiling: "no bet" is expected on many days.
5. **Act.** Each pick becomes a $100 paper buy with a 5% stop, held 1 to 5 days as Claude chose. It passes the same guardrails as every other order.
6. **Tell you.** One Telegram message with the call, the thesis, what would prove it wrong, and the view on each stock.

Every view is recorded, picked or not, so the score answers two questions: do the picks beat the stocks it passed on, and does it call direction right more often than not. The dashboard shows both, plus the month's cost.

Guardrails on Claude itself: it only sees the packet (no account details, no keys), its answer must fit a fixed form, anything malformed becomes "no bet", and a monthly spending guard (`claude_budget_cents`, default $20) stops the calls when reached. One call costs a few cents. Rule C and news bets each have their own daily allowance (3 a day each), with at most 10 positions open in total.

#### The exit plan on Claude's bets

Every pick Claude makes carries its whole plan, set before the bet:

- **Target:** how far the price should move its way (1% to 15%) before the bot takes the win.
- **Stop:** how far against it shows the thesis was wrong (1.5% to 5%, never looser than 5%).
- **Last day:** out at the close of day 1 to 5 if neither price is reached.

The bot checks the target and the stop every minute while the market is open and closes the moment either is reached, so a bet can be over within the hour. Claude is told to prefer a modest target that is likely to be hit in a day or two. Numbers outside the bounds are pulled back in by code.

Rule C trades have no target. Their planned exit is the bounce (the close back over the 5-day average), which is what the backtest tested.

A pick needs a confidence of 3 or more out of 5. A weaker view is recorded and scored like any other, but nothing is bought on it.

#### Midday looks

After the morning call, the bot keeps watching. Every five minutes it checks the 151 watched stocks for three things (`src/lib/midday.ts`):

- a new alert-level headline
- a sudden move: 2% or more inside about 15 minutes
- a big move on the day (4% or more than the S&P 500's own move) in a stock Claude has not looked at yet

A headline or a sudden move starts a look at once. A big move on its own waits until 45 minutes after the last look, and whatever else crossed the line in the meantime goes into the same look. A look is up to three stocks, the same context packet as the morning, one request to Claude, told what set it off. Picks pass the same guardrails and count against the same daily news-bet limit.

A trigger never buys anything by itself. It only decides when Claude is asked. Looks are capped at 5 a day (`midday_looks_per_day`, 0 to 5, on the settings form). The last two are kept for headlines and sudden moves: a big move on its own can use at most three. A trigger that arrives after the cap is written to the bot log as "not looked at" with what set it off, so the triggers can be tuned from what they would have caught. Each stock sets off one trigger a day, and no look starts after 3:30 PM Eastern.

**Names.** The app and Telegram use plain names: **Dip buys** (ETFs, stocks) and **Rally shorts** are the price rules, and **Claude's call** is the news bet. "Rule C" is the lab name for the dip rule: it was the third of three versions (A, B, C) in the second round of backtests, and the one that passed. The code, sleeves (`rule_c`, `rule_c_stocks`, `rule_c_short`) and backtest write-ups keep that name.

#### Rule C on individual stocks, and its mirror

Two more mechanical rules run on the 151 watched stocks. Both went on paper on Dec 1, 2026 **before any backtest of them was run**, by Adam's call. They are experiments: their paper results are the test. Each has its own sleeve, switch and score, so they never mix with rule C on ETFs, which did pass its backtest.

- **Rule C on stocks** (`rule_c_stocks`): rule C unchanged. Stock in an uptrend, three down closes, market in an uptrend: buy.
- **Rule C mirror** (`rule_c_short`): stock in a downtrend, three up closes, market in a downtrend: short. It needs the Shorting switch on as well as its own.

Both use rule C's exits: an 8% stop, out once the close crosses back over the 5-day average, or after 10 days. Each rule may open up to "Rule bets a day" (3) a day. The daily scan now covers the 20 ETFs and then the 151 stocks, five a minute, starting at a different stock each day so the same names are not always first in line. `npm run dev` and `/backtest.html?rules=v4` runs the backtest of both whenever you want the numbers.

#### Candle buys

Added Dec 9, 2026, on paper and **before its backtest was run**, by Adam's call: the experiment is whether candlestick patterns, which many chart traders swear by, predict anything. Its paper results are the test, and it has its own sleeve (`candles`) and switch (Candle buys).

- **Buy when:** after a pullback (the day before closed below the close 5 days earlier), the day forms a **hammer** (small body at the top of the range, lower wick at least twice the body and at least half the range, almost no upper wick) or a **bullish engulfing** pair (a green day whose body covers the red day before). The stock must be above its 200-day average and the market in an uptrend.
- **Exits:** rule C's: 8% stop, out once the close is back over the 5-day average, or after 10 days.
- **Covers** the same 171 symbols the scan reads. It looks last, so a stock another rule is already buying isn't bought twice.
- **Backtest:** version 5 (`/backtest.html?rules=v5`, run locally with `npm run dev`) tests each pattern alone, the live rule, and rule C dips that end in a hammer against plain rule C dips. Four results, so the bar is a t-stat of 2.7. Definitions are in `src/lib/rules.ts` (`RULES_V5`), written before the test.

#### Shorting

Off by default. The Shorting switch on the settings form (`shorts_on`) lets Claude bet on a stock falling as well as rising. Rule C never shorts.

A short sells first and buys back later, so everything runs the other way: the stop sits 5% above the entry, and it wins when the price falls. Before any short the bot checks, on top of the usual guardrails:

- the switch is on
- the Alpaca account has at least $2,100 of equity (Alpaca needs $2,000 to short)
- Alpaca lists the stock as shortable and easy to borrow

Shorts are whole shares, so the size is the nearest whole number of shares to the bet size. A stock where one share costs more than 1.5 times the bet size is refused. With $100 bets that rules out anything over $150 a share.

Two risks a long does not have: a short's loss is not capped (a stock can gap up overnight past the stop, and the stop is only checked while the market is open), and paper trading fills shorts more easily than a real market would.

Planned for later, once shorts have a few weeks of results: when Claude calls a stock down and it can't be shorted, buy a put instead. The loss is capped at what the put cost. Not built yet. Alpaca paper accounts already allow options.

#### Chart readings

Each packet carries a few textbook chart readings by name (`src/lib/technicals.ts`): the 50 and 200-day moving averages and any golden or death cross, RSI, Bollinger Bands, MACD, 20-day breakout levels (Donchian channel), and the 52-week range. Claude may cite them. It is told they describe where the price sits and are not forecasts, because rules built on signals like these mostly failed our own backtests, and that the stock's own history after similar moves outranks a textbook reading.

The one known gap between paper and the backtest: the backtest buys at the open, the bot buys about 15 minutes later.

## Controlling it from Telegram

The bot asks Telegram for new messages once a minute. It never accepts incoming calls, so nothing about it is reachable from the internet and the login wall has no hole. The trade-off: a tap takes effect within about a minute. Only the configured chat is obeyed.

| Say or tap | What happens |
|---|---|
| `/status` | State, book value, open positions, with Pause or Resume and Positions buttons |
| `/positions` | What it holds, with a Sell button for each |
| `/pause`, `/resume` | Stop or allow new bets |
| **Sell** (under a buy alert) | Sells that position on the next pass |
| **Reset kill switch** (under the kill switch alert) | Resets it. The bot stays paused until you resume |
| **Approve** / **Skip** | Only when "Approve news bets" is on: each of Claude's picks waits up to 90 minutes for your tap |

## The switches

There are four, from broadest to narrowest. The bot acts only when all of them allow it.

| Switch | Where | Default | What it does |
|---|---|---|---|
| `BOT_ENABLED` | `wrangler.jsonc` vars, or `.dev.vars` locally | `false` | Master switch. While off, the job only records a heartbeat. A fresh deploy is always off. |
| Pause | Dashboard button (database) | not paused | Stops new trades. Open positions keep their stops and exits. |
| Kill switch | Trips itself (database) | not tripped | Trips when the book falls $300 below its peak. Stops new trades (open positions still exit by their rules). Stays tripped until a human resets it, and the bot stays paused after the reset. |
| `MODE` + `ALLOW_LIVE` | `wrangler.jsonc` vars | `paper`, `false` | Real money needs **both** `MODE="live"` and `ALLOW_LIVE="true"`. Anything else is paper. |

To let the local bot run its checks and send alerts, set `BOT_ENABLED=true` in `.dev.vars` and restart.

In paper mode Alpaca hands out $100,000. The bot ignores that balance and keeps score against its own $2,500 book, so paper results look like live ones would.

## How it works

One Cloudflare Worker does everything, on the free plan.

| Piece | Role |
|---|---|
| Worker | Runs every minute: orders, exits, the daily scan, the daily call, the news poll, the calendar |
| D1 database | Settings, trades, calls and their scores, headlines, calendar, events |
| Dashboard | Static page served by the Worker, behind Cloudflare Access |
| Alpaca | Broker (paper and live), prices, orders, news |
| Claude API | The morning call, plus up to 5 midday looks a day |
| Finnhub, FRED | Earnings dates and economic releases. Also the market backdrop (yields, VIX, crude, the dollar, credit), a second news source, and SEC filings for the day's candidates |
| Telegram | Alerts for fills, exits, the daily call, important headlines, and errors |

## Strategy in one page

The full plan is in [`docs/plan.md`](docs/plan.md).

**Two kinds of bet**

| | Rule C | News bets |
|---|---|---|
| What | Buy 3-day dips in an uptrend, while the broad market is in an uptrend too | Claude's daily call from news, calendar, and price history |
| On | 20 broad ETFs | 151 watched stocks |
| Size | $100 | $100 |
| Exit | Close back above the 5-day average, an 8% stop, or 10 trading days | A 5% stop, or 1 to 5 days as Claude chose |
| A day | Up to 3 | Up to 3 |
| Why | The one backtested rule that passed | The point of the project, tested forward on paper |

**Limits**

- The bot's book is $2,500 (pretend, while on paper). At most 10 positions open.
- Weekly loss limit $60. Kill switch at $300 below peak.
- Long only unless the Shorting switch is on (then news bets may be shorts). Limit orders only.

**Scorecard:** do Claude's picks beat the stocks it passed on, does it call direction right, and does the whole thing beat rule C alone after costs.

**Before real money:** 40+ closed paper trades, reviewed against the backtest.

## Safety rules the code follows

- Switched off by default. Paper mode until the backtest and paper gates pass.
- Limit orders only.
- Any database, data, or API error means "don't trade," and gets logged.
- No trading on stale data.
- The brief's output is a fixed form, so news text can't steer the bot.
- The bot never changes its own rules or ramp stage. A human approves every change.
- **Real money only behind tested rules, enforced in code.** `TESTED_SLEEVES` in `src/lib/rules.ts` lists the rule sets that passed a backtest (today: the ETF dip rule only). In live mode every other rule set, and Claude's news bets, run as **shadow bets**: recorded at the market price, closed by the same exit rules, scored on the dashboard, never sent to the broker.
- **Risk filters on every bet, real or shadow:** at most 3 open per group of stocks that move together (Max open per sector), no shorts in crowded shorts (5+ days to cover, from FINRA) or in stocks Reddit is piling into (ApeWisdom's top 25, or mentions tripling in a day). Missing data never blocks a bet.
- **Live mode is held to the ramp stage** (stage 1: $100 bets, 2 open). The settings can make it smaller, never bigger.
- **Stops are held at Alpaca too** (`broker_stops`, on). Each open trade gets a stop order every morning, so a stop fires even if the bot or Cloudflare is down. Before any other exit the bot cancels that stop and waits for Alpaca to confirm, so the same shares are never sold twice. If Alpaca refuses a stop, the bot's own stop check still applies.
- Money is stored in cents, as integers.

## Project layout

| Path | What's there |
|---|---|
| `src/index.ts` | The Worker: dashboard API and the scheduled job |
| `src/lib/switches.ts` | The on/off switches |
| `src/lib/engine.ts` | The paper trading engine: order tracking, exits, the daily scan, entries |
| `src/lib/call.ts` | Claude's daily call: grade, pick candidates, build context, ask, act |
| `src/lib/midday.ts` | Midday looks: triggers, the daily cap, and the look itself |
| `src/lib/technicals.ts` | Textbook chart readings for the packet |
| `src/lib/history.ts` | "How it behaved before": what a stock did after similar moves |
| `src/lib/claude.ts` | The request to Claude and the checks on its answer |
| `src/lib/calendar.ts` | Earnings dates (Finnhub), economic releases (FRED), Fed days (`config/fomc.json`) |
| `src/lib/drivers.ts` | Number feeds from FRED: the market backdrop |
| `src/lib/finnhub.ts` | Second news source and SEC filings for the day's candidates |
| `src/lib/news.ts` | News poll: Alpaca headlines through the watchlist filter, stored and alerted |
| `src/lib/time.ts` | Eastern time helpers |
| `dashboard/lunch-money.svg` | The logo. The dashboard's colors are taken from it |
| `src/lib/controls.ts` | What a human can change: editable settings and their bounds, pause, reset, sell by hand |
| `src/lib/telegram-control.ts` | Telegram commands and button taps |
| `src/lib/guardrails.ts` | Every reason the bot must not act: entry checks, exit checks, kill switch |
| `src/lib/rules.ts` | The trading rules, shared by the backtest and the live bot |
| `src/lib/backtest.ts`, `backtest-report.ts` | Daily backtest engine and reports |
| `src/lib/intraday.ts` | Day-trading rules and their backtest, on 5-minute bars |
| `src/lib/notify.ts` | Telegram alerts that never break the job that raised them |
| `src/lib/sizing.ts` | Bet sizing from risk per bet and stop distance |
| `src/lib/watchlist.ts` | Headline keyword filter |
| `src/lib/alpaca.ts` | Alpaca client: account, clock, news, daily bars, limit orders, keys check |
| `src/lib/telegram.ts` | Telegram client and the setup check |
| `src/lib/ramp.ts` | The three ramp stages |
| `src/lib/db.ts` | Settings, settings history, and event log helpers |
| `migrations/` | Database tables and default settings |
| `dashboard/index.html` | The dashboard: one file, one template, a tiny renderer |
| `dashboard/backtest.html` | The backtest report page |
| `dashboard/log.html`, `dashboard/log.js` | The full bot log with filters, and how one log entry reads (shared with the dashboard card) |
| `dashboard/icons.svg` | Icons, from Untitled UI's free set |
| `config/watchlist.json` | 271 keyword phrases in five groups, plus a mute list |
| `config/sources.json` | Feeds, expert sources, and number alerts (links filled in as each is verified) |
| `test/` | Tests for sizing, the headline filter, and the Worker |
| `docs/plan.md` | The full plan and strategy |
| `docs/backtest-results.md` | What the backtest found |
| `docs/SETUP.md` | Account setup checklist |
| `PLAN.md` | One-page plan summary |
| `wrangler.jsonc` | Worker config: database, schedule, static files |

## Deploying

It runs at `https://lunch-money.admrbsn.workers.dev`, behind Cloudflare Access (only members of the Cloudflare account can open it).

**Merging to `main` deploys it.** Cloudflare Workers Builds watches the repo and runs:

```
npx wrangler d1 migrations apply lunch-money --remote && npx wrangler deploy
```

So the database and the code always update together. Work happens on a branch, goes through a pull request, and ships when merged. `npx wrangler deploy` from a laptop still works but should be the exception.

What lives where:

| Thing | Where it is set | Changed by |
|---|---|---|
| `MODE`, `BOT_ENABLED`, `ALLOW_LIVE` | `wrangler.jsonc` | A pull request. Do not edit these in the Cloudflare dashboard: the next deploy overwrites them. |
| API keys and tokens | Worker secrets | `npx wrangler secret put <NAME>`, or the dashboard. They survive every deploy. |
| Limits and settings (max open, loss limits, pause) | The database | The dashboard, or a migration |

The deployed bot has been paper trading since Dec 1, 2026 (`BOT_ENABLED` is `"true"` in `wrangler.jsonc`). To switch it off, set it back to `"false"` in a pull request, or press Pause on the dashboard for a quick stop. Local dev stays off through `BOT_ENABLED=false` in `.dev.vars`.

## Secrets

Never commit keys, and never paste them into chat or issues.

- **Local:** copy `.dev.vars.example` to `.dev.vars` and fill it in. `.dev.vars` is gitignored.
- **Production:** `npx wrangler secret put <NAME>` for each name in `.dev.vars.example`.

Use Alpaca **paper** keys until the go-live gates pass.

## Docs

- Full plan and strategy: [`docs/plan.md`](docs/plan.md)
- Backtest results: [`docs/backtest-results.md`](docs/backtest-results.md)
- Setup checklist: [`docs/SETUP.md`](docs/SETUP.md)
- Live plan doc (source of truth for decisions): https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu
- Design system: [`DESIGN.md`](DESIGN.md) (direction), [`docs/design/README.md`](docs/design/README.md) (which doc to read), tokens in [`design/tokens.json`](design/tokens.json). Run `npm run check:system` before handing UI work back; `npm run check` runs everything.
- Agent rules: [`AGENTS.md`](AGENTS.md)
- Dashboard design canvas: https://claude.ai/artifact/D5BphCnAUXuWXWDzSghUuU

## Tech

TypeScript, Cloudflare Workers and D1, Wrangler, Vitest with `@cloudflare/vitest-plugin`, Node 22, npm.
