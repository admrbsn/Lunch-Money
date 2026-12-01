# Lunch Money: Plan

> Source of truth is the doc: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu
> Revised Nov 30. Key changes from the notes below: fund ~$2,500 so shorting works,
> six ETFs (JETS, XLE, XOP, ITB, KRE, XRT), five small-bet sleeves at ~$10 risk each,
> decisions once a day on daily bars, drawdown limits instead of a daily profit target,
> a backtest gate before the dashboard, and a $5/month cap on the Claude brief.

Small-stakes experiment. Budget $500 to $1,000, target ~$10/day.

## Stack (~$0/month)

| Piece | Choice | Why |
|---|---|---|
| Broker | Alpaca | Official API built for bots, free paper trading, commission-free stocks/ETFs, crypto too |
| Runtime | Cloudflare Worker (personal account) | Cron trigger every minute, TypeScript, free tier |
| Storage | Cloudflare D1 | Settings, trades, daily P&L, event log |
| Alerts + approvals | Telegram bot | Free push alerts with Approve / Reject buttons |
| Backup alerts | Email via Cloudflare Email Routing | Daily summary to my own address |
| Dashboard | Static page served by the same Worker | Protected by Cloudflare Access (free) |

Plan B runtime: Oracle Cloud Always Free VM if we ever need a long-running process.

## Rules context

- FINRA's pattern day trader rule ($25k minimum) was replaced in June 2026.
- Margin still needs $2,000 equity, so at this size it's a cash account:
  stock sale proceeds settle next business day (T+1).
- Crypto: no settlement wait, 24/7, but has trading fees.

## Accounts to set up

- [ ] Alpaca: sign up, generate PAPER API keys (don't fund live yet)
- [ ] Cloudflare: personal account, free Workers plan, install `wrangler`
- [ ] Telegram: create bot via @BotFather (bot token), message it to get chat ID
- [ ] GitHub: private repo
- [ ] Optional: Anthropic API key with a monthly spend cap

Secrets never go in the repo. Local dev uses `.dev.vars` (gitignored);
production uses `wrangler secret put <NAME>`.

## Dashboard controls

- Paper / live toggle
- Total budget, max position size
- Daily profit target (stop for the day when hit)
- Daily loss limit (auto kill switch)
- Max trades per day
- Approval threshold ($ amount that requires Telegram approval)
- Allowed symbols, strategy parameters
- Pause button

## Phases

1. Skeleton: cron Worker, D1 schema, Alpaca client, Telegram alerts. Paper only.
2. Guardrails: loss kill switch, approval threshold, size/count caps,
   stale-data check, error alerts. Treat any DB/API failure as "don't trade."
3. Dashboard: controls above, P&L chart, trade log.
4. Strategy: 1 or 2 simple rules, backtest on historical bars, paper trade 2 to 4 weeks.
5. Live: small allocation, guardrails on, compare live vs paper.

## Cost estimate (Cloudflare free tier)

| Resource | Expected use | Free limit |
|---|---|---|
| Worker requests | ~1,500/day (1-min cron 24/7 + dashboard + Telegram) | 100,000/day |
| D1 rows written | ~5,000 to 10,000/day | 100,000/day |
| D1 rows read | ~50,000 to 100,000/day | 5,000,000/day |
| D1 storage | a few MB | 5 GB |
| Cron triggers | 1 | 5 per account |

If we outgrow it: Workers Paid is $5/month.
