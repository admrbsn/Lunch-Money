# Design tokens

One source, one output.

| File | What it is |
|---|---|
| [`design/tokens.json`](../../design/tokens.json) | **The source.** Every token, grouped, with descriptions. Edit only this. |
| [`dashboard/tokens.css`](../../dashboard/tokens.css) | Generated. `:root` custom properties. Both pages link it. |

After editing the JSON, run `npm run design:tokens`. `npm run check:system` fails when the
CSS is out of date, when a page or `components.css` holds a raw hex color or font name, or
when anything uses a token that does not exist.

## Groups

| Group | Tokens | Use |
|---|---|---|
| Logo palette | `--lm-charcoal`, `--lm-pink`, `--lm-yellow`, `--lm-teal`, `--lm-green`, `--lm-orange`, `--lm-cream` | The logo's seven colors, unchanged. Reach for these only when you mean the brand color itself |
| Color roles | `--color-gain`, `--color-loss`, `--color-action`, `--color-info`, `--color-warn` | What a color means. Use these in UI |
| Surfaces | `--surface-inset`, `--surface-page`, `--surface-well`, `--surface-card-bottom`, `--surface-track`, `--surface-card-top`, `--surface-raised` | Shades of the logo charcoal, darkest to lightest |
| Lines | `--line-row`, `--line-card`, `--line-control`, `--line-strong` | Borders and dividers |
| Text | `--text`, `--text-body`, `--text-muted`, `--text-dim`, `--text-on-accent` | Headings and numbers, sentences, labels, switched-off, and text on a colored fill |
| Type | `--font-ui`, `--font-mono`, `--font-stat`, `--fs-label`, `--fs-small`, `--fs-body`, `--fs-title`, `--fs-page`, `--fs-stat` | Three families and the sizes that repeat. `--font-stat` (Geist Pixel) is for numbers at 20px and up; `--font-mono` (Geist Mono) is for small things |
| Shape | `--radius-card`, `--radius-well`, `--radius-control`, `--radius-pill`, `--control-height`, `--shadow-card`, `--gap`, `--pad-card` | Corners, the 44px touch target, card spacing |

## Roles

| Role | Color | Means | Never |
|---|---|---|---|
| `--color-gain` | Green | Profit, a win, on, healthy | A button |
| `--color-loss` | Pink | A loss, a stop, an error, a destructive action | Decoration |
| `--color-action` | Yellow | The thing to click, the active choice | A result |
| `--color-info` | Teal | A second series, a tag, the focus ring | A gain |
| `--color-warn` | Orange | Needs attention, not a loss | A loss |

Pink is both the brand's main color and the loss color. The logo is the only place
pink appears as pure brand: the triangle in the nav mark, and the tab icon's tile. Everywhere
else on the page, pink means loss or stop.

## Rules

- **Use a role, not a palette color,** in UI code. `--color-gain`, not `--lm-green`.
- **Values not on a scale stay literal.** A one-off size or an optical nudge does not need
  a token. Do not invent a token for a single use.
- **See-through colors stay as `rgba()`** (the card's inner highlight, shadows, the glow).
  They are part of a component, not tokens.
- **In scripts, pass the token, not the value.** `liveVals()` hands the template strings
  like `var(--color-gain)`. They work in style attributes and in SVG attributes.
