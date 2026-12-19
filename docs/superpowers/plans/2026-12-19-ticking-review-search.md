# Ticking in Review and Search

**Goal:** tick rows in Review and Search and use the ledger's bulk bar there: one category (in Review it confirms), one payee, cleared or uncleared, delete; each one undo step.

**Spec:** the backlog entry in `docs/HANDOFF.md` ("Tick rows in Review and Search"), planned with the owner on 2026-12-18.

## Decisions (rulings)

1. The bar is one component, `BulkBar.svelte`, used by the ledger, Review and Search, never copied. The ledger keeps its test ids.
2. In Review the category button reads "Confirm N rows" (`retargetAll` confirms a row its target completes).
3. Search keeps "Change all shown…" (everything shown starts ticked) and its second click on the category button, since its rows span accounts; its button now reads "Change category of N rows" like the ledger's.
4. Cleared from Review or Search sets each row's own side (`setClearedAll` with no account); the ledger still sets its account's side.
5. The left-alone note names all three reasons a ticked row keeps its category (split, a transfer's other side, a row of the account it would transfer to).

## Tasks

1. `setClearedAll(txIds, accountId | undefined, cleared)`; test in `app.test.ts`.
2. `BulkBar.svelte`; the ledger uses it (its e2e unchanged but for the note's wording).
3. Review: `rv-pick-all`, `rv-pick-<id>`, the bar in confirm mode. Search: the bar in place of its own. e2e in `review.spec.ts` and `search.spec.ts`.
