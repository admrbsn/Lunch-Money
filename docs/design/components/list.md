---
name: List
status: proposed
summary: "Rows of entries inside a card: the bot log, the calendar, the news. Scrolls inside the card when long."
implementation: dashboard/components.css
classes: [lm-scroll, lm-row, lm-meta, lm-log-row, lm-log-tag, lm-log-text, lm-log-when]
tokens: [--line-row, --line-strong, --fs-body, --fs-label, --font-mono, --text-body, --text-muted, --color-info]
usage: '<div class="lm-scroll" tabindex="0" role="region" aria-label="Bot log"><div class="lm-row">One entry</div></div>'
use_when: A card shows a run of similar entries, newest or soonest first.
avoid_when: Entries have columns to compare (use table).
variants:
  log: "lm-row lm-log-row: a filled tag (lm-log-tag), then the time on its own small line (lm-meta lm-log-when) and the text (lm-log-text)."
  meta: "lm-meta is the small mono line for times, tickers and tags."
a11y:
  scroll: A scrolling list has tabindex 0, role region and a name, so a keyboard can reach and scroll it.
  redraw: The page redraws every minute. data-scroll on the list keeps its scroll position across redraws.
  known_gaps:
    - A redraw moves keyboard focus off the list.
prohibited:
  - A bottom border on the last row, or a top border on the first
  - Setting line-height on a row by hand (lm-row sets 1.5)
  - A list taller than 440px that does not scroll
examples:
  - dashboard/index.html
  - dashboard/log.html
related: [card, table, chip]
---

# List

Rows are divided by a line above every row but the first, with 12px of space either side.
Text in a row is body size at 1.5 line height; the meta line is the small mono size.

The tag at the left of a log row is the one place a filled pill is used. Its fill says how
serious the entry is: neutral, orange for a warning, pink for an error.
