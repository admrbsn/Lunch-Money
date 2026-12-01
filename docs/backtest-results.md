# Backtest results

Run on Nov 30, 2026 at commit `41c09ff`, from `http://localhost:8787/backtest.html`.

**Verdict: all three tested sleeves fail the gate.** On the held-back period (2022 onward) each one lost money after costs. Buying and holding the same six ETFs made about 9.5% a year over the same period.

## Setup

- Daily bars, Jan 4 2016 to Nov 30 2026, Alpaca SIP feed, adjusted for splits and dividends. 2,743 bars per symbol.
- Rules as written in `src/lib/rules.ts`, fixed before the test was run.
- In sample: trades entered before 2022-01-01. Held back: 2022-01-01 onward.
- $250 per bet, 5 basis points cost per side, signal at the close, entry at the next open.
- Gate: 30+ held-back trades, a positive average after costs, and a t-stat of 2 or more.

## Results

| Sleeve | Period | Trades | Win rate | Avg win | Avg loss | Avg per trade | t-stat | Total $ | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| 1. Pullback (long) | In sample | 239 | 68% | +2.07% | -2.63% | +0.555% | 3.2 | +331.63 | |
| | Held back | 256 | 54% | +1.85% | -2.51% | -0.144% | -0.87 | -92.15 | **Fail** |
| 2. Fade (short) | In sample | 202 | 50% | +2.24% | -2.82% | -0.314% | -1.52 | -158.60 | |
| | Held back | 138 | 48% | +2.01% | -2.77% | -0.480% | -2.02 | -165.75 | **Fail** |
| 3. Driver lag (JETS) | In sample | 116 | 43% | +2.96% | -3.12% | -0.498% | -1.62 | -144.32 | |
| | Held back | 68 | 50% | +2.83% | -3.18% | -0.176% | -0.42 | -29.90 | **Fail** |
| All together, max 4 open | In sample | 539 | 56% | +2.25% | -2.85% | +0.008% | 0.06 | +10.52 | |
| | Held back | 455 | 52% | +2.05% | -2.71% | -0.251% | -1.89 | -285.45 | |

Held back, all sleeves together: about -$58 a year, or -5.8% a year on the $1,000 that can be in the market.
Buy and hold of the six ETFs with the same money: +9.5% a year, about +$95.

Profit by year, all sleeves together: 2016 +21, 2017 -28, 2018 -55, 2019 -93, 2020 -22, 2021 +165, 2022 +38, 2023 -12, 2024 -39, 2025 -95, 2026 -156.

## What this says

- **Pullback looked real in sample and vanished out of sample.** A t-stat of 3.2 before 2022, then a small loss after. This is the textbook case for why the held-back split exists.
- **Fade and driver lag lost in both periods.** There was never an edge there to lose.
- **The shape is the problem.** Winners average about 2% and losers about 2.6%, so a 52 to 54% win rate isn't enough. The bounce exit takes profits quickly while the stop lets losses run to 3.5%.
- **Not tested:** sleeve 4 (earnings drift) and sleeve 5 (Claude side bets). There is no earnings-date or news history here to test them on. They can only be judged going forward, on paper.

## What it does not say

It doesn't say no rule could work, and it doesn't say these would lose live. It says these specific rules, as written, show no evidence of an edge. Any new rule picked after reading this page has seen the held-back data, so it has to earn trust on fresh data: paper trading going forward.

## Caveats

- Shorts assume shares are always available to borrow, at no fee.
- Fills assume the opening price is obtainable. Real limit orders can miss.
- Costs are a flat 5 basis points per side.
- The max-open cap skips some trades, which shifts the combined line a little either way.

---

# Version 2 results

Run on Nov 30, 2026 at commit `b082067`. Rules in `src/lib/rules.ts` under "Version 2", written before the test ran.

**Verdict: nothing passes.** Removing the tight stop moved the pullback rule from a small loss to roughly break-even, which fits the diagnosis, but break-even is not an edge. Every version made less than buy and hold on the same dollars.

Same data and split as version 1. Gate raised to a t-stat of 2.5 because four ideas were tested at once.

| Rule | Period | Trades | Win rate | Avg per trade | t-stat | Total $ | Verdict |
|---|---|---|---|---|---|---|---|
| A. Pullback, no tight stop ($125 bets) | In sample | 214 | 72% | +0.674% | 3.14 | +180.42 | |
| | Held back | 227 | 60% | +0.061% | 0.29 | +17.30 | Weak |
| B. Deeper dips only ($125 bets) | In sample | 112 | 78% | +1.125% | 2.98 | +157.48 | |
| | Held back | 122 | 58% | -0.502% | -1.34 | -76.54 | **Fail** |
| C. Pullback with a market filter ($125 bets) | In sample | 211 | 72% | +0.697% | 3.31 | +183.79 | |
| | Held back | 195 | 60% | +0.111% | 0.55 | +26.98 | Weak |
| D. Sector momentum ($250 bets) | In sample | 38 | 40% | +2.860% | 0.91 | +271.75 | |
| | Held back | 35 | 51% | +0.571% | 0.33 | +49.92 | Weak |

"Weak" means positive but statistically indistinguishable from zero.

Held back, dollars per year against buy and hold on the same average exposure:

| Rule | Bot, $ a year | Time in market | Buy and hold on the same dollars, $ a year |
|---|---|---|---|
| A | +3.52 | 14% | +9.93 |
| B | -15.58 | 8% | +5.49 |
| C | +5.49 | 12% | +8.79 |
| D | +10.16 | 91% | +43.13 |

## What this says

- **The same pattern, four more times.** Every dip-buying version looks excellent before 2022 (t-stats near 3) and close to nothing after. Either the effect faded in these ETFs or the earlier period flattered it. Both lead to the same decision.
- **The stop was a real problem, and fixing it wasn't enough.** A and C beat version 1 by about 0.2% a trade.
- **Deeper dips were worse, not better.** In 2022 onward, the big 3-day drops kept dropping.
- **Momentum made money but far less than just holding.** It picked energy in 2022, which helped, and lagged the rest of the time.
- **No sector stands out.** By-symbol results flip sign from rule to rule, which is what noise looks like.

## Decision

No more rule changes against this data. Two rounds have now looked at the 2022-onward period, and a third would be fitting rules to it. Anything further gets judged forward, on paper. No money goes live on any of these.

If one rule is carried into paper trading as the mechanical baseline, C is the least bad: positive, lowest drawdown ($65), and in the market only 12% of the time.

---

# Version 3 results

Run on Nov 30, 2026 at commit `9c570aa`. Rules and the stock list are in `src/lib/rules.ts` under "Version 3", written before the test ran. Both tests use symbols no earlier test touched: 58 individual stocks and 14 other ETFs.

**Verdict: one pass. Following gaps on individual stocks fails. Rule C, unchanged, passes on the 14 new ETFs.**

| Rule | Period | Trades | Win rate | Avg per trade | t-stat | Total $ | Verdict |
|---|---|---|---|---|---|---|---|
| E1. Event gap up, long ($100 bets, 58 stocks) | In sample | 468 | 45% | -0.354% | -0.93 | -165.54 | |
| | Held back | 279 | 47% | -0.177% | -0.57 | -49.35 | **Fail** |
| E2. Event gap down, short ($100 bets, 58 stocks) | In sample | 409 | 46% | +1.595% | 2.69 | +652.16 | |
| | Held back | 234 | 48% | -0.140% | -0.32 | -32.86 | **Fail** |
| F. Rule C on 14 other ETFs ($125 bets) | In sample | 589 | 70% | +0.175% | 1.89 | +129.02 | |
| | Held back | 512 | 63% | +0.254% | 2.81 | +162.34 | **Pass** |

Rule F, held back: about 104 trades a year, 1.9 positions open on average, +$33 a year at $125 a bet, worst drop $64. Buy and hold on the same average exposure made about $22 a year.

The 14 ETFs: XLU, XLP, XLV, XLK, XLF, XLI, XLY, XLB, XLRE, XLC, SPY, QQQ, IWM, SMH.

## What this says

- **Movement is not edge.** Individual stocks move far more than ETFs (winners and losers of 4 to 6% instead of 1 to 2%), but following a gap was a coin flip in both directions, minus costs.
- **Shorting gap-downs looked great before 2022 and did nothing after.** The same fade as every earlier rule.
- **Dip-buying works better on broad, steady ETFs than on the original six.** The same rule that was flat on oil, rates, and retail ETFs passed on index and sector funds. It was positive in both periods, which no other rule managed.

## Reasons not to get excited

- **About half the result is one ETF.** SMH (semiconductors) averaged +1.56% a trade across 44 trades during an exceptional run for chip stocks. Without it, the other 13 average roughly +0.13% a trade, which would not clear the bar on its own.
- **The edge is thin.** +0.25% a trade is about 32 cents on a $125 bet. If real costs are 10 basis points a side instead of 5, a third or more of it is gone.
- **Ten ideas have now been tested and one passed.** One pass in ten at this level is better than luck alone would usually give, but not by a wide margin.
- **It is one period.** 2022 onward was mostly a rising market, which is when buying dips works.
- **The gap rule's live version would also need a news headline.** That part could not be tested, so "gaps with news" is unproven, not disproven.

## Decision

Rule C on the wider ETF list earns a place in paper trading as the mechanical baseline. It has not earned real money: that needs 40+ paper trades that look like the backtest. Event gaps on stocks are dropped as a mechanical rule; news-driven trades continue only as Claude's paper side bets, where they can be judged forward.

---

# Intraday results

Run on Nov 30, 2026 at commit `5eb0546`, from `http://localhost:8787/backtest.html?rules=intraday`. Rules in `src/lib/intraday.ts`, written before any intraday data was looked at.

**Verdict: neither day-trading rule works. Fading stretches from the day's average price loses reliably. Opening range breakouts are a coin flip.**

5-minute bars, Jan 2 2024 to Nov 30 2026, 12 stocks (AAL, DAL, UAL, XOM, CVX, OXY, JPM, BAC, AMZN, NKE, TGT, HD). In sample before 2025-04-01, held back after. $100 bets. Costs: half a one-cent spread plus 1 basis point per side. Every position closed by 3:55 PM.

| Rule | Period | Trades | Win rate | Avg win | Avg loss | Avg per trade | t-stat | Total $ | Verdict |
|---|---|---|---|---|---|---|---|---|---|
| G. Fade a stretch from VWAP | In sample | 1,158 | 47% | +0.57% | -0.57% | -0.041% | -2.11 | -47.24 | |
| | Held back | 1,489 | 44% | +0.67% | -0.67% | -0.085% | -4.19 | -127.25 | **Fail** |
| G, buying dips only | Held back | 765 | 44% | +0.67% | -0.68% | -0.089% | -3.18 | -67.87 | (info) |
| G, selling pops only | Held back | 724 | 43% | +0.67% | -0.66% | -0.082% | -2.76 | -59.38 | (info) |
| H. Opening range breakout, busy opens | In sample | 406 | 40% | +0.93% | -0.88% | -0.156% | -2.69 | -63.51 | |
| | Held back | 574 | 44% | +1.29% | -0.99% | +0.011% | 0.16 | +6.42 | Weak |

Pace: G made about 3.6 trades a day across the 12 stocks, H about 1.4.

## What this says

- **Buying the dip and selling the pop within a day, by rule, is a losing coin flip.** Wins and losses are the same size (0.67%) and it wins 44% of the time. With nearly 1,500 trades, this is the most statistically certain result in the whole project, and it is negative.
- **Costs are most of it.** A round trip costs roughly 0.04 to 0.10% here, about the size of the average loss. Before costs the rule is close to zero. Day trading pays the spread many times a day for no edge.
- **Breakouts are no better.** Negative before April 2025, flat after.
- **The chart arrows are hindsight.** The rule did buy many dips near the low. It also bought the dips that kept falling, and there are slightly more of those.

## Decision

No mechanical intraday rule goes into the bot. The "stretch from VWAP" measure is kept only as a timing aid for Claude's news bets: when a stock already has a reason to move, prefer entering on a stretch rather than chasing. That is judged forward on paper, as its own scored line, capped at one a day.

## Running tally

Twelve ideas tested across four rounds. One pass (rule C on broad ETFs), three roughly flat, eight fails.
