---
name: Button
status: beta
summary: Something the person can press. Yellow for the main action, outline for the rest, pink for stopping or selling.
implementation: dashboard/components.css
classes: [lm-btn, lm-btn--primary, lm-btn--danger, lm-btn--danger-quiet, lm-btn--small]
tokens: [--color-action, --color-loss, --text-on-accent, --line-control, --control-height, --radius-control]
usage: '<button class="lm-btn lm-btn--primary" onClick="{{save}}">Save changes</button>'
use_when: An action. One primary button per view.
avoid_when: Choosing between views or ranges (use segmented). Showing a state (use chip). Going somewhere (use a link).
variants:
  kind:
    - "lm-btn: quiet outline. Cancel, secondary actions."
    - "lm-btn--primary: yellow fill. The one main action."
    - "lm-btn--danger-quiet: pink outline. Pause, and the second click of Sell."
    - "lm-btn--danger: pink fill. Only for Reset kill switch."
  size: "lm-btn--small (32px) only inside a table row."
a11y:
  element: A real <button>. Never a div or a link with a click handler.
  name: Visible text that says what happens ("Save changes", "Pause bot"). Never "Submit" or "OK".
  target: 44px tall, except lm-btn--small inside a table row.
  focus: The shared teal focus ring. Do not remove it.
  known_gaps:
    - lm-btn--small is 32px tall, under the 44px target.
prohibited:
  - Two primary buttons in one view
  - A button that moves real money or sells a position on a single click (Sell takes two)
  - Green as a button color (green means a gain, not "go")
examples:
  - dashboard/index.html
related: [segmented, chip]
---

# Button

Yellow is the only "click me" color. Green and pink already mean gain and loss, so a green
button would read as a result and a pink one as a warning. Pink buttons are kept for the
actions that stop or sell.

Anything that cannot be undone asks twice: Sell turns into "Confirm sell" on the first click.
