# Product

What Lunch Money is and who it is for. Design direction is in [DESIGN.md](DESIGN.md); the
trading plan is in [docs/plan.md](docs/plan.md).

## Platform

Web. One dashboard, served by the same Cloudflare Worker that runs the bot, behind a login.
Telegram for alerts and quick controls.

## Users

One person: Adam, the owner. He checks it a few times a day, often from a phone, usually
for under a minute. He is a designer and engineer, not a professional trader.

## What he comes to do

1. **See if it is working.** Is the bot running, when did it last check in, did anything
   break.
2. **See how it is doing.** Today, in total, and against the 40-bet bar for real money.
3. **Understand a bet.** Why it was bought, where the stop is, how it is going.
4. **See Claude's call** and whether its calls have been any good.
5. **Change a limit or stop the bot**, rarely, and safely.

## What it must never do

- Show a made-up number as if it were real.
- Let a stray click sell a position or switch to real money.
- Hide an error. If the bot failed at something, the log says so in plain words.

## Tone

A fun experiment with money that can be lost. Confident about what it knows, plain about
what it does not. Never salesy about returns: one rule out of twelve passed its backtest,
and the page should feel like it knows that.
