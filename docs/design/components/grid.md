---
name: Grid
status: proposed
summary: "Six shared columns for every row of cards, so card edges line up down the page."
implementation: dashboard/components.css
classes: [lm-grid, lm-span-2, lm-span-3, lm-span-4]
tokens: [--gap]
usage: '<section class="lm-grid"><div class="lm-card lm-span-4">Chart</div><div class="lm-card lm-span-2">Stats</div></section>'
use_when: A row holds more than one card.
avoid_when: A single full-width card (a plain lm-card section needs no grid).
variants:
  span: "lm-span-2 is a third, lm-span-3 is half, lm-span-4 is two thirds. A row's spans add up to six."
a11y:
  order: Cards read in source order at every width.
  known_gaps: []
prohibited:
  - Sizing a card in a row with flex or a fixed width
  - A row whose spans do not add up to six
examples:
  - dashboard/index.html
related: [card]
---

# Grid

Under 1100px every card takes the full width and the row stacks. From 1100px up, rows use
thirds, halves and two thirds of the same six columns, so the right edge of a two-thirds card
always meets the left edge of the third card in the row above.
