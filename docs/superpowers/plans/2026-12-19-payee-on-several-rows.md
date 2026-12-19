# Payee on Several Rows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Set the payee of every ticked ledger row at once, merging each row's old payee into the new one as Review's payee edit does, and saying how many other rows that moves before it happens.

**Architecture:** A pure helper in `payees.ts` finds the payees a change would fold in and counts the unticked rows that move with them; the store gains `setPayeeAll`, sharing the merge writes with `editPayeeAndMemo`; the ledger's bulk bar gains a payee box, a note and a button.

**Tech Stack:** Svelte 5, TypeScript, Dexie, Vitest, Playwright.

**Spec:** the owner's decision in `docs/HANDOFF.md` (To do, item 3, 2026-12-18): "a Payee box in the ledger's bulk bar. It works like Review's payee edit: each ticked row's old payee is merged into the new one (all its rows move, its name becomes an alias). The bar says so before confirming ('Also moves 12 other rows from these payees')." Review's behaviour is `editPayeeAndMemo` in `src/lib/state/app.svelte.ts`.

## Global Constraints

- No new dependencies; no schema change.
- One undo entry for the whole change.
- No em dashes in user-facing copy. Version stays 0.9.0.
- Gates before every commit, in order: `npm run check`, `npx vitest run`, `npm run build`, `CI=1 npx playwright test`; judged by exit codes.

## Decisions made in this plan

1. A ticked row with no payee just takes the new one; it merges nothing.
2. A ticked row already on the new payee is left as it is.
3. A blank payee box disables the button; taking payees off many rows is not part of this.
4. Rows of an old payee in other accounts move too, as in Review (the merge is global). The note counts them.
5. The note shows while the typed name and the ticked rows would move other rows: "Also moves N other rows from these payees" (N > 0), or "Also moves 1 other row from this payee".

## Review Focus

1. A typed name that is an alias of an existing payee: resolves to that payee, merges nothing into itself.
2. A new name (no payee yet): the payee is created and every old payee folds into it, aliases kept.
3. Two ticked rows of the same old payee: that payee merges once; the count is not doubled.
4. A ticked far side of a transfer (another account's transaction): its own transaction's payee changes.
5. Undo restores every row's payee, the old payees and the new payee's aliases.

---

### Task 1: What a payee change folds in

**Files:**
- Modify: `src/lib/domain/payees.ts`, `src/lib/domain/payees.test.ts`

**Interfaces:**
- Produces: `payeeFold(transactions: Transaction[], txIds: string[], intoId: string | undefined): { oldIds: string[]; alsoMoves: number }` — `oldIds` are the distinct live payees of the ticked rows other than `intoId`; `alsoMoves` counts live transactions on those payees that are not ticked.

- [ ] **Step 1: Failing tests** `payeeFold`: two ticked rows of payee A (A has 3 more rows) and one of B (1 more) into C → `oldIds` A, B, `alsoMoves` 4; a ticked row with no payee adds nothing; into A itself → A not in `oldIds`; deleted rows are not counted; `intoId` undefined (a new payee) → every ticked payee folds.
- [ ] **Step 2: Run** `npx vitest run src/lib/domain/payees.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** with Task 2.

### Task 2: `setPayeeAll` in the store

**Files:**
- Modify: `src/lib/state/app.svelte.ts`, `src/lib/state/app.test.ts`

**Interfaces:**
- Consumes: `payeeFold`, `ensurePayee`, `mergeEdits`.
- Produces: `setPayeeAll(txIds: string[], payeeName: string): Promise<{ changed: number; moved: number }>`; label `set the payee of N rows`. `editPayeeAndMemo` and `setPayeeAll` share one private helper that turns `ensurePayee`'s result plus the payees to fold into the edits (the created payee absorbs the survivor patch, as `editPayeeAndMemo` does now).

- [ ] **Step 1: Failing tests:** `setPayeeAll merges each old payee into the typed one, once` (rows of A and B ticked, typed C existing: every A and B row on C, A and B tombstoned, C's aliases gain A and B's names and aliases, one undo entry, undo restores all); `setPayeeAll creates a new payee and folds the old ones into it`; `a row with no payee just takes the new one`; `a blank name is refused` (throws "Type a payee").
- [ ] **Step 2: Run** `npx vitest run src/lib/state/app.test.ts -t setPayeeAll` — Expected: FAIL.
- [ ] **Step 3: Implement;** `editPayeeAndMemo`'s existing tests stay green.
- [ ] **Step 4: Run** — Expected: PASS. Full gates.
- [ ] **Step 5: Commit** — "Store: set the payee of several rows, merging like Review".

### Task 3: The bulk bar

**Files:**
- Modify: `src/lib/ui/LedgerView.svelte`
- Test: `e2e/ledger.spec.ts` (or the spec that already covers the bulk bar)

**Interfaces:** test ids `bulk-payee` (input with a payee datalist), `bulk-payee-note`, `bulk-payee-apply` ("Set payee of N rows").

- [ ] **Step 1: Failing e2e** `bulk payee merges like Review and says what else moves`: tick two rows of one payee in a seed ledger, type another existing payee → note "Also moves N other rows from this payee" with N from the seed; apply → toast, both rows show the new payee, a row of the old payee in another account shows it too; Ctrl+Z restores. Pair: typing the rows' own payee shows no note.
- [ ] **Step 2: Run** build + `CI=1 npx playwright test e2e/<spec> --project=chromium` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS. Full gates.
- [ ] **Step 5: Commit** — "Ledger: set the payee of the ticked rows". HANDOFF: move the item to a done section.
