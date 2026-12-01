---
name: Nav
status: beta
summary: "The side column: logo, section links, the mode indicator, and Pause. No panel behind it."
implementation: dashboard/components.css
classes: [lm-nav, lm-nav-link]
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
  - Putting a card or panel background behind the nav
examples:
  - dashboard/index.html
related: [button, segmented]
---

# Nav

On a narrow screen the nav wraps to the top and the cards follow below, with full 44px links
for fingers. From 840px wide it sits beside the cards, sticks to the top while the page
scrolls (and scrolls inside itself on a short window), and its links pack tighter at 36px.

The SAMPLE DATA label shows only on the sample preview. The live page shows no label: real
data is the normal case.
