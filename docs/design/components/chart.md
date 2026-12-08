---
name: Chart
status: beta
summary: A small inline SVG drawn from the bot's own numbers.
implementation: dashboard/index.html
classes: [lm-chart-hover, lm-chart-hover__line, lm-chart-hover__dot, lm-chart-hover__tip]
tokens: [--color-gain, --color-loss, --color-info, --surface-raised, --line-strong]
usage: '<svg viewBox="0 0 1200 240" role="img" aria-label="Book value: up $16.70 over the last month"><polyline stroke="{{up}}" points="{{eqLine}}"></polyline></svg>'
use_when: A trend or a split that a number alone cannot show.
avoid_when: Fewer than three points (say it in words). Anything that needs axes people will read values off (link to the data).
variants:
  kind: "Line with area (book value), drop from peak, daily bars, donut (where the money is)."
  color: "Gain green for the bot's line and up bars, loss pink for drawdown and down bars, info teal for a second series."
  hover: "The book chart has one point per trading day. Hovering a day shows a guide, a dot, the running total and what that day added. Notes flip to the left past the middle."
  scale: "Money charts always include $0, drawn as a labeled solid line, with gridlines on round dollar amounts, so a small move never looks like a cliff and above or below the start is plain."
  scope: "Every number says what period it covers: today, since start, or this range."
  open_bets: "Open bets are never drawn like closed ones: a dashed tail on a line, a hatched bar for a day still in progress. Green or pink by their sign at current prices."
a11y:
  name: role="img" and an aria-label on every chart.
  text: The headline value is always also written as text beside the chart.
  known_gaps:
    - The aria-labels are fixed sentences and do not yet say the live value.
    - The daily bars and the weekly win bars are built from divs, not SVG.
prohibited:
  - A chart drawn from sample numbers on the live page
  - A hex color in an SVG attribute (use a token)
  - More than two series on one chart
examples:
  - dashboard/index.html
related: [stat, card]
---

# Chart

Charts are plain SVG built in `liveVals()`, with no chart library. When there is no data, a
chart shows a flat line and says so in words. It never invents a shape.
