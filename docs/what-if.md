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
| Budgeted | The category's goal, or what is already assigned to that month if that is more | The same |
| Spent | Exactly what is budgeted | The category's average over the last 12 complete months, the budget row's own "Avg (12 mo)" |
| Income | The average monthly income into Ready to Assign over the last 12 complete months, or a figure the user types | The same |

The current month counts what has already happened, plus whatever is left of the assumed amount. A post-dated row counts the same way in its month. The screen states all of this, with the income figure.

## Decisions made without asking

The owner reviewed the four that change what the numbers mean (1, 2, 3 and 7) on 2026-12-25: 1, 3 and 7 stay as built, and 2 gained the typed figure.

1. **The budget slider moves spending too under Planned budgets**, because that baseline means "you spend what you budget": a lower budget keeps the category flat and raises the total. Under Average past spending only the budget moves, so a category budgeted below its average runs down and the total stays put.
2. **Income is an average of past income, unless the user types a figure** (owner's choice, 2026-12-25). Magpie stores no expected income, and an opening balance recorded as income inside the last 12 months inflates the average. The typed figure is one for the whole mode, since the baseline and every scenario share it; it is kept on the device beside the scenarios, and $0 means no more income.
3. **A one-off or recurring cost is on top of the budget.** It is not funded by itself, so its category goes down until the budget is raised as well. That is the question being asked: can this category absorb it?
4. **The 12 months start with the current one**, so a purchase this month can be tried.
5. **A budget change starts next month.** This month's budget is already set.
6. **A category with no goal and nothing assigned is planned at $0.** The screen says how many there are.
7. **A month assigned less than the goal is planned at the goal**, since future months are often partly funded. This is the budget's own "Fill all goals" rule. A month deliberately held under its goal is therefore overstated.
8. **Hidden categories** keep their balance and what is assigned to them, but no goal or spending is assumed for them, and they are not listed. A change on one is labelled and not counted.
9. **Ready to Assign is shown as of each month's end.** Money already assigned to later months is not taken off early, so this month's figure can be higher than the budget screen's.
10. **"Anything" in "first month anything goes negative"** is a visible category, Ready to Assign or the total. The Difference column lists what is below zero in a month where the baseline is not.
11. **A change that can't count is kept and labelled, never dropped silently**: a month gone by, a deleted or hidden category, a second slider on one category.
12. **Scenarios live on this device only.** They are not synced and not in the JSON backup. That needs no schema change, and nothing hypothetical can reach the data repo. "Delete all data" removes them.
13. **What If has its own undo.** On that screen Ctrl+Z and the History panel hold scenario edits only, and never reach the real budget's history.
14. **It is its own screen, not an overlay on the budget**, so there is never an editable real number on screen while the mode is on.
15. **A slider changes nothing until it is moved.** Months may already be assigned differently, and one flat amount for all 11 is itself a change. The note under it shows the range.
16. **Money that came back into a category is not counted on.** A category that took in more than it spent over the last 12 months is assumed to spend $0, not to earn.
17. **Uncategorised rows are in the total but count toward no budget**, so that spending may be counted twice. The screen warns while there are any; clearing Review first gives the best numbers.

## Not in V1

- No "apply to real budget".
- No tracking accounts, loans or interest: the total is the on-budget accounts.
- No syncing, copying or side-by-side comparison of scenarios.
