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

## Quick add (2026-12-13)

- "+ Add" in the nav, or N anywhere outside a text field, opens `#/add`: the transaction editor with an account select, for entering receipts back to back.
- Enter saves and mounts a fresh editor. Account, date and share carry over; the account is also remembered per device in localStorage (`magpie:quickadd-account`).
- Typing a known payee in any editor fills in that payee's last category (`categoryForPayee`), unless a category was picked by hand.

## Shared sheet link (2026-12-12)

- Magpie keeps the shared expense sheet in step with the ledger through a small script pasted into the sheet (`scripts/sheet-link.js`, set up with `docs/SHEET-LINK-SETUP.md`). Shared bank rows are written to the sheet. The partner's rows come back as claims or person-account rows. Review lists what only the user can settle, including rows typed into the sheet that Magpie can't read.
- Design: `docs/superpowers/specs/2026-12-12-sheet-link-design.md`, with its plan beside it. The synced `sheetRows` table bumped the sync schema to 2.
- Checked live on a copy of the real sheet, with the script at version 2: placement in the sheet's pre-filled default rows, sorting, formulas, totals, text kept as text, writes skipped when the row changed since Magpie read it, and the unreadable-row flag. Connected to the real sheet on 2026-12-13 and checked there: a shared bank row written in date order, a percent change rewriting the same row, the partner's rows arriving in the person account, and no duplicates of rows the CSV import had brought in.
- Purchases the partner paid, entered in their account with a receipt total and their percent, are written to the sheet as their row (`docs/superpowers/specs/2026-12-13-partner-receipts-to-sheet-design.md`). One already in the sheet is linked instead, before the cutover too. Editing such a row shows its receipt, and the outflow must stay the user's share of it.
- `private/verify-sheet-live.ts` runs Magpie's reader over a live sheet without writing: `SHEET_URL=… SHEET_SECRET=… npx vite-node private/verify-sheet-live.ts 2026`.

## Loan statement import (2026-12-12)

- A loan now imports from its lender's QFX. A payment that states "Interest Payment <amount>" gains an interest row, so the loan moves by principal only. The label is set per loan on the Loans screen.
- The import compares the loan with the file's balance (what is owed, sign flipped), and on a mismatch offers an adjustment you can tick into the same import. Set balance also shows on loans.
- Projections follow a two-week schedule and semi-annual compounding when a loan's terms say so. Design and evidence: `docs/superpowers/specs/2026-12-12-loan-statement-import-design.md`. Plan: `docs/superpowers/plans/2026-12-12-loan-statement-import.md`.
- The owner's mortgage migration is a checklist in `private/mortgage-migration.md`, with real numbers, never committed. `private/verify-loan.ts` replays the shipped code on a real file: `npx vite-node private/verify-loan.ts <file.qfx> <openingCents> <preFileCents> <ratePct>`.
- e2e: `reuseExistingServer` lets Playwright test another worktree's preview server if one holds port 4173. Run `CI=1 npx playwright test` whenever more than one worktree is active.

## Loan repayment window (2026-12-13)

- A loan can be repaid as yearly minimums over a window ("Yearly minimums" on the Loans screen: first repayment year, number of years), the shape of an RRSP Home Buyers' Plan withdrawal. Each year owes what is left divided by the years left, by day 60 of the next year.
- The alerts bell lists a year still short from six months before its deadline until it is paid; after the deadline, "Record it" writes an "Added to income" row (`source.batchId` `shortfall:<year>`) that lowers what is owed.
- Design: `docs/superpowers/specs/2026-12-13-loan-repayment-window-design.md`. Rules: `src/lib/domain/repayment.ts`.

## Smaller additions (2026-12-13)

- **Change all shown** on the Search screen points every ticked result at one category or transfer account in one undo entry (`retargetAll` in the store). Splits and rows of the target account are left alone. Built for turning a run of bank-side loan payments into transfers before a lender file is imported.
- **Asset** account kind for things valued by hand (a house, a vehicle, a collection). Set balance on an asset or a loan starts from a plain "Balance adjustment" and leaves the investment payee and category memory alone. Automatic pricing (e.g. collection price sites) would be a new network destination and is not built.
- **Minimum balance** per account (the row's "…" menu). Below it, the Accounts row turns red and the alerts bell lists it until the working balance is back up. Rule: `src/lib/domain/minimum.ts`.
- **Receipts in quick add**: card endings on each account (the "…" menu) pick the account from a typed last four. A person account takes a receipt total and their share %, and the row holds the user's share. Every row of the chosen account within 4 days shows under the form, the ones whose amount fits the receipt first (any whole percent, since the partner may have used another); "Already entered" skips the receipt. Rule: `src/lib/domain/receipts.ts`. "Merge" puts what was typed onto the row instead; on a partner's row from the sheet it also writes the receipt's total and percent to their row (`SheetRowLink.want`, design 2026-12-12-sheet-link §4.7). Rows a person paid keep `Transaction.receipt` (total and their percent) for display beside the share.
- **Receipt reader** in quick add: "Read receipts from a folder" takes a folder of photos (HEIC, JPEG, PNG) and works through them one at a time, prefilling card ending, date and amount with ⚠ (and the reason on hover) on every field it is unsure of; the photo shows beside the form with zoom, pan and turn. OCR runs in the browser (Tesseract.js) with its files served from `public/ocr/` (copied from node_modules by `scripts/copy-ocr-assets.mjs` before dev and build); HEIC goes through libheif-js. Photos are never stored; finished ones are remembered by name, size and date in the `device` table (`receiptPhotosDone`). Rules: `src/lib/domain/receiptText.ts` (text to fields), `receiptPaper.ts` (crop), `receiptQueue.ts`. Design and measurements: `docs/superpowers/specs/2026-12-13-receipt-reader-design.md`. `private/receipts/score-receipts.ts` scores the shipped rules on the owner's photos (OCR cached by `ocr-dump.mjs`, answers in `truth.json`). e2e covers Chromium only; the owner uses Firefox, so check folder picking and HEIC there by hand. A photo that reads few words clearly is tried in all four quarter turns. The payee is suggested from known payees (`receiptPayee.ts`): names, bank descriptors, and header lines remembered on the payee (`receiptLines`) whenever a photo's receipt is saved, merged or marked already entered; `private/receipts/payee-score.ts` scores it against the synced payees. Undoing a save, merge, Already entered or Not an expense also forgets the photo was done and shows it again; in quick add Ctrl+Z reaches the app's undo until something is typed into the new entry (`data-app-undo`).
- **Sums in number fields**: every money and number input carries `use:sums` (`src/lib/ui/sums.ts`); Enter or leaving the field works out `500 - 200` (+ - * / and brackets, `sumOf` in `money.ts`) and writes it back as if typed. Enter on a plain value still does what the field does. A new number field should carry it too.
- **Alerts bell** in the header (`src/lib/ui/AlertsBell.svelte`): conditions to act on, apart from Review's work queue, which no longer counts them. Low balances and repayment years; each entry links to where it is fixed.
- **Earmarks** on tracking accounts: the balance split across goals (budget categories) from a start date; price moves spread by bucket size, transfers carry their budget category into its bucket. Design: `docs/superpowers/specs/2026-12-13-earmarks-design.md`. Rule: `src/lib/domain/earmarks.ts`.
- The owner's mortgage is migrated (2026-12-13): lender file imported, two-week transfers matched, interest twice-yearly compounding confirmed against every interest row in the file.

## Review and sheet polish (2026-12-14)

- **Review**: payee and memo are editable on each row; a changed payee merges the old one into it, so later statements with the old descriptor land on the new name. A row click (or Edit…) opens the full editor for splits and sharing. A transfer to a tracking account asks for its budget category there.
- **Transfer with …** in Review: a move imported from both sides (a card payment and its chequing row, a savings transfer) joins into one transfer in one click; the other row is deleted and its bank id kept on the far side, so re-importing either file adds nothing. Rule: `src/lib/domain/transferPair.ts` (opposite amount to the cent, another account, within 7 days, never a card charge, nothing shared, split or before the cutover). On the owner's data it offered 5 pairs (three card payments, a savings transfer, one into the shared account) and no false ones once card charges were excluded (`private/verify-twins.ts`).
- **Category picker** filters as you type, across group, category and account names (`src/lib/ui/pickerOptions.ts`).
- **Editor**: Split sits under Category, Shared with under Split. Click outside an unchanged editor closes it; with changes it asks to save or cancel first.
- **Shared rows** read as their category ("Groceries · shared 35%"), not "Split (2)".
- **Sheet**: What is "Category - memo" when a row has a memo. Payments between the user and the partner (a whole transfer to or from her account after the cutover) are Magpie rows too, as the payer paying it all at the other's 100% (`writesAsPayment` in `sheetLink.ts`). The owner reconciled the partner's account against the sheet on 2026-12-14 to within 3 cents (a hand-typed 2026 carry-over was $18.20 stale; a payment was missing from the sheet).
- A bank memo on a payment or shared row goes into the sheet as the bank wrote it, account digits included. Decided with the owner (2026-12-14): fine as is, since the sheet is private to the two of them; no filtering wanted.

## Category view and the expense report (2026-12-14)

- **Lifetime** stat on the budget: a category's net activity over all time, money back in netted against spending, assignments never counted.
- **Review** is wider (1600px), payee and memo wrap, and Transfer with … sits under Confirm and Edit.
- **Category view** (`#/category/<id>[/<YYYY-MM>]`): a category's name on the budget opens its lines for the budget's month, any month, or all time, with Activity and Lifetime totals and the editor on a row click. Lines and amounts: `src/lib/domain/categoryView.ts` (the budget's own `lineEffect`, so totals match the budget).
- **Receipt photos** (Part B, plan `docs/superpowers/plans/2026-12-14-receipt-photos.md`): any transaction's editor (ledger, category view, Review, quick add's rows) has Photos: attach (HEIC too), view, remove. Quick add has "Keep this photo with the transaction", off unless the category's budget menu has "Keep receipt photos" on; Save and Merge keep it, Already entered never does. A photo is re-encoded as a JPEG (2400px, quality 0.85, no metadata; `src/lib/receipts/keepPhoto.ts`). Rows are the `photos` table in active.json (schema 3, which also types Part C's fields); bytes live in the device-only `photoData` table and in the data repo at `receipts/<id>.jpg`, uploaded after each cycle's JSON push and listed through the Git Trees API (`src/lib/sync/photos.ts`, the engine's `syncPhotos`). A photo from another device downloads on first view; one not uploaded yet shows "Not synced yet". `commitEdits` deletes a deleted transaction's photos in the same undo entry (`src/lib/domain/photos.ts`); joining two rows moves the twin's photos. Measured on three of the owner's HEIC photos: 596 to 784 KB each, above the spec's 300 to 600 KB target; quality or size is the knob if the repo grows too fast. The JSON backup carries photo rows but not their images.
- **Expense report** (Part C, plan `docs/superpowers/plans/2026-12-18-expense-report.md`, built 2026-12-19): the editor has a Tax button beside Split with GST and PST boxes (per line when split), open by themselves when the row has tax or a chosen category keeps receipt photos. Tax is typed as printed; a shared or partner-paid row stores the user's share, and a partner-paid row shows the receipt's tax again when reopened (a shared row reopens as its split, its own line showing the share). `carryTax` (`src/lib/domain/tax.ts`) keeps tax through every rebuild of a row's lines. Settings has an Expense report section (heading, subheading "Expense Report" by default, name, signature kept as a `signature` photo). The category view's "Export expense report" takes the ticked rows or the month's outflows (All time needs ticks), lists problems (no photo, no tax, already reported, photo not on this device) with Export anyway or Cancel, downloads `<Heading> - <Name> <Mon YYYY>.zip`, and stamps the rows "Reported <date>" as one undo step. Photos are now drawn on white before re-encoding, so a transparent PNG signature is not a black box.

## Picking it up on another machine

1. Clone the repo and run `npm ci`. Read `CLAUDE.md` and the spec before changing anything.
2. `@playwright/test` is pinned exact, and the e2e gate needs its matching chromium: `npx playwright install chromium`. That download lands outside the project, so ask the owner first.
3. `private/` is gitignored, so a clone does not include it. It holds the real exports, `private/NOTES.md` and the `private/verify-*.ts` scripts, and it exists only on the first machine. Copy it across by hand before any import work, and never commit it.
4. The budget data lives in the private data repo, not in this one, so a new browser starts empty. To pull everything down, go to Settings → Sync → "Connect and sync" and enter a fine-grained token (`docs/BEN-PAT-SETUP.md`).
   - Every sync cycle pulls, merges, then saves locally (`src/lib/sync/engine.ts`).
   - `e2e/sync.spec.ts` covers a second browser pulling an edit.
   - Not yet tried on a second real machine.

## Backlog work (2026-12-19)

- **Payee on several rows** (plan `docs/superpowers/plans/2026-12-19-payee-on-several-rows.md`): the ledger's bulk bar has a Payee box and "Set payee of N rows". Each ticked row's old payee is merged into the typed one (all its rows move, its name becomes an alias), as Review's payee edit does; the bar says "Also moves N other rows from this payee" first. A row with no payee just takes it; a row already on it is left alone. One undo step. Store: `setPayeeAll` and `payeeAllPreview`; domain: `payeeFold`.
- **Investment activity import** (plan `docs/superpowers/plans/2026-12-19-investment-import.md`): an xlsx in the import screen whose header names Transaction Date, Action, Net Amount and Currency is read without a library (`src/lib/domain/xlsx.ts`) and turned into ordinary import candidates (`investImport.ts`), so skipping and matching work as for any file. Cash rows book their net amount; trades (Activity Type "Trades", or a symbol and quantity under a buy or sell action) book nothing and say "Bought 10 XYZ at 52.10". US dollar cash rows convert at the Bank of Canada's Valet rate for their date or the business day before (`src/lib/prices/bankOfCanada.ts`; keyless, `Access-Control-Allow-Origin: *`, checked 2026-12-19), the US amount in the note; if the Bank can't be reached the file waits. A file of several Account # values asks which; the choice is remembered on the account. "Current value of the account" books the difference as a balance adjustment in the same undo step. **Not measured on a real export** (none in `private/`): assumed Net Amount is positive for cash in. The reader handles prefixed XML, zip64, 1904-dated workbooks and moved columns (a row's id comes from the named columns, normalised); an .xls is named as such. Run `npx vite-node private/verify-invest.ts <activity.xlsx>` on a real file before trusting it; it prints how each Action and Activity Type was read.
- **Charts** (plan `docs/superpowers/plans/2026-12-19-charts.md`): "Assigned and spent" per month for one category or the whole budget (YNAB's assigned before the cutover, Ready to Assign never counted), and "Spending by category, side by side": small charts on one shared scale, the six biggest spenders in the range until "Choose categories" is used (not saved). Bar charts space month labels by their width. Series: `assignedSpentSeries`, `topSpenders` in `charts.ts`.
- **Receipt inbox** (plan `docs/superpowers/plans/2026-12-19-receipt-inbox.md`): `#/inbox` (nav "Inbox", with a count) takes or chooses photos on a phone, converts them as attached photos are, and keeps them as `photos` rows of kind `inbox` that sync to the data repo like any photo. Quick add's "Read the inbox (N)" works through them oldest first, as it does a folder: Save or Merge with "Keep this photo" ticked attaches the stored picture as it is (no second conversion); anything else deletes it; Ctrl+Z puts it back in the inbox and the pass. A photo whose picture hasn't reached the computer is left out and counted. The nav wraps on a phone. Not tried on a real phone yet: check taking a photo, a sync from the phone, and reading it on the computer.

## To do

1. **Version 1.0.0** once the owner says the current round of categorising and budgeting is done (now 0.9.0; the versioning rule is in `CLAUDE.md`).
2. **Owner feedback from budgeting for real.** The owner finishes reviewing transactions and starts the budget tools from 2026-12-14, and will send feedback then. Ask for it before starting anything below.
3. **Backlog, planned with the owner on 2026-12-18.** Each starts when the owner says go. In this order unless the owner says otherwise:
   - **Similar payees:** years of imports left several payees for one place. Where a payee is set or changed (Review, the editor), list existing payees with similar names (the matcher's name similarity), each with a tick box, and "Merge these into it" in one undo entry. And a "Find duplicates" view on the Payees screen grouping likely duplicates for a cleanup sitting. Built so far: rename, merge and aliases in `#/payees`, and Review offering the closest payee (`8435cb9`).
   - **Tick rows in Review and Search:** the ledger's bulk bar (one category, confirm, and the rest) in both, e.g. ten new rows from one store confirmed with one category.
   - **Fix-up batch (approved by the owner):** the category view's All time list shows the latest 200 rows with "Show more"; photo uploads run after the JSON sync settles, so edits are not held behind a long upload; a live photo whose transaction is deleted (on another device, at the same moment) is tombstoned on the next sync. Photo bytes are not cleared from the device (about 60 MB a year; clearing safely is fiddly), by the owner's agreement. Also the expense report review's deferred minors (2026-12-19): a signature not on this device leaves the PDF unsigned without a listed problem; PDF text is measured before WinAnsi mapping (NFC-normalise, measure the mapped string); a ticked row that leaves the category view keeps Export disabled until navigating away; joining two rows keeps only the kept row's tax; a transaction with two lines in one category puts its photos in the zip twice. And the investment import review's (2026-12-19): the current-value adjustment (and Set balance) counts future-dated rows but is dated today, so balance as of today; adjustment rows can be matched by a later import row of the same cents, so leave `batchId: 'adjustment'` rows out of `planImport`'s match pool.

Spec §10 also lists the loan chart, payee suggestions for new descriptors and the live sheet link, and all three are built (phase 6b, `8435cb9`, and the sheet link above). A light theme is not planned, since the app is dark only. Spec §11 lists what is out of scope. Work expenses: reimbursable expenses go to their own category and no employer account is kept; what is owed is that category's balance.

## Every change

`CLAUDE.md` has the full gate and deploy rules:
- Before each commit, run check, vitest and Playwright.
- After a push, confirm CI by the full SHA and grep the live bundle for the change.
