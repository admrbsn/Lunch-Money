---
name: Label
status: beta
summary: The small uppercase mono caption above a value, and the mono class for numbers and tickers.
implementation: dashboard/components.css
classes: [lm-label, lm-mono]
tokens: [--font-mono, --fs-label, --text-muted]
usage: '<div class="lm-label">Win rate</div>'
use_when: Naming a value (label). Any number, price, percentage or ticker symbol (mono).
avoid_when: A sentence or a card title (those are sans; use lm-title for titles).
a11y:
  contrast: "--text-muted on a card passes 4.5:1."
  known_gaps:
    - Labels are 10.5px. They are legible but small; do not put anything essential only in a label.
prohibited:
  - Writing the font family by hand in a style attribute
  - Uppercase mono for a full sentence
examples:
  - dashboard/index.html
related: [stat, chip]
---

# Label

Two families do all the work. Mono is for things you compare (numbers, tickers) and for
labels. Sans is for things you read (sentences, titles). If you are unsure, ask whether the
eye will scan it in a column: if yes, mono.
