# Component contract format

Each component has one Markdown file in this folder. The YAML header is the contract. The
prose below it is for people. `npm run check:system` validates every contract against the
code, and `npm run design:index` builds [index.json](./index.json) from the headers. Never
edit `index.json` by hand.

Files that start with `_` are not contracts.

## Fields

| Field | Required | Checked against code | Meaning |
|---|---|---|---|
| `name` | yes | | Display name |
| `status` | yes | one of the four | `proposed` · `beta` · `stable` · `deprecated` |
| `summary` | yes | | One sentence. Goes into the index. |
| `implementation` | yes | file exists | The file that owns the look or behavior |
| `classes` | yes | each is defined in `dashboard/components.css` | The `lm-*` classes the component owns |
| `tokens` | no | each is in `design/tokens.json` | Tokens the component reads |
| `usage` | yes | | The markup, in a line or two |
| `use_when` | yes | | When to choose it |
| `avoid_when` | yes | | When to choose something else, and what |
| `variants` | no | | Allowed values per axis |
| `a11y` | yes | | What a person relies on. Record gaps under `known_gaps` |
| `prohibited` | no | | Patterns that must not appear |
| `examples` | yes | file exists | Where it is used well |
| `related` | no | each has a contract | Other contracts, by file name without `.md` |

## Rules

- **Status changes are a person's call.** An agent may write `status: proposed`. Only Adam
  moves a contract to `stable` or `deprecated`.
- **Every `lm-*` class has an owner.** A class in `components.css` that no contract lists
  fails the check. So does a class used on a page that `components.css` does not define.
- **Record gaps, do not hide them.** If the code falls short of the contract, say so in
  `a11y.known_gaps`.
- **One owner per fact.** Do not restate a contract in another doc. Link to it.

## Template

```yaml
---
name: Example
status: proposed
summary: One sentence on what it is for.
implementation: dashboard/components.css
classes: [lm-example]
tokens: []
usage: '<div class="lm-example">…</div>'
use_when: ...
avoid_when: ... (use other-contract)
a11y:
  known_gaps: []
prohibited: []
examples:
  - dashboard/index.html
related: []
---
```
