---
name: Icon
status: proposed
summary: "A 16px line icon from the Untitled UI set, drawn in the text color."
implementation: dashboard/components.css
classes: [lm-icon, lm-icon-btn]
tokens: []
usage: '<svg class="lm-icon" aria-hidden="true"><use href="icons.svg#filter-lines"></use></svg>'
use_when: Beside a button or link label, to make its job quicker to spot (filter, go to, go back).
avoid_when: As decoration. As the only content of a control, except a close button (lm-icon-btn with an aria-label).
a11y:
  hidden: Every icon is aria-hidden. The words next to it carry the meaning.
  known_gaps: []
prohibited:
  - An icon with no text label beside it, unless it is an lm-icon-btn with an aria-label
  - Icons from another set, or drawn by hand
  - Coloring an icon green, pink or yellow apart from the text it sits in
examples:
  - dashboard/index.html
  - dashboard/log.html
related: [button]
---

# Icon

All icons live in one file, `dashboard/icons.svg`, one `<symbol>` each. They come from
[Untitled UI's free icons](https://www.untitledui.com/free-icons) (MIT). To add one, copy its
path from the `@untitledui/icons` package into a new symbol with the set's own name.

In the file now: `filter-lines`, `arrow-right`, `arrow-left`, `settings-04`, `x-close`.
