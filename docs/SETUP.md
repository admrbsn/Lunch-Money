# Setup checklist

Steps 1 to 6 are account setup. Step 7 only happens after the backtest and paper gates pass.
Keys never go in chat or the repo: local dev uses `.dev.vars`, production uses `npx wrangler secret put`.

## 1. GitHub

- [x] Private repo `admrbsn/Lunch-Money`
- [x] `~/Sites/lunch-money` linked to it

## 2. Alpaca (paper)

- [ ] Sign up at alpaca.markets and turn on two-factor login
- [ ] In the paper dashboard, generate an API key and secret
- [ ] Put both in `.dev.vars`
- [ ] Confirm they work: `npm run dev`, then open http://localhost:8787/api/check/alpaca

## 3. Cloudflare (personal account, not Tribute's)

- [ ] Create the account on the free Workers plan
- [ ] `npx wrangler login`
- [ ] `npx wrangler d1 create lunch-money`, then paste the database ID into `wrangler.jsonc`
- [ ] `npx wrangler d1 migrations apply lunch-money --remote`
- [ ] `npm run deploy`, and note the workers.dev URL
- [ ] Zero Trust > Access: add an application covering the dashboard, allowing only my email.
      Leave the Telegram webhook path outside it. The free plan may ask for a card on file.
- [ ] Optional: Email Routing for the daily summary (needs a domain on this account)

## 4. Telegram

- [ ] Message @BotFather, send `/newbot`, save the bot token
- [ ] Put the token in `.dev.vars` as `TELEGRAM_BOT_TOKEN`
- [ ] Send the new bot any message, then open http://localhost:8787/api/check/telegram to get the chat ID
- [ ] Put the chat ID in `.dev.vars`, restart, and reload that page for a test message
- [ ] Point the bot's webhook at the Worker URL with a secret token

## 5. Data and AI keys

- [ ] Anthropic Console: API key with a $5 monthly spend limit (billed separately from a Claude subscription)
- [ ] FRED API key (free)
- [ ] EIA API key (free)
- [ ] Google Alerts for the top event phrases, "Deliver to: RSS feed"; paste the feed URLs into `config/sources.json`

## 6. Secrets into Cloudflare

- [ ] `npx wrangler secret put <NAME>` for every name in `.dev.vars.example`

## 7. Going live (after the gates)

- [ ] Complete Alpaca's brokerage application (identity check)
- [ ] Link a bank account and transfer $2,500
- [ ] Confirm shorting shows as enabled once the deposit settles
- [ ] Generate live API keys and replace the two Alpaca secrets
- [ ] Set the dashboard to live, ramp stage 1
