# Partner's Purchases to the Sheet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A purchase entered in the partner's account with a receipt total and her percent is linked to her matching sheet row, or written to the sheet when there is none.

**Architecture:** All decisions stay in the pure planner (`planSheetLink`), which already writes Magpie-owned rows; it learns a second kind of owned row (hers) and two new edits (link a pre-cutover match, create an `mg_` link). The editor keeps a row's receipt true so what is written is never stale. No script change.

**Tech Stack:** TypeScript, Svelte 5, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-13-partner-receipts-to-sheet-design.md`

## Global Constraints

- Domain code is pure; every domain file keeps its `.test.ts`. Screens call the store; nothing else touches Dexie.
- Gates before each commit, by exit code: `npm run check`, `npx vitest run`, `$env:CI='1'; npx playwright test`.
- Fixes and features ship with a test shown failing first. Fixtures synthetic.
- No em dashes in user-facing copy. Comments in present tense.
- `scripts/sheet-link.js` and `fakeScript.ts` do not change (no `VERSION` bump).

## Review Focus

1. A row in her account from YNAB, a file or the sheet (has `externalId`, or no receipt) is never written. Test in Task 1.
2. A pre-cutover sheet row only ever links to a qualifying row, never to a YNAB row, and unmatched pre-cutover rows create nothing. Test in Task 1.
3. A written row whose receipt is removed, or which moves to another account, is cleared from the sheet; deleting it keeps the link so undo writes it back. Test in Task 1.
4. Editing a written row in the ledger without touching the receipt keeps the receipt (no silent clear). Test in Task 2.
5. Planning the post-apply state twice is idempotent (no second `mg_` create, no re-link). Test in Task 1.

---

### Task 1: The planner writes or links the partner's purchases

**Files:**
- Modify: `src/lib/domain/sheetLink.ts` (`contentFor`/`cellsFor`, `yearsToRead`, Magpie-owned loop, unlinked-row loop)
- Test: `src/lib/domain/sheetLink.test.ts` (new `describe('planSheetLink: purchases the partner paid')`)

**Interfaces:**
- Produces: `writesAsHers(tx: Transaction, personAccountId: string): boolean` (exported): in the person account, not deleted, `receipt.total > 0`, `!isBankSideId(tx.externalId)`.
- Produces: `contentFor(tx, percent, payeeName, categoryName, personAccountId?)`: for a `writesAsHers` row, `{ mine: 0, theirs: receipt.total, percent: receipt.percent }`; otherwise as today. `cellsFor` gains the same trailing parameter.
- Produces: `yearsToRead(transactions, links, today, personAccountId?)`: adds the year of every `writesAsHers` transaction.

Test fixture: `hersTx(over)` = `tx({ id: 'h1', accountId: 'partner', date: '2026-12-05', amount: -1884, payeeId: 'p1', lines: [{ amount: -1884, memo: '', categoryId: 'c1' }], receipt: { total: 2899, percent: 35 }, ...over })`; her written row reads `cells('Dec 5, 2026', '$0.00', '$28.99', '35', 'Grocer', 'Groceries', 'mg_h1')`.

- [ ] **Step 1: Write the failing tests**
  - `an unlinked purchase she paid gets an mg_ link`: plan with `transactions: [hersTx()]` → edits include `{ table: 'sheetRows', id: 'mg_h1', create: { owner: 'magpie', year: '2026', transactionId: 'h1', personAccountId: 'partner' } }`; no upsert yet.
  - `a linked purchase she paid is written as her row`: with `links: [magpieLink({ id: 'mg_h1', transactionId: 'h1' })]` → upsert `mg_h1` with cells `[[0,{date:'2026-12-05'}],[1,0],[2,28.99],[3,35],[4,'Grocer'],[5,'Groceries']]`.
  - `rows that do not qualify are never written`: `hersTx({ receipt: undefined })`, `hersTx({ externalId: 'sheet:sh_x' })`, `hersTx({ externalId: 'ynab:abc', receipt: undefined })` → no `mg_` create, no ops.
  - `a pre-cutover sheet row with the same share links instead of writing`: tab holds `cells('Aug 5, 2026', '$0.00', '$28.99', '35', 'Grocer', '', 'sh_a')`, `transactions: [hersTx({ date: '2026-08-05' })]` → edits include sheetRows create `sh_a` `{ owner: 'sheet', transactionId: 'h1', seen: <hash> }` and transactions patch `h1` `{ externalId: 'sheet:sh_a' }`; no `mg_h1` create.
  - `a pre-cutover sheet row never links to a YNAB row and creates nothing`: same tab, `transactions: [tx({ id: 'y1', accountId: 'partner', date: '2026-08-05', amount: -1884, externalId: 'ynab:1' })]` → no edits for `sh_a`, no transactions create.
  - `a written row whose receipt is removed is cleared; a deleted one keeps its link`: link `mg_h1` pushed, tab has her row; `hersTx({ receipt: undefined })` → delete op for `mg_h1`; `hersTx({ deleted: true })` → delete op, no sheetRows delete edit.
  - `her later sheet row never links to a row Magpie wrote`: link `mg_h1` live and pushed, tab adds `cells('Dec 6, 2026', '$0.00', '$28.99', '35', 'Grocer', '', 'sh_b')` → `sh_b` gets a link to a newly created transaction, not to `h1`.
  - `idempotent`: plan, apply its edits by hand (link present, row present with `justWritten`), plan again → `{ changes: [], edits: [], ... }` apart from the recorded hashes on the first replan.
  - yearsToRead: `yearsToRead([hersTx({ date: '2025-11-02' })], [], '2026-12-12', 'partner')` contains `'2025'`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run src/lib/domain/sheetLink.test.ts -t "partner paid"`
Expected: FAIL (no `mg_h1` create; `writesAsHers` not exported).

- [ ] **Step 3: Implement in `sheetLink.ts`**
  - Magpie-owned loop: a link is wanted when `isShared(tx)` (today's test) or `writesAsHers(tx, personAccountId)`; `desiredOf` passes `personAccountId` so content follows the row's kind (percent from `tx.receipt.percent` for hers).
  - Unlinked-row loop: pre-cutover rows with `mine === 0` and a nonzero user share are collected as link-only candidates instead of skipped.
  - After partner rows: `planImport(linkOnly, personAccountId, { ...state, transactions: qualifying })` where `qualifying` = `writesAsHers` and no live link; keep only `matched`: their transactions patch and a sheet-owned link create (`seen: row.hash`). Ignore its creates and payee edits.
  - Then every qualifying transaction not linked by a live link, a link created this plan, or a match above, gets the `mg_<txId>` create (`year: yearOf(tx.date)`).
  - The existing post-cutover `planImport` for her new sheet rows gets `transactions` without those holding a live Magpie-owned link, so a written row is never linked twice.
  - The `owned`/`possibleDuplicate` block keeps using `isShared` only.
  - `yearsToRead` gets `personAccountId` and the engine passes `first.personAccountId`.

- [ ] **Step 4: Run the file and the engine tests**

Run: `npx vitest run src/lib/domain/sheetLink.test.ts src/lib/sheetlink/engine.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit** (`sheetLink.ts`, `sheetLink.test.ts`, `engine.ts`)

### Task 2: The editor keeps a row's receipt true

**Files:**
- Modify: `src/lib/domain/transactions.ts` (`TxDraft.receipt` may be `null`: remove), `src/lib/ui/TransactionEditor.svelte` (save), `src/lib/ui/LedgerView.svelte` and `src/lib/ui/QuickAddView.svelte` (`rowEditor`) pass `receiptTotal` and `receiptPercent` from `tx.receipt`
- Test: `src/lib/domain/transactions.test.ts`, `e2e/receipt-reader.spec.ts` or `e2e/quick-add.spec.ts`

**Interfaces:**
- Produces: `TxDraft.receipt?: { total: Cents; percent: number } | null`; `fieldsFromDraft` maps `null` to `receipt: undefined` (removes it) and leaves it out when the key is absent (keeps it).

- [ ] **Step 1: Write the failing tests**
  - unit: `fieldsFromDraft({ ...draft, receipt: null })` has own key `receipt` equal to `undefined`; without the key, `'receipt' in result` is false.
  - e2e: in quick add, save a receipt in the person account (total 80.00, percent 50); open it in Added this visit: `ed-receipt-total` shows `80.00`, `ed-receipt-percent` shows `50`; type outflow `45.00`, Save shows `Your share of $80.00 at their 50% is $40.00, but the outflow says $45.00`; clear the receipt total and Save: the row's list entry loses `of $80.00`.
  - e2e (Review Focus 4): open the same row in the ledger, change only the memo, Save: the receipt label stays.

- [ ] **Step 2: Run to see them fail**

Run: `npx vitest run src/lib/domain/transactions.test.ts` and `npx playwright test e2e/quick-add.spec.ts --project=chromium`
Expected: FAIL.

- [ ] **Step 3: Implement.** On save of an existing row in a person account: receipt fields filled and the share equals the outflow → `receipt` set; filled and not equal → throw the Merge message (reuse its wording); both cleared while the row had a receipt → `receipt: null`; untouched → key absent.

- [ ] **Step 4: Run the tests**, then full gates.

- [ ] **Step 5: Commit**

### Task 3: End to end, docs, ship

**Files:**
- Test: `e2e/sheet-link.spec.ts`
- Modify: `CLAUDE.md` (product rule on the sheet link), `docs/superpowers/specs/2026-12-12-sheet-link-design.md` (a short section pointing at the new design), `docs/HANDOFF.md` (sheet link entry)

- [ ] **Step 1: Write the failing e2e** `a purchase she paid, added in quick add, is written to the sheet as her row`: connected sheet; quick add Account Partner, date this month, receipt total 60.00, percent 40, payee Pet Store, Save; poll the fake tab for a row `[MON d, YEAR, '$0.00', '$60.00', '40', 'Pet Store', ...]` with id `mg_*`.
- [ ] **Step 2: Run to see it fail** (`npx playwright test e2e/sheet-link.spec.ts --project=chromium`).
- [ ] **Step 3: It passes on Tasks 1 and 2**; if not, fix the cause.
- [ ] **Step 4: Docs** as listed; full gates.
- [ ] **Step 5: Commit, push, verify CI by full SHA and the live bundle, pull the owner's checkout.**
