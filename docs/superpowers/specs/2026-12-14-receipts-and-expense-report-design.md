# Category view, receipt photos and the expense report

## Why

The owner pays some expenses personally and is paid back: each month they send a package of an
expense report (a one-page PDF table) plus a photo of every receipt. Building it by hand means
copying rows out of the budget, converting phone photos, and filling a spreadsheet. Magpie already
has the rows and reads the photos; it should produce the package. Receipts kept with a
transaction are useful beyond that too: warranties on big purchases.

Three parts, each shipped and usable on its own, in this order.

## Part A: the category view

There is no way to see one category's transactions; Search matches a category's name as free
text and stops at 200 results.

- Clicking a category's name on the budget screen opens `#/category/<id>/<YYYY-MM>`, starting at
  the month the budget showed. A month picker steps months and has an "All time" choice
  (`#/category/<id>`).
- One row per line on the category (a split shows only its line's amount): date, account, payee,
  memo, amount, and a mark for attached photos (Part B) and tax (Part C). Newest first.
- Header: the category, the shown period's activity, and the lifetime total.
- A row click opens the transaction editor, as in the ledger. Each row has a checkbox, used by the
  export in Part C.
- Lines on deleted transactions never show; the category picker's rules for which lines carry a
  category are the budget's (`needsCategory`).

## Part B: receipt photos on any transaction

**Rule change.** Today photos are never stored or synced. That stays true of reading: quick add
still reads a photo and keeps only its name, size and date. What changes: a photo the user
*attaches* to a transaction is kept, as a JPEG Magpie made, and syncs to the user's private data
repo. No new network destination (api.github.com already carries sync).

**Attaching.** From the transaction editor ("Attach photo", one or more files, any image the
receipt reader takes, HEIC included). In quick add, a "Keep this photo with the transaction"
checkbox, off by default as the owner asked. My call, to check: a category's row menu gets "Keep
receipt photos" (`Category.keepPhotos`); while the chosen category has it on, the checkbox starts ticked, so working
through a folder of work receipts needs no extra clicks. Merging a photo into an existing bank row
attaches it to that row. The editor lists a transaction's photos with view and remove.

**Conversion.** Decode (HEIC through the existing libheif build, anything else through the
browser, orientation applied), scale the long side to at most 2400px, re-encode as JPEG at quality
0.85 through a canvas. Re-encoding keeps pixels only: location, camera and every other metadata
field are gone, and the moving part of a live photo is never read. Measured target: 300 to 600 KB
a photo (to confirm on the owner's photos).

**Data.**
- A new row table `photos`: `{ id, transactionId?, kind: 'receipt' | 'signature', width, height,
  bytes, updatedAt, deleted }`, synced in `active.json`. The report's signature (Part C) is a photo
  of kind `signature` with no transaction, so it travels as a file, not as base64 inside a JSON file
  every commit would copy. Schema 2 → 3, so an older build stops instead of rewriting
  `active.json` without it.
- The JPEG bytes live in a device-local Dexie table keyed by photo id (a cache, not a row table),
  and in the data repo at `receipts/<id>.jpg`. Photo ids are random, so a file is written once and
  never rewritten.
- Upload: after a sync cycle pushes its JSON, the engine lists `receipts/` once and uploads each
  local photo the repo lacks, one at a time (writes to one branch must not race). A photo another
  device attached downloads when it is first viewed or exported, then stays cached.
- Removing a photo tombstones its row; the next cycle deletes its file from the repo (its history
  keeps it, like every other edit in a git-backed repo).
- A transaction's photos follow it. Deleting the transaction (one, many, or a partner's row the
  sheet lost) tombstones its photos in the same undoable batch, so undo brings both back. Joining
  two rows into one transfer, or merging a quick-add receipt into a bank row, moves the photos to
  the row that stays. Every flow that tombstones a transaction is listed in the plan with its photo
  handling.
- The repo's directory listing returns at most 1,000 entries; past that `receipts/` is listed
  through the Git Trees API.
- A photo row whose file is not in the repo yet shows as "not synced yet" on other devices.

## Part C: tax and the expense report

**Tax.** A *line* gets optional `tax: { gst, pst }` in cents: a report row is a line, as a
category view row is, so a receipt split between work and personal carries the work part's tax on
the work line. On a one-line transaction the editor and quick add show it as the transaction's
tax. Subtotal is derived (the line's outflow minus both taxes), never stored. On a shared or
partner-paid row the line is the user's share, so its tax is the user's share of the tax.

**Reported mark.** Exporting stamps each exported line's transaction with `reportedOn` (the export
date). The category view shows "Reported Nov 26" on those rows, and the export's problem list
names any row already in an earlier report; it still exports it if the owner goes on. The default
selection stays "the shown month's outflows". What the employer still owes is the category's
balance, which the budget and the Lifetime stat already show; no employer account (decided with
the owner: reimbursable expenses go to their own category, unlike shared expenses, which keep a
budget category and use a person account). A stretch for
later: the receipt reader suggests GST and PST from the photo with ⚠ when unsure; not in the first
cut.

**Report settings** (Settings, synced): a heading (the organisation), a subheading (default
"Expense Report"), the name, and a signature image (a `signature` photo, Part B). All four are
set and changed in Settings, and the signature can be replaced or removed there. Like every photo,
the signature lives only on the device and in the user's private data repo, never in the app's
public repo; tests and fixtures use a synthetic image and made-up names. These are the owner's data; nothing personal
is written into the code, which is public.

**Export.** In the category view: "Export expense report" for the ticked rows, or for the shown
month's outflows when none are ticked. Before building, it lists problems that don't stop it: rows
with no photo, rows with no tax entered. It downloads one zip:

```
<Heading> - <Name> <Mon YYYY>.zip
└── <Heading> - <Name> <Mon YYYY>/
    ├── 01 - <Payee>.jpg          numbered in report order; payee letters and digits only
    ├── 01 - <Payee> (2).jpg      a second photo on the same row
    ├── 02 - <Payee>.jpg
    └── <Heading> - <Name> <Mon YYYY>.pdf
```

The PDF matches the owner's sheet: heading and subheading at the top left, "Name:" and the name at
the top right; a table of Date ("Nov 22, 2026"), Supplier (payee), Description (memo), Subtotal,
GST, PST, Total, amounts with a $ at the cell's left and the number at its right; 18 rows a page,
empty rows ruled to the bottom; TOTALS on the last page; then "Signature:" with the image and
"Date:" with the export date ("November 26, 2026"). Landscape letter. Outflows print as positive
amounts; a ticked inflow (a refund) prints negative. A selection spanning months names the zip by
its first and last month.

**Built in-house, no new dependencies.** The PDF is written directly (PDF 1.4, the standard
Helvetica fonts, ruled lines, the signature embedded as a JPEG); characters outside the fonts'
WinAnsi set print as "?". The zip uses the stored method (JPEGs don't compress further) with
CRC-32 and UTF-8 names. Both are pure functions in `src/lib/domain/` with tests; the download is a
blob in the browser.

## Approaches considered

- **Photos: synced to the data repo (chosen by the owner)** vs on the device only. Device-only was
  simpler but loses warranty receipts when a browser is cleared and hides them from other devices.
- **Report: draw the PDF ourselves (chosen)** vs fill the owner's Excel template and convert it. A
  browser can't render a spreadsheet to PDF without a spreadsheet engine, and a template-driven fill
  ties the code to one file's cell addresses. Drawing the layout from settings keeps it generic.
- **PDF and zip: hand-written (chosen)** vs libraries (pdf-lib, JSZip). The needs are small (text,
  lines, one image; stored zip entries), and the project asks before adding dependencies.

## Not in scope

Reading tax from photos (later), other report layouts, emailing the package, photos on the
partner's sheet, OCR of attached photos after the fact.

## Schema 3 carries all of it

`photos`, `Line.tax`, `Transaction.reportedOn`, `Category.keepPhotos` and the report settings land
in one schema bump, before any part ships that writes them, so no later migration is needed. Part
A writes none of them.

## The sample

The owner's sample sheet and PDF are in the gitignored `private/` folder; the builder may read
them to match column proportions, fonts and the TOTALS and signature block, and quotes nothing
from them into the repo.

## Left to the builder

Component structure; exact table column widths (match the sample's proportions); the photo
viewer's look; the Dexie version bump and migration.
