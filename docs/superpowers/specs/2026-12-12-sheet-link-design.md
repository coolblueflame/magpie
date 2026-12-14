# Live sheet link: design

Status: draft for Ben's approval, 2026-12-12; builder check done, its questions answered. Extends spec §4.4, §5.4 and §10 ("Live sheet
link"). Cites the main spec as `spec §n`.

## 1. Intent

The user and their partner keep a shared Google Sheet of shared expenses, one tab per year
(layout in spec §5.4 and `private/NOTES.md`). Today the user types their own rows into it,
exports a CSV, and imports the export into Magpie. This feature removes both manual steps:

- The user marks a bank row as shared **in Magpie** (the existing "Shared with" editor), and
  Magpie writes the row into the sheet, keeps it in step with later edits, and keeps the
  tab in date order.
- Magpie reads the partner's rows straight from the sheet, with no export.

Success: the user never opens the sheet to type their own rows or to export, and the sheet
the partner sees stays correct, complete and sorted.

### Decided with Ben

- Entry point: imported bank rows, during review or in a ledger. Not at purchase time; no
  phone screen.
- Magpie keeps the rows it wrote in step: editing, un-sharing or deleting the transaction
  updates or removes its sheet row. An edit someone makes in the sheet to a Magpie-owned row
  is flagged for the user, never silently overwritten.
- The partner's rows are read only; the sheet owns them.
- Rows identify themselves by an ID in a hidden column. The partner agreed to Magpie
  modifying the sheet (hidden column, script).
- Access is a script attached to the sheet (Apps Script web app), chosen over Google sign-in
  (hourly re-click, 7-day consent expiry in Testing, unverified-app screen).

### Goals

1. Share a bank row in Magpie → its row appears in the right year's tab within seconds,
   sorted by date.
2. Change the percent, category, payee or date of that transaction, un-share it or delete
   it → the sheet row follows.
3. Partner rows arrive without an export, on app open and on demand.
4. Nothing the partner typed is ever overwritten or reordered within a row.

### Non-goals

- Rows where both people paid part (the "both paid" case in spec §4.4). The user keeps
  typing those into the sheet by hand; they keep arriving as share claims.
- Writing the partner's rows, or any column Magpie did not write.
- Creating the next year's tab or its carry-over row (the user does that, as today).
- Phone entry; a mobile view.
- Reading the sheet's `Ref` tab or any tab other than year tabs.

### Anti-goals (a failure even if it works)

- The sheet loses or duplicates a row, or a row's formula columns (shares, owes) break.
- Magpie overwrites a cell the partner typed.
- Sharing in Magpie becomes slow or blocks on the network: the sheet write happens in the
  background like GitHub sync.
- Any personal name, URL or secret enters the public repo.

## 2. What the spike proved (2026-12-12)

A throwaway script on a blank test sheet, called with `fetch` from
`https://coolblueflame.github.io` (the live origin):

- GET and POST (`Content-Type: text/plain`, so no CORS preflight) both return JSON readable
  cross-origin. Google does not document this; it is measured, not promised.
- `appendRow` then `range.sort(1)` left rows in date order.
- A wrong secret is refused.
- Each call took 1.2 to 3 seconds. Batch per cycle; never one call per row.
- A brand-new deployment answered 403 for a short while before working.

Not yet proven, and the first plan task (§7): sorting and writing on a **copy of the real
sheet**, with its formula padding rows, running totals and carry-over row.

## 3. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Apps Script web app bound to the sheet, called with a shared secret | No Cloud project, no expiring sign-in; cross-origin use undocumented (spike passed); the secret is the only lock; the partner can see the script | **Chosen** |
| B | Sheets API from the browser with Google Identity Services | Fully documented; needs a Cloud project, a click to renew short-lived tokens, re-consent every 7 days in Testing, unverified-app screen | Rejected: the renewal clicks defeat "no extra step" |
| C | GitHub Actions as a go-between | Another stored key, minutes of delay | Rejected |

## 4. Design

### 4.1 Division of labour: a thin script, logic in TypeScript

The script is pasted by hand into the sheet, so every change to it costs the user a
re-paste and redeploy. It therefore holds **primitives only**; all decisions live in
`src/lib/domain/` with unit tests.

Script operations (one POST per sync cycle, a batch of ops, under `LockService` script lock):

- `read(year)`: the tab's values (raw and display) and the header row, plus the script's
  `version`.
- `apply(year, ops)`: in order, each op one of
  - `stampIds`: give every data row with a date and no ID a fresh ID in the ID column.
  - `upsert { id, cells }`: find the row by ID and write only the given columns; if absent,
    write into the first padding row (no date) or, when none is left, insert a row below
    the last one and copy its formulas down.
  - `delete { id }`: clear the input cells of that row (the user-typed columns) and its ID,
    leaving formulas, so it becomes a padding row again; never delete sheet rows.
  - `sort`: sort the data rows by date ascending, carry-over row and header fixed, padding
    rows last.
  then return the same payload as `read`.

The script finds columns by the header shape `isSheetHeader` already recognises (two
"Paid" columns then a percent column) plus a header literally named `Magpie ID`, which it
creates (and hides) at the first free column on first use. The script reads its secret from
Script Properties, so the code in the repo is generic and identical for every user.

The script source lives in the repo (`scripts/sheet-link.gs`), versioned with a constant
`VERSION`. Magpie refuses to write when the script's version is older than it expects and
tells the user to re-paste.

### 4.2 Row identity and ownership

Every dated row gets an ID (`stampIds`). Ownership:

- **Magpie-owned rows**: created by Magpie from a transaction the user shared in Magpie. ID
  is `mg_<transaction id>`. Magpie writes them; the sheet is a mirror.
- **Sheet-owned rows**: everything else, i.e. the partner's rows, the user's hand-typed rows
  (claims, "both paid" rows) and the carry-over row. Magpie only reads them.

Ownership is a stamp, not a date rule (Claude's call): when the link is on and the user saves
"Shared with" = the sheet's person account on a transaction with no sheet row yet, the save
path stamps it Magpie-owned. Transactions shared by hand before the link are never pushed
(they may already be typed into the sheet).

Before stamping, the save path runs the claim matcher for that one transaction (Claude's
call). If an open claim matches it (the user typed the row by habit or before the link), the
save applies that claim and links its row instead of writing a new one, so the partner is
never billed twice. The reverse case, a row typed into the sheet after Magpie already wrote
one for the same purchase, becomes an open claim whose only candidate is already shared;
Review shows it as "Possible duplicate in the sheet" and the user deletes it in the sheet.

Transactions split by applying a claim are linked to their typed row by its ID, and Magpie
**takes them over** (decided with Ben) when the user paid the whole amount (`paid ===
total`):

- On linking, the row becomes Magpie-owned with `pushed` set to the hash of its current
  cells, so nothing is rewritten until the transaction changes in Magpie.
- From then on it follows §4.4 to §4.6 like any Magpie-owned row: a change in Magpie
  rewrites all of Magpie's cells (the typed Where and What become the payee and category
  names), un-sharing or deleting clears the row, and an edit made in the sheet is flagged.

Rows where both people paid part (`paid !== total`) stay sheet-owned:

- An edit in the sheet re-derives the split and sets the transaction back to `new`.
- The editor shows the share fields read-only with "Edit this one in the sheet".
- Un-sharing or deleting the transaction in Magpie leaves the sheet row and flags it in
  Review ("Still in the sheet").

### 4.3 What Magpie stores (synced)

- A new synced table `sheetRows`, one row per linked sheet row: `{ id: rowId, transactionId,
  owner: 'magpie' | 'sheet', pushed?: string }`. `pushed` is a hash of the cells Magpie last
  wrote. A separate table, not a field on `Transaction`, because sync merges whole rows by
  last write: the engine recording a push on one device must not race the user editing the
  same transaction on another (Claude's call).
- `ShareClaim` and partner-paid transactions key on the row ID once it exists, replacing
  today's content-hash key (`fnv1a` of the row) so an edited row updates instead of
  duplicating. Migration on first read: a row whose content hash matches an existing
  `claim_<key>` or `sheet:<key>` external id adopts that record; the old key is kept as an
  alias for idempotency.
- Device table (never synced): `sheetLink = { url, secret }`, beside `syncConfig`.
- Settings (synced): the existing `sheet` answers (`mineFirst`, `personAccountId`).

### 4.4 The cycle

A `SheetLinkEngine` beside `SyncEngine`, same shape (debounced `requestSync`, `syncNow`,
status callback, disposed on reconnect). One cycle:

1. `read` the tabs for the years that need work: the current year, plus any year that has a
   Magpie-owned row whose desired state differs from its last push.
2. Pure planner `planSheetLink(sheetRows, transactions, claims, settings)` returns:
   - ops to send: `stampIds`; an `upsert` for each Magpie-owned transaction whose cells
     differ from the sheet; a `delete` for each Magpie-owned row whose transaction was
     un-shared, deleted or moved to a different year (then an `upsert` into the new year);
     `sort` when anything was written or the tab is out of order.
   - local edits through `commitEdits`: new or changed partner rows (person-account
     transactions, status `new`), new claims for the user's hand-typed rows (as today), and
     conflict flags.
3. `apply` the ops in one POST; store `pushed` hashes from the returned state.

Triggers: app open (after the GitHub pull, so another device's shares are known), any write
that touches a transaction with `shared`, and a Refresh button. Desired state is derived from
data every cycle, so a failed or offline cycle retries itself; two devices pushing the same
state are idempotent upserts by ID.

### 4.5 Cells Magpie writes for its own rows

Date (the transaction's date), the user's Paid column (the bank amount with spending
positive; a refund is negative, which the sheet already holds in several hand-typed rows),
the partner's Paid column ($0), the partner's percent, Where (payee name), What (category
name, then the row's memo after a spaced hyphen when it has one: "Groceries - chips";
the memo alone when there is no category). Nothing else; formula columns are the sheet's.
Rows written before the memo was added are rewritten once on the next sync when their
transaction has a memo (decided with the owner, 2026-12-14).

Payments are Magpie's rows too (decided with the owner, 2026-12-14): one whole transfer
between the partner's account and one of the user's, after the cutover and not from YNAB
(`writesAsPayment`). The payer's Paid holds the amount and the other person's share is all of
it: the user paying is their Paid at her 100%, her paying is her Paid at her 0%, matching the
payment rows the user typed by hand before. Where is the payee, What is "Payment", then the
memo after a spaced hyphen. A payment row the user also types by hand is flagged as a likely
duplicate, as a shared row is.

Where and What are free text: the 2026 export has no data validation, and its only
cross-row formulas are two whole-column `SUM` totals, which ignore row order. Per-row
formulas (shares, the YNAB-shaped block) sit in columns G, H and O to R.

### 4.6 Conflicts

A Magpie-owned row whose current cells differ from `pushed` was edited in the sheet. Magpie
does not overwrite it. It shows in Review as "Changed in the sheet" with both versions and
two actions: **Keep Magpie's** (next cycle overwrites) or **Use the sheet's percent**
(re-derives the split; other changed cells are overwritten). A Magpie-owned row that
vanished from the sheet is flagged the same way: **Write it back** or **Un-share**.

### 4.7 The partner's rows

Read on each cycle; rows before `cutoverMonth` and the carry-over row ignored, as today. A new
row creates a `new` person-account transaction (today's `planSheet` rule). A changed row
updates its transaction and sets it back to `new` so the user sees it in Review. A deleted
row flags its transaction in Review rather than deleting it.

**Merging a receipt (added 2026-12-13, decided with Ben).** In quick add, "Merge" on one of the
partner's rows puts what the user typed onto it: payee, memo, category or split, and, given the
receipt's total and the partner's percent, the user's share of that total (a typed amount that
differs is refused, so the transaction always agrees with what the sheet is sent). The row's
link then carries `want: { total, percent }`; its year's tab is read whatever the year, and the
cycle writes the partner's Paid cell and the percent to their row, guarded by the whole row as
last read. A percent cell that showed a % sign gets the fraction (0.5), because Sheets formats
it as a percent. Whenever a read shows the merge (that cycle's write, a write whose reply was
lost, another device's), the read is the new baseline (`seen`) and the merged lines stay; the
percent compares within half a point, since a cell may show whole percents. If the partner
changed the row first, their edit wins: `want` is dropped and the row updates as any sheet edit
does. The merge's undo entry also restores `seen`, so undoing after the write landed brings the
sheet's numbers back as a sheet edit in Review rather than leaving the two sides apart. This is
the one write Magpie makes to a row it does not own, and only on that explicit action.

### 4.8 Screens

- **Settings → Shared sheet**: paste the web app URL and secret, Test (shows script version
  and the tab names found), Disconnect. Generates a random secret to paste into the script's
  properties. Updated privacy paragraph: with the link on, Google is a second network
  destination.
- **Transaction editor**: unchanged control; a note under it when the link is on ("Writes a
  row to the shared sheet").
- **Nav**: sheet status beside sync status (OK, working, error with the message).
- **Review**: "Changed in the sheet" items (§4.6); partner rows as today.
- README and `SettingsView` privacy text updated.

### 4.9 Setup the user does once (docs/SHEET-LINK-SETUP.md)

The user owns the shared sheet (confirmed by Ben), so the script is created and deployed
from the user's account and runs as the user.

Open the shared sheet → Extensions → Apps Script → paste `scripts/sheet-link.gs` → Project
Settings → Script Properties: `SECRET` = the value Magpie generated → Deploy as web app,
execute as me, access Anyone → paste the URL into Magpie on each device.

Purchases the partner paid, entered in Magpie, are written as Magpie-owned rows too; see
`2026-12-13-partner-receipts-to-sheet-design.md`.

## 5. Constraints

- Static site, no server (spec §2). The script is the only server-side code and is generic.
- Nothing personal in the public repo (CLAUDE.md): no names, sheet URL, tab names beyond
  "a year", or secret. Fixtures synthetic.
- Money stays integer cents; the sheet's dollar strings parse with `parseCents`.
- Consumer Apps Script quotas (30 simultaneous executions per user, 6 minutes per execution)
  are far above one batched call per cycle.

## 6. Risks

- **Cross-origin calls are undocumented.** Google could change it. Mitigation: the link
  fails loudly in the nav, the CSV import still works, and the data in Magpie is unaffected.
- **Secret leakage.** Anyone with URL and secret can read and edit the sheet. Stored like the
  GitHub token (device table, never synced or exported). Rotating means a new secret in Script
  Properties and Settings.
- **Simultaneous typing.** The script lock serialises Magpie's own calls but not the
  partner's typing in the Sheets UI. A Magpie write into the same empty padding row the
  partner is typing into at that moment could collide. Accepted: the window is milliseconds,
  and the next read would show a row whose cells differ from `pushed` (§4.6) rather than lose
  it silently.

## 7. Left to the builder

- First task, before any app code: a second spike on a **copy of the real sheet** (the user
  makes the copy) proving `stampIds`, `upsert` into a padding row, `delete` back to padding,
  and `sort` keep the formula columns and the running totals right. The design's sort and
  delete rules may change with what it shows.
- Hash format, ID format beyond the `mg_` prefix, engine debounce interval, how years
  without a tab are reported.
- How the editor's person-account choice maps to the sheet when several person accounts
  exist (today `settings.sheet.personAccountId` names the one).
- Tests: planner goldens (new share, edit, un-share, delete, year move, conflict, partner
  add/edit/delete, migration from content keys), a script fake for the engine, and an e2e
  spec stubbing the script URL with `context.route` as `e2e/sync.spec.ts` does for GitHub.
