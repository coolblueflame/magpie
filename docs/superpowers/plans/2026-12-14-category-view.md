# Category View Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Clicking a category's name on the budget screen opens a list of that category's transactions for a month or all time.

**Architecture:** A pure domain function turns transactions into the category's lines with the budget's own amounts (`lineEffect`), so the view's totals equal the budget's Activity and the Lifetime stat. A new route and screen show them; the budget's category name becomes the way in. Part A writes no new data.

**Tech Stack:** Svelte 5, TypeScript, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-receipts-and-expense-report-design.md` (Part A).

## Global Constraints

- Domain code in `src/lib/domain/` is pure, with a `.test.ts` beside it; screens call the store, never Dexie.
- No em dashes in user-facing copy.
- Gates before every commit, in order: `npm run check` → `npx vitest run` → `npx playwright test`.
- Fixes and features ship with a test shown to fail first.
- Nothing personal in the repo; tests use the seed dataset.
- Version stays 0.9.0.

## Review Focus

- A URL naming a category that doesn't exist (deleted, or a typo): the screen says so and links back to the budget; no crash. Test in Task 2.
- Editing a row from this screen to another category: it leaves the list and the totals drop by its amount. Test in Task 2.
- A split transaction: only its line on this category shows, with the line's memo, or the transaction's memo when the line has none. Test in Task 1.
- A transfer to a tracking account that carries this category: it shows with the budget's sign (an outflow from the budget is negative). Test in Task 1.
- A hidden category still opens (from a direct link or with Show hidden on). Covered: the view never filters on `hidden`; Task 2's e2e opens one.

---

### Task 1: The category's lines

**Files:**
- Create: `src/lib/domain/categoryView.ts`
- Test: `src/lib/domain/categoryView.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface CategoryLine {
    key: string;          // `${txId}:${lineIndex}`, stable across renders
    txId: string;
    lineIndex: number;
    date: IsoDate;
    accountId: string;
    payeeId?: string;
    memo: string;         // the line's memo, or the transaction's when the line's is empty
    amount: Cents;        // lineEffect: the budget's view of the line
  }
  export interface CategoryLines { rows: CategoryLine[]; total: Cents; lifetime: Cents }
  export function categoryLines(categoryId: string, transactions: Transaction[], accounts: Account[], month?: MonthKey): CategoryLines;
  ```
  `rows` and `total` cover `month` (all time when omitted); `lifetime` covers every month. Rows sort newest date first, then `txId`, then `lineIndex`. A line counts when the transaction isn't deleted, its account is known, `line.categoryId === categoryId`, and `needsCategory(line, own, far)` holds.

- [ ] **Step 1: Write the failing tests** in `categoryView.test.ts`, building rows with plain objects (one on-budget account `chq`, one on-budget `card`, one off-budget tracking account `trk`):
  - `a month shows its lines newest first; total is the month, lifetime is every month`: three lines on `cat_a` in 2026-08 (-1000 on the 3rd, -2000 on the 20th) and 2026-07 (-500); `categoryLines('cat_a', txs, accounts, '2026-08')` → rows' amounts `[-2000, -1000]`, `total` -3000, `lifetime` -3500; with no month → 3 rows, `total` -3500.
  - `money back in nets against spending`: -5000 then +5000 refund → `lifetime` 0.
  - `a split shows only its line, with the line's memo or else the transaction's`: one transaction memo "Big shop", lines `{cat_a, -3000, memo ''}` and `{cat_b, -1000, memo 'Batteries'}` → for `cat_a` one row, amount -3000, memo "Big shop", key `${id}:0`; for `cat_b` memo "Batteries", key `${id}:1`.
  - `a transfer to a tracking account carrying the category shows with the budget's sign`: a `chq` transaction with line `{transferAccountId: 'trk', amount: -4000, categoryId: 'cat_a'}` → amount -4000; the same move entered on `trk` (`accountId: 'trk'`, line amount +4000 to `chq`) → amount -4000.
  - `deleted transactions, other categories and reporting-only lines never show`: a deleted tx on `cat_a`, a line on `cat_b`, and a `trk` row's own line with `categoryId: 'cat_a'` and no transfer → zero rows, `lifetime` 0.

- [ ] **Step 2: Run them to see them fail.** Run: `npx vitest run src/lib/domain/categoryView.test.ts` · Expected: FAIL, cannot find `./categoryView`.

- [ ] **Step 3: Implement `categoryLines` in `src/lib/domain/categoryView.ts`**, using `needsCategory` and `lineEffect` from `./ledger` and `monthOf` from `./month`.

- [ ] **Step 4: Run them to see them pass.** Run: `npx vitest run src/lib/domain/categoryView.test.ts` · Expected: 5 passed.

- [ ] **Step 5: Commit** `src/lib/domain/categoryView.ts` and its test: "Category view: the category's lines with the budget's amounts".

### Task 2: The route, the screen and the way in

**Files:**
- Modify: `src/lib/ui/router.svelte.ts` (route type, `parse`, `toHash`; export `parse` as `parseHash`)
- Create: `src/lib/ui/router.test.ts`
- Create: `src/lib/ui/CategoryView.svelte`
- Modify: `src/App.svelte` (mount it)
- Modify: `src/lib/ui/BudgetView.svelte` (category name opens it)
- Create: `e2e/category.spec.ts`
- Modify: `docs/HANDOFF.md` (one line under where things stand)

**Interfaces:**
- Consumes: `categoryLines`, `CategoryLine` (Task 1).
- Produces: route `{ name: 'category'; id: string; month?: MonthKey }` with hashes `#/category/<id>` (all time) and `#/category/<id>/<YYYY-MM>`; test ids `cat-open-<categoryId>` (budget), `cv-title`, `cv-total`, `cv-lifetime`, `cv-prev`, `cv-next`, `cv-all`, `cv-month`, `cv-row-<key>`, `cv-pick-<key>`, `cv-missing`. Part C reads the picked keys from the screen's `picked` state.

- [ ] **Step 1: Write the failing router test** `router.test.ts`: `parseHash('#/category/cat_x/2026-08')` → `{ name: 'category', id: 'cat_x', month: '2026-08' }`; `parseHash('#/category/cat_x')` → `{ name: 'category', id: 'cat_x' }`; `parseHash('#/category/cat_x/nonsense')` → `{ name: 'category', id: 'cat_x' }`; `toHash` round-trips both forms.

- [ ] **Step 2: Write the failing e2e** `e2e/category.spec.ts`, with the `resetWithSeed` helper copied from `e2e/budget-manage.spec.ts`:
  - `a category name opens its transactions for the budget's month, then any month or all time`: click `cat-open-cat_groc` → URL ends `#/category/cat_groc/<current month>`; `cv-title` "Groceries"; one row, -$123.45; `cv-total` equals the budget's `activity-cat_groc` text read before the click; `cv-lifetime` "-$1,193.45". `cv-prev` → one row -$620.00 and the URL's month steps back. `cv-all` → three rows newest first (-$123.45, -$620.00, -$450.00), `cv-total` "-$1,193.45". Reload keeps the all-time view.
  - `a row opens the editor; moving it to another category takes it off the list`: all time on Groceries, click the -$620.00 row → the editor opens; set its category to Fun with the picker helpers in `e2e/picker.ts`, save → two rows left, `cv-total` "-$573.45".
  - `a category that doesn't exist says so`: `goto('./#/category/nope')` → `cv-missing` visible with a link back to the budget.
  - `a hidden category still opens`: hide Fun through its row menu (as `budget-manage.spec.ts` does), `goto('./#/category/cat_fun')` → `cv-title` "Fun".

- [ ] **Step 3: Run both to see them fail.** Run: `npx vitest run src/lib/ui/router.test.ts` · Expected: FAIL, `parseHash` not exported. Run: `npm run build; CI=1 npx playwright test e2e/category.spec.ts --project=chromium` · Expected: 4 failed (no `cat-open-cat_groc`, no category route).

- [ ] **Step 4: Add the route** to `router.svelte.ts`: the union member, a `parse` branch (`parts[0] === 'category' && parts[1]`, month only when it matches `^\d{4}-\d{2}$`), a `toHash` branch, and `export { parse as parseHash }`.

- [ ] **Step 5: Build `CategoryView.svelte`** (props `id: string`, `month?: MonthKey`):
  - Data: `categoryLines(id, app.transactionsSnap, app.accountsSnap, month)`; names from `app.state` as `SearchView` does.
  - Header: `<h2 data-testid="cv-title">` the category name; the period label (`monthLabel(month)` or "All time") in `cv-month`; "Activity" `cv-total` and "Lifetime" `cv-lifetime` with `formatMoney` and the budget's `neg`/`pos` tones.
  - Period controls: `cv-prev` / `cv-next` step the month with `navigate({ name: 'category', id, month: addMonths(...) })`; from all time they start at `app.currentMonth`; `cv-all` goes to the all-time route.
  - Table: a checkbox column (`cv-pick-<key>`, held in `let picked = $state<Record<string, boolean>>({})`, clicks stop propagation), Date, Account, Payee, Memo, Amount. Empty: "Nothing on this category in <period>."
  - A row click (ignoring inputs, buttons and labels, as `ReviewView`'s `rowClick` does) toggles `TransactionEditor` in a full-width row below, wired as `ReviewView` wires it (`draftFromTransaction`, `app.updateTransaction`, `app.deleteTransaction`, `undoToast`, `onOutside` ignoring its own row). One editor per transaction: a split's rows share a `txId`, and the editor opens under the row clicked.
  - Unknown category: `cv-missing` "No such category." with a link to `#/`.
  - Width and look follow `ReviewView` (`max-width: 1600px`).

- [ ] **Step 6: Mount it** in `App.svelte`: `{:else if router.current.name === 'category'}{#key router.current.id}<CategoryView id={router.current.id} month={router.current.month} />{/key}`.

- [ ] **Step 7: Open it from the budget.** In `BudgetView.svelte`, the category name (not while renaming) becomes `<button class="catname" data-testid="cat-open-{c.id}" title="Show its transactions">` that navigates to `{ name: 'category', id: c.id, month }` with the month the budget shows. Styled as plain text that underlines on hover, so the row reads as before.

- [ ] **Step 8: Run both to see them pass.** Run: `npx vitest run src/lib/ui/router.test.ts` · Expected: PASS. Run: `npm run build; CI=1 npx playwright test e2e/category.spec.ts --project=chromium` · Expected: 4 passed.

- [ ] **Step 9: Docs.** `docs/HANDOFF.md`: one line that a category's name on the budget opens its transactions, and that Parts B and C of the spec are next.

- [ ] **Step 10: Full gates, then commit** the files above by name: "Category view: a category's name opens its transactions".
