# Agent instructions (Lunch Money)

## Before changing how anything looks

Read [docs/design/README.md](docs/design/README.md) first. It routes you to the one doc for
the files you are editing. Open only that doc.

Non-negotiables:

1. **No raw values.** Colors, fonts and radii come from tokens (`var(--…)`). To add or change
   one, edit `design/tokens.json`, run `npm run design:tokens`, and update the table in
   `docs/design/tokens.md` in the same change.
2. **Reuse components.** Use the `lm-*` classes as their contracts say. If nothing fits,
   write a `status: proposed` contract and ask before building.
3. **Color has meaning.** Green is a gain, pink is a loss or a stop, yellow is the action.
   Do not use them for anything else.
4. **Honest numbers.** No sample or placeholder values on the live page.
5. **Run the gate.** `npm run check:system` must pass before you hand work back.

Only Adam moves a contract to `stable` or `deprecated`.

## Before changing how the bot trades

- Rules live in `src/lib/rules.ts` and are tested before they trade. Three are a recorded exception: rule C on stocks and its mirror (Dec 1, 2026) and the candle rule (Dec 9, 2026) went on paper untested, by Adam's call. Do not add another without being asked, and never let an untested rule near real money: that is enforced by `TESTED_SLEEVES` in `src/lib/rules.ts`, which only Adam adds to, after a rule set's own review. Do not tune a number
  after seeing a result; a changed rule gets a new name and a fresh test.
- Every order goes through `enter()` in `src/lib/engine.ts`, which runs the guardrails.
  Nothing else may call `placeOrder` for an entry.
- Real money needs `MODE="live"` and `ALLOW_LIVE="true"`. Never change either without
  being asked in so many words.
- Keys go in Worker secrets or `.dev.vars`. Never in the repo, never in a reply.

## Checks

`npm run check` runs the type check, the tests, and the design gate.

## Writing

No em dashes. Short, plain sentences. "Tribute" is always capitalized.
