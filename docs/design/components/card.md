---
name: Card
status: beta
summary: The panel every piece of the dashboard sits in, and the smaller well for a card inside a card.
implementation: dashboard/components.css
classes: [lm-card, lm-card--glow, lm-well, lm-title]
tokens: [--surface-card-bottom, --surface-well, --line-card, --radius-card, --radius-well, --pad-card, --shadow-card, --fs-title]
usage: '<div class="lm-card lm-span-2"><h2 class="lm-title">Title</h2>…</div>'
use_when: Any group of related numbers or controls that deserves a title.
avoid_when: A single value inside an existing card (use stat or a plain row). A card inside a card (use lm-well, one level deep only).
variants:
  size: "Set by its span on the grid (see grid). Nothing else about a card varies."
  look: "Flat: one fill, a hairline border, 10px corners. No gradient, no inner highlight, no drop shadow."
  well: "lm-well: a quieter panel for repeated items inside a card."
  glow: "lm-card--glow: a yellow top edge. One card per page, for the number that matters most. (The name is from an earlier look.)"
a11y:
  heading: Each card starts with an h2.lm-title, so the page has a usable outline.
  known_gaps: []
prohibited:
  - A hand-built panel (its own fill, border and radius) in a style attribute
  - A gradient, glow, inner highlight or drop shadow on a card
  - Corners rounder than the radius tokens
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
