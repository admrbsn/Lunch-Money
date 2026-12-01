---
name: Card
status: beta
summary: The panel every piece of the dashboard sits in, and the smaller well for a card inside a card.
implementation: dashboard/components.css
classes: [lm-card, lm-card--glow, lm-well, lm-title]
tokens: [--surface-card-top, --surface-card-bottom, --surface-well, --line-card, --radius-card, --radius-well, --pad-card, --shadow-card, --fs-title]
usage: '<section class="lm-card" style="flex: 1 1 300px"><h2 class="lm-title">Title</h2>…</section>'
use_when: Any group of related numbers or controls that deserves a title.
avoid_when: A single value inside an existing card (use stat or a plain row). A card inside a card (use lm-well, one level deep only).
variants:
  size: "Set by the flex basis in the style attribute: 260px, 300px, 520px. Nothing else about a card varies."
  well: "lm-well: a quieter panel for repeated items inside a card."
  glow: "lm-card--glow: a soft yellow glow in the corner. One card per page, for the number that matters most."
a11y:
  heading: Each card starts with an h2.lm-title, so the page has a usable outline.
  known_gaps: []
prohibited:
  - A hand-built panel (its own gradient, border and radius) in a style attribute
  - A well inside a well
  - Changing a card's background to carry meaning; use a chip or a colored number
examples:
  - dashboard/index.html
related: [stat, chip, label]
---

# Card

A card is a column with a 16px gap. Put a title first, then the content. Cards sit in a
wrapping flex row with `gap: var(--gap)`; each one says how wide it wants to be with its flex
basis, and the row does the rest. That is what makes the page work at 390px with no special
rules.

The win-rate card is `lm-card--glow`. That is the one decorated card, and one is enough.
