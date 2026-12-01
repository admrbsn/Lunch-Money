---
name: Lunch Money
description: Design direction for the Lunch Money dashboard. Principles and brand essentials. Token values live in design/tokens.json, not here.
---

# Lunch Money design

This file sets direction. It does not hold token values or component lists. Code owns
values ([design/tokens.json](design/tokens.json)). Contracts own components
([docs/design/components/](docs/design/components/)). [PRODUCT.md](PRODUCT.md) owns who this
is for and why.

## The idea

A trading bot is serious. This one is also a sandwich full of money. The dashboard holds
both: the numbers are exact and honest, and the personality comes from the logo's colors
and a dry line of copy here and there. Retro in color, modern in layout. Never a casino.

## Principles

1. **Honest numbers.** Every number comes from the bot's own data. With no data, say so in
   words or show two dashes. Never a sample value on the live page, never a zero that reads
   as a result.
2. **Color means something.** Green is a gain. Pink is a loss or a stop. Yellow is the
   thing to click. Teal is supporting data. Orange is a warning. A color is never used for
   decoration in a place where it could be read as one of those.
3. **Reuse before you build.** Use a documented component first. If none fits, write a
   `status: proposed` contract and ask. Do not hand-build a second version.
4. **Phone first.** The bot gets checked from a phone. Every view works at 390px wide with
   no sideways scroll of the page. Cards wrap; tables scroll inside their card.
5. **Money moves on purpose.** Anything that sells a position or changes a limit takes a
   deliberate step: two clicks, or a form with Save. Real-money mode is never a click.
6. **Plain panels.** A card is one flat fill, a step lighter than the page, with 4px
   corners and no outline. Never a gradient, glow, inner highlight, soft drop shadow, or a
   colored edge (a top border or left stripe): those read as generated. The logo and the
   pixel numbers carry the personality.
7. **Quiet.** Nothing bounces, flashes or counts up. A loss is stated plainly, not
   dramatized.
8. **Accessible by default.** Every control is a real button with a name. Charts have a
   text name and the headline value is also written as text. Color is never the only cue.

## Brand essentials

**Logo.** The sandwich mark with no background, at the top of the nav, cropped to the art.
In this version the triangle behind the sandwich is pink, so the brand's main color still
shows without the pink tile. The pink tile version (teal triangle) is the tab icon only. Do
not recolor or restyle either beyond that.

**Color.** Seven colors, all from the logo, plus shades of its charcoal for surfaces. See
[docs/design/tokens.md](docs/design/tokens.md).

**Type.** Geist Pixel for numbers at 20px and up: the headline number on a card and the
mid-size figures. Geist Mono, its sibling, for small things only: labels, tickers, table
figures, times. Instrument Sans for sentences and titles. No fourth family.

**Voice.** Short, plain, a little dry. Say what happened and what it leaves out ("Closed
today +$0.00, open bets +$1.52 at current prices."). Controls say what they do ("Pause
bot", "Save changes"). No em dashes. No exclamation marks. No hype words about returns.

## Brief checklist

Before handing UI work back:

- `npm run check:system` passes.
- Looked at it in a browser at 1440px and 390px.
- Every state has a look: no data, loading, error, and the normal case.
- Keyboard can reach and use every control.
- Listed anything not verified.
