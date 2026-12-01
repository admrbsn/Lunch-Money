# Lunch Money

A small-bets trading bot experiment. It makes many small directional bets across six sector ETFs, long and short, with hard risk limits and a human in the approval seat.

It's a fun experiment with money I can afford to lose, not an income plan. Nothing here is investment advice.

## Status

**Phase 1, in progress.** The local dev environment, database tables, bet sizing, and headline filter are built and tested. The bot cannot place a trade yet: there are no broker, Telegram, or Claude calls.

| Phase | What | State |
|---|---|---|
| 1 | Skeleton: Worker, database, Alpaca paper client, Telegram alerts | In progress |
| 2 | Guardrails: risk sizing, loss limits, kill switch, approvals | Sizing done |
| 3 | Backtest gate: no edge on held-back data means stop or rethink | Not started |
| 4 | Dashboard on real data | Design done, sample data |
| 5 | Paper trade 2 to 4 weeks | Not started |
| 6 | Live at ramp stage 1 | Not started |
| 7 | Review after 40+ closed trades or 3 months | Not started |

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
| `npm run deploy` | Deploys to Cloudflare (not set up yet, see `docs/SETUP.md`) |

Local runs are paper mode only.

### What works today

- The dashboard loads, on sample data.
- The **Pause** button is real: it saves to the database, logs the change, and the scheduled job respects it.
- `GET /api/health`, `GET /api/state`, `POST /api/pause`.
- `GET /api/check/alpaca`: confirms your Alpaca paper keys work (account, market clock, news) without showing them.
- `GET /api/check/telegram`: walks Telegram setup (token, chat ID, test message) without showing the token.
- The scheduled job records a heartbeat each minute.

## How it works

One Cloudflare Worker does everything, on the free tier.

| Piece | Role |
|---|---|
| Worker | Daily trading rules, minute-by-minute guardrails, receives Telegram approval taps |
| D1 database | Settings, trades, briefs, headlines, events, settings history |
| Dashboard | Static page served by the Worker, behind Cloudflare Access in production |
| Alpaca | Broker (paper and live), prices, orders, news |
| Claude API | One daily brief and one weekly review, capped at $5 a month |
| Telegram | Trade alerts, approve or reject taps |

**The daily loop:** code polls free news and data feeds and filters them by keyword (no AI). Before the open, Claude writes a brief that can only reduce risk. After the close, the rules decide on daily prices, and orders go in the next morning as limit orders. Every minute during market hours, guardrails check stops and limits.

## Strategy in one page

**Universe:** JETS, XLE, XOP (oil), ITB, KRE (interest rates), XRT (consumer).

**Five rule sets ("sleeves")**

| # | Sleeve | The bet | Direction |
|---|---|---|---|
| 1 | Pullback | ETF in an uptrend dips about 3 days: buy the bounce | Long |
| 2 | Fade | ETF in a downtrend rallies about 3 days: short it | Short |
| 3 | Driver lag | Crude moves hard, airlines haven't reacted: trade JETS the other way | Either |
| 4 | Earnings drift | Follow a sector leader's earnings gap the next day, half size | Either |
| 5 | Claude side bets | News-driven ideas, $150 cap, 2 a week, approved in Telegram | Either |

Every position has a stop, a target, and a 5-day time limit. Thresholds are placeholders until the backtest sets them. A sleeve that is net negative after 20 trades gets switched off.

**Money and limits**

- $2,500 in the account, held as cash (shorting needs $2,000 equity). No borrowed money.
- Ramp, changed by hand, never by the bot:

  | Stage | Per bet | Max open | Risk per bet |
  |---|---|---|---|
  | 1 | $100 | 2 | $4 |
  | 2 | $175 | 3 | $7 |
  | 3 | $250 | 4 | $10 |

- Weekly loss limit $60. Kill switch at $300 below peak. No new shorts under $2,100 equity.

**Claude's role:** a daily brief that returns OK, reduce size, or stand aside per ETF. It can veto or shrink a rule-based trade but never start one. Its calls are graded against a shadow book of what the rules alone would have done.

**Scorecard:** beat buy-and-hold of the same ETFs, and beat cash, after all costs including Claude tokens.

## Safety rules the code follows

- Paper mode until the backtest and paper gates pass.
- Limit orders only.
- Any database, data, or API error means "don't trade," and gets logged.
- No trading on stale data.
- The brief's output is a fixed form, so news text can't steer the bot.
- The bot never changes its own rules or ramp stage. A human approves every change.
- Money is stored in cents, as integers.

## Project layout

| Path | What's there |
|---|---|
| `src/index.ts` | The Worker: dashboard API and the scheduled job |
| `src/lib/sizing.ts` | Bet sizing from risk per bet and stop distance |
| `src/lib/watchlist.ts` | Headline keyword filter |
| `src/lib/alpaca.ts` | Alpaca client (read-only so far) and the keys check |
| `src/lib/telegram.ts` | Telegram client and the setup check |
| `src/lib/ramp.ts` | The three ramp stages |
| `src/lib/db.ts` | Settings, settings history, and event log helpers |
| `migrations/` | Database tables and default settings |
| `dashboard/index.html` | The dashboard: one file, one template, a tiny renderer |
| `config/watchlist.json` | 271 keyword phrases in five groups, plus a mute list |
| `config/sources.json` | Feeds, expert sources, and number alerts (links filled in as each is verified) |
| `test/` | Tests for sizing, the headline filter, and the Worker |
| `docs/plan.md` | The full plan and strategy |
| `docs/SETUP.md` | Account setup checklist |
| `PLAN.md` | One-page plan summary |
| `wrangler.jsonc` | Worker config: database, schedule, static files |

## Secrets

Never commit keys, and never paste them into chat or issues.

- **Local:** copy `.dev.vars.example` to `.dev.vars` and fill it in. `.dev.vars` is gitignored.
- **Production:** `npx wrangler secret put <NAME>` for each name in `.dev.vars.example`.

Use Alpaca **paper** keys until the go-live gates pass.

## Docs

- Full plan and strategy: [`docs/plan.md`](docs/plan.md)
- Setup checklist: [`docs/SETUP.md`](docs/SETUP.md)
- Live plan doc (source of truth for decisions): https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu
- Dashboard design canvas: https://claude.ai/artifact/D5BphCnAUXuWXWDzSghUuU

## Tech

TypeScript, Cloudflare Workers and D1, Wrangler, Vitest with `@cloudflare/vitest-plugin`, Node 22, npm.
