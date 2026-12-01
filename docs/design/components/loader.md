---
name: Loader
status: proposed
summary: "A pixel loading bar, centered on the page, shown while the first numbers arrive."
implementation: dashboard/components.css
classes: [lm-loader, lm-loader__bar, lm-loader__fill, lm-loader__text]
tokens: [--color-action, --text-muted, --font-stat]
usage: '<div class="lm-loader" role="status"><div class="lm-loader__bar" aria-hidden="true"><div class="lm-loader__fill"></div></div><div class="lm-loader__text">Loading</div></div>'
use_when: The whole page is waiting for its first data.
avoid_when: A refresh of data already on screen (swap it in quietly). One card waiting (say so in words inside the card).
a11y:
  status: The wrapper has role status, so the word Loading is announced. The bar and the dots are hidden from screen readers.
  motion: The bar fills in 16 steps over one second. With reduced motion set, it is shown full and still.
  known_gaps:
    - The bar shows time passing, not real progress.
prohibited:
  - Showing the loader for longer than the data takes, beyond its one-second fill
  - A spinner, or any other loading style
  - Pink or green in the loader (those mean loss and gain)
examples:
  - dashboard/index.html
related: [stat]
---

# Loader

An outlined box that fills with sixteen yellow blocks, with LOADING in the pixel font under
it. It is drawn in CSS, with no image. It stays up for at least 1.1 seconds on the first load
so the fill can finish, then the dashboard replaces it.
