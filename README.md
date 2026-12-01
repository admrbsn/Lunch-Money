# Lunch Money

A small-bets trading bot experiment. Many small directional bets across six sector ETFs, with hard risk limits and a human in the approval seat.

- Full plan and strategy: `docs/plan.md` (live doc: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu)
- Dashboard: `dashboard/index.html` (open it in a browser; sample data for now)
- Dashboard design canvas: https://claude.ai/artifact/D5BphCnAUXuWXWDzSghUuU
- Plan summary: `PLAN.md`
- Setup checklist: `docs/SETUP.md`
- News and data sources: `config/sources.json`
- Keyword watchlist: `config/watchlist.json`

## Run it locally

Needs Node 22 or newer.

```
npm install
npm run dev
```

Then open http://localhost:8787. The dashboard is served by the Worker, backed by a local
database that `npm run dev` creates on first run. Most numbers are still sample data, but the
Pause button is real: it saves to the database and the bot's scheduled job respects it.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the Worker, local database, and dashboard at localhost:8787 |
| `npm run tick` | Fires the every-minute job once, without waiting (dev must be running) |
| `npm test` | Runs the tests inside the real Workers runtime |
| `npm run typecheck` | Regenerates types from `wrangler.jsonc` and type-checks |

Local runs are paper mode only. No broker or Telegram calls exist yet.

## Layout

| Path | What's there |
|---|---|
| `src/index.ts` | The Worker: dashboard API and the scheduled job |
| `src/lib/sizing.ts` | Bet sizing from risk per bet and stop distance |
| `src/lib/watchlist.ts` | Headline keyword filter |
| `src/lib/ramp.ts` | The three ramp stages |
| `migrations/` | Database tables |
| `dashboard/` | The dashboard page |
| `config/watchlist.json` | Keywords the filter uses |
| `config/sources.json` | Feeds, expert sources, and number alerts (URLs filled in as each is verified) |
| `docs/plan.md` | The full plan and strategy |
| `docs/SETUP.md` | Account setup checklist |
| `test/` | Tests |

## Stack

Cloudflare Worker + D1 (free tier), Alpaca (broker), Telegram (alerts and approvals), Claude API (daily brief).

## Secrets

Never commit keys. Copy `.dev.vars.example` to `.dev.vars` for local dev, and use `npx wrangler secret put <NAME>` in production.

## Status

Local dev environment and skeleton in place. Next: Alpaca paper client and Telegram alerts.
