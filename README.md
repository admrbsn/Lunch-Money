# Lunch Money

A small-bets trading bot experiment. Many small directional bets across six sector ETFs, with hard risk limits and a human in the approval seat.

- Plan and strategy: https://claude.ai/artifact/G9Q1EHPUFJw6qqwrnsq9vu
- Dashboard: `dashboard/index.html` (open it in a browser; sample data for now)
- Dashboard design canvas: https://claude.ai/artifact/D5BphCnAUXuWXWDzSghUuU
- Plan summary: `PLAN.md`
- Keyword watchlist: `config/watchlist.json`

## Stack

Cloudflare Worker + D1 (free tier), Alpaca (broker), Telegram (alerts and approvals), Claude API (daily brief).

## Secrets

Never commit keys. Copy `.dev.vars.example` to `.dev.vars` for local dev, and use `npx wrangler secret put <NAME>` in production.

## Status

Planning done. Next: phase 1 skeleton (paper trading only).
