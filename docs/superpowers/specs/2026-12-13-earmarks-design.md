# Earmarks on tracking accounts (design, 2026-12-13)

## Why

Registered investment accounts (a TFSA, an RRSP) hold money meant for big goals: a renovation,
retirement, a child's education. Putting them on budget would push every market swing into
Ready to Assign, and because category balances carry forward and are never forgiven, a bad
month would become overspending to cover from income. Earmarks show how much of a tracking
account belongs to each goal while the swings stay off the budget.

## Goals

- Split a tracking account's balance across goals, each goal a budget category, plus
  "Unassigned" for the rest.
- Market movement (gains, losses, interest) spreads across the buckets in proportion to their
  size, so each goal grows and shrinks with the account.
- New money transferred in from a budget account fills the bucket of the budget category the
  transfer already carries; money transferred out to a budget account comes out of its
  category's bucket.
- Setting up needs no past transactions marked: pick a start date and type the split as it
  stands that day.

## Non-goals

- Nothing on the budget changes. A contribution still shows as spending from its category; a
  bucket's growth is never budget income.
- No per-holding tracking. A goal rides the whole account; money meant to sit only in the
  secure holdings goes in its own Magpie account (e.g. "TFSA secure"), with its own earmarks.
- No automatic rebalancing or targets per bucket.

## Approaches considered

1. **Goals are budget categories** (chosen by the owner). Contributions and withdrawals across
   the budget boundary already carry a category, so tagging is automatic.
2. Goals as their own list: free of the budget, but every contribution tagged by hand.
3. Put the accounts on budget with a "market swings" buffer category: no new feature, but the
   buffer must be pre-funded from income and fights the carry-forward rule every bad month.

## Design

- **Data.** `Account.earmarks?: { start: IsoDate; split: { categoryId, amount }[]; moves: EarmarkMove[] }`
  on tracking accounts. An `EarmarkMove` is `{ id, date, from?: categoryId, to?: categoryId, amount }`
  (an absent side is Unassigned). Kept on the account row like loan terms, so undo and sync need
  nothing new and the sync schema stays 2.
- **Amounts are derived, never stored.** Replaying the account's rows from the start date:
  - opening: the balance of every row dated before the start, divided by the split, the rest
    in Unassigned;
  - a later move counts after its day's rows: whoever moves money is looking at that day's
    figures, price updates included;
  - a transfer whose line carries a budget category moves that bucket by the line's effect;
  - a transfer without a category (e.g. from another tracking account) lands in Unassigned;
  - every other row (price moves, interest, set balance) spreads across the buckets by their
    current size, cents shared by largest remainder so the buckets always sum to the balance.
    With nothing positive to spread over, it lands in Unassigned.
- **A bucket can go negative** (more withdrawn for a goal than it held). It shows in red rather
  than borrowing from other buckets silently.
- **Screen.** The tracking account's ledger gets an Earmarks panel: each goal's amount and
  Unassigned, "Start earmarking" (date, then a line per goal) when none exist, and "Move"
  (from, to, amount, date) after. Undo covers every change.

## Left to the builder

- Same-day ordering beyond moves-before-rows, rounding details, panel layout.
- Whether a bucket for a deleted category shows by its last name or folds into Unassigned.
