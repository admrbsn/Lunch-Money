---
name: Modal
status: proposed
summary: "A dialog over a blurred page, for a task that should be finished or cancelled before going on."
implementation: dashboard/components.css
classes: [lm-modal, lm-modal--in, lm-modal-close]
tokens: [--surface-card-top, --surface-card-bottom, --line-strong, --radius-card, --pad-card, --text]
usage: '<dialog class="lm-modal" aria-labelledby="edit-title"><h2 class="lm-title" id="edit-title">Edit settings</h2> ... </dialog>, opened with showModal()'
use_when: Editing settings, or any form whose changes are saved together.
avoid_when: Showing information only (use a card or a page). A yes or no on one action (use the two-click button).
a11y:
  element: "A native <dialog> opened with showModal(): focus stays inside, the page behind is inert, and Escape closes it."
  name: aria-labelledby points at the dialog's title.
  close: Escape, the Cancel button, the close button at the top right, or a click on the blurred area. All four cancel without saving.
  motion: It scales up slightly and fades in over 180ms when it opens. With reduced motion set, it just appears.
  known_gaps:
    - Focus does not return to the Edit settings button after closing, because the page is redrawn.
prohibited:
  - A modal with no close button at the top right
  - An opening animation longer than 200ms, or one that bounces
  - A div made to look like a dialog
  - Opening a modal from inside a modal
examples:
  - dashboard/index.html
related: [card, field, button]
---

# Modal

The page behind is dimmed and blurred (10px), so the dialog is the only thing in focus while
it is open. It is a flat card with a stronger border and the one drop shadow on the page. On a short window the
dialog scrolls inside itself and the page behind does not scroll.
