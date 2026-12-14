# Purchases the partner paid go to the shared sheet

Short design, 2026-12-13. Extends `2026-12-12-sheet-link-design.md`.

## Why

The owner enters purchases the partner paid in her person account (quick add, usually from a
receipt photo, with the receipt total and her percent). Until now the sheet link wrote only the
owner's own shared bank rows, so these purchases never reached the sheet and the sheet's balance
fell behind Magpie's. The owner wants every such purchase written to the sheet the way shared
bank rows are.

## Goals and anti-goals

- A purchase entered in her account in Magpie, with a receipt total and her percent, ends up in
  the sheet as her row: paid by her, the receipt total, her percent, the payee, the category.
- No duplicates. A purchase already in the sheet (she typed it, before or after the cutover)
  is linked to that row, not written again. Anti-goal: rows the owner has to delete by hand.
- No new control. The rule decides; there is no per-row checkbox (the owner's call: it would
  serve one catch-up and then never be used).
- History stays put: YNAB rows and her own sheet rows are never written.

## Approaches

- **A. Link when it is already there, write the rest (chosen by the owner).** Before writing,
  match the row against her unlinked sheet rows with the import matcher (exact share, date
  window, payee similarity). A match links; no match writes.
- B. Write every qualifying row and flag likely duplicates for the owner to delete in the
  sheet. Rejected: about 8 duplicates at once, and one more each time she types a purchase
  the owner already entered.
- C. A "Write to the shared sheet" checkbox per row. Rejected by the owner as overkill.

## The rule

A transaction **qualifies** when all hold:
- it is in the sheet's person account and not deleted;
- it has a `receipt` (total above zero, her percent);
- it has no bank-side id (`isBankSideId(externalId)` false), so it was entered in Magpie, not
  read from the sheet or a file;
- no live sheet link points at it.

Each sheet cycle, the planner:
1. Matches her unlinked sheet rows **dated before the cutover** against qualifying transactions
   only (planImport with the state narrowed to them). A match creates a sheet-owned link with
   `seen` set, exactly as a post-cutover partner row does today, and applies the matcher's
   patch (`externalId: sheet:<rowId>`). Unmatched pre-cutover rows are still ignored: nothing
   is created from them. Post-cutover partner rows keep today's path, which already matches
   them against every row in her account, qualifying ones included.
2. Gives every qualifying transaction still unlinked a Magpie-owned link `mg_<txId>`
   (`owner: 'magpie'`, its year, `personAccountId`). From there the existing Magpie-owned loop
   writes, rewrites, clears and flags it like a shared bank row (sheet edits flagged in Review,
   a delete in Magpie clears the sheet row, the link outlives a delete so undo writes it back).
   A tombstoned `mg_<txId>` link is revived rather than created.

The cells for a Magpie-owned row come from what it is: a shared bank row writes what it writes
today; a qualifying row in her account writes date, the owner paid 0, she paid the receipt
total, her percent, payee, category. A Magpie-owned link whose transaction no longer qualifies
(receipt removed, moved to another account) is treated as an un-share: its sheet row is cleared.

`yearsToRead` adds the year of every qualifying transaction, so its tab is read.

## The receipt stays true

The written row is the receipt, so it must not go stale:
- Editing a row in her account shows its receipt total and percent (the ledger and quick add's
  row editor pass them in).
- The outflow of a row with a receipt is the owner's share of it. Saving with an outflow that is
  not that share is refused with the same message Merge gives ("Your share of $X at their N% is
  $Y, but the outflow says $Z"); clearing the receipt total removes the receipt (the row then
  stops qualifying, and a written row is cleared from the sheet).

## Review

A written row of hers that changes or vanishes in the sheet is flagged like a shared bank row,
with buttons that fit it: "Changed in the sheet" offers Keep Magpie's or Use the sheet's numbers
(the row takes the sheet's date, total and percent, and its amount becomes the user's share);
"Missing from the sheet" offers Write it back or Delete it in Magpie.

## Known limit

If she types a purchase after Magpie has written it, her row arrives as a new row in her account
(status new, so it shows in Review) rather than being matched: a transaction linked to an
`mg_` row has no bank-side id but is excluded from matching, so it can never hold two links.

## Left to the builder

Names, where the qualify check lives (a pure helper in `sheetLink.ts`), test shapes. The script
needs no change: writes are ordinary upserts. The fake script needs none either.

## Done when

- Unit: qualifying rows get `mg_` links and are written with her paid = receipt total; a
  pre-cutover sheet row that matches is linked, not written; a non-qualifying row (YNAB, sheet,
  no receipt) is never written; a link whose row stops qualifying clears the sheet row; a
  written row edited in Magpie is rewritten; the receipt/outflow mismatch is refused.
- e2e: quick add a receipt in her account with the sheet linked, and the fake sheet gains her
  row; a pre-cutover sheet row with the same share is linked instead.
- `CLAUDE.md` product rules and the sheet-link spec say Magpie also writes purchases entered
  in the partner's account.
