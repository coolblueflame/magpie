# Loan Statement Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import a mortgage QFX into a `loan` account with interest split out of each payment, cross-check the file's balance, and project payoff on a two-week schedule with semi-annual compounding.

**Architecture:** A pure `loanImport.ts` expands file candidates (payment + interest row) before the existing `planImport`; `loans.ts` gains a per-period interest function and a schedule-aware `projectLoan`. UI changes stay in `LoansView`, the OFX branch of `ImportView`, and one condition in `LedgerView`.

**Tech Stack:** Svelte 5, TypeScript, Vitest, Playwright, Dexie (through the store only).

**Spec:** `docs/superpowers/specs/2026-12-12-loan-statement-import-design.md` (and spec §4.8 in `2026-09-04-magpie-design.md`).

## Global Constraints

- Money is integer cents; interest rounds with `roundHalfAway`.
- Adapters keyed by format, never institution; the interest label is per-account user data, default `"Interest Payment"`.
- Synthetic fixtures only; no real amounts, rates or names in the repo.
- No em dashes in user-facing copy.
- Absent new `LoanTerms` fields mean today's behaviour (monthly schedule, monthly compounding j/1200 exactly).
- Gates before each commit: `npm run check` → `npx vitest run` → `npx playwright test` (rebuild is part of the Playwright webServer).
- Stage files by name. Keep edits to `ImportView.svelte`, `app.svelte.ts`, `LedgerView.svelte` small and local (two sibling branches touch them).

## Review Focus

1. Re-importing the same loan file: interest rows must not duplicate (external id `<fitid>:interest`). Test in Task 1.
2. A payment already linked to a transfer's far side, then the file imported: payment matches, interest still created once. Test in Task 1.
3. A row whose stated interest exceeds the payment, or a debit row with the label: left whole. Test in Task 1.
4. `generateInterest` on and a label present: no split (no double interest). Test in Task 1.
5. Two-week anchor in the future or far in the past: first projected payment is the first `anchor + 14k` after today. Test in Task 2.

---

### Task 1: Interest split and loan balance check (domain)

**Files:**
- Modify: `src/lib/domain/types.ts` (`LoanTerms.interestLabel?: string`)
- Create: `src/lib/domain/loanImport.ts`, `src/lib/domain/loanImport.test.ts`

**Interfaces:**
- Produces: `DEFAULT_INTEREST_LABEL = 'Interest Payment'`; `splitLoanInterest(candidates: ImportCandidate[], account: Account): ImportCandidate[]`; `statedInterest(text: string, label: string): Cents | null`; `expectedFileBalance(account: Account, ledgerBalance: Cents): Cents`.

- [ ] **Step 1: Failing tests** in `loanImport.test.ts`:
  - `statedInterest('Principal 210.40 Interest Payment 512.94', 'Interest Payment')` → `51294`; `'Contest credit Interest Payment 1,234.56'` → `123456`; case-insensitive; label with regex metacharacters is escaped; no amount → `null`.
  - `splitLoanInterest` on a loan account (no terms) with candidate `{externalId:'fitid:1', amount: 72334, descriptor:'Transfer in', memo:'Principal 210.40 Interest Payment 512.94'}` → `[payment, {externalId:'fitid:1:interest', date: same, amount:-51294, descriptor:'Interest', memo: same memo, source: same}]`.
  - Label found in descriptor (NAME) works: descriptor `'Loan Payment Principal 460.00'`, memo `'Interest Payment 140.00'` → interest `-14000`.
  - All-interest credit (interest == amount) splits; interest > amount, debit rows, `interestLabel: ''`, `generateInterest: true`, and non-loan accounts all return the candidates unchanged.
  - With `planImport`: a loan holding an opening row and a far-side transfer line of +72334 from another account (same date) → plan matches `fitid:1` to the far side and creates only the interest row; running `planImport` again on the state after the edits skips both.
  - `expectedFileBalance(loan, 31000000)` → `-31000000`; `(loan, -500)` → `-500`; non-loan `(acct, 1234)` → `1234`.
- [ ] **Step 2:** `npx vitest run src/lib/domain/loanImport.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement. Match `<escaped label>\s*\$?([\d,]+\.\d{2})` case-insensitively over `${descriptor} ${memo}`; parse with `parseCents` after removing commas. The interest candidate goes right after its payment.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Gates, commit `Loans: split stated interest out of imported payments`.

### Task 2: Two-week schedule and compounding in the projection (domain)

**Files:**
- Modify: `src/lib/domain/types.ts` (`LoanTerms.schedule?: { every: 'month' } | { every: 'two-weeks'; anchor: IsoDate }`, `LoanTerms.compounding?: 'monthly' | 'semiannual'`)
- Modify: `src/lib/domain/loans.ts`, `src/lib/domain/loans.test.ts`, `src/lib/domain/charts.ts` (`loanSeries`), `src/lib/domain/charts.test.ts`

**Interfaces:**
- Produces: `periodInterest(owed: Cents, terms: LoanTerms): Cents` (per payment period of `terms.schedule`); `projectLoan(owed, terms, fromMonth, opts: { lumpSum?, maxMonths?, today?: IsoDate })` where `ProjectionStep` gains `date?: IsoDate` and, for two weeks, `months` = months from `fromMonth` through `payoffMonth` inclusive and `payments` = steps count (add `payments: number` to `Projection` for both schedules).

- [ ] **Step 1: Failing tests** in `loans.test.ts` (owed 25,000,000 cents, 4.5%):
  - two weeks + semiannual → `42709` (pinned against `43151` simple daily and `42826` per-period 1/26 to show the test discriminates);
  - month + semiannual → `92883`; month + monthly (or fields absent) → `93750` and equals `monthlyInterest`;
  - two weeks + monthly → `43107`.
  - `projectLoan(25000000, {rate 4.5, payment 50000, schedule two-weeks anchor '2026-12-04', semiannual}, '2026-12', { today: '2026-12-12' })`: first three steps dated `2026-12-18`, `2027-01-01`, `2027-01-15`, interest `42709, 42696, 42684`, owed `24992709, 24985405, 24978089`.
  - Anchor in the future (`'2027-03-05'`, today `'2026-12-12'`): first step `2026-12-18` (anchor − 14k counts back). Anchor equal to today: that day is not projected (strictly after today).
  - `whatIf` on the two-week loan: `monthsSaved > 0`, `interestSaved > 0`.
  - Existing monthly tests unchanged and passing.
  - `charts.test.ts`: `loanSeries` on a two-week loan gives one projected point per month starting the month after `currentMonth`, each the owed after that month's last payment, ending at 0.
- [ ] **Step 2:** `npx vitest run src/lib/domain/loans.test.ts src/lib/domain/charts.test.ts` → FAIL.
- [ ] **Step 3:** Implement. Interest: `m = compounding==='semiannual' ? 2 : 12`, `f = two-weeks ? 14/365 : 1/12`; if `m*f === 1` use `monthlyInterest`; else `roundHalfAway(owed * ((1 + j/100/m) ** (m*f) - 1))`; 0 when owed ≤ 0. Two-week dates step by 14 days from the anchor (UTC date arithmetic, no time zones); `today` defaults to `${fromMonth}-01` minus one day so a caller without `today` projects from the start of `fromMonth`. Cap two-week steps at `ceil(maxMonths * 26 / 12)`. `loanSeries` passes `today` = last day of `currentMonth` and keeps the last step per month.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Gates, commit `Loans: project two-week payments with semi-annual compounding`.

### Task 3: Loans screen terms

**Files:**
- Modify: `src/lib/ui/LoansView.svelte`, `e2e/loans.spec.ts`

**Interfaces:** Consumes Task 1 `DEFAULT_INTEREST_LABEL`, Task 2 `LoanTerms` fields and `projectLoan(..., { today: todayKey() })`.

- [ ] **Step 1: Failing e2e** `a loan paid every two weeks projects by payment`: seed, create loan with opening -$10,000 dated first of this month, terms rate 6, payment 500, `loan-every-*` = `two-weeks`, `loan-anchor-*` = first of this month, `loan-compounding-*` = `semiannual`, save; expect the projection text to contain "every two weeks"; months-to-go is less than the same terms with `month` selected and payment 500 (fewer, since 26 payments a year). Also: `loan-label-*` visible with value `Interest Payment` when generate is unchecked, hidden when checked.
- [ ] **Step 2:** `npx playwright test e2e/loans.spec.ts --project=chromium` → FAIL.
- [ ] **Step 3:** Implement: selects "Paid every month / every two weeks", date input "A payment date" (shown for two weeks, required), select "Interest compounds monthly / twice a year (Canadian fixed mortgage)", text "Interest label in statements" (shown when generate is off). Copy: "At $X a month" / "At $X every two weeks". Save validates the anchor date when two weeks is chosen.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Gates, commit `Loans screen: payment schedule, compounding and interest label`.

### Task 4: Import into a loan; Set balance on loans

**Files:**
- Modify: `src/lib/ui/ImportView.svelte` (OFX candidates and the `imp-ledger` paragraph), `src/lib/state/app.svelte.ts` (one method beside `setLoanTerms`), `src/lib/ui/LedgerView.svelte:108`, `src/lib/domain/ofxFixture.ts` (`LOAN_QFX`), `e2e/import-files.spec.ts`

**Interfaces:**
- Consumes Task 1 `splitLoanInterest`, `expectedFileBalance`.
- Produces: `app.adjustmentEdits(accountId: string, delta: Cents, date: IsoDate): Edit[]` (payee from `settings.adjustment`, else "Balance adjustment"; category if remembered; `status: 'ok'`, `cleared: 'cleared'`, `source: { kind: 'manual', batchId: 'adjustment' }`).

- [ ] **Step 1: Failing e2e** in `import-files.spec.ts` with synthetic `LOAN_QFX` (three CREDITs: two "Principal X Interest Payment Y" in MEMO, one with Principal in NAME and interest in MEMO; LEDGERBAL positive owed):
  - create loan account with an opening row so the file lands exactly; import → summary "6 in file"… (3 payments + 3 interest), `imp-ledger` shows ok; ledger working equals `-LEDGERBAL`; re-import the file → "already imported" for all six.
  - second case: opening row off by $10.00 → `imp-ledger` warn, tick `imp-adjust`, import → ledger equals `-LEDGERBAL` and one row with payee "Balance adjustment" dated the file's DTASOF.
  - Set balance button visible on the loan's ledger.
- [ ] **Step 2:** `npx playwright test e2e/import-files.spec.ts --project=chromium` → FAIL.
- [ ] **Step 3:** Implement: candidates for an OFX into a loan pass through `splitLoanInterest`; the ledger check compares `projected` with `expectedFileBalance`; on mismatch for a loan show checkbox `imp-adjust` "Also write an adjustment of {delta} dated {date} so {account} matches the file"; on commit fold `adjustmentEdits` into the same `applyEdits` call. LedgerView condition becomes `!account.onBudget`.
- [ ] **Step 4:** Re-run → PASS.
- [ ] **Step 5:** Gates, commit `Import: loan statements bring interest rows and can square the balance`.

### Task 5: Docs, real-file verification, migration checklist

**Files:**
- Modify: `docs/superpowers/specs/2026-09-04-magpie-design.md` §4.8, `docs/HANDOFF.md`
- Create (gitignored, never committed): `private/verify-loan.ts`, `D:\Development\magpie\private\mortgage-migration.md`

- [ ] **Step 1:** §4.8: statements with stated interest, the label, the balance check, Set balance on loans, schedule and compounding with the evidence paragraph (no real figures). HANDOFF: state and the migration pointer.
- [ ] **Step 2:** `private/verify-loan.ts <qfx> <openingCents> <preFileCents>`: parse with `parseOfx`, split with `splitLoanInterest`, sum, print principal, interest, end balance vs `-LEDGERBAL`, and whether every two-week row's interest equals `periodInterest` on the reconstructed balance. Run on the real file; expect the end balance to land exactly and every two-week row reproduced.
- [ ] **Step 3:** Write the migration checklist (real numbers, private only).
- [ ] **Step 4:** Gates, commit docs.
