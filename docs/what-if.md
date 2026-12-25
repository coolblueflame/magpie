# What If mode

Try a change and see what it does to the next 12 months, without touching real data. Branch `what-if`, not merged and not pushed.

## Plan

1. **Projection engine** (`src/lib/domain/whatIf.ts`, pure, with its test beside it).
2. **Scenario storage** (`src/lib/state/scenarios.svelte.ts`, over one key in the device-only table).
3. **Screen** (`#/what-if`, `src/lib/ui/WhatIfView.svelte`).
4. **Polish**: phone width, screenshots, an independent review, fixes.

Each milestone is one commit behind the full gates (check, vitest, build, Playwright).

## How it works

There is no second rollover. A projection is the real `computeBudget` run on a copy of the real rows plus hypothetical ones:

- `projectionInput(real, groups, basis, changes)` returns a new `BudgetInput`: the real rows, an assignment for each planned month, and one made-up transaction per category and month for the spending or income still expected. Made-up rows sit in a made-up on-budget account, so no real account is involved.
- `project(input, months)` runs `computeBudget` once per month on the rows dated up to that month's end. Each column is therefore what the budget screen would show at the end of that month, negatives carried and all.
- The baseline is the same call with no changes. A scenario differs only by its changes.

## What the baseline assumes

| | Planned budgets (default) | Average past spending |
|---|---|---|
| Budgeted | The amount already assigned to that month, or else the category's goal | The same |
| Spent | Exactly what is budgeted | The category's average over the last 12 complete months, the budget row's own "Avg (12 mo)" |
| Income | The average monthly income into Ready to Assign over the last 12 complete months | The same |

The current month counts what has already happened, plus whatever is left of the assumed amount. A post-dated row counts the same way in its month. The screen states all of this, with the income figure.

## Decisions made without asking

Those marked **review** change what the numbers mean.

1. **review: the budget slider moves spending too under Planned budgets**, because that baseline means "you spend what you budget": a lower budget keeps the category flat and raises the total. Under Average past spending only the budget moves, so a category budgeted below its average runs down and the total stays put.
2. **review: income is an average of past income.** Magpie stores no expected income, and without any the total would only fall. An opening balance recorded as income inside the last 12 months inflates it.
3. **review: a one-off or recurring cost is on top of the budget.** It is not funded by itself, so its category goes down until the budget is raised as well. That is the question being asked: can this category absorb it?
4. **The 12 months start with the current one**, so a purchase this month can be tried.
5. **A budget change starts next month.** This month's budget is already set.
6. **A category with no goal and nothing assigned is planned at $0.** The screen says how many there are.
7. **$0 assigned counts as not assigned yet**, so the goal is used. The budget's "Fill all goals" reads it the same way.
8. **Hidden categories** keep their balance, but no goal or spending is assumed for them, and they are not listed.
9. **Ready to Assign is shown as of each month's end.** Money already assigned to later months is not taken off early, so this month's figure can be higher than the budget screen's.
10. **"Anything" in "first month anything goes negative"** is a visible category, Ready to Assign or the total. Something already below zero in the baseline is told apart from what the scenario causes.
11. **A change that can't count is kept and labelled, never dropped silently**: a month gone by, a deleted category, a second slider on one category.
12. **Scenarios live on this device only.** They are not synced and not in the JSON backup. That needs no schema change, and nothing hypothetical can reach the data repo. "Delete all data" removes them.
13. **What If has its own undo.** Ctrl+Z on that screen undoes scenario edits and never reaches the real budget's history.
14. **It is its own screen, not an overlay on the budget**, so there is never an editable real number on screen while the mode is on.

## Not in V1

- No "apply to real budget".
- No tracking accounts, loans or interest: the total is the on-budget accounts.
- No syncing, copying or side-by-side comparison of scenarios.
