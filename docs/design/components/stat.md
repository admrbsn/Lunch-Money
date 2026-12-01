---
name: Stat
status: beta
summary: The one big number on a card.
implementation: dashboard/components.css
classes: [lm-stat, lm-stat--small, lm-stat-point, lm-stat-unit]
tokens: [--font-stat, --fs-stat, --color-gain, --color-loss, --text-dim]
usage: '<div class="lm-label">Account</div><div class="lm-stat">$2,523<span style="color: var(--text-dim)"><span class="lm-stat-point">.</span>10</span></div>'
use_when: The single most important number on a card. One per card.
avoid_when: A second number on the same card (use a mono value at 24px or smaller). A count that needs no emphasis.
variants:
  tone: "Neutral for a balance. --color-gain or --color-loss for a result, chosen by its sign."
  cents: "Dim the part after the decimal point so the dollars read first."
  small: "lm-stat--small (30px) for the one case of a second headline number on a card: the bet size."
  unit: "Put a percent sign or other unit in lm-stat-unit. Doto draws % like an X, so units are set small in the mono font."
  point: "Wrap the decimal point in lm-stat-point. The stat font (Doto) draws a period as a small cross that reads like a plus sign, so the class draws one square dot and keeps the real character for copying and screen readers."
a11y:
  sign: A result always shows its plus or minus sign. Color is never the only cue.
  empty: With no data, show two dashes, never a zero that looks like a result.
  known_gaps: []
prohibited:
  - Two stats on one card
  - The stat font anywhere else (tables, labels, small numbers stay in the mono font)
  - A bare period or percent sign inside a stat
  - A number that animates or counts up
  - A made-up number when there is no data
examples:
  - dashboard/index.html
related: [label, card]
---

# Stat

A stat sits under a label and above one line of plain words that says what the number means
or what it leaves out ("Closed today +$0.00, open bets +$1.52 at current prices.").
