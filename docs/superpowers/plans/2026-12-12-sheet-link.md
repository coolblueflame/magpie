# Live Sheet Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Magpie writes the user's shared expenses into the shared Google Sheet, keeps them in step and sorted, and reads the partner's rows live instead of from a CSV export.

**Architecture:** A thin Apps Script web app bound to the sheet exposes `read` and `apply` (stampIds, upsert, delete, sort) behind a shared secret. All decisions live in a pure planner in `src/lib/domain/sheetLink.ts`; a `SheetLinkEngine` beside `SyncEngine` runs read → plan → apply → record. Row identity is a hidden `Magpie ID` column; a new synced table `sheetRows` links sheet rows to transactions and claims and remembers what Magpie last wrote.

**Tech Stack:** Svelte 5, TypeScript, Dexie, Vitest + fake-indexeddb, Playwright, Google Apps Script (V8).

**Spec:** `docs/superpowers/specs/2026-12-12-sheet-link-design.md` (cited as D§n). Main spec `docs/superpowers/specs/2026-09-04-magpie-design.md`.

## Global Constraints

- Gates before every commit, in order, gated on exit codes: `npm run check` → `npx vitest run` → `npx playwright test` (rebuild is part of the Playwright webServer).
- Stage files by name; never `git add -A`. Nothing from `private/` enters the repo. No personal names, the sheet URL, tab contents or a secret in code, tests, fixtures or docs. Fixtures are synthetic.
- Commit after each task on `main`; **do not push until Task 9** (the live app is in real use, and Task 3 bumps the sync schema).
- Money is integer cents everywhere in TypeScript; the protocol carries cents and the script divides by 100.
- No em dashes in user-facing copy.
- Every store mutation the user makes goes through `commitEdits` (undoable). Writes the engine makes from sheet data go through the non-undoable `writeBatch` path, because undoing them would only be re-applied next cycle.
- The script stays generic and identical for every user; its secret lives in Script Properties under `SECRET`.

## Review Focus

1. **A second device on an older build** reads `active.json` with `sheetRows` and rewrites it without them. Expected: the older build refuses with `SchemaTooNewError` (Task 3 bumps `SCHEMA_VERSION` to 2 and tests it).
2. **The January gap:** a Magpie-owned row dated in a year whose tab does not exist yet. Expected: nothing is written, the row stays pending, the nav shows "No 2027 tab in the sheet", and the next cycle after the tab appears writes it (Task 5 test `pending year without a tab`).
3. **Sheet rows copied and pasted by hand** carry a duplicate `Magpie ID`. Expected: the planner treats the second copy as a new sheet-owned row and re-stamps it, never as the linked row (Task 4 test `duplicate ids`).
4. **A row moved or sorted by hand in the Sheets UI** (the ID travels with the row when the whole row moves). Expected: upserts find it by ID wherever it is; nothing is written by position (Task 1 script rule; Task 2 live check 6).
5. **The script is older than the app expects** after a script change. Expected: the engine writes nothing and the nav says to re-paste the script (Task 6 test `old script version`).

---

### Before Task 1: environment (this Windows machine)

- [ ] `npm ci` (Ben approved package downloads, 2026-12-12).
- [ ] `npx playwright install chromium`.
- [ ] Baseline gates: `npm run check`, `npx vitest run`, `npx playwright test`. Expected: all pass. If any fail before any change, stop and report.

### Task 1: The script and its protocol

**Files:**
- Create: `scripts/sheet-link.js` (pasted into Apps Script; plain V8 JavaScript, no imports)
- Create: `src/lib/sheetlink/protocol.ts`
- Create: `docs/SHEET-LINK-SETUP.md`

**Interfaces:**
- Produces (`protocol.ts`):
  ```ts
  export const SCRIPT_VERSION = 1;
  export type CellValue = string | number | { date: IsoDate };
  export type SheetOp =
    | { op: 'stampIds' }
    | { op: 'upsert'; id: string; cells: [col: number, value: CellValue][] }
    | { op: 'delete'; id: string; clearCols: number[] }
    | { op: 'sort'; dateCol: number };
  export interface ReadRequest { secret: string; op: 'read'; years: string[] }
  export interface ApplyRequest { secret: string; op: 'apply'; changes: { year: string; ops: SheetOp[] }[] }
  export interface TabState { year: string; exists: boolean; header: string[]; idCol: number; rows: { row: number; id: string; cells: string[] }[] }
  export type ScriptResponse = { ok: true; version: number; tabs: TabState[] } | { ok: false; error: string };
  ```
  `cells` are display values (`getDisplayValues`), `row` is the 1-based sheet row, `idCol` 0-based.

Script rules (D§4.1): `doPost` only (POST `text/plain`, JSON body); `LockService.getScriptLock().waitLock(20000)` around every request; secret from `PropertiesService.getScriptProperties().getProperty('SECRET')`, compared before anything else. Tab = the sheet named exactly the year; `exists: false` when absent. Header row 1, carry-over row 2 (fixed: never sorted, never written). The ID column is the column headed `Magpie ID`; when absent, `stampIds` creates it at `lastColumn + 1` and hides it. Data rows = rows 3..lastRow. `stampIds` gives `sh_` + `Utilities.getUuid()` to every data row with a non-empty date cell and an empty ID. `upsert` finds the row whose ID cell equals `id`; if none, the first data row whose date cell is empty; if none, `insertRowAfter(lastRow)` then copy the previous row's formulas (`getFormulasR1C1` / `setFormulasR1C1`) into the new row; then writes each `[col, value]` (a `{date}` becomes `new Date(y, m - 1, d)`; numbers are written as given) and the ID. `delete` clears the listed columns and the ID cell of the row with that ID; never deletes a sheet row. `sort` sorts rows 3..lastRow by `dateCol` ascending (`range.sort`), which puts empty dates last. Every response returns `tabs` for the years touched (or requested).

- [ ] **Step 1:** Write `protocol.ts` with the types above and `SCRIPT_VERSION = 1`.
- [ ] **Step 2:** Write `scripts/sheet-link.js` to the rules above, with `const VERSION = 1;` and a header comment saying it is pasted by hand and must stay generic. Cells in a `{date}` are converted in the script's time zone.
- [ ] **Step 3:** Write `docs/SHEET-LINK-SETUP.md` in Ben's-checklist form (one checkbox per action, each standing alone): open the sheet → Extensions → Apps Script → replace the code with `scripts/sheet-link.js` → Project Settings → Script Properties → add `SECRET` = the value Magpie's Settings generates → Deploy → New deployment → Web app, Execute as Me, Who has access: Anyone → Deploy, approve ("Google hasn't verified this app" → Advanced → Go to … → Allow) → copy the `/exec` URL into Magpie Settings → Shared sheet on each device. A redeploy after a script update: Manage deployments → pencil → Version: New version → Deploy (the URL stays). Note that a new deployment can answer 403 for a few minutes.
- [ ] **Step 4:** `npm run check` passes. Commit: `git add scripts/sheet-link.js src/lib/sheetlink/protocol.ts docs/SHEET-LINK-SETUP.md`.

### Task 2: Prove the script on a copy of the real sheet (Ben + live check)

No app code. The design's sort and delete rules may change with what this shows (D§7); if any check fails, stop, fix the script and the design doc, and repeat.

- [ ] **Step 1 (Ben):** File → Make a copy of the shared sheet; deploy `scripts/sheet-link.js` on the copy per `docs/SHEET-LINK-SETUP.md` with `SECRET` = a throwaway value; paste the URL and the value in chat.
- [ ] **Step 2:** From the live origin (built-in browser on `https://coolblueflame.github.io/magpie/`, `fetch` with `text/plain`), record the copy's current-year tab with `read`: note row count, the two total cells' display values (row 2, the columns whose formulas are `SUM(...)`), and the display values of the per-row formula columns on three sample rows.
- [ ] **Step 3:** Run, in one `apply` against the current year: `stampIds`, an `upsert` of a new row dated mid-month, an `upsert` of a new row dated earlier than every row, `sort`. Then `read`.
- [ ] **Step 4:** Check, and write each result into the task's commit message:
  1. Every dated row has an ID; the `Magpie ID` column is hidden (Ben looks).
  2. The two new rows landed in date order; the carry-over row stayed at row 2.
  3. The new rows' per-row formula columns show computed values (shares, the YNAB-shaped block).
  4. The totals changed by exactly the new rows' amounts.
  5. A `delete` of one new row returns it to a padding row (date empty, formulas intact) and the totals return to the Step 2 values plus the other row only.
  6. Ben drags one data row to a different position in the Sheets UI; an `upsert` with its ID changes that row, wherever it is.
  7. Partner-typed rows' typed cells are unchanged except for the ID column (compare Step 2 and Step 4 reads).
- [ ] **Step 5 (Ben):** delete the copy. Commit any script or design changes: `git add scripts/sheet-link.js docs/superpowers/specs/2026-12-12-sheet-link-design.md`.

### Task 3: The `sheetRows` synced table

**Files:**
- Modify: `src/lib/domain/types.ts`, `src/lib/storage/db.ts`, `src/lib/storage/repo.ts:21-52`, `src/lib/sync/files.ts:16,29-37,45-98`, `src/lib/state/app.svelte.ts:34,45-47,219` and every other list of tables in it (grep `'history'`)
- Test: `src/lib/storage/repo.test.ts`, `src/lib/sync/engine.test.ts` (or a files test beside it), `src/lib/sync/merge.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /** One sheet row Magpie knows about. id = the row's Magpie ID. */
  export interface SheetRowLink extends Row {
    year: string;
    owner: 'magpie' | 'sheet';
    transactionId?: string;
    claimId?: string;
    /** Hash of the cells Magpie last wrote (owner 'magpie'). */
    pushed?: string;
    /** Hash of the cells last read (owner 'sheet'), to detect edits. */
    seen?: string;
  }
  ```
  `TableName` gains `'sheetRows'`; `AppState.sheetRows: SheetRowLink[]`; `Snapshot.sheetRows`; `ROW_TABLES` gains `'sheetRows'`; `active.json` carries `sheetRows`; `SCHEMA_VERSION = 2`; Dexie `version(2)` adds `sheetRows: 'id, transactionId, updatedAt'`.

- [ ] **Step 1: Failing tests:** `repo.test.ts` `sheetRows round-trip through snapshot and replaceAll`; files test `toFiles puts sheetRows in active.json and fromFiles reads them back`; `fromFiles throws SchemaTooNewError on schema 3` and `reads a schema 1 remote with no sheetRows as empty`; merge test `sheetRows merge newest-wins like other tables`.
- [ ] **Step 2:** Run `npx vitest run src/lib/storage src/lib/sync`. Expected: FAIL on the new tests.
- [ ] **Step 3:** Implement. Dexie v1 databases upgrade by adding the empty store (no migration body needed). JSON backup (`JsonBackup`) includes `sheetRows`.
- [ ] **Step 4:** Full gates pass. Commit the files above by name.

### Task 4: Reading tabs and computing cells

**Files:**
- Create: `src/lib/domain/sheetLink.ts`, `src/lib/domain/sheetLink.test.ts`, `src/lib/domain/sheetLinkFixture.ts` (synthetic tab states)
- Modify: `src/lib/domain/sheet.ts` (export `parseDate` and `money`; export `contentKey(row: SheetRow): string` = today's `fnv1a(...)` base without the `:n`)

**Interfaces:**
- Consumes: `TabState` (Task 1), `isSheetHeader`, `SheetRow` fields (`sheet.ts`).
- Produces:
  ```ts
  export interface LinkedSheetRow extends Omit<SheetRow, 'key'> { id: string; year: string; row: number; hash: string; contentKey: string; carryOver: boolean }
  export function readTab(tab: TabState, mineFirst: boolean): { rows: LinkedSheetRow[]; cols: SheetColumns; duplicateIds: string[] };
  export function cellsFor(tx: Transaction, percent: number, payeeName: string, categoryName: string, cols: SheetColumns, mineFirst: boolean): [number, CellValue][];
  export function cellsHash(c: { date: IsoDate; mine: Cents; theirs: Cents; percent: number; where: string; what: string }): string;
  ```
  `hash` on a read row and `cellsHash` of what `cellsFor` would write must agree for the same values (both normalise to cents, ISO date, number percent, trimmed text). `mine` written = `-tx.amount` (a refund writes negative), theirs 0.

- [ ] **Step 1: Failing tests:** `readTab parses ids, skips the header and carry-over, flags carryOver`; `duplicate ids: the second occurrence gets id '' and is listed in duplicateIds`; `cellsFor writes date, the user's Paid column per mineFirst, 0 for the partner, percent, payee, category`; `a refund writes a negative Paid`; `cellsHash of cellsFor equals the hash readTab computes for the same row read back` (fixture row built from display strings like `Dec 3, 2026`, `$28.99`, `35`).
- [ ] **Step 2:** Run `npx vitest run src/lib/domain/sheetLink.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Hash with `fnv1a` over the normalised tuple joined by `|`.
- [ ] **Step 4:** Gates pass. Commit the files above by name.

### Task 5: The planner

**Files:**
- Modify: `src/lib/domain/sheetLink.ts`, `src/lib/domain/sheetLink.test.ts`

**Interfaces:**
- Consumes: Task 4; `planSheet`'s partner-paid rule and `shareSplit`/`sharedLines` (`shares.ts`); `planImport` for new person-account rows.
- Produces:
  ```ts
  export type SheetFlag =
    | { kind: 'changedInSheet'; rowId: string; transactionId: string; sheet: LinkedSheetRow; magpie: [number, CellValue][] }
    | { kind: 'vanished'; rowId: string; transactionId: string }
    | { kind: 'stillInSheet'; rowId: string; sheet: LinkedSheetRow }
    | { kind: 'possibleDuplicate'; rowId: string; claimId: string; transactionId: string }
    | { kind: 'partnerRowDeleted'; rowId: string; transactionId: string }
    | { kind: 'noTab'; year: string };
  export interface SheetLinkInput {
    tabs: TabState[]; mineFirst: boolean; personAccountId: string; cutoverMonth?: MonthKey;
    transactions: Transaction[]; claims: ShareClaim[]; links: SheetRowLink[];
    payeeName: (id?: string) => string; categoryName: (id?: string) => string;
    now: number; ids: () => string;
  }
  export interface SheetLinkPlan { changes: { year: string; ops: SheetOp[] }[]; edits: BatchOp[]; flags: SheetFlag[] }
  export function planSheetLink(input: SheetLinkInput): SheetLinkPlan;
  /** Years the next read must cover: the current year plus every year a Magpie-owned link or pending transaction needs. */
  export function yearsToRead(transactions: Transaction[], links: SheetRowLink[], today: IsoDate): string[];
  ```
  `edits` are `BatchOp`s for the non-undoable write path; they include `sheetRows` creates/patches (`pushed`, `seen`).

Rules (D§4.2 to §4.7), each with its own test:
- **Magpie-owned** (link `owner: 'magpie'`): desired = `cellsFor(tx)`. Sheet row hash = `pushed` and ≠ desired → `upsert`. Sheet row hash ≠ `pushed` (and `pushed` set) → `changedInSheet` flag, no op. Row absent from the tab and `pushed` set → `vanished` flag. `pushed` unset (never written) → `upsert`. Transaction un-shared or deleted → `delete` (clear the input columns) and tombstone the link. Transaction's year ≠ `link.year` → `delete` in the old tab, `upsert` in the new, link `year` updated. After the engine's apply, `pushed` = hash of what was written (the engine records it, Task 6).
- **Pending:** a transaction with `shared.accountId === personAccountId` and a link stamped by the save path (Task 7) whose year's tab has `exists: false` → no op, `noTab` flag.
- **Hand-typed rows the user paid** (sheet row, user paid > 0, no link): first look for a legacy record by `contentKey` (claim `claim_<contentKey>:n` or transaction `externalId === 'sheet:<contentKey>:n'`, n by order of appearance as in `parseSheet`) and link to it. Else create an open claim (today's rule) and a link `owner: 'sheet'`. Every such link stores `claimId` and `seen = row.hash`. A link whose claim is `applied` and `paid === total` becomes `owner: 'magpie'` with `pushed = row.hash` (taken over, no write). `paid !== total` stays `owner: 'sheet'`; a changed hash re-derives the transaction's split with `sharedLines`, sets `status: 'new'` and updates `seen`. If that transaction is un-shared or deleted in Magpie while its row is still in the tab → `stillInSheet` flag, no op.
- **Possible duplicate:** an open claim whose only `planClaims` candidate is already Magpie-owned and shared → `possibleDuplicate` flag.
- **Partner rows** (user paid 0): new → person-account transaction via `planImport` (`externalId = 'sheet:' + row.id`), link `owner: 'sheet'`, `seen = hash`. Changed `seen` → patch the transaction (amount = `-shareSplit(total, percent).mine`, date, descriptor) and `status: 'new'`. Row gone → `partnerRowDeleted` flag, no delete.
- Rows before `cutoverMonth` and the carry-over row are ignored. Rows with an empty or duplicate ID get `stampIds` and are planned next cycle.
- `sort` is appended to a year's ops when that year has any upsert or delete, or its rows are out of date order.

- [ ] **Step 1: Failing tests,** one per rule above: `new share upserts`, `edit re-upserts only when desired differs`, `un-share deletes and tombstones the link`, `deleted transaction deletes`, `year move deletes then upserts`, `pending year without a tab`, `changed in sheet flags and does not write`, `vanished flags`, `legacy claim is adopted by content key`, `applied simple claim is taken over without a write`, `both-paid row edited in sheet re-derives and marks new`, `both-paid row un-shared in Magpie flags stillInSheet`, `possible duplicate flagged`, `partner row added`, `partner row edited updates and marks new`, `partner row deleted flags`, `before cutover and carry-over ignored`, `unstamped rows trigger stampIds`, `sort only when needed`, `idempotent: planning the post-apply state yields no ops and no edits`.
- [ ] **Step 2:** Run `npx vitest run src/lib/domain/sheetLink.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `planSheetLink` and `yearsToRead`.
- [ ] **Step 4:** Gates pass. Commit `src/lib/domain/sheetLink.ts src/lib/domain/sheetLink.test.ts`.

### Task 6: Client and engine

**Files:**
- Create: `src/lib/sheetlink/client.ts`, `src/lib/sheetlink/engine.ts`, `src/lib/sheetlink/engine.test.ts`

**Interfaces:**
- Consumes: protocol (Task 1), `planSheetLink`, `yearsToRead` (Task 5).
- Produces:
  ```ts
  export interface SheetLinkConfig { url: string; secret: string }
  export interface SheetClientLike { send(req: ReadRequest | ApplyRequest): Promise<ScriptResponse> }
  export class SheetLinkClient implements SheetClientLike { constructor(cfg: SheetLinkConfig) }
  export type SheetLinkStatus = 'disabled' | 'idle' | 'working' | 'error' | 'offline';
  export interface SheetEngineDeps {
    client: SheetClientLike;
    input: () => Omit<SheetLinkInput, 'tabs'>;      // read from the store at cycle time
    write: (ops: BatchOp[]) => Promise<void>;        // the store's non-undoable path
    debounceMs?: number; today?: () => IsoDate;
  }
  export class SheetLinkEngine {
    status: SheetLinkStatus; detail: string; flags: SheetFlag[];
    onStatus?: (s: SheetLinkStatus, detail: string, flags: SheetFlag[]) => void;
    requestSync(): void; syncNow(): Promise<void>; dispose(): void;
  }
  ```
  `SheetLinkClient.send` is `fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(req) })` then `res.json()`. Cycle: `read(yearsToRead)` → version check (`version < SCRIPT_VERSION` → status `error`, detail "The sheet's script is out of date. Re-paste it from docs/SHEET-LINK-SETUP.md.", no writes) → `planSheetLink` → `write(edits)` → if `changes` non-empty, `apply` → re-plan against the returned tabs and `write` its edits (this records `pushed`/`seen`). Same running/pending/disposed rules and offline detection as `SyncEngine`.

- [ ] **Step 1: Failing tests** with an in-memory fake script (holds tabs, applies ops as Task 1 specifies): `a cycle writes a new share and records pushed`; `a second cycle is a no-op`; `old script version writes nothing and reports error`; `wrong secret reports error`; `network failure reports offline and leaves data untouched`; `dispose mid-cycle writes nothing further`; `requestSync debounces`.
- [ ] **Step 2:** Run `npx vitest run src/lib/sheetlink`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Gates pass. Commit the three files by name.

### Task 7: Store wiring and the editor's save path

**Files:**
- Modify: `src/lib/state/app.svelte.ts` (sync section near lines 72-133; `resolveDraft`/`addTransaction`/`updateTransaction` near 377-412)
- Test: `src/lib/state/app.test.ts`

**Interfaces:**
- Consumes: Task 6 engine and client; Task 5 planner types.
- Produces on `AppStore`:
  ```ts
  sheetStatus: SheetLinkStatus; sheetDetail: string; sheetFlags: SheetFlag[];   // $state
  sheetClientFactory: (cfg: SheetLinkConfig) => SheetClientLike;               // test seam
  connectSheet(cfg: SheetLinkConfig): Promise<void>;   // read once to verify, then store in device 'sheetLink', start engine
  disconnectSheet(): Promise<void>;
  sheetSyncNow(): Promise<void>;
  keepMagpieVersion(rowId: string): Promise<void>;     // link.pushed = the sheet row's current hash (undoable)
  useSheetPercent(rowId: string): Promise<void>;       // tx shared.percent = sheet's, re-derive, pushed = sheet hash (one undo entry)
  writeBackVanished(rowId: string): Promise<void>;     // link.pushed = undefined (undoable)
  resolvePartnerDeleted(rowId: string, deleteTransaction: boolean): Promise<void>;  // tombstone the link, and the transaction when asked (one undo entry)
  canEditShare(txId: string): boolean;
  ```
  `init` starts the sheet engine after `syncThenSweep`'s GitHub pull. `touched()` also calls the sheet engine's `requestSync()`. The engine's `write` is `writeBatch` (no undo).
- Save path: when the link is connected and `updateTransaction`/`addTransaction` receives a `shared` object for `settings.sheet.personAccountId` on a transaction with no link: run `planClaims` for that transaction alone against open claims; a match → `applyClaim` semantics in the same undo entry, and that claim's link (found by `claimId`) becomes `owner: 'magpie'` with `pushed = link.seen`, so the typed row is taken over rather than duplicated; else create a link `{ id: 'mg_' + tx.id, owner: 'magpie', year: tx.date.slice(0, 4), transactionId: tx.id }`. Links are created in the same `commitEdits` batch as the transaction edit. Without a connected link, nothing changes from today.
- Both-paid rows: `canEditShare(txId): boolean` is false when the transaction's link is `owner: 'sheet'` and its claim has `paid !== total`.

- [ ] **Step 1: Failing tests:** `sharing with the link on creates an mg_ link in the same undo entry`; `sharing with the link off creates no link`; `sharing a row that matches an open claim applies the claim instead of creating a new row link`; `undo of a share removes the link`; `keepMagpieVersion / useSheetPercent / writeBackVanished / resolvePartnerDeleted patch as specified`; `canEditShare is false for a both-paid sheet row`; `engine edits are not on the undo stack`; `disconnectSheet clears the device entry and stops the engine`.
- [ ] **Step 2:** Run `npx vitest run src/lib/state`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Gates pass. Commit `src/lib/state/app.svelte.ts src/lib/state/app.test.ts`.

### Task 8: Screens and end-to-end

**Files:**
- Modify: `src/lib/ui/SettingsView.svelte`, `src/App.svelte` (nav), `src/lib/ui/TransactionEditor.svelte`, `src/lib/ui/ReviewView.svelte`, `src/lib/ui/help.ts` if it covers sharing, `README.md` ("Privacy, plainly", "What it does")
- Create: `e2e/sheet-link.spec.ts`

Copy (exact):
- Settings section heading **Shared sheet**. Fields: "Script web address", "Secret". Button **Make a secret** fills a 32-character random secret (`crypto.getRandomValues`, base64url). Buttons **Connect**, **Refresh now**, **Disconnect**. Status line like sync's. Privacy paragraph added to both sync and sheet sections: "With the shared sheet connected, Magpie also talks to script.google.com, which runs the script attached to your sheet. Anyone with the web address and the secret can read and change the sheet. The secret stays on this device and is never synced or exported."
- Nav: a **Sheet** pill beside Sync with the same states; its title is the detail.
- Editor, link on, sharing with the sheet's person account: "Also writes this row to the shared sheet." Both-paid rows: share fields disabled with "Edit this one in the sheet: you both paid part of it."
- Review section **Shared sheet** listing flags:
  - changedInSheet: "Changed in the sheet" + both versions + **Keep Magpie's** / **Use the sheet's percent**
  - vanished: "Missing from the sheet" + **Write it back** / **Un-share**
  - stillInSheet: "Still in the sheet" + "Remove it from the sheet by hand."
  - possibleDuplicate: "Possible duplicate in the sheet" + "Magpie already wrote this purchase. Delete the extra row in the sheet." + **Dismiss** (dismisses the claim)
  - partnerRowDeleted: "Removed from the sheet" + **Delete here** / **Keep**
  - noTab: "No {year} tab in the sheet yet. Add it, and Magpie will write the waiting rows."

- [ ] **Step 1: Failing e2e** in `e2e/sheet-link.spec.ts`, stubbing the script URL with `context.route` and an in-page fake tab like `e2e/sync.spec.ts` does for GitHub: `connect, share a bank row, the fake sheet gets the row`; `editing the percent updates the row`; `un-sharing clears the row`; `a partner row appears in the person account and in Review`; `a sheet-side edit shows Changed in the sheet and Keep Magpie's overwrites it`; `wrong secret shows the error in the nav`.
- [ ] **Step 2:** Run `npx playwright test e2e/sheet-link.spec.ts --project=chromium`. Expected: FAIL.
- [ ] **Step 3:** Implement the screens.
- [ ] **Step 4:** Full gates pass. Commit the files above by name.

### Task 9: Real-sheet setup, docs and ship

**Files:**
- Modify: `CLAUDE.md` (Product rules: the sheet link and Google as a second network destination; Build discipline: the script is pasted by hand, bump `VERSION` and `SCRIPT_VERSION` together), `docs/HANDOFF.md` (state, to-do item 5 done), main spec §10 (mark "Live sheet link" built, pointing at the design doc)

- [ ] **Step 1:** Gates pass from the top. Commit the docs by name.
- [ ] **Step 2:** Ask Ben before pushing (the schema bump makes other devices on older builds stop syncing until they reload). On yes: `git push`, then confirm CI by full SHA (`git rev-parse HEAD`, `gh run list -R coolblueflame/magpie -L 3`) and grep the live bundle for `Also writes this row to the shared sheet`.
- [ ] **Step 3 (Ben):** follow `docs/SHEET-LINK-SETUP.md` on the real sheet, with the secret from Settings → Shared sheet → **Make a secret**, then **Connect**.
- [ ] **Step 4:** With Ben, share one real bank row and confirm it lands in the sheet in date order with formulas computed; edit its percent and confirm the row follows; confirm a recent partner row shows in the person account.
