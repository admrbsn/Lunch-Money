---
name: Chip
status: beta
summary: A small pill that states a status in one or two words.
implementation: dashboard/components.css
classes: [lm-chip]
tokens: [--font-mono, --fs-label, --line-control, --text-body, --radius-pill]
usage: '<span class="lm-chip" style="border-color: var(--color-gain); color: var(--color-gain)">RUNNING</span>'
use_when: A state that is one of a few known values (running, paused, on, long, earnings).
avoid_when: Something the person can click (use button). A number (use stat or a mono value).
variants:
  tone: "Neutral by default. Set border-color and color together to a role token: --color-gain, --color-loss, --color-warn, --color-info."
a11y:
  meaning: The word carries the meaning. Color only repeats it.
  known_gaps: []
prohibited:
  - A chip whose meaning depends on its color alone
  - A filled chip in the page chrome (filled pills are for the bot log's event tags only)
examples:
  - dashboard/index.html
related: [button, label]
---

# Chip

A chip is not a button and never looks like one: outline only, no hover state. Keep the text
to two words, uppercase.
