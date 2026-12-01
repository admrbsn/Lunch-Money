---
name: Field
status: beta
summary: One editable setting, with its label above and one line of help below.
implementation: dashboard/components.css
classes: [lm-input, lm-check]
tokens: [--surface-inset, --line-control, --text, --font-mono, --control-height, --color-action]
usage: '<label><span class="lm-label">Bet size</span><input class="lm-input" type="number" data-key="position_cents" min="10" max="500"><span>Dollars per bet.</span></label>'
use_when: A value the person can change, in the Edit settings form.
avoid_when: Showing a value that cannot be edited here (use a label and a mono value).
variants:
  kind:
    - "lm-input: a whole number. Money is typed in dollars with a $ in front of the box."
    - "lm-check: on or off."
a11y:
  label: The input sits inside its <label>, so the label names it and is clickable.
  bounds: min and max come from the server's limits, and the server checks them again. An out-of-range value is refused with a sentence that says the allowed range.
  size: 16px text, so a phone does not zoom on focus.
  known_gaps:
    - Errors appear in one line under the form, not next to the field that caused them.
prohibited:
  - A field with only a placeholder for a label
  - Trusting the browser's min and max; the server is the check
examples:
  - dashboard/index.html
related: [button, label]
---

# Field

Settings that can cost money are edited in a form with a Save button, never changed the
moment you type. Every saved change is written to the history and sent to Telegram.
