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
