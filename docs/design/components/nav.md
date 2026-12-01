---
name: Nav
status: beta
summary: "The side panel: logo, section links, the mode indicator, and Pause."
implementation: dashboard/components.css
classes: [lm-nav-link]
tokens: [--surface-raised, --text, --control-height, --radius-control]
usage: '<a class="lm-nav-link" href="#bets">Bets</a>'
use_when: Jumping to a section of the dashboard, or to the backtest page.
avoid_when: An action (use button).
a11y:
  landmark: The links sit in a <nav aria-label="Sections">.
  current: The current page's link has aria-current="page"; the look comes from that attribute.
  logo: The logo is a link to the top with aria-label "Lunch Money" and the image has alt text.
  known_gaps:
    - aria-current does not move as you scroll; it always marks Overview.
prohibited:
  - The pink tile logo in the nav (it is the tab icon only; the nav uses the mark with no background)
  - Recoloring, cropping or restyling the logo
examples:
  - dashboard/index.html
related: [button, segmented]
---

# Nav

On a narrow screen the nav wraps to the top and the cards follow below. It needs no separate
mobile version.
