# Magpie handoff

This file records where the project stands and what is left, so work can resume cold on any machine. Update it at the end of each chunk of work. It is the resume point, replacing a Claude memory note that only existed on the first development machine.

## State as of 2026-12-07

- Live at https://coolblueflame.github.io/magpie/, deployed from `main`. The last feature commit is `4a10d00` (2026-09-07). After it came only this handoff and a fix to two tests that broke once the calendar left September 2026 (2026-12-07).
- Phases 1 to 6 are built (`docs/superpowers/plans/`). The owner has imported a YNAB budget, connected sync, set goals and imported a bank statement.
- The last round shipped:
  - sync status in the nav
  - a month summary line (income, assigned, spent)
  - "to the moon" when Ready to Assign is exactly $0
  - honest before-cutover counts for the shared sheet
  - search across every account, landing on the matching ledger row

## Crypto prices (2026-12-12)

- A tracking account can hold an amount of one coin. Set it from the ledger header with "Hold a coin".
- "Update prices" on Accounts fetches CAD prices from CoinGecko's keyless API and writes one adjustment row per account per day. The app also refreshes once a day per device on opening.
- Design: `docs/superpowers/specs/2026-12-12-crypto-prices-design.md`. The fallback, typing one price per coin, is not built. It becomes the plan if CoinGecko drops its keyless tier.

## Loan statement import (2026-12-12)

- A loan now imports from its lender's QFX. A payment that states "Interest Payment <amount>" gains an interest row, so the loan moves by principal only. The label is set per loan on the Loans screen.
- The import compares the loan with the file's balance (what is owed, sign flipped), and on a mismatch offers an adjustment you can tick into the same import. Set balance also shows on loans.
- Projections follow a two-week schedule and semi-annual compounding when a loan's terms say so. Design and evidence: `docs/superpowers/specs/2026-12-12-loan-statement-import-design.md`. Plan: `docs/superpowers/plans/2026-12-12-loan-statement-import.md`.
- The owner's mortgage migration is a checklist in `private/mortgage-migration.md`, with real numbers, never committed. `private/verify-loan.ts` replays the shipped code on a real file: `npx vite-node private/verify-loan.ts <file.qfx> <openingCents> <preFileCents> <ratePct>`.
- e2e: `reuseExistingServer` lets Playwright test another worktree's preview server if one holds port 4173. Run `CI=1 npx playwright test` whenever more than one worktree is active.

## Picking it up on another machine

1. Clone the repo and run `npm ci`. Read `CLAUDE.md` and the spec before changing anything.
2. `@playwright/test` is pinned exact, and the e2e gate needs its matching chromium: `npx playwright install chromium`. That download lands outside the project, so ask the owner first.
3. `private/` is gitignored, so a clone does not include it. It holds the real exports, `private/NOTES.md` and the `private/verify-*.ts` scripts, and it exists only on the first machine. Copy it across by hand before any import work, and never commit it.
4. The budget data lives in the private data repo, not in this one, so a new browser starts empty. To pull everything down, go to Settings → Sync → "Connect and sync" and enter a fine-grained token (`docs/BEN-PAT-SETUP.md`).
   - Every sync cycle pulls, merges, then saves locally (`src/lib/sync/engine.ts`).
   - `e2e/sync.spec.ts` covers a second browser pulling an edit.
   - Not yet tried on a second real machine.

## To do

1. **Owner feedback from budgeting for real.** It was expected after the week of 2026-09-07, and nothing has shipped since. Ask for it before starting anything below.
2. **Payee cleanup tooling** for what a first import leaves behind. Already built: rename, merge and aliases in `#/payees`, plus Review offering the closest existing payee for an unknown statement descriptor (`8435cb9`).
3. **Investment statement import** from the broker's spreadsheet export (xlsx). The broker's CSV export is the easier route.
4. **Charts:**
   - Texture fill, so series read without colour (colour-vision deficiency, print).
   - Several categories at once. Small multiples would be the form.
   - Assigned vs spent over time (spec §10). The budget header already shows both for one month.
5. **Live sheet link:** read the shared sheet directly instead of importing a CSV export (spec §10).
6. **Mobile helper view:** a read-mostly companion, now that sync exists (spec §10).

Items 2 to 6 are in the order the last notes left them, not ranked. Spec §10 also lists the loan chart and payee suggestions for new descriptors, and both are built (phase 6b, `8435cb9`). A light theme is not planned, since the app is dark only. Spec §11 lists what is out of scope.

## Every change

`CLAUDE.md` has the full gate and deploy rules:
- Before each commit, run check, vitest and Playwright.
- After a push, confirm CI by the full SHA and grep the live bundle for the change.
