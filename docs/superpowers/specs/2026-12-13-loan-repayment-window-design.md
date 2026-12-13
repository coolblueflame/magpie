# Loan repayment window: yearly minimums with a deadline alert

Approved by the owner 2026-12-13.

## Why

The owner has an RRSP Home Buyers' Plan withdrawal, kept as a loan account. Canada's rules
(CRA, "How to repay the amounts withdrawn from your RRSPs under the HBP"): the balance is repaid
over 15 years, each year's minimum is what is owed divided by the years left, and a contribution
counts toward a year when made in that year or in the first 60 days of the next. Any part of a
year's minimum not repaid is added to that year's income. The owner will often not repay, so
the point is a warning, early enough to decide, before each deadline. The Lifelong Learning Plan
works the same way over 10 years, so nothing here names the HBP.

## Goals

- A loan can carry a repayment window: first repayment year and number of years.
- For each year: the minimum, what was repaid toward it, what is still needed, the deadline.
- From six months before a deadline, a Review entry (and the Review badge) until that year's
  minimum is met. No snooze: it stays until paid. (The owner chose this over monthly repeats.)
- After a deadline with a shortfall, a Review entry offers to record it as added to income,
  which lowers what is owed so later minimums stay right.

Non-goals: tax calculation, the start-year rules (the owner types the first year), reminders
outside the app.

## Approaches

1. A single deadline date with a countdown. Rejected: nothing is due at the end of the window;
   the cost lands every year.
2. A repayment window with yearly minimums and a Review alert. Chosen.
3. A general reminders feature. Rejected as more than the need.

## Rules

- `LoanTerms.repayment?: { firstYear: number; years: number }`. Absent means none.
- Deadline of year Y: day 60 of Y+1 (March 1, or February 29 in a leap year).
- Alert from: the deadline's date six months earlier (September 1 for a March 1 deadline).
- Owed at the start: the loan's owed balance from every row dated before January 1 of the first
  year. Year Y's minimum is the owed amount entering Y divided by the years left, rounded to the
  cent; the last year's minimum is everything still owed.
- Credits (rows into the loan, amount > 0) dated within year Y count toward Y in full; an excess
  lowers later minimums. Credits dated January 1 to the deadline of Y+1 fill Y's remainder first,
  and what is left of them counts toward Y+1.
- A shortfall row is a manual transaction on the loan with `source.batchId` `shortfall:<year>`,
  dated that year's deadline, payee "Added to income", amount = the shortfall. It settles year Y
  and is not a credit. Recording it is one undo entry.
- Owed entering Y+1 is the ledger's owed at the end of Y, less the credits from Y+1 that went to
  Y and Y's shortfall row.
- When a loan has a window, the Loans screen shows the window's status instead of the
  standard-payment projection (a loan with no regular payment would read as "never falls").

## Implementation

1. `src/lib/domain/repayment.ts` (+ test): `repaymentDeadline`, `repaymentAlertFrom`,
   `repaymentYears(account, transactions)`, `repaymentAlerts(accounts, transactions, today)`.
2. Store: `recordShortfall(accountId, year)`; `setLoanTerms` already saves the window.
3. Review: a Loans section; the nav badge counts its entries.
4. Loans screen: the window's inputs and its status line.
5. e2e with a fixed clock: set a window, see the alert, pay it off, see it go; a missed year
   recorded and undone.
