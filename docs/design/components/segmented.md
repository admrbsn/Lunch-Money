---
name: Segmented choice
status: beta
summary: A row of options where exactly one is on, for switching a view or a range.
implementation: dashboard/components.css
classes: [lm-seg-group, lm-seg, lm-seg--mono, lm-seg--chip]
tokens: [--surface-inset, --surface-raised, --line-card, --color-action, --text-on-accent, --radius-pill]
usage: '<div class="lm-seg-group"><button class="lm-seg" aria-pressed="true">Open (2)</button><button class="lm-seg" aria-pressed="false">Closed (19)</button></div>'
use_when: Two to five views of the same data (open or closed, 1W to ALL).
avoid_when: An action (use button). An on/off setting (use a checkbox in a field). More than five options.
variants:
  kind:
    - "lm-seg: words. The selected one is raised."
    - "lm-seg lm-seg--mono: short codes like 1W. The selected one is yellow."
a11y:
  state: aria-pressed on every option says which is on. The look is driven by that attribute, so the two cannot disagree.
  element: Real <button> elements, reachable by keyboard.
  known_gaps:
    - No arrow-key movement between options; Tab reaches each one.
prohibited:
  - Styling the selected option with inline colors instead of aria-pressed
  - Using it to trigger an action
examples:
  - dashboard/index.html
related: [button]
---

# Segmented choice

The mode indicator in the nav (PAPER, LIVE) looks similar but is not this component: it is
not clickable, on purpose. Going to real money is a config change, not a click.
