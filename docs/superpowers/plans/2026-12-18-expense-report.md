# Tax and the Expense Report Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** GST and PST on transaction lines, report settings with a signature, and an "Export expense report" in the category view that downloads one zip holding a PDF table and every receipt photo.

**Architecture:** Tax is `Line.tax` (schema 3 already types it); one domain helper carries it across every place that rebuilds a row's lines. The report is three pure domain modules (rows and problems, a stored zip writer, a PDF 1.4 writer) fed by the category view; the browser only measures text, fetches photo bytes and downloads a blob. Report settings live in the synced `settings` row; the signature is a `signature` photo (Part B's table and sync).

**Tech Stack:** Svelte 5, TypeScript, Dexie, Vitest, Playwright. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-receipts-and-expense-report-design.md`, Part C and "Schema 3 carries all of it".

## Global Constraints

- No new dependencies; the PDF and the zip are written by hand ("PDF 1.4, the standard Helvetica fonts, ruled lines, the signature embedded as a JPEG"; zip "stored method ... with CRC-32 and UTF-8 names").
- No schema bump: `Line.tax`, `Transaction.reportedOn`, `Settings.report` and `photos` exist (schema 3).
- Nothing personal in the repo: no organisation, real name, signature, payee or amount from `private/`. Tests use made-up names ("Example Org", "Pat Example") and synthetic images.
- Characters outside WinAnsi print as "?" in the PDF.
- Landscape letter (792 x 612 pt); 18 rows a page.
- No em dashes in user-facing copy. Version stays 0.9.0.
- Gates before every commit, in order: `npm run check`, `npx vitest run`, `npm run build`, `CI=1 npx playwright test`; judged by exit codes.

## Decisions made in this plan (the owner reviews these)

1. **Tax is typed as printed on the receipt (decided with the owner, 2026-12-18).** On a plain row that is the line's tax. On a shared or partner-paid row Magpie stores your share, scaled by your line's amount over the receipt's total (`Math.round`); reopened, the boxes show the stored share worked back to the receipt (a cent off is acceptable to the owner). Labels stay "GST" and "PST", with a hint "on the receipt; your share is kept" on those rows. The owner expects shared work expenses to be rare, so this path stays simple.
2. **Rebuilds keep the tax, scaled.** When Magpie rebuilds lines without the editor (re-split at a new percent, the sheet's numbers, confirming in Review, changing category for many rows, a join), a taxed line's tax moves to the matching new line and is scaled by the new amount over the old, so the tax rate stays the same. A rebuild with no matching line drops it.
3. **Tax fields appear on demand (approved by the owner).** A "Tax" button beside Split shows GST and PST (per line when split). They show on their own when the row has tax, or when a chosen category has "Keep receipt photos" on.
4. **Validation:** each tax is zero or more, and GST plus PST can't exceed the line's amount. A tax entered as 0 counts as entered (no "no tax" problem); empty means not entered.
5. **Selection (approved by the owner):** ticked rows; with none ticked, the shown month's outflows. In All time with nothing ticked the button is disabled ("Tick the rows to export").
6. **Report order:** oldest first (date, then the category view's own order); photos are numbered in that order.
7. **Zip name across months:** `Oct-Nov 2026`, or `Dec 2025-Jan 2026` across years.
8. **Photo bytes not on this device** (another device's photo not uploaded yet): named in the problem list; the export goes on without that file.
9. **Problems are shown once, before building (approved by the owner: a warning to click past, never a block)**, with "Export anyway" and "Cancel"; with no problems it exports straight away.
10. **Export stamps `reportedOn`** on each exported line's transaction in one undo entry ("Exported the expense report", with Undo).
11. **The PDF repeats the heading block and table header on every page**; TOTALS and the signature block are on the last page only. Empty rows show "$ -" in the Total column, as the owner's sheet does.
12. **Amounts:** `$` at the cell's left, the number at its right, thousands separated ("1,234.56"); zero prints "-"; a refund prints "-12.34".

## Review Focus

1. A taxed row edited through a path that rebuilds its lines (Review confirm, retarget, re-split, sheet numbers, join, merge): the tax must survive, scaled where the amount changed. Task 2 pins each path.
2. A ticked row whose photo is on another device and not uploaded yet: named in the problems, never a zero-byte or broken file in the zip. Task 8 e2e.
3. Payee or memo with emoji, accents, slashes or colons: the PDF prints accents (WinAnsi) and "?" for the rest; file names stay valid on Windows. Tasks 4 and 6.
4. 18 rows make one page; 19 make two, with TOTALS only on the second. Task 6.
5. A ticked refund (inflow): prints negative and the totals net it. Task 4.

---

### Task 1: Tax in the draft, the editor's rules, and `carryTax`

**Files:**
- Create: `src/lib/domain/tax.ts`, `src/lib/domain/tax.test.ts`
- Modify: `src/lib/domain/transactions.ts` (LineDraft, TxDraft, draftFromTransaction, fieldsFromDraft, lineOf)
- Test: `src/lib/domain/transactions.test.ts`

**Interfaces:**
- Produces:
  - `type Tax = { gst: Cents; pst: Cents }` (export from `tax.ts`; `Line.tax` keeps its inline type, structurally equal)
  - `LineDraft.tax?: Tax`, `TxDraft.tax?: Tax` (the one-line row's tax)
  - `taxProblem(tax: Tax | undefined, amount: Cents): string | null` — "Tax can't be negative." or "GST and PST add up to more than the amount."
  - `carryTax(before: Line[], after: Line[]): Line[]`
  - `subtotalOf(total: Cents, tax: Tax | undefined): Cents` (total − gst − pst, signed as total)

- [ ] **Step 1: Failing tests in `tax.test.ts`**
  - `carryTax keeps a one-line tax when the amount is unchanged`: before `[{amount:-6255, memo:'', categoryId:'c', tax:{gst:245,pst:294}}]`, after `[{amount:-6255, memo:'', categoryId:'d'}]` → after[0].tax `{gst:245,pst:294}` (one line to one own line carries even when the category changes).
  - `carryTax scales by the new amount`: before one line -10000 tax `{500,700}`; after `sharedLines` output of -10000 at 40% (own line -6000, transfer line -4000) → own line tax `{300,420}`, transfer line no tax.
  - `carryTax matches split lines by category`: two taxed lines (c1, c2) → after lines c2, c1 in swapped order keep their own tax.
  - `carryTax drops tax with no match`: before split c1 taxed + c2; after single line on c3 with a transfer line → no tax anywhere.
  - `carryTax leaves a line that already has tax alone`.
  - `taxProblem`: `{gst:-1,pst:0}` → negative message; `{gst:5000,pst:2000}` on -6000 → more-than message; on +6000 (a refund) the same; `{0,0}` → null; undefined → null.
  - `subtotalOf(6255, {245,294})` → 5716; `subtotalOf(-1000, {50,60})` → -890; `subtotalOf(500, undefined)` → 500.
  - Rounding: scaled values use `Math.round`.

- [ ] **Step 2: Failing tests in `transactions.test.ts`**
  - `draftFromTransaction carries tax`: a one-line taxed row → `draft.tax` set; a split → each `lines[i].tax`.
  - `fieldsFromDraft writes tax`: one-line draft with `tax` → `lines[0].tax`; split draft line tax → that line's tax; a draft line without tax → no `tax` key.
  - `fieldsFromDraft rejects a bad tax` with `taxProblem`'s message.

- [ ] **Step 3: Run** `npx vitest run src/lib/domain/tax.test.ts src/lib/domain/transactions.test.ts` — Expected: FAIL (no module / no tax).

- [ ] **Step 4: Implement.** `carryTax` rule: if `before` has exactly one taxed line and `after` has exactly one line without `transferAccountId` (or exactly one line), carry to it; otherwise each taxed before-line goes to the first unused after-line with the same `categoryId` and `transferAccountId`. Scale each part by `after.amount / before.amount` when they differ (and before.amount is not 0). Never overwrite an after-line that has tax.

- [ ] **Step 5: Run** the same command — Expected: PASS. Then the full gates.

- [ ] **Step 6: Commit** `src/lib/domain/tax.ts src/lib/domain/tax.test.ts src/lib/domain/transactions.ts src/lib/domain/transactions.test.ts docs/superpowers/plans/2026-12-18-expense-report.md` — "Tax on lines: the draft carries it, and carryTax moves it across rebuilds".

### Task 2: Tax survives every rebuild

**Files:**
- Modify: `src/lib/state/app.svelte.ts` (resolveDraft shared branch, mergeReceipt, useSheetReceipt, useSheetPercent, unshareTransaction, applyClaim, confirmPatch, retargetAll, the sharedLines call near line 284), `src/lib/domain/sheet.ts:174`, `src/lib/domain/sheetLink.ts:488`, `src/lib/domain/transferPair.ts` (joinAsTransfer)
- Test: `src/lib/state/app.test.ts`, `src/lib/domain/sheet.test.ts`, `src/lib/domain/sheetLink.test.ts`, `src/lib/domain/transferPair.test.ts`

**Interfaces:**
- Consumes: `carryTax` (Task 1).

- [ ] **Step 1: Re-grep the sites** before writing tests: `grep -n "sharedLines(\|lines: \[{\|fieldsFromDraft(\|joinAsTransfer(" src/lib --include=*.ts`. Every hit that writes a transaction's `lines` outside the editor's own draft is in scope; write each into the ledger with fixed / not applicable.

- [ ] **Step 2: Failing tests**, one per family (store tests use the `seeded()` helper from the photos tests):
  - `confirm keeps a new row's tax` (`confirmTransaction` / confirmPatch) — single line, taxed, status new → after confirm tax unchanged.
  - `changing many rows' category keeps each row's tax` (`retargetAll`).
  - `re-splitting at a new percent scales the tax` (`useSheetPercent`): own line -6000 → -4000 scales `{300,420}` → `{200,280}`.
  - `un-sharing keeps the tax at the whole amount's rate` (`unshareTransaction`).
  - `the sheet's numbers keep the tax, scaled` (`useSheetReceipt`, and `sheetLink.ts`'s partner edit at line 488 in its own domain test).
  - `applying a claim keeps the tax, scaled` (`applyClaim`, and `sheet.ts:174` in its domain test).
  - `joining two rows keeps the kept row's tax` (`joinAsTransfer` domain test).
  - `merging a receipt keeps the row's tax, and a typed tax replaces it` (`mergeReceipt`).
  - `saving a shared row from the editor stores your share of the receipt's tax` (`updateTransaction` with `shared`): draft outflow 10000, tax `{500,700}`, their 40% → own line -6000 has `{300,420}`. A partner-paid row (`receipt: {total: 10000, percent: 40}`, outflow 6000) with tax `{500,700}` → `{300,420}`.
- [ ] **Step 3: Run** `npx vitest run src/lib/state/app.test.ts src/lib/domain` — Expected: the new tests FAIL (tax missing).
- [ ] **Step 4: Implement** each site as `lines: carryTax(old.lines, newLines)`. In `resolveDraft`'s shared branch, `carryTax` from the draft's whole-amount line already scales the typed receipt tax to your line (Decision 1); for a partner-paid draft, `fieldsFromDraft` scales the typed tax by outflow over `receipt.total`. `draftFromTransaction` works a shared or partner-paid row's stored tax back to the receipt for display.
- [ ] **Step 5: Run** the same command — Expected: PASS. Full gates.
- [ ] **Step 6: Commit** the files above — "Tax survives every place that rebuilds a row's lines".

### Task 3: Tax in the editor and quick add

**Files:**
- Modify: `src/lib/ui/TransactionEditor.svelte`
- Test: `e2e/tax.spec.ts` (create)

**Interfaces:**
- Consumes: `TxDraft.tax`, `LineDraft.tax`, `taxProblem` (Task 1).
- Produces (test ids): `ed-tax` (the toggle button, beside `ed-split`), `ed-gst`, `ed-pst` (one-line), `ed-line-<i>-gst`, `ed-line-<i>-pst` (split), labels "GST"/"PST"; on a shared or partner-paid row a hint `ed-tax-share` reads "On the receipt; your share is kept." 

- [ ] **Step 1: Failing e2e in `e2e/tax.spec.ts`** (seed dataset):
  - `tax typed in the editor is kept and shown again`: open a Groceries row in the category view, click `ed-tax`, fill `ed-gst` 2.45 and `ed-pst` 2.94, save, reopen → `ed-gst` has value "2.45" and the fields are open without a click.
  - `a split line carries its own tax`: split into two lines, tax on line 1 only, save, reopen → `ed-line-1-gst` empty, `ed-line-0-gst` "2.45".
  - `tax over the amount is refused`: outflow 5.00, GST 4.00, PST 2.00 → `ed-error` contains "GST and PST add up to more than the amount".
  - `a category that keeps photos opens the tax fields`: turn on Keep receipt photos for Groceries (budget menu `menu-cat_groc-keep`), open quick add's editor flow or a new transaction on Groceries → `ed-gst` visible without clicking `ed-tax`; pair: a Fun row → `ed-gst` hidden.
  - `a shared row keeps your share of the receipt's tax`: a 100.00 row shared 40% (yours 60.00), GST 5.00 typed → `ed-tax-share` visible; after save the stored own line's GST is 300 cents (read through the category view's reopened editor showing 5.00).
- [ ] **Step 2: Run** `npm run build` then `CI=1 npx playwright test e2e/tax.spec.ts --project=chromium` — Expected: FAIL (no `ed-tax`).
- [ ] **Step 3: Implement.** Money inputs reuse the editor's existing `use:sums` and parsing; an empty pair of inputs means no tax (`undefined`), any filled one means entered (the other is 0). The validation error comes from `fieldsFromDraft`.
- [ ] **Step 4: Run** the spec — Expected: PASS. Full gates.
- [ ] **Step 5: Commit** — "Editor: GST and PST, per line when split".

### Task 4: The report's rows, problems and names

**Files:**
- Create: `src/lib/domain/expenseReport.ts`, `src/lib/domain/expenseReport.test.ts`

**Interfaces:**
- Consumes: `CategoryLine` (`categoryView.ts`), `subtotalOf` (Task 1).
- Produces:
  ```ts
  interface ReportLine { key: string; txId: string; date: IsoDate; supplier: string; description: string; amount: Cents; tax?: Tax; photoIds: string[]; reportedOn?: IsoDate }
  interface ReportRow { date: IsoDate; supplier: string; description: string; subtotal: Cents; gst: Cents; pst: Cents; total: Cents }
  type Totals = Omit<ReportRow, 'date' | 'supplier' | 'description'>
  type ProblemKind = 'noPhoto' | 'noTax' | 'reported' | 'photoMissing'
  interface Problem { kind: ProblemKind; key: string; text: string }
  selectForReport(rows: CategoryLine[], picked: ReadonlySet<string>, month: MonthKey | undefined): CategoryLine[]
  reportRows(lines: ReportLine[]): { rows: ReportRow[]; totals: Totals }
  reportProblems(lines: ReportLine[], missingPhotoIds: ReadonlySet<string>): Problem[]
  reportTitle(heading: string, name: string, dates: IsoDate[]): string
  photoFileNames(lines: ReportLine[]): { photoId: string; name: string }[]
  safeFileName(s: string): string
  ```
- [ ] **Step 1: Failing tests**
  - `selectForReport`: ticked keys win, in date order oldest first; none ticked with a month → that month's rows with amount < 0; none ticked, no month → `[]`.
  - `reportRows`: amount -6255 tax `{245,294}` → `{subtotal:5716, gst:245, pst:294, total:6255}`; a refund +1000 tax `{50,60}` → `{-890,-50,-60,-1000}`; no tax → gst 0, pst 0, subtotal = total; totals sum each column (Review Focus 5: the refund nets).
  - `reportProblems`: a line with no photos → `noPhoto`, text `No photo: Nov 22, 2026 Corner Grocer`; tax undefined → `noTax` `No tax entered: ...`; tax `{0,0}` → none; `reportedOn: '2026-11-26'` → `reported` `Already in the report of Nov 26, 2026: ...`; a photo id in `missingPhotoIds` → `photoMissing` `Photo not on this device yet: ...`.
  - `reportTitle('Example Org', 'Pat Example', ['2026-11-22','2026-11-26'])` → `Example Org - Pat Example Nov 2026`; across months `Oct-Nov 2026`; across years `Dec 2025-Jan 2026`.
  - `photoFileNames`: two lines, the first with two photos, payee `D'Lish: By/Tish` → `01 - DLish ByTish.jpg`, `01 - DLish ByTish (2).jpg`, `02 - Paper Shop.jpg`; payee `☕` → `01 - Receipt.jpg`; 100+ lines pad to three digits.
  - `safeFileName('a/b:c*?"<>|. ')` → `abc` (Windows-forbidden characters and trailing dots or spaces removed; Review Focus 3).
- [ ] **Step 2: Run** `npx vitest run src/lib/domain/expenseReport.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Dates read "Nov 22, 2026" (a small formatter here; `month.ts` has `monthLabel` for the month part).
- [ ] **Step 4: Run** — Expected: PASS. Full gates.
- [ ] **Step 5: Commit** — "Expense report: rows, problems and file names".

### Task 5: A stored zip writer

**Files:**
- Create: `src/lib/domain/zip.ts`, `src/lib/domain/zip.test.ts`

**Interfaces:**
- Produces: `crc32(data: Uint8Array): number`; `storedZip(entries: { name: string; data?: Uint8Array }[], date?: Date): Uint8Array` (an entry without data and with a trailing `/` is a folder).
- [ ] **Step 1: Failing tests:** `crc32` of the ASCII bytes "123456789" is `0xCBF43926`; of an empty array is 0. `storedZip` round trip read back by a small reader in the test (local header signature `0x04034b50`, method 0, flag bit 11 set, sizes and CRC equal, central directory count matches, EOCD at the end); a UTF-8 name ("Café.jpg") reads back unchanged.
- [ ] **Step 2: Run** `npx vitest run src/lib/domain/zip.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** (DOS date and time from `date`, default now).
- [ ] **Step 4: Run** — Expected: PASS. Then check against an independent reader: write a test-only fixture zip to the scratchpad from a one-off vite-node script, and run `python -I -c "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); print(z.testzip(), z.namelist())" <path>` — Expected: `None` and the names. Ledger the output. Full gates.
- [ ] **Step 5: Commit** — "A stored zip writer with CRC-32 and UTF-8 names".

### Task 6: The PDF writer

**Files:**
- Create: `src/lib/domain/reportPdf.ts`, `src/lib/domain/reportPdf.test.ts`

**Interfaces:**
- Consumes: `ReportRow`, `Totals` (Task 4).
- Produces:
  ```ts
  type Measure = (text: string, bold: boolean, size: number) => number  // width in points
  interface ReportDoc { heading: string; subheading: string; name: string; rows: ReportRow[]; totals: Totals; signedOn: IsoDate; signature?: { jpeg: Uint8Array; width: number; height: number } }
  reportPdf(doc: ReportDoc, measure: Measure): Uint8Array
  winAnsi(s: string): Uint8Array
  ```
- Layout (points, origin top-left as described; convert to PDF's bottom-left): page 792 x 612. Table from x 50 to 710. Column fractions of the table width, from the owner's sample: Date .111, Supplier .221, Description .241, Subtotal .121, GST .092, PST .094, Total .120. Heading Helvetica-Bold 22 pt, baseline 78; subheading Helvetica-Bold 12 pt, baseline 96; "Name:" Helvetica-Bold 11 pt at the Subtotal column's left, the name Helvetica 11 pt at the GST column's left, same baseline. Header row top 100, height 15, grey fill 0.8, Helvetica-Bold 11 pt centred. Body rows 15.5 high, Helvetica 8.5 pt, 3 pt inset; text longer than its cell is cut and ends in "…". TOTALS row under the last body row: "TOTALS" Helvetica-Bold 11 pt ending at the Description column's right; amounts Helvetica 11 pt. Signature block 22 pt below the table: "Signature:" Helvetica-Bold 11 pt ending at the Description column's left, a rule under the Description to Subtotal columns with the image standing on it (at most 22 pt high, aspect kept, at most the rule's length); "Date:" Helvetica-Bold 11 pt at the Subtotal column's left + 4, a rule under GST to Total with the date ("November 26, 2026") centred on it.
- [ ] **Step 1: Failing tests** (a fake `measure`: 0.5 x size per character):
  - Starts `%PDF-1.4`; every xref offset points at the start of `N 0 obj`; `startxref` points at `xref`.
  - 18 rows → `/Count 1`; 19 rows → `/Count 2`, and `(TOTALS) Tj` appears once, in the second page's content (Review Focus 4).
  - A row's text shows as `(Nov 22, 2026) Tj`; amounts `(6,255.00)`… right-aligned (x = cell right − 3 − measured width); zero shows `(-)`; a refund `(-10.00)`.
  - `winAnsi('Café (x) \\ ☕')` → bytes for `Caf` + 0xE9 + ` \(x\) \\ ?` once escaped by the writer (escaping is a writer step; `winAnsi` maps only): `winAnsi('é')` is `[0xE9]`, `winAnsi('€')` is `[0x80]`, `winAnsi('☕')` is `[0x3F]` (Review Focus 3).
  - With `signature`: an XObject with `/Filter /DCTDecode`, `/Width` and `/Height` equal to the input, and the JPEG bytes verbatim; without one, no `/XObject`.
  - Fonts: `/BaseFont /Helvetica` and `/Helvetica-Bold`, each `/Encoding /WinAnsiEncoding`.
- [ ] **Step 2: Run** `npx vitest run src/lib/domain/reportPdf.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** Uncompressed content streams; a content stream per page.
- [ ] **Step 4: Run** — Expected: PASS. Then look at it: a one-off vite-node script writes a synthetic 20-row PDF (made-up names, no signature; Task 8 checks one with a signature) to the scratchpad, and read it with the Read tool. Compare the layout with the sample's proportions (no content from the sample quoted). Ledger what was checked. Full gates.
- [ ] **Step 5: Commit** — "A PDF 1.4 writer for the expense report".

### Task 7: Report settings and the signature

**Files:**
- Modify: `src/lib/state/app.svelte.ts` (`setSignature`), `src/lib/ui/SettingsView.svelte`
- Test: `src/lib/state/app.test.ts`, `e2e/report.spec.ts` (create)

**Interfaces:**
- Consumes: `convertPhoto` (`src/lib/receipts/keepPhoto.ts`), `updateSettings`, `photoData(id)`.
- Produces: `setSignature(kept: KeptPhoto | null): Promise<void>` — creates a `signature` photo (no transactionId) with its data, tombstones the previous one, and sets `settings.report.signaturePhotoId` (removed on null). Settings test ids: `report-heading`, `report-subheading`, `report-name`, `report-signature` (file input), `report-signature-img`, `report-signature-remove`.
- [ ] **Step 1: Failing tests:** store `setSignature replaces the old signature` (old photo row tombstoned, new row kind `signature`, settings id points at it; null removes both). e2e `report settings are kept`: fill heading "Example Org", leave subheading (shows "Expense Report"), name "Pat Example", attach a synthetic signature (canvas-drawn PNG as in `e2e/photos.spec.ts`), reload → values and `report-signature-img` still there; Remove → image gone.
- [ ] **Step 2: Run** `npx vitest run src/lib/state/app.test.ts -t signature` and the e2e — Expected: FAIL.
- [ ] **Step 3: Implement.** A new "Expense report" section in Settings; the fields save on change through `updateSettings({ report })`; subheading defaults to "Expense Report".
- [ ] **Step 4: Run** — Expected: PASS. Full gates.
- [ ] **Step 5: Commit** — "Settings: the expense report's heading, name and signature".

### Task 8: Export from the category view

**Files:**
- Create: `src/lib/ui/ExportReport.svelte`, `src/lib/ui/measureText.ts`
- Modify: `src/lib/ui/CategoryView.svelte`, `src/lib/state/app.svelte.ts` (`markReported`), `CLAUDE.md`, `README.md`, `docs/HANDOFF.md`
- Test: `src/lib/state/app.test.ts`, `e2e/report.spec.ts`

**Interfaces:**
- Consumes: everything above; `app.photoData(id)`.
- Produces: `markReported(txIds: string[], on: IsoDate): Promise<void>` (one undo entry, label `mark N rows reported`); `measureText: Measure` (canvas `measureText` with `${size}px Helvetica, Arial, sans-serif`, bold prefixed). Test ids: `cv-export` (button), `cv-export-problems` (list), `cv-export-anyway`, `cv-export-cancel`, `cv-reported-<key>` ("Reported Nov 26").
- [ ] **Step 1: Failing tests:**
  - store `markReported stamps each transaction once and undo clears it`.
  - e2e `export downloads a zip with the PDF and numbered photos`: report settings set; two Groceries rows of the shown month, one with a photo and tax, one without → click `cv-export` → problems list "No photo" and "No tax entered" for the second → `cv-export-anyway` → the download's name is `Example Org - Pat Example <Mon YYYY>.zip`; read it back with the test's zip reader: folder entry, `01 - <Payee>.jpg` bytes start `FF D8`, the PDF starts `%PDF-1.4`; both rows then show `cv-reported-<key>`.
  - e2e `nothing to fix exports straight away`: one row with photo and tax → no problems list; a download happens.
  - e2e `a photo not on this device is named and left out` (Review Focus 2): a photo row whose data is deleted from `photoData` in IndexedDB before export → problems list "Photo not on this device yet"; the zip has the PDF and no file for that photo.
  - e2e `export needs a heading and a name`: settings empty → `cv-export` disabled with title "Set the report's heading and name in Settings first."; pair with settings set → enabled.
  - e2e `All time needs ticked rows`: All time, none ticked → disabled ("Tick the rows to export"); tick one → enabled.
- [ ] **Step 2: Run** build + `CI=1 npx playwright test e2e/report.spec.ts --project=chromium` and the store test — Expected: FAIL.
- [ ] **Step 3: Implement.** The flow: gather the lines and every photo's bytes (`photoData`), collect problems, show them if any, build `reportRows` → `reportPdf` (with the signature's bytes when set and available) → `storedZip` with the folder, the photos named by `photoFileNames`, and the PDF; download `<title>.zip`; then `markReported` and an undo toast "Exported the expense report".
- [ ] **Step 4: Run** — Expected: PASS. Generate a real export with synthetic data from the dev build, open the zip with Python's `zipfile.testzip()`, and read the PDF with the Read tool; ledger what was looked at.
- [ ] **Step 5: Docs.** CLAUDE.md product rules: a line for tax (Decisions 1 and 2) and the export (zip layout, stamping, hand-written PDF and zip). README: the feature list gains the expense report. HANDOFF: a section for Part C, with the decisions above.
- [ ] **Step 6: Full gates; commit** — "Export the expense report from the category view".
