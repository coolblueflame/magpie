# Loan statement import (short design)

## Intent

A mortgage should come in from the bank's QFX like any other account, instead of hand-entered
balance adjustments, and keep the payoff projection (spec §4.8). The bank's file does not bring
interest as its own rows: each payment is one CREDIT for the whole amount, and the split is text
in NAME or MEMO ("Principal 210.40 Interest Payment 512.94"). Imported as it stands, the loan
falls by the whole payment instead of the principal.

Goals: the loan moves by principal only, interest is visible as rows, the file's balance is a
cross-check with a one-click fix, payments pair with the paying account as transfers, and the
projection follows a two-week payment schedule and the loan's compounding, because over a
25-year horizon a small per-period difference moves the payoff date and the total interest.
Non-goals: a bulk "link as transfers" tool, parsing the principal figure, variable rates.
Anti-goal: anything keyed by institution; any automatic write the owner did not choose.

## Approaches considered

1. **Expand candidates before planning (chosen).** A pure function turns each payment that
   states "<label> <amount>" into two candidates: the payment as it is, and an interest row
   `-amount` with external id `<payment id>:interest`. Everything downstream (skip, match,
   create, idempotency, undo) is the existing pipeline unchanged.
2. Rewrite the payment row to its principal amount. Loses the interest from view and breaks
   pairing: the paying account sent the whole payment.
3. Split inside `planImport` per account kind. Same result as 1, but puts loan rules in the
   generic resolver that every importer shares.

For the projection: a monthly equivalent of the two-week payment (rejected by the owner: it
ignores the earlier principal reduction, which compounds over decades); a day-by-day balance
simulation (exact for any schedule, but more machinery than two fixed period lengths need);
**a per-period rate from the loan's compounding (chosen)**, fitted against the real rows.

## Design

- **Recognising interest.** `LoanTerms.interestLabel?: string`, per-account user data; absent
  means the default "Interest Payment", empty turns it off. A candidate on a loan account is
  split when it is a credit, its NAME and MEMO text contains the label followed by an amount
  (commas allowed, case ignored), and that amount is above zero and at most the payment.
  Otherwise it stays whole and the balance check surfaces it. The interest row's descriptor is
  "Interest", the payee generated interest rows use.
- **Generated and imported interest are exclusive.** The label applies only when "Post monthly
  interest" is off; the Loans screen shows the label field only then.
- **Balance check.** For a loan the file's balance is compared as `-|LEDGERBAL|`, so either sign
  convention a bank uses works. On a mismatch the preview offers an unticked "Also write an
  adjustment of $X dated <file date>", applied in the same undo entry as the import. Unticked
  by default because the file's balance can be stale.
- **Set balance** shows on loans too.
- **Pairing.** No new code: the matcher already links a file row to the far side of an existing
  transfer. The paying account's rows are turned into "Transfer to <loan>" in the editor
  *before* the loan's file is imported (a row's bank id survives the edit). Converting after
  the import would double each payment on the loan. Payments with no transfer stay own rows.
- **Projection: schedule and compounding.** `LoanTerms` gains two optional fields, absent
  meaning today's behaviour:
  - `schedule`: `{ every: 'month' }` or `{ every: 'two-weeks', anchor: IsoDate }`, where the
    anchor is any one payment date. `standardPayment` is per payment.
  - `compounding`: `'monthly'` (j/12 a month, the existing arithmetic, kept exact) or
    `'semiannual'` (the Canadian fixed-mortgage convention).
  - Interest per period is `owed × ((1 + j/m)^(m × f) − 1)`, rounded to the cent, where m is 2
    or 12 compounding periods a year and f is the period as a fraction of a year: 14/365 for
    two weeks, 1/12 for a month. Monthly compounding with monthly payments stays
    `owed × j / 1200` exactly.
  - **Evidence.** Backing the interest out of the owner's file (balance before each payment
    reconstructed from the closing balance and the principal of each row), every one of the
    two-week rows is reproduced to the cent by semi-annual compounding over 14/365 of a year at
    a round nominal rate. Per-period 1/26, simple daily, and simple per-period rates all miss
    rows. The two older monthly rows fit no model to the cent (closest: simple daily at a
    different round rate, one cent off), so the monthly semi-annual formula uses the textbook
    1/12 and is labelled reasoned, not verified. A unit test pins the two-week formula with
    synthetic numbers built the same way.
  - Two-week projections step payment by payment on dates `anchor + 14k` after today; the
    Loans screen still reports a payoff month, months to go and total interest, and the chart
    plots the balance at each month's last payment.
  - Generated interest rows (`dueInterest`, loans with no statements) are unchanged: monthly,
    `j/1200`.

## Left to the builder

File placement (`src/lib/domain/loanImport.ts` beside `loans.ts`), test cases, copy, the
terms form's layout (schedule select, anchor date shown for two weeks, compounding select,
interest label shown when interest is not generated). Spec §4.8
and `docs/HANDOFF.md` updated. The owner's migration is a checklist kept in `private/`.
