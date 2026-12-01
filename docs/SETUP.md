# Setup checklist

Current as of Dec 1, 2026. Steps 1 to 6 are done. Step 7 only happens after the paper gate.
Keys never go in chat or the repo: local dev uses `.dev.vars`, production uses `npx wrangler secret put`.

## 1. GitHub

- [x] Private repo `admrbsn/Lunch-Money`
- [x] `~/Sites/lunch-money` linked to it
- [x] Cloudflare Workers Builds connected: merging to `main` deploys

## 2. Alpaca (paper)

- [x] Signed up
- [ ] Two-factor login turned on
- [x] Paper API key and secret generated, in `.dev.vars` and in Worker secrets
- [x] Confirmed working at `/api/check/alpaca`

## 3. Cloudflare (personal account, not Tribute's)

- [x] Account on the free Workers plan, email verified
- [x] `npx wrangler login`
- [x] D1 database `lunch-money` created, ID in `wrangler.jsonc`
- [x] Deployed to `https://lunch-money.admrbsn.workers.dev`
- [x] Cloudflare Access on all traffic: only members of the Cloudflare account can open it
- [x] Preview URLs off

## 4. Telegram

- [x] Bot created with @BotFather (`@adams_lunch_money_bot`)
- [x] Token and chat ID in `.dev.vars` and in Worker secrets
- [x] Confirmed working at `/api/check/telegram`
- [x] Buttons and commands work by the bot asking Telegram each minute. No webhook, nothing to set up

## 5. Data and AI keys

- [x] Claude Console organization linked to the Max plan's monthly API credit
- [x] `ANTHROPIC_API_KEY` (auto-reload off, so the card is never charged)
- [x] `FINNHUB_API_KEY`: earnings dates
- [x] `FRED_API_KEY`: economic releases
- [ ] `EIA_API_KEY`: not used yet

## 6. Secrets in Cloudflare

- [x] `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY`
- [x] `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- [x] `ANTHROPIC_API_KEY`, `FINNHUB_API_KEY`, `FRED_API_KEY`

## 7. Going live (after 40+ closed paper trades are reviewed)

- [ ] Complete Alpaca's brokerage application (identity check)
- [ ] Link a bank account and transfer a few hundred dollars (the bot is long only, so the old $2,500 figure for shorting no longer applies)
- [ ] Generate live API keys and replace the two Alpaca secrets
- [ ] Set `starting_capital_cents` to the real deposit
- [ ] A pull request that sets `MODE="live"` and `ALLOW_LIVE="true"`
