---
name: Meter
status: beta
summary: A ticked bar showing progress toward a known total.
implementation: dashboard/components.css
classes: [lm-meter, lm-meter__fill]
tokens: [--line-card, --color-gain]
usage: '<div class="lm-meter" role="img" aria-label="3 of 40 bets"><div class="lm-meter__fill" style="width: 7.5%; --meter-color: var(--color-gain)"></div></div>'
use_when: Progress toward a fixed target (bets toward a review, a share of a total).
avoid_when: Comparing values against each other (use a plain bar list). A value with no fixed total.
variants:
  color: "Set --meter-color to a role token. Default is --color-gain."
  height: "14px by default. 10px or 12px inside a well, set in the style attribute."
a11y:
  name: The meter is decoration unless it has role="img" and an aria-label. The count is always also written next to it as text.
  known_gaps:
    - The meters inside rule cards and the exits list have no aria-label; the count beside them carries the meaning.
prohibited:
  - A meter with no number written next to it
examples:
  - dashboard/index.html
related: [stat]
---

# Meter

The ticks are the logo's zigzag in spirit: a little retro, never a smooth gradient bar.
