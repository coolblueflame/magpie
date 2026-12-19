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

## Final review (fixed)

- A new search closed tick mode only on Cancel: the typed payee carried to the new results, one click from merging them. A new query now starts over, and Cancel shows whenever tick mode is on.
- An armed Delete (or Search's second click) stayed armed when the ticks changed where a click does not move focus (Safari). Any change of ticks disarms.
- A row that left Review kept its tick, so undo brought it back ticked. Ticks follow the rows.
- Review's tick cell opened the row; the bar's border is the ledger's again.

Deferred: in Review a ticked split is told it keeps its category, not that it also stays unconfirmed; `payeeAllPreview` runs per keystroke over the ticked rows (as in the ledger), not measured on a long queue.
