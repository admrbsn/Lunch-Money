---
name: Table
status: beta
summary: Rows of the same kind of thing, such as bets.
implementation: dashboard/components.css
classes: []
tokens: [--font-mono, --fs-label, --fs-body, --text-muted, --line-row]
usage: '<div style="overflow-x: auto"><table><thead><tr><th>Symbol</th>…</tr></thead><tbody>…</tbody></table></div>'
use_when: Several items with the same columns that a person compares down the page.
avoid_when: Two or three label and value pairs (use plain rows). One item.
variants:
  cell: "Numbers and tickers take lm-mono. The last numeric column is right-aligned."
a11y:
  headers: A real <table> with <th> in a <thead>.
  scroll: The table sits in an overflow-x wrapper, so on a phone the table scrolls and the page does not.
  known_gaps:
    - Column headers have no scope attribute.
prohibited:
  - A grid of divs standing in for a table
  - A table wider than its card with no scroll wrapper
examples:
  - dashboard/index.html
  - dashboard/backtest.html
related: [chip, button]
---

# Table

Tables are styled by element, not by class: any `<table>` on a page that loads
`components.css` gets the look. Keep a row to one line; if a cell needs a sentence, the data
wants a different shape.
